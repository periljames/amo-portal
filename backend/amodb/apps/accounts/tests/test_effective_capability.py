"""Persisted capability/appointment contracts; execution belongs to Phase 3."""
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from amodb.database import Base
from amodb.apps.accounts import access_control, models
from amodb.apps.quality import tenant_security
from amodb.apps.workforce import governance_models as org
from amodb.apps.accounts.authority_models import DecisionAuthority, AuthorityDelegation
from amodb.apps.workflow import models as workflow_models, engine as workflow
from amodb.apps.platform import saas_models
from amodb.apps.quality.models import QMSNotification
from amodb.apps.foundations.models import BaseStation


@pytest.fixture
def authority(db_session, monkeypatch):
    db = db_session
    Base.metadata.create_all(db.get_bind(), tables=[
        BaseStation.__table__,
        org.WorkforceOrgUnit.__table__, org.WorkforceJobFamily.__table__,
        org.WorkforceGrade.__table__, org.WorkforcePosition.__table__,
        org.WorkforcePersonPlacement.__table__,
        org.WorkforceTopologyHistory.__table__,
        DecisionAuthority.__table__, AuthorityDelegation.__table__,
        workflow_models.WorkflowPolicy.__table__, workflow_models.ApprovalInstance.__table__,
        workflow_models.ApprovalAssignment.__table__, workflow_models.ApprovalDecision.__table__,
        QMSNotification.__table__, saas_models.SaaSJob.__table__, saas_models.SaaSJobEvent.__table__,
    ])
    today = date(2026, 11, 27)
    monkeypatch.setattr("amodb.apps.workforce.hr_people_directory._today", lambda *a, **kw: today)
    db.add_all([
        models.AMO(id="tenant", amo_code="tenant", login_slug="tenant", name="Tenant"),
        models.AMO(id="other", amo_code="other", login_slug="other", name="Other"),
    ])
    actor = models.User(
        id="actor", amo_id="tenant", staff_code="ACTOR", email="actor@governance.invalid",
        first_name="Test", last_name="Actor", full_name="Test Actor", hashed_password="unused",
        role=models.AccountRole.TECHNICIAN, is_active=True, is_system_account=False, is_amo_admin=True,
    )
    db.add_all([
        actor,
        models.Department(id="dept", amo_id="tenant", code="QUALITY", name="Quality"),
        models.Department(id="other-dept", amo_id="other", code="QUALITY", name="Other Quality"),
    ])
    profile = models.AuthRoleDefinition(
        id="profile", code="TENANT:tenant:REVIEWER", amo_id="tenant", scope_type="TENANT",
        base_role_key="QUALITY_MANAGER", is_active=True,
    )
    capability = models.AuthCapabilityDefinition(id="cap", code="qms.car.close", module="quality")
    binding = models.AuthRoleCapabilityBinding(id="binding", role_id="profile", capability_id="cap", constraints_json={})
    now = datetime.now(timezone.utc)
    grant = models.AuthUserRoleAssignment(
        id="grant", amo_id="tenant", user_id="actor", role_id="profile", is_primary=False,
        valid_from=now - timedelta(days=1), valid_to=now + timedelta(days=1),
    )
    unit = org.WorkforceOrgUnit(id="unit", amo_id="tenant", code="Q", name="Quality", legacy_department_id="dept")
    position = org.WorkforcePosition(
        id="position", amo_id="tenant", code="QM", canonical_title="Reviewer", access_profile_id="profile",
    )
    appointment = org.WorkforcePersonPlacement(
        id="appointment", amo_id="tenant", user_id="actor", org_unit_id="unit", position_id="position",
        placement_type="PRIMARY", effective_from=today - timedelta(days=1), effective_to=today + timedelta(days=1),
    )
    db.add_all([profile, capability, binding, grant, unit, position, appointment])
    db.flush()
    return db, actor, profile, grant, binding, appointment


def decision(authority, **kwargs):
    db, actor, *_ = authority
    db.flush()
    return access_control.evaluate_capability(db, user=actor, capability_code="qms.car.close", **kwargs)


