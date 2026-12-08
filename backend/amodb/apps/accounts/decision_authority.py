"""Single decision-mandate resolver shared by workflow and domain owners."""
from datetime import datetime, timezone
from fastapi import HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import lazyload
from . import models, access_control
from .authority_models import DecisionAuthority, AuthorityDelegation


def resolve_authority(db, *, user, capability, context=None):
    from ..workforce import governance_models as org
    from ..workforce.hr_people_directory import _today
    context = context or {}
    access = access_control.evaluate_capability(
        db, user=user, capability_code=capability, department_id=context.get("department_id"),
    )
    if not access.allowed:
        return {"allowed": False, "code": access.code}
    if access.code == "ADMIN_VIEW":
        return {"allowed": True, "code": "ADMIN_VIEW", "authority_id": None,
                "placement_id": None, "delegation_id": None, "grant_ids": [],
                "admin_session_id": str(getattr(user, "auth_session_id", None)
                                        or getattr(user, "_auth_session_id", "")),
                "scope": context}
    now = datetime.now(timezone.utc)
    today = _today(db, amo_id=str(user.amo_id))
    delegated = db.query(AuthorityDelegation).filter(
        AuthorityDelegation.amo_id == str(user.amo_id),
        AuthorityDelegation.recipient_user_id == str(user.id),
        AuthorityDelegation.valid_from <= now, AuthorityDelegation.valid_to > now,
        AuthorityDelegation.revoked_at.is_(None),
    ).all()
    delegated_by_id = {row.authority_id: row for row in delegated}
    authorities = db.query(DecisionAuthority).filter(
        DecisionAuthority.amo_id == str(user.amo_id), DecisionAuthority.capability == capability,
        DecisionAuthority.valid_from <= now,
        or_(DecisionAuthority.valid_to.is_(None), DecisionAuthority.valid_to > now),
        DecisionAuthority.revoked_at.is_(None),
        or_(DecisionAuthority.user_id == str(user.id), DecisionAuthority.id.in_(list(delegated_by_id))),
    ).order_by(DecisionAuthority.id).all()
    denial = "APPROVAL_AUTHORITY_MISSING"
    for authority in authorities:
        placement = db.query(org.WorkforcePersonPlacement).options(lazyload("*")).filter(
            org.WorkforcePersonPlacement.id == authority.placement_id,
            org.WorkforcePersonPlacement.amo_id == str(user.amo_id),
            org.WorkforcePersonPlacement.user_id == authority.user_id,
            org.WorkforcePersonPlacement.effective_from <= today,
            or_(org.WorkforcePersonPlacement.effective_to.is_(None), org.WorkforcePersonPlacement.effective_to >= today),
        ).first()
        if not placement:
            denial = "APPOINTMENT_INACTIVE"
            continue
        position = db.query(org.WorkforcePosition).filter(org.WorkforcePosition.id == placement.position_id,
            org.WorkforcePosition.amo_id == str(user.amo_id), org.WorkforcePosition.is_active.is_(True)).first()
        if not position or access_control._active_assignment_query(db, amo_id=str(user.amo_id),
            user_id=str(authority.user_id)).filter(models.AuthUserRoleAssignment.role_id == position.access_profile_id).first() is None:
            denial = "APPOINTMENT_INACTIVE"
            continue
        if authority.record_type and authority.record_type != context.get("entity_type"):
            denial = "OUTSIDE_AUTHORISED_SCOPE"
            continue
        # A base-scoped appointment never becomes corporate authority because
        # a caller omitted record scope. Unit scope includes descendants only.
        if placement.base_station_id and placement.base_station_id != context.get("base_station_id"):
            denial = "OUTSIDE_AUTHORISED_SCOPE"
            continue
        from ..workforce.governance_directory import descendant_ids
        unit = db.query(org.WorkforceOrgUnit).filter(
            org.WorkforceOrgUnit.amo_id == str(user.amo_id),
            org.WorkforceOrgUnit.id == placement.org_unit_id, org.WorkforceOrgUnit.is_active.is_(True),
        ).first()
        if not unit:
            continue
        if context.get("org_unit_id"):
            if context["org_unit_id"] not in descendant_ids(db, amo_id=str(user.amo_id), org_unit_id=str(unit.id)):
                denial = "OUTSIDE_AUTHORISED_SCOPE"
                continue
        elif context.get("department_id"):
            if str(unit.legacy_department_id or "") != str(context["department_id"]):
                denial = "OUTSIDE_AUTHORISED_SCOPE"
                continue
        elif unit.parent_id is not None or unit.unit_type != "COMPANY":
            denial = "OUTSIDE_AUTHORISED_SCOPE"
            continue
        delegation = delegated_by_id.get(authority.id) if authority.user_id != str(user.id) else None
        if delegation:
            source = db.query(models.User).options(lazyload("*")).filter(
                models.User.id == authority.user_id, models.User.amo_id == str(user.amo_id),
                models.User.is_active.is_(True), models.User.is_system_account.is_(False),
            ).first()
            if not authority.delegable or not source or not access_control.evaluate_capability(
                db, user=source, capability_code=capability, department_id=context.get("department_id"),
            ).allowed:
                denial = "DELEGATION_AUTHORITY_REVOKED"
                continue
        return {"allowed": True, "code": "ALLOWED", "authority_id": authority.id,
                "placement_id": placement.id, "delegation_id": delegation.id if delegation else None,
                "grant_ids": list(access.assignment_ids), "scope": context}
    return {"allowed": False, "code": denial}


def require_authority(db, *, user, capability, context=None):
    result = resolve_authority(db, user=user, capability=capability, context=context)
    if not result["allowed"]:
        raise HTTPException(403, detail={"error_code": result["code"], "capability": capability})
    return result


def require_subject_authority(db, *, user, capability, subject_user_id, entity_type):
    """Resolve a personnel decision's scope from its actual effective subject."""
    if getattr(user, "_admin_profile_elevated", False):
        return require_authority(db, user=user, capability=capability,
                                 context={"entity_type": entity_type})
    if str(user.id) == str(subject_user_id):
        raise HTTPException(403, detail={"error_code": "SELF_APPROVAL_PROHIBITED"})
    from ..workforce.supervisor_governance import organisation_snapshot
    snapshot = organisation_snapshot(db, amo_id=str(user.amo_id))
    placements = [row for row in snapshot.by_user[str(subject_user_id)] if row.placement_type == "PRIMARY"]
    if len(placements) != 1:
        raise HTTPException(409, detail={"error_code": "SUBJECT_APPOINTMENT_UNRESOLVED"})
    placement = placements[0]
    unit = snapshot.units[str(placement.org_unit_id)]
    return require_authority(db, user=user, capability=capability, context={
        "entity_type": entity_type, "org_unit_id": placement.org_unit_id,
        "department_id": unit.legacy_department_id, "base_station_id": placement.base_station_id,
    })
