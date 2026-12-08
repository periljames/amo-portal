import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getCachedUser, fetchCurrentUser, cacheCurrentUser } from "../../services/auth";
import { clearApiResponseCache } from "../../services/apiClient";
import { listWorkforceHrPositions } from "../../services/workforceHr";
import { getOrganogram, getApprovalPolicies, getDecisionAuthorities, getAuthorityDelegations,
  getMyDecisionAuthorities, getDelegationRecipients, grantDecisionAuthority, grantAuthorityDelegation,
  revokeAuthorityDelegation, revokeDecisionAuthority, publishApprovalPolicy, inspectEffectiveAccess,
  type ApprovalStage } from "../../services/organisationalAuthority";
import "../../styles/organisational-authority.css";

const localDateTime = () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
};
const label = (value: string) => value.replaceAll("_", " ").replaceAll(".", " · ");
const initialStages = (): ApprovalStage[] => [
  { key: "quality_review", label: "Independent Quality review", capability: "qms.audit.programme.quality_review", routing: "LINE_MANAGER", position_id: null, reviewer_user_ids: [], quorum: 1, independent: true, due_days: 7 },
  { key: "executive_approval", label: "Final executive approval", capability: "qms.audit.programme.approve", routing: "POSITION", position_id: null, reviewer_user_ids: [], quorum: 1, independent: true, due_days: 7 },
];
async function refreshAuthority(queryClient: ReturnType<typeof useQueryClient>) {
  clearApiResponseCache();
  cacheCurrentUser(await fetchCurrentUser());
  await queryClient.invalidateQueries();
}
function Failure({ error }: { error: Error | null }) { return error ? <p role="alert">{error.message}</p> : null; }

