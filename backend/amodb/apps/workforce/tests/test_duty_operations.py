from datetime import datetime,date,timedelta,timezone
from types import SimpleNamespace
from uuid import uuid4
import pytest
from fastapi import HTTPException
from .test_leave_workflow_accounting import ledger,submit,approve
from amodb.apps.workforce import models,services,schemas,calculations,duty_router,hr_service,hr_schemas,shift_accounting
from amodb.apps.rostering import models as roster,validation
from amodb.apps.foundations import models as foundations
UTC=timezone.utc

def shift(start,end,status=roster.RosterAssignmentStatus.DUTY,planned=None):
 return SimpleNamespace(id=str(uuid4()),starts_at=start,ends_at=end,status=status,planned_minutes=planned,deleted_at=None)

def test_overnight_leave_charges_only_overlapping_shift_minutes():
 night=shift(datetime(2030,6,3,19,tzinfo=UTC),datetime(2030,6,4,7,tzinfo=UTC))
 assert shift_accounting.charge_shift_minutes([night],datetime(2030,6,3,21,tzinfo=UTC),datetime(2030,6,4,21,tzinfo=UTC))==600
 assert shift_accounting.charge_shift_minutes([night],night.starts_at,night.ends_at)==720

def test_off_and_deleted_shifts_do_not_consume_leave():
 start=datetime(2030,6,3,tzinfo=UTC);row=shift(start,start+timedelta(hours=8),roster.RosterAssignmentStatus.OFF)
 assert shift_accounting.charge_shift_minutes([row],row.starts_at,row.ends_at)==0
 row.status=roster.RosterAssignmentStatus.DUTY;row.deleted_at=start
 assert shift_accounting.charge_shift_minutes([row],row.starts_at,row.ends_at)==0

def test_overlapping_published_duty_cannot_double_charge():
 start=datetime(2030,6,3,tzinfo=UTC)
 with pytest.raises(ValueError,match="overlap"):shift_accounting.charge_shift_minutes([shift(start,start+timedelta(hours=8)),shift(start+timedelta(hours=4),start+timedelta(hours=12))],start,start+timedelta(days=1))

def event(kind,when):return SimpleNamespace(id=str(uuid4()),event_type=getattr(models.AttendanceEventType,kind),occurred_at=when,metadata_json={})

def test_overnight_attendance_pairs_before_splitting_and_deducts_break():
 start=datetime(2030,6,3,19,tzinfo=UTC)
 events=[event("CLOCK_IN",start),event("BREAK_START",start+timedelta(hours=5)),event("BREAK_END",start+timedelta(hours=6)),event("CLOCK_OUT",start+timedelta(hours=12))]
 result=calculations.daily_paid_minutes(events,timezone_name="Africa/Nairobi")
 assert result=={date(2030,6,3):120,date(2030,6,4):540}
 assert sum(result.values())==calculations.calculate_attendance_totals(events).paid_minutes==660

def test_open_overnight_session_is_not_paid_as_complete():
 start=datetime(2030,6,3,19,tzinfo=UTC)
 assert calculations.daily_paid_minutes([event("CLOCK_IN",start),event("BREAK_START",start+timedelta(hours=2))],timezone_name="Africa/Nairobi")=={}

def test_worked_minutes_are_partitioned_once():
 assert shift_accounting.partition_day(600,480)==(480,120,0)
 assert shift_accounting.partition_day(300,480)==(300,0,180)
 assert shift_accounting.partition_day(120,0)==(0,120,0)

