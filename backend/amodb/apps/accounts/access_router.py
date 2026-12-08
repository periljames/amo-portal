"""Tenant role framework and current-user access context endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, selectinload
from pydantic import BaseModel, Field, model_validator
from datetime import datetime, timezone

from amodb.database import get_db
from amodb.security import get_current_active_user, require_admin
from amodb.apps.audit import services as audit_services

from . import access_control, models, schemas


admin_router = APIRouter(tags=["accounts_access"])
context_router = APIRouter(tags=["accounts_access"])


class AuthorityCreate(BaseModel):
    placement_id: str = Field(max_length=36)
    capability: str = Field(max_length=120)
    valid_from: datetime
    valid_to: datetime | None = None
    delegable: bool = False
    record_type: str | None = Field(default=None, max_length=64)
    reason: str = Field(min_length=3, max_length=2000)

    @model_validator(mode="after")
    def dates(self):
        if self.valid_from.tzinfo is None or (self.valid_to is not None and self.valid_to.tzinfo is None):
            raise ValueError("Authority dates require a timezone")
        if self.valid_to is not None and self.valid_to <= self.valid_from:
            raise ValueError("Authority expiry must follow its start")
        return self


class DelegationCreate(BaseModel):
    authority_id: str = Field(max_length=36)
    recipient_user_id: str = Field(max_length=36)
    valid_from: datetime
    valid_to: datetime
    reason: str = Field(min_length=3, max_length=2000)

    @model_validator(mode="after")
    def dates(self):
        if self.valid_from.tzinfo is None or self.valid_to.tzinfo is None or self.valid_to <= self.valid_from:
            raise ValueError("Delegation requires a bounded period with timezone-aware dates")
        return self


class GovernanceReason(BaseModel):
    reason: str = Field(min_length=3, max_length=2000)


def _governance_context(db, user):
    from ..quality.tenant_security import set_postgres_tenant_context
    from ..workforce.supervisor_governance import lock_organisation
    if not user.amo_id or user.is_superuser:
        raise HTTPException(403, "Use a tenant administration appointment")
    set_postgres_tenant_context(db, amo_id=str(user.amo_id), user_id=str(user.id))
    lock_organisation(db, amo_id=str(user.amo_id))


def _governance_read(row):
    return {column.name: getattr(row, column.name) for column in row.__table__.columns}


@admin_router.get("/decision-authorities")
def list_decision_authorities(db: Session = Depends(get_db), current_user: models.User = Depends(require_admin),
                             limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0)):
    from .authority_models import DecisionAuthority
    _governance_context(db, current_user)
    query = db.query(DecisionAuthority).filter(DecisionAuthority.amo_id == current_user.amo_id)
    return {"items": [_governance_read(row) for row in query.order_by(DecisionAuthority.valid_from.desc()).offset(offset).limit(limit)],
            "total": query.count()}


@admin_router.post("/decision-authorities", status_code=201)
def create_decision_authority(body: AuthorityCreate, db: Session = Depends(get_db), current_user: models.User = Depends(require_admin)):
    from .authority_models import DecisionAuthority
    from ..workforce.governance_models import WorkforcePersonPlacement, WorkforcePosition
    _governance_context(db, current_user)
    placement = db.query(WorkforcePersonPlacement).filter(WorkforcePersonPlacement.id == body.placement_id,
        WorkforcePersonPlacement.amo_id == current_user.amo_id).first()
    if not placement:
        raise HTTPException(404, "Appointment not found")
    target = db.query(models.User).filter(models.User.id == placement.user_id, models.User.amo_id == current_user.amo_id,
        models.User.is_active.is_(True), models.User.is_system_account.is_(False)).first()
    position = db.query(WorkforcePosition).filter(WorkforcePosition.id == placement.position_id,
        WorkforcePosition.amo_id == current_user.amo_id, WorkforcePosition.is_active.is_(True)).first()
    if not target or not position or not position.access_profile_id:
        raise HTTPException(409, "Resolve the active appointment and linked access profile first")
    grant = db.query(models.AuthRoleCapabilityBinding.id).join(models.AuthCapabilityDefinition,
        models.AuthCapabilityDefinition.id == models.AuthRoleCapabilityBinding.capability_id).filter(
        models.AuthRoleCapabilityBinding.role_id == position.access_profile_id,
        models.AuthCapabilityDefinition.code == body.capability).first()
    if not grant:
        raise HTTPException(409, "The appointment profile does not contain this capability")
    if body.valid_from.date() < placement.effective_from or (placement.effective_to and (
        body.valid_to is None or body.valid_to.date() > placement.effective_to)):
        raise HTTPException(422, "Authority must remain inside the appointment period")
    row = DecisionAuthority(amo_id=current_user.amo_id, user_id=placement.user_id,
        granted_by_user_id=current_user.id, **body.model_dump())
    db.add(row)
    db.flush()
    audit_services.log_event(db, amo_id=current_user.amo_id, actor_user_id=current_user.id,
        entity_type="accounts.decision_authority", entity_id=row.id, action="GRANTED",
        after={"placement_id": row.placement_id, "capability": row.capability, "reason": body.reason}, critical=True)
    db.commit()
    return _governance_read(row)


@context_router.get("/decision-authorities")
def current_decision_authorities(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_active_user)):
    from .authority_models import DecisionAuthority
    _governance_context(db, current_user)
    return {"items": [_governance_read(row) for row in db.query(DecisionAuthority).filter(
        DecisionAuthority.amo_id == current_user.amo_id, DecisionAuthority.user_id == current_user.id,
        DecisionAuthority.revoked_at.is_(None)).order_by(DecisionAuthority.valid_from.desc()).limit(100)]}


@admin_router.post("/decision-authorities/{authority_id}/revoke")
def revoke_decision_authority(authority_id: str, body: GovernanceReason, db: Session = Depends(get_db),
                             current_user: models.User = Depends(require_admin)):
    from .authority_models import DecisionAuthority
    from ..workflow.engine import reconcile_pending_approvals
    _governance_context(db, current_user)
    row = db.query(DecisionAuthority).filter(DecisionAuthority.amo_id == current_user.amo_id,
        DecisionAuthority.id == authority_id).with_for_update().first()
    if not row:
        raise HTTPException(404, "Authority not found")
    if not row.revoked_at:
        row.revoked_at, row.revoked_by_user_id = datetime.now(timezone.utc), current_user.id
        audit_services.log_event(db, amo_id=current_user.amo_id, actor_user_id=current_user.id,
            entity_type="accounts.decision_authority", entity_id=row.id, action="REVOKED",
            after={"reason": body.reason}, critical=True)
        db.flush()
        reconcile_pending_approvals(db, amo_id=current_user.amo_id)
    db.commit()
    return _governance_read(row)


@context_router.get("/authority-delegations")
def list_authority_delegations(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_active_user)):
    from .authority_models import AuthorityDelegation, DecisionAuthority
    from .tenant_authority import is_tenant_admin
    _governance_context(db, current_user)
    query = db.query(AuthorityDelegation).join(DecisionAuthority, DecisionAuthority.id == AuthorityDelegation.authority_id).filter(
        AuthorityDelegation.amo_id == current_user.amo_id, DecisionAuthority.amo_id == current_user.amo_id)
    if not is_tenant_admin(current_user):
        from sqlalchemy import or_
        query = query.filter(or_(AuthorityDelegation.recipient_user_id == current_user.id, DecisionAuthority.user_id == current_user.id))
    return {"items": [_governance_read(row) for row in query.order_by(AuthorityDelegation.valid_to.desc()).limit(100)]}


@context_router.post("/authority-delegations", status_code=201)
def create_authority_delegation(body: DelegationCreate, db: Session = Depends(get_db),
                               current_user: models.User = Depends(get_current_active_user)):
    from .authority_models import AuthorityDelegation, DecisionAuthority
    from .decision_authority import resolve_authority
    from ..workforce.governance_models import WorkforcePersonPlacement
    _governance_context(db, current_user)
    source = db.query(DecisionAuthority).filter(DecisionAuthority.id == body.authority_id,
        DecisionAuthority.amo_id == current_user.amo_id, DecisionAuthority.user_id == current_user.id,
        DecisionAuthority.delegable.is_(True), DecisionAuthority.revoked_at.is_(None)).first()
    if not source or body.recipient_user_id == current_user.id:
        raise HTTPException(403, "Only the authority holder can delegate an expressly delegable mandate")
    placement = db.query(WorkforcePersonPlacement).filter(WorkforcePersonPlacement.id == source.placement_id,
        WorkforcePersonPlacement.amo_id == current_user.amo_id).one()
    target = db.query(models.User).filter(models.User.id == body.recipient_user_id, models.User.amo_id == current_user.amo_id,
        models.User.is_active.is_(True), models.User.is_system_account.is_(False)).first()
    from ..workforce.governance_models import WorkforceOrgUnit
    unit = db.query(WorkforceOrgUnit).filter(WorkforceOrgUnit.id == placement.org_unit_id,
        WorkforceOrgUnit.amo_id == current_user.amo_id).one()
    context = {"org_unit_id": placement.org_unit_id, "department_id": unit.legacy_department_id,
               "base_station_id": placement.base_station_id, "entity_type": source.record_type}
    if not target or not resolve_authority(db, user=current_user, capability=source.capability, context=context)["allowed"]:
        raise HTTPException(403, "The delegating authority is not currently effective")
    if not access_control.evaluate_capability(db, user=target, capability_code=source.capability,
                                              department_id=unit.legacy_department_id).allowed:
        raise HTTPException(403, "The recipient lacks an eligible capability and appointment")
    start = source.valid_from.replace(tzinfo=timezone.utc) if source.valid_from.tzinfo is None else source.valid_from
    end = source.valid_to.replace(tzinfo=timezone.utc) if source.valid_to and source.valid_to.tzinfo is None else source.valid_to
    if body.valid_from < start or (end and body.valid_to > end):
        raise HTTPException(422, "Delegation cannot exceed its original authority period")
    row = AuthorityDelegation(amo_id=current_user.amo_id, approved_by_user_id=current_user.id, **body.model_dump())
    db.add(row)
    db.flush()
    audit_services.log_event(db, amo_id=current_user.amo_id, actor_user_id=current_user.id,
        entity_type="accounts.authority_delegation", entity_id=row.id, action="GRANTED",
        after={"authority_id": source.id, "recipient_user_id": target.id, "reason": body.reason}, critical=True)
    db.commit()
    return _governance_read(row)


@context_router.post("/authority-delegations/{delegation_id}/revoke")
def revoke_authority_delegation(delegation_id: str, body: GovernanceReason, db: Session = Depends(get_db),
                               current_user: models.User = Depends(get_current_active_user)):
    from .authority_models import AuthorityDelegation, DecisionAuthority
    from .tenant_authority import is_tenant_admin
    from ..workflow.engine import reconcile_pending_approvals
    _governance_context(db, current_user)
    row = db.query(AuthorityDelegation).filter(AuthorityDelegation.amo_id == current_user.amo_id,
        AuthorityDelegation.id == delegation_id).with_for_update().first()
    if not row:
        raise HTTPException(404, "Delegation not found")
    source = db.query(DecisionAuthority).filter(DecisionAuthority.amo_id == current_user.amo_id,
        DecisionAuthority.id == row.authority_id).one()
    if not is_tenant_admin(current_user) and source.user_id != current_user.id:
        raise HTTPException(403, "Only the holder or organisation administrator can revoke this delegation")
    if not row.revoked_at:
        row.revoked_at, row.revoked_by_user_id = datetime.now(timezone.utc), current_user.id
        audit_services.log_event(db, amo_id=current_user.amo_id, actor_user_id=current_user.id,
            entity_type="accounts.authority_delegation", entity_id=row.id, action="REVOKED",
            after={"reason": body.reason}, critical=True)
        db.flush()
        reconcile_pending_approvals(db, amo_id=current_user.amo_id)
    db.commit()
    return _governance_read(row)


@admin_router.get("/approval-policies")
def list_approval_policies(db: Session = Depends(get_db), current_user: models.User = Depends(require_admin)):
    from ..workflow.models import WorkflowPolicy
    _governance_context(db, current_user)
    return {"items": [_governance_read(row) for row in db.query(WorkflowPolicy).filter(
        WorkflowPolicy.amo_id == current_user.amo_id).order_by(WorkflowPolicy.version.desc()).limit(100)]}


from ..workflow.schemas import ApprovalPolicyDefinition


@admin_router.post("/approval-policies/{entity_type}", status_code=201)
def publish_approval_policy(entity_type: str, body: ApprovalPolicyDefinition,
    db: Session = Depends(get_db), current_user: models.User = Depends(require_admin)):
    from ..workflow.engine import publish_approval_policy as publish
    _governance_context(db, current_user)
    row = publish(db, actor=current_user, entity_type=entity_type, definition=body.model_dump())
    db.commit()
    return _governance_read(row)


@admin_router.get("/users/{user_id}/effective-access")
def inspect_effective_access(user_id: str, department_id: str | None = None,
    db: Session = Depends(get_db), current_user: models.User = Depends(require_admin)):
    _governance_context(db, current_user)
    target = db.query(models.User).filter(models.User.id == user_id, models.User.amo_id == current_user.amo_id).first()
    if not target:
        raise HTTPException(404, "Person not found in this organisation")
    codes = [code for (code,) in db.query(models.AuthCapabilityDefinition.code).order_by(models.AuthCapabilityDefinition.code)]
    decisions = access_control.effective_capability_decisions(db, user=target, capability_codes=codes, department_id=department_id)
    return {"user_id": user_id, "name": target.full_name, "department_id": department_id,
            "capabilities": [{"capability": code, **decision.__dict__} for code, decision in decisions.items()]}


@context_router.get("/delegation-recipients")
def delegation_recipients(authority_id: str, search: str = Query(default="", max_length=120),
    db: Session = Depends(get_db), current_user: models.User = Depends(get_current_active_user)):
    from .authority_models import DecisionAuthority
    _governance_context(db, current_user)
    source = db.query(DecisionAuthority).filter(DecisionAuthority.amo_id == current_user.amo_id,
        DecisionAuthority.id == authority_id, DecisionAuthority.user_id == current_user.id,
        DecisionAuthority.delegable.is_(True), DecisionAuthority.revoked_at.is_(None)).first()
    if source is None:
        raise HTTPException(403, "An owned, delegable authority is required")
    query = db.query(models.User).filter(models.User.amo_id == current_user.amo_id,
        models.User.is_active.is_(True), models.User.is_system_account.is_(False), models.User.id != current_user.id)
    if search:
        query = query.filter(models.User.full_name.ilike(f"%{search}%"))
    from ..workforce.governance_models import WorkforcePersonPlacement, WorkforceOrgUnit
    placement = db.query(WorkforcePersonPlacement).filter(WorkforcePersonPlacement.id == source.placement_id,
        WorkforcePersonPlacement.amo_id == current_user.amo_id).one()
    unit = db.query(WorkforceOrgUnit).filter(WorkforceOrgUnit.id == placement.org_unit_id,
        WorkforceOrgUnit.amo_id == current_user.amo_id).one()
    # Restrict the pool in SQL before its display limit: an arbitrary first
    # hundred personnel must not hide a later eligible manager.
    from sqlalchemy import exists, or_
    grant, role = models.AuthUserRoleAssignment, models.AuthRoleDefinition
    binding, capability = models.AuthRoleCapabilityBinding, models.AuthCapabilityDefinition
    now = datetime.now(timezone.utc)
    query = query.filter(exists().where(
        grant.user_id == models.User.id, grant.amo_id == current_user.amo_id,
        grant.role_id == role.id, role.amo_id == current_user.amo_id, role.is_active.is_(True),
        role.scope_type == "TENANT", binding.role_id == role.id, binding.capability_id == capability.id,
        capability.code == source.capability,
        or_(grant.department_id.is_(None), grant.department_id == unit.legacy_department_id),
        or_(grant.valid_from.is_(None), grant.valid_from <= now),
        or_(grant.valid_to.is_(None), grant.valid_to > now),
    ))
    candidates = query.order_by(models.User.full_name, models.User.id).limit(100).all()
    return {"items": [{"id": target.id, "name": target.full_name} for target in candidates
        if access_control.evaluate_capability(db, user=target, capability_code=source.capability,
                                              department_id=unit.legacy_department_id).allowed], "limit": 100}


@context_router.get("/access-context/evaluate", response_model=access_control.CapabilityDecision)
def evaluate_current_access(
    capability: str = Query(min_length=1, max_length=120),
    department_id: str | None = Query(default=None, max_length=36),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user),
):
    """Explain a current grant; this does not perform a controlled decision."""
    tenant_id = _tenant_id(current_user)
    try:
        if department_id is not None and db.query(models.Department.id).filter(
            models.Department.id == department_id,
            models.Department.amo_id == tenant_id,
            models.Department.is_active.is_(True),
        ).first() is None:
            return access_control.CapabilityDecision(False, "OUTSIDE_AUTHORISED_SCOPE")
        return access_control.evaluate_capability(
            db, user=current_user, capability_code=capability, department_id=department_id,
        )
    except SQLAlchemyError as exc:
        raise HTTPException(status_code=503, detail="Effective access could not be verified.") from exc


def _tenant_id(current_user: models.User, requested_amo_id: str | None = None) -> str:
    if requested_amo_id and current_user.is_superuser:
        value = requested_amo_id
    else:
        value = getattr(current_user, "effective_amo_id", None) or current_user.amo_id
    if requested_amo_id and not current_user.is_superuser and str(requested_amo_id) != str(value):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tenant administrators cannot inspect another tenant's access framework.",
        )
    if not value:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Select a tenant before managing its access profiles.",
        )
    return str(value)


def _profile_read(db: Session, row: models.AuthRoleDefinition) -> schemas.TenantAccessProfileRead:
    try:
        base_role = models.AccountRole(row.base_role_key)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Access profile {row.tenant_code or row.id} has an invalid base persona.",
        ) from exc
    return schemas.TenantAccessProfileRead(
        id=str(row.id),
        amo_id=str(row.amo_id),
        code=str(row.tenant_code or row.code),
        display_name=str(row.display_name or row.tenant_code or row.code),
        base_role_key=base_role,
        category=str(row.category or "CUSTOM"),
        reports_to_role_code=row.reports_to_role_code,
        description=row.description,
        is_system=bool(row.is_system),
        is_regulated=bool(row.is_regulated),
        is_editable=bool(row.is_editable),
        is_active=bool(row.is_active),
        version=int(row.version or 1),
        module_permissions=access_control.profile_module_permissions(row),
        assigned_user_count=access_control.profile_assignment_count(db, profile_id=str(row.id)),
        capability_codes=sorted(binding.capability.code for binding in row.capabilities if binding.capability),
    )


def _framework(db: Session, *, amo_id: str) -> schemas.TenantAccessFrameworkRead:
    rows = db.query(models.AuthRoleDefinition).filter(
        models.AuthRoleDefinition.amo_id == amo_id,
    ).options(
        selectinload(models.AuthRoleDefinition.capabilities).selectinload(
            models.AuthRoleCapabilityBinding.capability
        )
    ).order_by(
        models.AuthRoleDefinition.is_regulated.desc(),
        models.AuthRoleDefinition.category.asc(),
        models.AuthRoleDefinition.display_name.asc(),
    ).all()
    return schemas.TenantAccessFrameworkRead(
        modules=[
            schemas.AccessModuleRead(
                code=code, label=label, category=category, description=description
            )
            for code, label, category, description in access_control.MODULE_CATALOGUE
        ],
        profiles=[_profile_read(db, row) for row in rows],
        initialized=bool(rows),
        missing_standard_role_count=len(set(access_control.TEMPLATES_BY_CODE)-{row.tenant_code for row in rows}),
    )


@admin_router.get(
    "/access-framework",
    response_model=schemas.TenantAccessFrameworkRead,
    summary="List tenant access profiles and module catalogue",
)
def get_access_framework(
    amo_id: str | None = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_admin),
):
    return _framework(db, amo_id=_tenant_id(current_user, amo_id))


@admin_router.post(
    "/access-framework/initialize",
    response_model=schemas.TenantAccessFrameworkInitializeResult,
    summary="Apply the AMO/MRO organization and access-profile framework",
)
def initialize_access_framework(
    amo_id: str | None = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_admin),
):
    tenant_id = _tenant_id(current_user, amo_id)
    try:
        outcome = access_control.ensure_tenant_access_profiles(db, amo_id=tenant_id)
        audit_services.log_event(
            db,
            amo_id=tenant_id,
            actor_user_id=str(current_user.id),
            entity_type="accounts.access_framework",
            entity_id=tenant_id,
            action="INITIALIZED",
            after=outcome,
            metadata={"module": "accounts", "basis": "KCAR_2025_LN20_AMO_STRUCTURE"},
            critical=True,
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    return schemas.TenantAccessFrameworkInitializeResult(**outcome)


@admin_router.post(
    "/access-profiles",
    response_model=schemas.TenantAccessProfileRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a tenant access profile",
)
def create_access_profile(
    payload: schemas.TenantAccessProfileCreate,
    amo_id: str | None = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_admin),
):
    tenant_id = _tenant_id(current_user, amo_id)
    try:
        row = access_control.create_access_profile(
            db,
            amo_id=tenant_id,
            tenant_code=payload.code,
            display_name=payload.display_name,
            base_role_key=payload.base_role_key.value,
            category=payload.category,
            description=payload.description,
            reports_to_role_code=payload.reports_to_role_code,
            module_permissions=payload.module_permissions,
            actor_user_id=str(current_user.id),
        )
        audit_services.log_event(
            db,
            amo_id=tenant_id,
            actor_user_id=str(current_user.id),
            entity_type="accounts.access_profile",
            entity_id=str(row.id),
            action="CREATED",
            after={"code": row.tenant_code, "base_role_key": row.base_role_key},
            metadata={"module": "accounts"},
            critical=True,
        )
        db.commit()
        db.refresh(row)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception:
        db.rollback()
        raise
    return _profile_read(db, row)


@admin_router.put(
    "/access-profiles/{profile_id}",
    response_model=schemas.TenantAccessProfileRead,
    summary="Update tenant terminology and module access",
)
def update_access_profile(
    profile_id: str,
    payload: schemas.TenantAccessProfileUpdate,
    amo_id: str | None = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_admin),
):
    tenant_id = _tenant_id(current_user, amo_id)
    row = db.query(models.AuthRoleDefinition).filter(
        models.AuthRoleDefinition.id == profile_id,
        models.AuthRoleDefinition.amo_id == tenant_id,
    ).options(selectinload(models.AuthRoleDefinition.capabilities)).with_for_update().first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Access profile not found")
    before = {
        "display_name": row.display_name,
        "base_role_key": row.base_role_key,
        "module_permissions": access_control.profile_module_permissions(row),
        "is_active": row.is_active,
        "version": row.version,
    }
    try:
        row = access_control.update_access_profile(
            db,
            profile=row,
            display_name=payload.display_name,
            description=payload.description,
            category=payload.category,
            reports_to_role_code=payload.reports_to_role_code,
            base_role_key=payload.base_role_key.value if payload.base_role_key else None,
            module_permissions=payload.module_permissions,
            is_active=payload.is_active,
            expected_version=payload.expected_version,
            actor_user_id=str(current_user.id),
            update_fields=set(payload.model_fields_set),
        )
        audit_services.log_event(
            db,
            amo_id=tenant_id,
            actor_user_id=str(current_user.id),
            entity_type="accounts.access_profile",
            entity_id=str(row.id),
            action="UPDATED",
            before=before,
            after={
                "display_name": row.display_name,
                "base_role_key": row.base_role_key,
                "module_permissions": access_control.profile_module_permissions(row),
                "is_active": row.is_active,
                "version": row.version,
            },
            metadata={"module": "accounts"},
            critical=True,
        )
        db.commit()
        db.refresh(row)
    except ValueError as exc:
        db.rollback()
        code = status.HTTP_409_CONFLICT if "changed" in str(exc) else status.HTTP_400_BAD_REQUEST
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    except Exception:
        db.rollback()
        raise
    return _profile_read(db, row)


@admin_router.put(
    "/users/{user_id}/access-profile",
    response_model=schemas.UserRead,
    summary="Assign a user's primary tenant access profile",
)
def assign_user_access_profile(
    user_id: str,
    payload: schemas.UserAccessProfileAssignment,
    amo_id: str | None = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_admin),
):
    tenant_id = _tenant_id(current_user, amo_id)
    user = db.query(models.User).filter(
        models.User.id == user_id,
        models.User.amo_id == tenant_id,
    ).with_for_update().first()
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    try:
        profile = access_control.assign_primary_access_profile(
            db,
            user=user,
            profile_id=payload.access_profile_id,
            actor_user_id=str(current_user.id),
        )
        audit_services.log_event(
            db,
            amo_id=tenant_id,
            actor_user_id=str(current_user.id),
            entity_type="accounts.user_access_profile",
            entity_id=str(user.id),
            action="ASSIGNED",
            after={"access_profile_id": profile.id, "base_role_key": profile.base_role_key},
            metadata={"module": "accounts"},
            critical=True,
        )
        db.commit()
        db.refresh(user)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception:
        db.rollback()
        raise
    return access_control.attach_user_access(db, user)


@context_router.get(
    "/access-profiles",
    response_model=list[schemas.TenantAccessProfileOptionRead],
    summary="List active tenant access profiles for governed selectors",
)
def list_active_access_profiles(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user),
):
    tenant_id = _tenant_id(current_user)
    rows = db.query(models.AuthRoleDefinition).filter(
        models.AuthRoleDefinition.amo_id == tenant_id,
        models.AuthRoleDefinition.is_active.is_(True),
    ).order_by(
        models.AuthRoleDefinition.category.asc(),
        models.AuthRoleDefinition.display_name.asc(),
        models.AuthRoleDefinition.tenant_code.asc(),
    ).all()
    result: list[schemas.TenantAccessProfileOptionRead] = []
    for row in rows:
        try:
            base_role = models.AccountRole(row.base_role_key)
        except (TypeError, ValueError):
            continue
        if base_role in {models.AccountRole.SUPERUSER, models.AccountRole.AMO_ADMIN}:
            continue
        result.append(schemas.TenantAccessProfileOptionRead(
            id=str(row.id),
            code=str(row.tenant_code or row.code),
            display_name=str(row.display_name or row.tenant_code or row.code),
            base_role_key=base_role,
            category=str(row.category or "CUSTOM"),
            is_regulated=bool(row.is_regulated),
        ))
    return result


@context_router.get(
    "/access-context",
    response_model=schemas.UserAccessContextRead,
    summary="Return the signed-in user's effective tenant access context",
)
def get_access_context(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user),
):
    access_control.attach_user_access(db, current_user)
    return schemas.UserAccessContextRead(
        user_id=str(current_user.id),
        access_profile_id=getattr(current_user, "access_profile_id", None),
        access_profile_name=str(getattr(current_user, "access_profile_name", None) or current_user.role.value),
        base_role_key=current_user.role,
        is_amo_admin=bool(current_user.is_amo_admin),
        is_superuser=bool(current_user.is_superuser),
        capability_codes=list(getattr(current_user, "capability_codes", [])),
        module_access=dict(getattr(current_user, "module_access", {})),
    )
