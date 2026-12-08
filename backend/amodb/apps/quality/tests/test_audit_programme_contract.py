from __future__ import annotations

from datetime import date
import inspect
import re
from types import SimpleNamespace

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi import HTTPException
from pydantic import ValidationError

from amodb.database import Base
from amodb.apps.quality import canonical_router
from amodb.apps.quality.audit_programme_optimizer import ALGORITHM_VERSION, WEIGHTS, score_surveillance
from amodb.apps.quality.audit_programme_queue_router import router as audit_programme_queue_router
from amodb.apps.quality.audit_programme_router import (
    ProgrammeCreate,
    ProgrammeItemCreate,
    ProgrammeItemPatch,
    ProgrammeQualityReview,
    _TRANSITIONS,
    _apply_fixed_date_window,
    _assert_editable,
    _assert_exportable,
    _carry_forward_previous_year,
    _load_programme,
    _audit_type_for_entity,
    _normalise_supporting_auditors,
    _pick_rotated_assignee,
    _programme_kind_title,
    _programme_readiness,
    _recurrence_for_interval,
    _select_carry_forward_source,
    _sync_hybrid_recommendations,
    _validate_item_window,
    _working_day_count,
    patch_programme_item,
    router as audit_programme_router,
)
from amodb.apps.quality.audit_deferral_router import _load_item as _load_deferral_item
from amodb.apps.quality.audit_programme_occurrence_router import _programme_item as _load_occurrence_item
from amodb.apps.quality.audit_programme_schedule_router import (
    _RECURRENCE_TO_FREQUENCY,
    _expected_frequency,
    _programme_and_item as _load_schedule_item,
    router as audit_programme_schedule_router,
)
from amodb.apps.quality.planner_assignment_guard_router import router as planner_assignment_guard_router
from amodb.apps.quality.router import _audit_allows_user_by_audit
from amodb.apps.quality.enums import QMSAuditScheduleFrequency


def _route_methods(router):
    return {(str(route.path), method) for route in router.routes for method in (getattr(route, "methods", None) or set())}


def _catchall_index(router) -> int:
    return next(index for index, route in enumerate(router.routes) if str(route.path).endswith("/{module_path:path}"))


def _workflow_action_index(router) -> int:
    return next(
        index
        for index, route in enumerate(router.routes)
        if str(route.path).endswith("/{module}/{record_id}/{action}")
        and "POST" in (getattr(route, "methods", None) or set())
    )


def _matching(router, path: str, method: str):
    return [route for route in router.routes if str(route.path) == path and method in (getattr(route, "methods", None) or set())]


def _readiness_programme(regulatory_basis: list | None = None):
    item = SimpleNamespace(
        title="Maintenance Department Audit",
        target_start=date(2026, 8, 1),
        target_end=date(2026, 8, 31),
        criteria=["KCAR / MPM"],
        mandatory_surveillance=True,
        state="PLANNED",
        universe_item=SimpleNamespace(risk_classification="HIGH"),
    )
    return SimpleNamespace(
        items=[item],
        regulatory_basis=regulatory_basis or [],
        owner_user_id="quality-owner",
        period_start=date(2026, 1, 1),
        period_end=date(2026, 12, 31),
    )


def test_audit_programme_router_exposes_governed_bounded_contract() -> None:
    methods = _route_methods(audit_programme_router)
    assert {
        ("/audit-programmes", "GET"),
        ("/audit-programmes", "POST"),
        ("/audit-programmes/{programme_id}", "GET"),
        ("/audit-programmes/{programme_id}", "PATCH"),
        ("/audit-programmes/{programme_id}/optimizer", "GET"),
        ("/audit-programmes/{programme_id}/optimizer/rebuild", "POST"),
        ("/audit-programmes/{programme_id}/transitions", "POST"),
        ("/audit-programmes/{programme_id}/quality-review", "POST"),
        ("/audit-programmes/{programme_id}/schedule.pdf", "GET"),
        ("/audit-programmes/{programme_id}/schedule.ics", "GET"),
        ("/audit-programmes/{programme_id}/amendments", "POST"),
        ("/audit-programmes/universe/ensure-defaults", "POST"),
        ("/audit-programmes/universe/items", "GET"),
        ("/audit-programmes/universe/items", "POST"),
        ("/audit-programmes/universe/items/{universe_item_id}", "PATCH"),
        ("/audit-programmes/{programme_id}/items", "POST"),
        ("/audit-programmes/{programme_id}/items/{item_id}", "PATCH"),
    }.issubset(methods)


