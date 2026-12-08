"""Exercise the authoritative leave ledger in PostgreSQL, rolling back all data."""
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from amodb.apps.accounts import models as accounts
from amodb.apps.workforce import models, schemas, services

@pytest.fixture
def ledger(monkeypatch):
    url = os.environ.get("LEAVE_TEST_DATABASE_URL", "")
    if not url.startswith("postgresql"):
        pytest.skip("Set LEAVE_TEST_DATABASE_URL to run PostgreSQL leave accounting integration tests")
    engine = create_engine(url)
    connection = engine.connect()
    transaction = connection.begin()
    db = Session(bind=connection, expire_on_commit=False)
    amo = accounts.AMO(id=str(uuid4()), amo_code="LV-"+uuid4().hex[:8], name="Leave accounting test", login_slug="leave-"+uuid4().hex[:8], time_zone="Africa/Nairobi")
    db.add(amo); db.flush()
    users=[]
    for name in ["Employee", "Supervisor", "HR"]:
        user=accounts.User(id=str(uuid4()), amo_id=amo.id, staff_code=name, email=name.lower()+"@leave-test.invalid", first_name=name,last_name="Test",full_name=name+" Test",role=accounts.AccountRole.TECHNICIAN,hashed_password="unused-test-hash",is_active=True,is_system_account=False)
        db.add(user);users.append(user)
    db.flush()
    employee,supervisor,hr=users
    kind=models.LeaveType(amo_id=amo.id,code="ANNUAL",name="Annual leave",availability_type=models.AvailabilityType.ANNUAL_LEAVE,supervisor_approval_required=True,hr_approval_required=True,deducts_balance=True,is_active=True)
    db.add(kind);db.flush()
    start=datetime(2030,6,3,tzinfo=timezone.utc)
    balance=models.EmployeeLeaveBalance(amo_id=amo.id,user_id=employee.id,leave_type_id=kind.id,leave_year=2030,allocated_minutes=4800)
    db.add(balance);db.flush()
    monkeypatch.setattr(services,"_send_email",lambda *a,**k:None)
    monkeypatch.setattr(services,"_audit",lambda *a,**k:None)
    monkeypatch.setattr(services,"_assert_leave_type_eligibility",lambda *a,**k:None)
    monkeypatch.setattr(services,"active_contract_for_user",lambda *a,**k:SimpleNamespace(supervisor_user_id=supervisor.id,supervisor=supervisor))
    monkeypatch.setattr(services.permissions,"has_permission",lambda db,*,user,permission,**kw: user.id==hr.id or (user.id==supervisor.id and permission==services.permissions.PermissionCode.LEAVE_REVIEW))
    calculate=services._requested_minutes
    monkeypatch.setattr(services,"_requested_minutes",lambda *a,**k:480)
    def create():
        return services.create_leave_request(db,amo_id=amo.id,actor=employee,payload=schemas.LeaveRequestCreate(leave_type_id=kind.id,starts_at=start,ends_at=start+timedelta(days=1)))
    yield SimpleNamespace(db=db,employee=employee,supervisor=supervisor,hr=hr,kind=kind,balance=balance,create=create,calculate=calculate)
    db.close();transaction.rollback();connection.close();engine.dispose()

def submit(x):
    row=x.create();services.submit_leave_request(x.db,row=row,actor=x.employee);return row

def approve(x,row):
    services.supervisor_approve_leave(x.db,row=row,actor=x.supervisor,comment="Reviewed")
    services.hr_approve_leave(x.db,row=row,actor=x.hr,comment="Approved")

def test_full_approval_reserves_then_deducts_exactly_once_and_blocks_roster(ledger):
    x=ledger;row=submit(x)
    assert (x.balance.pending_minutes,x.balance.used_minutes,services._balance_available(x.balance))==(480,0,4320)
    services.supervisor_approve_leave(x.db,row=row,actor=x.supervisor,comment=None)
    assert x.balance.pending_minutes==480 and x.balance.used_minutes==0
    view=services.serialize_leave_request(x.db,row,actor=x.hr)
    assert view.can_approve and view.next_approval_stage=="HR"
    services.hr_approve_leave(x.db,row=row,actor=x.hr,comment=None)
    assert (x.balance.pending_minutes,x.balance.used_minutes)==(0,480)
    events=x.db.query(models.EmployeeAvailabilityEvent).filter_by(source_id=row.id).all()
    assert len(events)==1 and events[0].blocking and not events[0].provisional
    with pytest.raises(ValueError): services.hr_approve_leave(x.db,row=row,actor=x.hr,comment=None)
    assert x.balance.used_minutes==480

