"""Record employee duty resumption separately from leave approval and attendance."""
from alembic import op
import sqlalchemy as sa
revision="duty_resumption_261206"
down_revision="leave_entitlement_261206"
branch_labels=None
depends_on=None

def upgrade():
    op.add_column("leave_requests",sa.Column("resumption_reported_at",sa.DateTime(timezone=True)))
    op.add_column("leave_requests",sa.Column("resumption_confirmed_at",sa.DateTime(timezone=True)))
    op.add_column("leave_requests",sa.Column("resumption_confirmed_by_user_id",sa.String(36),sa.ForeignKey("users.id",ondelete="SET NULL")))
    op.add_column("leave_requests",sa.Column("resumption_note",sa.Text()))

def downgrade():
    for name in ["resumption_note","resumption_confirmed_by_user_id","resumption_confirmed_at","resumption_reported_at"]:
        op.drop_column("leave_requests",name)