def test_programme_queue_is_bounded_and_static_before_generic_quality_catchall() -> None:
    methods = _route_methods(audit_programme_queue_router)
    assert ("/audit-programmes/planner/queue", "GET") in methods

    for router, prefix in (
        (canonical_router.router, "/api/maintenance/{amo_code}/quality"),
    ):
        queue_path = f"{prefix}/audit-programmes/planner/queue"
        matches = _matching(router, queue_path, "GET")
        assert len(matches) == 1
        assert matches[0].endpoint.__name__ == "list_programme_scheduling_queue"
        assert router.routes.index(matches[0]) < _catchall_index(router)


def test_programme_schedule_adapter_exposes_authoritative_link_contract() -> None:
    methods = _route_methods(audit_programme_schedule_router)
    assert ("/audit-programmes/{programme_id}/schedule-links", "GET") in methods
    assert ("/audit-programmes/{programme_id}/items/{item_id}/schedule", "POST") not in methods

    adapter_matches = _matching(
        planner_assignment_guard_router,
        "/audit-programmes/{programme_id}/items/{item_id}/schedule",
        "POST",
    )
    assert len(adapter_matches) == 1
    assert adapter_matches[0].endpoint.__name__ == "schedule_guarded_programme_requirement"

    for router, prefix in (
        (canonical_router.router, "/api/maintenance/{amo_code}/quality"),
    ):
        schedule_path = f"{prefix}/audit-programmes/{{programme_id}}/items/{{item_id}}/schedule"
        matches = _matching(router, schedule_path, "POST")
        assert len(matches) == 1
        assert matches[0].endpoint.__name__ == "schedule_guarded_programme_requirement"
        assert router.routes.index(matches[0]) < _catchall_index(router)


def test_audit_programme_routes_are_promoted_before_generic_quality_catchall() -> None:
    for router, prefix in (
        (canonical_router.router, "/api/maintenance/{amo_code}/quality"),
    ):
        path = f"{prefix}/audit-programmes"
        matches = _matching(router, path, "GET")
        assert len(matches) == 1
        assert matches[0].endpoint.__name__ == "list_programmes"
        assert router.routes.index(matches[0]) < _catchall_index(router)
        universe_path = f"{prefix}/audit-programmes/universe/items"
        universe = _matching(router, universe_path, "GET")
        assert len(universe) == 1
        assert universe[0].endpoint.__name__ == "list_universe"
        assert router.routes.index(universe[0]) < _catchall_index(router)
        optimizer_path = f"{prefix}/audit-programmes/{{programme_id}}/optimizer"
        optimizer = _matching(router, optimizer_path, "GET")
        assert len(optimizer) == 1
        assert optimizer[0].endpoint.__name__ == "get_programme_optimizer"
        assert router.routes.index(optimizer[0]) < _catchall_index(router)


def test_universe_defaults_write_precedes_generic_workflow_action() -> None:
    path = "/api/maintenance/{amo_code}/quality/audit-programmes/universe/ensure-defaults"
    matches = _matching(canonical_router.router, path, "POST")
    assert len(matches) == 1
    assert matches[0].endpoint.__name__ == "ensure_universe_defaults"
    assert canonical_router.router.routes.index(matches[0]) < _workflow_action_index(canonical_router.router)


def test_audit_programme_schedule_lineage_migration_extends_single_chain() -> None:
    script = ScriptDirectory.from_config(Config("amodb/alembic.ini"))
    revision = script.get_revision("quality_260808_prog_schedule")
    assert revision is not None
    assert revision.down_revision == "quality_260808_audit_programme"
    assert len(revision.revision) <= 32


def test_hybrid_programme_migration_extends_current_quality_chain_without_methodology_backfill() -> None:
    script = ScriptDirectory.from_config(Config("amodb/alembic.ini"))
    revision = script.get_revision("quality_260823_hybrid_programme")
    assert revision is not None
    assert revision.down_revision == "quality_260820_provider_gov"
    assert len(revision.revision) <= 32