def test_published_night_shift_overrides_contract_fallback(ledger,monkeypatch):
 x=ledger;db=x.db
 base=foundations.BaseStation(id=str(uuid4()),amo_id=x.employee.amo_id,code="TST",name="Test base",base_type=foundations.BaseStationType.MAIN_BASE)
 db.add(base);db.flush()
 period=roster.RosterPeriod(amo_id=x.employee.amo_id,period_code="2030-06",name="June",starts_on=date(2030,6,1),ends_on=date(2030,6,30),timezone_name="Africa/Nairobi")
 db.add(period);db.flush()
 version=roster.RosterVersion(amo_id=x.employee.amo_id,period_id=period.id,version_no=1,status=roster.RosterVersionStatus.PUBLISHED)
 db.add(version);db.flush()
 row=roster.RosterAssignment(amo_id=x.employee.amo_id,version_id=version.id,user_id=x.employee.id,base_station_id=base.id,status=roster.RosterAssignmentStatus.DUTY,starts_at=datetime(2030,6,3,19,tzinfo=UTC),ends_at=datetime(2030,6,4,7,tzinfo=UTC),planned_minutes=720)
 db.add(row);db.flush()
 assert x.calculate(db,amo_id=x.employee.amo_id,user_id=x.employee.id,starts_at=row.starts_at,ends_at=row.ends_at,explicit=None)==720
 with pytest.raises(ValueError,match="no published working duty"):
  x.calculate(db,amo_id=x.employee.amo_id,user_id=x.employee.id,starts_at=datetime(2030,6,5,tzinfo=UTC),ends_at=datetime(2030,6,6,tzinfo=UTC),explicit=None)

def test_resumption_is_reported_then_confirmed_without_balance_changes(ledger,monkeypatch):
 x=ledger;row=submit(x);approve(x,row);before=(x.balance.used_minutes,x.balance.pending_minutes)
 class Clock(datetime):
  @classmethod
  def now(cls,tz=None):return datetime(2030,6,5,tzinfo=UTC)
 monkeypatch.setattr(duty_router,"datetime",Clock)
 with pytest.raises(HTTPException):duty_router.confirm_return(row.id,duty_router.Note(note="Verified"),db=x.db,actor=x.hr)
 duty_router.report_return(row.id,duty_router.Note(note="Back at base"),db=x.db,actor=x.employee)
 duty_router.confirm_return(row.id,duty_router.Note(note="Verified"),db=x.db,actor=x.hr)
 assert row.resumption_reported_at and row.resumption_confirmed_at
 assert before==(x.balance.used_minutes,x.balance.pending_minutes)
 with pytest.raises(HTTPException):duty_router.confirm_return(row.id,duty_router.Note(),db=x.db,actor=x.employee)

def test_resumption_due_uses_next_shift_not_calendar_midnight():
 now=datetime(2030,6,4,8,tzinfo=UTC)
 leave=SimpleNamespace(ends_at=now-timedelta(hours=8),resumption_confirmed_at=None,resumption_reported_at=None)
 duty=SimpleNamespace(starts_at=now+timedelta(hours=4))
 assert duty_router.return_state(leave,duty,now)=="AWAITING_NEXT_DUTY"
 duty.starts_at=now-timedelta(hours=1)
 assert duty_router.return_state(leave,duty,now)=="OVERDUE"
 assert duty_router.return_state(leave,None,now)=="ROSTER_REQUIRED"

def test_early_return_does_not_release_leave(ledger):
 x=ledger;row=submit(x);approve(x,row)
 with pytest.raises(HTTPException) as error:duty_router.report_return(row.id,duty_router.Note(),db=x.db,actor=x.employee)
 assert error.value.status_code==409 and x.balance.used_minutes==480

def test_foreign_employee_cannot_report_return(ledger):
 x=ledger;row=submit(x);approve(x,row)
 with pytest.raises(HTTPException) as error:duty_router.report_return(row.id,duty_router.Note(),db=x.db,actor=x.supervisor)
 assert error.value.status_code==404

def test_leave_snapshot_is_stable_and_preserves_exact_reserved_minutes(ledger):
 x=ledger;row=submit(x)
 assert sum(row.charge_days_json.values())==row.requested_minutes==480
 saved=dict(row.charge_days_json);approve(x,row)
 assert row.charge_days_json==saved

