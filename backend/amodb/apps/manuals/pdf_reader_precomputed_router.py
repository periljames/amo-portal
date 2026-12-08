from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from amodb.apps.accounts import models as account_models
from amodb.apps.doc_control.knowledge_execution_scope import can_execute_profile
from amodb.apps.doc_control.pdfium_service import PdfEngineError, PdfInspection
from amodb.apps.doc_control.workspace_service import get_profile, is_control_user
from amodb.apps.doc_control.knowledge_service import _manual_node_type, EXECUTABLE_NODE_TYPES
from amodb.database import get_db
from amodb.security import get_current_active_user

from .pdf_reader_form_override_router import (
    _engine_http_error,
    _load_direct_context,
    _reader_source_metadata,
    _safe_form_capabilities,
    _safe_reader_cache_path,
)
from .pdf_reader_precompute import cached_pdf_inspection
from .office_layout import OfficeLayoutError, prepare_office_layout_pdf


router = APIRouter(
    prefix="/manuals",
    tags=["Controlled PDF Reader Precomputed Capabilities"],
)


def _reference_reader_policy(payload: dict, *, reference: bool) -> dict:
    payload["document_mode"] = "REFERENCE" if reference else "FORM"
    if reference:
        for key in ("can_fill", "can_save_draft", "can_download_working", "can_flatten", "can_submit", "automatic_form_execution"):
            payload[key] = False
        payload["form_download_mode"] = None
        # Lack of a form execution profile is expected for a reference manual.
        payload["unsupported_reason"] = None
    return payload


def _source_type_value(revision) -> str:
    raw = getattr(revision, "source_type_enum", None)
    return str(getattr(raw, "value", raw or "")).upper()


def _office_layout_inspection(revision):
    derivative = prepare_office_layout_pdf(revision)
    # This PDF is a server-generated, immutable reading derivative. It is not
    # an uploaded executable/form template, so avoid loading and re-inspecting
    # the entire proof on every reader open. PDF.js scripting/XFA remain
    # disabled globally and all working-copy actions stay disabled below.
    inspection = PdfInspection(
        engine="LibreOffice Writer PDF proof",
        engine_version="layout-proof-v1",
        source_sha256=derivative.pdf_sha256,
        page_count=derivative.page_count,
        form_type=0,
        has_acroform=False,
        has_javascript=False,
        is_dynamic_xfa=False,
        encrypted=False,
        can_flatten=False,
        unsupported_reason=None,
        template_fingerprint=None,
    )
    return inspection, derivative


