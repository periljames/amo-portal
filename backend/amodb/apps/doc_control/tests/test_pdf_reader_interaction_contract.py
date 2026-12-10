from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[5]
ENTRY = ROOT / "frontend/src/pages/manuals/PdfReaderCore.tsx"
CORE = ROOT / "frontend/src/pages/manuals/PdfReaderCoreV4.tsx"
LAYOUT = ROOT / "frontend/src/pages/manuals/PublicationPdfLayoutViewer.tsx"
OFFICE_RENDER = ROOT / "backend/amodb/apps/manuals/office_layout.py"
PUBLICATIONS = ROOT / "frontend/src/pages/manuals/PublicationsReaderPage.tsx"
STYLES = ROOT / "frontend/src/pages/manuals/pdfReaderEngineV3.css"
LIVE_E2E = ROOT / "frontend/tests/e2e/publications-reader-live.spec.ts"
PRECOMPUTE = ROOT / "backend/amodb/apps/manuals/pdf_reader_precompute.py"
PRECOMPUTED_ROUTER = ROOT / "backend/amodb/apps/manuals/pdf_reader_precomputed_router.py"
UPLOAD_GUARD = ROOT / "backend/amodb/apps/manuals/upload_guard_router.py"
ROUTER = ROOT / "backend/amodb/apps/manuals/router.py"
CORE_ROUTER = ROOT / "backend/amodb/apps/manuals/core_router.py"
FAST_READER = ROOT / "backend/amodb/apps/manuals/publications_fast_reader_router.py"