@pytest.mark.parametrize("stage",["SUBMITTED","SUPERVISOR_APPROVED"])
def test_rejection_releases_pending_without_deducting(ledger,stage):
    x=ledger;row=submit(x);actor=x.supervisor
    if stage=="SUPERVISOR_APPROVED":
        services.supervisor_approve_leave(x.db,row=row,actor=x.supervisor,comment=None);actor=x.hr
    services.reject_leave(x.db,row=row,actor=actor,reason="Coverage unavailable")
    assert (x.balance.pending_minutes,x.balance.used_minutes,services._balance_available(x.balance))==(0,0,4800)

@pytest.mark.parametrize("approved",[False,True])
def test_cancellation_releases_correct_bucket_and_roster_block(ledger,approved):
    x=ledger;row=submit(x)
    if approved: approve(x,row)
    services.cancel_leave(x.db,row=row,actor=x.employee,reason="Plans changed")
    services.cancel_leave(x.db,row=row,actor=x.employee,reason="Duplicate retry")
    assert (x.balance.pending_minutes,x.balance.used_minutes)==(0,0)
    assert x.db.query(models.EmployeeAvailabilityEvent).filter_by(source_id=row.id).count()==0

def test_insufficient_balance_does_not_reserve(ledger):
    x=ledger;x.balance.allocated_minutes=100;x.db.flush();row=x.create()
    with pytest.raises(ValueError,match="Insufficient"): services.submit_leave_request(x.db,row=row,actor=x.employee)
    assert row.status==models.LeaveRequestStatus.DRAFT and x.balance.pending_minutes==0

def test_hr_only_leave_is_actionable_at_first_stage(ledger):
    x=ledger;x.kind.supervisor_approval_required=False;x.db.flush();row=submit(x)
    view=services.serialize_leave_request(x.db,row,actor=x.hr)
    assert view.can_approve and view.next_approval_stage=="HR"
    services.hr_approve_leave(x.db,row=row,actor=x.hr,comment=None)
    assert x.balance.used_minutes==480

def test_supervisor_only_leave_finalizes_after_review(ledger):
    x=ledger;x.kind.hr_approval_required=False;x.db.flush();row=submit(x)
    services.supervisor_approve_leave(x.db,row=row,actor=x.supervisor,comment=None)
    assert row.status==models.LeaveRequestStatus.HR_APPROVED
    assert (x.balance.pending_minutes,x.balance.used_minutes)==(0,480)

def test_non_deducting_leave_never_changes_balance(ledger):
    x=ledger;x.kind.deducts_balance=False;x.db.flush();row=submit(x);approve(x,row)
    assert (x.balance.pending_minutes,x.balance.used_minutes)==(0,0)

def test_self_approval_is_never_actionable(ledger):
    x=ledger;row=submit(x)
    assert not services.serialize_leave_request(x.db,row,actor=x.employee).can_approve
    with pytest.raises(ValueError): services.supervisor_approve_leave(x.db,row=row,actor=x.employee,comment=None)

def test_started_approved_leave_cannot_be_fully_refunded(ledger,monkeypatch):
    x=ledger;row=submit(x);approve(x,row)
    monkeypatch.setattr(services,"_utcnow",lambda:row.starts_at+timedelta(hours=1))
    with pytest.raises(ValueError,match="has started"):services.cancel_leave(x.db,row=row,actor=x.employee,reason="Late cancellation")
    assert x.balance.used_minutes==480



def test_stale_reviewer_cannot_deduct_twice(ledger):
    x=ledger;row=submit(x)
    services.supervisor_approve_leave(x.db,row=row,actor=x.supervisor,comment=None)
    stale=Session(bind=x.db.connection(),expire_on_commit=False)
    old=services.get_leave_request(stale,amo_id=row.amo_id,request_id=row.id)
    assert old.status==models.LeaveRequestStatus.SUPERVISOR_APPROVED
    services.hr_approve_leave(x.db,row=row,actor=x.hr,comment=None)
    with pytest.raises(ValueError,match="not ready"):
        services.hr_approve_leave(stale,row=old,actor=x.hr,comment=None)
    stale.close()
    assert x.balance.used_minutes==480


