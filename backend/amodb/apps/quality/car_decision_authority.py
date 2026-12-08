"""Record-scoped CAR decisions use the same Accounts mandate owner."""
from fastapi import HTTPException
from sqlalchemy.orm import lazyload
from ..accounts.models import User
from ..accounts.decision_authority import require_subject_authority
from ..audit.services import log_event


def require_car_authority(db, *, amo_id, actor_user_id, car, capability):
    actor = db.query(User).options(lazyload("*")).filter(
        User.id == actor_user_id, User.amo_id == str(amo_id), User.is_active.is_(True),
        User.is_system_account.is_(False),
    ).first()
    if actor is None:
        raise HTTPException(403, "An active tenant decision holder is required")
    snapshot = require_subject_authority(db, user=actor, capability=capability,
        subject_user_id=getattr(car, "assigned_to_user_id", None), entity_type="CAR")
    log_event(db, amo_id=str(amo_id), actor_user_id=actor_user_id, entity_type="quality.car",
        entity_id=str(car.id), action="DECISION_AUTHORITY_VERIFIED",
        after={"capability": capability, "authority_snapshot": snapshot}, critical=True)
    return snapshot
