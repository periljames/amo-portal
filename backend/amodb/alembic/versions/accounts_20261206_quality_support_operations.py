"""Give the standard Quality Support role Quality Officer operations."""
from alembic import op
from sqlalchemy.orm import Session,selectinload
revision="quality_support_ops_261206"
down_revision="leave_duty_basis_261206"
branch_labels=None
depends_on=None

def upgrade():
    from amodb.apps.accounts import models,access_control
    from amodb.apps.audit import services as audit
    db=Session(bind=op.get_bind())
    catalogue=access_control.ensure_capability_catalogue(db)
    rows=db.query(models.AuthRoleDefinition).options(selectinload(models.AuthRoleDefinition.capabilities)).filter(models.AuthRoleDefinition.scope_type=="TENANT",models.AuthRoleDefinition.tenant_code=="QUALITY_SUPPORT_OFFICER",models.AuthRoleDefinition.is_system.is_(True)).all()
    for row in rows:
        modules=access_control.profile_module_permissions(row)
        if modules.get("quality")!="view":continue
        before=dict(modules)
        modules["quality"]="manage"
        access_control._set_profile_capabilities(db,profile=row,module_permissions=modules,catalogue=catalogue,operational_capabilities=access_control._workflow_capabilities_for_profile(profile_code=row.tenant_code,base_role_key=row.base_role_key,module_permissions=modules))
        row.version=(row.version or 1)+1
        if row.description=="Administrative quality support without audit, approval or finding-closure authority.":row.description="Quality operations: audits, findings, corrective actions and reporting."
        audit.log_event(db,amo_id=row.amo_id,actor_user_id=None,entity_type="accounts.access_profile",entity_id=row.id,action="QUALITY_SUPPORT_OPERATIONS",before={"module_permissions":before},after={"module_permissions":modules},metadata={"migration":"quality_support_ops_261206"},critical=True)
    db.flush()


def downgrade():
    # Role permissions are tenant configuration; retain subsequent administrator edits.
    pass
