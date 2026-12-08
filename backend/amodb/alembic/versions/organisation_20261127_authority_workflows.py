"""Persist scoped decision mandates and shared approval orchestration.

Reconciles only existing appointments with matching effective persisted grants.
No role title creates an appointment or supplies regulatory acceptance evidence.
"""
from alembic import op
import sqlalchemy as sa
from datetime import datetime, timezone, timedelta
from uuid import uuid5, NAMESPACE_URL

revision = "org_authority_261127"
down_revision = "quality_cap_unified_261121"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('decision_authorities',
        sa.Column('id', sa.String(length=36), primary_key=True, nullable=False),
        sa.Column('amo_id', sa.String(length=36), sa.ForeignKey('amos.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('placement_id', sa.String(length=36), sa.ForeignKey('workforce_person_placements.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('capability', sa.String(length=120), sa.ForeignKey('auth_capability_definitions.code', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('valid_from', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.Column('valid_to', sa.DateTime(timezone=True), primary_key=False, nullable=True),
        sa.Column('delegable', sa.Boolean(), primary_key=False, nullable=False),
        sa.Column('record_type', sa.String(length=64), primary_key=False, nullable=True),
        sa.Column('reason', sa.Text(), primary_key=False, nullable=False),
        sa.Column('granted_by_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=True),
        sa.Column('revoked_at', sa.DateTime(timezone=True), primary_key=False, nullable=True),
        sa.Column('revoked_by_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=True),
        sa.CheckConstraint('valid_to IS NULL OR valid_to > valid_from', name='ck_decision_authorities_ck_decision_authority_dates'),
    )
    op.create_index('ix_decision_authority_holder', 'decision_authorities', ['amo_id', 'user_id', 'capability', 'valid_to'], unique=False)
    op.create_table('authority_delegations',
        sa.Column('id', sa.String(length=36), primary_key=True, nullable=False),
        sa.Column('amo_id', sa.String(length=36), sa.ForeignKey('amos.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('authority_id', sa.String(length=36), sa.ForeignKey('decision_authorities.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('recipient_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('valid_from', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.Column('valid_to', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.Column('reason', sa.Text(), primary_key=False, nullable=False),
        sa.Column('approved_by_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('revoked_at', sa.DateTime(timezone=True), primary_key=False, nullable=True),
        sa.Column('revoked_by_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=True),
        sa.CheckConstraint('valid_to > valid_from', name='ck_authority_delegations_ck_authority_delegation_dates'),
    )
    op.create_index('ix_authority_delegate', 'authority_delegations', ['amo_id', 'recipient_user_id', 'valid_to'], unique=False)
    op.create_table('workflow_policies',
        sa.Column('id', sa.String(length=36), primary_key=True, nullable=False),
        sa.Column('amo_id', sa.String(length=36), sa.ForeignKey('amos.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('entity_type', sa.String(length=64), primary_key=False, nullable=False),
        sa.Column('version', sa.Integer(), primary_key=False, nullable=False),
        sa.Column('definition', sa.JSON(), primary_key=False, nullable=False),
        sa.Column('published_at', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.Column('published_by_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.UniqueConstraint('amo_id','entity_type','version', name='uq_workflow_policy_version'),
    )
    op.create_index('ix_workflow_policies_amo_id', 'workflow_policies', ['amo_id'], unique=False)
    op.create_table('approval_instances',
        sa.Column('id', sa.String(length=36), primary_key=True, nullable=False),
        sa.Column('amo_id', sa.String(length=36), sa.ForeignKey('amos.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('entity_type', sa.String(length=64), primary_key=False, nullable=False),
        sa.Column('entity_id', sa.String(length=64), primary_key=False, nullable=False),
        sa.Column('revision', sa.String(length=128), primary_key=False, nullable=False),
        sa.Column('pending_key', sa.String(length=160), primary_key=False, nullable=True),
        sa.Column('policy_id', sa.String(length=36), sa.ForeignKey('workflow_policies.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('status', sa.String(length=24), primary_key=False, nullable=False),
        sa.Column('stage_index', sa.Integer(), primary_key=False, nullable=False),
        sa.Column('submitted_by_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('record_context', sa.JSON(), primary_key=False, nullable=False),
        sa.Column('blocked_reason', sa.String(length=100), primary_key=False, nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.UniqueConstraint('amo_id','pending_key', name='uq_approval_pending_record'),
        sa.CheckConstraint("status IN ('OPEN','BLOCKED','APPROVED','RETURNED','REJECTED','CANCELLED')", name='ck_approval_instances_ck_approval_instance_status'),
    )
    op.create_index('ix_approval_instances_amo_id', 'approval_instances', ['amo_id'], unique=False)
    op.create_index('ix_approval_record', 'approval_instances', ['amo_id', 'entity_type', 'entity_id', 'created_at'], unique=False)
    op.create_table('approval_assignments',
        sa.Column('id', sa.String(length=36), primary_key=True, nullable=False),
        sa.Column('amo_id', sa.String(length=36), sa.ForeignKey('amos.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('instance_id', sa.String(length=36), sa.ForeignKey('approval_instances.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('stage_index', sa.Integer(), primary_key=False, nullable=False),
        sa.Column('reviewer_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('task_id', sa.String(length=36), sa.ForeignKey('tasks.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('status', sa.String(length=24), primary_key=False, nullable=False),
        sa.Column('due_at', sa.DateTime(timezone=True), primary_key=False, nullable=True),
        sa.Column('authority_snapshot', sa.JSON(), primary_key=False, nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.UniqueConstraint('task_id', name='uq_approval_assignments_task_id'),
        sa.UniqueConstraint('instance_id','stage_index','reviewer_user_id', name='uq_approval_stage_reviewer'),
        sa.CheckConstraint("status IN ('PENDING','DECIDED','CANCELLED','REASSIGNED')", name='ck_approval_assignments_ck_approval_assignment_status'),
    )
    op.create_index('ix_approval_assignee', 'approval_assignments', ['amo_id', 'reviewer_user_id', 'status', 'due_at'], unique=False)
    op.create_table('approval_decisions',
        sa.Column('id', sa.String(length=36), primary_key=True, nullable=False),
        sa.Column('amo_id', sa.String(length=36), sa.ForeignKey('amos.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('assignment_id', sa.String(length=36), sa.ForeignKey('approval_assignments.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('actor_user_id', sa.String(length=36), sa.ForeignKey('users.id', ondelete='RESTRICT'), primary_key=False, nullable=False),
        sa.Column('decision', sa.String(length=16), primary_key=False, nullable=False),
        sa.Column('reason', sa.Text(), primary_key=False, nullable=False),
        sa.Column('authority_snapshot', sa.JSON(), primary_key=False, nullable=False),
        sa.Column('revision', sa.String(length=128), primary_key=False, nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), primary_key=False, nullable=False),
        sa.UniqueConstraint('assignment_id', name='uq_approval_decision_assignment'),
    )
    op.create_index('ix_approval_decisions_amo_id', 'approval_decisions', ['amo_id'], unique=False)
    _reconcile_existing_appointments()
    if op.get_bind().dialect.name == "postgresql":
        for table in TABLES:
            op.execute(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY')
            op.execute(f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY')
            op.execute(f"CREATE POLICY tenant_boundary ON {table} USING (amo_id = NULLIF(current_setting('app.tenant_id', true), '')) WITH CHECK (amo_id = NULLIF(current_setting('app.tenant_id', true), ''))")
        op.execute("""CREATE FUNCTION prevent_approval_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'Published approval policies and decisions are immutable'; END; $$""")
        for table in ("workflow_policies", "approval_decisions"):
            op.execute(f"CREATE TRIGGER immutable_approval_history BEFORE UPDATE OR DELETE ON {table} FOR EACH ROW EXECUTE FUNCTION prevent_approval_history_mutation()")


def _reconcile_existing_appointments():
    bind = op.get_bind()
    # Scope each read for RLS without disabling protections on existing tables.
    tenants = bind.execute(sa.text("SELECT id FROM amos")).scalars().all()
    protected = {
        "qms.audit.programme.approve", "qms.audit.programme.quality_review",
        "qms.car.close", "qms.car.review", "qms.car.reject",
        "qms.document.approve", "qms.document.publish", "qms.document.review",
        "qms.authorization.approve", "qms.authorization.review",
        "qms.authorization.exemption.approve", "qms.reports.attest_authority",
        "doc_control.revision.publish",
    }
    for tenant in tenants:
        if bind.dialect.name == "postgresql":
            bind.execute(sa.text("SELECT set_config('app.tenant_id', :tenant, true)"), {"tenant": str(tenant)})
        rows = bind.execute(sa.text("""
            SELECT DISTINCT p.id AS placement_id, p.amo_id, p.user_id, p.effective_from, p.effective_to, c.code
            FROM workforce_person_placements p
            JOIN workforce_positions pos ON pos.id=p.position_id AND pos.amo_id=p.amo_id AND pos.is_active=true
            JOIN workforce_org_units unit ON unit.id=p.org_unit_id AND unit.amo_id=p.amo_id AND unit.is_active=true
            JOIN users u ON u.id=p.user_id AND u.amo_id=p.amo_id AND u.is_active=true AND u.is_system_account=false
            JOIN auth_user_role_assignments a ON a.user_id=p.user_id AND a.amo_id=p.amo_id AND a.role_id=pos.access_profile_id
                AND (a.valid_from IS NULL OR a.valid_from <= CURRENT_TIMESTAMP)
                AND (a.valid_to IS NULL OR a.valid_to > CURRENT_TIMESTAMP)
            JOIN auth_role_definitions r ON r.id=a.role_id AND r.amo_id=p.amo_id AND r.is_active=true
            JOIN auth_role_capability_bindings b ON b.role_id=r.id
            JOIN auth_capability_definitions c ON c.id=b.capability_id
            WHERE p.amo_id=:tenant
        """), {"tenant": str(tenant)}).mappings()
        for row in rows:
            if row["code"] not in protected:
                continue
            start = row["effective_from"]
            end = row["effective_to"]
            if isinstance(start, str):
                from datetime import date
                start = date.fromisoformat(start)
                end = date.fromisoformat(end) if end else None
            params = dict(row)
            params.update(id=str(uuid5(NAMESPACE_URL, f"authority:{tenant}:{row['placement_id']}:{row['code']}")),
                          start=datetime.combine(start, datetime.min.time(), tzinfo=timezone.utc),
                          end=datetime.combine(end + timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc) if end else None)
            bind.execute(sa.text("""INSERT INTO decision_authorities
                (id,amo_id,user_id,placement_id,capability,valid_from,valid_to,delegable,reason)
                VALUES (:id,:amo_id,:user_id,:placement_id,:code,:start,:end,false,
                'Reconciled from an existing appointment and matching persisted access grant')"""), params)


TABLES = ("decision_authorities", "authority_delegations", "workflow_policies", "approval_instances", "approval_assignments", "approval_decisions")


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        for table in ("workflow_policies", "approval_decisions"):
            op.execute(f"DROP TRIGGER IF EXISTS immutable_approval_history ON {table}")
        op.execute("DROP FUNCTION IF EXISTS prevent_approval_history_mutation()")
    for table in reversed(TABLES):
        op.drop_table(table)