def test_secondary_grant_and_separate_admin_appointment_are_eligible(authority):
    result = decision(authority)
    assert result.allowed and result.assignment_ids == ("grant",)
    assert not authority[3].is_primary


def test_administrative_status_does_not_replace_an_appointment(authority):
    authority[-1].effective_to = date(2026, 11, 26)
    result = decision(authority)
    assert not result.allowed and result.code == "APPROVAL_AUTHORITY_MISSING"


def test_secondary_department_scope_never_becomes_global(authority):
    authority[3].department_id = "dept"
    assert decision(authority).code == "OUTSIDE_AUTHORISED_SCOPE"
    assert decision(authority, department_id="other-dept").code == "OUTSIDE_AUTHORISED_SCOPE"
    assert decision(authority, department_id="dept").allowed


@pytest.mark.parametrize("change", ["expired", "future", "inactive-profile", "foreign-profile", "unknown-constraint"])
def test_invalid_grants_fail_closed(authority, change):
    _, _, profile, grant, binding, _ = authority
    now = datetime.now(timezone.utc)
    if change == "expired":
        grant.valid_to = now - timedelta(seconds=1)
    elif change == "future":
        grant.valid_from = now + timedelta(days=1)
    elif change == "inactive-profile":
        profile.is_active = False
    elif change == "foreign-profile":
        profile.amo_id = "other"
    else:
        binding.constraints_json = {"unsupported_policy": True}
    assert not decision(authority).allowed


def test_undefined_capability_does_not_use_account_role(authority):
    db, actor, *_ = authority
    actor.role = models.AccountRole.QUALITY_MANAGER
    result = access_control.evaluate_capability(db, user=actor, capability_code="qms.undefined.approve")
    assert not result.allowed and result.code == "CAPABILITY_UNDEFINED"


def test_overlapping_primary_appointments_block_controlled_decisions(authority):
    db = authority[0]
    db.add(org.WorkforcePersonPlacement(
        id="conflicting", amo_id="tenant", user_id="actor", org_unit_id="unit", position_id="position",
        placement_type="PRIMARY", effective_from=date(2026, 11, 25), effective_to=date(2026, 12, 1),
    ))
    assert decision(authority).code == "APPOINTMENT_CONFLICT"


def test_inactive_identity_and_platform_context_are_denied(authority):
    authority[1].is_active = False
    assert decision(authority).code == "APPOINTMENT_INACTIVE"
    authority[1].is_active = True
    authority[1].is_platform_context = True
    assert decision(authority).code == "APPOINTMENT_INACTIVE"


def test_dependency_and_imperative_gates_have_same_protected_result(authority):
    db, actor, *_ = authority
    ctx = tenant_security.TenantContext("tenant", "tenant", "actor", False, admin_authority=True)
    assert tenant_security.has_quality_permission(db, ctx, "qms.car.close")
    assert tenant_security._enforce_quality_permission(ctx=ctx, current_user=actor, db=db, permission="qms.car.close") == ctx
    authority[-1].effective_to = date(2026, 11, 26)
    db.flush()
    assert not tenant_security.has_quality_permission(db, ctx, "qms.car.close")
    with pytest.raises(HTTPException) as exc:
        tenant_security._enforce_quality_permission(ctx=ctx, current_user=actor, db=db, permission="qms.car.close")
    assert exc.value.status_code == 403


def test_admin_support_session_cannot_make_protected_decisions(authority):
    db = authority[0]
    ctx = tenant_security.TenantContext("tenant", "tenant", "support", True, support_access_level="ADMIN")
    for capability in access_control.PROTECTED_DECISION_CAPABILITIES:
        assert not tenant_security.has_quality_permission(db, ctx, capability)