def test_audit_programme_models_are_registered_in_shared_metadata() -> None:
    assert "quality_audit_programmes" in Base.metadata.tables
    assert "quality_audit_universe_items" in Base.metadata.tables
    assert "quality_audit_programme_items" in Base.metadata.tables
    assert "quality_audit_programme_events" in Base.metadata.tables
    programme_table = Base.metadata.tables["quality_audit_programmes"]
    assert programme_table.c.amo_id.nullable is False
    assert programme_table.c.continuous_monitoring_enabled.nullable is False
    assert programme_table.c.optimizer_version.nullable is False
    assert programme_table.c.submitted_by_user_id.nullable is True
    assert programme_table.c.quality_reviewed_by_user_id.nullable is True
    assert "programme_methodology" not in programme_table.c
    assert "methodology_rationale" not in programme_table.c
    assert Base.metadata.tables["quality_audit_universe_items"].c.amo_id.nullable is False

    item_table = Base.metadata.tables["quality_audit_programme_items"]
    assert item_table.c.schedule_id.nullable is True
    assert item_table.c.scheduled_by_user_id.nullable is True
    assert item_table.c.scheduled_at.nullable is True
    unique_names = {constraint.name for constraint in item_table.constraints if constraint.name}
    assert "uq_quality_audit_programme_item_schedule" in unique_names
    assert not any(
        constraint.unique and {column.name for column in constraint.columns} == {"programme_id", "universe_item_id"}
        for constraint in item_table.indexes
    ), "A programme must allow more than one audit requirement for the same audit area."
    fk_targets = {element.target_fullname for fk in item_table.foreign_key_constraints for element in fk.elements}
    assert "qms_audit_schedules.id" in fk_targets
    assert "users.id" in fk_targets


def test_programme_lifecycle_is_explicit_and_terminal_history_is_immutable() -> None:
    assert _TRANSITIONS == {
        "DRAFT": {"UNDER_REVIEW", "CLOSED"},
        "UNDER_REVIEW": {"DRAFT", "APPROVED"},
        "APPROVED": {"ACTIVE", "SUPERSEDED"},
        "ACTIVE": {"SUPERSEDED", "CLOSED"},
        "SUPERSEDED": set(),
        "CLOSED": set(),
    }
    for state in ("UNDER_REVIEW", "APPROVED", "ACTIVE", "SUPERSEDED", "CLOSED"):
        with pytest.raises(HTTPException) as exc:
            _assert_editable(SimpleNamespace(status=state))
        assert exc.value.status_code == 409
    _assert_editable(SimpleNamespace(status="DRAFT"))


def test_quality_review_and_controlled_export_contracts_are_explicit() -> None:
    assert ProgrammeQualityReview(decision="FORWARD", reason="Coverage verified").decision == "FORWARD"
    with pytest.raises(ValidationError):
        ProgrammeQualityReview(decision="APPROVE", reason="Invalid")
    with pytest.raises(HTTPException) as draft:
        _assert_exportable(SimpleNamespace(status="DRAFT"))
    assert draft.value.status_code == 409
    _assert_exportable(SimpleNamespace(status="DRAFT"), allow_draft=True)
    _assert_exportable(SimpleNamespace(status="APPROVED"))


def test_fixed_date_validation_belongs_to_item_patch_not_quality_review() -> None:
    review = ProgrammeQualityReview(decision="FORWARD", reason="Coverage verified")
    assert review.decision == "FORWARD"
    with pytest.raises(ValidationError):
        ProgrammeItemPatch(
            recurrence="FIXED_DATES",
            fixed_dates=[],
            reason="Add another month",
        )
    cancelled = ProgrammeItemPatch(
        recurrence="FIXED_DATES",
        fixed_dates=[],
        state="CANCELLED",
        cancellation_reason="Removed from this month",
        reason="Clear last scheduled month",
    )
    assert cancelled.state == "CANCELLED"
    assert cancelled.fixed_dates == []


def test_programme_item_writes_lock_only_the_item_table() -> None:
    pattern = re.compile(r"with_for_update\(\s*of=QualityAuditProgrammeItem\s*\)")
    for function in (
        patch_programme_item,
        _load_schedule_item,
        _load_occurrence_item,
        _load_deferral_item,
    ):
        assert pattern.search(inspect.getsource(function)), function.__name__
    assert re.search(
        r"with_for_update\(\s*of=QualityAuditProgramme\s*\)",
        inspect.getsource(_load_programme),
    )


