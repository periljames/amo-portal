from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from amodb.apps.accounts import models as account_models
from amodb.apps.audit import services as audit_services

from .registry import WORKFLOWS


def publish_approval_policy(db, *, actor, entity_type, definition):
    """Append a validated immutable policy version under the tenant lock."""
    from sqlalchemy import func
    from .models import WorkflowPolicy
    from .schemas import ApprovalPolicyDefinition
    from ..workforce.supervisor_governance import lock_organisation
    from ..accounts.tenant_authority import is_tenant_admin
    from fastapi import HTTPException
    if not is_tenant_admin(actor):
        raise HTTPException(403, "Organisation administration is required")
    policy = ApprovalPolicyDefinition.model_validate(definition)
    required = {
        "AUDIT_PROGRAMME": ["qms.audit.programme.quality_review", "qms.audit.programme.approve"],
    }.get(entity_type)
    if required is None:
        raise HTTPException(422, "This domain has not registered its mandatory approval controls")
    actual = [stage.capability for stage in policy.stages]
    if actual != required:
        raise HTTPException(422, "Independent Quality review must precede final executive approval")
    if any(not stage.independent for stage in policy.stages):
        raise HTTPException(422, "Mandatory independent decisions cannot be disabled")
    lock_organisation(db, amo_id=str(actor.amo_id))
    for stage in policy.stages:
        if db.query(account_models.AuthCapabilityDefinition.id).filter(
            account_models.AuthCapabilityDefinition.code == stage.capability,
        ).first() is None:
            raise HTTPException(422, "A stage references an undefined capability")
        if stage.position_id:
            from ..workforce.governance_models import WorkforcePosition
            if db.query(WorkforcePosition.id).filter(WorkforcePosition.amo_id == actor.amo_id,
                    WorkforcePosition.id == stage.position_id, WorkforcePosition.is_active.is_(True)).first() is None:
                raise HTTPException(422, "A routing position is missing or outside this organisation")
        if stage.reviewer_user_ids:
            count = db.query(account_models.User.id).filter(account_models.User.amo_id == actor.amo_id,
                account_models.User.id.in_(stage.reviewer_user_ids), account_models.User.is_active.is_(True),
                account_models.User.is_system_account.is_(False)).count()
            if count != len(set(stage.reviewer_user_ids)):
                raise HTTPException(422, "The reviewer pool includes an unavailable or foreign user")
    version = (db.query(func.max(WorkflowPolicy.version)).filter(
        WorkflowPolicy.amo_id == actor.amo_id, WorkflowPolicy.entity_type == entity_type,
    ).scalar() or 0) + 1
    row = WorkflowPolicy(amo_id=actor.amo_id, entity_type=entity_type, version=version,
                         definition=policy.model_dump(), published_by_user_id=actor.id)
    db.add(row)
    db.flush()
    audit_services.log_event(db, amo_id=actor.amo_id, actor_user_id=actor.id, entity_type="workflow.policy",
        entity_id=row.id, action="PUBLISHED", after={"version": version, "definition": row.definition}, critical=True)
    return row


def _approval_stage(db, instance):
    from .models import WorkflowPolicy
    from .schemas import ApprovalPolicyDefinition
    row = db.query(WorkflowPolicy).filter(WorkflowPolicy.id == instance.policy_id,
                                         WorkflowPolicy.amo_id == instance.amo_id).one()
    policy = ApprovalPolicyDefinition.model_validate(row.definition)
    return policy, policy.stages[instance.stage_index]


