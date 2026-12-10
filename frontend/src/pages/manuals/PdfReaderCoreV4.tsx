import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type FC,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Download,
  Bookmark,
  Link2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  FilePenLine,
  HardDriveDownload,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Minus,
  PanelLeft,
  Plus,
  Printer,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { Document, Page, pdfjs } from "react-pdf";

import type { DocumentationRecord } from "../../services/documentation";
import {
  flattenPdfWorkingCopy,
  submitPdfWorkingCopy,
  type PdfReaderCapabilities,
} from "../../services/pdfReader";
import {
  downloadBlob,
  fetchPublicationBlob,
  publicationPdfSource,
} from "../../services/publications";
import {
  PDF_DOCUMENT_OPTIONS,
  getPdfReaderPerformanceProfile,
  pdfDevicePixelRatio,
} from "./pdfReaderConfig";
import {
  clampPdfValue,
  copyPdfBytes,
  highlightPdfText,
  isPdfDraftLifecycleCurrent,
  isPdfWorkingCopyGenerationCurrent,
  outputPdfFilename,
  safePdfFilename,
  searchPdfDocument,
  type PdfSearchOptions,
  type PdfSearchResult,
} from "./pdfReaderEngine";
import {
  PDF_ZOOM_STEPS,
  clampPdfZoom,
  parsePdfScaleValue,
  pdfPageWidth,
  type PdfScaleMode,
} from "./pdfReaderToolbarModel";
import {
  deletePdfWorkingCopy,
  readPdfWorkingCopy,
  savePdfWorkingCopy,
  type PdfWorkingCopyIdentity,
  type StoredPdfWorkingCopy,
} from "./pdfWorkingCopyStore";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import "./pdfReaderEngineV3.css";
import "./pdfReaderDenseToolbar.css";
import { getCachedUser } from "../../services/auth";
import { readPagePreview, savePagePreview } from "./pdfPagePreviewCache";
import { usePdfGestures, type PdfZoomAnchor } from "./usePdfGestures";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

const PdfDocument = Document as unknown as FC<Record<string, unknown>>;
const PdfPage = Page as unknown as FC<Record<string, unknown>>;
const PAGE_GAP = 18;
const PAGE_TOP_INSET = 14;
const NAVIGATION_TIMEOUT_MS = 12_000;

type PdfDocumentHandle = {
  numPages: number;
  getOutline?: () => Promise<PdfOutlineSourceItem[] | null>;
  getDestination?: (name: string) => Promise<unknown[] | null>;
  getPageIndex?: (value: unknown) => Promise<number>;
  getPage: (pageNumber: number) => Promise<{
    getTextContent: () => Promise<{ items: Array<{ str?: string }> }>;
  }>;
  getFieldObjects?: () => Promise<Record<string, Array<Record<string, unknown>>> | null>;
  saveDocument?: () => Promise<Uint8Array>;
  annotationStorage?: {
    onSetModified?: () => void;
    onResetModified?: () => void;
  };
};

type PdfItemClickTarget = {
  id?: string | null;
  subtype?: string | null;
  dest?: string | unknown[] | null;
  pageIndex?: number | null;
  pageNumber?: number | null;
  url?: string | null;
  unsafeUrl?: string | null;
  fieldType?: string | null;
};

type PdfOutlineSourceItem = {
  title?: string | null;
  dest?: string | unknown[] | null;
  items?: PdfOutlineSourceItem[];
};

type PdfLoadedPage = {
  originalWidth?: number;
  originalHeight?: number;
  view?: number[];
};

export type PdfReaderOutlineItem = {
  id: string;
  title: string;
  page: number;
  level: number;
};

export type PdfReaderNavigationRequest = {
  page: number;
  token: number;
};

export type PdfReaderOfflineControl = {
  state: "CHECKING" | "UNAVAILABLE" | "AVAILABLE" | "SAVING" | "ERROR";
  error?: string;
  supported: boolean;
  onSave: () => Promise<void>;
  onRemove: () => Promise<void>;
};

export type PdfReaderCoreProps = {
  fileUrl: string;
  originalDownloadUrl?: string;
  originalDownloadLabel?: string;
  favourite?: boolean;
  onToggleFavourite?: () => void;
  printUrl?: string;
  title: string;
  filename?: string | null;
  sourceByteLength?: number | null;
  identity: PdfWorkingCopyIdentity;
  uncontrolled?: boolean;
  initialPage?: number;
  initialZoom?: number;
  initialSearchQuery?: string;
  navigationRequest?: PdfReaderNavigationRequest | null;
  capabilities?: PdfReaderCapabilities | null;
  offlineControl?: PdfReaderOfflineControl;
  compact?: boolean;
  renderPageOverlay?: (pageNumber: number) => ReactNode;
  onPageChange?: (pageNumber: number) => void;
  onZoomChange?: (zoomPercent: number) => void;
  onAcroFormDetected?: (hasAcroForm: boolean) => void;
  onOutlineReady?: (items: PdfReaderOutlineItem[]) => void;
  onDocumentSearchReady?: (search: (query: string, signal: AbortSignal) => Promise<PdfSearchResult[]>) => void;
  onSourceLoadError?: (error: unknown) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSubmitWorkingCopy?: (file: File) => Promise<DocumentationRecord>;
  onRecordCreated?: (record: DocumentationRecord) => void;
};

const READ_ONLY: PdfReaderCapabilities = {
  renderer: "PDF.js",
  processor: "PDFium",
  processor_version: "unavailable",
  source_sha256: "",
  page_count: 0,
  has_acroform: false,
  has_javascript: false,
  is_dynamic_xfa: false,
  encrypted: false,
  unsupported_reason: null,
  can_fill: false,
  can_save_draft: false,
  can_download_original: true,
  can_download_working: false,
  can_flatten: false,
  can_submit: false,
};

const uniquePages = (values: Iterable<number>): number[] => [...new Set(values)]
  .filter((value) => Number.isInteger(value) && value > 0)
  .sort((left, right) => left - right);

async function resolveOutline(pdf: PdfDocumentHandle): Promise<PdfReaderOutlineItem[]> {
  const source = await pdf.getOutline?.().catch(() => null);
  if (!Array.isArray(source)) return [];
  const rows: PdfReaderOutlineItem[] = [];

  const visit = async (items: PdfOutlineSourceItem[], level: number, prefix: string): Promise<void> => {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      let destination = item?.dest;
      if (typeof destination === "string") {
        destination = await pdf.getDestination?.(destination).catch(() => null);
      }
      const reference = Array.isArray(destination) ? destination[0] : null;
      let page = typeof reference === "number" ? reference + 1 : 0;
      if (!page && reference && pdf.getPageIndex) {
        page = (await pdf.getPageIndex(reference).catch(() => -1)) + 1;
      }
      const id = `${prefix}-${index}`;
      if (page > 0) {
        rows.push({
          id,
          title: String(item?.title || `Page ${page}`),
          page,
          level,
        });
      }
      if (item?.items?.length) await visit(item.items, level + 1, id);
    }
  };

  await visit(source, 1, "outline");
  return rows;
}

function detectedFormPages(
  fields: Record<string, Array<Record<string, unknown>>> | null,
  pageCount: number,
): number[] {
  const pages = new Set<number>();
  Object.values(fields || {}).flat().forEach((field) => {
    const raw = Number(field.page ?? field.pageIndex ?? field.page_number);
    if (!Number.isFinite(raw)) return;
    const page = raw >= 0 && raw < pageCount ? raw + 1 : raw;
    if (page >= 1 && page <= pageCount) pages.add(page);
  });
  return uniquePages(pages);
}

