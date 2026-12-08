"""Persist the canonical AMO/document tenant link before concurrent reads.

No documents, permissions or workflow decisions are created. Existing mappings
are preserved; conflicting slugs fail explicitly rather than cross-link tenants.
"""
from uuid import uuid4
from alembic import op
import sqlalchemy as sa

revision = "org_dms_tenant_261203"
down_revision = "org_group_tenant_261127"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    rows = bind.execute(sa.text("""
        SELECT a.id, COALESCE(NULLIF(a.login_slug, ''), a.amo_code) AS slug, a.name
        FROM amos a LEFT JOIN manual_tenants m ON m.amo_id=a.id
        WHERE m.id IS NULL
    """)).mappings().all()
    for row in rows:
        bind.execute(sa.text("""
            INSERT INTO manual_tenants (id, amo_id, slug, name, settings_json)
            VALUES (:id, :amo_id, :slug, :name, '{"ack_due_days": 10}')
        """), {"id": str(uuid4()), "amo_id": row["id"], "slug": row["slug"], "name": row["name"]})
    if bind.dialect.name == "postgresql":
        op.execute("""
            CREATE FUNCTION organisation_create_document_tenant() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                INSERT INTO manual_tenants (id, amo_id, slug, name, settings_json)
                VALUES (gen_random_uuid()::text, NEW.id,
                    COALESCE(NULLIF(NEW.login_slug, ''), NEW.amo_code), NEW.name,
                    '{"ack_due_days": 10}')
                ON CONFLICT (amo_id) DO NOTHING;
                RETURN NEW;
            END;
            $$
        """)
        op.execute("""
            CREATE TRIGGER organisation_document_tenant_after_amo
            AFTER INSERT ON amos FOR EACH ROW
            EXECUTE FUNCTION organisation_create_document_tenant()
        """)


def downgrade():
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("DROP TRIGGER IF EXISTS organisation_document_tenant_after_amo ON amos")
        op.execute("DROP FUNCTION IF EXISTS organisation_create_document_tenant()")
    # Retain tenant identities: controlled documents can reference them.