def test_employee_cannot_understate_requested_hours(ledger):
    x=ledger
    with pytest.raises(ValueError,match="override"):
        services.create_leave_request(x.db,amo_id=x.employee.amo_id,actor=x.employee,payload=schemas.LeaveRequestCreate(leave_type_id=x.kind.id,starts_at=datetime(2030,6,3,tzinfo=timezone.utc),ends_at=datetime(2030,6,4,tzinfo=timezone.utc),requested_minutes=1))


def test_reservation_mismatch_blocks_final_approval(ledger):
    x=ledger;row=submit(x)
    services.supervisor_approve_leave(x.db,row=row,actor=x.supervisor,comment=None)
    x.balance.pending_minutes=0;x.db.flush()
    with pytest.raises(ValueError,match="inconsistent"):
        services.hr_approve_leave(x.db,row=row,actor=x.hr,comment=None)
    assert x.balance.used_minutes==0


def test_no_approval_type_completes_automatically(ledger):
    x=ledger;x.kind.supervisor_approval_required=False;x.kind.hr_approval_required=False;x.db.flush();row=submit(x)
    assert row.status==models.LeaveRequestStatus.HR_APPROVED
    assert (x.balance.pending_minutes,x.balance.used_minutes)==(0,480)


def test_unrelated_reviewer_cannot_reject_or_approve(ledger):
    x=ledger;row=submit(x)
    with pytest.raises(ValueError):services.reject_leave(x.db,row=row,actor=x.employee,reason="Self rejection")
    with pytest.raises(ValueError):services.hr_approve_leave(x.db,row=row,actor=x.supervisor,comment=None)
    assert x.balance.pending_minutes==480


def test_leave_year_uses_tenant_calendar_not_utc(ledger):
    from amodb.apps.workforce.leave_balance_locking import leave_balance_year
    x=ledger
    request=SimpleNamespace(amo_id=x.employee.amo_id,starts_at=datetime(2029,12,31,21,tzinfo=timezone.utc),ends_at=datetime(2030,1,1,21,tzinfo=timezone.utc))
    assert leave_balance_year(x.db,request=request)==2030


def test_cross_year_cannot_silently_charge_one_year(ledger):
    from amodb.apps.workforce.leave_balance_locking import leave_balance_year
    x=ledger
    request=SimpleNamespace(amo_id=x.employee.amo_id,starts_at=datetime(2029,12,30,21,tzinfo=timezone.utc),ends_at=datetime(2030,1,1,21,tzinfo=timezone.utc))
    with pytest.raises(ValueError,match="each leave year"):leave_balance_year(x.db,request=request)


def test_calculation_charges_planned_minutes_not_elapsed_days(ledger,monkeypatch):
    x=ledger
    monkeypatch.setattr(services,"preview_patterns",lambda *a,**k:SimpleNamespace(items=[SimpleNamespace(planned_minutes=480),SimpleNamespace(planned_minutes=0),SimpleNamespace(planned_minutes=360)]))
    assert x.calculate(x.db,amo_id=x.employee.amo_id,user_id=x.employee.id,starts_at=datetime(2030,6,3,tzinfo=timezone.utc),ends_at=datetime(2030,6,6,tzinfo=timezone.utc),explicit=None)==840


def test_non_working_days_cannot_consume_entitlement(ledger,monkeypatch):
    x=ledger
    monkeypatch.setattr(services,"preview_patterns",lambda *a,**k:SimpleNamespace(items=[SimpleNamespace(planned_minutes=0)]))
    with pytest.raises(ValueError,match="no scheduled"):
        x.calculate(x.db,amo_id=x.employee.amo_id,user_id=x.employee.id,starts_at=datetime(2030,6,3,tzinfo=timezone.utc),ends_at=datetime(2030,6,4,tzinfo=timezone.utc),explicit=None)


def test_hr_can_allocate_entitlement_without_editing_consumed_buckets(ledger,monkeypatch):
    from amodb.apps.workforce import router
    x=ledger
    monkeypatch.setattr(router,"_permission",lambda *a,**k:None)
    view=router.create_leave_balance(schemas.LeaveBalanceCreate(user_id=x.employee.id,leave_type_id=x.kind.id,leave_year=2031,allocated_minutes=2400,carried_minutes=120,adjustment_minutes=-60),db=x.db,current_user=x.hr)
    assert (view.available_minutes,view.used_minutes,view.pending_minutes)==(2460,0,0)


