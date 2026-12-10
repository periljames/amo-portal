from __future__ import annotations

import importlib
from datetime import date, datetime, timezone
from types import SimpleNamespace

import pytest
from starlette.requests import Request
from fastapi import HTTPException

from amodb.apps.accounts import access_control, models as account_models
from amodb.apps.notifications import models as notification_models, providers as notification_providers
from amodb.apps.quality import models as quality_models
from amodb.apps.quality import people_models as quality_people_models
from amodb.apps.quality import schemas as quality_schemas

quality_router = importlib.import_module("amodb.apps.quality.router")
effectiveness_response_router = importlib.import_module("amodb.apps.quality.effectiveness_response_router")


def _req() -> Request:
    return Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1)})


def _user(db_session, amo_id: str, role: account_models.AccountRole) -> account_models.User:
    next_index = db_session.query(account_models.User).filter(account_models.User.amo_id == amo_id).count() + 1
    user = account_models.User(
        amo_id=amo_id,
        email=f"{role.value.lower()}.{next_index}@example.com",
        staff_code=f"{role.value[:4]}{next_index:02d}",
        first_name="Test",
        last_name=role.value,
        full_name="Test User",
        hashed_password="x",
        role=role,
        is_active=True,
        is_amo_admin=role == account_models.AccountRole.AMO_ADMIN,
    )
    db_session.add(user)
    db_session.commit()
    access_control.ensure_tenant_access_profiles(db_session, amo_id=amo_id)
    return user


def _seed_audit(db_session):
    amo = account_models.AMO(amo_code="AMO-WF", name="Workflow", login_slug="workflow")
    db_session.add(amo)
    db_session.commit()
    quality = _user(db_session, amo.id, account_models.AccountRole.QUALITY_MANAGER)
    tech = _user(db_session, amo.id, account_models.AccountRole.TECHNICIAN)
    db_session.add(
        quality_models.QMSAuditScope(
            amo_id=amo.id,
            code="MO",
            name="Maintenance organisation",
            party_level="FIRST_PARTY",
            default_kind=quality_models.QMSAuditKind.INTERNAL,
            is_active=True,
            is_system_default=True,
            created_by_user_id=quality.id,
        )
    )
    audit = quality_models.QMSAudit(
        amo_id=amo.id,
        domain=quality_models.QMSDomain.AMO,
        kind=quality_models.QMSAuditKind.INTERNAL,
        audit_ref="AUD-WF-1",
        reference_family="LEGACY",
        unit_code="WF",
        ref_year=date.today().year % 100,
        ref_sequence=999,
        title="Workflow Audit",
        lead_auditor_user_id=quality.id,
    )
    db_session.add(audit)
    db_session.commit()
    return amo, quality, tech, audit


def _grant_lead_auditor(db_session, *, amo_id: str, user_id: str) -> None:
    rule = quality_people_models.QualityPrivilegeRule(
        amo_id=amo_id,
        privilege_code="LEAD_AUDITOR",
        title="Lead auditor",
        privilege_type="LEAD_AUDITOR",
        is_active=True,
    )
    db_session.add(rule)
    db_session.flush()
    db_session.add(
        quality_people_models.QualityPrivilege(
            amo_id=amo_id,
            rule_id=rule.id,
            user_id=user_id,
            privilege_code=rule.privilege_code,
            scope_key="GLOBAL",
            status="ACTIVE",
            effective_from=date.today(),
        )
    )
    db_session.commit()


def test_rbac_blocks_non_quality_audit_schedule_creation(db_session):
    _, _, tech, _ = _seed_audit(db_session)
    payload = quality_schemas.QMSAuditScheduleCreate(
        domain=quality_models.QMSDomain.AMO,
        kind=quality_models.QMSAuditKind.INTERNAL,
        frequency=quality_models.QMSAuditScheduleFrequency.MONTHLY,
        title="Monthly",
        duration_days=1,
        next_due_date=date.today(),
    )
    with pytest.raises(HTTPException) as exc:
        quality_router.create_audit_schedule(payload=payload, request=_req(), db=db_session, current_user=tech)
    assert exc.value.status_code == 403