export function DelegationPanel() {
  const user = getCachedUser();
  const client = useQueryClient();
  const authorities = useQuery({ queryKey: ["my-authorities", user?.amo_id, user?.id], queryFn: getMyDecisionAuthorities });
  const delegations = useQuery({ queryKey: ["authority-delegations", user?.amo_id, user?.id], queryFn: getAuthorityDelegations });
  const [authorityId, setAuthorityId] = useState("");
  const [recipient, setRecipient] = useState("");
  const [search, setSearch] = useState("");
  const [start, setStart] = useState(localDateTime);
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const recipients = useQuery({ queryKey: ["delegation-recipients", user?.amo_id, user?.id, authorityId, search], queryFn: () => getDelegationRecipients(authorityId, search), enabled: Boolean(authorityId) });
  const save = useMutation({ mutationFn: () => grantAuthorityDelegation({ authority_id: authorityId, recipient_user_id: recipient,
    valid_from: new Date(start).toISOString(), valid_to: new Date(end).toISOString(), reason }), onSuccess: () => refreshAuthority(client) });
  const revoke = useMutation({ mutationFn: (id: string) => revokeAuthorityDelegation(id, reason), onSuccess: () => refreshAuthority(client) });
  return <section className="authority-section"><h3>Temporary delegation</h3><p>Delegate only an authority you hold. The recipient must retain their own eligible appointment and capabilities.</p>
    <Failure error={authorities.error || delegations.error || recipients.error || save.error || revoke.error} />
    <form className="authority-form" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
      <label>Delegable authority<select required value={authorityId} onChange={e => { setAuthorityId(e.target.value); setRecipient(""); }}><option value="">Choose an authority you hold</option>{authorities.data?.items.filter(a => a.delegable && !a.revoked_at).map(a => <option key={a.id} value={a.id}>{label(a.capability)}</option>)}</select></label>
      {((recipients.data?.items.length || 0) > 10 || search) && <label>Find a recipient<input value={search} onChange={e => setSearch(e.target.value)} disabled={!authorityId} /></label>}
      <label>Recipient<select required value={recipient} onChange={e => setRecipient(e.target.value)} disabled={!authorityId}><option value="">Choose a person</option>{recipients.data?.items.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
      <label>Effective from<input required type="datetime-local" value={start} onChange={e => setStart(e.target.value)} /></label><label>Expires<input required type="datetime-local" min={start} value={end} onChange={e => setEnd(e.target.value)} /></label>
      <label className="is-wide">Reason<textarea required minLength={3} value={reason} onChange={e => setReason(e.target.value)} /></label><button disabled={save.isPending || !recipient} type="submit">{save.isPending ? "Saving…" : "Record delegation"}</button>
    </form>{save.isSuccess && <p role="status">Delegation recorded. Live authority is checked again at every decision.</p>}
    <ul className="authority-list">{delegations.data?.items.map(d => <li key={d.id}><span><strong>{d.revoked_at ? "Revoked delegation" : "Temporary delegation"}</strong><small>{new Date(d.valid_from).toLocaleString()} → {new Date(d.valid_to).toLocaleString()}</small><span>{d.reason}</span></span>{!d.revoked_at && <button type="button" disabled={reason.trim().length < 3 || revoke.isPending} onClick={() => revoke.mutate(d.id)}>Revoke with stated reason</button>}</li>)}</ul>
  </section>;
}

export default function AuthorityPanel() {
  const user = getCachedUser();
  const client = useQueryClient();
  const [view, setView] = useState<"policies" | "authorities" | "delegations" | "access">("policies");
  const [stages, setStages] = useState(initialStages);
  const [placementId, setPlacementId] = useState("");
  const [capability, setCapability] = useState("qms.audit.programme.quality_review");
  const [start, setStart] = useState(localDateTime);
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const [delegable, setDelegable] = useState(false);
  const [person, setPerson] = useState("");
  const positions = useQuery({ queryKey: ["authority-positions", user?.amo_id, user?.id], queryFn: () => listWorkforceHrPositions() });
  const organogram = useQuery({ queryKey: ["organogram", user?.amo_id, user?.id], queryFn: () => getOrganogram() });
  const policies = useQuery({ queryKey: ["approval-policies", user?.amo_id, user?.id], queryFn: getApprovalPolicies });
  const authorities = useQuery({ queryKey: ["decision-authorities", user?.amo_id, user?.id], queryFn: getDecisionAuthorities });
  const inspection = useQuery({ queryKey: ["effective-access-inspection", user?.amo_id, user?.id, person], queryFn: () => inspectEffectiveAccess(person), enabled: Boolean(person) && view === "access" });
  const publish = useMutation({ mutationFn: () => publishApprovalPolicy(stages), onSuccess: () => refreshAuthority(client) });
  const grant = useMutation({ mutationFn: () => grantDecisionAuthority({ placement_id: placementId, capability,
    valid_from: new Date(start).toISOString(), valid_to: end ? new Date(end).toISOString() : null,
    delegable, record_type: null, reason }), onSuccess: () => refreshAuthority(client) });
  const revoke = useMutation({ mutationFn: (id: string) => revokeDecisionAuthority(id, reason), onSuccess: () => refreshAuthority(client) });
  function updateStage(index: number, updates: Partial<ApprovalStage>) { setStages(values => values.map((value, i) => i === index ? { ...value, ...updates } : value)); }
  const loadError = positions.error || organogram.error || policies.error || authorities.error;
  if (loadError) return <section className="organisation-panel" role="alert"><h2>Authority controls unavailable</h2><p>{loadError.message}</p><button type="button" onClick={() => { void positions.refetch(); void organogram.refetch(); void policies.refetch(); void authorities.refetch(); }}>Retry authority controls</button></section>;
  if (positions.isPending || organogram.isPending || policies.isPending || authorities.isPending) return <p role="status">Verifying authority controls…</p>;
  return <section className="organisation-panel"><header><div><h2>Authority & approval controls</h2><p>Manage decision authority, review routes and temporary cover.</p></div></header>
    <nav className="authority-toolbar" aria-label="Authority controls">{(["policies", "authorities", "delegations", "access"] as const).map(key => <button type="button" key={key} aria-pressed={view === key} onClick={() => setView(key)}>{key === "access" ? "Effective access" : label(key)}</button>)}</nav>
    <Failure error={positions.error || organogram.error || policies.error || authorities.error} />
    {view === "policies" && <section className="authority-section"><h3>Audit programme approval policy</h3><p>Independent review followed by executive approval. Changes apply to new submissions.</p>
      <form onSubmit={e => { e.preventDefault(); publish.mutate(); }}>{stages.map((stage, index) => <fieldset className="authority-form" key={stage.key}><legend>{index + 1}. {stage.label}</legend>
        <label>Resolve reviewer through<select value={stage.routing} onChange={e => updateStage(index, { routing: e.target.value as ApprovalStage["routing"] })}><option value="LINE_MANAGER">Reporting manager</option><option value="FUNCTIONAL_MANAGER">Functional manager</option><option value="POSITION">Designated position</option><option value="REVIEWER_POOL">Explicit reviewer pool</option></select></label>
        {stage.routing === "POSITION" && <label>Position<select required value={stage.position_id || ""} onChange={e => updateStage(index, { position_id: e.target.value || null })}><option value="">Choose a position</option>{positions.data?.map(p => <option key={p.id} value={p.id}>{p.canonical_title}</option>)}</select></label>}
        {stage.routing === "REVIEWER_POOL" && <><label>Eligible reviewers<select multiple required value={stage.reviewer_user_ids} onChange={e => updateStage(index, { reviewer_user_ids: Array.from(e.target.selectedOptions, option => option.value) })}>{Object.entries(organogram.data?.people || {}).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label><label>Required decisions<input type="number" min="1" max="20" value={stage.quorum} onChange={e => updateStage(index, { quorum: Number(e.target.value) })} /></label></>}
        <label>Decision due within (days)<input required type="number" min="1" max="365" value={stage.due_days} onChange={e => updateStage(index, { due_days: Number(e.target.value) })} /></label>
      </fieldset>)}<Failure error={publish.error} /><button type="submit" disabled={publish.isPending}>Publish a new policy version</button>{publish.isSuccess && <p role="status">Policy version {publish.data.version} published.</p>}</form>
      <ul className="authority-list">{policies.data?.items.map(p => <li key={p.id}><span><strong>{label(p.entity_type)} · version {p.version}</strong><small>Published {new Date(p.published_at).toLocaleString()}</small></span><button type="button" onClick={() => setStages(p.definition.stages.map(stage => ({ ...stage })))}>Use as draft</button></li>)}</ul>
    </section>}
    {view === "authorities" && <section className="authority-section"><h3>Effective decision authorities</h3><form className="authority-form" onSubmit={e => { e.preventDefault(); grant.mutate(); }}>
      <label>Appointment<select required value={placementId} onChange={e => setPlacementId(e.target.value)}><option value="">Choose an effective appointment</option>{organogram.data?.appointments.filter(a => a.position_id).map(a => <option key={a.id} value={a.id}>{organogram.data.people[a.user_id]} — {organogram.data.positions.find(p => p.position_id === a.position_id)?.title}</option>)}</select></label>
      <label>Decision<select value={capability} onChange={e => setCapability(e.target.value)}>{["qms.audit.programme.quality_review", "qms.audit.programme.approve", "qms.car.close", "qms.car.review", "qms.management_review.manage", "qms.authorization.approve", "qms.authorization.review", "qms.document.review", "qms.document.approve", "doc_control.revision.publish", "doc_control.document.approve"].map(code => <option key={code} value={code}>{label(code.replace("qms.", "").replace("doc_control.", "Document "))}</option>)}</select></label>
      <label>Effective from<input required type="datetime-local" value={start} onChange={e => setStart(e.target.value)} /></label><details><summary>{end ? `Expires ${new Date(end).toLocaleDateString()}` : "No expiry · Set an expiry"}</summary><label>Expires<input type="datetime-local" min={start} value={end} onChange={e => setEnd(e.target.value)} /></label></details><label><span><input type="checkbox" checked={delegable} onChange={e => setDelegable(e.target.checked)} /> Temporary delegation permitted</span></label>
      <label className="is-wide">Appointment evidence or reason<textarea required minLength={3} value={reason} onChange={e => setReason(e.target.value)} /></label><Failure error={grant.error || revoke.error} /><button type="submit" disabled={grant.isPending || !placementId}>Record decision authority</button>
    </form>{grant.isSuccess && <p role="status">Authority recorded against the selected appointment.</p>}<ul className="authority-list">{authorities.data?.items.map(a => <li key={a.id}><span><strong>{organogram.data?.people[a.user_id] || "Appointment holder"} · {label(a.capability)}</strong><small>{a.revoked_at ? "Revoked" : `${new Date(a.valid_from).toLocaleString()} → ${a.valid_to ? new Date(a.valid_to).toLocaleString() : "Open ended"}`}</small><span>{a.reason}</span></span>{!a.revoked_at && <button type="button" disabled={reason.trim().length < 3 || revoke.isPending} onClick={() => revoke.mutate(a.id)}>Revoke with stated reason</button>}</li>)}</ul></section>}
    {view === "delegations" && <DelegationPanel />}
    {view === "access" && <section className="authority-section"><h3>Inspect effective access</h3><p>Inspect current grants. Record decisions also check scope and appointment authority.</p><label>Person<select value={person} onChange={e => setPerson(e.target.value)}><option value="">Choose a person</option>{Object.entries(organogram.data?.people || {}).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label><Failure error={inspection.error} />{inspection.isFetching && <p role="status">Evaluating current grants…</p>}<ul className="authority-list">{inspection.data?.capabilities.filter(c => c.capability.startsWith("qms.") || c.capability.startsWith("doc_control.")).map(c => <li key={c.capability}><strong>{label(c.capability)}</strong><span>{c.code === "ADMIN_VIEW" ? "Allowed through active Admin View" : c.allowed ? "Allowed through effective grant" : label(c.code)}</span></li>)}</ul></section>}
  </section>;
}
