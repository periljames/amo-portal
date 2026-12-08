"""A generated PDF must not be streamed one binary line at a time."""
import asyncio
from pathlib import Path
from types import SimpleNamespace
from amodb.apps.manuals import publications_router as publications


def test_generated_pdf_is_sent_as_one_complete_binary_body(monkeypatch):
    payload = b"%PDF-1.7\n" + (b"binary-stream-data\n" * 100_000) + b"%%EOF"
    monkeypatch.setattr(publications, "_load_publication", lambda *args: (None, SimpleNamespace(code="MTM"), SimpleNamespace(rev_number="0")))
    monkeypatch.setattr(publications, "_source_path", lambda revision: Path("draft.pdf"))
    monkeypatch.setattr(publications, "_is_published", lambda revision: False)
    monkeypatch.setattr(publications, "_source_type", lambda revision: "PDF")
    monkeypatch.setattr(publications, "office_layout_pdf_path", lambda revision: None)
    monkeypatch.setattr(publications, "_watermark_uncontrolled_source", lambda path: payload)
    response = publications.rendered_publication_pdf("tenant", "manual", "revision", db=None)
    messages = []
    async def send(message):
        messages.append(message)
    asyncio.run(response({"type": "http"}, None, send))
    bodies = [message for message in messages if message["type"] == "http.response.body"]
    assert len(bodies) == 1
    assert bodies[0]["body"] == payload
    assert not bodies[0].get("more_body", False)
    assert response.headers["content-length"] == str(len(payload))
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-disposition"] == 'attachment; filename="MTM_Rev_0_UNCONTROLLED.pdf"'
    assert response.headers["cache-control"] == "private, no-store"

def test_watermarked_derivative_cache_is_bound_to_source_bytes(tmp_path, monkeypatch):
    import fitz
    source = tmp_path / "manual.pdf"
    def write_source(text):
        doc = fitz.open()
        doc.new_page().insert_text((72, 120), text)
        doc.save(source)
        doc.close()
    write_source("First source")
    first = publications._watermark_uncontrolled_source(source)
    assert publications._watermark_uncontrolled_source(source) == first
    with fitz.open(stream=first, filetype="pdf") as pdf:
        assert "DRAFT" in pdf[0].get_text()
        assert "First source" in pdf[0].get_text()
    source.unlink()
    write_source("Changed source")
    changed = publications._watermark_uncontrolled_source(source)
    assert changed != first
    with fitz.open(stream=changed, filetype="pdf") as pdf:
        assert "Changed source" in pdf[0].get_text()
        assert "DRAFT" in pdf[0].get_text()
