"""Reconcile explicit group-membership tenant ownership without rewriting history."""
from alembic import op
import sqlalchemy as sa

revision = "org_group_tenant_261127"
down_revision = "org_notice_status_261127"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("user_group_members")}
    if "amo_id" not in columns:
        op.add_column("user_group_members", sa.Column("amo_id", sa.String(36), nullable=True))
        bind.execute(sa.text("""UPDATE user_group_members m SET amo_id=g.amo_id
            FROM user_groups g, users u WHERE m.group_id=g.id AND m.user_id=u.id
            AND g.amo_id=u.amo_id AND m.amo_id IS NULL"""))
    invalid = bind.execute(sa.text("""SELECT count(*) FROM user_group_members m
        LEFT JOIN user_groups g ON g.id=m.group_id LEFT JOIN users u ON u.id=m.user_id
        WHERE m.amo_id IS NULL OR g.id IS NULL OR u.id IS NULL
        OR m.amo_id<>g.amo_id OR m.amo_id<>u.amo_id""")).scalar_one()
    if invalid:
        raise RuntimeError("Group membership tenant conflicts require review before migration")
    op.alter_column("user_group_members", "amo_id", existing_type=sa.String(36), nullable=False)
    foreign_keys = inspector.get_foreign_keys("user_group_members")
    if not any(key["constrained_columns"] == ["amo_id"] for key in foreign_keys):
        op.create_foreign_key("fk_user_group_members_amo_id_amos", "user_group_members", "amos",
                              ["amo_id"], ["id"], ondelete="CASCADE")
    if not any(index["name"] == "ix_user_group_members_amo_id" for index in inspector.get_indexes("user_group_members")):
        op.create_index("ix_user_group_members_amo_id", "user_group_members", ["amo_id"])


def downgrade():
    # Retain the tenant identity used by group history and access inspection.
    pass
