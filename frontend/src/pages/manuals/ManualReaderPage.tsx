import { useEffect, useRef, useState } from "react";
import { ArrowLeft, FileDiff, Maximize2, Minimize2, SlidersHorizontal, X } from "lucide-react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import DocumentationAssistantPanel from "./DocumentationAssistantPanel";
import PublicationAssistedNavigationBridge from "./PublicationAssistedNavigationBridge";
import PublicationsReaderPage from "./PublicationsReaderPage";
import PublicationInlineReferenceController from "./PublicationInlineReferenceController";
import "./publicationReaderPost477Stability.css";
import "./dmsReaderExperience.css";
import "./publicationReaderHeaderConsolidation.css";
import "./readerControlsResponsive.css";

type ReaderExperienceMode = "standard" | "immersive";

export default function ManualReaderPage() {
  const navigate = useNavigate();
  const params = useParams<{ amoCode?: string; tenantSlug?: string; manualId?: string; revId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const tenant = (params.amoCode || params.tenantSlug || "").toLowerCase();
  const workspaceCode = params.amoCode || params.tenantSlug || "";
  const requestedMode = searchParams.get("readerMode");
  const assistantRequested = searchParams.get("assistant") === "1";
  const assistantQuery = searchParams.get("assistant_query") || "";
  const mode: ReaderExperienceMode = requestedMode === "immersive" ? "immersive" : "standard";
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [fullscreen, setFullscreen] = useState(Boolean(document.fullscreenElement));
  const [fullscreenError, setFullscreenError] = useState("");
  const [optionsOpen, setOptionsOpen] = useState(false);
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    let timer: number | undefined;
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".pdfv3-viewport")) return;
      shell.classList.add("reader-is-scrolling");
      setOptionsOpen(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => shell.classList.remove("reader-is-scrolling"), 700);
    };
    shell.addEventListener("scroll", onScroll, true);
    return () => { shell.removeEventListener("scroll", onScroll, true); window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!optionsOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOptionsOpen(false);
      shellRef.current?.querySelector<HTMLButtonElement>(".reader-options-bubble")?.focus();
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(".publication-document-header, .reader-options-bubble")) setOptionsOpen(false);
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", dismiss);
    return () => { document.removeEventListener("keydown", close); document.removeEventListener("pointerdown", dismiss); };
  }, [optionsOpen]);

  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  const setMode = (nextMode: ReaderExperienceMode) => {
    const next = new URLSearchParams(searchParams);
    if (nextMode === "standard") next.delete("readerMode");
    else next.set("readerMode", nextMode);
    setSearchParams(next, { replace: true });
  };

  const openReview = () => {
    if (!workspaceCode || !params.manualId || !params.revId) return;
    // The PDF renderer owns asynchronous PDF.js worker and canvas tasks.
    // A document navigation releases that renderer's lifetime before the
    // revision comparison mounts, avoiding stale worker responses racing
    // with a second route in the same JavaScript realm.
    window.location.assign(`/maintenance/${encodeURIComponent(workspaceCode)}/publications/${encodeURIComponent(params.manualId)}/rev/${encodeURIComponent(params.revId)}/diff`);
  };

  const toggleFullscreen = async () => {
    setFullscreenError("");
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (shellRef.current) await shellRef.current.requestFullscreen();
    } catch (caught) {
      setFullscreenError(caught instanceof Error ? caught.message : "Fullscreen could not be opened in this browser.");
    }
  };

  return <div
    ref={shellRef}
    className={`dms-reader-shell dms-reader-shell--${mode}${optionsOpen ? " reader-options-open" : ""}${fullscreen ? " dms-reader-shell--fullscreen" : ""}`}
    data-reader-mode={mode}
  >
    <button type="button" className="reader-options-bubble" aria-controls="reader-options-panel" aria-label={optionsOpen ? "Close reading options" : "Reading options"} aria-expanded={optionsOpen} onClick={() => setOptionsOpen(value => !value)}>{optionsOpen ? <X size={19} /> : <SlidersHorizontal size={19} />}</button>
    {fullscreenError ? <div className="dms-reader-mode-error" role="alert">{fullscreenError}</div> : null}
    <PublicationsReaderPage headerUtilities={<div className="dms-reader-modebar" aria-label="Reader display mode">
      {workspaceCode ? <button type="button" onClick={() => navigate(`/maintenance/${encodeURIComponent(workspaceCode)}/document-control/library`)} title="Return to Document Control library"><ArrowLeft size={14} /><span>Library</span></button> : null}
      <div role="group" aria-label="Reading mode">
        <select aria-label="Reading mode" title="Reading mode" value={mode} onChange={(event) => setMode(event.target.value as ReaderExperienceMode)}><option value="standard">Standard</option><option value="immersive">Immersive</option></select>
        {params.manualId && params.revId ? <button type="button" onClick={openReview} title="Review changes against the available baseline"><FileDiff size={14} /><span>Review changes</span></button> : null}
        <button type="button" className={fullscreen ? "active" : ""} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen reader"} title={fullscreen ? "Exit fullscreen" : "Fullscreen reader"} aria-pressed={fullscreen} onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}<span>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</span></button>
      </div>
      {tenant ? <DocumentationAssistantPanel tenant={tenant} manualId={params.manualId} revisionId={params.revId} defaultOpen={assistantRequested} initialQuery={assistantQuery} initialMode="ASSIST" /> : null}
    </div>} />
    <PublicationAssistedNavigationBridge />
    <PublicationInlineReferenceController />
  </div>;
}
