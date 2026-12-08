"""Initialize yearly entitlements and apply an explicitly authorised HR rollover."""
from datetime import date, datetime, timezone
from sqlalchemy.orm import lazyload
from ..accounts import models as accounts
from . import models, schemas, services


def initialize_balances(db, *, amo_id, actor_user_id, payload):
    people = db.query(accounts.User).options(lazyload("*")).filter(accounts.User.amo_id == amo_id, accounts.User.is_active.is_(True), accounts.User.is_system_account.is_(False))
    if payload.user_id:
        people = people.filter(accounts.User.id == payload.user_id)
    people = people.order_by(accounts.User.id).all()
    kinds = db.query(models.LeaveType).filter(models.LeaveType.amo_id == amo_id, models.LeaveType.is_active.is_(True), models.LeaveType.deducts_balance.is_(True))
    if payload.leave_type_id:
        kinds = kinds.filter(models.LeaveType.id == payload.leave_type_id)
    kinds = kinds.order_by(models.LeaveType.id).all()
    results=[]
    created=carried=0
    for person in people:
        if not payload.preview:
            db.query(accounts.User).options(lazyload("*")).filter(accounts.User.id == person.id, accounts.User.amo_id == amo_id).with_for_update(of=accounts.User).one()
        for kind in kinds:
            policy=schemas.LeaveEntitlementPolicy.model_validate(kind.entitlement_policy_json or {})
            if policy.annual_days <= 0:
                continue
            eligible,_=services.leave_type_eligibility(db,amo_id=amo_id,user_id=person.id,leave_type=kind)
            if not eligible:
                continue
            today=date.today()
            on_date=today if today.year==payload.leave_year else date(payload.leave_year,1,1)
            contract=services.active_contract_for_user(db,amo_id=amo_id,user_id=person.id,on_date=on_date)
            daily=getattr(contract,"standard_daily_minutes",None) or policy.default_day_minutes
            def balance(year):
                query=db.query(models.EmployeeLeaveBalance).options(lazyload("*")).filter_by(amo_id=amo_id,user_id=person.id,leave_type_id=kind.id,leave_year=year).populate_existing()
                if not payload.preview:
                    query=query.with_for_update(of=models.EmployeeLeaveBalance)
                return query.first()
            target=balance(payload.leave_year)
            existing=target is not None
            amount=round(policy.annual_days*daily)
            snapshot=dict(target.policy_snapshot_json or {}) if target else {"annual_days":policy.annual_days,"day_minutes":daily,"initialized_by_user_id":actor_user_id}
            if not target and not payload.preview:
                target=models.EmployeeLeaveBalance(amo_id=amo_id,user_id=person.id,leave_type_id=kind.id,leave_year=payload.leave_year,allocated_minutes=amount,policy_snapshot_json=snapshot,updated_by_user_id=actor_user_id)
                db.add(target);db.flush();created+=1
                services._audit(db,amo_id=amo_id,actor_user_id=actor_user_id,entity_type="EmployeeLeaveBalance",entity_id=target.id,action="initialize_entitlement",after={"allocated_minutes":amount,"leave_year":payload.leave_year,"policy":snapshot})
            transfer=0;issue=None
            if payload.carry_forward:
                if not policy.carry_forward_allowed:
                    issue="Carry-forward is disabled for this leave type"
                elif snapshot.get("carry_forward"):
                    issue="Carry-forward already processed for this year"
                elif target and target.carried_minutes:
                    issue="Existing carried balance requires HR review before automatic transfer"
                else:
                    source=balance(payload.leave_year-1)
                    if source is None:
                        issue="No previous-year balance is recorded; HR must establish the opening balance before carry-forward"
                    elif source.pending_minutes:
                        issue="Resolve previous-year pending requests before carrying leave forward"
                    else:
                        transfer=max(services._balance_available(source),0) if source else 0
                        if policy.carry_forward_limit_days is not None:
                            transfer=min(transfer,round(policy.carry_forward_limit_days*daily))
                        if not payload.preview:
                            snapshot["carry_forward"]={"source_year":payload.leave_year-1,"minutes":transfer,"actor_user_id":actor_user_id,"applied_at":datetime.now(timezone.utc).isoformat()}
                            target.policy_snapshot_json=snapshot
                            target.carried_minutes+=transfer
                            target.updated_by_user_id=actor_user_id
                            db.add(target)
                            if source and transfer:
                                before=source.adjustment_minutes
                                source.adjustment_minutes-=transfer
                                source.updated_by_user_id=actor_user_id
                                db.add(source)
                                services._audit(db,amo_id=amo_id,actor_user_id=actor_user_id,entity_type="EmployeeLeaveBalance",entity_id=source.id,action="carry_forward_out",before={"adjustment_minutes":before},after={"adjustment_minutes":source.adjustment_minutes,"transferred_minutes":transfer,"destination_balance_id":target.id})
                            services._audit(db,amo_id=amo_id,actor_user_id=actor_user_id,entity_type="EmployeeLeaveBalance",entity_id=target.id,action="carry_forward_in",after=snapshot["carry_forward"])
                            carried+=int(transfer>0)
            results.append({"user_id":person.id,"employee":person.full_name,"leave_type":kind.name,"leave_year":payload.leave_year,"existing":existing,"allocated_minutes":target.allocated_minutes if target else amount,"day_minutes":daily,"carry_forward_minutes":transfer,"issue":issue})
    if not payload.preview:
        db.flush()
    return {"leave_year":payload.leave_year,"carry_forward":payload.carry_forward,"leave_type_id":payload.leave_type_id,"preview":payload.preview,"created":created,"carry_forward_applied":carried,"would_create":sum(not r["existing"] for r in results),"items":results}
