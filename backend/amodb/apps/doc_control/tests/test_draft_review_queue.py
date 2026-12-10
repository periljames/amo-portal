from datetime import datetime
from types import SimpleNamespace

import pytest

from amodb.apps.doc_control import workspace_dashboard_router as dashboard
from amodb.apps.accounts import access_control


@pytest.mark.parametrize("role,expected", [("AMO_ADMIN", 1), ("DOCUMENT_CONTROL_OFFICER", 1), ("QUALITY_OFFICER", 0), ("AUDITOR", 0)])
def test_unassigned_drafts_follow_workflow_authority(monkeypatch, role, expected):
    workflow = SimpleNamespace(id="wf", manual_id="doc", tenant_id="amo", revision_id="rev", state="DRAFT", updated_at=datetime.now())
    class Query:
        def __init__(self, rows): self.rows = rows
        def filter(self, *args): return self
        def join(self, *args): return self
        def order_by(self, *args): return self
        def limit(self, *args): return self
        def all(self): return self.rows
    class DB:
        def query(self, *entities):
            is_workflow = len(entities) == 1 and entities[0] is dashboard.dm.DocumentWorkflowInstance
            return Query([workflow] if is_workflow else [])
    user = SimpleNamespace(id="user", amo_id="amo", role=role, is_active=True, is_system_account=False, is_superuser=False, effective_amo_id="amo")
    monkeypatch.setattr(
        access_control,
        "evaluate_capability",
        lambda _db, *, user, capability_code, **_kwargs: SimpleNamespace(
            allowed=user.role in {"AMO_ADMIN", "DOCUMENT_CONTROL_OFFICER"}
        ),
    )
    monkeypatch.setattr(dashboard, "resolve_tenant", lambda *a: SimpleNamespace(amo_id="amo"))
    monkeypatch.setattr(dashboard, "_responsibilities_for_user", lambda *a, **kw: {})
    monkeypatch.setattr(dashboard, "_readable_document_labels", lambda *a, **kw: {"doc": {"id": "doc", "code": "CHK", "title": "Checklist"}})
    result = dashboard._my_work(DB(), tenant_slug="tenant", current_user=user)
    assert len(result) == expected
    if expected:
        assert result[0]["status"] == "DRAFT"
        assert result[0]["action_label"] == "Review document"
        assert "workflow=wf" in result[0]["target_path"]
