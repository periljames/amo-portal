"""Account onboarding delegates appointments to the canonical Workforce owner."""
from fastapi import HTTPException

from . import governance_mutations as mutations, permissions
from .offboarding_governance import tenant_today
from .supervisor_governance import lock_organisation


def appoint_new_employee(db, *, actor, user, appointment):
    if str(actor.amo_id) != str(user.amo_id) or actor.is_superuser:
        raise HTTPException(403, "Create organisational appointments within the employee's tenant")
    permissions.require_permission(db, user=actor, permission=permissions.PermissionCode.WORKFORCE_MANAGE_CONTRACTS)
    amo_id = str(user.amo_id)
    lock_organisation(db, amo_id=amo_id)
    if appointment.effective_from < tenant_today(db, amo_id=amo_id):
        raise ValueError("A new account's initial appointment cannot precede today")
    payload = {"org_unit_id": appointment.org_unit_id, "placement_type": "PRIMARY",
               "effective_on": appointment.effective_from}
    mutations._assign_organization(db, amo_id=amo_id, user=user, payload=payload, actor_user_id=actor.id)
    mutations._assign_position(db, amo_id=amo_id, user=user,
        payload={**payload, "position_id": appointment.position_id}, actor_user_id=actor.id)
    if appointment.base_station_id:
        base = mutations._active_base(db, amo_id=amo_id, base_id=appointment.base_station_id, label="operating")
        row = mutations._placement_on(db, amo_id=amo_id, user_id=user.id,
            placement_type="PRIMARY", on_date=appointment.effective_from)
        row.base_station_id = base.id
    db.flush()
