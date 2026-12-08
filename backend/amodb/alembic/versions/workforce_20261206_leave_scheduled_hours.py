"""Separate leave entitlement debit from actual scheduled payroll hours."""
from alembic import op
import sqlalchemy as sa
revision="leave_duty_basis_261206"
down_revision="leave_charge_days_261206"
branch_labels=None
depends_on=None

def upgrade():
    op.add_column("leave_requests",sa.Column("scheduled_days_json",sa.JSON(),nullable=False,server_default=sa.text("'{}'")))
    op.execute("UPDATE leave_requests SET scheduled_days_json = charge_days_json")

def downgrade():
    op.drop_column("leave_requests","scheduled_days_json")