def _eligible_reviewers(db, instance, stage):
    from ..workforce.supervisor_governance import organisation_snapshot
    from ..accounts.decision_authority import resolve_authority
    snapshot = organisation_snapshot(db, amo_id=instance.amo_id)
    context = instance.record_context
    if context.get("owner_appointment_unresolved"):
        return [], "OWNER_APPOINTMENT_UNRESOLVED"
    subject = context.get("owner_user_id") or instance.submitted_by_user_id
    candidates = []
    if stage.routing in {"LINE_MANAGER", "FUNCTIONAL_MANAGER"}:
        manager = snapshot.direct_manager(subject, placement_type="MATRIX" if stage.routing == "FUNCTIONAL_MANAGER" else "PRIMARY")
        if manager.code != "RESOLVED":
            return [], manager.code
        candidates = [manager.manager_user_id]
    elif stage.routing == "POSITION":
        candidates = sorted({str(row.user_id) for row in snapshot.by_position[stage.position_id]})
    else:
        candidates = sorted(set(stage.reviewer_user_ids))
    eligible = []
    from .models import ApprovalDecision, ApprovalAssignment
    prior_reviewers = {str(value) for (value,) in db.query(ApprovalDecision.actor_user_id).join(
        ApprovalAssignment, ApprovalAssignment.id == ApprovalDecision.assignment_id).filter(
        ApprovalAssignment.instance_id == instance.id,
        ApprovalAssignment.stage_index < instance.stage_index,
        ApprovalDecision.decision == "APPROVE").all()}
    prior_reviewers.update(str(value) for value in instance.record_context.get("historical_reviewers", []) if value)
    completed_reviewers = {str(value) for (value,) in db.query(ApprovalDecision.actor_user_id).join(
        ApprovalAssignment, ApprovalAssignment.id == ApprovalDecision.assignment_id).filter(
        ApprovalAssignment.instance_id == instance.id, ApprovalAssignment.stage_index == instance.stage_index,
        ApprovalDecision.decision == "APPROVE").all()}
    for user_id in candidates:
        if stage.independent and (user_id == instance.submitted_by_user_id or user_id in prior_reviewers):
            continue
        user = snapshot.users.get(user_id)
        if not user:
            continue
        authority = resolve_authority(db, user=user, capability=stage.capability, context=context)
        if authority["allowed"]:
            eligible.append((user_id, authority))
    if stage.routing != "REVIEWER_POOL" and len(eligible) > 1:
        return [], "APPROVER_AMBIGUOUS"
    if len({user_id for user_id, _ in eligible} | completed_reviewers) < stage.quorum:
        return [], "ELIGIBLE_REVIEWER_MISSING"
    return eligible, None


def reconcile_approval(db, instance):
    """Reconcile pending responsibility only; completed decisions stay immutable."""
    from datetime import datetime, timedelta, timezone
    from .models import ApprovalAssignment
    from ..tasks import models as task_models, services as task_services
    if instance.status not in {"OPEN", "BLOCKED"}:
        return
    _, stage = _approval_stage(db, instance)
    eligible, blocked = _eligible_reviewers(db, instance, stage)
    keep = {user_id for user_id, _ in eligible}
    rows = db.query(ApprovalAssignment).filter(ApprovalAssignment.amo_id == instance.amo_id,
        ApprovalAssignment.instance_id == instance.id, ApprovalAssignment.stage_index == instance.stage_index,
    ).all()
    existing = {row.reviewer_user_id: row for row in rows}
    for row in rows:
        if row.status == "PENDING" and row.reviewer_user_id not in keep:
            row.status = "REASSIGNED"
            task = db.get(task_models.Task, row.task_id)
            task_services.update_task_status(db, task=task, status=task_models.TaskStatus.CANCELLED, actor_user_id=None)
            audit_services.log_event(db, amo_id=instance.amo_id, actor_user_id=None, entity_type="workflow.assignment",
                entity_id=row.id, action="REASSIGNED", after={"reason": blocked or "AUTHORITY_CHANGED"}, critical=True)
    instance.status = "BLOCKED" if blocked else "OPEN"
    instance.updated_at = datetime.now(timezone.utc)
    instance.blocked_reason = blocked
    for user_id, authority in eligible:
        prior = existing.get(user_id)
        if prior and prior.status in {"PENDING", "DECIDED"}:
            continue
        if prior:
            # Reactivate the same pending responsibility after a temporary
            # eligibility gap; never recreate or rewrite a completed decision.
            prior.status = "PENDING"
            prior.authority_snapshot = authority
            task = db.get(task_models.Task, prior.task_id)
            task_services.update_task_status(db, task=task, status=task_models.TaskStatus.OPEN, actor_user_id=None)
            continue
        due = datetime.now(timezone.utc) + timedelta(days=stage.due_days)
        task = task_services.create_task(db, amo_id=instance.amo_id,
            title=f"{stage.label}: {context_title(instance)}"[:255], owner_user_id=user_id,
            due_at=due, entity_type="workflow.approval", entity_id=instance.id,
            metadata={"instance_id": instance.id, "stage": stage.key, "route": instance.record_context.get("route")})
        assignment = ApprovalAssignment(amo_id=instance.amo_id, instance_id=instance.id, stage_index=instance.stage_index,
            reviewer_user_id=user_id, task_id=task.id, due_at=due, authority_snapshot=authority)
        db.add(assignment)
        db.flush()
        from ..quality.models import QMSNotification, QMSNotificationSeverity
        from ..platform.saas_queue import enqueue_job
        notice = QMSNotification(amo_id=instance.amo_id, user_id=user_id,
            message=f"{stage.label}: {context_title(instance)}", severity=QMSNotificationSeverity.ACTION_REQUIRED,
            created_by_user_id=instance.submitted_by_user_id, action_url=instance.record_context.get("route"),
            action_label="Review submitted record", entity_type="APPROVAL_ASSIGNMENT", entity_id=assignment.id)
        db.add(notice)
        db.flush()
        enqueue_job(db, job_type="WORKFLOW_NOTIFICATION", tenant_id=instance.amo_id,
            payload={"notification_id": str(notice.id), "assignment_id": assignment.id},
            idempotency_key=f"approval-notification:{assignment.id}", commit=False)
    db.flush()


