"""Retain actual topology revisions; never invent pre-migration history."""
from alembic import op
import sqlalchemy as sa

revision = "org_topology_261127"
down_revision = "org_doc_decision_261127"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("workforce_topology_history",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("amo_id", sa.String(36), sa.ForeignKey("amos.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("entity_type", sa.String(16), nullable=False),
        sa.Column("entity_id", sa.String(36), nullable=False),
        sa.Column("effective_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("record", sa.JSON(), nullable=False),
        sa.Column("actor_user_id", sa.String(64)))
    op.create_index("ix_workforce_topology_asof", "workforce_topology_history",
                    ["amo_id", "entity_type", "entity_id", "effective_at"])
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    op.execute("ALTER TABLE workforce_topology_history ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE workforce_topology_history FORCE ROW LEVEL SECURITY")
    op.execute("""CREATE POLICY workforce_topology_tenant ON workforce_topology_history
        USING (amo_id = current_setting('app.tenant_id', true))
        WITH CHECK (amo_id = current_setting('app.tenant_id', true))""")
    # One revision per changed entity, not a whole-tenant snapshot per write.
    op.execute("""CREATE FUNCTION record_workforce_topology_history() RETURNS trigger AS $$
    DECLARE value jsonb; tenant text; previous_tenant text;
    BEGIN
        value := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) || jsonb_build_object('is_active', false)
                      ELSE to_jsonb(NEW) END;
        tenant := value->>'amo_id';
        previous_tenant := current_setting('app.tenant_id', true);
        PERFORM set_config('app.tenant_id', tenant, true);
        INSERT INTO workforce_topology_history
            (id, amo_id, entity_type, entity_id, effective_at, record, actor_user_id)
        VALUES (gen_random_uuid()::text, tenant, TG_ARGV[0], value->>'id', clock_timestamp(), value,
                nullif(current_setting('app.user_id', true), ''));
        PERFORM set_config('app.tenant_id', coalesce(previous_tenant, ''), true);
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
    END; $$ LANGUAGE plpgsql""")
    for table, kind in (("workforce_org_units", "UNIT"), ("workforce_positions", "POSITION")):
        for tenant in bind.execute(sa.text("SELECT id FROM amos")).scalars().all():
            bind.execute(sa.text("SELECT set_config('app.tenant_id', :tenant, true)"), {"tenant": str(tenant)})
            bind.execute(sa.text(f"""INSERT INTO workforce_topology_history
                (id,amo_id,entity_type,entity_id,effective_at,record)
                SELECT gen_random_uuid()::text, amo_id, :kind, id, CURRENT_TIMESTAMP, to_jsonb(t)
                FROM {table} t WHERE amo_id=:tenant"""), {"tenant": str(tenant), "kind": kind})
        op.execute(f"""CREATE TRIGGER workforce_topology_revision AFTER INSERT OR UPDATE OR DELETE ON {table}
            FOR EACH ROW EXECUTE FUNCTION record_workforce_topology_history('{kind}')""")
    op.execute("""CREATE TRIGGER immutable_topology_history BEFORE UPDATE OR DELETE ON workforce_topology_history
        FOR EACH ROW EXECUTE FUNCTION prevent_approval_history_mutation()""")


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        for table in ("workforce_org_units", "workforce_positions"):
            op.execute(f"DROP TRIGGER workforce_topology_revision ON {table}")
        op.execute("DROP FUNCTION record_workforce_topology_history()")
    op.drop_table("workforce_topology_history")
