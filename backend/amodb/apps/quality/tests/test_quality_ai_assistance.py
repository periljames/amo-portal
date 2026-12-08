import hashlib
import zipfile
from types import SimpleNamespace
from unittest.mock import MagicMock

import fitz
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from amodb.apps.ai.evidence import read_evidence
from amodb.apps.quality import ai_assistance


def test_pdf_evidence_is_checksum_verified_and_preserves_page_citations(tmp_path):
    path = tmp_path / "submitted.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((72, 72), "Inspection record: serial ABC123, inspected on 2026-12-03.")
        doc.new_page().insert_text((72, 72), "Inspector sign-off is missing.")
        doc.save(path)
    result = read_evidence(path, filename=path.name, sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    assert result["pages"] == 2
    assert [item["page"] for item in result["passages"]] == [1, 2]
    assert "ABC123" in result["passages"][0]["text"]
    assert "missing" in result["passages"][1]["text"]
    assert not result["warnings"]
    with pytest.raises(ValueError, match="checksum"):
        read_evidence(path, filename=path.name, sha256="0" * 64)


def test_blank_scanned_pdf_is_never_reported_as_read(tmp_path):
    path = tmp_path / "scan.pdf"
    with fitz.open() as doc:
        doc.new_page()
        doc.save(path)
    result = read_evidence(path, filename=path.name, sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    assert result["passages"] == []
    assert "OCR" in result["warnings"][0]


def test_reading_limit_is_explicit(tmp_path):
    path = tmp_path / "record.txt"
    path.write_text("recorded evidence " * 100)
    result = read_evidence(path, filename=path.name, sha256=hashlib.sha256(path.read_bytes()).hexdigest(), max_chars=40)
    assert len(result["passages"][0]["text"]) == 40
    assert result["warnings"]


def test_word_evidence_preserves_table_columns_and_excludes_style_metadata(tmp_path):
    path = tmp_path / "form.docx"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Inspection record</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Inspector</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Unsigned</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
        archive.writestr("word/styles.xml", '<styles><name>THIS IS NOT SUBMITTED EVIDENCE</name></styles>')
    result = read_evidence(path, filename=path.name, sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    assert "Inspector | Unsigned" in result["passages"][0]["text"]
    assert "NOT SUBMITTED EVIDENCE" not in result["passages"][0]["text"]


@pytest.mark.parametrize("ids", [[], ["invented"], ["audit:1", "invented"]])
def test_analysis_rejects_missing_or_fabricated_citations(ids):
    with pytest.raises(ValueError):
        ai_assistance.validated_sections({"sections": [{"title": "Observation", "text": "Draft", "source_ids": ids}]}, {"audit:1"})


def test_report_requires_explicit_audit_context():
    with pytest.raises(ValidationError):
        ai_assistance.QualityAssistRequest(purpose="REPORT")


def test_foreign_or_deleted_audit_does_not_reach_provider(monkeypatch):
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = None
    monkeypatch.setattr(ai_assistance, "apply_tenant_db_context", lambda *_args, **_kwargs: None)
    provider = MagicMock()
    monkeypatch.setattr(ai_assistance, "AIService", provider)
    ctx = SimpleNamespace(amo_id="tenant-1", user_id="user-1", admin_view=False)
    with pytest.raises(HTTPException) as error:
        ai_assistance.assist_quality(db, ctx=ctx, payload=ai_assistance.QualityAssistRequest(purpose="REPORT", audit_id="00000000-0000-0000-0000-000000000001"))
    assert error.value.status_code == 404
    provider.assert_not_called()


def test_draft_sections_keep_only_server_known_sources():
    assert ai_assistance.validated_sections({"sections": [{"title": "Evidence", "text": "Needs review", "source_ids": ["audit:1", "audit:1"]}]}, {"audit:1"})[0]["source_ids"] == ["audit:1"]