def _approval_setup(authority):
    db, submitter, *_ = authority
    now = datetime.now(timezone.utc)
    reviewers = []
    for key, cap, role in (("reviewer", "qms.audit.programme.quality_review", models.AccountRole.QUALITY_MANAGER),
                           ("executive", "qms.audit.programme.approve", models.AccountRole.ACCOUNTABLE_EXECUTIVE)):
        user = models.User(id=key, amo_id="tenant", staff_code=key.upper(), email=f"{key}@governance.invalid",
            first_name="Test", last_name=key, full_name=f"Test {key}", hashed_password="unused",
            role=role, is_active=True, is_system_account=False)
        db.add_all([user,
            models.AuthCapabilityDefinition(id=f"cap-{key}", code=cap, module="quality"),
            models.AuthRoleDefinition(id=f"profile-{key}", code=f"TENANT:tenant:{key}", amo_id="tenant",
                scope_type="TENANT", base_role_key=role.value, is_active=True),
            models.AuthRoleCapabilityBinding(id=f"binding-{key}", role_id=f"profile-{key}", capability_id=f"cap-{key}", constraints_json={}),
            models.AuthUserRoleAssignment(id=f"grant-{key}", amo_id="tenant", user_id=key, role_id=f"profile-{key}",
                is_primary=True, valid_from=now-timedelta(days=1), valid_to=now+timedelta(days=1)),
            org.WorkforcePosition(id=f"position-{key}", amo_id="tenant", code=key, canonical_title=key,
                access_profile_id=f"profile-{key}"),
            org.WorkforcePersonPlacement(id=f"placement-{key}", amo_id="tenant", user_id=key,
                org_unit_id="unit", position_id=f"position-{key}", placement_type="PRIMARY", effective_from=date(2026,11,26)),
            DecisionAuthority(id=f"authority-{key}", amo_id="tenant", user_id=key, placement_id=f"placement-{key}",
                capability=cap, valid_from=now-timedelta(days=1), reason="Controlled fixture appointment", delegable=False),
        ])
        reviewers.append(user)
    db.flush()
    workflow.publish_approval_policy(db, actor=submitter, entity_type="AUDIT_PROGRAMME", definition={"stages": [
        {"key":"quality", "label":"Quality review", "capability":"qms.audit.programme.quality_review",
         "routing":"POSITION", "position_id":"position-reviewer"},
        {"key":"executive", "label":"Executive approval", "capability":"qms.audit.programme.approve",
         "routing":"POSITION", "position_id":"position-executive"},
    ]})
    instance = workflow.submit_approval(db, actor=submitter, entity_type="AUDIT_PROGRAMME", entity_id="source-record",
        revision="revision-one", context={"org_unit_id":"unit", "title":"Controlled fixture", "route":"/quality/test"})
    return db, submitter, reviewers[0], reviewers[1], instance


def test_approval_assignments_progress_transactionally_and_preserve_history(authority):
    db, submitter, reviewer, executive, instance = _approval_setup(authority)
    assert instance.status == "OPEN"
    duplicate = workflow.submit_approval(db, actor=submitter, entity_type="AUDIT_PROGRAMME", entity_id="source-record",
        revision="revision-one", context={})
    assert duplicate.id == instance.id
    assert db.query(workflow_models.ApprovalAssignment).count() == 1
    with pytest.raises(HTTPException) as exc:
        workflow.decide_approval(db, actor=submitter, instance=instance, revision="revision-one", decision="APPROVE", reason="Attempt self approval")
    assert exc.value.status_code == 403
    workflow.decide_approval(db, actor=reviewer, instance=instance, revision="revision-one", decision="APPROVE", reason="Independent evidence reviewed")
    assert instance.stage_index == 1
    workflow.decide_approval(db, actor=executive, instance=instance, revision="revision-one", decision="APPROVE", reason="Final evidence reviewed")
    assert instance.status == "APPROVED" and instance.pending_key is None
    assert db.query(workflow_models.ApprovalDecision).count() == 2
    retained = db.query(workflow_models.ApprovalDecision).filter(workflow_models.ApprovalDecision.actor_user_id == reviewer.id).one()
    assert retained.authority_snapshot["authority_id"] == "authority-reviewer"
    db.get(DecisionAuthority, "authority-reviewer").revoked_at = datetime.now(timezone.utc)
    db.flush()
    assert retained.actor_user_id == reviewer.id