function VirtualPdfPage({
  previewKey,
  page,
  width,
  ratio,
  safeForm,
  query,
  searchOptions,
  uncontrolled,
  active,
  renderOverlay,
  maxDevicePixelRatio,
  maxCanvasPixels,
  onMetrics,
  onFormDetected,
  onEdited,
  onTextReady,
  onPageReady,
  resolveInternalPage,
  onInternalPage,
}: {
  previewKey: string;
  page: number;
  width: number;
  ratio: number;
  safeForm: boolean;
  query: string;
  searchOptions: PdfSearchOptions;
  uncontrolled: boolean;
  active: boolean;
  renderOverlay?: (pageNumber: number) => ReactNode;
  maxDevicePixelRatio: number;
  maxCanvasPixels: number;
  onMetrics: (page: number, ratio: number, originalWidth: number) => void;
  onFormDetected: (page: number) => void;
  onEdited: (page: number) => void;
  onTextReady: (page: number) => void;
  onPageReady: (page: number) => void;
  resolveInternalPage: (target: PdfItemClickTarget) => Promise<number | null>;
  onInternalPage: (page: number) => void;
}) {
  const pageRef = useRef<HTMLElement | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const previewSaved = useRef(false);
  useEffect(() => {
    setPreviewUrl("");
    previewSaved.current = false;
    if (!previewKey || safeForm) return;
    let disposed = false;
    let url = "";
    void readPagePreview(previewKey).then(blob => {
      if (disposed || !blob) return;
      url = URL.createObjectURL(blob);
      setPreviewUrl(url);
    });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [previewKey, safeForm]);
  const annotationGenerationRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    if (!ready || !previewKey || safeForm || previewSaved.current) return;
    const capture = () => {
      const canvas = pageRef.current?.querySelector<HTMLCanvasElement>("canvas");
      if (!canvas) return;
      previewSaved.current = true;
      void savePagePreview(previewKey, canvas);
    };
    if (window.requestIdleCallback) {
      const idle = window.requestIdleCallback(capture);
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(capture, 250);
    return () => window.clearTimeout(timer);
  }, [previewKey, ready, safeForm]);
  const [renderRequested, setRenderRequested] = useState(() => active);
  const [internalTargets, setInternalTargets] = useState<Record<string, PdfItemClickTarget>>({});
  const [internalPages, setInternalPages] = useState<Record<string, number>>({});
  // Transform immediately during zoom, then rasterise at the settled width.
  // A permanently stretched first canvas makes source images and fine print blur.
  const [rasterWidth, setRasterWidth] = useState(() => Math.max(1, width));
  useEffect(() => {
    if (Math.abs(width / rasterWidth - 1) < 0.04) return;
    const timer = window.setTimeout(() => setRasterWidth(Math.max(1, width)), active ? 160 : 320);
    return () => window.clearTimeout(timer);
  }, [active, rasterWidth, width]);

  const textRenderer = useCallback(({ str }: { str: string }) => (
    highlightPdfText(str, query, searchOptions, false)
  ), [query, searchOptions]);
  // Keep layers mounted across page transitions; rebuilding selectable text and
  // link annotations on every wheel crossing stalls the main thread.
  const renderTextLayer = ready || Boolean(query.trim());
  const renderAnnotationLayer = ready || safeForm;

  useEffect(() => {
    if (renderRequested) return;
    // Paint the reading page first. Nearby pages warm only when the browser
    // has idle time, rather than competing with the first visible canvas.
    if (!active && typeof window.requestIdleCallback === "function") {
      const idle = window.requestIdleCallback(() => setRenderRequested(true), { timeout: 150 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(() => setRenderRequested(true), active ? 0 : 40);
    return () => window.clearTimeout(timer);
  }, [active, renderRequested]);

  useEffect(() => {
    if (!ready || !pageRef.current) return;
    const keys = Object.keys(internalTargets);
    const annotations = [...pageRef.current.querySelectorAll<HTMLElement>(".annotationLayer .linkAnnotation")];
    annotations.forEach((annotation, index) => {
      const id = annotation.dataset.annotationId || annotation.getAttribute("data-annotation-id") || keys[index];
      const targetPage = id ? internalPages[id] : undefined;
      const anchor = annotation.querySelector<HTMLAnchorElement>("a");
      if (!anchor || !targetPage) return;
      anchor.href = `#pdf-page-${targetPage}`;
      anchor.dataset.pdfTargetPage = String(targetPage);
      anchor.setAttribute("aria-label", `${anchor.getAttribute("aria-label") || "PDF link"} · page ${targetPage}`);
    });
  }, [internalPages, internalTargets, ready]);

  return (
    <article
      ref={pageRef}
      id={`pdf-page-${page}`}
      className={`pdfv3-page${ready ? " is-ready" : ""}${active ? " is-current" : ""}`}
      data-page-number={page}
      style={{
        "--pdfv3-page-width": `${width}px`,
        "--pdfv3-page-ratio": String(ratio),
      } as CSSProperties}
      onClickCapture={(event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const annotation = target.closest<HTMLElement>(".annotationLayer .linkAnnotation");
        if (!annotation || !pageRef.current?.contains(annotation)) return;
        const keys = Object.keys(internalTargets);
        const annotations = [...pageRef.current.querySelectorAll<HTMLElement>(".annotationLayer .linkAnnotation")];
        const annotationId = annotation.dataset.annotationId
          || annotation.getAttribute("data-annotation-id")
          || keys[annotations.indexOf(annotation)];
        const targetPage = annotationId ? internalPages[annotationId] : undefined;
        if (!targetPage) return;
        event.preventDefault();
        event.stopPropagation();
        onInternalPage(targetPage);
      }}
      onInput={(event: FormEvent<HTMLElement>) => {
        if (safeForm && (event.target as HTMLElement).closest(".annotationLayer")) onEdited(page);
      }}
      onChange={(event: FormEvent<HTMLElement>) => {
        if (safeForm && (event.target as HTMLElement).closest(".annotationLayer")) onEdited(page);
      }}
    >
      {!ready && previewUrl ? <img src={previewUrl} alt="" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "fill", pointerEvents: "none", zIndex: 2 }} /> : null}
      {!ready && !previewUrl ? (
        <div className="pdfv3-page-skeleton" role="status" aria-label={`Rendering page ${page}`}>
          {failed ? (
            <>
              <AlertTriangle size={18} />
              <span>{failed}</span>
            </>
          ) : (
            <>
              <LoaderCircle className="is-spinning" size={18} />
              <span>Rendering page {page}…</span>
            </>
          )}
        </div>
      ) : null}

      <div
        className="pdfv3-page-surface"
        aria-hidden={!ready}
        data-client-raster-width={Math.round(rasterWidth)}
        style={{
          width: rasterWidth,
          transform: `scale(${width / rasterWidth})`,
          transformOrigin: "top left",
          position: "absolute",
          top: 0,
          left: 0,
          willChange: "transform",
        }}
      >
        {renderRequested ? <PdfPage
          pageNumber={page}
          width={rasterWidth}
          renderMode="canvas"
          renderTextLayer={renderTextLayer}
          renderAnnotationLayer={renderAnnotationLayer}
          renderForms={safeForm}
          devicePixelRatio={pdfDevicePixelRatio(
            maxDevicePixelRatio,
            rasterWidth,
            rasterWidth * ratio,
            maxCanvasPixels,
          )}
          customTextRenderer={textRenderer}
          loading={null}
          error={null}
          onGetAnnotationsSuccess={(annotations: PdfItemClickTarget[]) => {
            if (annotations.some((item) => item?.subtype === "Widget" || item.fieldType)) {
              onFormDetected(page);
            }

            const links = annotations.filter((item) => (
              item?.subtype === "Link"
              && !item?.url
              && !item?.unsafeUrl
              && Boolean(
                item?.dest
                || item?.pageNumber
                || (item?.pageIndex !== undefined && item?.pageIndex !== null)
              )
            ));
            const targets = Object.fromEntries(
              links.map((item, index) => [String(item.id || `link-${index}`), item]),
            );
            setInternalTargets(targets);
            const generation = ++annotationGenerationRef.current;
            void Promise.all(
              Object.entries(targets).map(async ([id, item]) => [id, await resolveInternalPage(item)] as const),
            ).then((resolved) => {
              if (generation !== annotationGenerationRef.current) return;
              setInternalPages(Object.fromEntries(
                resolved.filter((entry): entry is readonly [string, number] => Boolean(entry[1])),
              ));
            });
          }}
          onLoadSuccess={(loaded: PdfLoadedPage) => {
            const originalWidth = Number(loaded?.originalWidth || loaded?.view?.[2] || 612);
            const originalHeight = Number(
              loaded?.originalHeight || loaded?.view?.[3] || originalWidth * 1.414,
            );
            onMetrics(page, originalHeight / originalWidth, originalWidth);
          }}
          onRenderSuccess={() => {
            setFailed("");
            setReady(true);
            onPageReady(page);
          }}
          onRenderError={(error: unknown) => {
            setReady(false);
            setFailed(error instanceof Error ? error.message : `Page ${page} could not be rendered.`);
          }}
          onRenderTextLayerSuccess={() => onTextReady(page)}
        /> : null}
      </div>

      {uncontrolled ? <span className="pdfv3-watermark">DRAFT</span> : null}
      {renderOverlay?.(page)}
    </article>
  );
}

export default function PdfReaderCoreV4({
  fileUrl,
  originalDownloadUrl,
  originalDownloadLabel,
  favourite,
  onToggleFavourite,
  printUrl,
  title,
  filename,
  identity,
  uncontrolled = false,
  initialPage = 1,
  initialZoom = 100,
  initialSearchQuery = "",
  navigationRequest,
  capabilities: suppliedCapabilities,
  offlineControl,
  compact = false,
  renderPageOverlay,
  onPageChange,
  onZoomChange,
  onAcroFormDetected,
  onOutlineReady,
  onDocumentSearchReady,
  onSourceLoadError,
  onDirtyChange,
  onSubmitWorkingCopy,
  onRecordCreated,
}: PdfReaderCoreProps) {
  const capabilities = suppliedCapabilities || READ_ONLY;
  const profile = useMemo(() => getPdfReaderPerformanceProfile(), []);
  const hostRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pdfRef = useRef<PdfDocumentHandle | null>(null);
  const serializationRef = useRef<Promise<Uint8Array> | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const autosaveInFlightRef = useRef<Promise<void> | null>(null);
  const autosaveQueuedRef = useRef(false);
  const editGenerationRef = useRef(0);
  const lifecycleGenerationRef = useRef(0);
  const dirtyRef = useRef(false);
  const editedPagesRef = useRef<number[]>([]);
  const currentPageRef = useRef(Math.max(1, initialPage));
  const appliedExternalNavigationRef = useRef("");
  const documentLoadedRef = useRef(false);
  const restoredPageRef = useRef<number | null>(null);
  const pendingPageRef = useRef<number | null>(null);
  const navigationTimerRef = useRef<number | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchControllerRef = useRef<AbortController | null>(null);

  const [draft, setDraft] = useState<StoredPdfWorkingCopy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(Math.max(1, initialPage));
  const [pageInput, setPageInput] = useState(String(Math.max(1, initialPage)));
  const [pageRatios, setPageRatios] = useState<Record<number, number>>({});
  const [pageOriginalWidths, setPageOriginalWidths] = useState<Record<number, number>>({});
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(clampPdfZoom(initialZoom));
  const [fitMode, setFitMode] = useState<PdfScaleMode>(() => window.matchMedia("(max-width: 650px)").matches ? "WIDTH" : initialZoom === 100 ? "AUTO" : "CUSTOM");
  const [formPages, setFormPages] = useState<number[]>([]);
  const [formDetectedByDocument, setFormDetectedByDocument] = useState(false);
  const [editedPages, setEditedPages] = useState<number[]>([]);
  const [dirty, setDirty] = useState(false);
  const [formHintVisible, setFormHintVisible] = useState(false);
  const [draftState, setDraftState] = useState<"" | "SAVING" | "SAVED" | "ERROR">("");
  useEffect(() => {
    if (!dirty) return;
    setFormHintVisible(true);
    const timer = window.setTimeout(() => setFormHintVisible(false), 4000);
    return () => window.clearTimeout(timer);
  }, [dirty]);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const originalTransferRef = useRef<{ key: string; promise: ReturnType<typeof fetchPublicationBlob> } | null>(null);
  const [preparedDownload, setPreparedDownload] = useState<{ url: string; filename: string; kind: "original" | "viewing" } | null>(null);
  useEffect(() => () => {
    if (preparedDownload) URL.revokeObjectURL(preparedDownload.url);
  }, [preparedDownload]);
  useEffect(() => { setPreparedDownload(null); }, [fileUrl]);
  const [busy, setBusy] = useState<"" | "ORIGINAL" | "WORKING" | "FLATTEN" | "SUBMIT">("");
  const [record, setRecord] = useState<DocumentationRecord | null>(null);
  const [searchOpen, setSearchOpen] = useState(Boolean(initialSearchQuery));
  const [query, setQuery] = useState(initialSearchQuery);
  const [searchOptions, setSearchOptions] = useState<PdfSearchOptions>({
    caseSensitive: false,
    wholeWord: false,
  });
  const [searchResults, setSearchResults] = useState<PdfSearchResult[]>([]);
  const [searchIndex, setSearchIndex] = useState(-1);
  const [searchBusy, setSearchBusy] = useState(false);
  useEffect(() => {
    if (!initialSearchQuery) return;
    setQuery(initialSearchQuery);
    setSearchOpen(true);
  }, [initialSearchQuery]);
  const [hotIndexes, setHotIndexes] = useState<number[]>([]);
  // A requested distant page must remain mounted while the virtualizer catches
  // up with the scroll offset and PDF.js completes its first raster.
  const [navigationTarget, setNavigationTarget] = useState<number | null>(null);
  const fastScrollingRef = useRef(false);
  const scrollSettleTimerRef = useRef<number | null>(null);
  const [viewLinkCopied, setViewLinkCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const source = useMemo(() => publicationPdfSource(fileUrl), [fileUrl]);
  const readerFile = useMemo(
    () => (draft ? { data: new Uint8Array(draft.bytes.slice(0)) } : source),
    [draft, source],
  );
  const outputName = safePdfFilename(filename || "", `${title}.pdf`);
  const formDetected = Boolean(capabilities.has_acroform || formDetectedByDocument);
  const safeForm = Boolean(
    capabilities.can_fill
      && formDetected
      && !capabilities.has_javascript
      && !capabilities.is_dynamic_xfa
      && !capabilities.encrypted,
  );

  const measuredRatios = Object.values(pageRatios);
  const measuredWidths = Object.values(pageOriginalWidths);
  const fallbackRatio = pageRatios[1] || measuredRatios[0] || 1.414;
  const fallbackActualWidth = pageOriginalWidths[1]
    || measuredWidths[0]
    || 612;
  const availableWidth = Math.max(1, Math.min(1800, hostSize.width - (compact ? 16 : 34)));
  const availableHeight = Math.max(1, hostSize.height - (PAGE_TOP_INSET * 2));
  const pageWidthFor = useCallback((page: number) => pdfPageWidth({
    mode: fitMode,
    zoom,
    availableWidth,
    availableHeight,
    pageRatio: pageRatios[page] || fallbackRatio,
    actualWidth: pageOriginalWidths[page] || fallbackActualWidth,
  }), [
    availableHeight,
    availableWidth,
    fallbackActualWidth,
    fallbackRatio,
    fitMode,
    pageOriginalWidths,
    pageRatios,
    zoom,
  ]);
  const currentActualWidth = pageOriginalWidths[currentPage] || fallbackActualWidth;
  const pageWidth = pageWidthFor(currentPage);
  const viewportReady = hostSize.width > 0 && hostSize.height > 0;

  const gestureAnchorRef = useRef<PdfZoomAnchor | null>(null);
  const touchInput = usePdfGestures(viewportRef, Math.round(pageWidth / Math.max(1, currentActualWidth) * 100), (value, anchor) => {
    gestureAnchorRef.current = anchor;
    pendingPageRef.current = null;
    setNavigationTarget(null);
    if (navigationTimerRef.current !== null) window.clearTimeout(navigationTimerRef.current);
    setFitMode("CUSTOM");
    setZoom(clampPdfZoom(value));
  });

  const rangeExtractor = useCallback((range: Range) => {
    const visible = defaultRangeExtractor(range);
    const retained = hotIndexes.filter((index) => index >= 0 && index < pageCount);
    const target = navigationTarget !== null && navigationTarget >= 1 && navigationTarget <= pageCount
      ? [navigationTarget - 1]
      : [];
    return [...new Set([...visible, ...retained, ...target])].sort((left, right) => left - right);
  }, [hotIndexes, navigationTarget, pageCount]);

  const virtualizer = useVirtualizer({
    count: pageCount,
    initialRect: { width: Math.max(1, hostSize.width), height: Math.max(320, hostSize.height) },
    getScrollElement: () => viewportRef.current,
    estimateSize: (index) => (
      Math.round(pageWidthFor(index + 1) * (pageRatios[index + 1] || fallbackRatio)) + PAGE_GAP
    ),
    useAnimationFrameWithResizeObserver: true,
    useScrollendEvent: "onscrollend" in window,
    overscan: profile.renderRadius,
    rangeExtractor,
    getItemKey: (index) => index + 1,
  });

  const settleNavigation = useCallback((page: number) => {
    if (pendingPageRef.current !== page) return;
    pendingPageRef.current = null;
    setActionError("");
    if (navigationTimerRef.current !== null) {
      window.clearTimeout(navigationTimerRef.current);
      navigationTimerRef.current = null;
    }
  }, []);

  const pageIsAtReadingLine = useCallback((page: number): boolean => {
    const viewport = viewportRef.current;
    if (!viewport) return false;
    const anchor = viewport.scrollTop + PAGE_TOP_INSET;
    const item = virtualizer.getVirtualItems().find((candidate) => candidate.index === page - 1);
    return Boolean(item && item.start <= anchor + 2 && item.end > anchor);
  }, [virtualizer]);

  const publishPhysicalPage = useCallback((page: number) => {
    const next = clampPdfValue(page, 1, Math.max(1, pageCount));
    // A virtualizer estimate can reach page N before PDF.js has rendered it.
    // Clearing the pending jump at that point lets a subsequent scroll defer
    // and evict N, bouncing a 2,000-page reader back to page 1.
    if (pendingPageRef.current === next) {
      const readyPage = viewportRef.current?.querySelector<HTMLElement>(
        `.pdfv3-page[data-page-number="${next}"].is-ready`,
      );
      if (readyPage && pageIsAtReadingLine(next)) settleNavigation(next);
    }
    if (next === currentPageRef.current) return;
    currentPageRef.current = next;
    setCurrentPage(next);
    setPageInput(String(next));
    onPageChange?.(next);

    if (!fastScrollingRef.current) {
      setHotIndexes((previous) => {
        const candidates: number[] = [];
        for (let distance = 0; distance <= profile.renderRadius; distance += 1) {
          if (distance === 0) candidates.push(next - 1);
          else candidates.push(next - 1 + distance, next - 1 - distance);
        }
        return [...new Set([...candidates, ...previous])]
          .filter((index) => index >= 0 && index < pageCount)
          .slice(0, profile.hotPageLimit);
      });
    }
  }, [onPageChange, pageCount, pageIsAtReadingLine, profile.hotPageLimit, profile.renderRadius, settleNavigation]);

  const synchronizePhysicalPage = useCallback(() => {
    // Do not let a transient virtualizer range at the old scroll offset
    // reset an explicit distant-page request before the target has rendered.
    if (pendingPageRef.current !== null) return;
    const viewport = viewportRef.current;
    if (!viewport || !pageCount) return;
    const anchor = viewport.scrollTop + PAGE_TOP_INSET;
    const items = virtualizer.getVirtualItems();
    if (!items.length) return;

    const containing = items.find((item) => item.start <= anchor && item.end > anchor);
    const closest = containing || items.reduce((best, item) => (
      Math.abs(item.start - anchor) < Math.abs(best.start - anchor) ? item : best
    ), items[0]);
    publishPhysicalPage(closest.index + 1);
  }, [pageCount, publishPhysicalPage, virtualizer]);

  const schedulePhysicalSync = useCallback(() => {
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      synchronizePhysicalPage();
    });
  }, [synchronizePhysicalPage]);

  const handleViewportScroll = useCallback(() => {
    // A programmatic deep jump generates scroll events while virtual row
    // measurements settle. Keep its requested render window pinned until ready.
    if (pendingPageRef.current !== null) {
      schedulePhysicalSync();
      return;
    }
    if (!fastScrollingRef.current) {
      fastScrollingRef.current = true;
      // Retain the bounded warm canvases during scrolling; dropping them here
      // forces adjacent pages to rasterise again on every wheel gesture.
    }
    if (scrollSettleTimerRef.current !== null) {
      window.clearTimeout(scrollSettleTimerRef.current);
    }
    scrollSettleTimerRef.current = window.setTimeout(() => {
      scrollSettleTimerRef.current = null;
      fastScrollingRef.current = false;
      const page = currentPageRef.current;
      const candidates: number[] = [];
      for (let distance = 0; distance <= profile.renderRadius; distance += 1) {
        if (distance === 0) candidates.push(page - 1);
        else candidates.push(page - 1 + distance, page - 1 - distance);
      }
      setHotIndexes((previous) => (
        [...new Set([...candidates, ...previous])]
          .filter((index) => index >= 0 && index < pageCount)
          .slice(0, profile.hotPageLimit)
      ));
    }, 90);
    schedulePhysicalSync();
  }, [pageCount, profile.hotPageLimit, profile.renderRadius, schedulePhysicalSync]);

  const jump = useCallback((requested: number, behavior: "auto" | "smooth" = "auto") => {
    if (!pageCount) return;
    const page = clampPdfValue(requested, 1, pageCount);
    pendingPageRef.current = page;
    setNavigationTarget(page);
    fastScrollingRef.current = false;
    currentPageRef.current = page;
    setCurrentPage(page);
    setPageInput(String(page));
    onPageChange?.(page);
    setActionError("");

    if (navigationTimerRef.current !== null) window.clearTimeout(navigationTimerRef.current);
    navigationTimerRef.current = window.setTimeout(() => {
      window.requestAnimationFrame(() => {
        if (currentPageRef.current === page && pageIsAtReadingLine(page)) {
          settleNavigation(page);
        } else if (pendingPageRef.current === page) {
          pendingPageRef.current = null;
          setNavigationTarget((current) => current === page ? null : current);
          setActionError(`Page ${page} could not be brought into view. Retry the navigation action.`);
          synchronizePhysicalPage();
        }
        navigationTimerRef.current = null;
      });
    }, NAVIGATION_TIMEOUT_MS);

    virtualizer.scrollToIndex(page - 1, { align: "start", behavior });
    window.requestAnimationFrame(() => {
      virtualizer.scrollToIndex(page - 1, { align: "start", behavior: "auto" });
      schedulePhysicalSync();
    });
  }, [
    pageCount,
    onPageChange,
    pageIsAtReadingLine,
    schedulePhysicalSync,
    settleNavigation,
    synchronizePhysicalPage,
    virtualizer,
  ]);

  const setDirtyState = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
    onDirtyChange?.(value);
  }, [onDirtyChange]);

  const setEditedState = useCallback((values: Iterable<number>) => {
    const pages = uniquePages(values);
    editedPagesRef.current = pages;
    setEditedPages(pages);
  }, []);

  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const serialize = useCallback(async (): Promise<Uint8Array> => {
    if (!pdfRef.current?.saveDocument) {
      throw new Error("This PDF cannot be saved as a working copy.");
    }
    if (!serializationRef.current) {
      serializationRef.current = pdfRef.current.saveDocument()
        .finally(() => { serializationRef.current = null; });
    }
    return serializationRef.current;
  }, []);

  const persistDraft = useCallback(async () => {
    if (!capabilities.can_save_draft || !dirtyRef.current) return;
    if (autosaveInFlightRef.current) {
      autosaveQueuedRef.current = true;
      await autosaveInFlightRef.current;
      return;
    }

    const savingGeneration = editGenerationRef.current;
    const savingLifecycle = lifecycleGenerationRef.current;
    const savingPages = [...editedPagesRef.current];
    setDraftState("SAVING");

    const task = (async () => {
      try {
        const bytes = await serialize();
        if (!isPdfDraftLifecycleCurrent(savingLifecycle, lifecycleGenerationRef.current)) return;

        await savePdfWorkingCopy(
          identity,
          outputPdfFilename(outputName, "WORKING_COPY"),
          copyPdfBytes(bytes),
          capabilities.source_sha256,
          savingPages,
        );

        if (!isPdfDraftLifecycleCurrent(savingLifecycle, lifecycleGenerationRef.current)) {
          await deletePdfWorkingCopy(identity).catch(() => undefined);
          return;
        }

        if (isPdfWorkingCopyGenerationCurrent(savingGeneration, editGenerationRef.current)) {
          setDirtyState(false);
          setDraftState("SAVED");
        } else {
          setDirtyState(true);
          setDraftState("");
          autosaveQueuedRef.current = true;
        }
      } catch {
        if (isPdfDraftLifecycleCurrent(savingLifecycle, lifecycleGenerationRef.current)) {
          setDraftState("ERROR");
        }
      } finally {
        autosaveInFlightRef.current = null;
        const followUp = autosaveQueuedRef.current
          && isPdfDraftLifecycleCurrent(savingLifecycle, lifecycleGenerationRef.current)
          && dirtyRef.current;
        autosaveQueuedRef.current = false;
        if (followUp) window.setTimeout(() => void persistDraft(), 0);
      }
    })();

    autosaveInFlightRef.current = task;
    await task;
  }, [
    capabilities.can_save_draft,
    capabilities.source_sha256,
    identity,
    outputName,
    serialize,
    setDirtyState,
  ]);

  const markEdited = useCallback((page: number) => {
    editGenerationRef.current += 1;
    setEditedState([...editedPagesRef.current, Math.max(1, page)]);
    setDirtyState(true);
    setDraftState("");
    clearAutosaveTimer();
    if (capabilities.can_save_draft) {
      autosaveTimerRef.current = window.setTimeout(() => {
        autosaveTimerRef.current = null;
        void persistDraft();
      }, 700);
    }
  }, [
    capabilities.can_save_draft,
    clearAutosaveTimer,
    persistDraft,
    setDirtyState,
    setEditedState,
  ]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame: number | null = null;

    const update = (entry?: ResizeObserverEntry) => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const width = Math.floor(entry?.contentRect.width || viewport.clientWidth);
        const height = Math.floor(entry?.contentRect.height || viewport.clientHeight);
        if (width <= 0 || height <= 0) return;
        setHostSize((current) => (
          current.width === width && current.height === height ? current : { width, height }
        ));
      });
    };
    update();
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver((entries) => update(entries[0]));
    observer?.observe(viewport);
    const handleWindowResize = () => update();
    window.addEventListener("resize", handleWindowResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", handleWindowResize);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    virtualizer.measure();
  }, [availableHeight, availableWidth, fitMode, pageOriginalWidths, pageRatios, virtualizer, zoom]);

  useLayoutEffect(() => {
    if (!documentLoadedRef.current || !viewportReady) return;
    // Changing scale or opening navigation must retain the physical reading
    // page before the resized virtual rows can publish an unrelated page.
    const anchor = gestureAnchorRef.current;
    if (anchor) {
      gestureAnchorRef.current = null;
      virtualizer.measure();
      window.requestAnimationFrame(() => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        viewport.scrollTop = anchor.top * anchor.ratio + anchor.y * (anchor.ratio - 1);
        viewport.scrollLeft = anchor.left * anchor.ratio + anchor.x * (anchor.ratio - 1);
        schedulePhysicalSync();
      });
    } else jump(currentPageRef.current, "auto");
    // The geometry/scale change is the trigger; jump itself follows measurements.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableHeight, availableWidth, fitMode, zoom]);

  useEffect(() => {
    const percent = Math.max(1, Math.round((pageWidth / Math.max(1, currentActualWidth)) * 100));
    onZoomChange?.(fitMode === "CUSTOM" ? zoom : percent);
  }, [currentActualWidth, fitMode, onZoomChange, pageWidth, zoom]);

  useEffect(() => {
    onAcroFormDetected?.(formDetected);
  }, [formDetected, onAcroFormDetected]);

  useEffect(() => {
    lifecycleGenerationRef.current += 1;
    editGenerationRef.current = 0;
    autosaveQueuedRef.current = false;
    clearAutosaveTimer();
  }, [
    capabilities.source_sha256,
    clearAutosaveTimer,
    identity.manualId,
    identity.revisionId,
    identity.tenant,
  ]);

  useEffect(() => {
    if (!capabilities.source_sha256) return;
    let active = true;
    readPdfWorkingCopy(identity)
      .then((stored) => {
        if (!active || !stored) return;
        setDraft(stored);
        setEditedState(stored.editedPages || []);
        setDirtyState(true);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [
    capabilities.source_sha256,
    identity,
    setDirtyState,
    setEditedState,
  ]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  useEffect(() => () => {
    lifecycleGenerationRef.current += 1;
    clearAutosaveTimer();
    searchControllerRef.current?.abort();
    if (navigationTimerRef.current !== null) window.clearTimeout(navigationTimerRef.current);
    if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current);
    if (scrollSettleTimerRef.current !== null) window.clearTimeout(scrollSettleTimerRef.current);
  }, [clearAutosaveTimer]);

  useEffect(() => {
    const synchronizeFullscreen = () => setFullscreen(document.fullscreenElement === hostRef.current);
    document.addEventListener("fullscreenchange", synchronizeFullscreen);
    return () => document.removeEventListener("fullscreenchange", synchronizeFullscreen);
  }, []);

  useEffect(() => {
    if (!navigationRequest?.page || !pageCount) return;
    const commandKey = `${fileUrl}:${navigationRequest.token}:${navigationRequest.page}`;
    // A changing PDF measurement/virtualizer callback must not replay the
    // same external navigation and restart an otherwise successful jump.
    if (appliedExternalNavigationRef.current === commandKey) return;
    appliedExternalNavigationRef.current = commandKey;
    jump(navigationRequest.page, "auto");
  }, [fileUrl, jump, navigationRequest?.page, navigationRequest?.token, pageCount]);

  const hashNavigationRef = useRef(jump);
  hashNavigationRef.current = jump;
  useEffect(() => {
    if (!pageCount) return;
    const openHashDestination = () => {
      const match = window.location.hash.match(/^#pdf-page-(\d+)$/i);
      if (!match) return;
      hashNavigationRef.current(Number(match[1]), "auto");
    };
    openHashDestination();
    window.addEventListener("hashchange", openHashDestination);
    return () => window.removeEventListener("hashchange", openHashDestination);
  }, [fileUrl, pageCount]);

  const loadDocument = useCallback((pdf: PdfDocumentHandle) => {
    // React-PDF can re-run this effect when a parent's callback changes.
    // Reinitialising the same proxy resets measurements and creates a render loop.
    if (documentLoadedRef.current && pdfRef.current === pdf) return;
    pdfRef.current = pdf;
    onDocumentSearchReady?.((value, signal) => searchPdfDocument(pdf, value, { caseSensitive: false, wholeWord: false }, signal));
    const count = Math.max(1, Number(pdf.numPages || 1));
    const restored = clampPdfValue(
      documentLoadedRef.current ? currentPageRef.current : initialPage,
      1,
      count,
    );
    documentLoadedRef.current = true;
    currentPageRef.current = restored;
    setCurrentPage(restored);
    setPageInput(String(restored));
    setPageCount(count);
    setPageRatios({});
    setPageOriginalWidths({});
    setLoadError("");
    setHotIndexes([restored - 1]);
    setNavigationTarget(null);

    if (pdf.annotationStorage) {
      pdf.annotationStorage.onSetModified = () => markEdited(currentPageRef.current);
    }

    Promise.all([
      capabilities.has_acroform ? (pdf.getFieldObjects?.().catch(() => null) || null) : null,
      resolveOutline(pdf),
    ]).then(([fields, outline]) => {
      const pages = detectedFormPages(fields, count);
      setFormPages(pages);
      setFormDetectedByDocument(Boolean(Object.values(fields || {}).flat().length));
      onOutlineReady?.(outline);
    }).catch(() => undefined);

    restoredPageRef.current = restored;
  }, [
    initialPage,
    markEdited,
    onOutlineReady,
    schedulePhysicalSync,
    virtualizer,
  ]);

  useEffect(() => {
    const page = restoredPageRef.current;
    if (!page || !viewportReady || pageCount < page || virtualizer.getTotalSize() <= 0) return;
    const frame = window.requestAnimationFrame(() => {
      if (!viewportRef.current?.clientHeight) return;
      restoredPageRef.current = null;
      virtualizer.scrollToIndex(page - 1, { align: "start", behavior: "auto" });
      schedulePhysicalSync();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pageCount, viewportReady, virtualizer, schedulePhysicalSync]);

  const resolvePdfTargetPage = useCallback(async (
    target: PdfItemClickTarget,
  ): Promise<number | null> => {
    let page = Number(target.pageNumber || 0);
    if (!page && target.pageIndex !== null && target.pageIndex !== undefined) {
      const index = Number(target.pageIndex);
      if (Number.isInteger(index) && index >= 0) page = index + 1;
    }

    let destination = target.dest;
    const pdf = pdfRef.current;
    if (!page && typeof destination === "string" && pdf?.getDestination) {
      destination = await pdf.getDestination(destination).catch(() => null);
    }
    if (!page && Array.isArray(destination)) {
      const reference = destination[0];
      if (typeof reference === "number") page = reference + 1;
      else if (reference && pdf?.getPageIndex) {
        page = (await pdf.getPageIndex(reference).catch(() => -1)) + 1;
      }
    }

    return page > 0 ? clampPdfValue(page, 1, Math.max(1, pageCount)) : null;
  }, [pageCount]);

  const followPdfItem = useCallback(async (target: PdfItemClickTarget) => {
    try {
      const page = await resolvePdfTargetPage(target);
      if (page) {
        window.history.replaceState(null, "", `#pdf-page-${page}`);
        jump(page, "auto");
        return;
      }
      setActionError("The selected PDF link does not contain a resolvable page destination.");
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "The selected PDF link could not be opened.",
      );
    }
  }, [jump, resolvePdfTargetPage]);

  const workingFile = useCallback(async () => new File(
    [copyPdfBytes(await serialize())],
    outputPdfFilename(outputName, "WORKING_COPY"),
    { type: "application/pdf" },
  ), [outputName, serialize]);

  const perform = async (
    kind: typeof busy,
    action: () => Promise<void>,
  ): Promise<void> => {
    setBusy(kind);
    setActionError("");
    setDownloadProgress(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The PDF action failed.");
    } finally {
      setBusy("");
    }
  };

  const prepareOriginalDownload = useCallback(() => {
    const path = originalDownloadUrl || fileUrl;
    const key = JSON.stringify([path, capabilities.source_sha256, identity.tenant, identity.manualId, identity.revisionId]);
    if (originalTransferRef.current?.key === key) return originalTransferRef.current.promise;
    const promise = fetchPublicationBlob(path, (loaded, total) => setDownloadProgress(total ? Math.min(100, Math.round(100 * loaded / total)) : null));
    originalTransferRef.current = { key, promise };
    void promise.catch(() => {
      if (originalTransferRef.current?.promise === promise) originalTransferRef.current = null;
    });
    return promise;
  }, [originalDownloadUrl, fileUrl, capabilities.source_sha256, identity.tenant, identity.manualId, identity.revisionId]);

  useEffect(() => {
    if (!capabilities.can_download_original || !capabilities.source_sha256 || navigator.onLine === false) return;
    let active = true;
    const prepare = () => {
      void prepareOriginalDownload().then(result => {
        if (!active) return;
        setPreparedDownload({ url: URL.createObjectURL(result.blob), filename: result.filename || outputName, kind: "original" });
      }).catch(() => { /* Explicit download remains available for retry. */ });
    };
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(prepare, { timeout: 1500 }) : null;
    const timer = idle === null ? window.setTimeout(prepare, 500) : null;
    return () => {
      active = false;
      if (idle !== null) window.cancelIdleCallback(idle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [prepareOriginalDownload, capabilities.can_download_original, capabilities.source_sha256, outputName]);

  const downloadOriginal = () => perform("ORIGINAL", async () => {
    const result = await prepareOriginalDownload();
    setPreparedDownload({ url: URL.createObjectURL(result.blob), filename: result.filename || outputName, kind: "original" });
    downloadBlob(result.blob, result.filename || outputName);
  });

  const downloadViewingPdf = () => perform("ORIGINAL", async () => {
    const result = await fetchPublicationBlob(printUrl || fileUrl, (loaded, total) => setDownloadProgress(total ? Math.min(100, Math.round(100 * loaded / total)) : null));
    setPreparedDownload({ url: URL.createObjectURL(result.blob), filename: result.filename || outputName, kind: "viewing" });
    downloadBlob(result.blob, result.filename || outputName);
  });

  const downloadWorking = () => perform("WORKING", async () => {
    const file = await workingFile();
    downloadBlob(file, file.name);
  });

  const downloadCompleted = () => perform("FLATTEN", async () => {
    const file = await workingFile();
    const result = await flattenPdfWorkingCopy(
      identity.tenant,
      identity.manualId,
      identity.revisionId,
      file,
      editedPages.length ? editedPages : formPages,
    );
    downloadBlob(result.blob, result.filename);
  });

  const printDocument = () => perform("ORIGINAL", async () => {
    const popup = window.open("", "_blank", "noopener,noreferrer");
    try {
      const result = await fetchPublicationBlob(printUrl || originalDownloadUrl || fileUrl);
      const url = URL.createObjectURL(result.blob);
      if (popup) popup.location.href = url;
      else window.location.assign(url);
      window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
    } catch (error) {
      popup?.close();
      throw error;
    }
  });

  const copyCurrentView = async (): Promise<void> => {
    const url = new URL(window.location.href);
    url.hash = `pdf-page-${currentPage}`;
    await navigator.clipboard.writeText(url.toString());
    setViewLinkCopied(true);
    window.setTimeout(() => setViewLinkCopied(false), 1_500);
  };

  const toggleFullscreen = async (): Promise<void> => {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => undefined);
      return;
    }
    await hostRef.current?.requestFullscreen?.().catch(() => undefined);
  };

  const toggleDocumentNavigation = (): void => {
    const readerPage = hostRef.current?.closest<HTMLElement>(".publication-reader-page");
    if (!readerPage) return;
    const collapsed = readerPage.classList.contains("publication-reader-page--nav-collapsed");
    const control = collapsed
      ? readerPage.querySelector<HTMLButtonElement>(".publication-nav-restore, .publication-navigation-rail")
      : readerPage.querySelector<HTMLButtonElement>(".publication-toc__hide");
    control?.click();
  };

  const submit = () => perform("SUBMIT", async () => {
    if (!window.confirm("Submit this completed PDF as an immutable controlled record?")) return;
    const file = await workingFile();
    const created = onSubmitWorkingCopy
      ? await onSubmitWorkingCopy(file)
      : await submitPdfWorkingCopy(
        identity.tenant,
        identity.manualId,
        identity.revisionId,
        file,
        { completed_page_numbers: editedPages.length ? editedPages : formPages },
      );

    lifecycleGenerationRef.current += 1;
    editGenerationRef.current = 0;
    setRecord(created);
    setDirtyState(false);
    setEditedState([]);
    await deletePdfWorkingCopy(identity).catch(() => undefined);
    setDraft(null);
    onRecordCreated?.(created);
  });

  const discard = async (): Promise<void> => {
    if (dirty && !window.confirm("Discard the working copy?")) return;
    lifecycleGenerationRef.current += 1;
    editGenerationRef.current = 0;
    await deletePdfWorkingCopy(identity).catch(() => undefined);
    setDraft(null);
    setDirtyState(false);
    setEditedState([]);
    setDraftState("");
  };

  const revealSearchResult = useCallback((result?: PdfSearchResult, attempt = 0) => {
    if (!result) return;
    const viewport = viewportRef.current;
    const page = viewport?.querySelector<HTMLElement>(
      `[data-page-number="${result.page}"]`,
    );
    if (!viewport || !page) {
      if (attempt < 20) window.setTimeout(() => revealSearchResult(result, attempt + 1), 40);
      return;
    }

    const marks = [...page.querySelectorAll<HTMLElement>(".pdf-engine-search-mark")];
    marks.forEach((mark) => mark.classList.remove("is-active"));
    const target = marks[Math.max(0, result.ordinal - 1)] || marks[0];
    if (!target) {
      if (attempt < 20) window.setTimeout(() => revealSearchResult(result, attempt + 1), 40);
      return;
    }

    target.classList.add("is-active");
    const viewportRect = viewport.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (
      targetRect.top < viewportRect.top + 18
      || targetRect.bottom > viewportRect.bottom - 18
    ) {
      viewport.scrollBy({
        top: targetRect.top - viewportRect.top - 40,
        behavior: "smooth",
      });
    }
  }, []);

  const runSearch = async (): Promise<void> => {
    if (!pdfRef.current || query.trim().length < 2) return;
    searchControllerRef.current?.abort();
    const controller = new AbortController();
    searchControllerRef.current = controller;
    setSearchBusy(true);

    try {
      const rows = await searchPdfDocument(
        pdfRef.current,
        query.trim(),
        searchOptions,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setSearchResults(rows);
      setSearchIndex(rows.length ? 0 : -1);
      if (rows[0]) {
        jump(rows[0].page, "auto");
        window.setTimeout(() => revealSearchResult(rows[0]), 80);
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setActionError(error instanceof Error ? error.message : "PDF search failed.");
      }
    } finally {
      if (searchControllerRef.current === controller) searchControllerRef.current = null;
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  };

  const moveSearch = (step: number): void => {
    if (!searchResults.length) return;
    const index = (searchIndex + step + searchResults.length) % searchResults.length;
    const result = searchResults[index];
    setSearchIndex(index);
    jump(result.page, "auto");
    window.setTimeout(() => revealSearchResult(result), 80);
  };

  const adjustZoom = (step: number): void => {
    const percent = fitMode === "CUSTOM"
      ? zoom
      : Math.round((pageWidth / Math.max(1, currentActualWidth)) * 100);
    setFitMode("CUSTOM");
    setZoom(clampPdfZoom(percent + step));
  };

  const scaleValue = fitMode === "CUSTOM" ? String(zoom) : fitMode;
  const hasCustomStep = !PDF_ZOOM_STEPS.includes(zoom as (typeof PDF_ZOOM_STEPS)[number]);
  const originalLabel = originalDownloadLabel || "Original PDF";
  const activeResult = searchResults[searchIndex];
  const virtualItems = virtualizer.getVirtualItems();
  const requestedIndex = pendingPageRef.current ? pendingPageRef.current - 1 : -1;
  const currentIndex = currentPage - 1;
  const orderedVirtualItems = [...virtualItems].sort((left, right) => {
    const priority = (index: number) => (
      index === requestedIndex ? 0 : index === currentIndex ? 1 : 2
    );
    const difference = priority(left.index) - priority(right.index);
    return difference || left.index - right.index;
  });

  return (
    <section
      ref={hostRef}
      data-input={touchInput ? "touch" : "mouse"}
      className={`pdfv3-reader pdfv4-reader${compact ? " is-compact" : ""}${safeForm ? " is-form-active" : ""}`}
      onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => {
        if ((event.ctrlKey || event.metaKey) && ["+", "=", "-", "0"].includes(event.key)) {
          event.preventDefault();
          if (event.key === "0") setFitMode("WIDTH");
          else adjustZoom(event.key === "-" ? -10 : 10);
          return;
        }
        if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f") return;
        event.preventDefault();
        setSearchOpen(true);
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
      }}
    >
      <header className="pdfv3-toolbar" aria-label="PDF reader toolbar">
        <div className="pdfv3-pages">
          <button
            type="button"
            aria-label="Show or hide document navigation"
            title="Show or hide document navigation"
            onClick={toggleDocumentNavigation}
          >
            <PanelLeft size={16} />
          </button>
          <button
            type="button"
            className={searchOpen ? "active" : ""}
            aria-label="Search this PDF"
            title="Search this PDF"
            onClick={() => {
              setSearchOpen((value) => !value);
              window.requestAnimationFrame(() => searchInputRef.current?.focus());
            }}
          >
            <Search size={16} />
          </button>
          {!touchInput ? <><button
            type="button"
            aria-label="Previous page"
            title="Previous page"
            onClick={() => jump(currentPage - 1)}
            disabled={currentPage <= 1}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            aria-label="Next page"
            title="Next page"
            onClick={() => jump(currentPage + 1)}
            disabled={!pageCount || currentPage >= pageCount}
          >
            <ChevronRight size={16} />
          </button></> : null}
          <input
            value={pageInput}
            aria-label="Page number"
            inputMode="numeric"
            onChange={(event: ChangeEvent<HTMLInputElement>) => (
              setPageInput(event.target.value.replace(/\D+/g, ""))
            )}
            onBlur={() => jump(Number(pageInput || currentPage))}
            onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Enter") jump(Number(pageInput || currentPage));
            }}
          />
          <span>of {pageCount || "—"}</span>
        </div>

        <div className="pdfv3-zoom">
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => adjustZoom(-10)}>
            <Minus size={17} />
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => adjustZoom(10)}>
            <Plus size={17} />
          </button>
          <select
            className="pdfv4-scale-select"
            aria-label="Zoom"
            title="Zoom"
            value={scaleValue}
            onChange={(event) => {
              const next = parsePdfScaleValue(event.target.value);
              setFitMode(next.mode);
              if (next.zoom !== undefined) setZoom(next.zoom);
            }}
          >
            <option value="AUTO">Auto fit</option>
            <option value="ACTUAL">100%</option>
            <option value="PAGE">Fit page</option>
            <option value="WIDTH">Fit width</option>
            {hasCustomStep ? <option value={String(zoom)}>{zoom}%</option> : null}
            {PDF_ZOOM_STEPS.map((step) => (
              <option key={step} value={String(step)}>{step}%</option>
            ))}
          </select>
        </div>

        <div className="pdfv3-actions">
          <details className="pdfv3-menu pdfv3-download-menu">
            <summary aria-label="Download document" title="Download document"><Download size={18} /></summary>
            <div>
              {preparedDownload?.kind === "original" && capabilities.can_download_original
                ? <a className="pdfv3-save-download" href={preparedDownload.url} download={preparedDownload.filename}><Download size={15} />Download {originalLabel}</a>
                : <button type="button" disabled={Boolean(busy) || !capabilities.can_download_original} onClick={() => void downloadOriginal()}>{busy === "ORIGINAL" ? <LoaderCircle className="is-spinning" size={15} /> : <Download size={15} />}{busy === "ORIGINAL" ? (downloadProgress === null ? "Preparing download..." : `Downloading ${downloadProgress}%`) : originalLabel}</button>}
              {originalDownloadUrl && originalDownloadUrl !== printUrl && /DOCX|DOC|ODT|RTF/i.test(originalDownloadLabel || "") ? (
                preparedDownload?.kind === "viewing" && capabilities.can_download_original
                  ? <a className="pdfv3-save-download" href={preparedDownload.url} download={preparedDownload.filename}><Download size={15} />Save viewing PDF</a>
                  : <button type="button" disabled={Boolean(busy) || !capabilities.can_download_original} onClick={() => void downloadViewingPdf()}>Viewing PDF</button>
              ) : null}
              {actionError ? <small className="pdfv3-download-ready" role="alert">{actionError}</small> : null}
            </div>
          </details>
          {onToggleFavourite ? <button type="button" aria-label={favourite ? "Remove favourite" : "Favourite document"} title={favourite ? "Remove favourite" : "Favourite document"} aria-pressed={Boolean(favourite)} onClick={onToggleFavourite}><Bookmark size={18} fill={favourite ? "currentColor" : "none"} /></button> : null}
          {offlineControl?.supported ? (
            <details className="pdfv3-menu pdfv3-offline-menu">
              <summary
                aria-label={offlineControl.state === "AVAILABLE" ? "Available offline" : "Offline access"}
                title={offlineControl.state === "AVAILABLE" ? "Available offline" : "Offline access"}
                data-state={offlineControl.state}
              >
                {offlineControl.state === "SAVING"
                  ? <LoaderCircle className="is-spinning" size={16} />
                  : <HardDriveDownload size={16} />}
              </summary>
              <div>
                <strong>
                  {offlineControl.state === "AVAILABLE" ? "Available offline" : "Offline access"}
                </strong>
                <small>Encrypted on this device and bound to this controlled revision.</small>
                {offlineControl.state === "AVAILABLE" ? (
                  <button type="button" onClick={() => void offlineControl.onRemove()}>
                    Remove offline copy
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={offlineControl.state === "SAVING" || offlineControl.state === "CHECKING"}
                    onClick={() => void offlineControl.onSave()}
                  >
                    {offlineControl.state === "SAVING" ? "Saving…" : "Save for offline use"}
                  </button>
                )}
              </div>
            </details>
          ) : null}
          <details className="pdfv3-menu">
            <summary aria-label="Document tools and downloads" title="Document tools and downloads">
              <MoreHorizontal size={18} />
            </summary>
            <div>
              {offlineControl?.supported ? <button type="button" disabled={offlineControl.state === "CHECKING" || offlineControl.state === "SAVING" || offlineControl.state === "AVAILABLE"} onClick={() => void offlineControl.onSave()}>{offlineControl.state === "AVAILABLE" ? "Available offline" : offlineControl.state === "SAVING" ? "Saving offline…" : "Save for offline use"}</button> : null}
              <button type="button" onClick={() => window.dispatchEvent(new Event("portal:open-offline-panel"))}>Connection &amp; sync</button>
              <button type="button" onClick={() => void copyCurrentView()}><Link2 size={15} />{viewLinkCopied ? "Link copied" : "Copy page link"}</button>
              <button type="button" disabled={Boolean(busy)} onClick={() => void printDocument()}><Printer size={15} />Print PDF</button>
              {capabilities.can_download_working ? <button
                type="button"
                disabled={
                  Boolean(busy)
                  || !capabilities.can_download_working
                  || !pdfRef.current?.saveDocument
                }
                onClick={() => void downloadWorking()}
              >
                Editable PDF
              </button> : null}
              {capabilities.can_flatten ? <button
                type="button"
                disabled={
                  Boolean(busy)
                  || !capabilities.can_flatten
                  || !safeForm
                  || !pdfRef.current?.saveDocument
                }
                onClick={() => void downloadCompleted()}
              >
                Completed form pages{editedPages.length ? ` (${editedPages.length})` : ""}
              </button> : null}
              {capabilities.document_mode === "REFERENCE" ? <small>Reference publication. Changes require a new controlled revision.</small> : null}
              {capabilities.inspection_diagnostic ? <details><summary>Document Control diagnostics</summary><small>{capabilities.inspection_diagnostic}</small></details> : null}
            </div>
          </details>
          <button
            type="button"
            aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
            title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          {(capabilities.can_submit || draft || dirty) ? <details className="pdfv3-menu">
            <summary aria-label="Tools" title="Tools">
              <MoreHorizontal size={18} />
            </summary>
            <div>
              {capabilities.can_submit ? (
                <button type="button" disabled={Boolean(busy)} onClick={() => void submit()}>
                  Submit retained record
                </button>
              ) : null}
              {draft || dirty ? (
                <button type="button" onClick={() => void discard()}>
                  <Trash2 size={14} />
                  Discard working copy
                </button>
              ) : null}
            </div>
          </details> : null}
        </div>
      </header>

      {searchOpen ? (
        <div className="pdfv3-search">
          <Search size={16} />
          <input
            ref={searchInputRef}
            value={query}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
            onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Enter") void runSearch();
            }}
            placeholder="Search this PDF"
          />
          <label>
            <input
              type="checkbox"
              checked={Boolean(searchOptions.caseSensitive)}
              onChange={(event: ChangeEvent<HTMLInputElement>) => (
                setSearchOptions((value) => ({
                  ...value,
                  caseSensitive: event.target.checked,
                }))
              )}
            />
            Aa
          </label>
          <label>
            <input
              type="checkbox"
              checked={Boolean(searchOptions.wholeWord)}
              onChange={(event: ChangeEvent<HTMLInputElement>) => (
                setSearchOptions((value) => ({
                  ...value,
                  wholeWord: event.target.checked,
                }))
              )}
            />
            Word
          </label>
          <button
            type="button"
            disabled={searchBusy || query.trim().length < 2}
            onClick={() => void runSearch()}
          >
            {searchBusy ? <LoaderCircle className="is-spinning" size={15} /> : "Find"}
          </button>
          <span>{searchResults.length ? `${searchIndex + 1}/${searchResults.length}` : ""}</span>
          <button
            type="button"
            aria-label="Previous search result"
            disabled={!searchResults.length}
            onClick={() => moveSearch(-1)}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            aria-label="Next search result"
            disabled={!searchResults.length}
            onClick={() => moveSearch(1)}
          >
            <ChevronRight size={16} />
          </button>
          <button
            type="button"
            aria-label="Close PDF search"
            onClick={() => {
              searchControllerRef.current?.abort();
              setSearchBusy(false);
              setSearchOpen(false);
            }}
          >
            <X size={16} />
          </button>
        </div>
      ) : null}

      {capabilities.unsupported_reason && formDetected && !safeForm && capabilities.document_mode !== "REFERENCE" ? (
        <div className="pdfv3-notice">
          <AlertTriangle size={16} />
          Interactive form features are unavailable. Contact Document Control if you need to complete this form.
        </div>
      ) : null}
      {formDetected && !safeForm && !capabilities.unsupported_reason && capabilities.document_mode !== "REFERENCE" ? (
        <div className="pdfv3-notice">
          <AlertTriangle size={16} />
          This PDF contains form fields, but controlled form execution is unavailable.
        </div>
      ) : null}
      {safeForm && (formHintVisible || draftState === "ERROR") ? (
        <div className="pdfv3-notice pdfv3-notice--form" role="status">
          <FilePenLine size={16} />
          {draftState === "ERROR" ? "Your changes could not be saved on this device. Download a copy before leaving." : "Editing a local copy. Download or submit when ready."}
          <small>
            {draftState === "SAVING"
              ? "Saving…"
              : draftState === "SAVED"
                ? "Saved"
                : draftState === "ERROR"
                  ? "Save failed"
                  : ""}
          </small>
        </div>
      ) : null}
      {actionError ? (
        <div className="pdfv3-error" role="alert">
          <AlertTriangle size={17} />
          {actionError}
        </div>
      ) : null}
      {offlineControl?.error ? (
        <div className="pdfv3-error" role="alert">
          <AlertTriangle size={17} />
          {offlineControl.error}
        </div>
      ) : null}
      {record ? (
        <div className="pdfv3-success">
          <CheckCircle2 size={17} />
          Record {record.record_number} created.
          <a href={record.download_url}>Open</a>
        </div>
      ) : null}

      <div
        ref={viewportRef}
        className="pdfv3-viewport"
        tabIndex={0}
        aria-label="Document pages"
        onWheelCapture={() => {
          // Physical scrolling is an explicit user navigation decision. A
          // preceding Contents/deep-link jump must not retain authority over
          // the visible page when the reader starts scrolling manually.
          if (pendingPageRef.current !== null) {
            pendingPageRef.current = null;
            setNavigationTarget(null);
            if (navigationTimerRef.current !== null) {
              window.clearTimeout(navigationTimerRef.current);
              navigationTimerRef.current = null;
            }
          }
        }}
        onScroll={handleViewportScroll}
      >
        {loadError ? (
          <div className="pdfv3-document-error" role="alert">
            <AlertTriangle size={20} />
            <strong>The PDF could not be opened.</strong>
            <span>{loadError}</span>
          </div>
        ) : null}

        <PdfDocument
          file={readerFile}
          options={PDF_DOCUMENT_OPTIONS}
          externalLinkTarget="_blank"
          externalLinkRel="noopener noreferrer"
          onLoadSuccess={loadDocument}
          onLoadError={(error: unknown) => {
            setLoadError(error instanceof Error ? error.message : "The PDF could not be opened.");
            onSourceLoadError?.(error);
          }}
          onItemClick={(target: PdfItemClickTarget) => { void followPdfItem(target); }}
          loading={(
            <div className="pdfv3-document-loading" role="status">
              <LoaderCircle className="is-spinning" size={20} />
              Opening document…
            </div>
          )}
        >
          <div
            className="pdfv3-virtual-canvas"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {viewportReady ? orderedVirtualItems.map((item) => {
              const page = item.index + 1;
              const ratio = pageRatios[page] || fallbackRatio;
              return (
                <div
                  key={item.key}
                  ref={(element) => {
                    if (element) virtualizer.measureElement(element);
                  }}
                  className="pdfv3-virtual-row"
                  data-index={item.index}
                  style={{
                    transform: `translateY(${item.start}px)`,
                    minHeight: `${item.size}px`,
                  }}
                >
                  <VirtualPdfPage
                    key={page}
                    previewKey={!safeForm && (capabilities.reader_source_sha256 || capabilities.source_sha256) ? JSON.stringify([identity.userId || getCachedUser()?.id, identity.tenant, identity.manualId, identity.revisionId, capabilities.reader_source_sha256 || capabilities.source_sha256, page]) : ""}
                    page={page}
                    width={pageWidthFor(page)}
                    ratio={ratio}
                    safeForm={safeForm}
                    query={query}
                    searchOptions={searchOptions}
                    uncontrolled={uncontrolled}
                    active={page === currentPage}
                    renderOverlay={renderPageOverlay}
                    maxDevicePixelRatio={profile.maxDevicePixelRatio}
                    maxCanvasPixels={profile.maxCanvasPixels}
                    onMetrics={(pageNumber, nextRatio, originalWidth) => {
                      setPageRatios((values) => (
                        Math.abs((values[pageNumber] || 0) - nextRatio) < 0.0001
                          ? values
                          : { ...values, [pageNumber]: nextRatio }
                      ));
                      setPageOriginalWidths((values) => (
                        Math.abs((values[pageNumber] || 0) - originalWidth) < 0.01
                          ? values
                          : { ...values, [pageNumber]: originalWidth }
                      ));
                    }}
                    onFormDetected={(pageNumber) => {
                      setFormDetectedByDocument(true);
                      setFormPages((values) => uniquePages([...values, pageNumber]));
                      onAcroFormDetected?.(true);
                    }}
                    onEdited={markEdited}
                    onPageReady={(pageNumber) => {
                      if (navigationTarget !== pageNumber) return;
                      // Keep the destination pinned in the bounded virtual
                      // range until the physical viewport reaches its reading
                      // line. PDF.js raster completion alone does not establish
                      // a stable scroll index in a 2,000-page document.
                      window.requestAnimationFrame(() => {
                        virtualizer.scrollToIndex(pageNumber - 1, { align: "start", behavior: "auto" });
                        window.requestAnimationFrame(() => {
                          if (pendingPageRef.current !== pageNumber) return;
                          if (!pageIsAtReadingLine(pageNumber)) {
                            virtualizer.scrollToIndex(pageNumber - 1, { align: "start", behavior: "auto" });
                            return;
                          }
                          settleNavigation(pageNumber);
                          setNavigationTarget((target) => target === pageNumber ? null : target);
                        });
                      });
                    }}
                    onTextReady={(pageNumber) => {
                      if (activeResult?.page === pageNumber) {
                        window.requestAnimationFrame(() => revealSearchResult(activeResult));
                      }
                    }}
                    resolveInternalPage={resolvePdfTargetPage}
                    onInternalPage={(pageNumber) => {
                      window.history.replaceState(null, "", `#pdf-page-${pageNumber}`);
                      jump(pageNumber, "auto");
                    }}
                  />
                </div>
              );
            }) : null}
          </div>
        </PdfDocument>
      </div>
    </section>
  );
}
