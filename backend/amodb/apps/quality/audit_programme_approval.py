"""Audit programme adapter to the shared approval orchestrator."""
import hashlib
import json
from fastapi import HTTPException
from sqlalchemy.orm import lazyload
from amodb.apps.accounts import models as accounts
from amodb.apps.workflow import engine
from amodb.apps.workflow.models import ApprovalInstance, ApprovalAssignment, ApprovalDecision


def revision(programme):
    excluded = {"status", "submitted_by_user_id", "submitted_at", "quality_reviewed_by_user_id",
                "quality_reviewed_at", "approved_by_user_id", "approved_at", "activated_at", "closed_at",
                "updated_by_user_id", "updated_at", "created_at", "created_by_user_id"}
    content = {column.name: getattr(programme, column.name) for column in programme.__table__.columns
               if column.name not in excluded}
    content["items"] = sorted([
        {column.name: getattr(item, column.name) for column in item.__table__.columns
         if column.name not in {"updated_at", "created_at", "updated_by_user_id", "created_by_user_id"}}
        for item in programme.items
    ], key=lambda item: str(item["id"]))
    return hashlib.sha256(json.dumps(content, sort_keys=True, default=str).encode()).hexdigest()


def actor(db, ctx):
    user = db.query(accounts.User).options(lazyload("*")).filter(accounts.User.id == ctx.user_id,
        accounts.User.amo_id == ctx.amo_id, accounts.User.is_active.is_(True), accounts.User.is_system_account.is_(False)).first()
    if ctx.is_superuser or user is None:
        raise HTTPException(403, "A tenant appointee must perform this action")
    user._admin_profile_elevated = ctx.admin_view
    user._auth_session_id = ctx.admin_session_id
    return user


def current(db, programme):
    return db.query(ApprovalInstance).filter(ApprovalInstance.amo_id == programme.amo_id,
        ApprovalInstance.entity_type == "AUDIT_PROGRAMME", ApprovalInstance.entity_id == str(programme.id),
        ApprovalInstance.status.in_(["OPEN", "BLOCKED"])).with_for_update().first()


def submit(db, programme, ctx):
    from amodb.apps.workforce.supervisor_governance import organisation_snapshot
    snapshot = organisation_snapshot(db, amo_id=ctx.amo_id)
    owner_id = str(programme.owner_user_id or ctx.user_id)
    placements = [row for row in snapshot.by_user[owner_id] if row.placement_type == "PRIMARY"]
    if len(placements) != 1:
        raise HTTPException(409, detail={"error_code": "OWNER_APPOINTMENT_UNRESOLVED"})
    placement = placements[0]
    unit = snapshot.units[str(placement.org_unit_id)]
    return engine.submit_approval(db, actor=actor(db, ctx), entity_type="AUDIT_PROGRAMME",
        entity_id=str(programme.id), revision=revision(programme), context={
            "title": programme.title, "owner_user_id": owner_id,
            "org_unit_id": str(placement.org_unit_id), "department_id": unit.legacy_department_id,
            "base_station_id": placement.base_station_id,
            "route": f"/maintenance/{ctx.amo_code}/quality/audits/program?tab=approval&programme={programme.id}",
        })


def decide(db, programme, ctx, *, capability, decision, reason, expected_revision):
    instance = current(db, programme)
    if instance is None:
        raise HTTPException(409, detail={"error_code": "APPROVAL_ASSIGNMENT_MISSING"})
    if expected_revision != instance.revision:
        raise HTTPException(409, detail={"error_code": "RECORD_REVISION_CHANGED", "message": "Reload the submitted revision before deciding"})
    _, stage = engine._approval_stage(db, instance)
    if stage.capability != capability:
        raise HTTPException(409, detail={"error_code": "WORKFLOW_STAGE_INVALID"})
    before_stage = instance.stage_index
    result = engine.decide_approval(db, actor=actor(db, ctx), instance=instance,
        revision=revision(programme), decision=decision, reason=reason)
    if decision == "APPROVE" and result.stage_index == before_stage and result.status != "APPROVED":
        return False
    return True