def test_changed_revision_and_revoked_authority_prevent_pending_decision(authority):
    db, _, reviewer, _, instance = _approval_setup(authority)
    with pytest.raises(HTTPException) as exc:
        workflow.decide_approval(db, actor=reviewer, instance=instance, revision="stale", decision="APPROVE", reason="Stale review")
    assert exc.value.detail["error_code"] == "RECORD_REVISION_CHANGED"
    db.get(DecisionAuthority, "authority-reviewer").revoked_at = datetime.now(timezone.utc)
    db.flush()
    workflow.reconcile_approval(db, instance)
    assert instance.status == "BLOCKED"
    assert not db.query(workflow_models.ApprovalAssignment).filter_by(status="PENDING").count()
    assert db.query(workflow_models.ApprovalDecision).count() == 0


def test_unresolved_retained_owner_cannot_route_to_corporate_reviewer(authority):
    db, _, _, _, instance = _approval_setup(authority)
    instance.record_context = {**instance.record_context, "owner_appointment_unresolved": True}
    workflow.reconcile_approval(db, instance)
    assert instance.status == "BLOCKED"
    assert instance.blocked_reason == "OWNER_APPOINTMENT_UNRESOLVED"
    assert not db.query(workflow_models.ApprovalAssignment).filter_by(status="PENDING").count()


def test_active_admin_view_has_full_defined_capabilities_without_business_appointment(authority):
    db, actor, *_ = authority
    actor._admin_profile_elevated = True
    from amodb.apps.accounts.tenant_authority import is_standing_admin
    assert is_standing_admin(actor)
    authority[-1].effective_to = date(2026, 11, 26)
    assert decision(authority).allowed
    assert decision(authority).code == "ADMIN_VIEW"
    assert not access_control.evaluate_capability(db, user=actor, capability_code="unknown.capability").allowed
    actor._admin_profile_elevated = False
    assert not decision(authority).allowed


def test_admin_view_decision_retains_actual_actor_and_override_snapshot(authority):
    db, actor, _, _, instance = _approval_setup(authority)
    actor._admin_profile_elevated = True
    actor._auth_session_id = "controlled-admin-session"
    workflow.decide_approval(db, actor=actor, instance=instance, revision="revision-one",
                             decision="APPROVE", reason="Explicit Admin View verification")
    retained = db.query(workflow_models.ApprovalDecision).one()
    assert retained.actor_user_id == actor.id
    assert retained.authority_snapshot["code"] == "ADMIN_VIEW"
    assert retained.authority_snapshot["admin_session_id"] == "controlled-admin-session"
    assert instance.stage_index == 1
    actor._admin_profile_elevated = False
    with pytest.raises(HTTPException):
        workflow.decide_approval(db, actor=actor, instance=instance, revision="revision-one",
                                 decision="APPROVE", reason="Expired Admin View denied")


def test_personnel_mandate_uses_subject_scope_and_blocks_self_decision(authority):
    from amodb.apps.accounts.decision_authority import require_subject_authority
    db, actor, reviewer, _, _ = _approval_setup(authority)
    now = datetime.now(timezone.utc)
    mandate = DecisionAuthority(id="personnel-mandate", amo_id=actor.amo_id, user_id=actor.id,
        placement_id="appointment", capability="qms.car.close", valid_from=now-timedelta(days=1),
        reason="Controlled fixture")
    db.add(mandate)
    db.flush()
    assert require_subject_authority(db, user=actor, capability="qms.car.close",
        subject_user_id=reviewer.id, entity_type="PERSONNEL_AUTHORIZATION")["allowed"]
    with pytest.raises(HTTPException) as caught:
        require_subject_authority(db, user=actor, capability="qms.car.close",
            subject_user_id=actor.id, entity_type="PERSONNEL_AUTHORIZATION")
    assert caught.value.detail["error_code"] == "SELF_APPROVAL_PROHIBITED"
    mandate.revoked_at = now
    db.flush()
    with pytest.raises(HTTPException) as caught:
        require_subject_authority(db, user=actor, capability="qms.car.close",
            subject_user_id=reviewer.id, entity_type="PERSONNEL_AUTHORIZATION")
    assert caught.value.detail["error_code"] == "APPROVAL_AUTHORITY_MISSING"


