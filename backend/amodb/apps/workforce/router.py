# backend/amodb/apps/workforce/router.py
from __future__ import annotations

from datetime import date, datetime
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from fastapi.responses import PlainTextResponse
from sqlalchemy.exc import IntegrityError
from sqlalchemy import or_
from sqlalchemy.orm import Session, lazyload

from ...database import get_db
from ...security import get_current_active_user
from ..accounts import models as account_models
from ..resilience import command_service
from . import models, permissions, schemas, services

router = APIRouter(prefix="/workforce", tags=["workforce"])


def _amo(user: account_models.User) -> str:
    return services.effective_amo_id(user)


def _error(
    detail: str,
    *,
    error_code: str = "WORKFORCE_VALIDATION_ERROR",
    status_code: int = status.HTTP_400_BAD_REQUEST,
    conflicts: Optional[list[dict]] = None,
    retryable: bool = False,
) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail={
            "detail": detail,
            "error_code": error_code,
            "field_errors": {},
            "conflicts": conflicts or [],
            "retryable": retryable,
        },
    )


def _commit(db: Session, row=None):
    try:
        db.commit()
        if row is not None:
            db.refresh(row)
        return row
    except IntegrityError as exc:
        db.rollback()
        raise _error("A workforce record with the same identity already exists.", error_code="WORKFORCE_CONFLICT", status_code=409) from exc


def _permission(db: Session, user: account_models.User, code: permissions.PermissionCode, *, department_id: Optional[str] = None, base_station_id: Optional[str] = None) -> None:
    permissions.require_permission(db, user=user, permission=code, department_id=department_id, base_station_id=base_station_id)