def test_duplicate_entitlement_requires_explicit_edit(ledger,monkeypatch):
    from amodb.apps.workforce import router
    from fastapi import HTTPException
    x=ledger;monkeypatch.setattr(router,"_permission",lambda *a,**k:None)
    with pytest.raises(HTTPException) as error:
        router.create_leave_balance(schemas.LeaveBalanceCreate(user_id=x.employee.id,leave_type_id=x.kind.id,leave_year=2030,allocated_minutes=9999),db=x.db,current_user=x.hr)
    assert error.value.status_code==409 and x.balance.allocated_minutes==4800


def entitlement_setup(x, **changes):
    from amodb.apps.workforce.leave_entitlements import initialize_balances
    x.kind.entitlement_policy_json={"annual_days":30,"default_day_minutes":480,"carry_forward_allowed":True,**changes}
    x.db.flush()
    def run(year=2031,carry=False,preview=False):
        return initialize_balances(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=schemas.InitializeLeaveBalances(leave_year=year,user_id=x.employee.id,leave_type_id=x.kind.id,carry_forward=carry,preview=preview))
    return run


def test_annual_30_days_initializes_missing_individual_once(ledger):
    x=ledger;run=entitlement_setup(x)
    result=run();assert result["created"]==1
    target=x.db.query(models.EmployeeLeaveBalance).filter_by(user_id=x.employee.id,leave_year=2031).one()
    assert target.allocated_minutes==30*480 and target.policy_snapshot_json["annual_days"]==30
    assert run()["created"]==0 and target.allocated_minutes==14400
    run(year=2030)
    assert x.balance.allocated_minutes==4800  # explicit individual override is preserved


def test_carry_forward_transfers_once_and_closes_source_credit(ledger):
    x=ledger;run=entitlement_setup(x)
    first=run(carry=True)
    assert first["carry_forward_applied"]==1
    target=x.db.query(models.EmployeeLeaveBalance).filter_by(user_id=x.employee.id,leave_year=2031).one()
    assert target.carried_minutes==4800 and services._balance_available(x.balance)==0
    assert run(carry=True)["carry_forward_applied"]==0 and target.carried_minutes==4800


def test_hr_can_choose_carry_later_after_initializing_entitlement(ledger):
    x=ledger;run=entitlement_setup(x);run(carry=False)
    assert services._balance_available(x.balance)==4800
    result=run(carry=True);assert result["carry_forward_applied"]==1


def test_carry_cap_is_not_reapplied_on_retry(ledger):
    x=ledger;run=entitlement_setup(x,carry_forward_limit_days=5);run(carry=True)
    target=x.db.query(models.EmployeeLeaveBalance).filter_by(user_id=x.employee.id,leave_year=2031).one()
    assert target.carried_minutes==2400 and services._balance_available(x.balance)==2400
    run(carry=True)
    assert target.carried_minutes==2400 and services._balance_available(x.balance)==2400


def test_pending_previous_year_leave_blocks_carry_not_new_entitlement(ledger):
    x=ledger;run=entitlement_setup(x);x.balance.pending_minutes=480;x.db.flush()
    result=run(carry=True)
    assert result["created"]==1 and result["carry_forward_applied"]==0
    assert "pending" in result["items"][0]["issue"]


def test_preview_does_not_create_or_transfer_balances(ledger):
    x=ledger;run=entitlement_setup(x);result=run(carry=True,preview=True)
    assert result["would_create"]==1 and result["items"][0]["carry_forward_minutes"]==4800
    assert x.db.query(models.EmployeeLeaveBalance).filter_by(user_id=x.employee.id,leave_year=2031).count()==0
    assert x.balance.adjustment_minutes==0


def test_disabled_carry_does_not_move_previous_entitlement(ledger):
    x=ledger;run=entitlement_setup(x,carry_forward_allowed=False);result=run(carry=True)
    assert result["carry_forward_applied"]==0 and services._balance_available(x.balance)==4800