def context_title(instance):
    return str(instance.record_context.get("title") or instance.entity_id)


def submit_approval(db, *, actor, entity_type, entity_id, revision, context):
    from fastapi import HTTPException
    from .models import WorkflowPolicy, ApprovalInstance
    from ..accounts.tenant_authority import tenant_member
    from ..workforce.supervisor_governance import lock_organisation
    if not tenant_member(actor):
        raise HTTPException(403, "An active tenant appointment is required")
    lock_organisation(db, amo_id=str(actor.amo_id))
    pending_key = f"{entity_type}:{entity_id}"
    existing = db.query(ApprovalInstance).filter(ApprovalInstance.amo_id == actor.amo_id,
        ApprovalInstance.pending_key == pending_key).with_for_update().first()
    if existing:
        if existing.revision != revision:
            raise HTTPException(409, detail={"error_code": "RECORD_REVISION_CHANGED"})
        return existing
    policy = db.query(WorkflowPolicy).filter(WorkflowPolicy.amo_id == actor.amo_id,
        WorkflowPolicy.entity_type == entity_type).order_by(WorkflowPolicy.version.desc()).first()
    if not policy:
        raise HTTPException(409, detail={"error_code": "WORKFLOW_POLICY_MISSING"})
    row = ApprovalInstance(amo_id=actor.amo_id, entity_type=entity_type, entity_id=entity_id,
        pending_key=pending_key, revision=revision, policy_id=policy.id, submitted_by_user_id=actor.id,
        record_context={**context, "entity_type": entity_type}, stage_index=0, status="OPEN")
    db.add(row)
    db.flush()
    reconcile_approval(db, row)
    return row


