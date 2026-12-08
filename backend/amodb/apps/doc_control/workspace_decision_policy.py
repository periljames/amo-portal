from __future__ import annotations

from amodb.apps.accounts.tenant_authority import tenant_member

from fastapi import HTTPException

from amodb.apps.accounts import models as account_models

def is_decision_approver(user: account_models.User) -> bool:
    from sqlalchemy.orm import object_session
    from amodb.apps.accounts.decision_authority import resolve_authority
    if not tenant_member(user):
        return False
    if getattr(user, "_admin_profile_elevated", False):
        return True
    if not hasattr(user, "_sa_instance_state"):
        return False
    db = object_session(user)
    return bool(db is not None and resolve_authority(db, user=user,
                capability="doc_control.document.approve")["allowed"])


def require_decision_approver(user: account_models.User) -> None:
    if not is_decision_approver(user):
        raise HTTPException(
            status_code=403,
            detail="Accountable document approval privileges required",
        )
