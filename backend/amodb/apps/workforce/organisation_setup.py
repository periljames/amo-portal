"""Editable starting structures built through the existing Workforce owner."""
from pydantic import BaseModel, Field
from .governance_schemas import OrgUnitWrite, PositionWrite


class SetupUnit(BaseModel):
    key: str = Field(min_length=1, max_length=64)
    parent_key: str | None = None
    value: OrgUnitWrite


class SetupPosition(BaseModel):
    key: str = Field(min_length=1, max_length=64)
    parent_key: str | None = None
    value: PositionWrite


class OrganisationSetup(BaseModel):
    units: list[SetupUnit] = Field(min_length=1, max_length=100)
    positions: list[SetupPosition] = Field(min_length=1, max_length=100)
    quality_position_key: str
    executive_position_key: str


def suggestions():
    result = []
    for code, label in (("lean", "Lean organisation"), ("departmental", "Departmental organisation"),
                        ("multi-base", "Multi-base enterprise")):
        units = [{"key": "company", "parent_key": None,
                  "value": {"code": "COMPANY", "name": "Company", "unit_type": "COMPANY"}}]
        units += [{"key": "quality", "parent_key": "company",
                   "value": {"code": "QUALITY", "name": "Quality", "unit_type": "DEPARTMENT"}}]
        positions = []
        roles = [("executive", None, "Executive oversight", "EXECUTIVE"),
                 ("quality", "executive", "Quality management", "MANAGER"),
                 ("officer", "quality", "Quality operations", "STAFF")]
        if code != "lean":
            roles += [("operations", "executive", "Operations management", "MANAGER"),
                      ("supervisor", "operations", "Operations supervision", "SUPERVISOR")]
        if code == "multi-base":
            units += [{"key": f"base-{n}", "parent_key": "company", "value": {
                "code": f"BASE-{n}", "name": f"Operating base {n}", "unit_type": "BASE"}} for n in (1, 2)]
        for key, parent, title, level in roles:
            positions.append({"key": key, "parent_key": parent, "value": {
                "code": key.upper(), "canonical_title": title, "management_level": level,
                "access_profile_id": None, "is_supervisory": level != "STAFF"}})
        result.append({"code": code, "label": label, "draft": {
            "units": units, "positions": positions,
            "quality_position_key": "quality", "executive_position_key": "executive"}})
    return result


def apply_setup(db, *, actor, draft):
    from fastapi import HTTPException
    from . import governance_directory as directory, governance_models as models
    from .supervisor_governance import lock_organisation
    from ..workflow.engine import publish_approval_policy
    from ..accounts.access_control import ensure_capability_catalogue
    from ..audit.services import log_event
    lock_organisation(db, amo_id=actor.amo_id)
    # Setup never rewrites an existing approved structure. Existing tenants use
    # the normal governed editor, retaining all placement and decision history.
    if db.query(models.WorkforcePosition.id).filter(models.WorkforcePosition.amo_id == actor.amo_id).first() \
            or db.query(models.WorkforceOrgUnit.id).filter(models.WorkforceOrgUnit.amo_id == actor.amo_id).first():
        raise HTTPException(409, "Use the structure editor to change an existing organisation")
    if len({row.key for row in draft.units}) != len(draft.units) \
            or len({row.key for row in draft.positions}) != len(draft.positions):
        raise HTTPException(422, "Each suggested unit and position needs a unique reference")
    created = {"units": {}, "positions": {}}
    for kind, rows in (("units", draft.units), ("positions", draft.positions)):
        pending = list(rows)
        while pending:
            ready = [row for row in pending if row.parent_key is None or row.parent_key in created[kind]]
            if not ready:
                raise HTTPException(422, "The draft has an unresolved parent or a reporting cycle")
            for row in ready:
                value = row.value.model_copy(deep=True)
                parent_id = created[kind].get(row.parent_key)
                if kind == "units":
                    value.parent_id = parent_id
                    record = directory.upsert_org_unit(db, amo_id=actor.amo_id,
                        actor_user_id=actor.id, payload=value)
                else:
                    value.reports_to_position_id = parent_id
                    record = directory.upsert_position(db, amo_id=actor.amo_id, payload=value)
                created[kind][row.key] = record.id
                pending.remove(row)
    if any(key not in created["positions"] for key in (draft.quality_position_key, draft.executive_position_key)):
        raise HTTPException(422, "Choose the Quality and executive routing positions from this draft")
    ensure_capability_catalogue(db)
    policy = publish_approval_policy(db, actor=actor, entity_type="AUDIT_PROGRAMME", definition={"stages": [
        {"key": "quality", "label": "Independent Quality review", "capability": "qms.audit.programme.quality_review",
         "routing": "POSITION", "position_id": created["positions"][draft.quality_position_key]},
        {"key": "executive", "label": "Final executive approval", "capability": "qms.audit.programme.approve",
         "routing": "POSITION", "position_id": created["positions"][draft.executive_position_key]},
    ]})
    log_event(db, amo_id=actor.amo_id, actor_user_id=actor.id, entity_type="organisation.setup",
        entity_id=actor.amo_id, action="APPLIED", after={**created, "policy_id": policy.id}, critical=True)
    return {**created, "policy_id": policy.id}
