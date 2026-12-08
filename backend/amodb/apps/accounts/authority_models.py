"""Effective decision mandates tied to real Workforce appointments."""
from datetime import datetime, timezone
from sqlalchemy import Column, String, DateTime, Boolean, ForeignKey, Text, Index, CheckConstraint
from amodb.database import Base
from amodb.user_id import generate_user_id


class DecisionAuthority(Base):
    __tablename__ = "decision_authorities"
    __table_args__ = (
        Index("ix_decision_authority_holder", "amo_id", "user_id", "capability", "valid_to"),
        CheckConstraint("valid_to IS NULL OR valid_to > valid_from", name="ck_decision_authority_dates"),
    )
    id = Column(String(36), primary_key=True, default=generate_user_id)
    amo_id = Column(String(36), ForeignKey("amos.id", ondelete="RESTRICT"), nullable=False)
    user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    placement_id = Column(String(36), ForeignKey("workforce_person_placements.id", ondelete="RESTRICT"), nullable=False)
    capability = Column(String(120), ForeignKey("auth_capability_definitions.code", ondelete="RESTRICT"), nullable=False)
    valid_from = Column(DateTime(timezone=True), nullable=False)
    valid_to = Column(DateTime(timezone=True), nullable=True)
    delegable = Column(Boolean, nullable=False, default=False)
    record_type = Column(String(64), nullable=True)
    reason = Column(Text, nullable=False)
    granted_by_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    revoked_by_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=True)


class AuthorityDelegation(Base):
    __tablename__ = "authority_delegations"
    __table_args__ = (
        Index("ix_authority_delegate", "amo_id", "recipient_user_id", "valid_to"),
        CheckConstraint("valid_to > valid_from", name="ck_authority_delegation_dates"),
    )
    id = Column(String(36), primary_key=True, default=generate_user_id)
    amo_id = Column(String(36), ForeignKey("amos.id", ondelete="RESTRICT"), nullable=False)
    authority_id = Column(String(36), ForeignKey("decision_authorities.id", ondelete="RESTRICT"), nullable=False)
    recipient_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    valid_from = Column(DateTime(timezone=True), nullable=False)
    valid_to = Column(DateTime(timezone=True), nullable=False)
    reason = Column(Text, nullable=False)
    approved_by_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    revoked_by_user_id = Column(String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=True)