def _source(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def test_tanstack_virtualizer_owns_page_mounting_and_render_priority() -> None:
    source = _source(CORE)

    assert 'from "@tanstack/react-virtual"' in source
    assert "useVirtualizer" in source
    assert "count: pageCount" in source
    assert "getScrollElement: () => viewportRef.current" in source
    assert "rangeExtractor" in source
    assert "virtualizer.getVirtualItems()" in source
    assert "orderedVirtualItems.map" in source
    assert "hotIndexes" in source
    assert "profile.hotPageLimit" in source
    assert "pages.map((page)" not in source
    assert "IntersectionObserver" not in source


def test_tanstack_remeasurement_uses_the_supported_instance_api() -> None:
    source = _source(CORE)

    assert "virtualizer.measure()" in source
    assert "virtualizer.resize()" not in source


def test_navigation_publishes_only_from_the_confirmed_physical_viewport() -> None:
    source = _source(CORE)

    jump = source.split("const jump", 1)[1].split("const setDirtyState", 1)[0]
    physical = source.split("const synchronizePhysicalPage", 1)[1].split(
        "const schedulePhysicalSync", 1
    )[0]

    assert "virtualizer.scrollToIndex" in jump
    assert "publishPhysicalPage" not in jump
    assert "publishPhysicalPage(closest.index + 1)" in physical
    assert "onScroll={handleViewportScroll}" in source
    assert "fastScrolling" in source
    assert "overscan: profile.renderRadius" in source
    assert "fastScrollingRef.current = true" in source
    assert "fastScrollingRef.current = false" in source
    assert "if (!fastScrollingRef.current)" in source
    assert "PAGE_TOP_OFFSET" not in source
    assert "window.scrollBy" not in jump


def test_document_source_is_resolved_once_before_pdf_mount() -> None:
    entry = _source(ENTRY)

    assert "Preparing controlled document" in entry
    assert "chooseSource" in entry
    assert "sourceMountedRef" in entry
    assert "cachedReadOnly" in entry
    assert "reader_pdf_url || props.fileUrl" in entry
    assert "if (!readerFileUrl)" in entry
    assert "sourceChanged" in entry
    assert "readerChanged" in entry
    assert "sourceUrlChanged" in entry
    assert "sourceCachePending" not in entry
    assert "Opening cached document" not in entry


def test_forms_remain_script_disabled_and_controlled_outputs_are_preserved() -> None:
    source = _source(CORE)
    config = _source(ROOT / "frontend/src/pages/manuals/pdfReaderConfig.ts")

    assert "isEvalSupported: false" in config
    assert "enableScripting: false" in config
    assert "enableXfa: false" in config
    assert "PDFScriptingManager" not in source
    assert "renderForms={safeForm}" in source
    assert "capabilities.can_fill" in source
    assert "!capabilities.has_javascript" in source
    assert "savePdfWorkingCopy" in source
    assert "capabilities.source_sha256" in source
    assert "flattenPdfWorkingCopy" in source
    assert "submitPdfWorkingCopy" in source
    for label in (
        "Original PDF",
        "Editable PDF",
        "Completed form pages",
        "Submit retained record",
    ):
        assert label in source


def test_zoom_transforms_immediately_then_sharpens_after_settling() -> None:
    source = _source(CORE)
    styles = _source(STYLES)

    assert "const [ready, setReady] = useState(false)" in source
    assert "const [rasterWidth, setRasterWidth] = useState" in source
    assert "window.setTimeout(() => setRasterWidth" in source
    assert "active ? 160 : 320" in source
    assert "pdfv3-zoom-snapshot" not in source
    assert "data-client-raster-width" in source
    assert 'willChange: "transform"' in source
    assert "pdfv3-page-skeleton" in source
    assert "onRenderSuccess" in source
    assert ".pdfv3-page-surface" in styles
    assert "opacity: 1" in styles
    assert "visibility: visible" in styles
    assert 'className={`pdfv3-page${ready ? " is-ready" : ""}' in source
    assert "aria-hidden={!ready}" in source
    assert "opacity: 1" in styles
    assert "background: #fff !important" in styles
    assert ".pdfv3-page canvas {" in styles
    assert "visibility: visible !important;" in styles


def test_docx_layout_uses_cached_office_pdf_derivative_and_safe_fallback() -> None:
    renderer = _source(OFFICE_RENDER)
    publications = _source(PUBLICATIONS)
    fast_reader = _source(FAST_READER)

    assert '"--convert-to"' in renderer
    assert '"pdf:writer_pdf_Export:"' in renderer
    assert '"UseLosslessCompression"' in renderer
    assert '"ReduceImageResolution"' in renderer
    assert "office_layout_pdf_path" in renderer
    assert "os.replace(output, target)" in renderer
    assert "OFFICE_NORMALIZED_CACHE_DIR" in renderer
    assert "sourceIsPdf ? (metadata?.source_url" in publications
    assert "metadata?.rendered_pdf_url" in publications
    assert "PublicationPdfLayoutViewer" in publications
    assert "officeLayoutProofAvailable = sourceIsOffice && Boolean(metadata?.layout_proof_available && metadata?.rendered_pdf_url)" in publications
    assert 'sourceIsOffice ? "Original Word source retained · PDF layout proof is generated on demand"' in publications
    assert '["DOCX", "DOC", "ODT", "RTF"].includes(sourceType)' in publications
    assert 'originalDownloadLabel = sourceIsOffice' in publications
    assert 'viewMode === "layout" && sourceIsOffice && !officeLayoutProofAvailable && textAvailable' in publications
    assert "Showing indexed text so you can keep reading" in publications
    assert 'readingMode === "layout" ? "text" : "layout"' in publications
    assert 'disabled={!officeLayoutProofAvailable}' in publications
    assert '"X-Publication-Source": "browser-office-derivative"' in _source(CORE_ROUTER)
    assert 'aria-label="Zoom"' in _source(CORE)
    assert '"layout_proof_available": office_layout_ready' in fast_reader
    assert '"reader_mode": "pdf" if source_type == "PDF" or office_layout_supported else "html"' in fast_reader


def test_office_download_preserves_original_source_and_print_uses_pdf_proof() -> None:
    publications = _source(PUBLICATIONS)
    layout = _source(LAYOUT)
    core_router = _source(CORE_ROUTER)

    assert "const downloadPath = sourceIsOffice" in publications
    assert "metadata?.original_source_url || printablePdfPath" in publications
    assert "originalDownloadUrl={downloadPath || viewerPdfPath}" in publications
    assert "printUrl={printablePdfPath || viewerPdfPath}" in publications
    assert "Download original" in publications
    assert "originalDownloadUrl?: string" in layout
    assert "originalDownloadLabel?: string" in layout
    assert "printUrl?: string" in layout
    assert "originalDownloadUrl={originalDownloadUrl || fileUrl}" in layout
    assert "printUrl={printUrl || fileUrl}" in layout
    assert '"X-Publication-Source": "exact-uploaded-original"' in core_router
    assert '"X-Source-SHA256"' in core_router
    assert 'content_disposition_type="attachment"' in core_router


def test_office_processing_does_not_block_async_routes_and_capabilities_inspect_proof() -> None:
    core_router = _source(CORE_ROUTER)
    capability_router = _source(PRECOMPUTED_ROUTER)

    assert "semantic_docx = await run_in_threadpool(_office_semantic_docx_bytes, file, content)" in core_router
    assert "_office_layout_inspection" in capability_router
    assert "PdfInspection(" in capability_router
    assert "source_sha256=derivative.pdf_sha256" in capability_router
    assert 'source_type in {"DOCX", "DOC", "ODT", "RTF"}' in capability_router
    assert '"can_fill": False' in capability_router
    assert '"reader_source_sha256": inspection.source_sha256' in capability_router


def test_background_pdf_cache_is_checksum_bound_and_automatic() -> None:
    bridge = _source(ENTRY)
    cache = _source(ROOT / "frontend/src/pages/manuals/pdfSourceCache.ts")
    fast_reader = _source(FAST_READER)

    assert "savePdfSourceOffline(" in bridge
    assert "backgroundCacheTimer" in bridge
    assert "await mount(live, true, alreadyOffline)" in bridge
    assert "readCachedPdfSource(" in bridge
    assert "preferCachedBytes" in bridge
    assert 'window.addEventListener("offline"' in bridge
    assert "X-Reader-SHA256" in cache
    assert "AES-GCM" in cache
    assert "response.body.getReader()" in cache
    assert "CHUNK_BYTES" in cache
    assert '"X-Reader-SHA256"' in fast_reader
    assert '"Accept-Ranges": "bytes"' in fast_reader
    assert "max-age=31536000, immutable" in fast_reader


def test_local_pdf_handoff_preserves_page_and_fast_scroll_state() -> None:
    source = _source(CORE)

    assert "documentLoadedRef" in source
    assert "documentLoadedRef.current ? currentPageRef.current : initialPage" in source
    assert "overscan: profile.renderRadius" in source
    assert "fastScrollingRef" in source
    assert "if (!fastScrollingRef.current)" in source
    assert "}, 90);" in source


def test_draft_status_is_presented_simply_without_changing_governance_state() -> None:
    source = _source(PUBLICATIONS)

    assert '{isPublished ? "Controlled publication" : "DRAFT"}' in source
    assert "<strong>DRAFT — not yet issued</strong>" in source


def test_working_copy_autosave_is_generation_and_lifecycle_safe() -> None:
    source = _source(CORE)

    assert "editGenerationRef" in source
    assert "lifecycleGenerationRef" in source
    assert "autosaveInFlightRef" in source
    assert "autosaveQueuedRef" in source
    assert "isPdfWorkingCopyGenerationCurrent" in source
    assert "isPdfDraftLifecycleCurrent" in source
    assert "await deletePdfWorkingCopy(identity).catch(() => undefined)" in source
    assert "clearAutosaveTimer()" in source


def test_exact_111_page_browser_gate_covers_all_recorded_failures() -> None:
    source = _source(LIVE_E2E)

    for setting in (
        "E2E_PUBLICATION_111_PAGE_PATH",
        "E2E_PUBLICATION_TOC_TARGET",
        "E2E_PUBLICATION_TOC_TARGET_PAGE",
        "E2E_PUBLICATION_PDF_LINK_SOURCE_PAGE",
        "E2E_PUBLICATION_PDF_LINK_TARGET_PAGE",
        "E2E_PUBLICATION_FORM_PAGE",
        "E2E_PUBLICATION_FORM_FIELD_SELECTOR",
    ):
        assert setting in source
    assert 'toContainText("/ 111")' in source
    assert "expectUsableBitmap" in source
    assert "pdfv3-page-skeleton" in source
    assert "waitForPhysicalPage(page, TOC_TARGET_PAGE)" in source
    assert "waitForPhysicalPage(page, PDF_LINK_TARGET_PAGE)" in source
    assert "expectConfiguredFormValue" in source
    assert "Editable PDF" in source
    assert "Completed form pages" in source
    assert "CAPABILITY_RESPONSE_MS" in source
    assert "pdfSources.size).toBe(1)" in source


def test_reader_owns_a_dedicated_scroll_viewport_without_shell_offsets() -> None:
    styles = _source(STYLES)
    source = _source(CORE)

    assert "overflow: auto" in styles
    assert "overscroll-behavior: contain" in styles
    assert 'className="pdfv3-viewport"' in source
    assert "position: sticky" not in styles
    assert "scroll-margin-top" not in styles
    assert "PAGE_TOP_OFFSET" not in source
    assert 'className="publication-to-top"' not in _source(PUBLICATIONS)
    assert "display: none !important" in styles


def test_contents_is_controlled_only_by_publications_reader_react_state() -> None:
    layout = _source(LAYOUT)

    assert "alignActiveNavigationRow" not in layout
    assert "classList.toggle" not in layout
    assert "aria-current" not in layout
    assert "container.scrollTo" not in layout
    assert "routeIndexedSearchToPdf" in layout
    assert "setReaderNavigationRequest" in layout
    assert "onOutlineReady={onOutlineReady}" in layout


def test_pdf_capabilities_and_safe_derivative_are_precomputed_by_checksum() -> None:
    precompute = _source(PRECOMPUTE)
    route = _source(PRECOMPUTED_ROUTER)
    upload = _source(UPLOAD_GUARD)
    composition = _source(ROUTER)

    assert "_inspection_cache_path" in precompute
    assert "source_sha256.lower()" in precompute
    assert "os.replace(temporary, target)" in precompute
    assert "cached_pdf_inspection" in precompute
    assert "_safe_reader_cache_path" in precompute
    assert "precompute_pdf_reader_assets" in upload
    assert "background_tasks.add_task(precompute_pdf_reader_assets, revision_id)" in upload
    assert "cached_pdf_inspection" in route
    assert "reader_pdf_url" in route
    assert composition.index(
        "router.include_router(_pdf_reader_precomputed_router)"
    ) < composition.index(
        "router.include_router(_pdf_reader_form_override_router)"
    )


def test_navigation_success_settles_before_same_page_early_return() -> None:
    source = _source(CORE)
    physical = source.split("const publishPhysicalPage", 1)[1].split(
        "const synchronizePhysicalPage", 1
    )[0]
    jump = source.split("const jump", 1)[1].split("const setDirtyState", 1)[0]

    assert "settleNavigation(next)" in physical
    assert physical.index("settleNavigation(next)") < physical.index(
        "if (next === currentPageRef.current) return"
    )
    assert "pageIsAtReadingLine(page)" in jump
    assert "currentPageRef.current === page" in jump
    assert "setActionError(`Page ${page} could not be brought into view" in jump


def test_internal_pdf_links_are_resolved_and_use_meaningful_page_hashes() -> None:
    source = _source(CORE)

    assert 'id={`pdf-page-${page}`}' in source
    assert '".annotationLayer .linkAnnotation"' in source
    assert "resolveInternalPage" in source
    assert "resolvePdfTargetPage" in source
    assert 'anchor.href = `#pdf-page-${targetPage}`' in source
    assert "event.preventDefault()" in source
    assert "onInternalPage(targetPage)" in source
    assert 'window.location.hash.match(/^#pdf-page-' in source
    assert 'window.history.replaceState(null, "", `#pdf-page-${pageNumber}`)' in source


def test_pdf_workspace_uses_remaining_height_and_compacts_outer_chrome() -> None:
    styles = _source(STYLES)

    assert ".publication-reader-page:has(.pdfv3-reader)" in styles
    assert "height: calc(100dvh - var(--tenant-topbar-height, 50px))" in styles
    assert ".publication-control-banner" in styles
    assert ".publication-floating-header select" in styles
    assert ".publication-reader-workspace" in styles
    assert "flex: 1 1 auto" in styles
    assert ".publication-navigation" in styles
    assert "height: 100%" in styles
    assert ".publication-reader-page:has(.pdfv3-reader) .pdfv3-reader" in styles
    assert "min-height: 0" in styles
