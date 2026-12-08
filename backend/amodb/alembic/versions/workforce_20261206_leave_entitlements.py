"""Configurable leave entitlement and durable year-rollover snapshots."""
from alembic import op
import sqlalchemy as sa
revision = "leave_entitlement_261206"
down_revision = "org_dms_tenant_261203"
branch_labels = None
depends_on = None

def upgrade():
    op.add_column("leave_types", sa.Column("entitlement_policy_json", sa.JSON(), nullable=False, server_default=sa.text("'{}'")))
    op.add_column("employee_leave_balances", sa.Column("policy_snapshot_json", sa.JSON(), nullable=False, server_default=sa.text("'{}'")))

def downgrade():
    op.drop_column("employee_leave_balances", "policy_snapshot_json")
    op.drop_column("leave_types", "entitlement_policy_json")