def test_historical_topology_does_not_substitute_current_position(authority):
    from amodb.apps.workforce.supervisor_governance import organisation_snapshot
    db = authority[0]
    retained_at = datetime(2026, 11, 25, tzinfo=timezone.utc)
    db.add_all([
        org.WorkforceTopologyHistory(id="old-unit", amo_id="tenant", entity_type="UNIT", entity_id="unit",
            effective_at=retained_at, record={"id":"unit", "parent_id":None, "name":"Original Quality",
                "unit_type":"DEPARTMENT", "is_active":True, "legacy_department_id":"dept"}),
        org.WorkforceTopologyHistory(id="old-position", amo_id="tenant", entity_type="POSITION", entity_id="position",
            effective_at=retained_at, record={"id":"position", "canonical_title":"Original reviewer",
                "reports_to_position_id":None, "is_active":True, "management_level":"MANAGER"}),
    ])
    db.get(org.WorkforcePosition, "position").canonical_title = "Current renamed reviewer"
    db.flush()
    past = organisation_snapshot(db, amo_id="tenant", on_date=date(2026,11,26))
    assert past.topology_basis == "HISTORICAL"
    assert past.positions["position"].canonical_title == "Original reviewer"
    assert organisation_snapshot(db, amo_id="tenant").positions["position"].canonical_title == "Current renamed reviewer"
    with pytest.raises(HTTPException) as caught:
        organisation_snapshot(db, amo_id="tenant", on_date=date(2026,11,24))
    assert caught.value.detail["error_code"] == "HISTORICAL_TOPOLOGY_UNAVAILABLE"


def test_future_appointment_preserves_access_until_its_effective_date(authority, monkeypatch):
    from amodb.apps.workforce import governance_mutations as mutations, models as workforce_models
    from amodb.apps.workforce import appointment_reconciliation as reconciliation
    db, actor, profile, grant, _, appointment = authority
    Base.metadata.create_all(db.get_bind(), tables=[workforce_models.EmploymentContract.__table__])
    grant.is_primary = True
    grant.valid_to = None
    actor.position_title = "Existing title"
    old_role = actor.role
    tomorrow = date(2026, 11, 28)
    db.add(org.WorkforcePosition(id="future-position", amo_id="tenant", code="FUTURE",
        canonical_title="Future Quality manager", access_profile_id=profile.id))
    db.flush()
    monkeypatch.setattr("amodb.apps.workforce.offboarding_governance.tenant_today", lambda *a, **kw: date(2026,11,27))
    mutations._assign_position(db, amo_id="tenant", user=actor,
        payload={"position_id":"future-position", "effective_on":tomorrow}, actor_user_id=actor.id)
    assert actor.position_title == "Existing title"
    assert actor.role == old_role
    assert appointment.effective_to == date(2026,11,27)
    monkeypatch.setattr("amodb.apps.workforce.hr_people_directory._today", lambda *a, **kw: tomorrow)
    monkeypatch.setattr(reconciliation, "tenant_today", lambda *a, **kw: tomorrow)
    monkeypatch.setattr(workflow, "reconcile_pending_approvals", lambda *a, **kw: 0)
    assert reconciliation.reconcile_current_appointments(db, amo_id="tenant") == 1
    assert actor.position_title == "Future Quality manager"
    assert actor.role == models.AccountRole.QUALITY_MANAGER
    assert actor.department_id == "dept"
    assert reconciliation.reconcile_current_appointments(db, amo_id="tenant") == 0


