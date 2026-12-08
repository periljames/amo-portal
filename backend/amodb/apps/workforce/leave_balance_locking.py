from __future__ import annotations

from typing import Optional
from datetime import timedelta
from ..accounts import models as account_models
from . import calculations

from sqlalchemy.orm import Session, lazyload

from . import models


def leave_balance_year(db: Session, *, request: models.LeaveRequest) -> int:
    start = calculations.ensure_aware(request.starts_at)
    end = calculations.ensure_aware(getattr(request, "ends_at", request.starts_at)) - timedelta(microseconds=1)
    # Only boundary dates can change calendar year after timezone conversion.
    if start.month in (1, 12) or end.year != start.year:
        amo = db.query(account_models.AMO).filter(account_models.AMO.id == request.amo_id).first()
        zone = calculations.get_zone(getattr(amo, "time_zone", None) or "UTC")
        start, end = start.astimezone(zone), end.astimezone(zone)
    if start.year != end.year:
        raise ValueError("Submit separate leave requests for each leave year so each entitlement is charged correctly")
    return start.year


def leave_balance_query(db: Session, *, request: models.LeaveRequest):
    """Build the balance lookup without relationship eager joins.

    EmployeeLeaveBalance relationships use joined loading for read views. A write
    workflow must not inherit those outer joins because PostgreSQL cannot apply an
    unrestricted row lock to the nullable side of an outer join.
    """
    leave_year = leave_balance_year(db, request=request)
    return db.query(models.EmployeeLeaveBalance).options(lazyload("*")).filter(
        models.EmployeeLeaveBalance.amo_id == request.amo_id,
        models.EmployeeLeaveBalance.user_id == request.user_id,
        models.EmployeeLeaveBalance.leave_type_id == request.leave_type_id,
        models.EmployeeLeaveBalance.leave_year == leave_year,
    )


def load_leave_balance_for_update(
    db: Session,
    *,
    request: models.LeaveRequest,
    create: bool = False,
) -> Optional[models.EmployeeLeaveBalance]:
    """Lock only the authoritative balance row used by leave state transitions."""
    leave_year = leave_balance_year(db, request=request)
    row = leave_balance_query(db, request=request).populate_existing().with_for_update(
        of=models.EmployeeLeaveBalance,
    ).first()
    if row is None and create:
        row = models.EmployeeLeaveBalance(
            amo_id=request.amo_id,
            user_id=request.user_id,
            leave_type_id=request.leave_type_id,
            leave_year=leave_year,
        )
        db.add(row)
        db.flush()
    return row