@router.get("/permissions/current", response_model=schemas.CurrentPermissionsRead)
def current_permissions(
    response: Response,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    response.headers["Pragma"] = "no-cache"
    response.headers["Vary"] = "Authorization, Cookie"
    response.headers["X-Workforce-Permissions-Source"] = "live"
    return schemas.CurrentPermissionsRead(user_id=current_user.id, permissions=permissions.permissions_for_user(db, user=current_user))


MANAGER_DELEGABLE = {"leave.review", "overtime.approve", "timesheet.approve", "attendance.manage", "roster.view_department", "roster.edit", "roster.allocate_work"}


def _access_administrator(db, actor):
    if permissions.has_permission(db,user=actor,permission=permissions.PermissionCode.WORKFORCE_MANAGE_CONTRACTS):return True
    _permission(db,actor,permissions.PermissionCode.WORKFORCE_MANAGE_PERMISSIONS,department_id=actor.department_id)
    if not actor.department_id:raise HTTPException(403,"Assign a department before delegating team permissions")
    return False


def _guard_team_grant(db, actor, payload, *, check_period=True):
    if _access_administrator(db,actor):return
    try:target=services._require_user(db,amo_id=_amo(actor),user_id=payload.user_id)
    except ValueError as exc:raise HTTPException(404,"Employee not found in this tenant") from exc
    if target.id==actor.id or target.department_id!=actor.department_id or payload.department_id!=actor.department_id:
        raise HTTPException(403,"Manage permissions only for other employees in your department")
    if payload.permission_code not in MANAGER_DELEGABLE or not permissions.has_permission(db,user=actor,permission=payload.permission_code,department_id=payload.department_id,base_station_id=payload.base_station_id):
        raise HTTPException(403,"You cannot delegate this permission")
    if check_period:
        if payload.effective_to is None:raise HTTPException(422,"Set an expiry for delegated team access")
        if payload.effective_to < date.today() or (payload.effective_from and payload.effective_from < date.today()):raise HTTPException(422,"Delegated access cannot be backdated")
        for code in [permissions.PermissionCode.WORKFORCE_MANAGE_PERMISSIONS.value,payload.permission_code]:
            if permissions._default_scope_allows(db,user=actor,permission_code=code,department_id=payload.department_id,base_station_id=payload.base_station_id):continue
            sources=[row for row in permissions._active_grants(db,amo_id=_amo(actor),user_id=actor.id,permission_code=code,department_id=payload.department_id,base_station_id=payload.base_station_id) if row.effect==models.PermissionEffect.GRANT]
            if not sources or (all(row.effective_to for row in sources) and payload.effective_to>max(row.effective_to for row in sources)):
                raise HTTPException(403,"Delegated access must expire within your own permission period")


@router.get("/permissions/catalogue")
def permission_catalogue(db: Session = Depends(get_db), current_user: account_models.User = Depends(get_current_active_user)):
    broad=_access_administrator(db,current_user)
    departments=db.query(account_models.Department).filter(account_models.Department.amo_id==_amo(current_user))
    if not broad:departments=departments.filter(account_models.Department.id==current_user.department_id)
    codes=permissions.ALL_PERMISSIONS if broad else {code for code in MANAGER_DELEGABLE if permissions.has_permission(db,user=current_user,permission=code,department_id=current_user.department_id)}
    bases=db.query(services.foundation_models.BaseStation).filter(services.foundation_models.BaseStation.amo_id==_amo(current_user),services.foundation_models.BaseStation.is_active.is_(True)).all()
    return {"permissions": sorted(codes), "tenant_wide":broad,"departments":[{"id":row.id,"name":row.name} for row in departments.all()],"bases":[{"id":row.id,"name":row.name} for row in bases]}


@router.get("/permission-recipients")
def permission_recipients(search:str=Query("",max_length=100),db:Session=Depends(get_db),current_user:account_models.User=Depends(get_current_active_user)):
    broad=_access_administrator(db,current_user)
    people=db.query(account_models.User).filter(account_models.User.amo_id==_amo(current_user),account_models.User.is_active.is_(True),account_models.User.is_system_account.is_(False))
    if not broad:people=people.filter(account_models.User.department_id==current_user.department_id,account_models.User.id!=current_user.id)
    if search.strip():people=people.filter(account_models.User.full_name.ilike("%"+search.strip()+"%"))
    return [{"id":row.id,"name":row.full_name} for row in people.order_by(account_models.User.full_name).limit(100)]


@router.get("/permission-grants", response_model=list[schemas.PermissionGrantRead])
def permission_grants(
    user_id: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    broad=_access_administrator(db,current_user)
    rows=services.list_permission_grants(db, amo_id=_amo(current_user), user_id=user_id)
    if not broad:
        ids={r[0] for r in db.query(account_models.User.id).filter(account_models.User.amo_id==_amo(current_user),account_models.User.department_id==current_user.department_id)}
        rows=[r for r in rows if r.department_id==current_user.department_id and r.user_id in ids and r.permission_code in MANAGER_DELEGABLE]
    return rows


@router.post("/permission-grants", response_model=schemas.PermissionGrantRead, status_code=status.HTTP_201_CREATED)
def create_permission_grant(
    payload: schemas.PermissionGrantCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _guard_team_grant(db,current_user,payload)
    try:
        row = services.create_permission_grant(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        return _commit(db, row)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="WORKFORCE_PERMISSION_GRANT_INVALID") from exc


@router.delete("/permission-grants/{grant_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_permission_grant(
    grant_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    broad=_access_administrator(db,current_user)
    row = db.query(models.WorkforcePermissionGrant).filter(models.WorkforcePermissionGrant.amo_id == _amo(current_user), models.WorkforcePermissionGrant.id == grant_id).first()
    if not row:
        raise _error("Permission grant not found", error_code="WORKFORCE_PERMISSION_GRANT_NOT_FOUND", status_code=404)
    if not broad:
        _guard_team_grant(db,current_user,row,check_period=False)
        if row.granted_by_user_id!=current_user.id:raise HTTPException(403,"Only an administrator can remove another person's permission override")
    services.delete_permission_grant(db, row=row, actor_user_id=current_user.id)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Employment contracts
# ---------------------------------------------------------------------------


@router.get("/employment-contracts", response_model=schemas.Page[schemas.EmploymentContractRead])
def list_employment_contracts(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    user_id: Optional[str] = Query(default=None),
    employment_status: Optional[models.EmploymentStatus] = Query(default=None),
    base_station_id: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None, max_length=255),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    if not permissions.has_permission(db, user=current_user, permission=permissions.PermissionCode.WORKFORCE_VIEW_SENSITIVE):
        user_id = current_user.id
    return services.list_contracts(
        db,
        amo_id=_amo(current_user),
        page_number=page,
        page_size=page_size,
        user_id=user_id,
        employment_status=employment_status,
        base_station_id=base_station_id,
        search=search,
    )


@router.post("/employment-contracts", response_model=schemas.EmploymentContractRead, status_code=status.HTTP_201_CREATED)
def create_employment_contract(
    payload: schemas.EmploymentContractCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.WORKFORCE_MANAGE_CONTRACTS)
    try:
        row = services.create_contract(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return services.serialize_contract(services.get_contract(db, amo_id=_amo(current_user), contract_id=row.id))
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="EMPLOYMENT_CONTRACT_INVALID", conflicts=[{"user_id": payload.user_id}]) from exc


@router.get("/employment-contracts/{contract_id}", response_model=schemas.EmploymentContractRead)
def get_employment_contract(
    contract_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = services.get_contract(db, amo_id=_amo(current_user), contract_id=contract_id)
    if not row:
        raise _error("Employment contract not found", error_code="EMPLOYMENT_CONTRACT_NOT_FOUND", status_code=404)
    if row.user_id != current_user.id:
        _permission(db, current_user, permissions.PermissionCode.WORKFORCE_VIEW_SENSITIVE)
    return services.serialize_contract(row)


@router.patch("/employment-contracts/{contract_id}", response_model=schemas.EmploymentContractRead)
def patch_employment_contract(
    contract_id: str,
    payload: schemas.EmploymentContractUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.WORKFORCE_MANAGE_CONTRACTS)
    row = services.get_contract(db, amo_id=_amo(current_user), contract_id=contract_id)
    if not row:
        raise _error("Employment contract not found", error_code="EMPLOYMENT_CONTRACT_NOT_FOUND", status_code=404)
    try:
        services.update_contract(db, row=row, actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return services.serialize_contract(services.get_contract(db, amo_id=_amo(current_user), contract_id=row.id))
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="EMPLOYMENT_CONTRACT_INVALID", conflicts=[{"contract_id": contract_id}]) from exc


# ---------------------------------------------------------------------------
# Work patterns
# ---------------------------------------------------------------------------


@router.get("/work-patterns", response_model=list[schemas.WorkPatternRead])
def list_work_patterns(
    response: Response,
    include_inactive: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ROSTER_VIEW_DEPARTMENT)
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    response.headers["Pragma"] = "no-cache"
    return services.list_patterns(db, amo_id=_amo(current_user), include_inactive=include_inactive)


@router.post("/work-patterns", response_model=schemas.WorkPatternRead, status_code=status.HTTP_201_CREATED)
def create_work_pattern(
    payload: schemas.WorkPatternCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ROSTER_MANAGE_PATTERNS)
    try:
        row = services.create_pattern(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return services.serialize_pattern(services.get_pattern(db, amo_id=_amo(current_user), pattern_id=row.id))
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="WORK_PATTERN_INVALID") from exc


@router.get("/work-patterns/{pattern_id}", response_model=schemas.WorkPatternRead)
def get_work_pattern(
    pattern_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ROSTER_VIEW_DEPARTMENT)
    row = services.get_pattern(db, amo_id=_amo(current_user), pattern_id=pattern_id)
    if not row:
        raise _error("Work pattern not found", error_code="WORK_PATTERN_NOT_FOUND", status_code=404)
    return services.serialize_pattern(row)


@router.patch("/work-patterns/{pattern_id}", response_model=schemas.WorkPatternRead)
def patch_work_pattern(
    pattern_id: str,
    payload: schemas.WorkPatternUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ROSTER_MANAGE_PATTERNS)
    row = services.get_pattern(db, amo_id=_amo(current_user), pattern_id=pattern_id)
    if not row:
        raise _error("Work pattern not found", error_code="WORK_PATTERN_NOT_FOUND", status_code=404)
    try:
        services.update_pattern(db, row=row, actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return services.serialize_pattern(services.get_pattern(db, amo_id=_amo(current_user), pattern_id=row.id))
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="WORK_PATTERN_INVALID") from exc


@router.delete("/work-patterns/{pattern_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_work_pattern(
    pattern_id: str,
    payload: schemas.WorkPatternDeleteRequest,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ROSTER_MANAGE_PATTERNS)
    row = services.get_pattern(db, amo_id=_amo(current_user), pattern_id=pattern_id)
    if not row:
        raise _error("Work pattern not found", error_code="WORK_PATTERN_NOT_FOUND", status_code=404)
    try:
        services.delete_pattern(
            db,
            row=row,
            actor_user_id=current_user.id,
            reason=payload.reason,
        )
        db.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    except ValueError as exc:
        db.rollback()
        raise _error(
            str(exc),
            error_code="WORK_PATTERN_DELETE_BLOCKED",
            status_code=409,
            conflicts=[{"pattern_id": pattern_id, "action": "RETIRE"}],
        ) from exc


@router.get("/work-pattern-assignments", response_model=list[schemas.EmployeeWorkPatternAssignmentRead])
def list_work_pattern_assignments(
    user_id: Optional[str] = Query(default=None),
    pattern_id: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ROSTER_VIEW_DEPARTMENT)
    return services.list_pattern_assignments(db, amo_id=_amo(current_user), user_id=user_id, pattern_id=pattern_id)


@router.post("/work-pattern-assignments", response_model=schemas.EmployeeWorkPatternAssignmentRead, status_code=status.HTTP_201_CREATED)
def create_work_pattern_assignment(
    payload: schemas.EmployeeWorkPatternAssignmentCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.WORKFORCE_ASSIGN_PATTERNS)
    try:
        row = services.assign_pattern(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return services.list_pattern_assignments(db, amo_id=_amo(current_user), user_id=row.user_id, pattern_id=row.work_pattern_id)[0]
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="WORK_PATTERN_ASSIGNMENT_INVALID") from exc


@router.patch("/work-pattern-assignments/{assignment_id}", response_model=schemas.EmployeeWorkPatternAssignmentRead)
def patch_work_pattern_assignment(
    assignment_id: str,
    payload: schemas.EmployeeWorkPatternAssignmentUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.WORKFORCE_ASSIGN_PATTERNS)
    row = db.query(models.EmployeeWorkPatternAssignment).filter(
        models.EmployeeWorkPatternAssignment.amo_id == _amo(current_user),
        models.EmployeeWorkPatternAssignment.id == assignment_id,
    ).first()
    if not row:
        raise _error("Work pattern assignment not found", error_code="WORK_PATTERN_ASSIGNMENT_NOT_FOUND", status_code=404)
    try:
        updated = services.update_pattern_assignment(db, row=row, actor_user_id=current_user.id, payload=payload)
        db.commit()
        refreshed = services.list_pattern_assignments(db, amo_id=_amo(current_user), user_id=updated.user_id)
        return next(item for item in refreshed if item.id == updated.id)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="WORK_PATTERN_ASSIGNMENT_INVALID") from exc


@router.delete("/work-pattern-assignments/{assignment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_work_pattern_assignment(
    assignment_id: str,
    payload: schemas.EmployeeWorkPatternAssignmentDeleteRequest,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.WORKFORCE_ASSIGN_PATTERNS)
    row = db.query(models.EmployeeWorkPatternAssignment).filter(
        models.EmployeeWorkPatternAssignment.amo_id == _amo(current_user),
        models.EmployeeWorkPatternAssignment.id == assignment_id,
    ).first()
    if not row:
        raise _error("Work pattern assignment not found", error_code="WORK_PATTERN_ASSIGNMENT_NOT_FOUND", status_code=404)
    try:
        services.delete_pattern_assignment(db, row=row, actor_user_id=current_user.id, reason=payload.reason)
        db.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="WORK_PATTERN_ASSIGNMENT_DELETE_FAILED") from exc


@router.post("/work-patterns/{pattern_id}/preview", response_model=schemas.PatternPreviewResponse)
def preview_work_pattern(
    pattern_id: str,
    payload: schemas.PatternPreviewRequest,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ROSTER_MANAGE_PATTERNS)
    try:
        return services.preview_patterns(db, amo_id=_amo(current_user), payload=payload, pattern_id=pattern_id)
    except ValueError as exc:
        raise _error(str(exc), error_code="WORK_PATTERN_PREVIEW_INVALID") from exc


# ---------------------------------------------------------------------------
# Leave and availability
# ---------------------------------------------------------------------------


@router.get("/leave-types", response_model=list[schemas.LeaveTypeRead])
def list_leave_types(
    include_inactive: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    rows = services.list_leave_types(db, amo_id=_amo(current_user), include_inactive=include_inactive)
    db.commit()
    return [services.serialize_leave_type(db, row, user_id=current_user.id) for row in rows]


@router.post("/leave-types", response_model=schemas.LeaveTypeRead, status_code=status.HTTP_201_CREATED)
def create_leave_type(
    payload: schemas.LeaveTypeCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_MANAGE_BALANCES)
    try:
        return _commit(db, services.create_leave_type(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload))
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_TYPE_INVALID") from exc


@router.patch("/leave-types/{leave_type_id}", response_model=schemas.LeaveTypeRead)
def patch_leave_type(
    leave_type_id: str,
    payload: schemas.LeaveTypeUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_MANAGE_BALANCES)
    row = db.query(models.LeaveType).filter(models.LeaveType.amo_id == _amo(current_user), models.LeaveType.id == leave_type_id).first()
    if not row:
        raise _error("Leave type not found", error_code="LEAVE_TYPE_NOT_FOUND", status_code=404)
    services.update_leave_type(db, row=row, actor_user_id=current_user.id, payload=payload)
    return _commit(db, row)


@router.get("/leave-balances", response_model=list[schemas.LeaveBalanceRead])
def list_leave_balances(
    user_id: Optional[str] = Query(default=None),
    leave_year: Optional[int] = Query(default=None, ge=2000, le=2200),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    if not permissions.has_permission(db, user=current_user, permission=permissions.PermissionCode.LEAVE_MANAGE_BALANCES):
        user_id = current_user.id
    return services.list_balances(db, amo_id=_amo(current_user), user_id=user_id, leave_year=leave_year)


@router.post("/leave-balances/initialize")
def initialize_leave_balances(payload: schemas.InitializeLeaveBalances, db: Session = Depends(get_db), current_user: account_models.User = Depends(get_current_active_user)):
    from .leave_entitlements import initialize_balances
    manages = permissions.has_permission(db, user=current_user, permission=permissions.PermissionCode.LEAVE_MANAGE_BALANCES)
    if not manages:
        _permission(db, current_user, permissions.PermissionCode.LEAVE_REQUEST)
        if payload.user_id != current_user.id or payload.carry_forward:
            raise _error("Employees may initialize only their own annual entitlement; HR decides carry-forward", error_code="LEAVE_INITIALIZE_DENIED", status_code=403)
        amo = db.query(account_models.AMO).filter(account_models.AMO.id == _amo(current_user)).first()
        current_year = datetime.now(services.calculations.get_zone(getattr(amo, "time_zone", None) or "UTC")).year
        if payload.leave_year != current_year:
            raise _error("HR must initialize other leave years", error_code="LEAVE_INITIALIZE_DENIED", status_code=403)
    try:
        result = initialize_balances(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        if not payload.preview:
            db.commit()
        return result
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_INITIALIZE_INVALID") from exc


@router.get("/leave-balance-employees")
def leave_balance_employees(q: str = Query("", max_length=80), db: Session = Depends(get_db), current_user: account_models.User = Depends(get_current_active_user)):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_MANAGE_BALANCES)
    query = db.query(account_models.User).filter(account_models.User.amo_id == _amo(current_user), account_models.User.is_active.is_(True))
    if q.strip():
        pattern = "%" + q.strip() + "%"
        query = query.filter(or_(account_models.User.full_name.ilike(pattern), account_models.User.staff_code.ilike(pattern)))
    return [{"id": u.id, "name": u.full_name, "staff_code": u.staff_code} for u in query.order_by(account_models.User.full_name, account_models.User.id).limit(25).all()]


@router.post("/leave-balances", response_model=schemas.LeaveBalanceRead, status_code=201)
def create_leave_balance(payload: schemas.LeaveBalanceCreate, db: Session = Depends(get_db), current_user: account_models.User = Depends(get_current_active_user)):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_MANAGE_BALANCES)
    try:
        user = db.query(account_models.User).options(lazyload("*")).filter(account_models.User.id == payload.user_id, account_models.User.amo_id == _amo(current_user), account_models.User.is_active.is_(True)).with_for_update(of=account_models.User).first()
        kind = db.query(models.LeaveType).filter(models.LeaveType.id == payload.leave_type_id, models.LeaveType.amo_id == _amo(current_user), models.LeaveType.is_active.is_(True)).first()
        if not user or not kind:
            raise ValueError("Choose an active employee and leave type in this organisation")
        row = db.query(models.EmployeeLeaveBalance).options(lazyload("*")).filter_by(amo_id=_amo(current_user), user_id=user.id, leave_type_id=kind.id, leave_year=payload.leave_year).with_for_update(of=models.EmployeeLeaveBalance).first()
        if row:
            raise _error("A balance already exists for this employee, type and year. Edit that balance instead.", error_code="LEAVE_BALANCE_EXISTS", status_code=409)
        from datetime import date
        on_date = date.today() if date.today().year == payload.leave_year else date(payload.leave_year, 1, 1)
        contract = services.active_contract_for_user(db, amo_id=_amo(current_user), user_id=user.id, on_date=on_date)
        policy = schemas.LeaveEntitlementPolicy.model_validate(kind.entitlement_policy_json or {})
        daily = getattr(contract, "standard_daily_minutes", None) or policy.default_day_minutes
        row = models.EmployeeLeaveBalance(amo_id=_amo(current_user), user_id=user.id, leave_type_id=kind.id, leave_year=payload.leave_year, policy_snapshot_json={"day_minutes":daily,"manual_allocation":True})
        db.add(row); db.flush()
        services.update_balance(db, row=row, actor_user_id=current_user.id, payload=schemas.LeaveBalanceUpdate(allocated_minutes=payload.allocated_minutes, carried_minutes=payload.carried_minutes, adjustment_minutes=payload.adjustment_minutes))
        _commit(db, row)
        return services.serialize_balance(row)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_BALANCE_INVALID") from exc


@router.patch("/leave-balances/{balance_id}", response_model=schemas.LeaveBalanceRead)
def patch_leave_balance(
    balance_id: str,
    payload: schemas.LeaveBalanceUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_MANAGE_BALANCES)
    row = db.query(models.EmployeeLeaveBalance).options(
        selectinload(models.EmployeeLeaveBalance.user),
        selectinload(models.EmployeeLeaveBalance.leave_type),
    ).filter(models.EmployeeLeaveBalance.amo_id == _amo(current_user), models.EmployeeLeaveBalance.id == balance_id).with_for_update(of=models.EmployeeLeaveBalance).first()
    if not row:
        raise _error("Leave balance not found", error_code="LEAVE_BALANCE_NOT_FOUND", status_code=404)
    services.update_balance(db, row=row, actor_user_id=current_user.id, payload=payload)
    _commit(db, row)
    return services.serialize_balance(row)


@router.get("/leave-requests", response_model=schemas.Page[schemas.LeaveRequestRead])
def list_leave_requests(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    user_id: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    request_status: Optional[models.LeaveRequestStatus] = Query(default=None, alias="status"),
    from_date: Optional[date] = Query(default=None, alias="from"),
    to_date: Optional[date] = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    if not permissions.any_permission(db, user=current_user, permissions=[permissions.PermissionCode.LEAVE_REVIEW, permissions.PermissionCode.LEAVE_APPROVE]):
        user_id = current_user.id
        department_id = None
    return services.list_leave_requests(db, amo_id=_amo(current_user), page_number=page, page_size=page_size, user_id=user_id, department_id=department_id, request_status=request_status, from_date=from_date, to_date=to_date, actor=current_user)


@router.get("/leave-requests/export")
def export_leave_requests(
    user_id: Optional[str] = Query(default=None),
    department_id: Optional[str] = Query(default=None),
    request_status: Optional[models.LeaveRequestStatus] = Query(default=None, alias="status"),
    from_date: Optional[date] = Query(default=None, alias="from"),
    to_date: Optional[date] = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    if not permissions.any_permission(db, user=current_user, permissions=[permissions.PermissionCode.LEAVE_REVIEW, permissions.PermissionCode.LEAVE_APPROVE]):
        user_id = current_user.id
        department_id = None
    result = services.list_leave_requests(
        db,
        amo_id=_amo(current_user),
        page_number=1,
        page_size=10_000,
        user_id=user_id,
        department_id=department_id,
        request_status=request_status,
        from_date=from_date,
        to_date=to_date,
        actor=current_user,
    )
    return PlainTextResponse(
        services.leave_requests_export_csv(result.items),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=workforce-leave-requests.csv"},
    )


@router.post("/leave-requests", response_model=schemas.LeaveRequestRead, status_code=status.HTTP_201_CREATED)
def create_leave_request(
    payload: schemas.LeaveRequestCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_REQUEST)
    try:
        row = services.create_leave_request(db, amo_id=_amo(current_user), actor=current_user, payload=payload)
        if payload.submit_immediately:
            services.submit_leave_request(db, row=row, actor=current_user)
        _commit(db, row)
        return services.serialize_leave_request(db, services.get_leave_request(db, amo_id=_amo(current_user), request_id=row.id), actor=current_user)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_REQUEST_INVALID") from exc


@router.get("/leave-requests/{request_id}", response_model=schemas.LeaveRequestRead)
def get_leave_request(
    request_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = services.get_leave_request(db, amo_id=_amo(current_user), request_id=request_id)
    if not row:
        raise _error("Leave request not found", error_code="LEAVE_REQUEST_NOT_FOUND", status_code=404)
    if row.user_id != current_user.id:
        _permission(db, current_user, permissions.PermissionCode.LEAVE_REVIEW, department_id=getattr(row.user, "department_id", None))
    return services.serialize_leave_request(db, row, actor=current_user)


@router.patch("/leave-requests/{request_id}", response_model=schemas.LeaveRequestRead)
def patch_leave_request(
    request_id: str,
    payload: schemas.LeaveRequestUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = services.get_leave_request(db, amo_id=_amo(current_user), request_id=request_id)
    if not row:
        raise _error("Leave request not found", error_code="LEAVE_REQUEST_NOT_FOUND", status_code=404)
    try:
        services.update_leave_request(db, row=row, actor=current_user, payload=payload)
        _commit(db, row)
        return services.serialize_leave_request(db, services.get_leave_request(db, amo_id=_amo(current_user), request_id=row.id), actor=current_user)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_REQUEST_INVALID") from exc


@router.post("/leave-requests/{request_id}/submit", response_model=schemas.LeaveRequestRead)
def submit_leave_request(
    request_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = services.get_leave_request(db, amo_id=_amo(current_user), request_id=request_id)
    if not row:
        raise _error("Leave request not found", error_code="LEAVE_REQUEST_NOT_FOUND", status_code=404)
    try:
        services.submit_leave_request(db, row=row, actor=current_user)
        _commit(db, row)
        return services.serialize_leave_request(db, services.get_leave_request(db, amo_id=_amo(current_user), request_id=row.id), actor=current_user)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_SUBMIT_FAILED") from exc


@router.post("/leave-requests/{request_id}/supervisor-approve", response_model=schemas.LeaveRequestRead)
def supervisor_approve_leave(
    request_id: str,
    payload: schemas.WorkflowDecision,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_REVIEW)
    row = services.get_leave_request(db, amo_id=_amo(current_user), request_id=request_id)
    if not row:
        raise _error("Leave request not found", error_code="LEAVE_REQUEST_NOT_FOUND", status_code=404)
    try:
        services.supervisor_approve_leave(db, row=row, actor=current_user, comment=payload.comment)
        _commit(db, row)
        return services.serialize_leave_request(db, services.get_leave_request(db, amo_id=_amo(current_user), request_id=row.id), actor=current_user)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_SUPERVISOR_APPROVAL_FAILED") from exc


@router.post("/leave-requests/{request_id}/hr-approve", response_model=schemas.LeaveRequestRead)
def hr_approve_leave(
    request_id: str,
    payload: schemas.WorkflowDecision,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_APPROVE)
    row = services.get_leave_request(db, amo_id=_amo(current_user), request_id=request_id)
    if not row:
        raise _error("Leave request not found", error_code="LEAVE_REQUEST_NOT_FOUND", status_code=404)
    try:
        services.hr_approve_leave(db, row=row, actor=current_user, comment=payload.comment)
        _commit(db, row)
        return services.serialize_leave_request(db, services.get_leave_request(db, amo_id=_amo(current_user), request_id=row.id), actor=current_user)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_HR_APPROVAL_FAILED") from exc


@router.post("/leave-requests/{request_id}/reject", response_model=schemas.LeaveRequestRead)
def reject_leave(
    request_id: str,
    payload: schemas.WorkflowDecision,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.LEAVE_REVIEW)
    row = services.get_leave_request(db, amo_id=_amo(current_user), request_id=request_id)
    if not row:
        raise _error("Leave request not found", error_code="LEAVE_REQUEST_NOT_FOUND", status_code=404)
    try:
        services.reject_leave(db, row=row, actor=current_user, reason=payload.reason or payload.comment)
        _commit(db, row)
        return services.serialize_leave_request(db, services.get_leave_request(db, amo_id=_amo(current_user), request_id=row.id), actor=current_user)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_REJECTION_FAILED") from exc


@router.post("/leave-requests/{request_id}/cancel", response_model=schemas.LeaveRequestRead)
def cancel_leave(
    request_id: str,
    payload: schemas.WorkflowDecision,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = services.get_leave_request(db, amo_id=_amo(current_user), request_id=request_id)
    if not row:
        raise _error("Leave request not found", error_code="LEAVE_REQUEST_NOT_FOUND", status_code=404)
    try:
        services.cancel_leave(db, row=row, actor=current_user, reason=payload.reason or payload.comment)
        _commit(db, row)
        return services.serialize_leave_request(db, services.get_leave_request(db, amo_id=_amo(current_user), request_id=row.id), actor=current_user)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="LEAVE_CANCELLATION_FAILED") from exc


@router.get("/availability-events", response_model=list[schemas.AvailabilityEventRead])
def list_availability_events(
    from_dt: datetime = Query(..., alias="from"),
    to_dt: datetime = Query(..., alias="to"),
    user_id: Optional[str] = Query(default=None),
    blocking: Optional[bool] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    if user_id and user_id != current_user.id:
        _permission(db, current_user, permissions.PermissionCode.ROSTER_VIEW_DEPARTMENT)
    elif not user_id and not permissions.has_permission(db, user=current_user, permission=permissions.PermissionCode.ROSTER_VIEW_DEPARTMENT):
        user_id = current_user.id
    return services.list_availability(db, amo_id=_amo(current_user), from_dt=from_dt, to_dt=to_dt, user_id=user_id, blocking=blocking)


@router.post("/availability-events", response_model=schemas.AvailabilityEventRead, status_code=status.HTTP_201_CREATED)
def create_availability_event(
    payload: schemas.AvailabilityEventCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_MANAGE)
    try:
        row = services.create_availability(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        row = db.query(models.EmployeeAvailabilityEvent).options(selectinload(models.EmployeeAvailabilityEvent.user)).filter(models.EmployeeAvailabilityEvent.id == row.id).first()
        return services.serialize_availability(row)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="AVAILABILITY_EVENT_INVALID") from exc


@router.patch("/availability-events/{event_id}", response_model=schemas.AvailabilityEventRead)
def patch_availability_event(
    event_id: str,
    payload: schemas.AvailabilityEventUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_MANAGE)
    row = db.query(models.EmployeeAvailabilityEvent).options(selectinload(models.EmployeeAvailabilityEvent.user)).filter(models.EmployeeAvailabilityEvent.amo_id == _amo(current_user), models.EmployeeAvailabilityEvent.id == event_id).first()
    if not row:
        raise _error("Availability event not found", error_code="AVAILABILITY_EVENT_NOT_FOUND", status_code=404)
    try:
        services.update_availability(db, row=row, actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return services.serialize_availability(row)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="AVAILABILITY_EVENT_INVALID") from exc


@router.delete("/availability-events/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_availability_event(
    event_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_MANAGE)
    row = db.query(models.EmployeeAvailabilityEvent).filter(models.EmployeeAvailabilityEvent.amo_id == _amo(current_user), models.EmployeeAvailabilityEvent.id == event_id).first()
    if not row:
        raise _error("Availability event not found", error_code="AVAILABILITY_EVENT_NOT_FOUND", status_code=404)
    try:
        services.delete_availability(db, row=row, actor_user_id=current_user.id)
        db.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="AVAILABILITY_EVENT_DELETE_FAILED") from exc


# ---------------------------------------------------------------------------
# Public holidays, attendance, timesheets and payroll
# ---------------------------------------------------------------------------


@router.get("/public-holidays", response_model=list[schemas.PublicHolidayRead])
def list_public_holidays(
    from_date: Optional[date] = Query(default=None, alias="from"),
    to_date: Optional[date] = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    return services.list_public_holidays(db, amo_id=_amo(current_user), from_date=from_date, to_date=to_date)


@router.post("/public-holiday-calendars", status_code=status.HTTP_201_CREATED)
def create_public_holiday_calendar(
    payload: schemas.PublicHolidayCalendarCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.WORKFORCE_MANAGE_CONTRACTS)
    try:
        row = services.create_holiday_calendar(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return {"id": row.id, "code": row.code, "name": row.name}
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="PUBLIC_HOLIDAY_CALENDAR_INVALID") from exc


@router.post("/public-holidays", response_model=schemas.PublicHolidayRead, status_code=status.HTTP_201_CREATED)
def create_public_holiday(
    payload: schemas.PublicHolidayCreate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.WORKFORCE_MANAGE_CONTRACTS)
    try:
        row = services.create_public_holiday(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        _commit(db, row)
        return services.list_public_holidays(db, amo_id=_amo(current_user), from_date=row.holiday_date, to_date=row.holiday_date)[0]
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="PUBLIC_HOLIDAY_INVALID") from exc


@router.get("/attendance-events", response_model=schemas.AttendanceSummaryRead)
def get_attendance_events(
    user_id: Optional[str] = Query(default=None),
    from_date: date = Query(..., alias="from"),
    to_date: date = Query(..., alias="to"),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    target_user_id = user_id or current_user.id
    if target_user_id != current_user.id:
        _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_MANAGE)
    amo = db.query(account_models.AMO).filter(account_models.AMO.id == _amo(current_user)).first()
    return services.attendance_summary(db, amo_id=_amo(current_user), user_id=target_user_id, from_date=from_date, to_date=to_date, timezone_name=getattr(amo, "time_zone", None) or "UTC")


@router.get("/attendance-events/export")
def export_attendance_events(
    from_date: date = Query(..., alias="from"),
    to_date: date = Query(..., alias="to"),
    user_id: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    target_user_id = user_id or current_user.id
    if target_user_id != current_user.id:
        _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_MANAGE)
    amo = db.query(account_models.AMO).filter(account_models.AMO.id == _amo(current_user)).first()
    summary = services.attendance_summary(
        db,
        amo_id=_amo(current_user),
        user_id=target_user_id,
        from_date=from_date,
        to_date=to_date,
        timezone_name=getattr(amo, "time_zone", None) or "UTC",
    )
    return PlainTextResponse(
        services.attendance_export_csv(summary),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename=attendance-{from_date}-{to_date}.csv"},
    )


@router.post("/attendance-events", response_model=schemas.AttendanceEventRead, status_code=status.HTTP_201_CREATED)
def create_attendance_event(
    payload: schemas.AttendanceEventCreate,
    idempotency_header: Optional[str] = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_VIEW_OWN)
    try:
        key = idempotency_header or payload.idempotency_key
        claim = command_service.begin_command(
            db, amo_id=_amo(current_user), actor_user_id=current_user.id,
            method="POST", route_key="workforce.attendance.create", idempotency_key=key, payload=payload,
        )
        if claim.replayed:
            if claim.row.status == "SUCCEEDED":
                return claim.row.response_json
            raise _error("This attendance event is already being processed.", error_code="COMMAND_IN_PROGRESS", status_code=409, retryable=True)
        row = services.create_attendance_event(db, amo_id=_amo(current_user), actor=current_user, payload=payload)
        db.flush()
        row = db.query(models.AttendanceEvent).options(selectinload(models.AttendanceEvent.user)).filter(models.AttendanceEvent.id == row.id).first()
        result = services.serialize_attendance(row)
        command_service.complete_command(claim.row, response=result, status_code=201)
        db.commit()
        return result
    except command_service.CommandConflict as exc:
        db.rollback()
        raise _error(str(exc), error_code="IDEMPOTENCY_CONFLICT", status_code=409) from exc
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="ATTENDANCE_EVENT_INVALID") from exc


@router.get("/timesheets", response_model=schemas.Page[schemas.TimesheetRead])
def list_timesheets(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    user_id: Optional[str] = Query(default=None),
    sheet_status: Optional[models.TimesheetStatus] = Query(default=None, alias="status"),
    period_start: Optional[date] = Query(default=None, alias="from"),
    period_end: Optional[date] = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    if not permissions.has_permission(db, user=current_user, permission=permissions.PermissionCode.TIMESHEET_APPROVE):
        user_id = current_user.id
    return services.list_timesheets(db, amo_id=_amo(current_user), page_number=page, page_size=page_size, user_id=user_id, sheet_status=sheet_status, period_start=period_start, period_end=period_end, actor=current_user)


@router.post("/timesheets/generate", response_model=list[schemas.TimesheetRead])
def generate_timesheets(
    payload: schemas.TimesheetGenerateRequest,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_MANAGE)
    if not permissions.has_permission(db,user=current_user,permission=permissions.PermissionCode.WORKFORCE_VIEW_SENSITIVE):
        if not current_user.department_id:
            raise _error("A department is required for timesheet generation",status_code=403)
        ids=[r[0] for r in db.query(account_models.User.id).filter(account_models.User.amo_id==_amo(current_user),account_models.User.department_id==current_user.department_id,account_models.User.is_active.is_(True)).all()]
        if payload.user_ids and not set(payload.user_ids).issubset(ids):
            raise _error("Generate timesheets only for your department",status_code=403)
        if not ids:return []
        payload.user_ids=payload.user_ids or ids
    try:
        rows = services.generate_timesheets(db, amo_id=_amo(current_user), actor_user_id=current_user.id, payload=payload)
        db.commit()
        ids = [row.id for row in rows]
        refreshed = db.query(models.Timesheet).options(selectinload(models.Timesheet.user), selectinload(models.Timesheet.lines)).filter(models.Timesheet.id.in_(ids)).order_by(models.Timesheet.user_id.asc()).all()
        for row in refreshed:
            row._active_contract = services.active_contract_for_user(db, amo_id=row.amo_id, user_id=row.user_id, on_date=row.period_end)
        return [services.serialize_timesheet(row) for row in refreshed]
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="TIMESHEET_GENERATION_FAILED") from exc


@router.post("/timesheets/{timesheet_id}/submit", response_model=schemas.TimesheetRead)
def submit_timesheet(
    timesheet_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = db.query(models.Timesheet).options(selectinload(models.Timesheet.user), selectinload(models.Timesheet.lines)).filter(models.Timesheet.amo_id == _amo(current_user), models.Timesheet.id == timesheet_id).first()
    if not row:
        raise _error("Timesheet not found", error_code="TIMESHEET_NOT_FOUND", status_code=404)
    try:
        services.submit_timesheet(db, row=row, actor=current_user)
        _commit(db, row)
        row._active_contract = services.active_contract_for_user(db, amo_id=row.amo_id, user_id=row.user_id, on_date=row.period_end)
        return services.serialize_timesheet(row)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="TIMESHEET_SUBMIT_FAILED") from exc


@router.post("/timesheets/{timesheet_id}/approve", response_model=schemas.TimesheetRead)
def approve_timesheet(
    timesheet_id: str,
    payload: schemas.TimesheetApprovalRequest,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.TIMESHEET_APPROVE)
    if payload.stage == models.LeaveApprovalStage.HR:
        _permission(db, current_user, permissions.PermissionCode.ATTENDANCE_APPROVE)
    row = db.query(models.Timesheet).options(selectinload(models.Timesheet.user), selectinload(models.Timesheet.lines)).filter(models.Timesheet.amo_id == _amo(current_user), models.Timesheet.id == timesheet_id).first()
    if not row:
        raise _error("Timesheet not found", error_code="TIMESHEET_NOT_FOUND", status_code=404)
    try:
        services.approve_timesheet(db, row=row, actor=current_user, payload=payload)
        _commit(db, row)
        row._active_contract = services.active_contract_for_user(db, amo_id=row.amo_id, user_id=row.user_id, on_date=row.period_end)
        return services.serialize_timesheet(row)
    except ValueError as exc:
        db.rollback()
        raise _error(str(exc), error_code="TIMESHEET_APPROVAL_FAILED") from exc


@router.get("/payroll-export", response_model=list[schemas.PayrollExportRow])
def payroll_export(
    period_start: Optional[date] = Query(default=None, alias="from"),
    period_end: Optional[date] = Query(default=None, alias="to"),
    format: str = Query(default="json", pattern=r"^(json|csv)$"),
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _permission(db, current_user, permissions.PermissionCode.PAYROLL_EXPORT)
    rows = services.payroll_export_rows(db, amo_id=_amo(current_user), period_start=period_start, period_end=period_end)
    if format == "csv":
        for row in db.query(models.Timesheet).filter(models.Timesheet.amo_id == _amo(current_user), models.Timesheet.id.in_([item.timesheet_id for item in rows])).all():
            row.status = models.TimesheetStatus.EXPORTED
            row.exported_at = services._utcnow()
            row.updated_by_user_id = current_user.id
            db.add(row)
            services._audit(db, amo_id=row.amo_id, actor_user_id=current_user.id, entity_type="Timesheet", entity_id=row.id, action="payroll_export", after={"status": "EXPORTED"}, critical=True)
        db.commit()
        return PlainTextResponse(
            services.payroll_export_csv(rows),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=workforce-payroll-export.csv"},
        )
    return rows


@router.get("/planner-preferences", response_model=schemas.PlannerPreferenceRead)
def get_planner_preferences(
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = services.get_or_create_planner_preference(db, amo_id=_amo(current_user), user_id=current_user.id)
    db.commit()
    return services.serialize_planner_preference(row)


@router.patch("/planner-preferences", response_model=schemas.PlannerPreferenceRead)
def patch_planner_preferences(
    payload: schemas.PlannerPreferenceUpdate,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    row = services.get_or_create_planner_preference(db, amo_id=_amo(current_user), user_id=current_user.id)
    if payload.default_base_station_id:
        try:
            services._require_base(db, amo_id=_amo(current_user), base_station_id=payload.default_base_station_id)
        except ValueError as exc:
            raise _error(str(exc), error_code="PLANNER_PREFERENCE_INVALID") from exc
    services.update_planner_preference(db, row=row, payload=payload)
    _commit(db, row)
    return services.serialize_planner_preference(row)