def test_programme_approval_chain_migration_extends_current_programme_chain() -> None:
    script = ScriptDirectory.from_config(Config("amodb/alembic.ini"))
    revision = script.get_revision("quality_260905_prog_approval")
    assert revision is not None
    assert revision.down_revision == "quality_260905_programme_team"
    assert len(revision.revision) <= 32


def test_programme_payload_has_no_methodology_choice_and_validates_period_and_recurrence() -> None:
    assert "programme_methodology" not in ProgrammeCreate.model_fields
    assert "methodology_rationale" not in ProgrammeCreate.model_fields
    assert ProgrammeCreate(
        programme_year=2026,
        programme_kind="INTERNAL",
        period_start="2026-01-01",
        period_end="2026-12-31",
    ).title is None
    assert _programme_kind_title("EXTERNAL", 2026) == "External Audits (2026)"

    with pytest.raises(ValidationError):
        ProgrammeCreate(
            programme_year=2026,
            title="Invalid period",
            period_start="2026-12-31",
            period_end="2026-01-01",
        )

    with pytest.raises(ValidationError):
        ProgrammeItemCreate(
            universe_item_id="universe",
            audit_type="INTERNAL",
            title="Bad custom cadence",
            scope="Quality",
            recurrence="CUSTOM",
        )


def test_programme_planning_derives_type_duration_and_team_membership() -> None:
    assert _audit_type_for_entity("FACILITY") == "FACILITY"
    assert _audit_type_for_entity("STATION") == "FACILITY"
    assert _audit_type_for_entity("AIRCRAFT") == "PRODUCT"
    assert _audit_type_for_entity("CONTRACTOR") == "CONTRACTED_FUNCTION"
    assert _working_day_count(date(2026, 9, 11), date(2026, 9, 14)) == 2
    assert _normalise_supporting_auditors(
        ["lead", "observer", "second", "second"],
        lead_auditor_user_id="lead",
        observer_auditor_user_id="observer",
    ) == ["second"]

    item = ProgrammeItemCreate(
        universe_item_id="universe",
        audit_type="PROCESS",
        title="Hangar audit",
        scope="Main hangar",
        target_start=date(2026, 9, 8),
        target_end=date(2026, 9, 9),
        lead_auditor_user_id="lead",
        observer_auditor_user_id="observer",
        supporting_auditor_user_ids=["lead", "observer", "second"],
    )
    assert item.default_duration_days == 2
    assert item.supporting_auditor_user_ids == ["second"]
    assert _audit_allows_user_by_audit(
        SimpleNamespace(
            lead_auditor_user_id="lead",
            observer_auditor_user_id=None,
            assistant_auditor_user_id=None,
            supporting_auditor_user_ids=["second", "third"],
        ),
        "third",
    )


def test_programme_readiness_always_keeps_compliance_baseline() -> None:
    without_basis = _programme_readiness(_readiness_programme())
    assert without_basis["ready_for_approval"] is False
    assert "NO_COMPLIANCE_BASIS" in {blocker["code"] for blocker in without_basis["blockers"]}

    with_basis = _programme_readiness(_readiness_programme(["KCAR / approved MPM"]))
    assert with_basis["ready_for_approval"] is True
    assert with_basis["mandatory_requirement_count"] == 1
    assert with_basis["high_risk_requirement_count"] == 1

    with_gap = _programme_readiness(_readiness_programme(["KCAR / approved MPM"]), mandatory_coverage_gaps=1)
    assert with_gap["ready_for_approval"] is False
    assert "MANDATORY_COVERAGE_GAP" in {blocker["code"] for blocker in with_gap["blockers"]}


def test_hybrid_optimizer_is_versioned_transparent_and_only_evidence_increases_mandatory_surveillance() -> None:
    assert ALGORITHM_VERSION == "HYBRID_ASSURANCE_V1"
    assert sum(WEIGHTS.values()) == pytest.approx(1.0)
    entity = SimpleNamespace(
        regulatory_criticality="LOW",
        risk_classification="LOW",
        mandatory_surveillance=True,
        surveillance_interval_days=365,
    )
    baseline = score_surveillance(universe_item=entity, signals={})
    assert baseline["priority_score"] >= 40
    assert baseline["priority_score"] < 60
    assert baseline["recommended_interval_days"] == 365
    assert baseline["mandatory_baseline"] is True
    assert baseline["recommend_in_programme"] is True
    assert {entry["factor"] for entry in baseline["drivers"]} >= {"COMPLIANCE", "RISK", "PERFORMANCE", "MANDATORY_FLOOR", "MANDATORY_INTERVAL_CAP"}

    pressured = score_surveillance(
        universe_item=entity,
        signals={"repeat_findings": 3, "open_findings": 2, "follow_up_required": 1, "adverse_trends": 2},
    )
    assert pressured["priority_score"] > baseline["priority_score"]
    assert pressured["recommended_interval_days"] < baseline["recommended_interval_days"]
    assert pressured["components"]["performance"] > baseline["components"]["performance"]