def test_car_cannot_be_created_for_non_nc_finding(db_session):
    amo, quality, _, audit = _seed_audit(db_session)
    finding = quality_models.QMSAuditFinding(
        amo_id=amo.id,
        audit_id=audit.id,
        description="Observation",
        finding_type=quality_models.QMSFindingType.OBSERVATION,
        severity=quality_models.QMSFindingSeverity.MINOR,
        level=quality_models.FindingLevel.LEVEL_3,
    )
    db_session.add(finding)
    db_session.commit()

    payload = quality_schemas.CARCreate(title="CAR", summary="S", finding_id=finding.id)
    with pytest.raises(HTTPException) as exc:
        quality_router.create_car_request(payload=payload, request=_req(), db=db_session, current_user=quality)
    assert exc.value.status_code == 400


def test_review_rejection_requires_reason_note(db_session, monkeypatch):
    amo, quality, _, audit = _seed_audit(db_session)
    # This case tests rejection-reason validation after the route's separate
    # review and decision authorization gates have succeeded.
    quality._admin_profile_elevated = True
    monkeypatch.setattr(
        "amodb.apps.quality.car_decision_authority.require_car_authority",
        lambda *args, **kwargs: {},
    )
    finding = quality_models.QMSAuditFinding(
        amo_id=amo.id,
        audit_id=audit.id,
        description="NC",
        finding_type=quality_models.QMSFindingType.NON_CONFORMITY,
        severity=quality_models.QMSFindingSeverity.MAJOR,
        level=quality_models.FindingLevel.LEVEL_2,
    )
    db_session.add(finding)
    db_session.flush()
    car = quality_models.CorrectiveActionRequest(
        amo_id=amo.id,
        program=quality_models.CARProgram.QUALITY,
        car_number="Q-2026-0001",
        title="NC CAR",
        summary="Summary",
        status=quality_models.CARStatus.PENDING_VERIFICATION,
        invite_token="tok1",
        finding_id=finding.id,
    )
    db_session.add(car)
    db_session.flush()
    response = quality_models.CARResponse(car_id=car.id, status=quality_models.CARResponseStatus.SUBMITTED)
    db_session.add(response)
    db_session.commit()

    payload = quality_schemas.CARReviewUpdate(root_cause_status="REJECTED")
    with pytest.raises(HTTPException) as exc:
        quality_router.review_car_response(car_id=car.id, payload=payload, request=_req(), db=db_session, current_user=quality)
    assert exc.value.status_code == 400


