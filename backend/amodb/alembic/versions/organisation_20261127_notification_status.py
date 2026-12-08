"""Retain preference-suppressed workflow notification outcomes.

The older varchar(19) cannot hold SKIPPED_BY_PREFERENCE. Widening retains
existing delivery evidence and lets the outbox finish without sending mail.
"""
from alembic import op
import sqlalchemy as sa

revision = "org_notice_status_261127"
down_revision = "org_topology_261127"
branch_labels = None
depends_on = None


def upgrade():
    op.alter_column("email_logs", "status", existing_type=sa.String(19), type_=sa.String(32), existing_nullable=False)


def downgrade():
    # A retained suppression outcome must not be truncated on rollback.
    pass