def test_editable_setup_uses_canonical_owner_and_cannot_overwrite(authority):
    from amodb.apps.workforce.organisation_setup import OrganisationSetup, suggestions, apply_setup
    db = authority[0]
    actor = models.User(id="new-admin", amo_id="other", staff_code="NEWADMIN",
        email="new-admin@governance.invalid", first_name="New", last_name="Admin",
        full_name="New Admin", hashed_password="unused", role=models.AccountRole.TECHNICIAN,
        is_active=True, is_system_account=False, is_amo_admin=True)
    profile = models.AuthRoleDefinition(id="new-profile", code="TENANT:other:SETUP", amo_id="other",
        scope_type="TENANT", base_role_key="QUALITY_MANAGER", is_active=True, is_regulated=False)
    db.add_all([actor, profile]); db.flush()
    draft = suggestions()[0]["draft"]
    for position in draft["positions"]:
        position["value"]["access_profile_id"] = profile.id
    draft["units"][0]["value"]["name"] = "Edited company name"
    result = apply_setup(db, actor=actor, draft=OrganisationSetup.model_validate(draft))
    assert db.get(org.WorkforceOrgUnit, result["units"]["company"]).name == "Edited company name"
    assert db.query(org.WorkforcePersonPlacement).filter_by(amo_id="other").count() == 0
    assert db.query(DecisionAuthority).filter_by(amo_id="other").count() == 0
    assert db.get(workflow_models.WorkflowPolicy, result["policy_id"]).version == 1
    with pytest.raises(HTTPException) as caught:
        apply_setup(db, actor=actor, draft=OrganisationSetup.model_validate(draft))
    assert caught.value.status_code == 409


def test_management_review_requires_current_independent_mandate(authority):
    from amodb.apps.quality.management_review_router import _review_decision_authority
    db, actor, reviewer, _, _ = _approval_setup(authority)
    cap = models.AuthCapabilityDefinition(id="management-cap", code="qms.management_review.manage", module="quality")
    db.add(cap)
    db.add(models.AuthRoleCapabilityBinding(id="management-binding", role_id="profile", capability_id=cap.id, constraints_json={}))
    ctx = tenant_security.TenantContext("tenant", "tenant", actor.id, False)
    with pytest.raises(HTTPException):
        _review_decision_authority(db, ctx, {"owner_user_id":reviewer.id})
    db.add(DecisionAuthority(id="management-mandate", amo_id="tenant", user_id=actor.id,
        placement_id="appointment", capability=cap.code, valid_from=datetime.now(timezone.utc)-timedelta(days=1),
        reason="Independent review fixture"))
    db.flush()
    assert _review_decision_authority(db, ctx, {"owner_user_id":reviewer.id})["allowed"]
    with pytest.raises(HTTPException) as caught:
        _review_decision_authority(db, ctx, {"owner_user_id":actor.id})
    assert caught.value.detail["error_code"] == "SELF_APPROVAL_PROHIBITED"


def test_car_decisions_require_scoped_mandate_and_preserve_admin_view(authority):
    from types import SimpleNamespace
    from amodb.apps.quality.car_decision_authority import require_car_authority
    db, actor, subject, _, _ = _approval_setup(authority)
    car = SimpleNamespace(id="controlled-car", assigned_to_user_id=subject.id)
    with pytest.raises(HTTPException):
        require_car_authority(db, amo_id="tenant", actor_user_id=actor.id, car=car, capability="qms.car.close")
    db.add(DecisionAuthority(id="car-mandate", amo_id="tenant", user_id=actor.id,
        placement_id="appointment", capability="qms.car.close", valid_from=datetime.now(timezone.utc)-timedelta(days=1),
        reason="Scoped CAR closure test"))
    db.flush()
    assert require_car_authority(db, amo_id="tenant", actor_user_id=actor.id,
        car=car, capability="qms.car.close")["allowed"]
    actor._admin_profile_elevated = True
    actor._auth_session_id = "verified-admin-session"
    ctx = tenant_security.TenantContext.from_authenticated_user(actor, amo_id="tenant")
    assert ctx.admin_view and ctx.admin_session_id == "verified-admin-session"
    assert not tenant_security.TenantContext.from_authenticated_user(actor, amo_id="other").admin_view
    car.assigned_to_user_id = None
    assert require_car_authority(db, amo_id="tenant", actor_user_id=actor.id,
        car=car, capability="qms.car.close")["code"] == "ADMIN_VIEW"