def test_current_duty_is_blocked_without_confirmed_resumption(ledger,monkeypatch):
 x=ledger;row=submit(x);approve(x,row);now=datetime(2030,6,5,tzinfo=UTC)
 monkeypatch.setattr(validation,"_utcnow",lambda:now)
 assignment=shift(now-timedelta(hours=1),now+timedelta(hours=7));assignment.user_id=x.employee.id;assignment.amo_id=x.employee.amo_id
 findings=validation._resumption_findings(x.db,[assignment])
 assert len(findings)==1 and findings[0].severity==roster.RosterValidationSeverity.BLOCKER and not findings[0].overridable
 row.resumption_confirmed_at=now;x.db.flush()
 assert validation._resumption_findings(x.db,[assignment])==[]


def roster_setup(x,start,end,planned):
 db=x.db
 base=foundations.BaseStation(id=str(uuid4()),amo_id=x.employee.amo_id,code="HOME",name="Main base",base_type=foundations.BaseStationType.MAIN_BASE)
 db.add(base);db.flush()
 contract=models.EmploymentContract(amo_id=x.employee.amo_id,user_id=x.employee.id,contract_type=models.ContractType.PERMANENT,effective_from=date(2030,1,1),primary_base_station_id=base.id,supervisor_user_id=x.supervisor.id,standard_daily_minutes=480,overtime_eligible=True)
 db.add(contract)
 period=roster.RosterPeriod(amo_id=x.employee.amo_id,period_code="2030-06",name="June",starts_on=date(2030,6,1),ends_on=date(2030,6,30),timezone_name="Africa/Nairobi")
 db.add(period);db.flush()
 version=roster.RosterVersion(amo_id=x.employee.amo_id,period_id=period.id,version_no=1,status=roster.RosterVersionStatus.PUBLISHED)
 db.add(version);db.flush()
 assignment=roster.RosterAssignment(amo_id=x.employee.amo_id,version_id=version.id,user_id=x.employee.id,base_station_id=base.id,starts_at=start,ends_at=end,planned_minutes=planned,status=roster.RosterAssignmentStatus.DUTY)
 db.add(assignment);db.flush()
 return assignment


def test_timesheet_overnight_time_is_counted_once_and_rebuild_is_idempotent(ledger):
 x=ledger;start=datetime(2030,6,3,19,tzinfo=UTC);row=roster_setup(x,start,start+timedelta(hours=8),480)
 for kind,when in [(models.AttendanceEventType.CLOCK_IN,start),(models.AttendanceEventType.CLOCK_OUT,start+timedelta(hours=10))]:
  x.db.add(models.AttendanceEvent(amo_id=x.employee.amo_id,user_id=x.employee.id,event_type=kind,occurred_at=when,idempotency_key=str(uuid4())))
 x.db.flush()
 payload=schemas.TimesheetGenerateRequest(period_start=date(2030,6,3),period_end=date(2030,6,4),user_ids=[x.employee.id])
 sheet=services.generate_timesheets(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=payload)[0]
 assert sheet.planned_minutes==480 and sheet.attendance_minutes==600 and sheet.overtime_minutes==0 and sheet.variance_minutes==120
 assert sum(line.minutes for line in sheet.lines)==600
 assert sum(line.minutes for line in sheet.lines if line.category==models.TimesheetCategory.OVERTIME)==0
 services.generate_timesheets(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=payload)
 assert sum(line.minutes for line in sheet.lines)==600
 payload.replace_draft=False
 services.generate_timesheets(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=payload)
 assert sum(line.minutes for line in sheet.lines)==600


def test_paid_leave_is_allocated_to_each_payroll_period_from_snapshot(ledger):
 x=ledger;row=submit(x);approve(x,row)
 row.charge_days_json={"2030-06-03":240,"2030-06-04":240};row.scheduled_days_json=dict(row.charge_days_json);x.db.flush()
 totals=[]
 for day in [date(2030,6,3),date(2030,6,4)]:
  sheet=services.generate_timesheets(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=schemas.TimesheetGenerateRequest(period_start=day,period_end=day,user_ids=[x.employee.id]))[0]
  totals.append(sum(line.minutes for line in sheet.lines if line.category==models.TimesheetCategory.LEAVE))
 assert totals==[240,240] and sum(totals)==row.requested_minutes


