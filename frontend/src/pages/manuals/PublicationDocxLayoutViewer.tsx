import { useEffect, useRef, useState } from "react";
import { authHeaders } from "../../services/auth";
import { getApiBaseUrl } from "../../services/config";
import { readLatestCachedPdfSource, savePdfSourceOffline, deleteCachedPdfSource } from "./pdfSourceCache";
import type { PdfWorkingCopyIdentity } from "./pdfWorkingCopyStore";
import "./publicationDocxLayout.css";

const FRAME_DOCUMENT = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:;"><style>html,body{margin:0;min-height:100%;background:#e5e7eb}body{padding:12px;box-sizing:border-box;overflow:auto}#document{transform-origin:top left;contain:layout style}.docx-wrapper{padding:0!important;background:transparent!important}.docx-wrapper>section.docx{margin:0 auto 12px!important;box-shadow:0 2px 8px #0002}.docx-wrapper img,.docx-wrapper svg{max-width:none;image-rendering:auto}.docx-media-fallback{display:inline-flex;align-items:center;justify-content:center;min-width:120px;min-height:48px;padding:8px;border:1px dashed #b45309;background:#fffbeb;color:#92400e;font:600 12px/1.35 system-ui,sans-serif;text-align:center}</style></head><body><div id="styles"></div><div id="document"></div></body></html>`;