def test_hybrid_interval_maps_to_supported_planner_cadence() -> None:
    assert _recurrence_for_interval(30) == ("MONTHLY", None)
    assert _recurrence_for_interval(90) == ("QUARTERLY", None)
    assert _recurrence_for_interval(180) == ("SEMI_ANNUAL", None)
    assert _recurrence_for_interval(365) == ("ANNUAL", None)
    assert _recurrence_for_interval(730) == ("CUSTOM", 730)


def test_programme_target_window_cannot_escape_governed_period() -> None:
    programme = _readiness_programme(["KCAR / MPM"])
    _validate_item_window(programme, date(2026, 2, 1), date(2026, 2, 28))

    with pytest.raises(HTTPException) as early:
        _validate_item_window(programme, date(2025, 12, 31), date(2026, 1, 2))
    assert early.value.status_code == 422

    with pytest.raises(HTTPException) as late:
        _validate_item_window(programme, date(2026, 12, 30), date(2027, 1, 2))
    assert late.value.status_code == 422


def test_schedule_frequency_is_derived_from_governed_recurrence() -> None:
    assert _RECURRENCE_TO_FREQUENCY["ONE_TIME"] == QMSAuditScheduleFrequency.ONE_TIME
    assert _RECURRENCE_TO_FREQUENCY["QUARTERLY"] == QMSAuditScheduleFrequency.QUARTERLY
    assert _RECURRENCE_TO_FREQUENCY["SEMI_ANNUAL"] == QMSAuditScheduleFrequency.BI_ANNUAL
    assert _expected_frequency(SimpleNamespace(recurrence="ANNUAL")) == QMSAuditScheduleFrequency.ANNUAL

    with pytest.raises(HTTPException) as exc:
        _expected_frequency(SimpleNamespace(recurrence="RISK_TRIGGERED"))
    assert exc.value.status_code == 409


def test_carry_forward_prefers_published_prior_year_then_draft() -> None:
    draft = SimpleNamespace(status="DRAFT", revision_no=2, updated_at=None)
    approved = SimpleNamespace(status="APPROVED", revision_no=1, updated_at=None)
    active = SimpleNamespace(status="ACTIVE", revision_no=1, updated_at=None)
    assert _select_carry_forward_source([draft, approved]).status == "APPROVED"
    assert _select_carry_forward_source([draft, active, approved]).status == "ACTIVE"
    assert _select_carry_forward_source([draft]).status == "DRAFT"
    assert _select_carry_forward_source([]) is None


def test_fixed_dates_remap_onto_new_programme_year() -> None:
    programme = SimpleNamespace(
        programme_year=2027,
        period_start=date(2027, 1, 1),
        period_end=date(2027, 12, 31),
    )
    values = {
        "recurrence": "FIXED_DATES",
        "fixed_dates": ["02-11", "02-15"],
        "default_duration_days": 1,
    }
    _apply_fixed_date_window(programme, values)
    assert values["fixed_dates"] == ["02-11", "02-15"]
    assert values["target_start"].year == 2027
    assert values["target_end"].year == 2027
    assert values["auto_schedule"] is True


def test_draft_item_cancel_deletes_sibling_coverage_and_hybrid_omits_cancelled() -> None:
    patch_source = inspect.getsource(patch_programme_item)
    sync_source = inspect.getsource(_sync_hybrid_recommendations)
    assert "sibling_count" in patch_source
    assert "db.delete(row)" in patch_source
    assert "omitted_universe_ids" in sync_source
    assert "if universe_id in omitted_universe_ids:" in sync_source


