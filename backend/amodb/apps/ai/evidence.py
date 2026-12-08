"""Local, bounded extraction with provenance for advisory evidence review."""
from __future__ import annotations

import hashlib
import zipfile
from pathlib import Path

from amodb.apps.doc_control.document_text_extractor import extract_document_text


def read_evidence(path: Path, *, filename: str, sha256: str, max_chars: int = 18000) -> dict:
    # Only callers with a resolved, authorised storage reference may supply paths.
    if path.stat().st_size > 25 * 1024 * 1024:
        raise ValueError("File exceeds the 25 MB analysis limit")
    content = path.read_bytes()
    digest = hashlib.sha256(content).hexdigest()
    if not sha256 or digest != sha256.lower():
        raise ValueError("Stored file checksum does not match; analysis withheld")
    suffix = Path(filename).suffix.lower()
    warnings: list[str] = []
    passages: list[dict] = []
    if suffix == ".pdf":
        import fitz
        with fitz.open(stream=content, filetype="pdf") as document:
            total_pages = len(document)
            remaining = max_chars
            for index, page in enumerate(document):
                if index >= 100 or remaining <= 0:
                    warnings.append("Reading limit reached; remaining pages were not evaluated")
                    break
                text = page.get_text("text").strip()
                if not text:
                    warnings.append(f"Page {index + 1} has no searchable text; OCR or manual review required")
                    continue
                excerpt = text[:remaining]
                passages.append({"page": index + 1, "text": excerpt})
                remaining -= len(excerpt)
                if len(excerpt) < len(text):
                    warnings.append(f"Page {index + 1} was only partially read")
        return {"sha256": digest, "pages": total_pages, "passages": passages, "warnings": warnings}
    if suffix in {".docx", ".xlsx", ".xlsm", ".pptx"}:
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) > 10000 or sum(item.file_size for item in entries) > 100 * 1024 * 1024:
                raise ValueError("Office package exceeds the safe extraction limit")
    if suffix not in {".docx", ".xlsx", ".xlsm", ".pptx", ".txt", ".csv", ".md"}:
        return {"sha256": digest, "pages": None, "passages": [], "warnings": ["This file type requires OCR or manual review; no text was evaluated"]}
    result = extract_document_text(filename, content, "application/octet-stream")
    if result.warning:
        warnings.append(result.warning)
    if result.truncated or len(result.text) > max_chars:
        warnings.append("Reading limit reached; only the opening text was evaluated")
    if result.text:
        passages.append({"page": None, "text": result.text[:max_chars]})
    return {"sha256": digest, "pages": None, "passages": passages, "warnings": warnings}
