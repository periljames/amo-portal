import { isTemporaryPortalFailure } from "../../../services/portalAvailability";
import QuestionAuditHistory from "./QuestionAuditHistory";
import { readFieldworkJournal, saveFieldworkJournal } from "../../../services/qmsFieldworkJournal";
import QuestionEvidenceCapture from "./QuestionEvidenceCapture";
import AuditWorkspaceDetails from "./AuditWorkspaceDetails";
import QualityAssistant from "../../../components/QMS/QualityAssistant";
import AuditFieldworkHeader from "./AuditFieldworkHeader";
import { portalScrollBehavior } from "../../../utils/portalMotion";
import AuditChecklistToolbar from "./AuditChecklistToolbar";
import ChecklistSourceReview from "./ChecklistSourceReview";
import AuditChecklistTable from "./AuditChecklistTable";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleSlash2,
  Eye,
  FileWarning,
  ChevronDown,
  Save,
  MessageSquareText,
  ShieldAlert,
  Users,
  X,
} from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { ApiClientError } from "../../../services/apiClient";
import { isOfflineQueuedError } from "../../../services/offlineHttp";
import { projectPendingChecklistItems } from "../../../services/qmsOfflineFieldworkProjection";
import { listOfflineMutations, replayOfflineMutations, onOfflineSyncComplete, onOfflineStateChanged, type OfflineOutboxEntry } from "../../../services/offlinePersistence";
import { qmsListFindings } from "../../../services/qms";
import { requireAuditContract } from "../../../services/qmsAuditWorkflowContract";
import { listOfflineAuditEvidence, synchronizeOfflineAuditEvidence, onOfflineAuditEvidenceChanged } from "../../../services/qmsOfflineAuditEvidence";
import { cacheAuditFieldworkPack, removeAuditOfflinePack, projectOfflineFindings, readAuditOfflinePack, prepareAuditOfflinePack, auditOfflinePackStatus, requestAuditStoragePersistence } from "../../../services/qmsAuditOfflinePack";
import {
  createAtomicChecklistFinding,
  getChecklistEvidenceCandidates,
  listChecklistExecutionGovernance,
  mutateChecklistFieldwork,
  type CanonicalChecklistResponse,
  type ChecklistAssessmentState,
  type ChecklistExecutionGovernanceRow,
  type DocumentaryStatus,
  type FieldVerificationStatus,
  type ImplementationStatus,
  type EvidenceCandidate,
  type FieldworkFindingLevel,
  type FieldworkFindingSeverity,
} from "../../../services/qmsChecklistExecutionGovernance";
import {
  listChecklistBindings,
  type ChecklistResponseOption,
  type ChecklistTemplateItem,
} from "../../../services/qmsChecklistTemplates";
import { heartbeatAuditPresence, listAuditPresence } from "../../../services/qmsAuditPresence";
import { auditOccurrenceQueryKey, resolveAuditOccurrence } from "../../../services/qmsAuditOccurrenceResolver";
import { getPortalConnectivity, onPortalConnectivityChange } from "../../../services/portalConnectivity";
import { completeAuditFieldwork, getAuditSession } from "../../../services/qmsAuditSession";
import { listExternalFindingDraftsForQuality } from "../../../services/qmsExternalFindingDraftReview";
import LiveAuditEvidenceStrip from "./LiveAuditEvidenceStrip";
import { AuditStageLoadError } from "./AuditStageLoadError";
import { auditOccurrenceLoadDetail, auditPrerequisiteLoadDetail } from "./auditStageLoadErrorMessages";
import { auditSessionPath, isAtLeastLiveStage } from "./auditSessionRoutes";
import { canCompleteAuditFieldwork, canExecuteAssignedAudit } from "./qmsAuditActionGates";
import { acceptChecklistReceipt, reconcileChecklistExecution, restoreChecklistReceipts } from "../../../services/qmsChecklistReceipts";
import type { ChecklistExecutionGovernanceResponse } from "../../../services/qmsChecklistExecutionGovernance";
import "../../../styles/qms-live-audit-workspace.css";

const DEFAULT_RESPONSE_OPTIONS: ChecklistResponseOption[] = [
  { value: "COMPLIANT", label: "Compliant", canonical_status: "COMPLIANT" },
  { value: "NONCOMPLIANT", label: "NCR", canonical_status: "NONCOMPLIANT" },
  { value: "OBSERVATION", label: "Observation", canonical_status: "OBSERVATION" },
  { value: "NOT_APPLICABLE", label: "N/A", canonical_status: "NOT_APPLICABLE" },
  { value: "NOT_VERIFIED", label: "Not verified", canonical_status: "NOT_VERIFIED" },
];
const YES_NO_OPTIONS: ChecklistResponseOption[] = [
  { value: "YES", label: "Yes", canonical_status: "COMPLIANT" },
  { value: "NO", label: "No", canonical_status: "NONCOMPLIANT" },
  { value: "N/A", label: "N/A", canonical_status: "NOT_APPLICABLE" },
];
const COMPLIANCE_NA_OPTIONS = DEFAULT_RESPONSE_OPTIONS.filter((item) => ["COMPLIANT", "NONCOMPLIANT", "NOT_APPLICABLE"].includes(item.canonical_status));
const NO_RESPONSE_OPTIONS: ChecklistResponseOption[] = [];

function fallbackResponseOptions(responseType?: string | null): ChecklistResponseOption[] {
  switch ((responseType || "COMPLIANCE").toUpperCase()) {
    case "YES_NO_NA":
      return YES_NO_OPTIONS;
    case "COMPLIANT_NONCOMPLIANT_NA":
      return COMPLIANCE_NA_OPTIONS;
    case "COMPLIANCE":
    case "COMPLIANT_NONCOMPLIANT_OBSERVATION_NA_NOT_VERIFIED":
      return DEFAULT_RESPONSE_OPTIONS;
    default:
      return NO_RESPONSE_OPTIONS;
  }
}

function responseIcon(status: CanonicalChecklistResponse): React.ComponentType<{ size?: number }> {
  if (status === "COMPLIANT") return CheckCircle2;
  if (status === "NONCOMPLIANT") return FileWarning;
  if (status === "OBSERVATION") return MessageSquareText;
  if (status === "NOT_APPLICABLE") return CircleSlash2;
  return ShieldAlert;
}

type Props = { amoCode: string; auditKey: string };
type LiveChecklistSourceContext = ChecklistTemplateItem & {
  templateCode: string;
  revisionNo: number;
  contentSha256: string;
};

type FindingDraft = {
  inactive?: boolean;
  mode: "NONCOMPLIANT" | "OBSERVATION";
  responseValue: string;
  item: ChecklistExecutionGovernanceRow;
  level: FieldworkFindingLevel | "";
  statement: string;
  objectiveEvidence: string;
};

type FieldworkUpdateInput = {
  item: ChecklistExecutionGovernanceRow;
  response: CanonicalChecklistResponse;
  responseValue: string;
  auditorNotes: string;
  sampledItemInformation: string;
  assessment: ChecklistAssessmentState;
};

const FINDING_LEVELS: Array<{ value: FieldworkFindingLevel; label: string; severity: FieldworkFindingSeverity }> = [
  { value: "LEVEL_1", label: "Level 1 · Critical", severity: "CRITICAL" },
  { value: "LEVEL_2", label: "Level 2 · Major", severity: "MAJOR" },
  { value: "LEVEL_3", label: "Level 3 · Minor", severity: "MINOR" },
  { value: "LEVEL_4", label: "Level 4 · Observation", severity: "MINOR" },
];

function findingClassification(draft: FindingDraft): { severity: FieldworkFindingSeverity; level: FieldworkFindingLevel } {
  const selected = FINDING_LEVELS.find((candidate) => candidate.value === draft.level);
  if (!selected) throw new Error("Select the governed non-conformity classification before creating the finding.");
  return { severity: selected.severity, level: selected.value };
}

function isRecordedNotChecked(item: ChecklistExecutionGovernanceRow): boolean {
  return item.canonical_response_status === "NOT_VERIFIED"
    && (item.response_value || "").toUpperCase() === "N/C"
    && Boolean(item.auditor_notes?.trim());
}

function statusLabel(value: string | null | undefined): string {
  return (value || "NOT_VERIFIED").replaceAll("_", " ");
}

function emptyAssessment(): ChecklistAssessmentState {
  return {
    applicability: "UNVERIFIED",
    applicability_reason: null,
    applicability_basis: [],
    documentary_status: "UNVERIFIED",
    implementation_status: "UNVERIFIED",
    field_verification_status: "UNVERIFIED",
    evidence_ids: [],
    document_revision_ids: [],
    regulation_refs: [],
    procedure_refs: [],
    conflicts: [],
    missing_evidence: [],
    fieldwork_requirements: [],
    ai_analysis: null,
    human_decision: null,
    human_override_reason: null,
  };
}

function assessmentIntegrityError(assessment: ChecklistAssessmentState): string | null {
  if (assessment.applicability === "NOT_APPLICABLE" && (
    !assessment.applicability_reason?.trim() || !assessment.applicability_basis.length
  )) {
    return "N/A requires an explicit governed applicability basis: provide a reason and preserve its source.";
  }
  if (assessment.documentary_status === "CONFLICT" && !assessment.conflicts.length) {
    return "Documentary status Conflict requires preserved competing controlled statements.";
  }
  if (
    assessment.field_verification_status === "FIELD_VERIFICATION_REQUIRED"
    && !assessment.fieldwork_requirements.length
  ) {
    return "Field verification required must identify the inspection, observation, interview, test or sample still required.";
  }
  return null;
}

function conflictSourceLabel(value: unknown): string {
  if (!value || typeof value !== "object") return "Controlled source";
  const row = value as Record<string, unknown>;
  return String(row.reference || row.evidence_id || "Controlled source");
}

function conflictClause(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  return String((value as Record<string, unknown>).clause || "");
}

function normalisedAssessment(
  item: ChecklistExecutionGovernanceRow,
  response: CanonicalChecklistResponse,
  draft?: ChecklistAssessmentState,
): ChecklistAssessmentState {
  const base = draft || item.assessment || emptyAssessment();
  const applicability = response === "NOT_APPLICABLE"
    ? base.applicability
    : base.applicability === "NOT_APPLICABLE" ? "UNVERIFIED" : base.applicability;
  return {
    ...base,
    applicability,
    applicability_reason: applicability === "NOT_APPLICABLE" ? base.applicability_reason : null,
    applicability_basis: applicability === "NOT_APPLICABLE" ? base.applicability_basis : [],
    human_decision: response,
  };
}

function csvValues(value: string): string[] {
  return Array.from(new Set(value.split(",").map((entry) => entry.trim()).filter(Boolean)));
}

function lineValues(value: string): string[] {
  return Array.from(new Set(value.split("\n").map((entry) => entry.trim()).filter(Boolean)));
}

function fieldworkConflictMessage(error: unknown): string | null {
  if (!(error instanceof ApiClientError) || error.status !== 409) return null;
  const body = error.body as { detail?: unknown } | null;
  const detail = body?.detail && typeof body.detail === "object" ? body.detail as Record<string, unknown> : null;
  if (!detail) return error.message;
  const code = String(detail.code || "");
  if (code === "FIELDWORK_VERSION_CONFLICT") {
    const serverVersion = detail.server_version;
    return `Conflict detected: another auditor or device changed this checklist item${typeof serverVersion === "number" ? ` to version ${serverVersion}` : ""}. Refresh and review the server record before retrying; the portal will not silently overwrite it.`;
  }
  if (code === "FIELDWORK_IDEMPOTENCY_CONFLICT") return "The same offline mutation identifier was received with different content. The portal rejected it to prevent duplicate or ambiguous fieldwork.";
  if (code === "FIELDWORK_FINDING_ALREADY_LINKED") return "This checklist item already has a governed finding. Review the existing finding instead of creating a duplicate.";
  return typeof detail.message === "string" ? detail.message : error.message;
}

