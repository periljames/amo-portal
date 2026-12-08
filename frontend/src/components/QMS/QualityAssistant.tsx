import { useEffect, useRef, useState } from "react";
import { FileSearch, LoaderCircle } from "lucide-react";
import { apiRequest, qmsPath } from "../../services/apiClient";
import "./qualityAssistant.css";

type Purpose = "PLANNING" | "EVIDENCE" | "REPORT";
type Result = {
  provider_mode: string;
  sections: Array<{ title: string; text: string; source_ids: string[] }>;
  sources: Array<{ id: string; label: string; sha256?: string; url?: string | null }>;
  warnings: string[];
  generated_at: string;
};

export default function QualityAssistant({ amoCode, auditId, purpose: initialPurpose = "EVIDENCE" }: { amoCode: string; auditId?: string; purpose?: Purpose }) {
  const [purpose, setPurpose] = useState(initialPurpose);
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  useEffect(() => {
    serial.current += 1;
    setResult(null); setError(""); setBusy(false);
    return () => { serial.current += 1; };
  }, [amoCode, auditId, purpose]);

  async function generate() {
    const request = ++serial.current;
    setBusy(true); setError(""); setResult(null);
    try {
      const response = await apiRequest<Result>(qmsPath(amoCode, "/intelligence/assist"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purpose, audit_id: auditId, question }),
        timeoutMs: 90000, cache: "no-store", offline: { queueMutation: false, cache: false, allowStaleFallback: false },
      });
      if (request === serial.current) setResult(response);
    } catch (cause) {
      if (request === serial.current) setError(cause instanceof Error ? cause.message : "Assistance is unavailable. Your audit records have not changed.");
    } finally {
      if (request === serial.current) setBusy(false);
    }
  }

  return <details className="quality-assistant">
    <summary><FileSearch size={17} /> {auditId ? "Audit assistant" : "Planning assistant"}<span>Source-backed drafts</span></summary>
    <div className="quality-assistant__body">
      <p>{auditId ? "Review submitted evidence or draft a report from this audit’s saved records." : "Review surveillance priorities and scheduling gaps from the current audit universe and programme."} Drafts require your review.</p>
      <form onSubmit={(event) => { event.preventDefault(); if (!busy) void generate(); }}>
        {auditId ? <label>Task<select value={purpose} disabled={busy} onChange={(event) => setPurpose(event.target.value as Purpose)}><option value="EVIDENCE">Evaluate submitted evidence</option><option value="REPORT">Draft audit report</option></select></label> : null}
        <label>Focus<input value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={1000} placeholder={purpose === "PLANNING" ? "Prioritise mandatory coverage and scheduling gaps" : purpose === "REPORT" ? "Draft scope, observations and follow-up" : "Compare submitted evidence with the audit criteria"} /></label>
        <button type="submit" disabled={busy || (purpose !== "PLANNING" && !auditId)}>{busy ? <><LoaderCircle size={15} className="is-spinning" /> Reading sources…</> : "Generate draft"}</button>
      </form>
      {error ? <p role="alert" className="quality-assistant__error">{error}</p> : null}
      {result ? <div aria-live="polite">
        <p className="quality-assistant__stamp">{result.provider_mode === "AI" ? "AI draft" : "No draft available"} · {new Date(result.generated_at).toLocaleString()}</p>
        {result.warnings.length ? <details open className="quality-assistant__limits"><summary>Reading limits &amp; checks ({result.warnings.length})</summary><ul>{result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details> : null}
        {result.sections.map((section, index) => <article key={index}><h3>{section.title}</h3><p className="quality-assistant__text">{section.text}</p><div className="quality-assistant__citations">{section.source_ids.map((id) => {
          const source = result.sources.find((item) => item.id === id);
          return <span key={id} title={source?.sha256 ? `Verified SHA-256: ${source.sha256}` : id}>{source?.label || id}</span>;
        })}</div></article>)}
        {result.sections.length ? <button type="button" onClick={() => { void navigator.clipboard.writeText(["AI DRAFT — requires auditor review", ...result.sections.map((section) => `${section.title}\n${section.text}\nSources: ${section.source_ids.map((id) => result.sources.find((item) => item.id === id)?.label || id).join("; ")}`), "Reading limits:", ...result.warnings].join("\n\n")).catch(() => setError("Copy is unavailable in this browser. Select the draft text to copy it.")); }}>Copy draft with sources</button> : null}
        <small>No audit response, finding, approval or schedule has been changed.</small>
      </div> : null}
    </div>
  </details>;
}