def test_entitlement_uses_contract_day_length(ledger,monkeypatch):
    x=ledger;run=entitlement_setup(x)
    monkeypatch.setattr(services,"active_contract_for_user",lambda *a,**k:SimpleNamespace(standard_daily_minutes=360))
    run();target=x.db.query(models.EmployeeLeaveBalance).filter_by(user_id=x.employee.id,leave_year=2031).one()
    assert target.allocated_minutes==10800 and target.policy_snapshot_json["day_minutes"]==360


def test_missing_previous_year_history_is_not_invented(ledger):
    x=ledger;run=entitlement_setup(x);result=run(year=2032,carry=True)
    assert result["carry_forward_applied"]==0 and "No previous-year balance" in result["items"][0]["issue"]
    target=x.db.query(models.EmployeeLeaveBalance).filter_by(user_id=x.employee.id,leave_year=2032).one()
    assert target.carried_minutes==0 and "carry_forward" not in target.policy_snapshot_json


def test_employee_cannot_initialize_other_people_or_apply_carry(ledger,monkeypatch):
    from amodb.apps.workforce import router
    from fastapi import HTTPException
    x=ledger;monkeypatch.setattr(router,"_permission",lambda *a,**k:None)
    for payload in [schemas.InitializeLeaveBalances(leave_year=2030,user_id=x.supervisor.id),schemas.InitializeLeaveBalances(leave_year=2030,user_id=x.employee.id,carry_forward=True)]:
        with pytest.raises(HTTPException) as error:router.initialize_leave_balances(payload,db=x.db,current_user=x.employee)
        assert error.value.status_code==403


def test_request_day_display_uses_employees_working_day(ledger,monkeypatch):
    x=ledger;row=submit(x)
    monkeypatch.setattr(services,"active_contract_for_user",lambda *a,**k:SimpleNamespace(standard_daily_minutes=240))
    view=services.serialize_leave_request(x.db,row,actor=x.employee)
    assert view.day_minutes==240 and view.requested_days==2


def test_tenant_can_define_and_retire_custom_leave_without_changing_existing_balances(ledger):
 x=ledger
 kind=services.create_leave_type(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=schemas.LeaveTypeCreate(code="CUSTOM_STUDY",name="Study leave",availability_type=models.AvailabilityType.STUDY_LEAVE,paid=True,deducts_balance=True,entitlement_policy_json=schemas.LeaveEntitlementPolicy(annual_days=12,shift_leave_basis="ROSTERED_DUTY")))
 assert kind.amo_id==x.employee.amo_id and kind.entitlement_policy_json["annual_days"]==12
 with pytest.raises(ValueError,match="already exists"):
  services.create_leave_type(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=schemas.LeaveTypeCreate(code="custom_study",name="Duplicate",availability_type=models.AvailabilityType.OTHER))
 services.update_leave_type(x.db,row=kind,actor_user_id=x.hr.id,payload=schemas.LeaveTypeUpdate(is_active=False))
 assert not kind.is_active and x.balance.allocated_minutes==4800


def test_custom_permission_cannot_target_a_foreign_user_or_department(ledger):
 x=ledger
 for payload in [schemas.PermissionGrantCreate(user_id="foreign",permission_code="leave.review"),schemas.PermissionGrantCreate(user_id=x.employee.id,permission_code="leave.review",department_id="foreign")]:
  with pytest.raises(ValueError):services.create_permission_grant(x.db,amo_id=x.employee.amo_id,actor_user_id=x.hr.id,payload=payload)

def test_standard_roles_are_detected_as_missing_despite_custom_profile(ledger):
 from amodb.apps.accounts import access_control,access_router
 x=ledger
 custom=access_control.create_access_profile(x.db,amo_id=x.employee.amo_id,tenant_code="CUSTOM_QMS",display_name="Custom QMS",base_role_key="QUALITY_OFFICER",category="QUALITY",description=None,reports_to_role_code=None,module_permissions={"quality":"manage"},actor_user_id=x.hr.id)
 assert access_router._framework(x.db,amo_id=x.employee.amo_id).missing_standard_role_count>0
 access_control.ensure_tenant_access_profiles(x.db,amo_id=x.employee.amo_id)
 framework=access_router._framework(x.db,amo_id=x.employee.amo_id)
 assert framework.missing_standard_role_count==0
 assert custom.id in {row.id for row in framework.profiles}
 support=next(row for row in framework.profiles if row.code=="QUALITY_SUPPORT_OFFICER")
 assert support.module_permissions["quality"]=="manage" and "qms.audit.execute" in support.capability_codes
