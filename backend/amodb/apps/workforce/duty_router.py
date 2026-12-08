"""Employee duty journeys and department oversight using authoritative source records."""
from datetime import datetime,timedelta,timezone
from typing import Literal
from fastapi import APIRouter,Depends,HTTPException,Query
from pydantic import BaseModel,Field,AwareDatetime
from sqlalchemy.orm import Session,lazyload
from ...database import get_db
from ...security import get_current_active_user
from ..accounts import models as accounts
from ..rostering import models as roster
from . import models,services,permissions,schemas,hr_service,hr_schemas

router=APIRouter(prefix="/workforce/duty",tags=["duty operations"])
BUSY=[roster.RosterAssignmentStatus.DUTY,roster.RosterAssignmentStatus.STANDBY,roster.RosterAssignmentStatus.TRAINING,roster.RosterAssignmentStatus.TRAVEL]

class Note(BaseModel):
    note:str=Field(default="",max_length=2000)

class LeaveEstimate(BaseModel):
    leave_type_id:str
    starts_at:AwareDatetime
    ends_at:AwareDatetime

def allowed(db,actor,code):
    return permissions.has_permission(db,user=actor,permission=code)

def can_manage(db,actor):
    return allowed(db,actor,permissions.PermissionCode.ROSTER_VIEW_DEPARTMENT) or allowed(db,actor,permissions.PermissionCode.ROSTER_VIEW_ALL)

def scope(query,entity,db,actor,view):
    query=query.filter(entity.amo_id==services.effective_amo_id(actor))
    if view=="mine":return query.filter(entity.user_id==actor.id)
    if not can_manage(db,actor):raise HTTPException(403,"Department duty oversight is not assigned to your account")
    if actor.department_id:
        return query.join(accounts.User,accounts.User.id==entity.user_id).filter(accounts.User.amo_id==services.effective_amo_id(actor),accounts.User.department_id==actor.department_id)
    if allowed(db,actor,permissions.PermissionCode.ROSTER_VIEW_ALL):return query
    raise HTTPException(403,"A department is required for department duty oversight")

def can_confirm(db,actor,leave):
    if actor.id==leave.user_id or services.effective_amo_id(actor)!=leave.amo_id:return False
    if allowed(db,actor,permissions.PermissionCode.LEAVE_APPROVE):return True
    if not allowed(db,actor,permissions.PermissionCode.LEAVE_REVIEW):return False
    contract=services.active_contract_for_user(db,amo_id=leave.amo_id,user_id=leave.user_id,on_date=leave.starts_at.date())
    return getattr(contract,"supervisor_user_id",None)==actor.id or services._is_department_postholder(db,row=leave,actor=actor)

def next_duty(db,leave):
    return db.query(roster.RosterAssignment).options(lazyload("*")).join(roster.RosterVersion,roster.RosterVersion.id==roster.RosterAssignment.version_id).filter(
        roster.RosterAssignment.amo_id==leave.amo_id,roster.RosterAssignment.user_id==leave.user_id,
        roster.RosterAssignment.deleted_at.is_(None),roster.RosterAssignment.status.in_(BUSY),roster.RosterAssignment.ends_at>leave.ends_at,
        roster.RosterVersion.status==roster.RosterVersionStatus.PUBLISHED,
    ).order_by(roster.RosterAssignment.starts_at,roster.RosterAssignment.id).first()

def return_state(leave,duty,now):
    if leave.resumption_confirmed_at:return "CONFIRMED"
    if now<services.calculations.ensure_aware(leave.ends_at):return "ON_LEAVE"
    if leave.resumption_reported_at:return "REPORTED"
    if not duty:return "ROSTER_REQUIRED"
    due=max(services.calculations.ensure_aware(duty.starts_at),services.calculations.ensure_aware(leave.ends_at))
    return "OVERDUE" if due<=now else "AWAITING_NEXT_DUTY"

def overtime_stage(db,actor,row):
    return hr_service.overtime_decision_stage(db,actor,row)

