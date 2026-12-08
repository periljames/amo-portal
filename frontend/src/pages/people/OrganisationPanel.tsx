import { useMemo, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { getCachedUser } from "../../services/auth";
import { getOrganogram, type Organogram } from "../../services/organisationalAuthority";
import { WorkforceGovernancePanel } from "./components/WorkforceGovernancePanel";
import "../../styles/organisational-authority.css";
import OrganisationSetup from "./OrganisationSetup";

export default function OrganisationPanel({ canManage }: { canManage: boolean }) {
  const user = getCachedUser();
  const [asOf, setAsOf] = useState("");
  const query = useQuery({ queryKey: ["organogram", user?.amo_id, user?.id, asOf], queryFn: () => getOrganogram(asOf), refetchOnWindowFocus: true });
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [editing, setEditing] = useState(false);
  const [editorMode,setEditorMode]=useState<"structure"|"personnel">("structure");
  const [editorTab,setEditorTab]=useState<"org"|"position">("position");
  const [editPosition,setEditPosition]=useState("");
  useEffect(()=>{if(editing)document.getElementById("organisation-editor")?.scrollIntoView({block:"start",behavior:"smooth"});},[editing,editorMode,editorTab,editPosition]);
  const data = query.data;
  const visible = useMemo(() => data?.positions.filter(p => !search || `${p.title} ${p.holder_user_ids.map(id => data.people[id]).join(" ")}`.toLowerCase().includes(search.toLowerCase())) || [], [data, search]);
  const selection = data?.positions.find(p => p.position_id === selected);
  const roots = visible.filter(p => search || !p.reports_to_position_id || !data?.positions.some(parent => parent.position_id === p.reports_to_position_id));
  const visited = new Set<string>();
  const draw = (position: Organogram["positions"][number], trail: Set<string>): React.ReactNode => {
    if (trail.has(position.position_id)) return <li key={position.position_id}>Reporting cycle — resolve this position</li>;
    visited.add(position.position_id);
    const next = new Set([...trail, position.position_id]);
    const children = search ? [] : visible.filter(p => p.reports_to_position_id === position.position_id);
    return <li key={position.position_id}><details open><summary><button type="button" className={selected === position.position_id ? "is-selected" : ""} onClick={() => setSelected(position.position_id)}>
      <strong>{position.title}</strong><span>{position.vacant ? "Vacant position" : position.holder_user_ids.map(id => data?.people[id] || "Appointment holder").join(", ")}</span>
    </button></summary>{children.length > 0 && <ul>{children.map(p => draw(p, next))}</ul>}</details></li>;
  };
  return <section className="organisation-panel">
    <header><div><h2>Organogram</h2></div><button type="button" onClick={() => void query.refetch()}>Refresh structure</button></header>
    <div className="authority-toolbar"><label>Structure on date<input type="date" value={asOf} onChange={event => { setAsOf(event.target.value); setEditing(false); }} /></label><button type="button" onClick={() => setAsOf("")}>Current structure</button></div>
    {query.isError ? <p role="alert">{asOf ? "Retained organisation history is unavailable for this date, or could not be loaded." : "The organisation could not be loaded."} <button type="button" onClick={() => void query.refetch()}>Retry</button></p> : query.isPending ? <p role="status">Loading organisation…</p> : data && <>
      <div className="authority-metrics"><article><strong>{data.positions.length}</strong><span>Active positions</span></article><article><strong>{data.positions.filter(p => p.vacant).length}</strong><span>Vacancies</span></article><article><strong>{data.unresolved_user_ids.length}</strong><span>Reporting issues</span></article><article><strong>{data.appointments.length}</strong><span>Current appointments</span></article></div>
      <div className="authority-toolbar"><label>Search positions or people<input value={search} onChange={e => setSearch(e.target.value)} /></label><button type="button" onClick={() => setZoom(Math.max(.6, zoom - .1))} aria-label="Zoom out organogram">−</button><button type="button" onClick={() => setZoom(1)}>Reset zoom</button><button type="button" onClick={() => setZoom(Math.min(1.5, zoom + .1))} aria-label="Zoom in organogram">+</button>{canManage && !asOf && <><button onClick={()=>{setEditorMode("structure");setEditorTab("position");setEditPosition("");setEditing(true);}}>Add position</button><button onClick={()=>{setEditorMode("structure");setEditorTab("org");setEditPosition("");setEditing(true);}}>Manage units</button>{editing&&<button onClick={()=>setEditing(false)}>Close editor</button>}</>}</div>
      <div id="organisation-editor">{canManage && editing && !asOf && <WorkforceGovernancePanel key={`${editorMode}-${editorTab}-${editPosition}`} canManage={canManage} initialMode={editorMode} initialCatalogue={editorTab} initialPositionId={editPosition} />}</div>
      <div className="organisation-layout"><div className="organogram" aria-label="Current organisational positions"><ul style={{ fontSize: `${zoom}em` }}>{roots.map(p => draw(p, new Set()))}</ul>
        {!visible.length && <p>{search ? 'No matching positions.' : 'No positions yet. Add a position to start.'}</p>}
        {!search && visible.filter(p => !visited.has(p.position_id)).map(p => <button type="button" key={p.position_id} onClick={() => setSelected(p.position_id)}>Unresolved position: {p.title}</button>)}
      </div><aside aria-label="Selected position details"><h3>{selection?.title || "Position details"}</h3>{selection ? <><p>{selection.vacant ? "Vacant" : "Current appointments"}</p>{canManage&&!asOf&&<div className="authority-toolbar"><button onClick={()=>{setEditorMode("structure");setEditorTab("position");setEditPosition(selection.position_id);setEditing(true);}}>Edit position & access</button><button onClick={()=>{setEditorMode("personnel");setEditPosition(selection.position_id);setEditing(true);}}>Assign person</button></div>}{data.appointments.filter(a => a.position_id === selection.position_id).map(a => {
        const relationship = data.relationships.find(r => r.user_id === a.user_id);
        return <article key={a.id}><strong>{data.people[a.user_id] || "Inactive appointment holder"}</strong><p>{data.units.find(u => u.id === a.org_unit_id)?.name} · {a.placement_type.toLowerCase()}</p><p>{a.effective_from} → {a.effective_to || "Open ended"}</p><p>Reports to: {relationship?.manager_user_id ? data.people[relationship.manager_user_id] : relationship?.code.replaceAll("_", " ").toLowerCase()}</p></article>;
      })}</> : <p>Select a position to edit it or assign someone.</p>}</aside></div>
      {data.unresolved_user_ids.length > 0 && <details className="authority-issues"><summary>Resolve {data.unresolved_user_ids.length} reporting issue(s)</summary><ul>{data.unresolved_user_ids.map(id => <li key={id}><strong>{data.people[id]}</strong> — {(data.relationships.find(r => r.user_id === id)?.code || "Appointment missing").replaceAll("_", " ").toLowerCase()}</li>)}</ul></details>}
      <p className="authority-note">{data.topology_basis === "HISTORICAL" ? "Retained historical topology" : "Current topology"} as of {data.as_of}.</p>
      {canManage && !asOf && data.positions.length === 0 && data.units.length === 0 && <OrganisationSetup />}
    </>}

  </section>;
}