def test_timesheet_generation_refuses_unresolved_published_leave_conflict(ledger):
 x=ledger;start=datetime(2030,6,3,tzinfo=UTC);roster_setup(x,start,start+timedelta(hours=8),480);row=submit(x);approve(x,row)
 with pytest.raises(ValueError,match="reconcile the roster"):
  services.generate_timesheets(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=schemas.TimesheetGenerateRequest(period_start=date(2030,6,3),period_end=date(2030,6,4),user_ids=[x.employee.id]))


def test_overtime_overlap_and_postgres_approval_lock(ledger):
 x=ledger;start=datetime(2030,6,5,15,tzinfo=UTC);roster_setup(x,start-timedelta(hours=8),start,480)
 payload=schemas.OvertimeRequestCreate(starts_at=start,ends_at=start+timedelta(hours=2),reason="Extra inspection")
 row=hr_service.create_overtime_request(x.db,amo_id=x.employee.amo_id,actor_user_id=x.employee.id,payload=payload)
 with pytest.raises(ValueError,match="already exists"):
  hr_service.create_overtime_request(x.db,amo_id=x.employee.amo_id,actor_user_id=x.employee.id,payload=schemas.OvertimeRequestCreate(starts_at=start+timedelta(hours=1),ends_at=start+timedelta(hours=3),reason="Overlapping claim"))
 hr_service.decide_overtime(x.db,amo_id=x.employee.amo_id,actor_user_id=x.supervisor.id,request_id=row.id,payload=hr_schemas.HrOvertimeDecisionRequest(stage="SUPERVISOR",decision="APPROVED",comment="Verified"))
 hr_service.decide_overtime(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,request_id=row.id,payload=hr_schemas.HrOvertimeDecisionRequest(stage="HR",decision="APPROVED",comment="Verified"))
 assert row.status==models.OvertimeRequestStatus.HR_APPROVED
 with pytest.raises(ValueError,match="not awaiting"):
  hr_service.decide_overtime(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,request_id=row.id,payload=hr_schemas.HrOvertimeDecisionRequest(stage="HR",decision="APPROVED",comment="Duplicate retry"))


def test_overtime_cannot_overlap_approved_leave(ledger):
 x=ledger;row=submit(x);approve(x,row)
 with pytest.raises(ValueError,match="blocking absence"):
  hr_service._assert_overtime_availability(x.db,amo_id=x.employee.amo_id,user_id=x.employee.id,starts_at=row.starts_at,ends_at=row.ends_at)


def test_night_shift_minute_rounding_preserves_the_planned_total():
 start=datetime(2030,6,3,19,tzinfo=UTC);row=shift(start,start+timedelta(hours=12),planned=675)
 result=shift_accounting.planned_by_local_day([row],timezone_name="Africa/Nairobi",start_dt=start,end_dt=row.ends_at)
 assert sum(minutes for items in result.values() for _,minutes in items)==675


