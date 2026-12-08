from datetime import datetime
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from amodb.apps.manuals import core_router, models
from amodb.apps.manuals.schemas import AcknowledgeRequest


def setup(monkeypatch, *, status=models.ManualRevisionStatus.PUBLISHED, acknowledged=None):
    tenant = SimpleNamespace(id="tenant", amo_id="amo")
    revision = SimpleNamespace(status_enum=status, source_sha256="a" * 64)
    ack = SimpleNamespace(id="ack", acknowledged_at=acknowledged, acknowledgement_text=None, status_enum="PENDING")
    db = MagicMock()
    queries = []
    for row in (revision, ack):
        query = MagicMock()
        query.join.return_value = query
        query.filter.return_value = query
        query.with_for_update.return_value = query
        query.first.return_value = row
        queries.append(query)
    db.query.side_effect = queries
    monkeypatch.setattr(core_router, "_tenant_by_slug", lambda *_: tenant)
    audit = MagicMock()
    monkeypatch.setattr(core_router, "_audit", audit)
    user = SimpleNamespace(id="user", amo_id="amo", is_superuser=False)
    return db, ack, user, audit


def call(db, user, fingerprint="a" * 64):
    return core_router.acknowledge_revision("tenant", "manual", "revision", AcknowledgeRequest(acknowledgement_text="Read test publication", expected_source_sha256=fingerprint), MagicMock(), db, user)


def test_acknowledgement_retry_preserves_receipt(monkeypatch):
    stamp = datetime(2026, 1, 1)
    db, ack, user, audit = setup(monkeypatch, acknowledged=stamp)
    assert call(db, user)["acknowledged_at"] == stamp
    db.commit.assert_not_called()
    audit.assert_not_called()


@pytest.mark.parametrize("status,fingerprint", [(models.ManualRevisionStatus.DRAFT, "a" * 64), (models.ManualRevisionStatus.PUBLISHED, "b" * 64)])
def test_stale_or_unpublished_acknowledgement_conflicts(monkeypatch, status, fingerprint):
    db, ack, user, audit = setup(monkeypatch, status=status)
    with pytest.raises(HTTPException) as caught:
        call(db, user, fingerprint)
    assert caught.value.status_code == 409
    assert ack.acknowledged_at is None
    db.commit.assert_not_called()


def test_acknowledgement_rejects_other_tenant(monkeypatch):
    db, ack, user, audit = setup(monkeypatch)
    user.amo_id = "other"
    with pytest.raises(HTTPException) as caught:
        call(db, user)
    assert caught.value.status_code == 403
    db.query.assert_not_called()


def test_acknowledgement_accepts_assigned_revision(monkeypatch):
    db, ack, user, audit = setup(monkeypatch)
    assert call(db, user)["status"] == "ok"
    assert ack.status_enum == "ACKNOWLEDGED"
    db.commit.assert_called_once()
    audit.assert_called_once()