def test_ineffective_effectiveness_reopen_restores_car_finding_and_cap(db_session, monkeypatch):
    amo, quality, _, audit = _seed_audit(db_session)
    now = datetime.now(timezone.utc)
    finding = quality_models.QMSAuditFinding(
        amo_id=amo.id,
        audit_id=audit.id,
        description="Prior corrective action was verified but later proved ineffective.",
        finding_type=quality_models.QMSFindingType.NON_CONFORMITY,
        severity=quality_models.QMSFindingSeverity.MAJOR,
        level=quality_models.FindingLevel.LEVEL_2,
        closed_at=now,
        verified_at=now,
        verified_by_user_id=quality.id,
    )
    db_session.add(finding)
    db_session.flush()
    car = quality_models.CorrectiveActionRequest(
        amo_id=amo.id,
        program=quality_models.CARProgram.QUALITY,
        car_number="Q-2026-REOPEN",
        title="Effectiveness failed",
        summary="Reopen after ineffective corrective action.",
        requested_by_user_id=quality.id,
        assigned_to_user_id=quality.id,
        priority=quality_models.CARPriority.HIGH,
        status=quality_models.CARStatus.CLOSED,
        invite_token="reopen-effectiveness-token",
        finding_id=finding.id,
        capa_status="ACCEPTED",
        evidence_verified_at=now,
        closed_at=now,
        target_closure_date=date.today(),
    )
    cap = quality_models.QMSCorrectiveAction(
        amo_id=amo.id,
        finding_id=finding.id,
        corrective_action="Previous corrective action",
        status=quality_models.QMSCAPStatus.CLOSED,
        verified_at=now,
        verified_by_user_id=quality.id,
        created_by_user_id=quality.id,
        updated_by_user_id=quality.id,
    )
    db_session.add_all([car, cap])
    db_session.commit()

    created_tasks: list[dict] = []
    monkeypatch.setattr(
        effectiveness_response_router.task_services,
        "create_task",
        lambda _db, **kwargs: created_tasks.append(kwargs) or SimpleNamespace(id="task-1"),
    )

    result = effectiveness_response_router._reopen_car_for_ineffective_action(
        db_session,
        ctx=SimpleNamespace(amo_id=amo.id, user_id=quality.id),
        row=SimpleNamespace(
            id="response-action-1",
            target_source_type="CAR",
            target_source_id=str(car.id),
        ),
        reason="Effectiveness sampling found the same control failure.",
    )
    db_session.flush()

    db_session.refresh(car)
    db_session.refresh(finding)
    db_session.refresh(cap)
    assert result["prior_status"] == "CLOSED"
    assert car.status == quality_models.CARStatus.IN_PROGRESS
    assert car.closed_at is None
    assert car.evidence_verified_at is None
    assert car.capa_status == "NEEDS_EVIDENCE"
    assert "Effectiveness review reopened this CAR" in str(car.capa_review_note)
    assert finding.closed_at is None
    assert finding.verified_at is None
    assert finding.verified_by_user_id is None
    assert cap.status == quality_models.QMSCAPStatus.IN_PROGRESS
    assert cap.verified_at is None
    assert cap.verified_by_user_id is None
    assert created_tasks and created_tasks[0]["entity_id"] == str(car.id)
    log = (
        db_session.query(quality_models.CARActionLog)
        .filter(quality_models.CARActionLog.car_id == car.id)
        .order_by(quality_models.CARActionLog.created_at.desc())
        .first()
    )
    assert log is not None
    assert "ineffective corrective-action effectiveness review" in log.message


def test_evidence_required_blocks_invite_submission_without_attachment(db_session):
    amo, _, _, audit = _seed_audit(db_session)
    finding = quality_models.QMSAuditFinding(
        amo_id=amo.id,
        audit_id=audit.id,
        description="NC",
        finding_type=quality_models.QMSFindingType.NON_CONFORMITY,
        severity=quality_models.QMSFindingSeverity.MAJOR,
        level=quality_models.FindingLevel.LEVEL_2,
    )
    db_session.add(finding)
    db_session.flush()
    car = quality_models.CorrectiveActionRequest(
        amo_id=amo.id,
        program=quality_models.CARProgram.QUALITY,
        car_number="Q-2026-0002",
        title="NC CAR",
        summary="Summary",
        status=quality_models.CARStatus.OPEN,
        invite_token="tok2",
        finding_id=finding.id,
        evidence_required=True,
    )
    db_session.add(car)
    db_session.commit()

    payload = quality_schemas.CARInviteUpdate(root_cause_text="Human factor", capa_text="Retraining")
    with pytest.raises(HTTPException) as exc:
        quality_router.submit_car_from_invite(
            invite_token="tok2",
            payload=payload,
            request=_req(),
            db=db_session,
        )
    assert exc.value.status_code == 400


class _FakeProvider(notification_providers.EmailProvider):
    def __init__(self):
        self.sent = []

    def send(self, *, template_key: str, recipient: str, subject: str, context: dict, correlation_id: str | None) -> None:
        self.sent.append({
            "template_key": template_key,
            "recipient": recipient,
            "subject": subject,
            "context": context,
            "correlation_id": correlation_id,
        })


