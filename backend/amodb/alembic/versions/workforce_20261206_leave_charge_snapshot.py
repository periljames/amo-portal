"""Preserve approved leave allocation across payroll periods and roster amendments."""
from alembic import op
import sqlalchemy as sa
revision="leave_charge_days_261206"
down_revision="duty_resumption_261206"
branch_labels=None
depends_on=None

def upgrade():
    op.add_column("leave_requests",sa.Column("charge_days_json",sa.JSON(),nullable=False,server_default=sa.text("'{}'")))

def downgrade():
    op.drop_column("leave_requests","charge_days_json")
