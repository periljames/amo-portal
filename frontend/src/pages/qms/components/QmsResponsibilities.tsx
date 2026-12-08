import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { getCachedUser } from "../../../services/auth";
import { getWorkspaceContext } from "../../../services/organisationalAuthority";
import { apiRequest, qualityPath } from "../../../services/apiClient";
import { qmsModulePath } from "../routes/qmsRouteRegistry";
import { DelegationPanel } from "../../people/AuthorityPanel";
import "../../../styles/organisational-authority.css";

export default function QmsResponsibilities({ amoCode }: { amoCode: string }) {
  const user = getCachedUser();
  const query = useQuery({ queryKey: ["qms-authority-workspace", amoCode, user?.id], queryFn: () => getWorkspaceContext(amoCode), staleTime: 0, refetchOnWindowFocus: true });
  const [requested, setRequested] = useState("personal");
  const context = query.data;
  const workspace = context?.workspaces.includes(requested as "personal" | "manager" | "executive") ? requested : "personal";
  const workView = workspace === "personal" ? "assigned-to-me" : "approvals";
  const work = useQuery({ queryKey: ["qms-work-inbox", amoCode, user?.id, workView, "workspace-preview"],
    queryFn: () => apiRequest<{ items: Array<{ id: string; title: string; route: string; source_label: string; due_date: string | null; next_action: string }>; total: number }>(
      qualityPath(amoCode, `/work-inbox/${workView}`), { cacheTtlMs: 0, persistCache: false, offline: { cache: false, allowStaleFallback: false } }),
    enabled: !!context, staleTime: 0, refetchOnWindowFocus: true });
  const root = `/maintenance/${encodeURIComponent(amoCode)}/quality`;
  return <section className="organisation-panel" aria-label="My Quality responsibilities"><header><div><h2>My responsibilities</h2><p>Current appointments and assigned decisions determine this workspace.</p></div><button type="button" onClick={() => void query.refetch()}>Refresh responsibilities</button></header>
    {query.isPending && <p role="status">Resolving current appointments…</p>}
    {query.isError && <p role="alert">Responsibilities could not be verified. <button type="button" onClick={() => void query.refetch()}>Retry</button></p>}
    {context && <><nav className="authority-toolbar" aria-label="Appointment workspaces">{context.workspaces.map(view => <button type="button" key={view} aria-pressed={workspace === view} onClick={() => setRequested(view)}>{view === "personal" ? "My operations" : view === "manager" ? "Team & decisions" : "Executive oversight"}</button>)}</nav>
      <div className="authority-metrics"><article><strong>{context.pending_decisions}</strong><Link to={`${root}/inbox/approvals`}>Assigned decisions</Link></article><article><strong>{context.awaiting_approval}</strong><span>My submissions awaiting approval</span></article><article><strong>{context.appointments.length}</strong><span>Effective appointments</span></article>{workspace !== "personal" && <article><strong>{context.team.length}</strong><span>Direct reporting team</span></article>}</div>
      <ul className="authority-list">{context.appointments.map(a => <li key={a.id}><strong>{a.title}</strong><span>{a.effective_from} → {a.effective_to || "Open ended"}</span></li>)}</ul>
      <nav className="authority-toolbar" aria-label="Responsibility actions">
        <Link to={`${root}/inbox/${workView}`}>{workspace === "personal" ? "Open my assigned work" : "Open my assigned decisions"}</Link>
        {context.capability_codes.includes("qms.audit.view") && <Link to={`${root}/audits/program`}>{context.capability_codes.includes("qms.audit.manage") ? "Prepare audit programme" : "Review audit programme"}</Link>}
        {workspace !== "personal" && context.capability_codes.includes("qms.reports.view") && <Link to={qmsModulePath(amoCode, "reports")}>Quality performance</Link>}
        {workspace !== "personal" && context.capability_codes.includes("qms.people.view") && <Link to={`${root}/people`}>Personnel readiness</Link>}
      </nav>
      <h3>{workspace === "personal" ? "My next work" : "My next decisions"}</h3>
      {work.isPending ? <p role="status">Loading current assignments…</p> : work.isError ? <p role="alert">Current assignments could not be loaded. <button type="button" onClick={() => void work.refetch()}>Retry</button></p> : work.data?.items.length ? <ul className="authority-list">{work.data.items.slice(0, 5).map(item => <li key={item.id}><div><Link to={item.route}>{item.title}</Link><p>{item.source_label} · {item.next_action}</p></div><span>{item.due_date ? `Due ${item.due_date.slice(0, 10)}` : "No deadline"}</span></li>)}</ul> : <p>No current assignments require your action.</p>}
      {workspace === "personal" && <p>Prepare assigned work, submit controlled decisions for review and track the responsible reviewer in the source record.</p>}
      {workspace !== "personal" && <><h3>Reporting team</h3>{context.team.length ? <ul className="authority-list">{context.team.map(person => <li key={person.user_id}>{person.name}</li>)}</ul> : <p>No direct reports resolve from the current organisation.</p>}<details><summary>Temporary decision coverage</summary><DelegationPanel /></details></>}
      {workspace === "executive" && <p>Assigned executive decisions remain subject to independent Quality review and the source record's publication controls.</p>}
    </>}
  </section>;
}