@pytest.mark.parametrize("scope", [None, "dept"])
def test_appointment_directory_refresh_preserves_explicit_grant_scope(authority, monkeypatch, scope):
    from unittest.mock import Mock
    from amodb.apps.workforce import appointment_reconciliation as reconciliation
    db, actor, profile, grant, _, appointment = authority
    grant.is_primary = True
    grant.valid_to = None
    grant.department_id = scope
    actor.role = models.AccountRole.QUALITY_MANAGER
    actor.position_title = "Outdated directory title"
    db.flush()
    monkeypatch.setattr(reconciliation, "tenant_today", lambda *a, **kw: date(2026, 11, 27))
    monkeypatch.setattr(workflow, "reconcile_pending_approvals", lambda *a, **kw: 0)
    sync = Mock(side_effect=AssertionError("Directory refresh must not rewrite grant scope"))
    monkeypatch.setattr(reconciliation.hierarchy_roles, "sync_account_for_position", sync)
    assert reconciliation.reconcile_current_appointments(db, amo_id="tenant") == 1
    assert grant.department_id == scope
    assert reconciliation.reconcile_current_appointments(db, amo_id="tenant") == 0
    sync.assert_not_called()


@pytest.mark.parametrize("condition", ["effective", "expired", "revoked", "source_revoked", "source_inactive", "recipient_grant_expired"])
def test_delegation_rechecks_both_holders_and_current_mandate(authority, condition):
    from amodb.apps.accounts.decision_authority import resolve_authority
    db, source, profile, _, _, placement = authority
    now = datetime.now(timezone.utc)
    recipient = models.User(id="delegate", amo_id="tenant", staff_code="DELEGATE",
        email="delegate@governance.invalid", first_name="Test", last_name="Delegate",
        full_name="Test Delegate", hashed_password="unused", role=models.AccountRole.TECHNICIAN,
        is_active=True, is_system_account=False)
    grant = models.AuthUserRoleAssignment(id="delegate-grant", amo_id="tenant", user_id=recipient.id,
        role_id=profile.id, is_primary=False, valid_from=now-timedelta(days=1))
    mandate = DecisionAuthority(id="delegable", amo_id="tenant", user_id=source.id,
        placement_id=placement.id, capability="qms.car.close", valid_from=now-timedelta(days=1),
        delegable=True, record_type="CAR", reason="Controlled delegated fixture")
    delegated = AuthorityDelegation(id="delegated", amo_id="tenant", authority_id=mandate.id,
        recipient_user_id=recipient.id, valid_from=now-timedelta(hours=1), valid_to=now+timedelta(hours=1),
        approved_by_user_id=source.id, reason="Temporary controlled coverage")
    db.add_all([recipient, grant, mandate, delegated,
        org.WorkforcePersonPlacement(id="delegate-placement", amo_id="tenant", user_id=recipient.id,
            org_unit_id=placement.org_unit_id, position_id=placement.position_id,
            placement_type="PRIMARY", effective_from=date(2026,11,26))])
    if condition == "expired":
        delegated.valid_to = now-timedelta(minutes=1)
    elif condition == "revoked":
        delegated.revoked_at = now
    elif condition == "source_revoked":
        mandate.revoked_at = now
    elif condition == "source_inactive":
        source.is_active = False
    elif condition == "recipient_grant_expired":
        grant.valid_to = now-timedelta(minutes=1)
    db.flush()
    result = resolve_authority(db, user=recipient, capability="qms.car.close",
        context={"entity_type":"CAR", "org_unit_id":"unit", "department_id":"dept"})
    assert result["allowed"] is (condition == "effective")
    if result["allowed"]:
        assert result["authority_id"] == mandate.id
        assert result["delegation_id"] == delegated.id
        outside = resolve_authority(db, user=recipient, capability="qms.car.close",
            context={"entity_type":"PERSONNEL_AUTHORIZATION", "org_unit_id":"unit", "department_id":"dept"})
        assert outside["allowed"] is False


