from types import SimpleNamespace
import asyncio

import pytest
from fastapi import HTTPException
from amodb.apps.manuals import pdf_reader_router as core
from amodb.apps.manuals import pdf_reader_precomputed_router as reader
from amodb.apps.doc_control.pdfium_service import PdfEngineError


def test_reference_policy_disables_all_form_operations():
    payload = {key: True for key in ("can_fill", "can_save_draft", "can_download_working", "can_flatten", "can_submit", "automatic_form_execution")}
    payload.update(can_download_original=False, unsupported_reason="No execution profile")
    result = reader._reference_reader_policy(payload, reference=True)
    assert not any(result[key] for key in ("can_fill", "can_save_draft", "can_download_working", "can_flatten", "can_submit", "automatic_form_execution"))
    assert result["can_download_original"] is False
    assert result["unsupported_reason"] is None
    assert result["document_mode"] == "REFERENCE"


@pytest.mark.parametrize("manual_type,title,allowed", [("MANUAL", "Maintenance manual", False), ("CHECKLIST", "Contractor checklist", True)])
def test_form_endpoints_reject_manuals_independent_of_admin(monkeypatch, manual_type, title, allowed):
    tenant = SimpleNamespace(amo_id="tenant")
    manual = SimpleNamespace(id="manual", manual_type=manual_type, title=title, code="DOC001")
    monkeypatch.setattr(core, "_load_publication", lambda *a, **k: (tenant, manual, SimpleNamespace(), None))
    monkeypatch.setattr(core, "require_manual_access", lambda *a: None)
    monkeypatch.setattr(core, "_execution_profile", lambda *a: None)
    args = dict(tenant_slug="tenant", manual_id="manual", revision_id="revision", current_user=SimpleNamespace(is_superuser=True), require_form_execution=True)
    if allowed:
        assert core._load_direct_context(None, **args)[1] is manual
    else:
        with pytest.raises(HTTPException) as caught:
            core._load_direct_context(None, **args)
        assert caught.value.status_code == 409


@pytest.mark.parametrize("code,returns_reading", [("PDF_STRUCTURE_SCAN_FAILED", True), ("PDF_SOURCE_CHECKSUM_MISMATCH", False), ("PDF_UNSAFE_ACTION", False)])
def test_only_structural_scan_failure_allows_reference_reading(monkeypatch, code, returns_reading):
    manual = SimpleNamespace(id="manual", manual_type="MANUAL", title="Maintenance manual", code="MPM001")
    revision = SimpleNamespace(id="revision", source_type_enum="PDF", source_sha256="a" * 64, source_page_count=241)
    monkeypatch.setattr(reader, "_load_direct_context", lambda *a, **k: (SimpleNamespace(), manual, revision, None))
    monkeypatch.setattr(reader, "get_profile", lambda *a: None)
    monkeypatch.setattr(reader, "is_control_user", lambda user: True)
    def fail(*a, **k):
        raise PdfEngineError(code, "Inspection failed", status_code=422)
    monkeypatch.setattr(reader, "cached_pdf_inspection", fail)
    call = reader.precomputed_pdf_reader_capabilities("tenant", "manual", "revision", None, SimpleNamespace())
    if returns_reading:
        payload = asyncio.run(call)
        assert payload["inspection_status"] == "REVIEW_REQUIRED"
        assert payload["source_sha256"] == "a" * 64
        assert payload["can_fill"] is False
        assert code in payload["inspection_diagnostic"]
    else:
        with pytest.raises(HTTPException):
            asyncio.run(call)