def test_carry_forward_copies_observer_and_supporting_auditors() -> None:
    source = inspect.getsource(_carry_forward_previous_year)
    assert "observer_auditor_user_id" in source
    assert "supporting_auditor_user_ids" in source
    assert '"DRAFT"' in source or "'DRAFT'" in source
    assert "_select_carry_forward_source" in source


def test_programme_create_requires_carry_forward_for_auditor_rotation() -> None:
    with pytest.raises(ValidationError):
        ProgrammeCreate(
            programme_year=2027,
            period_start=date(2027, 1, 1),
            period_end=date(2027, 12, 31),
            copy_previous_year=False,
            rotate_auditors=True,
        )
    payload = ProgrammeCreate(
        programme_year=2027,
        period_start=date(2027, 1, 1),
        period_end=date(2027, 12, 31),
        copy_previous_year=True,
        rotate_auditors=True,
    )
    assert payload.rotate_auditors is True


def test_pick_rotated_assignee_prefers_different_person_and_excludes_blocked() -> None:
    from collections import Counter

    load: Counter[str] = Counter()
    choice = _pick_rotated_assignee(
        pool=["lead-a", "lead-b"],
        exclude={"auditee-1"},
        previous="lead-a",
        load=load,
    )
    assert choice == "lead-b"
    assert load["lead-b"] == 1

    assert (
        _pick_rotated_assignee(
            pool=["lead-a"],
            exclude={"auditee-1"},
            previous="lead-a",
            load=Counter(),
        )
        == "lead-a"
    )
    assert (
        _pick_rotated_assignee(
            pool=["lead-a", "lead-b"],
            exclude={"lead-a", "lead-b"},
            previous="lead-a",
            load=Counter(),
        )
        is None
    )


def test_create_programme_wires_auditor_rotation_after_carry_forward() -> None:
    create_source = inspect.getsource(
        next(
            route.endpoint
            for route in audit_programme_router.routes
            if str(route.path) == "/audit-programmes"
            and "POST" in (getattr(route, "methods", None) or set())
        )
    )
    assert "rotate_auditors" in create_source
    assert "_rotate_carried_auditors" in create_source
    assert "copied" in create_source


@pytest.mark.parametrize("assigned", [True, False])
def test_executive_transition_uses_record_authority_without_general_audit_grant(monkeypatch, assigned):
    from datetime import datetime, timezone
    from unittest.mock import MagicMock
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from amodb.apps.quality import audit_programme_router as programme
    from amodb.apps.workforce import supervisor_governance

    app = FastAPI()
    app.include_router(programme.router)
    db = MagicMock()
    ctx = SimpleNamespace(amo_id="tenant-a", user_id="executive-a", admin_view=False)
    app.dependency_overrides[programme.write_tenant_context] = lambda: ctx
    app.dependency_overrides[programme.get_write_db] = lambda: db
    row = SimpleNamespace(status="UNDER_REVIEW", quality_reviewed_at=datetime.now(timezone.utc))
    monkeypatch.setattr(programme, "set_postgres_tenant_context", lambda *a, **kw: None)
    monkeypatch.setattr(supervisor_governance, "lock_organisation", lambda *a, **kw: None)
    monkeypatch.setattr(programme, "_load_programme", lambda *a, **kw: row)
    monkeypatch.setattr(programme, "_optimizer_payload", lambda *a: {"summary": {"mandatory_coverage_gaps": 0}})
    monkeypatch.setattr(programme, "_programme_readiness", lambda *a, **kw: {"ready_for_approval": True})
    monkeypatch.setattr(programme, "_programme_dict", lambda *a, **kw: {"status": row.status})
    general_permission = MagicMock(side_effect=AssertionError("Unrelated audit grant required"))
    monkeypatch.setattr(programme, "assert_quality_permission", general_permission)
    decision = MagicMock(return_value=False)
    if not assigned:
        decision.side_effect = HTTPException(403, "APPROVAL_AUTHORITY_MISSING")
    monkeypatch.setattr(programme.audit_programme_approval, "decide", decision)
    response = TestClient(app).post("/audit-programmes/programme-a/transitions", json={
        "target_status": "APPROVED", "reason": "Independent executive decision", "expected_revision": "revision-a",
    })
    assert response.status_code == (200 if assigned else 403), response.text
    decision.assert_called_once()
    assert decision.call_args.kwargs["capability"] == "qms.audit.programme.approve"
    general_permission.assert_not_called()
    if not assigned:
        db.commit.assert_not_called()