@router.get("/overview")
def overview(view:Literal["mine","department"]="mine",offset:int=Query(0,ge=0),db:Session=Depends(get_db),actor:accounts.User=Depends(get_current_active_user)):
    now=datetime.now(timezone.utc)
    leaves=scope(db.query(models.LeaveRequest),models.LeaveRequest,db,actor,view).filter(models.LeaveRequest.status==models.LeaveRequestStatus.HR_APPROVED,models.LeaveRequest.ends_at<=now+timedelta(days=14))
    if view=="department":leaves=leaves.filter(models.LeaveRequest.resumption_confirmed_at.is_(None))
    returns=[]
    for leave in leaves.order_by(models.LeaveRequest.ends_at).offset(offset).limit(50).all():
        duty=next_duty(db,leave)
        clocked=db.query(models.AttendanceEvent.id).filter(models.AttendanceEvent.amo_id==leave.amo_id,models.AttendanceEvent.user_id==leave.user_id,models.AttendanceEvent.event_type==models.AttendanceEventType.CLOCK_IN,models.AttendanceEvent.occurred_at>=leave.ends_at,models.AttendanceEvent.occurred_at<=now).first() is not None
        returns.append({"id":leave.id,"employee":leave.user.full_name,"ends_at":leave.ends_at,"next_duty_at":max(duty.starts_at,leave.ends_at) if duty else None,"status":return_state(leave,duty,now),"reported_at":leave.resumption_reported_at,"confirmed_at":leave.resumption_confirmed_at,"attendance_recorded":clocked,"can_confirm":can_confirm(db,actor,leave),"note":leave.resumption_note if leave.user_id==actor.id or can_confirm(db,actor,leave) else None})
    shifts=scope(db.query(roster.RosterAssignment).options(lazyload("*")),roster.RosterAssignment,db,actor,view).join(roster.RosterVersion,roster.RosterVersion.id==roster.RosterAssignment.version_id).filter(roster.RosterVersion.status==roster.RosterVersionStatus.PUBLISHED,roster.RosterAssignment.deleted_at.is_(None),roster.RosterAssignment.ends_at>now,roster.RosterAssignment.starts_at<now+timedelta(days=7))
    total_shifts=shifts.count();shift_rows=[]
    for shift in shifts.order_by(roster.RosterAssignment.starts_at,roster.RosterAssignment.id).offset(offset).limit(50).all():
        conflicts=db.query(models.EmployeeAvailabilityEvent.id).filter(models.EmployeeAvailabilityEvent.amo_id==shift.amo_id,models.EmployeeAvailabilityEvent.user_id==shift.user_id,models.EmployeeAvailabilityEvent.blocking.is_(True),models.EmployeeAvailabilityEvent.starts_at<shift.ends_at,models.EmployeeAvailabilityEvent.ends_at>shift.starts_at).count() if shift.status in BUSY else 0
        person=db.query(accounts.User).filter(accounts.User.id==shift.user_id,accounts.User.amo_id==shift.amo_id).first()
        shift_rows.append({"id":shift.id,"version_id":shift.version_id,"employee":person.full_name if person else "Employee","starts_at":shift.starts_at,"ends_at":shift.ends_at,"status":shift.status,"planned_minutes":shift.planned_minutes,"blocking_conflicts":conflicts})
    overtime=scope(db.query(models.OvertimeRequest),models.OvertimeRequest,db,actor,view)
    if view=="department" and not allowed(db,actor,permissions.PermissionCode.OVERTIME_APPROVE):
        overtime=overtime.filter(models.OvertimeRequest.user_id==actor.id)
    if view=="department":overtime=overtime.filter(models.OvertimeRequest.status.in_([models.OvertimeRequestStatus.SUBMITTED,models.OvertimeRequestStatus.SUPERVISOR_APPROVED]))
    total_overtime=overtime.count();ot=[]
    for row in overtime.order_by(models.OvertimeRequest.starts_at.desc(),models.OvertimeRequest.id).offset(offset).limit(50).all():
        data=hr_service.serialize_overtime(row).model_dump(mode="json");data["decision_stage"]=overtime_stage(db,actor,row);ot.append(data)
    sheets=scope(db.query(models.Timesheet),models.Timesheet,db,actor,view)
    if view=="department":
        if not allowed(db,actor,permissions.PermissionCode.TIMESHEET_APPROVE):sheets=sheets.filter(models.Timesheet.user_id==actor.id)
        sheets=sheets.filter(models.Timesheet.status.in_([models.TimesheetStatus.SUBMITTED,models.TimesheetStatus.SUPERVISOR_APPROVED]))
    total_sheets=sheets.count();sheet_rows=[]
    for row in sheets.order_by(models.Timesheet.period_end.desc(),models.Timesheet.id).offset(offset).limit(50).all():
        row._active_contract=services.active_contract_for_user(db,amo_id=row.amo_id,user_id=row.user_id,on_date=row.period_end)
        entry=services.serialize_timesheet(row).model_dump(mode="json");entry["decision_stage"]=services.timesheet_decision_stage(db,actor,row);sheet_rows.append(entry)
    return {"scope":view,"can_manage":can_manage(db,actor),"returns":returns,"return_total":leaves.count(),"shifts":shift_rows,"shift_total":total_shifts,"overtime":ot,"overtime_total":total_overtime,"timesheets":sheet_rows,"timesheet_total":total_sheets,"offset":offset,"limit":50}

