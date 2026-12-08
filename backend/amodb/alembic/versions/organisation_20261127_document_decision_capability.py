"""Register the explicit document decision capability without granting authority.

Existing profiles require a deliberate persisted grant and appointment. Merely
having an executive title must not gain a new decision permission on upgrade.
"""
from uuid import uuid4

from alembic import op
import sqlalchemy as sa

revision = "org_doc_decision_261127"
down_revision = "org_authority_261127"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    existing = bind.execute(sa.text(
        "SELECT id FROM auth_capability_definitions WHERE code=:code"
    ), {"code": "doc_control.document.approve"}).scalar()
    if existing is None:
        bind.execute(sa.text("""
            INSERT INTO auth_capability_definitions (id, code, module, description, created_at)
            VALUES (:id, :code, 'documents', :description, CURRENT_TIMESTAMP)
        """), {"id": str(uuid4()), "code": "doc_control.document.approve",
                 "description": "Record an assigned accountable document decision."})


def downgrade():
    # Retain catalogue identity: grants, decisions and audit history can refer
    # to it after upgrade. Removing it would erase the meaning of those rows.
    pass