def decide_approval(db, *, actor, instance, revision, decision, reason):
    from fastapi import HTTPException
    from .models import ApprovalAssignment, ApprovalDecision
    from ..tasks import models as tasks, services as task_services
    from ..accounts.decision_authority import require_authority
    from ..accounts.tenant_authority import tenant_member
    from ..workforce.supervisor_governance import lock_organisation
    if not tenant_member(actor, instance.amo_id):
        raise HTTPException(403, "The decision belongs to another tenant")
    lock_organisation(db, amo_id=instance.amo_id)
    # Domain callers lock tenant, source record, then orchestration in that order.
    # Lock the orchestration row too, so concurrent decisions serialize.
    db.refresh(instance, with_for_update=True)
    if instance.status not in {"OPEN", "BLOCKED"}:
        raise HTTPException(409, detail={"error_code": "WORKFLOW_STAGE_INVALID"})
    if revision != instance.revision:
        raise HTTPException(409, detail={"error_code": "RECORD_REVISION_CHANGED"})
    if not reason.strip() or decision not in {"APPROVE", "RETURN", "REJECT"}:
        raise HTTPException(422, "A supported decision and rationale are required")
    policy, stage = _approval_stage(db, instance)
    admin_view = bool(getattr(actor, "_admin_profile_elevated", False))
    reconcile_approval(db, instance)
    if instance.status == "BLOCKED" and not admin_view:
        raise HTTPException(409, detail={"error_code": instance.blocked_reason})
    assignment = db.query(ApprovalAssignment).filter(ApprovalAssignment.amo_id == actor.amo_id,
        ApprovalAssignment.instance_id == instance.id, ApprovalAssignment.stage_index == instance.stage_index,
        ApprovalAssignment.reviewer_user_id == actor.id, ApprovalAssignment.status == "PENDING").with_for_update().first()
    if not assignment and admin_view:
        # Admin View may take responsibility explicitly. Retain a real task,
        # assignment and decision snapshot rather than impersonating an officer.
        prior = db.query(ApprovalAssignment).filter(
            ApprovalAssignment.instance_id == instance.id,
            ApprovalAssignment.stage_index == instance.stage_index,
            ApprovalAssignment.reviewer_user_id == actor.id).first()
        if prior and prior.status == "DECIDED":
            raise HTTPException(409, detail={"error_code": "DECISION_ALREADY_RECORDED"})
        authority = require_authority(db, user=actor, capability=stage.capability, context=instance.record_context)
        if prior:
            assignment = prior
            assignment.status = "PENDING"
            assignment.authority_snapshot = authority
        else:
            task = task_services.create_task(db, amo_id=instance.amo_id,
                title=f"Admin View: {stage.label}: {context_title(instance)}"[:255],
                owner_user_id=actor.id, entity_type="workflow.approval", entity_id=instance.id,
                metadata={"admin_view": True, "stage": stage.key})
            assignment = ApprovalAssignment(amo_id=instance.amo_id, instance_id=instance.id,
                stage_index=instance.stage_index, reviewer_user_id=actor.id,
                task_id=task.id, authority_snapshot=authority)
            db.add(assignment)
            db.flush()
        instance.status = "OPEN"
        instance.blocked_reason = None
    if not assignment:
        raise HTTPException(403, detail={"error_code": "REVIEWER_NOT_ASSIGNED"})
    if stage.independent and actor.id == instance.submitted_by_user_id and not admin_view:
        raise HTTPException(403, detail={"error_code": "SELF_APPROVAL_PROHIBITED"})
    authority = require_authority(db, user=actor, capability=stage.capability, context=instance.record_context)
    db.add(ApprovalDecision(amo_id=instance.amo_id, assignment_id=assignment.id, actor_user_id=actor.id,
        decision=decision, reason=reason.strip(), authority_snapshot=authority, revision=revision))
    assignment.status = "DECIDED"
    task_services.update_task_status(db, task=db.get(tasks.Task, assignment.task_id),
                                    status=tasks.TaskStatus.DONE, actor_user_id=actor.id)
    db.flush()
    assignments = db.query(ApprovalAssignment).filter(ApprovalAssignment.instance_id == instance.id,
        ApprovalAssignment.stage_index == instance.stage_index).all()
    approved = db.query(ApprovalDecision.id).join(ApprovalAssignment,
        ApprovalAssignment.id == ApprovalDecision.assignment_id).filter(ApprovalAssignment.instance_id == instance.id,
        ApprovalAssignment.stage_index == instance.stage_index, ApprovalDecision.decision == "APPROVE").count()
    complete = decision != "APPROVE" or approved >= stage.quorum
    if complete:
        for row in assignments:
            if row.status == "PENDING":
                row.status = "CANCELLED"
                task_services.update_task_status(db, task=db.get(tasks.Task, row.task_id),
                    status=tasks.TaskStatus.CANCELLED, actor_user_id=actor.id)
        if decision != "APPROVE":
            instance.status = "RETURNED" if decision == "RETURN" else "REJECTED"
            instance.pending_key = None
        elif instance.stage_index + 1 == len(policy.stages):
            instance.status = "APPROVED"
            instance.pending_key = None
        else:
            instance.stage_index += 1
            reconcile_approval(db, instance)
    audit_services.log_event(db, amo_id=instance.amo_id, actor_user_id=actor.id, entity_type="workflow.instance",
        entity_id=instance.id, action=decision, after={"status": instance.status, "stage": stage.key,
        "revision": revision, "authority": authority}, critical=True)
    return instance