def test_schedule_creation_notifies_lead_auditor_and_auditee(db_session):
    amo, quality, _, _ = _seed_audit(db_session)
    lead = _user(db_session, amo.id, account_models.AccountRole.QUALITY_INSPECTOR)
    _grant_lead_auditor(db_session, amo_id=amo.id, user_id=lead.id)
    auditee = _user(db_session, amo.id, account_models.AccountRole.TECHNICIAN)
    payload = quality_schemas.QMSAuditScheduleCreate(
        domain=quality_models.QMSDomain.AMO,
        kind=quality_models.QMSAuditKind.INTERNAL,
        frequency=quality_models.QMSAuditScheduleFrequency.QUARTERLY,
        title="Quarterly Procurement Audit",
        duration_days=3,
        next_due_date=date.today(),
        weekend_policy="INCLUDE_WEEKEND",
        lead_auditor_user_id=lead.id,
        auditee_user_id=auditee.id,
        auditee_email=auditee.email,
        auditee="Stores",
    )

    schedule = quality_router.create_audit_schedule(payload=payload, request=_req(), db=db_session, current_user=quality)
    lead_note = (
        db_session.query(quality_models.QMSNotification)
        .filter(quality_models.QMSNotification.user_id == lead.id)
        .order_by(quality_models.QMSNotification.created_at.desc())
        .first()
    )
    auditee_note = (
        db_session.query(quality_models.QMSNotification)
        .filter(quality_models.QMSNotification.user_id == auditee.id)
        .order_by(quality_models.QMSNotification.created_at.desc())
        .first()
    )

    assert schedule.lead_auditor_user_id == lead.id
    assert lead_note is not None
    assert "assigned as lead auditor" in lead_note.message
    assert "Quarterly Procurement Audit" in lead_note.message
    assert auditee_note is not None
    assert "listed as auditee" in auditee_note.message


def test_running_schedule_does_not_send_uncontrolled_occurrence_notice(db_session, monkeypatch):
    amo, quality, _, _ = _seed_audit(db_session)
    lead = _user(db_session, amo.id, account_models.AccountRole.QUALITY_INSPECTOR)
    _grant_lead_auditor(db_session, amo_id=amo.id, user_id=lead.id)
    auditee = _user(db_session, amo.id, account_models.AccountRole.TECHNICIAN)
    fake_provider = _FakeProvider()
    monkeypatch.setattr(notification_providers, "get_email_provider", lambda: (fake_provider, True))

    schedule = quality_models.QMSAuditSchedule(
        amo_id=amo.id,
        domain=quality_models.QMSDomain.AMO,
        kind=quality_models.QMSAuditKind.INTERNAL,
        frequency=quality_models.QMSAuditScheduleFrequency.MONTHLY,
        title="Hangar Readiness Audit",
        lead_auditor_user_id=lead.id,
        auditee_user_id=auditee.id,
        auditee_email=auditee.email,
        auditee="Hangar team",
        duration_days=2,
        next_due_date=date.today(),
        created_by_user_id=quality.id,
    )
    db_session.add(schedule)
    db_session.commit()

    audit = quality_router.run_audit_schedule(schedule_id=schedule.id, request=_req(), db=db_session, current_user=quality)

    lead_note = (
        db_session.query(quality_models.QMSNotification)
        .filter(quality_models.QMSNotification.user_id == lead.id)
        .order_by(quality_models.QMSNotification.created_at.desc())
        .first()
    )
    auditee_note = (
        db_session.query(quality_models.QMSNotification)
        .filter(quality_models.QMSNotification.user_id == auditee.id)
        .order_by(quality_models.QMSNotification.created_at.desc())
        .first()
    )
    email_logs = (
        db_session.query(notification_models.EmailLog)
        .filter(notification_models.EmailLog.template_key == "qms_audit_notice_memo")
        .order_by(notification_models.EmailLog.created_at.asc())
        .all()
    )
    assert audit.lead_auditor_user_id == lead.id
    assert lead_note is None
    assert auditee_note is None
    assert email_logs == []
    assert fake_provider.sent == []


def test_legacy_issue_notice_route_requires_controlled_pdf_workflow(db_session):
    _, quality, _, audit = _seed_audit(db_session)

    with pytest.raises(HTTPException) as exc:
        quality_router.issue_audit_notice(audit_id=audit.id, db=db_session, current_user=quality)

    assert exc.value.status_code == 409
    assert exc.value.detail["code"] == "CONTROLLED_AUDIT_NOTICE_REQUIRED"
