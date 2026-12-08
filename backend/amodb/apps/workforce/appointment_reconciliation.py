"""Activate dated Workforce appointments and refresh unfinished decisions.

The canonical placement remains the authority source. Account fields are a
compatibility projection; scheduling a placement must not change them early.
"""
from datetime import datetime, timezone
import logging

from sqlalchemy import or_, text

from ..accounts import models as accounts
from ..audit.services import log_event
from . import hierarchy_roles
from .offboarding_governance import tenant_today
from .supervisor_governance import lock_organisation, organisation_snapshot


def reconcile_current_appointments(db, *, amo_id: str) -> int:
    lock_organisation(db, amo_id=amo_id)
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT set_config('app.tenant_id', :tenant, true)"), {"tenant": amo_id})
    today = tenant_today(db, amo_id=amo_id)
    snapshot = organisation_snapshot(db, amo_id=amo_id, on_date=today)
    now = datetime.now(timezone.utc)
    assignments = db.query(accounts.AuthUserRoleAssignment).filter(
        accounts.AuthUserRoleAssignment.amo_id == amo_id,
        accounts.AuthUserRoleAssignment.is_primary.is_(True),
        or_(accounts.AuthUserRoleAssignment.valid_from.is_(None), accounts.AuthUserRoleAssignment.valid_from <= now),
        or_(accounts.AuthUserRoleAssignment.valid_to.is_(None), accounts.AuthUserRoleAssignment.valid_to > now),
    ).all()
    assigned = {}
    for assignment in assignments:
        assigned.setdefault(str(assignment.user_id), []).append(assignment)
    changed = 0
    for user_id, user in snapshot.users.items():
        placements = [row for row in snapshot.by_user[user_id] if row.placement_type == "PRIMARY"]
        if len(placements) != 1:
            continue  # An ambiguity never selects a convenient holder/profile.
        placement = placements[0]
        position = snapshot.positions[str(placement.position_id)]
        unit = snapshot.units[str(placement.org_unit_id)]
        profile = position.access_profile
        if profile is None or not profile.is_active or str(profile.amo_id) != amo_id:
            continue
        current = assigned.get(user_id, [])
        department = unit.legacy_department_id or user.department_id
        desired_title = placement.preferred_title or position.canonical_title
        # Grant scope is explicit Accounts authority, not an account-directory
        # projection. A title refresh must not silently narrow a corporate grant
        # to the holder's home department (or widen an existing scoped grant).
        profile_matches = len(current) == 1 and current[0].role_id == profile.id
        role_matches = user.role == profile.base_role_key
        if profile_matches and role_matches and user.department_id == department and user.position_title == desired_title:
            continue
        before = {"department_id": user.department_id, "position_title": user.position_title,
                  "profile_ids": [row.role_id for row in current]}
        user.department_id = department
        if not profile_matches or not role_matches:
            hierarchy_roles.sync_account_for_position(db, user, position, preserve_existing_scope=True)
        user.position_title = desired_title
        log_event(db, amo_id=amo_id, actor_user_id=None, entity_type="workforce.appointment",
            entity_id=str(placement.id), action="EFFECTIVE", before=before,
            after={"department_id": department, "position_title": desired_title, "profile_id": profile.id},
            metadata={"automated": True, "effective_on": str(placement.effective_from)})
        changed += 1
    db.flush()
    from ..workflow.engine import reconcile_pending_approvals
    reconcile_pending_approvals(db, amo_id=amo_id)
    return changed


_tenant_cursor = ""


def reconcile_due_appointments(*, limit: int = 25) -> int:
    """Bounded keyset sweep; each tenant commits independently and fairly."""
    global _tenant_cursor
    from amodb.database import WriteSessionLocal
    with WriteSessionLocal() as db:
        ids = [row[0] for row in db.query(accounts.AMO.id).filter(
            accounts.AMO.id > _tenant_cursor,
        ).order_by(accounts.AMO.id).limit(max(1, min(limit, 100))).all()]
    if not ids:
        _tenant_cursor = ""
        return 0
    changed = 0
    for amo_id in ids:
        try:
            with WriteSessionLocal() as db:
                changed += reconcile_current_appointments(db, amo_id=str(amo_id))
                db.commit()
        except Exception:
            logging.getLogger(__name__).exception("Dated appointment reconciliation failed for tenant %s", amo_id)
        _tenant_cursor = str(amo_id)
    return changed