@router.post("/leave-estimate")
def leave_estimate(payload:LeaveEstimate,db:Session=Depends(get_db),actor:accounts.User=Depends(get_current_active_user)):
    permissions.require_permission(db,user=actor,permission=permissions.PermissionCode.LEAVE_REQUEST)
    if payload.ends_at<=payload.starts_at:raise HTTPException(422,"Choose a valid leave interval")
    kind=db.query(models.LeaveType).filter(models.LeaveType.id==payload.leave_type_id,models.LeaveType.amo_id==services.effective_amo_id(actor),models.LeaveType.is_active.is_(True)).first()
    if not kind:raise HTTPException(404,"Leave type not found")
    try:
        services._assert_leave_type_eligibility(db,amo_id=services.effective_amo_id(actor),user_id=actor.id,leave_type=kind)
        minutes=services._requested_minutes(db,amo_id=services.effective_amo_id(actor),user_id=actor.id,starts_at=payload.starts_at,ends_at=payload.ends_at,explicit=None,leave_type=kind)
        contract=services.active_contract_for_user(db,amo_id=services.effective_amo_id(actor),user_id=actor.id,on_date=payload.starts_at.date())
        daily=getattr(contract,"standard_daily_minutes",None) or schemas.LeaveEntitlementPolicy.model_validate(kind.entitlement_policy_json or {}).default_day_minutes
        scheduled=services._requested_minutes(db,amo_id=services.effective_amo_id(actor),user_id=actor.id,starts_at=payload.starts_at,ends_at=payload.ends_at,explicit=None)
        return {"scheduled_minutes":scheduled,"requested_minutes":minutes,"requested_days":round(minutes/daily,4),"day_minutes":daily}
    except ValueError as exc:raise HTTPException(400,str(exc)) from exc

@router.post("/returns/{request_id}/report")
def report_return(request_id:str,payload:Note,db:Session=Depends(get_db),actor:accounts.User=Depends(get_current_active_user)):
    leave=services.get_leave_request(db,amo_id=services.effective_amo_id(actor),request_id=request_id)
    if not leave or leave.user_id!=actor.id:raise HTTPException(404,"Leave request not found")
    services._lock_leave_request(db,leave)
    now=datetime.now(timezone.utc)
    if leave.status!=models.LeaveRequestStatus.HR_APPROVED or services.calculations.ensure_aware(leave.ends_at)>now:
        raise HTTPException(409,"Report resumption after approved leave ends. Early return requires HR to amend the leave record")
    if not leave.resumption_reported_at:
        leave.resumption_reported_at=now;leave.resumption_note=payload.note.strip() or None;db.add(leave)
        services._audit(db,amo_id=leave.amo_id,actor_user_id=actor.id,entity_type="LeaveRequest",entity_id=leave.id,action="report_resumption",after={"reported_at":now.isoformat(),"note":leave.resumption_note if leave.user_id==actor.id or can_confirm(db,actor,leave) else None})
        db.commit()
    return {"reported":True}

@router.post("/returns/{request_id}/confirm")
def confirm_return(request_id:str,payload:Note,db:Session=Depends(get_db),actor:accounts.User=Depends(get_current_active_user)):
    leave=services.get_leave_request(db,amo_id=services.effective_amo_id(actor),request_id=request_id)
    if not leave:raise HTTPException(404,"Leave request not found")
    services._lock_leave_request(db,leave)
    if not can_confirm(db,actor,leave):raise HTTPException(403,"Only the assigned supervisor, departmental postholder or HR may confirm resumption")
    if not leave.resumption_reported_at:raise HTTPException(409,"The employee must report resumption first")
    if not leave.resumption_confirmed_at:
        leave.resumption_confirmed_at=datetime.now(timezone.utc);leave.resumption_confirmed_by_user_id=actor.id;db.add(leave)
        services._audit(db,amo_id=leave.amo_id,actor_user_id=actor.id,entity_type="LeaveRequest",entity_id=leave.id,action="confirm_resumption",after={"confirmed_at":leave.resumption_confirmed_at.isoformat(),"note":payload.note.strip()})
        db.commit()
    return {"confirmed":True}

@router.post("/overtime",status_code=201)
def request_overtime(payload:schemas.OvertimeRequestCreate,db:Session=Depends(get_db),actor:accounts.User=Depends(get_current_active_user)):
    if payload.user_id and payload.user_id!=actor.id:raise HTTPException(403,"Use your own employee account to request overtime")
    permissions.require_permission(db,user=actor,permission=permissions.PermissionCode.OVERTIME_REQUEST)
    try:
        row=hr_service.create_overtime_request(db,amo_id=services.effective_amo_id(actor),actor_user_id=actor.id,payload=payload);db.commit();return hr_service.serialize_overtime(row)
    except ValueError as exc:
        db.rollback();raise HTTPException(400,str(exc)) from exc

@router.post("/overtime/{request_id}/decision")
def decide_overtime(request_id:str,payload:hr_schemas.HrOvertimeDecisionRequest,db:Session=Depends(get_db),actor:accounts.User=Depends(get_current_active_user)):
    row=scope(db.query(models.OvertimeRequest),models.OvertimeRequest,db,actor,"department").filter(models.OvertimeRequest.id==request_id).first()
    if not row:raise HTTPException(404,"Overtime request not found in your department")
    if overtime_stage(db,actor,row)!=payload.stage:raise HTTPException(403,"This request is not awaiting your decision")
    try:
        result=hr_service.decide_overtime(db,amo_id=services.effective_amo_id(actor),actor_user_id=actor.id,request_id=request_id,payload=payload);db.commit();return hr_service.serialize_overtime(result)
    except ValueError as exc:
        db.rollback();raise HTTPException(409,str(exc)) from exc
