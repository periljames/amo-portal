"""Published duty is authoritative when a worker is included in a published period."""
from datetime import timedelta
from sqlalchemy.orm import lazyload
from ..rostering import models as roster
from . import calculations

BUSY = [roster.RosterAssignmentStatus.DUTY, roster.RosterAssignmentStatus.STANDBY, roster.RosterAssignmentStatus.TRAINING, roster.RosterAssignmentStatus.TRAVEL]

def charge_shift_minutes(rows, starts_at, ends_at, *, leave_day_minutes=None):
    start,end=calculations.ensure_aware(starts_at),calculations.ensure_aware(ends_at)
    intervals=[];total=0
    for row in sorted(rows,key=lambda r:r.starts_at):
        if row.status not in BUSY or row.deleted_at is not None:
            continue
        a,b=calculations.ensure_aware(row.starts_at),calculations.ensure_aware(row.ends_at)
        left,right=max(a,start),min(b,end)
        if right<=left:continue
        if intervals and left<intervals[-1][1]:
            raise ValueError("Published duties overlap; the roster must be corrected before leave is charged")
        intervals.append((left,right))
        elapsed=calculations.duration_minutes(a,b)
        planned=elapsed if row.planned_minutes is None else max(row.planned_minutes,0)
        total+=round((leave_day_minutes if leave_day_minutes is not None and planned>0 else planned)*(right-left).total_seconds()/(b-a).total_seconds()) if elapsed else 0
    return total


def published_leave_minutes(db,*,amo_id,user_id,starts_at,ends_at,zone,leave_day_minutes=None):
    first=calculations.ensure_aware(starts_at).astimezone(zone).date()
    last=(calculations.ensure_aware(ends_at).astimezone(zone)-timedelta(microseconds=1)).date()
    versions=db.query(roster.RosterVersion.id,roster.RosterPeriod.starts_on,roster.RosterPeriod.ends_on).join(roster.RosterPeriod,roster.RosterPeriod.id==roster.RosterVersion.period_id).filter(
        roster.RosterVersion.amo_id==amo_id,roster.RosterVersion.status==roster.RosterVersionStatus.PUBLISHED,
        roster.RosterPeriod.starts_on<=last,roster.RosterPeriod.ends_on>=first,
        db.query(roster.RosterAssignment.id).filter(roster.RosterAssignment.version_id==roster.RosterVersion.id,roster.RosterAssignment.user_id==user_id,roster.RosterAssignment.deleted_at.is_(None)).exists(),
    ).all()
    if not versions:return None
    covered=first
    for _,begin,finish in sorted(versions,key=lambda r:r[1]):
        if begin>covered:break
        covered=max(covered,finish+timedelta(days=1))
    if covered<=last:
        raise ValueError("Leave spans partially published duty; complete the roster or split the request")
    rows=db.query(roster.RosterAssignment).options(lazyload("*")).filter(
        roster.RosterAssignment.amo_id==amo_id,roster.RosterAssignment.user_id==user_id,
        roster.RosterAssignment.version_id.in_([r[0] for r in versions]),roster.RosterAssignment.deleted_at.is_(None),
        roster.RosterAssignment.starts_at<ends_at,roster.RosterAssignment.ends_at>starts_at,
    ).all()
    minutes=charge_shift_minutes(rows,starts_at,ends_at,leave_day_minutes=leave_day_minutes)
    if minutes<=0:raise ValueError("The selected dates contain no published working duty; no leave should be deducted")
    return minutes


def planned_by_local_day(rows,*,timezone_name,start_dt,end_dt):
    from datetime import datetime,time
    from collections import defaultdict
    result=defaultdict(list);zone=calculations.get_zone(timezone_name)
    for row in rows:
        if row.status not in BUSY or row.deleted_at is not None:continue
        start=max(calculations.ensure_aware(row.starts_at),start_dt).astimezone(zone)
        end=min(calculations.ensure_aware(row.ends_at),end_dt).astimezone(zone)
        elapsed=calculations.duration_minutes(row.starts_at,row.ends_at)
        planned=elapsed if row.planned_minutes is None else max(row.planned_minutes,0)
        emitted=0;covered_seconds=0
        while start<end and elapsed>0:
            finish=min(end,datetime.combine(start.date()+timedelta(days=1),time.min,tzinfo=zone))
            covered_seconds+=(finish-start).total_seconds()
            cumulative=round(planned*covered_seconds/(calculations.ensure_aware(row.ends_at)-calculations.ensure_aware(row.starts_at)).total_seconds())
            minutes=cumulative-emitted;emitted=cumulative
            if minutes:result[start.date()].append((row,minutes))
            start=finish
    return result


def partition_day(actual,planned):
    """Worked time is classified once; missing planned time is a separate exception."""
    regular=min(max(actual,0),max(planned,0))
    return regular,max(actual-regular,0),max(planned-actual,0)


def snapshot_leave_days(db,request,*,scheduled=False):
    from datetime import datetime,time
    from ..accounts import models as accounts
    from . import services
    amo=db.query(accounts.AMO).filter(accounts.AMO.id==request.amo_id).first()
    zone=calculations.get_zone(getattr(amo,"time_zone",None) or "UTC")
    start=calculations.ensure_aware(request.starts_at);end=calculations.ensure_aware(request.ends_at)
    day=start.astimezone(zone).date();last=(end.astimezone(zone)-timedelta(microseconds=1)).date()
    weights={}
    while day<=last:
        left=max(start,datetime.combine(day,time.min,tzinfo=zone));right=min(end,datetime.combine(day+timedelta(days=1),time.min,tzinfo=zone))
        try:minutes=services._requested_minutes(db,amo_id=request.amo_id,user_id=request.user_id,starts_at=left,ends_at=right,explicit=None)
        except ValueError as exc:
            if "no published working duty" in str(exc) or "no scheduled working time" in str(exc) or "no contracted working time" in str(exc):minutes=0
            else:raise
        if minutes>0:weights[day.isoformat()]=minutes
        day+=timedelta(days=1)
    total=sum(weights.values())
    if not total:raise ValueError("There is no working time to reserve in this leave request")
    target = services._requested_minutes(db,amo_id=request.amo_id,user_id=request.user_id,starts_at=start,ends_at=end,explicit=None) if scheduled else request.requested_minutes
    allocation={day:int(minutes*target//total) for day,minutes in weights.items()}
    allocation[next(reversed(allocation))]+=target-sum(allocation.values())
    return allocation