export default function PublicationDocxLayoutViewer({ fileUrl, fileBlob, title, zoom, offlineIdentity, onTextFallback }: {
  fileUrl: string;
  fileBlob?: Blob;
  offlineIdentity?: PdfWorkingCopyIdentity;
  title: string;
  zoom: string;
  onTextFallback: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [frameReady, setFrameReady] = useState(false);
  const [status, setStatus] = useState("Opening document…");
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [offlineReady, setOfflineReady] = useState(false);
  const savedSourceRef = useRef<{ sha: string; url: string } | null>(null);
  const [mediaWarning, setMediaWarning] = useState("");

  useEffect(() => {
    if (!frameReady) return;
    const controller = new AbortController();
    let current = true;
    const frameDocument = frameRef.current?.contentDocument;
    const host = frameDocument?.getElementById("document");
    const styles = frameDocument?.getElementById("styles");
    if (!host || !styles) return;
    const body = frameDocument!.createElement("div");
    const sheet = frameDocument!.createElement("div");
    setReady(false);
    setError("");
    setMediaWarning("");
    setStatus("Opening document…");
    void (async () => {
      try {
        const [response, { renderAsync }] = await Promise.all([
          (async () => {
            if (fileBlob) return new Response(fileBlob);
            const cached = offlineIdentity ? await readLatestCachedPdfSource(offlineIdentity) : null;
            const useCached = () => {
              if (!cached || cached.readerUrl !== fileUrl) return null;
              if (current) { setOfflineReady(true); savedSourceRef.current = { sha: cached.sourceSha256, url: cached.readerUrl }; }
              return new Response(cached.bytes);
            };
            if (navigator.onLine === false) {
              const local = useCached();
              if (local) return local;
              throw new Error("Open this Word revision online once to make it available offline.");
            }
            try {
              const response = await fetch(`${getApiBaseUrl()}${fileUrl}`, { headers: authHeaders(), signal: controller.signal });
              if (response.status >= 500) { const local = useCached(); if (local) return local; }
              return response;
            } catch (error) {
              if (controller.signal.aborted) throw error;
              const local = useCached();
              if (local) return local;
              throw error;
            }
          })(),
          import("docx-preview"),
        ]);
        if (!response.ok) throw new Error(`The Word source could not be loaded (${response.status}).`);
        const bytes = await response.arrayBuffer();
        const fingerprint = response.headers.get("X-Browser-Source-SHA256");
        if (offlineIdentity && fingerprint && current) {
          void savePdfSourceOffline(offlineIdentity, fingerprint, fileUrl, bytes.byteLength, undefined, bytes)
            .then(() => { if (current) { setOfflineReady(true); savedSourceRef.current = { sha: fingerprint, url: fileUrl }; } })
            .catch(() => { if (current) setOfflineReady(false); });
        }
        if (!current) return;
        setStatus("Laying out Word pages on this device…");
        await renderAsync(bytes, body, sheet, {
          className: "docx",
          inWrapper: true,
          breakPages: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          ignoreLastRenderedPageBreak: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          experimental: true,
          // Data URLs are self-contained inside the sandboxed frame. This keeps
          // package media (logos, signatures and other embedded images) alive
          // for the full reader session instead of depending on transient blob
          // URL ownership outside the frame.
          useBase64URL: true,
        });
        if (!current) return;
        host.replaceChildren(body);
        styles.replaceChildren(sheet);

        const images = Array.from(host.querySelectorAll<HTMLImageElement>("img"));
        let failedMedia = 0;
        const reportFailure = (image: HTMLImageElement) => {
          if (image.dataset.renderFailure === "true") return;
          image.dataset.renderFailure = "true";
          failedMedia += 1;
          image.alt = image.alt || "Embedded graphic unavailable";
          image.classList.add("docx-media-failed");
          const replacement = frameDocument!.createElement("span");
          replacement.className = "docx-media-fallback";
          replacement.setAttribute("role", "img");
          replacement.setAttribute("aria-label", image.alt);
          replacement.textContent = "Graphic could not be rendered";
          image.replaceWith(replacement);
          setMediaWarning(`${failedMedia} embedded graphic${failedMedia === 1 ? "" : "s"} could not be rendered. The missing area has been marked instead of left blank.`);
        };
        images.forEach((image) => {
          image.decoding = "async";
          image.loading = "eager";
          if (image.complete && image.naturalWidth === 0) reportFailure(image);
          else image.addEventListener("error", () => reportFailure(image), { once: true });
        });

        setReady(true);
        setStatus("");
        void frameDocument!.fonts.ready.catch(() => undefined);
      } catch (caught) {
        if (current) setError(caught instanceof Error ? caught.message : "The Word document could not be rendered.");
      }
    })();
    return () => { current = false; controller.abort(); host.replaceChildren(); styles.replaceChildren(); };
  }, [fileUrl, fileBlob, frameReady, offlineIdentity]);

  useEffect(() => {
    if (!ready) return;
    const frame = frameRef.current;
    const frameDocument = frame?.contentDocument;
    const host = frameDocument?.getElementById("document");
    const viewport = frameDocument?.scrollingElement;
    if (!frame || !host || !viewport) return;

    let previousScale = Number(host.dataset.scale || "1");
    const size = () => {
      const page = host.querySelector<HTMLElement>("section.docx");
      const pageWidth = page?.offsetWidth || 816;
      const nextScale = zoom === "fit"
        ? Math.min(2, Math.max(0.25, (frame.clientWidth - 32) / pageWidth))
        : Number(zoom) / 100;
      const oldHeight = Math.max(1, viewport.scrollHeight);
      const oldTop = viewport.scrollTop;
      const anchorRatio = oldTop / oldHeight;
      host.style.zoom = String(nextScale);
      host.dataset.scale = String(nextScale);
      if (Math.abs(nextScale - previousScale) > 0.001) {
        requestAnimationFrame(() => {
          viewport.scrollTop = anchorRatio * Math.max(1, viewport.scrollHeight);
        });
      }
      previousScale = nextScale;
    };

    size();
    const observer = new ResizeObserver(size);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [ready, zoom]);

  return <section className="publication-docx" aria-label="Word document reader">
    {offlineReady ? <details className="publication-docx__offline"><summary>Available offline</summary><p>Encrypted on this device for this account and revision.</p><button type="button" onClick={() => {
      const saved = savedSourceRef.current;
      if (offlineIdentity && saved) void deleteCachedPdfSource(offlineIdentity, saved.sha, saved.url).then(() => setOfflineReady(false));
    }}>Remove offline copy</button></details> : null}
    {mediaWarning ? <div className="publication-docx__media-warning" role="status">{mediaWarning}</div> : null}
    {!ready && !error ? <p className="publication-docx__status" role="status">{status}</p> : null}
    {error ? <div className="publication-docx__error" role="alert"><p>{error}</p><button type="button" onClick={onTextFallback}>Open accessible text</button></div> : null}
    <iframe ref={frameRef} title={`${title} — Word layout`} sandbox="allow-same-origin" srcDoc={FRAME_DOCUMENT} onLoad={() => setFrameReady(true)} style={{ visibility: ready ? "visible" : "hidden" }} />
  </section>;
}
