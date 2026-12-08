"""Approval orchestration; domain records retain their own lifecycle state."""
from datetime import datetime, timezone

from sqlalchemy import Column, String, Integer, DateTime, JSON, ForeignKey, UniqueConstraint, Index, Text, CheckConstraint
from amodb.database import Base
from amodb.user_id import generate_user_id


def now():
    return datetime.now(timezone.utc)


class WorkflowPolicy(Base):
    __tablename__ = "workflow_policies"
    __table_args__ = (UniqueConstraint("amo_id", "entity_type", "version", name="uq_workflow_policy_version"),)
    id = Column(String(36), primary_key=True, default=generate_user_id)
    amo_id = Column(String(36), ForeignKey("amos.id", ondelete="RESTRICT"), nullable=False, index=True)
    entity_type = Column(String(64), nullable=False)
    version = Column(Integer, nullable=False)
    definition = Column(JSON, nullable=False)
    published_at = Column(DateTime(timezone=True), nullable=False, default=now)
    published_by_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)


class ApprovalInstance(Base):
    __tablename__ = "approval_instances"
    __table_args__ = (
        UniqueConstraint("amo_id", "pending_key", name="uq_approval_pending_record"),
        Index("ix_approval_record", "amo_id", "entity_type", "entity_id", "created_at"),
        CheckConstraint("status IN ('OPEN','BLOCKED','APPROVED','RETURNED','REJECTED','CANCELLED')", name="ck_approval_instance_status"),
    )
    id = Column(String(36), primary_key=True, default=generate_user_id)
    amo_id = Column(String(36), ForeignKey("amos.id", ondelete="RESTRICT"), nullable=False, index=True)
    entity_type = Column(String(64), nullable=False)
    entity_id = Column(String(64), nullable=False)
    revision = Column(String(128), nullable=False)
    pending_key = Column(String(160), nullable=True)
    policy_id = Column(String(36), ForeignKey("workflow_policies.id", ondelete="RESTRICT"), nullable=False)
    status = Column(String(24), nullable=False, default="OPEN")
    stage_index = Column(Integer, nullable=False, default=0)
    submitted_by_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    record_context = Column(JSON, nullable=False, default=dict)
    blocked_reason = Column(String(100), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=now, onupdate=now)


class ApprovalAssignment(Base):
    __tablename__ = "approval_assignments"
    __table_args__ = (
        UniqueConstraint("instance_id", "stage_index", "reviewer_user_id", name="uq_approval_stage_reviewer"),
        Index("ix_approval_assignee", "amo_id", "reviewer_user_id", "status", "due_at"),
        CheckConstraint("status IN ('PENDING','DECIDED','CANCELLED','REASSIGNED')", name="ck_approval_assignment_status"),
    )
    id = Column(String(36), primary_key=True, default=generate_user_id)
    amo_id = Column(String(36), ForeignKey("amos.id", ondelete="RESTRICT"), nullable=False)
    instance_id = Column(String(36), ForeignKey("approval_instances.id", ondelete="RESTRICT"), nullable=False)
    stage_index = Column(Integer, nullable=False)
    reviewer_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    task_id = Column(String(36), ForeignKey("tasks.id", ondelete="RESTRICT"), nullable=False, unique=True)
    status = Column(String(24), nullable=False, default="PENDING")
    due_at = Column(DateTime(timezone=True), nullable=True)
    authority_snapshot = Column(JSON, nullable=False, default=dict)
    created_at = Column(DateTime(timezone=True), nullable=False, default=now)


class ApprovalDecision(Base):
    __tablename__ = "approval_decisions"
    __table_args__ = (UniqueConstraint("assignment_id", name="uq_approval_decision_assignment"),)
    id = Column(String(36), primary_key=True, default=generate_user_id)
    amo_id = Column(String(36), ForeignKey("amos.id", ondelete="RESTRICT"), nullable=False, index=True)
    assignment_id = Column(String(36), ForeignKey("approval_assignments.id", ondelete="RESTRICT"), nullable=False)
    actor_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    decision = Column(String(16), nullable=False)
    reason = Column(Text, nullable=False)
    authority_snapshot = Column(JSON, nullable=False)
    revision = Column(String(128), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=now)