def test_dashboard_work_tracks_pending_tasks_instead_of_unread_history(authority):
    from amodb.apps.quality.dashboard_v2 import _personal_work
    from amodb.apps.quality.tenant_security import TenantContext
    from amodb.apps.tasks.models import Task, TaskStatus
    db, submitter, reviewer, executive, instance = _approval_setup(authority)
    ctx = TenantContext(amo_id="tenant", amo_code="tenant", user_id=reviewer.id, is_superuser=False)
    assert len(_personal_work(db, ctx)) == 1
    db.add_all([
        Task(id="foreign-task", amo_id="other", owner_user_id=reviewer.id, title="Foreign tenant", status=TaskStatus.OPEN, entity_type="quality_car"),
        Task(id="non-quality-task", amo_id="tenant", owner_user_id=reviewer.id, title="Another app", status=TaskStatus.OPEN, entity_type="training.plan"),
    ])
    db.flush()
    assert len(_personal_work(db, ctx)) == 1
    workflow.decide_approval(db, actor=reviewer, instance=instance, revision="revision-one", decision="APPROVE", reason="Independent evidence reviewed")
    assert _personal_work(db, ctx) == []
    # Notification history remains available independently of current work.
    assert db.query(QMSNotification).filter(QMSNotification.user_id == reviewer.id).count() == 1


def test_replacement_reassigns_pending_decision_and_retains_completed_review(authority):
    db, submitter, reviewer, executive, instance = _approval_setup(authority)
    workflow.decide_approval(db, actor=reviewer, instance=instance, revision="revision-one", decision="APPROVE", reason="Independent evidence reviewed")
    retained = db.query(workflow_models.ApprovalDecision).filter_by(actor_user_id=reviewer.id).one()
    retained_id = retained.id
    old_assignment = db.query(workflow_models.ApprovalAssignment).filter_by(reviewer_user_id=executive.id).one()
    db.get(org.WorkforcePersonPlacement, "placement-executive").effective_to = date(2026,11,26)
    replacement = models.User(id="replacement", amo_id="tenant", staff_code="REPLACEMENT",
        email="replacement@governance.invalid", first_name="Test", last_name="Replacement",
        full_name="Test Replacement", hashed_password="unused", role=models.AccountRole.ACCOUNTABLE_EXECUTIVE,
        is_active=True, is_system_account=False)
    now = datetime.now(timezone.utc)
    db.add_all([replacement,
        models.AuthUserRoleAssignment(id="replacement-grant", amo_id="tenant", user_id=replacement.id,
            role_id="profile-executive", is_primary=True, valid_from=now-timedelta(days=1)),
        org.WorkforcePersonPlacement(id="replacement-placement", amo_id="tenant", user_id=replacement.id,
            org_unit_id="unit", position_id="position-executive", placement_type="PRIMARY", effective_from=date(2026,11,27)),
        DecisionAuthority(id="replacement-authority", amo_id="tenant", user_id=replacement.id,
            placement_id="replacement-placement", capability="qms.audit.programme.approve",
            valid_from=now-timedelta(hours=1), reason="Actual replacement appointment"),
    ])
    db.flush()
    workflow.reconcile_approval(db, instance)
    assert old_assignment.status == "REASSIGNED"
    pending = db.query(workflow_models.ApprovalAssignment).filter_by(status="PENDING").one()
    assert pending.reviewer_user_id == replacement.id
    assert retained.id == retained_id and retained.actor_user_id == reviewer.id
    with pytest.raises(HTTPException):
        workflow.decide_approval(db, actor=executive, instance=instance, revision="revision-one", decision="APPROVE", reason="Former holder attempt")
    workflow.decide_approval(db, actor=replacement, instance=instance, revision="revision-one", decision="APPROVE", reason="Replacement holder evidence verified")
    assert instance.status == "APPROVED"
    assert db.query(workflow_models.ApprovalDecision).count() == 2
    assert db.get(workflow_models.ApprovalDecision, retained_id).actor_user_id == reviewer.id