def test_timesheet_approval_is_separated_and_cannot_be_replayed(ledger,monkeypatch):
 x=ledger;start=datetime(2030,6,3,6,tzinfo=UTC);roster_setup(x,start,start+timedelta(hours=8),480)
 for kind,when in [(models.AttendanceEventType.CLOCK_IN,start),(models.AttendanceEventType.CLOCK_OUT,start+timedelta(hours=8))]:
  x.db.add(models.AttendanceEvent(amo_id=x.employee.amo_id,user_id=x.employee.id,event_type=kind,occurred_at=when,idempotency_key=str(uuid4())))
 x.db.flush();sheet=services.generate_timesheets(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=schemas.TimesheetGenerateRequest(period_start=date(2030,6,3),period_end=date(2030,6,3),user_ids=[x.employee.id]))[0]
 services.submit_timesheet(x.db,row=sheet,actor=x.employee)
 original=services.permissions.has_permission
 monkeypatch.setattr(services.permissions,"has_permission",lambda db,*,user,permission,**kw:(user.id==x.supervisor.id and permission==services.permissions.PermissionCode.TIMESHEET_APPROVE) or original(db,user=user,permission=permission,**kw))
 with pytest.raises(ValueError):services.approve_timesheet(x.db,row=sheet,actor=x.employee,payload=schemas.TimesheetApprovalRequest(stage="SUPERVISOR",comment="Self approval"))
 services.approve_timesheet(x.db,row=sheet,actor=x.supervisor,payload=schemas.TimesheetApprovalRequest(stage="SUPERVISOR",comment="Verified duty"))
 services.approve_timesheet(x.db,row=sheet,actor=x.hr,payload=schemas.TimesheetApprovalRequest(stage="HR",comment="Verified payroll"))
 assert sheet.status==models.TimesheetStatus.HR_APPROVED
 with pytest.raises(ValueError):services.approve_timesheet(x.db,row=sheet,actor=x.hr,payload=schemas.TimesheetApprovalRequest(stage="HR",comment="Duplicate retry"))
 assert sheet.attendance_minutes==480


def test_department_duty_query_enforces_tenant_and_department(monkeypatch):
 from sqlalchemy.orm import Session
 from sqlalchemy.dialects import postgresql
 actor=SimpleNamespace(id="manager",amo_id="tenant-a",department_id="engineering")
 monkeypatch.setattr(duty_router,"can_manage",lambda *a:True)
 with Session() as db:
  query=duty_router.scope(db.query(models.OvertimeRequest),models.OvertimeRequest,db,actor,"department")
  sql=str(query.statement.compile(dialect=postgresql.dialect(),compile_kwargs={"literal_binds":True}))
 assert "tenant-a" in sql and "engineering" in sql and "department_id" in sql


def test_twelve_hour_duty_is_one_leave_day_and_preserves_payroll_hours(ledger,monkeypatch):
 x=ledger;start=datetime(2030,6,3,19,tzinfo=UTC)
 assignment=roster_setup(x,start,start+timedelta(hours=12),720)
 x.kind.entitlement_policy_json={"shift_leave_basis":"ROSTERED_DUTY","default_day_minutes":480};x.db.flush()
 monkeypatch.setattr(services,"_requested_minutes",x.calculate)
 row=services.create_leave_request(x.db,amo_id=x.employee.amo_id,actor=x.employee,payload=schemas.LeaveRequestCreate(leave_type_id=x.kind.id,starts_at=start,ends_at=start+timedelta(hours=12)))
 assert row.requested_minutes==480
 services.submit_leave_request(x.db,row=row,actor=x.employee)
 assert x.balance.pending_minutes==480
 assert sum(row.charge_days_json.values())==480
 assert sum(row.scheduled_days_json.values())==720
 approve(x,row)
 assert x.balance.used_minutes==480
 assignment.status=roster.RosterAssignmentStatus.OFF;x.db.flush()
 sheet=services.generate_timesheets(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=schemas.TimesheetGenerateRequest(period_start=date(2030,6,3),period_end=date(2030,6,4),user_ids=[x.employee.id]))[0]
 assert sum(line.minutes for line in sheet.lines if line.category==models.TimesheetCategory.LEAVE)==720


def test_each_rostered_duty_counts_once_with_proportional_partial_leave():
 from types import SimpleNamespace
 def shift(begin,hours):return SimpleNamespace(starts_at=begin,ends_at=begin+timedelta(hours=hours),status=roster.RosterAssignmentStatus.DUTY,deleted_at=None,planned_minutes=hours*60)
 start=datetime(2030,6,3,19,tzinfo=UTC)
 rows=[shift(start,12),shift(start+timedelta(days=2),8)]
 assert shift_accounting.charge_shift_minutes(rows,start,start+timedelta(days=3),leave_day_minutes=480)==960
 assert shift_accounting.charge_shift_minutes(rows,start,start+timedelta(hours=6),leave_day_minutes=480)==240