def reconcile_pending_approvals(db, *, amo_id, limit=200):
    from .models import ApprovalInstance
    from ..workforce.supervisor_governance import lock_organisation
    lock_organisation(db, amo_id=amo_id)
    from ..quality.audit_programme_approval import adopt_pending
    adopt_pending(db, amo_id=amo_id, limit=limit)
    rows = db.query(ApprovalInstance).filter(ApprovalInstance.amo_id == amo_id,
        ApprovalInstance.status.in_(["OPEN", "BLOCKED"])).order_by(ApprovalInstance.updated_at).limit(limit).with_for_update().all()
    for row in rows:
        reconcile_approval(db, row)
    return len(rows)


@dataclass
class TransitionError(Exception):
    code: str
    detail: List[Dict[str, str]]


def _extract_amo_id(db: Session, actor_user_id: Optional[str], before_obj: Any, after_obj: Any) -> Optional[str]:
    for obj in (after_obj, before_obj):
        if isinstance(obj, dict) and obj.get("amo_id"):
            return obj.get("amo_id")
        amo_id = getattr(obj, "amo_id", None)
        if amo_id:
            return amo_id

    if actor_user_id:
        user = db.query(account_models.User).filter(account_models.User.id == actor_user_id).first()
        if user:
            return user.amo_id
    return None


def apply_transition(
    db: Session,
    *,
    actor_user_id: Optional[str],
    entity_type: str,
    entity_id: str,
    from_state: str,
    to_state: str,
    before_obj: Any,
    after_obj: Any,
    correlation_id: Optional[str] = None,
    critical: bool = True,
) -> None:
    workflow = WORKFLOWS.get(entity_type)
    if not workflow:
        raise TransitionError(
            code="invalid_transition",
            detail=[{"field": "entity_type", "reason": f"No workflow registered for {entity_type}"}],
        )

    transitions = workflow.get("transitions", {})
    allowed = transitions.get(from_state, {})
    guards = allowed.get(to_state)

    if guards is None:
        raise TransitionError(
            code="invalid_transition",
            detail=[{"field": "status", "reason": f"Cannot transition from {from_state} to {to_state}"}],
        )

    failures: List[Dict[str, str]] = []
    for guard in guards:
        failures.extend(
            guard(
                db,
                before_obj=before_obj,
                after_obj=after_obj,
                from_state=from_state,
                to_state=to_state,
            )
        )

    if failures:
        raise TransitionError(code="missing_requirements", detail=failures)

    before_payload: Dict[str, Any] = {"status": from_state}
    after_payload: Dict[str, Any] = {"status": to_state}
    if isinstance(before_obj, dict):
        before_payload.update({k: v for k, v in before_obj.items() if k != "amo_id"})
    if isinstance(after_obj, dict):
        after_payload.update({k: v for k, v in after_obj.items() if k != "amo_id"})

    amo_id = _extract_amo_id(db, actor_user_id, before_obj, after_obj)
    if not amo_id:
        raise TransitionError(
            code="invalid_transition",
            detail=[{"field": "amo_id", "reason": "Unable to resolve AMO for transition"}],
        )

    audit_services.log_event(
        db,
        amo_id=amo_id,
        actor_user_id=actor_user_id,
        entity_type=entity_type,
        entity_id=entity_id,
        action="transition",
        before=before_payload,
        after=after_payload,
        correlation_id=correlation_id,
        metadata={"workflow": entity_type},
        critical=critical,
    )