def summary(db, programme):
    row = db.query(ApprovalInstance).filter(ApprovalInstance.amo_id == programme.amo_id,
        ApprovalInstance.entity_type == "AUDIT_PROGRAMME", ApprovalInstance.entity_id == str(programme.id),
    ).order_by(ApprovalInstance.created_at.desc()).first()
    if row is None:
        return None
    _, stage = engine._approval_stage(db, row)
    assignments = db.query(ApprovalAssignment).filter(ApprovalAssignment.amo_id == programme.amo_id,
        ApprovalAssignment.instance_id == row.id).all()
    current_user_id = (db.info.get("quality_tenant_context") or (None, None))[1]
    assigned = any(a.reviewer_user_id == current_user_id and a.stage_index == row.stage_index
                   and a.status == "PENDING" for a in assignments)
    allowed = False
    if row.status in {"OPEN", "BLOCKED"}:
        from ..accounts.decision_authority import resolve_authority
        user = db.query(accounts.User).options(lazyload("*")).filter(accounts.User.id == current_user_id,
            accounts.User.amo_id == programme.amo_id, accounts.User.is_active.is_(True)).first()
        if user:
            user._admin_profile_elevated = bool(db.info.get("quality_admin_view"))
        allowed = bool(user and (assigned or getattr(user, "_admin_profile_elevated", False))
                       and resolve_authority(db, user=user, capability=stage.capability,
                                                  context=row.record_context)["allowed"])
    return {"id": row.id, "status": row.status, "revision": row.revision,
            "stage": stage.key, "stage_label": stage.label, "blocked_reason": row.blocked_reason,
            "stage_capability": stage.capability, "available_actions": ["APPROVE", "RETURN"] if allowed else [],
            "reviewer_user_ids": [a.reviewer_user_id for a in assignments
                                  if a.stage_index == row.stage_index and a.status == "PENDING"]}


def adopt_pending(db, *, amo_id, limit=200):
    """Attach retained pre-migration submissions without inventing decisions."""
    from .audit_programme_models import QualityAuditProgramme
    from ..workflow.models import WorkflowPolicy
    from ..workforce.supervisor_governance import organisation_snapshot
    from sqlalchemy import exists
    policy = db.query(WorkflowPolicy).filter(WorkflowPolicy.amo_id == amo_id,
        WorkflowPolicy.entity_type == "AUDIT_PROGRAMME").order_by(WorkflowPolicy.version.desc()).first()
    if policy is None:
        return
    rows = db.query(QualityAuditProgramme).filter(QualityAuditProgramme.amo_id == amo_id,
        QualityAuditProgramme.status == "UNDER_REVIEW", QualityAuditProgramme.submitted_by_user_id.isnot(None),
        ~exists().where(ApprovalInstance.amo_id == amo_id, ApprovalInstance.entity_type == "AUDIT_PROGRAMME",
                        ApprovalInstance.entity_id == QualityAuditProgramme.id)).limit(limit).with_for_update().all()
    if not rows:
        return
    snapshot = organisation_snapshot(db, amo_id=amo_id)
    from urllib.parse import quote
    tenant = db.query(accounts.AMO).options(lazyload("*")).filter(accounts.AMO.id == amo_id).one()
    for row in rows:
        owners = [placement for placement in snapshot.by_user[str(row.owner_user_id)] if placement.placement_type == "PRIMARY"]
        context = {"title": row.title, "owner_user_id": row.owner_user_id,
                   "owner_appointment_unresolved": len(owners) != 1,
                   "entity_type": "AUDIT_PROGRAMME", "route": f"/maintenance/{quote(tenant.amo_code, safe='')}/quality/audits/program?tab=approval&programme={row.id}",
                   "historical_reviewers": [row.quality_reviewed_by_user_id] if row.quality_reviewed_at else []}
        if len(owners) == 1:
            owner = owners[0]
            context.update(org_unit_id=owner.org_unit_id, base_station_id=owner.base_station_id,
                           department_id=snapshot.units[str(owner.org_unit_id)].legacy_department_id)
        instance = ApprovalInstance(amo_id=amo_id, entity_type="AUDIT_PROGRAMME", entity_id=str(row.id),
            revision=revision(row), pending_key=f"AUDIT_PROGRAMME:{row.id}", policy_id=policy.id,
            status="BLOCKED", stage_index=1 if row.quality_reviewed_at else 0,
            submitted_by_user_id=row.submitted_by_user_id, record_context=context,
            blocked_reason="OWNER_APPOINTMENT_UNRESOLVED" if len(owners) != 1 else "RECONCILIATION_REQUIRED")
        db.add(instance)
        db.flush()