const LiveAuditWorkspace: React.FC<Props> = ({ amoCode, auditKey }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("amo:fieldwork-active", { detail: true }));
    return () => { window.dispatchEvent(new CustomEvent("amo:fieldwork-active", { detail: false })); };
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [offlinePackBusy, setOfflinePackBusy] = useState(false);
  const [offlinePackReady, setOfflinePackReady] = useState(false);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [pendingChoices, setPendingChoices] = useState<Record<string, ChecklistResponseOption>>({});
  const [sampleDrafts, setSampleDrafts] = useState<Record<string, string>>({});
  const [assessmentDrafts, setAssessmentDrafts] = useState<Record<string, ChecklistAssessmentState>>({});
  const [findingDraft, setFindingDraft] = useState<FindingDraft | null>(null);
  const [parkedFindings, setParkedFindings] = useState<Record<string, FindingDraft>>({});
  const [acceptedRows, setAcceptedRows] = useState<Record<string, ChecklistExecutionGovernanceRow>>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [evidenceCapture, setEvidenceCapture] = useState({ busy: false, hasDraft: false });
  const [checklistSearch, setChecklistSearch] = useState("");
  const [checklistFilter, setChecklistFilter] = useState<"ALL" | "UNANSWERED" | "VERIFIED" | "FINDINGS" | "EVIDENCE_REQUIRED">("ALL");
  const [connectivity, setConnectivity] = useState(() => getPortalConnectivity().state);

  const auditQuery = useQuery({
    queryKey: auditOccurrenceQueryKey(amoCode, auditKey),
    queryFn: ({ signal }) => resolveAuditOccurrence(amoCode, auditKey, signal),
    staleTime: 5_000,
  });
  const auditId = auditQuery.data?.id || "";
  const journalWrites = useRef<Promise<void>>(Promise.resolve());
  const journalRevision = useRef(new Map<string, number>());
  type Journal = { notes: typeof noteDrafts; samples: typeof sampleDrafts; assessments: typeof assessmentDrafts; choices: typeof pendingChoices; finding: FindingDraft | null; parkedFindings?: Record<string, FindingDraft>; acceptedRows?: Record<string, ChecklistExecutionGovernanceRow>; completion?: { requestedAt: string; checks: string[] } | null };
  const [journalReady, setJournalReady] = useState("");
  const [journalSaved, setJournalSaved] = useState(false);
  const [completionRequest, setCompletionRequest] = useState<Journal["completion"]>(null);
  useEffect(() => {
    if (!auditId) return;
    let active = true;
    setJournalReady("");
    void readFieldworkJournal<Journal>(amoCode, auditId).then((saved) => {
      if (!active) return;
      setNoteDrafts(saved?.notes || {}); setSampleDrafts(saved?.samples || {});
      setAssessmentDrafts(saved?.assessments || {}); setPendingChoices(saved?.choices || {});
      setFindingDraft(saved?.finding || null); setCompletionRequest(saved?.completion || null);
      setParkedFindings(saved?.parkedFindings || {});
      setAcceptedRows(saved?.acceptedRows || {});
      setJournalReady(auditId);
    }).catch(() => { if (active) { setLocalError("Device storage could not be opened. Keep this page open while saving work."); } });
    return () => { active = false; };
  }, [amoCode, auditId]);
  useEffect(() => {
    if (!auditId || journalReady !== auditId) return;
    let active = true;
    setJournalSaved(false);
    // Coalesce typing bursts before encrypting the entire audit journal. Keep
    // the final queued write alive on unmount and serialize it behind any save
    // already in progress, so an older snapshot cannot overwrite newer work.
    const value: Journal = { notes: noteDrafts, samples: sampleDrafts, assessments: assessmentDrafts, choices: pendingChoices, finding: findingDraft, parkedFindings, acceptedRows, completion: completionRequest };
    const journalKey = `${amoCode}:${auditId}`;
    const revision = (journalRevision.current.get(journalKey) || 0) + 1;
    journalRevision.current.set(journalKey, revision);
    journalWrites.current = journalWrites.current.catch(() => undefined).then(async () => {
      if (revision !== journalRevision.current.get(journalKey)) return;
      await new Promise(resolve => window.setTimeout(resolve, 150));
      if (revision === journalRevision.current.get(journalKey)) await saveFieldworkJournal(amoCode, auditId, value);
    });
    void journalWrites.current.then(() => { if (active) setJournalSaved(true); }).catch((error) => { if (active) setLocalError(error instanceof Error ? error.message : "Work could not be saved on this device."); });
    return () => { active = false; };
  }, [amoCode, auditId, journalReady, noteDrafts, sampleDrafts, assessmentDrafts, pendingChoices, findingDraft, parkedFindings, acceptedRows, completionRequest]);
  const fieldworkComplete = Boolean(auditQuery.data?.actual_end);
  const sessionQuery = useQuery({
    queryKey: ["qms", "audit-session", amoCode, auditId],
    queryFn: ({ signal }) => getAuditSession(amoCode, auditId, signal),
    enabled: Boolean(auditId),
    staleTime: 2_000,
  });
  const isLiveStage = Boolean(sessionQuery.data && isAtLeastLiveStage(sessionQuery.data.current_stage_id));
  const writeWindowReady = Boolean(sessionQuery.data && (sessionQuery.data.fieldwork_access?.ready ?? sessionQuery.data.preparation_issued));
  const canExecute = journalReady === auditId && canExecuteAssignedAudit(auditQuery.data) && !fieldworkComplete && writeWindowReady;
  const canCompleteFieldwork = canCompleteAuditFieldwork(auditQuery.data) && writeWindowReady && !fieldworkComplete;
  const fieldworkEnabled = Boolean(auditId) && isLiveStage;

  const checklistQuery = useQuery({
    queryKey: ["qms", "live-audit-checklist", amoCode, auditId],
    queryFn: ({ signal }) => listChecklistExecutionGovernance(amoCode, auditId, signal),
    structuralSharing: (previous, incoming) => reconcileChecklistExecution(previous as ChecklistExecutionGovernanceResponse | undefined, incoming as ChecklistExecutionGovernanceResponse),
    enabled: fieldworkEnabled,
    staleTime: 1_500,
  });

  useEffect(() => {
    const hash = location.hash.replace(/^#/, "");
    if (!hash) return;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(`audit-occurrence-${hash}`);
      // A hash navigation must reveal its disclosure, not merely scroll to a closed panel.
      if (target instanceof HTMLDetailsElement) target.open = true;
      target?.scrollIntoView({ behavior: portalScrollBehavior(), block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.hash, checklistQuery.isSuccess]);
  const bindingsQuery = useQuery({
    queryKey: ["qms", "live-audit-bindings", amoCode, auditId],
    queryFn: ({ signal }) => listChecklistBindings(amoCode, auditId, signal),
    enabled: fieldworkEnabled,
    staleTime: 30_000,
  });
  const findingsQuery = useQuery({
    queryKey: ["qms", "live-audit-findings", amoCode, auditId],
    queryFn: async () => {
      const offline = async () => {
        const pack = await readAuditOfflinePack(amoCode, auditId);
        return pack ? requireAuditContract(projectOfflineFindings(pack), "findings") : null;
      };
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const local = await offline();
        if (local) return local;
      }
      try {
        return await qmsListFindings(auditId, amoCode);
      } catch (error) {
        if (!isTemporaryPortalFailure(error)) throw error;
        const local = await offline();
        if (local) return local;
        throw error;
      }
    },
    enabled: fieldworkEnabled,
    staleTime: 2_000,
  });
  const externalDraftsQuery = useQuery({
    queryKey: ["qms", "external-finding-drafts", amoCode, auditId],
    queryFn: ({ signal }) => listExternalFindingDraftsForQuality(amoCode, auditId, signal),
    enabled: fieldworkEnabled,
    staleTime: 1_500,
  });
  const presenceQuery = useQuery({
    queryKey: ["qms", "audit-presence", amoCode, auditId],
    queryFn: ({ signal }) => listAuditPresence(amoCode, auditId, signal),
    enabled: fieldworkEnabled,
    staleTime: 3_000,
    refetchInterval: 15_000,
  });
  const outboxQuery = useQuery({
    queryKey: ["qms", "live-audit-outbox", auditId],
    queryFn: async () => {
      const auditMarker = `/audits/${encodeURIComponent(auditId)}/`;
      const entries = await listOfflineMutations();
      return entries.filter((entry) => entry.entityType === "qms-audit-checklist-item" && entry.path.includes(auditMarker));
    },
    enabled: fieldworkEnabled,
    networkMode: "always",
    staleTime: 500,
    refetchInterval: 2_000,
  });
  const evidenceOutboxQuery = useQuery({
    queryKey: ["qms", "live-evidence-outbox", amoCode, auditId],
    queryFn: () => listOfflineAuditEvidence(amoCode, auditId),
    enabled: fieldworkEnabled,
    networkMode: "always",
    staleTime: 500,
    refetchInterval: 2_000,
  });
  useEffect(() => {
    if (!fieldworkEnabled) return;
    const stopMutations = onOfflineStateChanged(() => {
      void queryClient.invalidateQueries({ queryKey: ["qms", "live-audit-outbox", auditId] });
    });
    const stopEvidence = onOfflineAuditEvidenceChanged(() => {
      void queryClient.invalidateQueries({ queryKey: ["qms", "live-evidence-outbox", amoCode, auditId] });
    });
    return () => { stopMutations(); stopEvidence(); };
  }, [fieldworkEnabled, auditId, amoCode, queryClient]);

  useEffect(() => onPortalConnectivityChange((snapshot) => setConnectivity(snapshot.state)), []);

  useEffect(() => {
    if (!fieldworkEnabled) return undefined;
    let cancelled = false;
    const beat = async () => {
      try {
        await heartbeatAuditPresence(amoCode, auditId, "live");
        if (!cancelled) void presenceQuery.refetch();
      } catch {
        // Presence is a collaboration projection and must never block fieldwork.
      }
    };
    void beat();
    const timer = window.setInterval(() => void beat(), 20_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [amoCode, auditId, fieldworkEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!auditId) return;
    void auditOfflinePackStatus(amoCode, auditId).then((status) => setOfflinePackReady(status.ready)).catch(() => setOfflinePackReady(false));
  }, [amoCode, auditId]);

  const downloadOfflinePack = async () => {
    if (!auditId || offlinePackBusy || connectivity !== "ONLINE") return;
    setOfflinePackBusy(true);
    setLocalError(null);
    try {
      const granted = await requestAuditStoragePersistence();
      await prepareAuditOfflinePack(amoCode, auditId);
      setOfflinePackReady(true);
      setSyncNotice(granted === false
        ? "Offline audit saved on this browser. Storage persistence was not granted; avoid clearing site data, using private browsing, or deleting this browser profile."
        : "Audit work package and offline application verified on this browser. Offline fieldwork is available.");
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Unable to prepare offline fieldwork.");
    } finally { setOfflinePackBusy(false); }
  };

  const acceptedBaseRows = useMemo(() => restoreChecklistReceipts(checklistQuery.data?.items || [], acceptedRows), [checklistQuery.data?.items, acceptedRows]);
  const items = useMemo(() => {
    const rows = projectPendingChecklistItems(acceptedBaseRows, outboxQuery.data ?? []);
    const sourceOrder = new Map((bindingsQuery.data?.items || []).flatMap((binding) => binding.instantiated_item_ids)
      .map((id, index) => [id, index]));
    return [...rows].sort((a, b) => (sourceOrder.get(a.checklist_item_id) ?? Number.MAX_SAFE_INTEGER)
      - (sourceOrder.get(b.checklist_item_id) ?? Number.MAX_SAFE_INTEGER));
  }, [acceptedBaseRows, outboxQuery.data, bindingsQuery.data]);

  const localAnswers = useMemo(() => {
    const result = new Map<string, { value: string; canonical: CanonicalChecklistResponse; status: string }>();
    for (const entry of outboxQuery.data || []) {
      if (!["queued", "syncing", "conflict", "failed"].includes(entry.status)) continue;
      try {
        const body = JSON.parse(entry.body || "{}") as { response_value?: string; canonical_response_status?: string };
        if (body.canonical_response_status && entry.entityId) {
          result.set(entry.entityId, { value: body.response_value || body.canonical_response_status, canonical: body.canonical_response_status as CanonicalChecklistResponse, status: entry.status });
        }
      } catch { /* Invalid entries remain in the outbox for review. */ }
    }
    return result;
  }, [outboxQuery.data]);
  const itemNumberById = useMemo(() => new Map<string, number>(items.map((item, index): [string, number] => [item.checklist_item_id, index + 1])), [items]);
  const sourceContextByItemId = useMemo(() => {
    const map = new Map<string, LiveChecklistSourceContext>();
    for (const binding of bindingsQuery.data?.items || []) {
      binding.instantiated_item_ids.forEach((itemId, index) => {
        const snapshot = binding.item_snapshot[index];
        if (!snapshot) return;
        map.set(itemId, {
          ...snapshot,
          templateCode: binding.template_code,
          revisionNo: binding.revision_no,
          contentSha256: binding.content_sha256,
        });
      });
    }
    return map;
  }, [bindingsQuery.data?.items]);
  const serverItemsById = useMemo(() => new Map(acceptedBaseRows.map((item) => [item.checklist_item_id, item])), [acceptedBaseRows]);
  const visibleItems = useMemo(() => {
    const term = checklistSearch.trim().toLowerCase();
    return items.filter((item) => {
      if ((evidenceCapture.busy || evidenceCapture.hasDraft) && item.checklist_item_id === selectedId) return true;
      const source = sourceContextByItemId.get(item.checklist_item_id);
      const matchesSearch = !term || [
        item.checklist_ref,
        item.requirement_ref,
        item.prompt,
        item.section,
        source?.regulatory_source_ref,
        source?.manual_source_ref,
      ].some((value) => String(value || "").toLowerCase().includes(term));
      if (!matchesSearch) return false;
      if (checklistFilter === "UNANSWERED") return item.canonical_response_status === "NOT_VERIFIED" && !isRecordedNotChecked(item);
      if (checklistFilter === "VERIFIED") {
        const confirmed = serverItemsById.get(item.checklist_item_id);
        return Boolean(confirmed && (confirmed.canonical_response_status !== "NOT_VERIFIED" || isRecordedNotChecked(confirmed)));
      }
      if (checklistFilter === "FINDINGS") return Boolean(item.finding_id) || item.canonical_response_status === "NONCOMPLIANT" || item.canonical_response_status === "OBSERVATION";
      if (checklistFilter === "EVIDENCE_REQUIRED") return Boolean(source?.expected_evidence?.trim()) || Boolean(source?.evidence_required_when?.length);
      return true;
    });
  }, [checklistFilter, checklistSearch, items, serverItemsById, sourceContextByItemId, evidenceCapture.busy, evidenceCapture.hasDraft, selectedId]);
  const effectiveSelectedId = useMemo(() => {
    if (!visibleItems.length) return null;
    if (selectedId && visibleItems.some((item) => item.checklist_item_id === selectedId)) return selectedId;
    return (visibleItems.find((item) => item.canonical_response_status === "NOT_VERIFIED") || visibleItems[0]).checklist_item_id;
  }, [selectedId, visibleItems]);
  const selectedIndex = effectiveSelectedId ? visibleItems.findIndex((item) => item.checklist_item_id === effectiveSelectedId) : -1;
  const selected = selectedIndex >= 0 ? visibleItems[selectedIndex] : null;
  useEffect(() => {
    if (!detailOpen || !effectiveSelectedId) return;
    const frame = requestAnimationFrame(() => {
      const panel = document.getElementById("audit-question-details");
      const row = document.querySelector(`[data-detail-item="${effectiveSelectedId}"]`)?.closest("tr");
      row?.scrollIntoView({ block: "start", behavior: portalScrollBehavior() });
      panel?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [detailOpen, effectiveSelectedId]);
  const onEvidenceCaptureChange = useCallback((state: { busy: boolean; hasDraft: boolean }) => {
    setEvidenceCapture(current => current.busy === state.busy && current.hasDraft === state.hasDraft ? current : state);
    if ((state.busy || state.hasDraft) && effectiveSelectedId) setSelectedId(effectiveSelectedId);
  }, [effectiveSelectedId]);
  const selectedSource = selected ? sourceContextByItemId.get(selected.checklist_item_id) || null : null;
  const selectedResponseOptions = useMemo(
    () => selectedSource?.response_options?.length
      ? selectedSource.response_options
      : fallbackResponseOptions(selectedSource?.response_type),
    [selectedSource],
  );
  const notes = selected ? noteDrafts[selected.checklist_item_id] ?? selected.auditor_notes ?? "" : "";
  const sampledItems = selected ? sampleDrafts[selected.checklist_item_id] ?? selected.sampled_item_information ?? "" : "";
  const assessment = selected ? assessmentDrafts[selected.checklist_item_id] ?? selected.assessment ?? emptyAssessment() : null;
  const evidenceCandidatesQuery = useQuery({
    queryKey: ["qms", "checklist-evidence-candidates", amoCode, auditId, selected?.checklist_item_id || ""],
    queryFn: ({ signal }) => getChecklistEvidenceCandidates(amoCode, auditId, selected!.checklist_item_id, signal),
    enabled: Boolean(fieldworkEnabled && detailOpen && selected?.checklist_item_id && connectivity !== "OFFLINE"),
    staleTime: 30_000,
    retry: 1,
  });
  useEffect(() => {
    if (!auditId || connectivity !== "ONLINE" || !checklistQuery.data) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void cacheAuditFieldworkPack(amoCode, auditId).then(() => { if (active) setOfflinePackReady(true); }).catch(() => undefined);
    }, 800);
    return () => { active = false; window.clearTimeout(timer); };
  }, [amoCode, auditId, connectivity, checklistQuery.data, bindingsQuery.data, findingsQuery.data]);
  const evidenceCandidates = evidenceCandidatesQuery.data?.items || [];
  const updateAssessmentDraft = (changes: Partial<ChecklistAssessmentState>) => {
    if (!selected || !assessment) return;
    setAssessmentDrafts((current) => ({
      ...current,
      [selected.checklist_item_id]: { ...assessment, ...changes },
    }));
  };
  const toggleDocumentaryCandidate = (candidate: EvidenceCandidate, checked: boolean) => {
    if (!selected || !assessment) return;
    const candidateIds = new Set(evidenceCandidates.map((item) => item.evidence_id));
    const retainedNonCandidateIds = assessment.evidence_ids.filter((id) => !candidateIds.has(id));
    const selectedCandidateIds = new Set(
      assessment.evidence_ids.filter((id) => candidateIds.has(id)),
    );
    if (checked) selectedCandidateIds.add(candidate.evidence_id);
    else selectedCandidateIds.delete(candidate.evidence_id);
    const selectedCandidateRows = evidenceCandidates.filter((item) => selectedCandidateIds.has(item.evidence_id));
    setAssessmentDrafts((current) => ({
      ...current,
      [selected.checklist_item_id]: {
        ...assessment,
        evidence_ids: [...retainedNonCandidateIds, ...Array.from(selectedCandidateIds)],
        document_revision_ids: Array.from(new Set(selectedCandidateRows.map((item) => item.revision_id).filter(Boolean))),
      },
    }));
  };
  const dirtyItemIds = useMemo(() => new Set([
    ...Object.keys(noteDrafts),
    ...Object.keys(sampleDrafts),
    ...Object.keys(assessmentDrafts),
  ]), [assessmentDrafts, noteDrafts, sampleDrafts]);
  const unsavedDraftCount = dirtyItemIds.size;

  const outboxEntries = useMemo(() => outboxQuery.data ?? [], [outboxQuery.data]);
  const outbox = useMemo(() => ({
    queued: outboxEntries.filter((entry) => entry.status === "queued" || entry.status === "syncing").length,
    conflicts: outboxEntries.filter((entry) => entry.status === "conflict").length,
    failed: outboxEntries.filter((entry) => entry.status === "failed").length,
  }), [outboxEntries]);
  const presence = presenceQuery.data?.items || [];
  const auditeePresence = presence.filter((entry) => entry.actor_type === "AUDITEE_GUEST");
  const auditTeamPresence = presence.filter((entry) => entry.actor_type !== "AUDITEE_GUEST");

  const refreshFieldwork = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["qms", "live-audit-checklist", amoCode, auditId] }),
      queryClient.invalidateQueries({ queryKey: ["qms", "live-audit-findings", amoCode, auditId] }),
      queryClient.invalidateQueries({ queryKey: ["qms", "live-audit-bindings", amoCode, auditId] }),
      queryClient.invalidateQueries({ queryKey: ["qms", "checklist-evidence-candidates", amoCode, auditId] }),
      queryClient.invalidateQueries({ queryKey: ["qms", "external-finding-drafts", amoCode, auditId] }),
      queryClient.invalidateQueries({ queryKey: ["qms", "audit-session", amoCode, auditId] }),
      queryClient.invalidateQueries({ queryKey: ["qms-audit-session", amoCode, auditId] }),
      queryClient.invalidateQueries({ queryKey: auditOccurrenceQueryKey(amoCode, auditKey) }),
    ]);
  };

  useEffect(() => onOfflineSyncComplete((detail) => {
    if (detail.reason === "synced" && detail.entityTypes.includes("qms-audit-checklist-item")) {
      void refreshFieldwork();
      void outboxQuery.refetch();
    }
  }), [auditId, amoCode]); // eslint-disable-line react-hooks/exhaustive-deps

  const syncFieldworkNow = async () => {
    if (syncBusy || connectivity !== "ONLINE" || !auditId) return;
    setSyncBusy(true);
    setLocalError(null);
    try {
      const result = await replayOfflineMutations();
      const evidence = await synchronizeOfflineAuditEvidence(amoCode, auditId);
      await refreshFieldwork();
      await outboxQuery.refetch();
      setSyncNotice(result.total || evidence.deferred || evidence.conflicts
        ? "Some device changes still require synchronization or conflict review."
        : "Eligible device changes have been checked against the server.");
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Synchronization failed; local changes are retained.");
    } finally {
      setSyncBusy(false);
    }
  };

  const updateMutation = useMutation({
    networkMode: "always",
    mutationFn: ({ item, response, responseValue, auditorNotes, sampledItemInformation, assessment: assessmentState }: FieldworkUpdateInput) => {
      const normalized = normalisedAssessment(item, response, assessmentState);
      const integrityError = assessmentIntegrityError(normalized);
      if (integrityError) throw new Error(integrityError);
      return mutateChecklistFieldwork(amoCode, auditId, item, {
        canonical_response_status: response,
        response_value: responseValue,
        auditor_notes: auditorNotes.trim() || null,
        sampled_item_information: sampledItemInformation.trim() || null,
        evidence_references: item.evidence_references || [],
        assessment: normalized,
        reason: "Live audit fieldwork checklist update.",
      });
    },
    onSuccess: async (result, variables) => {
      queryClient.setQueryData<ChecklistExecutionGovernanceResponse>(["qms", "live-audit-checklist", amoCode, auditId], current => acceptChecklistReceipt(current, result.row));
      setAcceptedRows(current => ({ ...current, [result.row.checklist_item_id]: result.row }));
      setLocalError(null);
      setSyncNotice(null);
      setPendingChoices((current) => { const next = { ...current }; delete next[variables.item.checklist_item_id]; return next; });
      setNoteDrafts((current) => {
        const id = variables.item.checklist_item_id;
        if (!(id in current) || current[id].trim() !== variables.auditorNotes.trim()) return current;
        const next = { ...current }; delete next[id]; return next;
      });
      setSampleDrafts((current) => {
        const id = variables.item.checklist_item_id;
        if (!(id in current) || current[id].trim() !== variables.sampledItemInformation.trim()) return current;
        const next = { ...current }; delete next[id]; return next;
      });
      setAssessmentDrafts((current) => {
        const id = variables.item.checklist_item_id;
        if (!(id in current) || current[id] !== variables.assessment) return current;
        const next = { ...current }; delete next[id]; return next;
      });
      // The mutation returns the authoritative row. Keep the checklist mounted
      // and update that row in place; realtime/focus refresh handles other edits.
      if (!auditQuery.data?.actual_start) void queryClient.invalidateQueries({ queryKey: auditOccurrenceQueryKey(amoCode, auditKey) });
      void outboxQuery.refetch();
    },
    onError: (error, variables) => {
      if (isOfflineQueuedError(error)) {
        // Hand the optimistic answer to its durable projection before clearing
        // the transient choice. Waiting for a later refetch briefly unchecks it.
        queryClient.setQueryData<OfflineOutboxEntry[]>(["qms", "live-audit-outbox", auditId], current => [
          ...(current || []).filter(entry => entry.id !== error.operation.id), error.operation,
        ]);
        setLocalError(null);
        setSyncNotice(null);
        // The durable outbox owns these edits now; they must not remain
        // mistaken for unsaved in-memory notes when the auditor moves on.
        const id = variables.item.checklist_item_id;
        setPendingChoices((current) => { const next = { ...current }; delete next[id]; return next; });
        setNoteDrafts((current) => {
          if (!(id in current) || current[id].trim() !== variables.auditorNotes.trim()) return current;
          const next = { ...current }; delete next[id]; return next;
        });
        setSampleDrafts((current) => {
          if (!(id in current) || current[id].trim() !== variables.sampledItemInformation.trim()) return current;
          const next = { ...current }; delete next[id]; return next;
        });
        setAssessmentDrafts((current) => {
          if (!(id in current) || current[id] !== variables.assessment) return current;
          const next = { ...current }; delete next[id]; return next;
        });
        void outboxQuery.refetch();
        return;
      }
      setSyncNotice(null);
      setLocalError(fieldworkConflictMessage(error) || (error instanceof Error ? error.message : "Checklist update failed."));
      if (error instanceof ApiClientError && error.status === 409) void refreshFieldwork();
      void outboxQuery.refetch();
    },
  });

  const findingMutation = useMutation({
    networkMode: "always",
    onMutate: () => { setLocalError(null); setSyncNotice(null); },
    mutationFn: async (draft: FindingDraft) => {
      const classification = findingClassification(draft);
      const findingSource = sourceContextByItemId.get(draft.item.checklist_item_id);
      const sourceOptions = findingSource?.response_options?.length ? findingSource.response_options : fallbackResponseOptions(findingSource?.response_type);
      const sourceChoice = sourceOptions.find(option => option.value === draft.responseValue);
      if (!sourceChoice) throw new Error("Select a checklist response from the approved source columns.");
      const response = sourceChoice.canonical_status as CanonicalChecklistResponse;
      if (classification.level !== "LEVEL_4" && response !== "NONCOMPLIANT") throw new Error("A non-conformity must use the checklist's noncompliant response.");
      const auditorNotes = noteDrafts[draft.item.checklist_item_id] ?? draft.item.auditor_notes ?? "";
      const requirementError = responseRequirementError(draft.item, sourceContextByItemId.get(draft.item.checklist_item_id) || null, response, auditorNotes);
      if (requirementError) throw new Error(requirementError);
      const normalized = normalisedAssessment(
        draft.item,
        response,
        assessmentDrafts[draft.item.checklist_item_id] ?? draft.item.assessment ?? emptyAssessment(),
      );
      const integrityError = assessmentIntegrityError(normalized);
      if (integrityError) throw new Error(integrityError);
      return createAtomicChecklistFinding(amoCode, auditId, draft.item, {
        canonical_response_status: response,
        response_value: draft.responseValue,
        severity: classification.severity,
        level: classification.level,
        requirement_ref: draft.item.requirement_ref || draft.item.checklist_ref || null,
        description: draft.statement.trim(),
        objective_evidence: draft.objectiveEvidence.trim() || draft.item.objective_evidence || null,
        safety_sensitive: false,
        auditor_notes: auditorNotes.trim() || null,
        sampled_item_information: sampleDrafts[draft.item.checklist_item_id] ?? draft.item.sampled_item_information ?? null,
        evidence_references: draft.item.evidence_references || [],
        assessment: normalized,
        reason: `Live audit fieldwork ${draft.mode === "NONCOMPLIANT" ? "non-conformity" : "observation"} recorded atomically with the governed checklist response.`,
      });
    },
    onSuccess: (result, draft) => {
      queryClient.setQueryData<ChecklistExecutionGovernanceResponse>(["qms", "live-audit-checklist", amoCode, auditId], current => acceptChecklistReceipt(current, result.row));
      setAcceptedRows(current => ({ ...current, [result.row.checklist_item_id]: result.row }));
      setFindingDraft(current => current?.item.checklist_item_id === draft.item.checklist_item_id ? null : current);
      setParkedFindings((current) => { const next = { ...current }; delete next[draft.item.checklist_item_id]; return next; });
      setLocalError(null);
      setSyncNotice("Finding, checklist response and governed CAR/task consequences committed as one authoritative transaction.");
      setPendingChoices((current) => { const next = { ...current }; delete next[draft.item.checklist_item_id]; return next; });
      setNoteDrafts((current) => { const next = { ...current }; delete next[draft.item.checklist_item_id]; return next; });
      setSampleDrafts((current) => { const next = { ...current }; delete next[draft.item.checklist_item_id]; return next; });
      setAssessmentDrafts((current) => { const next = { ...current }; delete next[draft.item.checklist_item_id]; return next; });
      void refreshFieldwork();
      void outboxQuery.refetch();
    },
    onError: (error, draft) => {
      if (isOfflineQueuedError(error)) {
        setFindingDraft(null);
        setParkedFindings((current) => { const next = { ...current }; delete next[draft.item.checklist_item_id]; return next; });
        setLocalError(null);
        setSyncNotice("Finding saved on this device. It will sync when connected.");
        const id = draft.item.checklist_item_id;
        setPendingChoices((current) => { const next = { ...current }; delete next[id]; return next; });
        setNoteDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
        setSampleDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
        setAssessmentDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
        void outboxQuery.refetch();
        return;
      }
      setSyncNotice(null);
      setLocalError(fieldworkConflictMessage(error) || (error instanceof Error ? error.message : "Finding creation failed."));
      if (error instanceof ApiClientError && error.status === 409) void refreshFieldwork();
      void outboxQuery.refetch();
    },
  });

  const counts = useMemo(() => {
    const base: Record<CanonicalChecklistResponse, number> = { COMPLIANT: 0, NONCOMPLIANT: 0, OBSERVATION: 0, NOT_APPLICABLE: 0, NOT_VERIFIED: 0 };
    items.forEach((item) => { if (isRecordedNotChecked(item)) return; const status = (item.canonical_response_status || "NOT_VERIFIED") as CanonicalChecklistResponse; if (status in base) base[status] += 1; else base.NOT_VERIFIED += 1; });
    return base;
  }, [items]);
  const notCheckedCount = items.filter(isRecordedNotChecked).length;
  const completed = counts.COMPLIANT + counts.NONCOMPLIANT + counts.OBSERVATION + counts.NOT_APPLICABLE + notCheckedCount;
  // Empty checklist must not read as 100% complete.
  const percent = items.length ? Math.round((completed / items.length) * 100) : null;
  const findings = findingsQuery.data || [];
  const pendingEvidenceCount = evidenceOutboxQuery.data?.length ?? 0;
  const completionBlockers = useMemo(() => {
    const blockers: string[] = [];
    if (connectivity !== "ONLINE") blockers.push("Reconnect before completing fieldwork");
    if (evidenceCapture.busy) blockers.push("Wait for the current evidence upload to finish");
    else if (evidenceCapture.hasDraft) blockers.push("Attach or clear the selected evidence file before completing fieldwork");
    if (evidenceOutboxQuery.isPending || evidenceOutboxQuery.isError) blockers.push("Pending evidence uploads could not yet be verified");
    else if (pendingEvidenceCount) blockers.push(`${pendingEvidenceCount} evidence file(s) still need synchronization or conflict review`);
    if (!writeWindowReady) blockers.push(sessionQuery.data?.fieldwork_access?.blocker || "Preparation readiness could not be verified");
    if (updateMutation.isPending || findingMutation.isPending) blockers.push("Wait for the current checklist or finding save to finish");
    if (findingsQuery.isPending || findingsQuery.isError) blockers.push("Finding records could not yet be verified");
    if (externalDraftsQuery.isPending) blockers.push("External finding drafts are still loading");
    if (outboxQuery.isPending || outboxQuery.isError) blockers.push("Pending device changes could not yet be verified");
    if (!items.length) blockers.push("No governed checklist is bound");
    if (unsavedDraftCount) blockers.push(`${unsavedDraftCount} checklist item${unsavedDraftCount === 1 ? " has" : "s have"} unsaved fieldwork changes`);
    if (Object.keys(parkedFindings).length) blockers.push(`${Object.keys(parkedFindings).length} finding draft(s) still need submission`);
    if (counts.NOT_VERIFIED) blockers.push(`${counts.NOT_VERIFIED} checklist item${counts.NOT_VERIFIED === 1 ? " is" : "s are"} not verified`);
    const structuredOpen = items.filter((item) => {
      if (item.canonical_response_status === "NOT_VERIFIED") return false;
      const structured = item.assessment || emptyAssessment();
      if (item.canonical_response_status === "NOT_APPLICABLE") {
        return structured.applicability !== "NOT_APPLICABLE"
          || !structured.applicability_reason?.trim()
          || !structured.applicability_basis.length;
      }
      return structured.documentary_status === "UNVERIFIED"
        || structured.implementation_status === "UNVERIFIED"
        || structured.field_verification_status === "UNVERIFIED"
        || structured.field_verification_status === "NOT_VERIFIED"
        || structured.field_verification_status === "FIELD_VERIFICATION_REQUIRED"
        || structured.missing_evidence.length > 0
        || (structured.documentary_status === "CONFLICT"
          && item.canonical_response_status === "COMPLIANT"
          && !structured.human_override_reason?.trim());
    }).length;
    if (structuredOpen) blockers.push(`${structuredOpen} resolved checklist item${structuredOpen === 1 ? " has" : "s have"} incomplete compliance evidence/verification state`);
    const unlinkedAdverse = items.filter((item) => ["NONCOMPLIANT", "OBSERVATION"].includes(item.canonical_response_status) && !item.finding_id).length;
    if (unlinkedAdverse) blockers.push(`${unlinkedAdverse} adverse response${unlinkedAdverse === 1 ? " has" : "s have"} no governed finding`);
    const unresolvedExternalDrafts = (externalDraftsQuery.data?.items || []).filter((draft) => ["CREATED", "SUBMITTED", "RETURNED"].includes(draft.status)).length;
    if (externalDraftsQuery.isError) blockers.push("External finding-draft status could not be verified");
    else if (unresolvedExternalDrafts) blockers.push(`${unresolvedExternalDrafts} external finding draft${unresolvedExternalDrafts === 1 ? " requires" : "s require"} promotion or withdrawal`);
    if (outbox.queued) blockers.push(`${outbox.queued} offline change${outbox.queued === 1 ? " is" : "s are"} pending sync`);
    if (outbox.conflicts) blockers.push(`${outbox.conflicts} sync conflict${outbox.conflicts === 1 ? " requires" : "s require"} review`);
    if (outbox.failed) blockers.push(`${outbox.failed} failed sync change${outbox.failed === 1 ? " requires" : "s require"} review`);
    return blockers;
  }, [connectivity, evidenceCapture, evidenceOutboxQuery.isPending, evidenceOutboxQuery.isError, pendingEvidenceCount, counts.NOT_VERIFIED, externalDraftsQuery.data?.items, externalDraftsQuery.isError, externalDraftsQuery.isPending, findingsQuery.isPending, findingsQuery.isError, findingMutation.isPending, updateMutation.isPending, outboxQuery.isPending, outboxQuery.isError, items, outbox.conflicts, outbox.failed, outbox.queued, unsavedDraftCount, parkedFindings, writeWindowReady, sessionQuery.data?.fieldwork_access?.blocker]);
  const completeMutation = useMutation({
    mutationFn: () => completeAuditFieldwork(amoCode, auditId),
    onSuccess: async () => {
      setLocalError(null);
      setCompletionRequest(null);
      setSyncNotice("Fieldwork completed. Checklist execution is now read-only and the audit has advanced to Closing.");
      await refreshFieldwork();
      navigate(auditSessionPath(amoCode, auditKey, "closing"));
    },
    onError: (error) => {
      setSyncNotice(null);
      setLocalError(fieldworkConflictMessage(error) || (error instanceof Error ? error.message : "Fieldwork could not be completed."));
      if (error instanceof ApiClientError && error.status === 409) void refreshFieldwork();
    },
  });
  const completionAttempt = useRef("");
  const completionReadiness = completionBlockers.join("|");
  useEffect(() => {
    if (!completionRequest || fieldworkComplete || completionReadiness || connectivity !== "ONLINE" || completeMutation.isPending) return;
    if (completionAttempt.current === completionRequest.requestedAt) return;
    completionAttempt.current = completionRequest.requestedAt;
    // Local completion is submitted only after checklist and evidence queues are accepted.
    // Server validation remains authoritative; a rejected request is retained for review.
    completeMutation.mutate();
  }, [completionRequest, completionReadiness, connectivity, fieldworkComplete, completeMutation.isPending]);
  useEffect(() => {
    if (journalSaved && !evidenceCapture.busy && !evidenceCapture.hasDraft) return;
    const warnBeforeReload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warnBeforeReload);
    return () => window.removeEventListener("beforeunload", warnBeforeReload);
  }, [journalSaved, evidenceCapture]);

  const selectItem = (itemId: string): boolean => {
    if (itemId === selected?.checklist_item_id) return true;
    if (evidenceCapture.busy || evidenceCapture.hasDraft) {
      setLocalError(evidenceCapture.busy ? "Wait for the evidence upload to finish before changing questions." : "Attach or clear the selected evidence file before changing questions.");
      return false;
    }
    setSelectedId(itemId);
    return true;
  };
  const move = (offset: number) => {
    if (!visibleItems.length || selectedIndex < 0) return;
    const nextIndex = Math.min(visibleItems.length - 1, Math.max(0, selectedIndex + offset));
    selectItem(visibleItems[nextIndex].checklist_item_id);
  };

  const responseRequirementError = (
    item: ChecklistExecutionGovernanceRow,
    source: LiveChecklistSourceContext | null,
    response: CanonicalChecklistResponse,
    auditorNotes: string,
  ): string | null => {
    if (!source) return null;
    const notePresent = Boolean(auditorNotes.trim());
    if (response === "NOT_APPLICABLE" && source.na_justification_required && !notePresent) {
      return "This governed checklist item requires an auditor reason before it can be marked N/A.";
    }
    if ((source.notes_required_when || []).includes(response) && !notePresent) {
      return `Auditor notes are required before recording ${statusLabel(response).toLowerCase()}.`;
    }
    if ((source.evidence_required_when || []).includes(response) && !(item.evidence_references || []).length) {
      return "Governed evidence is required for this response. Attach and synchronize the evidence before finalizing the checklist outcome.";
    }
    return null;
  };

  const saveCurrentAssessment = () => {
    if (!selected || !assessment || !canExecute) return;
    const pendingChoice = pendingChoices[selected.checklist_item_id];
    if (pendingChoice && ["NONCOMPLIANT", "OBSERVATION"].includes(pendingChoice.canonical_status)) {
      // Findings must go through the atomic governed finding composer.
      selectResponse(selected, pendingChoice);
      return;
    }
    if (!pendingChoice && !selected.response_value && selected.canonical_response_status === "NOT_VERIFIED") {
      setLocalError("Select a checklist assessment before saving the note, or mark a source-specific Not checked option.");
      return;
    }
    setSyncNotice(null);
    setLocalError(null);
    updateMutation.mutate({
      item: selected,
      response: (pendingChoice?.canonical_status as CanonicalChecklistResponse | undefined) || localAnswers.get(selected.checklist_item_id)?.canonical || selected.canonical_response_status,
      responseValue: pendingChoice?.value || localAnswers.get(selected.checklist_item_id)?.value || selected.response_value || selected.canonical_response_status,
      auditorNotes: notes,
      sampledItemInformation: sampledItems,
      assessment,
    });
  };

  const saveAndNext = async () => {
    if (!selected || !assessment || !canExecute || updateMutation.isPending || findingMutation.isPending) return;
    const nextItemId = visibleItems[selectedIndex + 1]?.checklist_item_id;
    if (!nextItemId || evidenceCapture.busy || evidenceCapture.hasDraft) return;
    setSyncNotice(null);
    setLocalError(null);
    const pending = pendingChoices[selected.checklist_item_id];
    const local = localAnswers.get(selected.checklist_item_id);
    const response = (pending?.canonical_status as CanonicalChecklistResponse | undefined) || local?.canonical || selected.canonical_response_status;
    const responseValue = pending?.value || local?.value || selected.response_value || selected.canonical_response_status;
    if (response === "NOT_VERIFIED" && !pending && !local && !selected.response_value) {
      setLocalError("Choose an assessment before saving and advancing.");
      return;
    }
    if (response === "NONCOMPLIANT" || response === "OBSERVATION") {
      setLocalError("Record the finding through the governed finding composer before advancing.");
      return;
    }
    const requirementError = responseRequirementError(selected, selectedSource, response, notes);
    if (requirementError) {
      setLocalError(requirementError);
      return;
    }
    try {
      await updateMutation.mutateAsync({
        item: selected,
        response,
        responseValue,
        auditorNotes: notes,
        sampledItemInformation: sampledItems,
        assessment,
      });
      selectItem(nextItemId);
    } catch (error) {
      if (isOfflineQueuedError(error)) selectItem(nextItemId);
      // The mutation's onError retains the existing offline/conflict handling.
    }
  };

  const selectResponse = (item: ChecklistExecutionGovernanceRow, option: ChecklistResponseOption) => {
    if (!canExecute || !selectItem(item.checklist_item_id)) return;
    // Keep the answered question in view; only explicit Save & next changes selection.
    // Without a pinned id the NOT_VERIFIED-first fallback jumps to a different item
    // as soon as the successful mutation changes the checklist response.
    setSelectedId(item.checklist_item_id);
    setSyncNotice(null);
    const response = option.canonical_status as CanonicalChecklistResponse;
    const source = sourceContextByItemId.get(item.checklist_item_id) || null;
    const auditorNotes = noteDrafts[item.checklist_item_id] ?? item.auditor_notes ?? "";
    // Open the finding form immediately. Required remarks belong in that form;
    // they must not prevent an auditor from reaching it in the first place.
    if (response === "NONCOMPLIANT" || response === "OBSERVATION") {
      setLocalError(null);
      setFindingDraft({ ...(parkedFindings[item.checklist_item_id] || { item, level: response === "OBSERVATION" ? "LEVEL_4" : "", statement: "", objectiveEvidence: item.objective_evidence || "" }), inactive: false, mode: response, responseValue: option.value });
      return;
    }
    // Retain the finding text for later, but an explicitly changed answer owns
    // the selection. A parked NO draft must never pin the radio back to NO.
    setParkedFindings(current => current[item.checklist_item_id] ? { ...current, [item.checklist_item_id]: { ...current[item.checklist_item_id], inactive: true } } : current);
    const requirementError = responseRequirementError(item, source, response, auditorNotes);
    if (requirementError) {
      setPendingChoices((current) => ({ ...current, [item.checklist_item_id]: option }));
      setSelectedId(item.checklist_item_id);
      setDetailOpen(true);
      setLocalError(requirementError);
      return;
    }
    setLocalError(null);
    const assessmentState = assessmentDrafts[item.checklist_item_id] ?? item.assessment ?? emptyAssessment();
    if (response === "NOT_APPLICABLE" && (
      assessmentState.applicability !== "NOT_APPLICABLE"
      || !assessmentState.applicability_reason?.trim()
      || !assessmentState.applicability_basis.length
    )) {
      setSelectedId(item.checklist_item_id);
      setDetailOpen(true);
      setPendingChoices((current) => ({ ...current, [item.checklist_item_id]: option }));
      setLocalError("N/A needs a governed applicability reason and basis. Review the open Compliance intelligence section below, or choose a different response.");
      return;
    }
    setPendingChoices(current => ({ ...current, [item.checklist_item_id]: option }));
    updateMutation.mutate({
      item,
      response,
      responseValue: option.value,
      auditorNotes,
      sampledItemInformation: sampleDrafts[item.checklist_item_id] ?? item.sampled_item_information ?? "",
      assessment: assessmentState,
    });
  };

  if (auditQuery.isPending) {
    return <div className="qms-live-audit-focus qms-live-audit-focus--loading">Preparing live audit workspace…</div>;
  }
  if (!auditQuery.data) {
    return (
      <AuditStageLoadError
        className="qms-live-audit-focus qms-live-audit-focus--error"
        title="Audit occurrence unavailable"
        detail={auditOccurrenceLoadDetail(auditQuery.error)}
        onRetry={() => void auditQuery.refetch()}
        exitHref={auditSessionPath(amoCode, auditKey, "prepare")}
        exitLabel="Back to Prepare"
        secondaryHref={auditSessionPath(amoCode, auditKey, "setup")}
        secondaryLabel="Open Setup"
      />
    );
  }
  if (sessionQuery.isLoading || sessionQuery.isPending) {
    return <div className="qms-live-audit-focus qms-live-audit-focus--loading">Verifying audit lifecycle stage…</div>;
  }
  if (!sessionQuery.data) {
    return (
      <AuditStageLoadError
        className="qms-live-audit-focus qms-live-audit-focus--error"
        title="Audit session unavailable"
        detail={auditOccurrenceLoadDetail(sessionQuery.error)}
        onRetry={() => void sessionQuery.refetch()}
        exitHref={auditSessionPath(amoCode, auditKey, "prepare")}
        exitLabel="Back to Prepare"
        secondaryHref={auditSessionPath(amoCode, auditKey, "setup")}
        secondaryLabel="Open Setup"
      />
    );
  }
  if (!isLiveStage) {
    return (
      <AuditStageLoadError
        className="qms-live-audit-focus qms-live-audit-focus--error"
        title="Prepare the audit before fieldwork"
        detail={`${sessionQuery.data.fieldwork_access?.blocker || "Open Prepare, complete its readiness requirements and issue the preparation revision."} Current stage: ${sessionQuery.data.current_stage_label}. The planned start time does not block entry into fieldwork.`}
        onRetry={() => void sessionQuery.refetch()}
        exitHref={auditSessionPath(amoCode, auditKey, "prepare")}
        exitLabel="Back to Prepare"
        secondaryHref={auditSessionPath(amoCode, auditKey, "setup")}
        secondaryLabel="Open Setup"
      />
    );
  }
  if (checklistQuery.isLoading || bindingsQuery.isLoading || findingsQuery.isLoading) {
    return <div className="qms-live-audit-focus qms-live-audit-focus--loading">Preparing live audit workspace…</div>;
  }
  const prerequisiteError = !checklistQuery.data ? checklistQuery.error : null;
  if (prerequisiteError) {
    return (
      <AuditStageLoadError
        className="qms-live-audit-focus qms-live-audit-focus--error"
        title="Fieldwork records could not be loaded"
        detail={auditPrerequisiteLoadDetail(
          prerequisiteError,
          "Fieldwork is not initialized yet. Complete preparation and apply the governed checklist before opening Fieldwork.",
        )}
        onRetry={() => {
          void checklistQuery.refetch();
          void bindingsQuery.refetch();
          void findingsQuery.refetch();
        }}
        exitHref={auditSessionPath(amoCode, auditKey, "prepare")}
        exitLabel="Back to Prepare"
        secondaryHref={auditSessionPath(amoCode, auditKey, "setup")}
        secondaryLabel="Open Setup"
      />
    );
  }

  const questionDetails = (
        <main id="audit-question-details" tabIndex={-1} aria-label="Evidence and assessment details" className="qms-live-audit-focus__question">
          {selected && detailOpen ? (
            <>
              <div className="qms-live-audit-focus__question-head">
                <div><span title={selected.section || "Checklist"}>SECTION · {selected.section || "Checklist"}</span><h2>Question context</h2></div>
                <button type="button" className="qms-live-audit-focus__close-details" onClick={() => {
                  setDetailOpen(false);
                  requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-detail-item="${selected.checklist_item_id}"]`)?.focus());
                }} aria-label="Close question details">Close details <X size={15} /></button>
                <span className="qms-live-audit-focus__question-position">QUESTION {itemNumberById.get(selected.checklist_item_id) || selectedIndex + 1} / {items.length}</span>
              </div>
              <h3 className="qms-live-audit-focus__question-prompt">{selected.prompt}</h3>
              <div className="qms-live-audit-focus__question-subline">
                <strong>{selected.checklist_ref || selected.requirement_ref || "Governed question"}</strong>
                <span data-status={selected.canonical_response_status}>{statusLabel(selected.canonical_response_status)} · v{selected.entity_version}</span>
                {dirtyItemIds.has(selected.checklist_item_id) ? <em>Unsaved changes</em> : null}
                {canExecute && !selected.finding_id ? <button type="button" disabled={findingMutation.isPending || updateMutation.isPending} onClick={() => {
                  setLocalError(null);
                  setFindingDraft(parkedFindings[selected.checklist_item_id] || {
                    mode: "NONCOMPLIANT", level: "", item: selected,
                    responseValue: selectedResponseOptions.find(option => option.canonical_status === "NONCOMPLIANT")?.value || "",
                    statement: "", objectiveEvidence: selected.objective_evidence || "",
                  });
                }}><FileWarning size={14} /> Raise finding</button> : null}
              </div>
              {selectedSource?.prompt && selectedSource.prompt.replace(/\s+/g, " ").trim() !== selected.prompt.replace(/\s+/g, " ").trim() ? (
                <div className="qms-live-audit-focus__lineage-warning" role="alert"><AlertTriangle size={16} /> Frozen checklist question differs from the execution question. Review the issued binding before recording a response.</div>
              ) : null}
              <details open className="qms-live-audit-focus__source-details">
                <summary><span>Governed references & verification plan</span><small>{selectedSource ? `${selectedSource.templateCode} · Rev ${selectedSource.revisionNo}` : "Source lineage unavailable"} <ChevronDown size={14} /></small></summary>
                <div className="qms-live-audit-focus__source-content">
              <dl className="qms-live-audit-focus__references">
                <div><dt>Checklist ref</dt><dd>{selected.checklist_ref || selectedSource?.checklist_ref || "—"}</dd></div>
                <div><dt>Requirement</dt><dd>{selected.requirement_ref || selectedSource?.requirement_ref || "—"}</dd></div>
                <div><dt>Regulatory source</dt><dd>{selectedSource?.regulatory_source_ref || "—"}</dd></div>
                <div><dt>Manual source</dt><dd>{selectedSource?.manual_source_ref || "—"}</dd></div>
                <div><dt>Frozen checklist</dt><dd>{selectedSource ? `${selectedSource.templateCode} Rev ${selectedSource.revisionNo}` : "No governed binding lineage"}</dd></div>
                <div><dt>Current</dt><dd>{statusLabel(selected.canonical_response_status)} · v{selected.entity_version}</dd></div>
              </dl>
              <section className="qms-live-audit-focus__expected-evidence" aria-label="Expected evidence">
                <h3>Verification plan</h3>
                <p>{selectedSource?.expected_evidence || "No expected-evidence statement was defined in the applied checklist revision."}</p>
                {selectedSource?.guidance ? <p><strong>Guidance:</strong> {selectedSource.guidance}</p> : null}
                <small>
                  {selectedSource?.mandatory === false ? "Optional verification item" : "Mandatory verification item"}
                  {selectedSource?.audit_method ? ` · method: ${statusLabel(selectedSource.audit_method)}` : ""}
                  {selectedSource?.sampling_requirement ? ` · sample: ${selectedSource.sampling_requirement}` : ""}
                  {selectedSource?.finding_trigger && selectedSource.finding_trigger !== "NONE" ? ` · governed finding trigger: ${statusLabel(selectedSource.finding_trigger)}` : ""}
                </small>
                {(selectedSource?.na_justification_required || (selectedSource?.notes_required_when || []).length || (selectedSource?.evidence_required_when || []).length) ? (
                  <small>
                    Rules:
                    {selectedSource?.na_justification_required ? " N/A reason required." : ""}
                    {(selectedSource?.notes_required_when || []).length ? ` Notes required for ${selectedSource?.notes_required_when?.map(statusLabel).join(", ")}.` : ""}
                    {(selectedSource?.evidence_required_when || []).length ? ` Evidence required for ${selectedSource?.evidence_required_when?.map(statusLabel).join(", ")}.` : ""}
                  </small>
                ) : null}
              </section>

                </div>
              </details>
              <details className="audit-question-history-panel"><summary>Previous evidence & corrective actions</summary>
                <QuestionAuditHistory amoCode={amoCode} auditId={auditId} itemId={selected.checklist_item_id} checklistRef={selected.checklist_ref} requirementRef={selected.requirement_ref} />
              </details>
              <details open className="audit-question-assessment"><summary>Assessment & verification controls</summary>
              <section className="qms-live-audit-focus__entry" aria-label="Auditor checklist entry">
                <div className="qms-live-audit-focus__entry-heading"><div><h3>Record assessment</h3><p>Choose the governed response, then document what was inspected or verified. NCR and observation responses open the finding composer.</p></div></div>
              <div className="qms-live-audit-focus__responses" role="group" aria-label="Governed checklist response">
                {selectedResponseOptions.length ? selectedResponseOptions.map((option) => {
                  const canonical = option.canonical_status as CanonicalChecklistResponse;
                  const Icon = responseIcon(canonical);
                  const active = selected.response_value
                    ? selected.response_value === option.value
                    : selected.canonical_response_status === canonical;
                  return <button type="button" key={option.value} className={active ? "is-active" : ""} aria-pressed={active} disabled={!canExecute || updateMutation.isPending || findingMutation.isPending} onClick={() => selectResponse(selected, option)}><Icon size={17} /> {option.label}</button>;
                }) : <span role="alert">This checklist item has no governed response options. Return to preparation and issue a corrected checklist revision.</span>}
              </div>

              {selectedSource?.sampling_requirement || selectedSource?.audit_method === "SAMPLE" ? <label className="qms-live-audit-focus__notes"><span>Sampled items / records</span><textarea readOnly={!canExecute} value={sampledItems} onChange={(event) => setSampleDrafts((current) => ({ ...current, [selected.checklist_item_id]: event.target.value }))} rows={3} placeholder="Record the sampled records, serials, work packs, dates or other sample identifiers." /></label> : null}
              <label className="qms-live-audit-focus__notes"><span>Auditor note</span><textarea readOnly={!canExecute} value={notes} onChange={(event) => setNoteDrafts((current) => ({ ...current, [selected.checklist_item_id]: event.target.value }))} rows={5} placeholder="Record objective, attributable fieldwork notes." /></label>
              <div className="qms-live-audit-focus__note-actions"><button type="button" disabled={!canExecute || updateMutation.isPending} onClick={saveCurrentAssessment}>{updateMutation.isPending ? "Saving…" : "Save notes & assessment"}</button></div>

              <details id="audit-occurrence-evidence" className="qms-live-audit-focus__evidence-panel"><summary><span>Attach or review objective evidence</span><small>Upload · associate · download <ChevronDown size={14} /></small></summary>
                <LiveAuditEvidenceStrip onCaptureStateChange={onEvidenceCaptureChange}
                  amoCode={amoCode}
                  auditId={auditId}
                  item={selected}
                  canManage={canExecute}
                  selectedAssessmentEvidenceIds={assessment?.evidence_ids || []}
                  onAssessmentEvidenceChange={(artifactId, checked) => {
                    if (!assessment) return;
                    const nextIds = new Set(assessment.evidence_ids);
                    if (checked) nextIds.add(artifactId);
                    else nextIds.delete(artifactId);
                    updateAssessmentDraft({ evidence_ids: Array.from(nextIds) });
                  }}
                  onChanged={refreshFieldwork}
                  onError={setLocalError}
                  onNotice={setSyncNotice}
                />
              </details>

              <footer className="qms-live-audit-focus__nav">
                <button type="button" onClick={() => move(-1)} disabled={selectedIndex <= 0}><ArrowLeft size={16} /> Previous</button>
                <div>
                  {canExecute && selectedIndex < visibleItems.length - 1 ? <button type="button" className="is-primary" onClick={() => void saveAndNext()} disabled={updateMutation.isPending || findingMutation.isPending || evidenceCapture.busy || evidenceCapture.hasDraft}><Save size={15} /> {updateMutation.isPending ? "Saving…" : "Save & next"} <ArrowRight size={15} /></button> : null}
                  <button type="button" onClick={() => move(1)} disabled={selectedIndex < 0 || selectedIndex >= visibleItems.length - 1}>Next <ArrowRight size={16} /></button>
                </div>
              </footer>
              </section>

              <details className="qms-live-audit-focus__compliance" aria-label="Compliance evidence analysis" open={pendingChoices[selected.checklist_item_id]?.canonical_status === "NOT_APPLICABLE" || undefined}>
                <summary className="qms-live-audit-focus__compliance-summary">
                  <span><strong>Compliance intelligence</strong><small>Applicability, documentary sources and field verification</small></span>
                  <span className="qms-live-audit-focus__verification-status">{assessment ? `${statusLabel(assessment.documentary_status)} · ${statusLabel(assessment.field_verification_status)}` : "Unverified"} <ChevronDown size={15} /></span>
                </summary>
                <header>
                  <div><span>Compliance intelligence</span><h3>Evidence, applicability and verification</h3></div>
                  <small>{evidenceCandidatesQuery.data?.evidence_context || selectedSource?.evidence_context || "GENERAL"} · {evidenceCandidatesQuery.data?.retrieval_mode || (connectivity === "OFFLINE" ? "OFFLINE / FROZEN" : "Loading")}</small>
                </header>

                {connectivity === "OFFLINE" ? <p className="qms-live-audit-focus__intelligence-note">Controlled-source search is unavailable offline. The frozen checklist, saved structured assessment and downloaded evidence remain available; reconnect before adding new documentary sources.</p> : null}
                {evidenceCandidatesQuery.data?.applicability_context?.length ? (
                  <div className="qms-live-audit-focus__scope-context" aria-label="Frozen audit applicability context">
                    <strong>Audit scope context</strong>
                    <div>{evidenceCandidatesQuery.data.applicability_context.map((fact) => (
                      <span key={fact.id} title={fact.reason}>
                        {statusLabel(fact.target_type)} · {fact.target_value || fact.target_id || "Governed target"}
                      </span>
                    ))}</div>
                    <small>Frozen during Prepare and used only to evaluate governed applicability rules for this audit.</small>
                  </div>
                ) : null}
                {evidenceCandidatesQuery.isLoading ? <p className="qms-live-audit-focus__intelligence-note">Searching current-approved controlled sources…</p> : null}
                {evidenceCandidatesQuery.isError ? <p className="qms-live-audit-focus__intelligence-warning">Controlled-source retrieval could not be verified. Do not infer documentary compliance from the search failure.</p> : null}

                {assessment ? <>
                  {evidenceCandidatesQuery.data ? <div className="qms-live-audit-focus__recommendations">
                    <article data-status={evidenceCandidatesQuery.data.applicability_recommendation.status}>
                      <span>Applicability recommendation</span>
                      <strong>{statusLabel(evidenceCandidatesQuery.data.applicability_recommendation.status)}</strong>
                      <p>{evidenceCandidatesQuery.data.applicability_recommendation.reason}</p>
                      {canExecute && evidenceCandidatesQuery.data.applicability_recommendation.status !== "UNVERIFIED" ? <button type="button" onClick={() => updateAssessmentDraft({
                        applicability: evidenceCandidatesQuery.data!.applicability_recommendation.status,
                        applicability_reason: evidenceCandidatesQuery.data!.applicability_recommendation.status === "NOT_APPLICABLE"
                          ? evidenceCandidatesQuery.data!.applicability_recommendation.reason
                          : null,
                        applicability_basis: evidenceCandidatesQuery.data!.applicability_recommendation.basis,
                      })}>Use governed basis</button> : null}
                    </article>
                    <article data-status={evidenceCandidatesQuery.data.documentary_recommendation}>
                      <span>Documentary recommendation</span>
                      <strong>{statusLabel(evidenceCandidatesQuery.data.documentary_recommendation)}</strong>
                      <p>This recommendation describes the controlled documentary basis only. It does not decide implementation, field verification or the final audit response.</p>
                      {canExecute ? <button type="button" onClick={() => updateAssessmentDraft({
                        documentary_status: evidenceCandidatesQuery.data!.documentary_recommendation,
                        conflicts: evidenceCandidatesQuery.data!.conflicts,
                      })}>Use documentary recommendation</button> : null}
                    </article>
                    <article data-status={evidenceCandidatesQuery.data.conflicts.length ? "CONFLICT" : "UNVERIFIED"}>
                      <span>Document conflict check</span>
                      <strong>{String(evidenceCandidatesQuery.data.conflicts.length)} {evidenceCandidatesQuery.data.conflicts.length === 1 ? "conflict" : "conflicts"}</strong>
                      <p>{evidenceCandidatesQuery.data.conflicts.length ? "Competing requirements are preserved; no source was silently selected as the winner." : "No deterministic conflict was found in this retrieved set; that does not prove no contradiction exists elsewhere."}</p>
                      {canExecute && evidenceCandidatesQuery.data.conflicts.length ? <button type="button" onClick={() => updateAssessmentDraft({
                        documentary_status: "CONFLICT",
                        conflicts: evidenceCandidatesQuery.data!.conflicts,
                      })}>Preserve conflicts in assessment</button> : null}
                    </article>
                  </div> : null}

                  <div className="qms-live-audit-focus__assessment-grid">
                    <label><span>Applicability</span><select disabled={!canExecute} value={assessment.applicability} onChange={(event) => {
                      const value = event.target.value as ChecklistAssessmentState["applicability"];
                      updateAssessmentDraft({
                        applicability: value,
                        applicability_reason: value === "NOT_APPLICABLE" ? assessment.applicability_reason : null,
                        applicability_basis: value === "NOT_APPLICABLE" ? assessment.applicability_basis : [],
                      });
                    }}><option value="UNVERIFIED">Unverified</option><option value="APPLICABLE">Applicable</option><option value="NOT_APPLICABLE">Not applicable</option></select></label>
                    <label><span>Documentary status</span><select disabled={!canExecute} value={assessment.documentary_status} onChange={(event) => updateAssessmentDraft({ documentary_status: event.target.value as DocumentaryStatus })}>
                      <option value="UNVERIFIED">Unverified</option><option value="DOCUMENTED">Documented</option><option value="PARTIALLY_DOCUMENTED">Partially documented</option><option value="NOT_DOCUMENTED">Not documented</option><option value="NOT_EVIDENCED">Not evidenced</option><option value="CONFLICT">Conflict</option>
                    </select></label>
                    <label><span>Implementation status</span><select disabled={!canExecute} value={assessment.implementation_status} onChange={(event) => updateAssessmentDraft({ implementation_status: event.target.value as ImplementationStatus })}>
                      <option value="UNVERIFIED">Unverified</option><option value="OBJECTIVE_EVIDENCE_AVAILABLE">Objective evidence available</option><option value="VERIFIED">Verified</option><option value="NOT_VERIFIED">Not verified</option><option value="NOT_EVIDENCED">Not evidenced</option>
                    </select></label>
                    <label><span>Field verification</span><select disabled={!canExecute} value={assessment.field_verification_status} onChange={(event) => updateAssessmentDraft({ field_verification_status: event.target.value as FieldVerificationStatus })}>
                      <option value="UNVERIFIED">Unverified</option><option value="FIELD_VERIFICATION_REQUIRED">Field verification required</option><option value="VERIFIED">Verified</option><option value="NOT_VERIFIED">Not verified</option><option value="NOT_APPLICABLE">Not applicable</option>
                    </select></label>
                  </div>

                  {assessment.applicability === "NOT_APPLICABLE" ? <div className="qms-live-audit-focus__na-basis">
                    <strong>N/A basis</strong>
                    <p>{assessment.applicability_reason || "No governed reason has been preserved yet."}</p>
                    <small>{assessment.applicability_basis.length ? String(assessment.applicability_basis.length) + " governed basis record(s) preserved." : "N/A cannot be finalized until a governed basis is preserved."}</small>
                  </div> : null}

                  <div className="qms-live-audit-focus__candidate-list">
                    <header><strong>Current-approved documentary candidates</strong><span>{evidenceCandidates.length}</span></header>
                    {!evidenceCandidates.length && !evidenceCandidatesQuery.isLoading ? <p>No current-approved controlled source was retrieved for this question.</p> : null}
                    {evidenceCandidates.map((candidate) => {
                      const checked = assessment.evidence_ids.includes(candidate.evidence_id);
                      const outsideScope = candidate.applicability.status === "NOT_APPLICABLE";
                      return <article key={candidate.evidence_id} className={checked ? "is-selected" : ""}>
                        <label>
                          <input type="checkbox" checked={checked} disabled={!canExecute || outsideScope} onChange={(event) => toggleDocumentaryCandidate(candidate, event.target.checked)} />
                          <div><strong>{candidate.document_code || candidate.document_title || "Controlled source"}{candidate.heading ? " · " + candidate.heading : ""}</strong><span>Rev {candidate.revision || "—"}{candidate.page_number ? " · page " + candidate.page_number : ""}</span><small>{candidate.evidence_role ? statusLabel(candidate.evidence_role) : "Unclassified evidence role"}{candidate.authority_priority != null ? " · authority " + candidate.authority_priority : ""} · {statusLabel(candidate.applicability.status)}</small></div>
                        </label>
                        {candidate.snippet ? <p>{candidate.snippet}</p> : null}
                        <footer><span>{candidate.retrieval_channels.join(" + ") || "CONTROLLED"}</span>{candidate.reader_url ? <a href={candidate.reader_url} target="_blank" rel="noreferrer">Open source</a> : null}</footer>
                      </article>;
                    })}
                  </div>

                  {evidenceCandidatesQuery.data?.authority_policy && Object.keys(evidenceCandidatesQuery.data.authority_policy).length ? <div className="qms-live-audit-focus__authority-policy">
                    <strong>Evidence precedence for this question</strong>
                    <ol>{Object.entries(evidenceCandidatesQuery.data.authority_policy).sort((left, right) => right[1] - left[1]).map(([role, priority]) => <li key={role}><span>{statusLabel(role)}</span><b>{priority}</b></li>)}</ol>
                    <small>This ranking is context-specific evidence precedence, not a universal legal hierarchy.</small>
                  </div> : null}

                  {evidenceCandidatesQuery.data?.conflicts.length ? <div className="qms-live-audit-focus__document-conflicts">
                    <strong>Competing controlled statements</strong>
                    {evidenceCandidatesQuery.data.conflicts.map((conflict, index) => {
                      const sources = Array.isArray(conflict.sources) ? conflict.sources : [];
                      return <article key={index}>
                        <header><span>{statusLabel(String(conflict.detector || "DOCUMENT_CONFLICT"))}</span><b>{String(conflict.confidence || "REVIEW")}</b></header>
                        {sources.map((source, sourceIndex) => <div key={sourceIndex}><strong>{conflictSourceLabel(source)}</strong>{conflictClause(source) ? <p>{conflictClause(source)}</p> : null}</div>)}
                        <small>Auditor review required. No source is silently selected as the winner.</small>
                      </article>;
                    })}
                  </div> : null}

                  {evidenceCandidatesQuery.data?.limitations.length ? <div className="qms-live-audit-focus__intelligence-limitations">
                    <strong>Verification limits</strong>
                    <ul>{evidenceCandidatesQuery.data.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div> : null}

                  <div className="qms-live-audit-focus__assessment-notes">
                    <label><span>Regulation references</span><input readOnly={!canExecute} value={assessment.regulation_refs.join(", ")} onChange={(event) => updateAssessmentDraft({ regulation_refs: csvValues(event.target.value) })} placeholder="Only references supported by the frozen checklist or selected current source" /></label>
                    <label><span>Procedure / manual references</span><input readOnly={!canExecute} value={assessment.procedure_refs.join(", ")} onChange={(event) => updateAssessmentDraft({ procedure_refs: csvValues(event.target.value) })} placeholder="e.g. MPM 2.5.8" /></label>
                    <label><span>Missing evidence</span><textarea readOnly={!canExecute} rows={2} value={assessment.missing_evidence.join("\n")} onChange={(event) => updateAssessmentDraft({ missing_evidence: lineValues(event.target.value) })} placeholder="One missing evidence item per line" /></label>
                    <label><span>Fieldwork requirements</span><textarea readOnly={!canExecute} rows={2} value={assessment.fieldwork_requirements.join("\n")} onChange={(event) => {
                      const requirements = lineValues(event.target.value);
                      updateAssessmentDraft({
                        fieldwork_requirements: requirements,
                        field_verification_status: requirements.length && assessment.field_verification_status === "UNVERIFIED" ? "FIELD_VERIFICATION_REQUIRED" : assessment.field_verification_status,
                      });
                    }} placeholder="Inspection, observation, interview or sample still required" /></label>
                    <label className="is-wide"><span>Auditor decision / override rationale</span><textarea readOnly={!canExecute} rows={2} value={assessment.human_override_reason || ""} onChange={(event) => updateAssessmentDraft({ human_override_reason: event.target.value || null })} placeholder="Required by local procedure where the final human decision differs from the evidence recommendation." /></label>
                  </div>
                  {assessment.ai_analysis?.conclusion ? <div className="qms-live-audit-focus__ai-analysis"><strong>Structured AI assistance</strong><p>{assessment.ai_analysis.conclusion}</p><small>{assessment.ai_analysis.confidence_basis || "No confidence basis recorded."}</small></div> : null}
                  {canExecute ? <div className="qms-live-audit-focus__assessment-actions">
                    <button type="button" disabled={updateMutation.isPending || findingMutation.isPending || completeMutation.isPending} onClick={saveCurrentAssessment}>
                      {updateMutation.isPending ? "Saving…" : "Save assessment"}
                    </button>
                    <small>Saves the evidence basis and verification state without changing the current checklist outcome.</small>
                  </div> : null}
            </> : null}
              </details>
              </details>
            </>
          ) : !items.length ? <div className="qms-live-audit-focus__empty">
            <strong>No governed checklist is available for fieldwork.</strong>
            <p>Return to Prepare, bind or create the controlled checklist, resolve readiness blockers, and issue preparation before continuing.</p>
            <Link to={auditSessionPath(amoCode, auditKey, "prepare")}>Open Prepare</Link>
          </div> : null}
        </main>
  );

  return (
    <div className="qms-live-audit-focus" role="region" aria-label="Live audit fieldwork workspace">
      <AuditFieldworkHeader title={auditQuery.data.title || auditQuery.data.audit_ref || "Audit"} auditRef={auditQuery.data.audit_ref || auditKey}
        backLink={<Link to={auditSessionPath(amoCode, auditKey, "prepare")}>Preparation</Link>}
        completed={completed} total={items.length} pending={outboxEntries.length + (evidenceOutboxQuery.data?.length || 0)}
        connectivity={connectivity} teamCount={presence.length} readOnly={!canExecute}
        attention={Boolean(outbox.conflicts || outbox.failed || unsavedDraftCount)}
        syncMessage={outbox.conflicts ? `${outbox.conflicts} conflicts need review` : outbox.failed ? `${outbox.failed} changes need attention`
          : unsavedDraftCount ? (journalSaved ? "Drafts saved on device" : "Saving drafts…") : outboxEntries.length ? "Changes awaiting sync"
          : offlinePackReady ? "Checklist saved on device" : "No queued changes"}
        syncActions={<>
          {connectivity === "ONLINE" ? <button type="button" disabled={offlinePackBusy} onClick={() => void downloadOfflinePack()}>{offlinePackBusy ? "Preparing…" : "Download reference files"}</button> : null}
          {outbox.queued + outbox.conflicts + outbox.failed + (evidenceOutboxQuery.data?.length || 0) > 0 && connectivity === "ONLINE" ? <button type="button" disabled={syncBusy} onClick={() => void syncFieldworkNow()}>{syncBusy ? "Syncing…" : "Sync device changes"}</button> : null}
        </>}
        teamDetails={<>
        <div id="audit-fieldwork-release-controls" />
        <aside className="qms-live-audit-focus__summary" aria-label="Fieldwork progress and audit context">
          <section className="qms-live-audit-focus__summary-overview">
            <span>Audit progress</span><strong>{percent != null ? `${percent}%` : "N/A"}</strong>
            <div className="qms-live-audit-focus__progress" aria-hidden="true"><span style={{ width: `${percent ?? 0}%` }} /></div>
            <small>{items.length ? `${completed} of ${items.length} answered` : "No governed checklist items"}</small>
            <div className="qms-live-audit-focus__summary-stats">
              <span><strong>{counts.COMPLIANT}</strong> Compliant</span>
              <span><strong>{counts.NONCOMPLIANT}</strong> NCR</span>
              <span><strong>{findings.filter(finding => finding.level === "LEVEL_4").length}</strong> Observations</span>
              <span><strong>{counts.NOT_APPLICABLE}</strong> N/A</span>
              <span><strong>{notCheckedCount}</strong> N/C (reason recorded)</span>
              <span><strong>{counts.NOT_VERIFIED}</strong> Pending</span>
            </div>
          </section>
          <details className="qms-live-audit-focus__summary-details">
            <summary>Device synchronization <b>{outbox.queued + outbox.conflicts + outbox.failed + (evidenceOutboxQuery.data?.length || 0)}</b></summary>
            <p>{outbox.queued} checklist pending · {outbox.conflicts} conflict · {outbox.failed} failed · {evidenceOutboxQuery.data?.length || 0} evidence pending.</p>
            <small>Device changes are not authoritative until accepted by the server. Conflicts are never silently overwritten.</small>
          </details>
          <details className="qms-live-audit-focus__summary-details">
            <summary><Users size={14} /> Audit team live <b>{auditTeamPresence.length}</b></summary>
            <ul>{auditTeamPresence.slice(0, 8).map((entry) => <li key={entry.id}><strong>{entry.display_name}</strong><small>{entry.role || statusLabel(entry.actor_type)}{entry.route ? ` · ${entry.route}` : ""}</small></li>)}</ul>
          </details>
          <details className="qms-live-audit-focus__summary-details">
            <summary><Eye size={14} /> Auditee viewing <b>{auditeePresence.length}</b></summary>
            <small>{auditeePresence.length ? auditeePresence.map((entry) => entry.display_name).join(", ") : "No auditee guest with progress/presence scope is currently active."}</small>
          </details>
          <details className="qms-live-audit-focus__summary-details">
            <summary><ShieldAlert size={14} /> Auditee release boundary</summary>
            <p>Released-data boundary active. Auditees receive only server-released findings and permitted progress/evidence projections; private checklist notes remain internal.</p>
          </details>
        </aside>
      <AuditWorkspaceDetails pendingChecks={!fieldworkComplete ? completionBlockers.length : 0}>
      <QualityAssistant amoCode={amoCode} auditId={auditId} />
      <details className="qms-live-audit-focus__schedule">
        <summary>Planned window: {auditQuery.data.planned_start?.slice(0, 10) || "Not scheduled"} {auditQuery.data.planned_start_time?.slice(0, 5) || ""} – {auditQuery.data.planned_end?.slice(0, 10) || ""} {auditQuery.data.planned_end_time?.slice(0, 5) || ""} <span>Schedule details <ChevronDown size={13} /></span></summary>
        <p>Entry is controlled by issued preparation and audit readiness. The planned time does not lock this workspace.</p>
      </details>
      {!fieldworkComplete && completionBlockers.length ? <details className="qms-live-audit-focus__closing-checks">
        <summary><ShieldAlert size={15} /> Completion checks · {completionBlockers.length} outstanding check{completionBlockers.length === 1 ? "" : "s"} <ChevronDown size={14} /></summary>
        <ul>{completionBlockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
      </details> : null}

      <ChecklistSourceReview amoCode={amoCode} auditId={auditId}
        hasPendingChanges={outboxEntries.length > 0 || Boolean(evidenceOutboxQuery.data?.length) || unsavedDraftCount > 0}
        onRebuilt={async () => {
          await removeAuditOfflinePack(auditId);
          await queryClient.invalidateQueries({ predicate: (query) => query.queryKey.includes(auditId) });
          navigate(auditSessionPath(amoCode, auditKey, "prepare"));
        }} />

      </AuditWorkspaceDetails>
        </>}
        actions={fieldworkComplete ? <Link className="is-primary" to={auditSessionPath(amoCode, auditKey, "closing")}>Open Closing <ArrowRight size={15} /></Link>
          : <button type="button" className="is-primary" disabled={!canCompleteFieldwork || completeMutation.isPending} title={completionBlockers.join("; ")} onClick={() => {
            const request = { requestedAt: new Date().toISOString(), checks: completionBlockers };
            void journalWrites.current.then(() => saveFieldworkJournal(amoCode, auditId, { notes: noteDrafts, samples: sampleDrafts, assessments: assessmentDrafts, choices: pendingChoices, finding: findingDraft, parkedFindings, acceptedRows, completion: request })).then(() => {
              setCompletionRequest(request);
              setSyncNotice("Completion request saved on this device. Outstanding checks remain available in audit activity.");
            }).catch((error) => setLocalError(error instanceof Error ? error.message : "Completion request could not be saved."));
          }}>{completeMutation.isPending ? "Completing…" : completionRequest ? "Completion requested" : "Complete fieldwork"}<ArrowRight size={15} /></button>} />



      {(externalDraftsQuery.isError && !isTemporaryPortalFailure(externalDraftsQuery.error)) || outboxQuery.isError || evidenceOutboxQuery.isError ? <div className="qms-live-audit-focus__error" role="alert">Completion is paused because external drafts, pending device changes or evidence uploads could not be verified. <button type="button" onClick={() => { void externalDraftsQuery.refetch(); void outboxQuery.refetch(); void evidenceOutboxQuery.refetch(); }}>Retry completion checks</button></div> : null}

      {!canExecute && !fieldworkComplete && journalReady === auditId ? <div className="qms-live-audit-focus__sync-notice" role="status">
        {sessionQuery.data.fieldwork_access?.blocker || "This account is not assigned to the audit team. Sign in as an assigned auditor to record responses and findings."}
        {sessionQuery.data.fieldwork_access?.blocker
          ? <Link to={auditSessionPath(amoCode, auditKey, "prepare")}>Review preparation</Link>
          : <Link to={`${auditSessionPath(amoCode, auditKey, "setup")}#team`}>View audit team</Link>}
      </div> : null}
      {fieldworkComplete ? <div className="qms-live-audit-focus__sync-notice" role="status">Fieldwork is complete. This workspace is read-only; reopen the governed lifecycle before recording further work.</div> : null}
      {localError && !findingDraft ? <div className="qms-live-audit-focus__error" role="alert"><AlertTriangle size={16} /> {localError}</div> : null}
      {Object.keys(parkedFindings).length ? <div className="qms-live-audit-focus__sync-notice qms-live-audit-focus__finding-drafts" aria-label="Saved finding drafts">
        <span>Finding drafts</span>{Object.values(parkedFindings).map(draft => <button type="button" key={draft.item.checklist_item_id} onClick={() => { setLocalError(null); setFindingDraft({ ...draft, inactive: false }); }}>Question {draft.item.checklist_ref || itemNumberById.get(draft.item.checklist_item_id)}</button>)}
      </div> : null}
      {syncNotice ? <div className="qms-live-audit-focus__sync-notice" role="status">{syncNotice}</div> : null}
      {/* Findings are governed audit records, not an internal team-presence
          submenu. Keep their disclosure independently visible and reachable
          after a successful atomic finding/CAR transaction. */}
      <section className="qms-live-audit-focus__sync-notice" aria-label="Fieldwork finding records">
        <details className="qms-live-audit-focus__summary-details" id="audit-occurrence-findings">
          <summary><FileWarning size={14} /> Findings <b>{findings.length}</b></summary>
          {findings.length ? (
            <ul>{findings.slice(0, 6).map((finding) => <li key={finding.id}>
              <strong>{finding.finding_ref || finding.level}{finding.closed_at ? " · Closed" : ""}</strong>
              <small>{finding.description}</small>
            </li>)}</ul>
          ) : <p>No findings have been recorded for this occurrence.</p>}
        </details>
      </section>

      <div className={`qms-live-audit-focus__body${detailOpen && selected ? " is-detail-open" : ""}`}>
        <section id="audit-occurrence-checklist" className="qms-live-audit-focus__matrix" aria-label="Checklist assessment table">
          <AuditChecklistToolbar search={checklistSearch} onSearch={setChecklistSearch} filter={checklistFilter} onFilter={setChecklistFilter}
            visible={visibleItems.length} total={items.length}
            sourceLabel={bindingsQuery.data?.items?.length ? bindingsQuery.data.items.map((binding) => `${binding.template_code} · Rev ${binding.revision_no}`).join(" / ") : "Audit checklist"}
            sections={visibleItems.filter((item, index) => index === 0 || visibleItems[index - 1].section !== item.section).map((item) => ({ id: item.checklist_item_id, title: item.section || "Checklist" }))} />
          <AuditChecklistTable items={visibleItems} numberById={itemNumberById}
            optionsForItem={(item) => {
              const source = sourceContextByItemId.get(item.checklist_item_id);
              return source?.response_options?.length ? source.response_options : fallbackResponseOptions(source?.response_type);
            }}
            valueForItem={(item) => (findingDraft?.item.checklist_item_id === item.checklist_item_id ? findingDraft.responseValue : undefined) || (!parkedFindings[item.checklist_item_id]?.inactive ? parkedFindings[item.checklist_item_id]?.responseValue : undefined) || pendingChoices[item.checklist_item_id]?.value || localAnswers.get(item.checklist_item_id)?.value || item.response_value || item.canonical_response_status || "NOT_VERIFIED"}
            notesForItem={(item) => noteDrafts[item.checklist_item_id] ?? item.auditor_notes ?? ""}
            pendingForItem={(item) => localAnswers.get(item.checklist_item_id) || ((parkedFindings[item.checklist_item_id] && !parkedFindings[item.checklist_item_id].inactive) || findingDraft?.item.checklist_item_id === item.checklist_item_id ? { status: "finding-draft" } : pendingChoices[item.checklist_item_id] ? { status: "draft" } : undefined)}
            expandedId={detailOpen ? selected?.checklist_item_id : undefined} detailsId="audit-question-details" canEdit={canExecute}
            busy={updateMutation.isPending || findingMutation.isPending} onResponse={selectResponse}
            onNotes={(item, value) => setNoteDrafts((current) => ({ ...current, [item.checklist_item_id]: value }))}
            onSaveNotes={(item) => {
              const source = sourceContextByItemId.get(item.checklist_item_id);
              const choices = source?.response_options?.length ? source.response_options : fallbackResponseOptions(source?.response_type);
              const pending = pendingChoices[item.checklist_item_id];
              const currentValue = pending?.value || localAnswers.get(item.checklist_item_id)?.value || item.response_value || item.canonical_response_status;
              const option = choices.find((choice) => choice.value === currentValue) || choices.find((choice) => choice.canonical_status === currentValue);
              if (!option) return;
              const response = option.canonical_status as CanonicalChecklistResponse;
              const auditorNotes = noteDrafts[item.checklist_item_id] ?? item.auditor_notes ?? "";
              const requirementError = responseRequirementError(item, source || null, response, auditorNotes);
              if (requirementError || ((response === "NONCOMPLIANT" || response === "OBSERVATION") && !item.finding_id)) {
                selectResponse(item, option);
                return;
              }
              updateMutation.mutate({ item, response, responseValue: option.value, auditorNotes,
                sampledItemInformation: sampleDrafts[item.checklist_item_id] ?? item.sampled_item_information ?? "",
                assessment: assessmentDrafts[item.checklist_item_id] ?? item.assessment ?? emptyAssessment(),
              });
            }}
            renderDetails={() => questionDetails}
            renderAttachments={(item) => <QuestionEvidenceCapture amoCode={amoCode} auditId={auditId} item={item} disabled={!canExecute}
              pending={(evidenceOutboxQuery.data || []).filter((entry) => entry.checklistItemId === item.checklist_item_id).length} />}
            onOpenDetails={(item) => { const expanded = detailOpen && selected?.checklist_item_id === item.checklist_item_id;
              if (selectItem(item.checklist_item_id)) setDetailOpen(!expanded); }} />

        </section>




      </div>

      {findingDraft ? (
        <div className="qms-live-audit-finding-backdrop" role="presentation">
          <section className="qms-live-audit-finding" role="dialog" aria-modal="true" aria-label="Raise finding">
            <header><div><span>{findingDraft.mode === "NONCOMPLIANT" ? "NON-CONFORMITY" : "OBSERVATION"}</span><h2>Raise finding from checklist</h2></div><button type="button" disabled={findingMutation.isPending} onClick={() => { setParkedFindings(current => ({ ...current, [findingDraft.item.checklist_item_id]: findingDraft })); setFindingDraft(null); setLocalError(null); }} aria-label="Save draft and close finding composer"><X size={18} /></button></header>
            <dl><div><dt>Requirement</dt><dd>{findingDraft.item.requirement_ref || findingDraft.item.checklist_ref || "—"}</dd></div></dl>
            <p>{findingDraft.item.prompt}</p>
            {localError ? <div className="qms-live-audit-focus__error" role="alert">{localError}</div> : null}
            <label><span>Classification</span><select value={findingDraft.level} onChange={(event) => {
              const level = event.target.value as FieldworkFindingLevel | "";
              setLocalError(null);
              setFindingDraft(current => {
                if (!current) return current;
                const mode = level === "LEVEL_4" ? "OBSERVATION" : "NONCOMPLIANT";
                const source = sourceContextByItemId.get(current.item.checklist_item_id);
                const options = source?.response_options?.length ? source.response_options : fallbackResponseOptions(source?.response_type);
                const option = level === "LEVEL_4"
                  ? options.find(candidate => candidate.value === current.item.response_value) || options.find(candidate => candidate.canonical_status === "OBSERVATION")
                  : options.find(candidate => candidate.canonical_status === "NONCOMPLIANT");
                return { ...current, level, mode, responseValue: option?.value || "" };
              });
            }}><option value="">Select finding level</option>{FINDING_LEVELS.map((level) => <option key={level.value} value={level.value}>{level.label}</option>)}</select></label>
            <label><span>Checklist response</span><select value={findingDraft.responseValue} onChange={event => setFindingDraft(current => current ? { ...current, responseValue: event.target.value } : current)}>
              <option value="">Select response</option>{(() => {
                const source = sourceContextByItemId.get(findingDraft.item.checklist_item_id);
                const options = source?.response_options?.length ? source.response_options : fallbackResponseOptions(source?.response_type);
                return options.filter(option => findingDraft.level === "LEVEL_4" || option.canonical_status === "NONCOMPLIANT").map(option => <option key={option.value} value={option.value}>{option.label}</option>);
              })()}
            </select></label>
            <label><span>Finding statement</span><textarea rows={5} value={findingDraft.statement} onChange={(event) => setFindingDraft((current) => current ? { ...current, statement: event.target.value } : current)} /></label>
            <label><span>Objective evidence</span><textarea rows={4} value={findingDraft.objectiveEvidence} onChange={(event) => setFindingDraft((current) => current ? { ...current, objectiveEvidence: event.target.value } : current)} /></label>
            <label><span>Auditor remarks</span><textarea rows={2} value={noteDrafts[findingDraft.item.checklist_item_id] ?? findingDraft.item.auditor_notes ?? ""} onChange={(event) => setNoteDrafts((current) => ({ ...current, [findingDraft.item.checklist_item_id]: event.target.value }))} /></label>
            <footer><button type="button" disabled={findingMutation.isPending} onClick={() => { const id = findingDraft.item.checklist_item_id; setParkedFindings(current => { const next = { ...current }; delete next[id]; return next; }); setFindingDraft(null); setLocalError(null); }}>Discard draft</button><button type="button" disabled={findingMutation.isPending} onClick={() => { setParkedFindings(current => ({ ...current, [findingDraft.item.checklist_item_id]: findingDraft })); setFindingDraft(null); setLocalError(null); }}>Save draft & continue</button><button type="button" className="is-primary" disabled={findingDraft.statement.trim().length < 8 || !findingDraft.level || findingMutation.isPending} onClick={() => findingMutation.mutate(findingDraft)}>{findingMutation.isPending ? "Creating…" : "Create finding"}</button></footer>
          </section>
        </div>
      ) : null}
    </div>
  );
};

export default LiveAuditWorkspace;