@router.get("/t/{tenant_slug}/{manual_id}/rev/{revision_id}/pdf-capabilities")
async def precomputed_pdf_reader_capabilities(
    tenant_slug: str,
    manual_id: str,
    revision_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _tenant, _manual, revision, execution = _load_direct_context(
        db,
        tenant_slug=tenant_slug,
        manual_id=manual_id,
        revision_id=revision_id,
        current_user=current_user,
    )
    control_profile = get_profile(db, _tenant, _manual.id)
    reference = _manual_node_type(_manual, control_profile) not in EXECUTABLE_NODE_TYPES
    source_type = _source_type_value(revision)
    if source_type in {"DOCX", "DOC", "ODT", "RTF"}:
        try:
            inspection, derivative = await run_in_threadpool(
                _office_layout_inspection,
                revision,
            )
        except OfficeLayoutError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except PdfEngineError as exc:
            raise _engine_http_error(exc) from exc

        payload = _safe_form_capabilities(
            execution,
            inspection,
            execution_allowed=(
                can_execute_profile(current_user, execution)
                if execution is not None
                else True
            ),
        )
        # Office layout proofs are immutable reading derivatives, never editable
        # PDF templates. Inspect the proof itself for trusted reader metadata but
        # keep all working-copy/form actions disabled.
        payload.update(
            {
                "has_javascript": False,
                "source_has_javascript": bool(inspection.has_javascript),
                "javascript_policy": "DISABLED_IN_READER" if inspection.has_javascript else "NONE",
                "can_fill": False,
                "can_save_draft": False,
                "can_download_working": False,
                "can_flatten": False,
                "can_submit": False,
                "automatic_form_execution": False,
                "form_download_mode": None,
                "unsupported_reason": inspection.unsupported_reason,
                "reader_pdf_url": (
                    f"/manuals/t/{tenant_slug.lower()}/{manual_id}/rev/{revision_id}/stream-layout.pdf"
                    f"?v={inspection.source_sha256}"
                ),
                "reader_source_sha256": inspection.source_sha256,
                "reader_size_bytes": derivative.size_bytes,
            }
        )
        return _reference_reader_policy(payload, reference=reference)

    try:
        inspection = await run_in_threadpool(
            cached_pdf_inspection,
            revision,
            prepare_safe_reader=True,
        )
    except PdfEngineError as exc:
        if exc.code == "PDF_STRUCTURE_SCAN_FAILED" and reference:
            # Custody was verified before the structural scan. Do not authorize
            # any form operation or rewrite the approved source on scan failure.
            logging.getLogger(__name__).warning("PDF inspection requires Document Control review: revision=%s code=%s", revision.id, exc.code)
            payload = {
                "renderer": "PDF.js", "processor": "PDFium", "processor_version": "unavailable",
                "source_sha256": revision.source_sha256,
                "reader_source_sha256": revision.source_sha256,
                "page_count": revision.source_page_count or 0,
                "has_acroform": False, "has_javascript": False,
                "javascript_policy": "DISABLED_IN_READER", "is_dynamic_xfa": False, "encrypted": False,
                "can_download_original": bool(getattr(execution, "allow_download", True)), "inspection_status": "REVIEW_REQUIRED",
                "inspection_diagnostic": f"{exc.code}: {exc.message}" if is_control_user(current_user) else None,
            }
            return _reference_reader_policy(payload, reference=True)
        raise _engine_http_error(exc) from exc

    payload = _safe_form_capabilities(
        execution,
        inspection,
        execution_allowed=(
            can_execute_profile(current_user, execution)
            if execution is not None
            else True
        ),
    )
    reader_sha256, reader_size_bytes = await run_in_threadpool(
        _reader_source_metadata,
        revision,
        inspection,
    )
    payload["reader_source_sha256"] = reader_sha256
    payload["reader_size_bytes"] = reader_size_bytes
    if inspection.has_javascript:
        payload["reader_pdf_url"] = (
            f"/manuals/t/{tenant_slug.lower()}/{manual_id}/rev/{revision_id}/script-disabled.pdf"
            f"?v={inspection.source_sha256}"
        )
    payload["inspection_status"] = "VERIFIED"
    return _reference_reader_policy(payload, reference=reference)


@router.get(
    "/t/{tenant_slug}/{manual_id}/rev/{revision_id}/script-disabled.pdf",
    include_in_schema=False,
)
async def precomputed_script_disabled_reader_pdf(
    tenant_slug: str,
    manual_id: str,
    revision_id: str,
    db: Session = Depends(get_db),
    current_user: account_models.User = Depends(get_current_active_user),
):
    _tenant, manual, revision, _execution = _load_direct_context(
        db,
        tenant_slug=tenant_slug,
        manual_id=manual_id,
        revision_id=revision_id,
        current_user=current_user,
    )
    try:
        inspection = await run_in_threadpool(
            cached_pdf_inspection,
            revision,
            prepare_safe_reader=True,
        )
        path = await run_in_threadpool(
            _safe_reader_cache_path,
            revision,
            inspection.source_sha256,
        )
    except PdfEngineError as exc:
        raise _engine_http_error(exc) from exc

    safe_code = "_".join(str(manual.code or "publication").split())
    reader_sha256, _reader_size = await run_in_threadpool(
        _reader_source_metadata,
        revision,
        inspection,
    )
    headers = {
        "Cache-Control": "private, max-age=31536000, immutable",
        "Content-Disposition": f'inline; filename="{safe_code}_SCRIPT_DISABLED.pdf"',
        "X-Content-Type-Options": "nosniff",
        "Content-Encoding": "identity",
        "X-Publication-Source": "script-disabled-working-template",
        "X-AcroForm-Policy": "fillable-no-scripting",
        "X-PDF-Template-SHA256": inspection.source_sha256,
        "X-PDF-Reader-SHA256": reader_sha256,
        "X-PDF-Capability-Cache": "checksum-keyed",
    }
    return FileResponse(path, media_type="application/pdf", headers=headers)
