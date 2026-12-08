import {Link} from "react-router-dom";

import {getCachedUser} from "../../services/auth";

import InlineLoading from "../../components/shared/InlineLoading";

import { useEffect, useMemo, useState } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {

  BadgeCheck,

  ChevronRight,

  CopyPlus,

  Network,

  Save,

  ShieldCheck,

  SlidersHorizontal,

} from "lucide-react";



import {

  createTenantAccessProfile,

  getTenantAccessFramework,

  initializeTenantAccessFramework,

  updateTenantAccessProfile,

  type ModuleAccessLevel,

  type TenantAccessProfile,

} from "../../services/accessProfiles";

import type { AccountRole } from "../../services/auth";

import "./access-roles-panel.css";



type View = "hierarchy" | "matrix";

type Draft = {

  id: string;

  code: string;

  display_name: string;

  base_role_key: AccountRole;

  category: string;

  reports_to_role_code: string;

  description: string;

  is_active: boolean;

  is_regulated: boolean;

  is_system: boolean;

  version: number;

  module_permissions: Record<string, ModuleAccessLevel>;

};



function toDraft(profile: TenantAccessProfile): Draft {

  return {

    id: profile.id,

    code: profile.code,

    display_name: profile.display_name,

    base_role_key: profile.base_role_key,

    category: profile.category,

    reports_to_role_code: profile.reports_to_role_code || "",

    description: profile.description || "",

    is_active: profile.is_active,

    is_regulated: profile.is_regulated,

    is_system: profile.is_system,

    version: profile.version,

    module_permissions: { ...profile.module_permissions },

  };

}



function permissionLabel(value?: ModuleAccessLevel): string {

  return value === "manage" ? "Manage" : value === "view" ? "View" : "None";

}



function RoleNode({

  role,

  childrenByParent,

  seen,

  onSelect,

}: {

  role: TenantAccessProfile;

  childrenByParent: Map<string, TenantAccessProfile[]>;

  seen: Set<string>;

  onSelect: (profile: TenantAccessProfile) => void;

}) {

  if (seen.has(role.code)) return null;

  const branchSeen = new Set(seen).add(role.code);

  const children = childrenByParent.get(role.code) || [];

  return <li>

    <button type="button" className="access-role-node" onClick={() => onSelect(role)}>

      <span className={`access-role-node__status${role.is_active ? "" : " is-inactive"}`} />

      <span><strong>{role.display_name}</strong><small>{role.code} · {role.base_role_key.replaceAll("_", " ")}</small></span>

      {role.is_regulated ? <ShieldCheck size={15} aria-label="Protected prescribed role" /> : <ChevronRight size={15} />}

    </button>

    {children.length ? <ul>{children.map((child) => <RoleNode key={child.id} role={child} childrenByParent={childrenByParent} seen={branchSeen} onSelect={onSelect} />)}</ul> : null}

  </li>;

}



export default function AccessRolesPanel({ amoId }: { amoId?: string | null }) {

  const client = useQueryClient();

  const [view, setView] = useState<View>("matrix");

  const [selectedId, setSelectedId] = useState("");

  const [draft, setDraft] = useState<Draft | null>(null);

  const [feedback, setFeedback] = useState("");

  const [search, setSearch] = useState("");



  const framework = useQuery({

    queryKey: ["accounts", "access-framework", amoId],

    queryFn: () => getTenantAccessFramework(amoId),

    staleTime: 30_000,

  });

  const profiles = framework.data?.profiles || [];

  const modules = framework.data?.modules || [];

  const selected = profiles.find((profile) => profile.id === selectedId) || null;



  useEffect(() => {

    if (selected) setDraft(toDraft(selected));

  }, [selected]);



  useEffect(()=>{if(draft)document.getElementById("access-role-editor")?.scrollIntoView({block:"nearest",behavior:"smooth"});},[!!draft,selectedId]);

  const initialize = useMutation({

    mutationFn: () => initializeTenantAccessFramework(amoId),

    onSuccess: async (result) => {

      setFeedback(`Framework ready: ${result.created} roles created, ${result.assigned} users aligned.`);

      await client.invalidateQueries({ queryKey: ["accounts", "access-framework"] });

      await client.invalidateQueries({ queryKey: ["admin-user-directory"] });

    },

    onError: (error: Error) => setFeedback(error.message),

  });



  const save = useMutation({

    mutationFn: async () => {

      if (!draft) throw new Error("Select a role first.");

      if (draft.id) {

        return updateTenantAccessProfile(draft.id, {

          expected_version: draft.version,

          display_name: draft.display_name,

          base_role_key: draft.base_role_key,

          category: draft.category,

          reports_to_role_code: draft.reports_to_role_code || null,

          description: draft.description || null,

          module_permissions: draft.module_permissions,

          is_active: draft.is_active,

        }, amoId);

      }

      return createTenantAccessProfile({

        code: draft.code,

        display_name: draft.display_name,

        base_role_key: draft.base_role_key,

        category: draft.category,

        reports_to_role_code: draft.reports_to_role_code || null,

        description: draft.description || null,

        module_permissions: draft.module_permissions,

      }, amoId);

    },

    onSuccess: async (profile) => {

      setFeedback(`Saved ${profile.display_name}.`);

      setSelectedId(profile.id);

      await client.invalidateQueries({ queryKey: ["accounts", "access-framework"] });

    },

    onError: (error: Error) => setFeedback(error.message),

  });



  const childrenByParent = useMemo(() => {

    const result = new Map<string, TenantAccessProfile[]>();

    for (const profile of profiles.filter((item) => item.reports_to_role_code)) {

      const key = profile.reports_to_role_code!;

      result.set(key, [...(result.get(key) || []), profile]);

    }

    for (const children of result.values()) children.sort((a, b) => a.display_name.localeCompare(b.display_name));

    return result;

  }, [profiles]);

  const knownCodes = useMemo(() => new Set(profiles.map((profile) => profile.code)), [profiles]);

  const roots = useMemo(

    () => profiles.filter((profile) => !profile.reports_to_role_code || !knownCodes.has(profile.reports_to_role_code)),

    [knownCodes, profiles],

  );

  const filteredProfiles = useMemo(() => {

    const term = search.trim().toLowerCase();

    if (!term) return profiles;

    return profiles.filter((profile) => `${profile.display_name} ${profile.code} ${profile.category} ${profile.base_role_key}`.toLowerCase().includes(term));

  }, [profiles, search]);

  const baseRoleOptions = useMemo(

    () => Array.from(new Set(

      profiles

        .filter((profile) => !profile.is_regulated && !["SUPERUSER", "AMO_ADMIN"].includes(profile.base_role_key))

        .map((profile) => profile.base_role_key),

    )).sort(),

    [profiles],

  );



  const beginClone = (profile: TenantAccessProfile) => {

    setSelectedId("");

    setDraft({

      ...toDraft(profile),

      id: "",

      code: `CUSTOM_${profile.code}`,

      display_name: `${profile.display_name} — Custom`,

      is_regulated: false,

      is_system: false,

      version: 1,

    });

  };



  if (framework.isPending) return <section className="access-roles-panel"><p><InlineLoading label={"Loading role framework…"}/></p></section>;

  if (framework.isError) return <section className="access-roles-panel"><div className="access-roles-panel__feedback is-error">{(framework.error as Error).message}</div></section>;



  if (!framework.data?.initialized) {

    return <section className="access-roles-panel access-roles-panel--empty">

      <Network size={34} />

      <h2>Set up roles</h2>

      <p>Create the standard roles, then adjust access for your organisation.</p>

      <button type="button" className="aum2-button aum2-button--primary" disabled={initialize.isPending} onClick={() => initialize.mutate()}>

        {initialize.isPending ? "Applying…" : "Create standard roles"}

      </button>

      {feedback ? <div className="access-roles-panel__feedback">{feedback}</div> : null}

    </section>;

  }



  return <section className="access-roles-panel">

    <header className="access-roles-panel__header">

      <div><h2>Roles & app access</h2><Link to={`/maintenance/${getCachedUser()?.amo_slug||getCachedUser()?.amo_code||""}/people/organisation`}>Edit organogram</Link></div>

      <div className="access-roles-panel__header-actions">

        <button type="button" onClick={()=>{setSelectedId("");setDraft({id:"",code:"",display_name:"",base_role_key:"USER" as AccountRole,category:"CUSTOM",reports_to_role_code:"",description:"",is_active:true,is_regulated:false,is_system:false,version:1,module_permissions:{}});}}>Add role</button>

        <button type="button" onClick={() => initialize.mutate()} disabled={initialize.isPending}><BadgeCheck size={16} /> {framework.data?.missing_standard_role_count?`Add ${framework.data.missing_standard_role_count} standard roles`:"Update standard roles"}</button>

        <button

          type="button"

          onClick={() => selected && beginClone(selected)}

          disabled={!selected || selected.is_regulated}

          title={selected?.is_regulated ? "Prescribed management profiles cannot be cloned" : "Create a tenant-specific access profile from this profile"}

        ><CopyPlus size={16} /> Clone profile</button>

      </div>

    </header>



    <nav className="access-roles-panel__views" aria-label="Access profile views">

      <button type="button" className={view === "hierarchy" ? "is-active" : ""} onClick={() => setView("hierarchy")}><Network size={16} /> Role families</button>

      <button type="button" className={view === "matrix" ? "is-active" : ""} onClick={() => setView("matrix")}><SlidersHorizontal size={16} /> App access</button>

    </nav>



    <div className="access-roles-panel__workspace">

      <div className="access-roles-panel__canvas">

        {view === "hierarchy" ? <>

          <div className="access-roles-panel__search"><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter role, code or function" /></div>

          {search ? <div className="access-roles-panel__results">{filteredProfiles.map((profile) => <button type="button" key={profile.id} onClick={() => setSelectedId(profile.id)}><strong>{profile.display_name}</strong><span>{profile.category} · reports to {profile.reports_to_role_code || "root / tenant-defined"}</span></button>)}</div>

            : <ul className="access-role-tree">{roots.map((profile) => <RoleNode key={profile.id} role={profile} childrenByParent={childrenByParent} seen={new Set()} onSelect={(item) => setSelectedId(item.id)} />)}</ul>}

        </> : <div className="access-role-matrix">

          <div className="access-role-matrix__head"><span>Role</span>{modules.map((module) => <span key={module.code} title={module.description}>{module.label}</span>)}</div>

          {filteredProfiles.map((profile) => <div className="access-role-matrix__row" key={profile.id}>

            <button type="button" onClick={() => setSelectedId(profile.id)}><strong>{profile.display_name}</strong><small>{profile.base_role_key.replaceAll("_", " ")}</small></button>

            {modules.map((module) => <span key={module.code} className={`is-${profile.module_permissions[module.code] || "none"}`}>{permissionLabel(profile.module_permissions[module.code])}</span>)}

          </div>)}

        </div>}

      </div>



      {draft ? <aside id="access-role-editor" className="access-role-editor">

        <header><div><span>{draft.is_regulated ? "Prescribed profile" : draft.is_system ? "Framework profile" : "Custom profile"}</span><h3>{draft.id ? "Edit access profile" : "Create cloned profile"}</h3></div>{draft.id && selected ? <small>{selected.assigned_user_count} users</small> : null}</header>

        {draft.is_regulated ? <div className="access-role-editor__lock"><ShieldCheck size={16} /> The prescribed title, persona and reporting identity are protected.</div> : null}

        <label><span>Role code</span><input value={draft.code} disabled={Boolean(draft.id)} onChange={(event) => setDraft({ ...draft, code: event.target.value.toUpperCase().replace(/[^A-Z0-9]+/g, "_") })} /></label>

        <label><span>Role name</span><input value={draft.display_name} disabled={draft.is_regulated} onChange={(event) => setDraft({ ...draft, display_name: event.target.value })} /></label>

        <label><span>Role type</span><select value={draft.base_role_key} disabled={Boolean(draft.id)} onChange={(event) => setDraft({ ...draft, base_role_key: event.target.value as AccountRole })}>{baseRoleOptions.map((role) => <option key={role} value={role}>{role.replaceAll("_", " ")}</option>)}</select><small>Set when the role is created.</small></label>

        <label><span>Department / function</span><input value={draft.category} disabled={draft.is_regulated} onChange={(event) => setDraft({ ...draft, category: event.target.value })} /></label>

        <label><span>Parent role</span><select value={draft.reports_to_role_code} disabled={draft.is_regulated} onChange={(event) => setDraft({ ...draft, reports_to_role_code: event.target.value })}><option value="">No parent role</option>{profiles.filter((profile) => profile.is_active && profile.code !== draft.code).map((profile) => <option key={profile.code} value={profile.code}>{profile.display_name}</option>)}</select></label>

        <label><span>Description</span><textarea rows={4} value={draft.description} disabled={draft.is_regulated} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>

        <div className="access-role-editor__modules"><span>App access</span>{modules.map(module=><label key={module.code}><span>{module.label}</span><select aria-label={`${module.label} access`} disabled={draft.is_regulated} value={draft.module_permissions[module.code]||"none"} onChange={event=>{const updated={...draft.module_permissions};if(event.target.value==="none")delete updated[module.code];else updated[module.code]=event.target.value as ModuleAccessLevel;setDraft({...draft,module_permissions:updated});}}><option value="none">No access</option><option value="view">View</option><option value="manage">Work & manage</option></select></label>)}</div>

        {selected?.capability_codes&&<details><summary>Saved workflow permissions ({selected.capability_codes.length})</summary><ul className="access-capability-list">{selected.capability_codes.filter(code=>!code.startsWith("portal.")).map(code=><li key={code}>{code.replaceAll("_"," ").replaceAll("."," · ")}</li>)}</ul></details>}

        {!draft.is_regulated ? <label className="access-role-editor__active"><input type="checkbox" checked={draft.is_active} onChange={(event) => setDraft({ ...draft, is_active: event.target.checked })} /><span>Active and assignable</span></label> : null}

        <button type="button" className="aum2-button aum2-button--primary access-role-editor__save" disabled={draft.is_regulated || save.isPending || !draft.code.trim() || !draft.display_name.trim()} onClick={() => save.mutate()}><Save size={16} /> {draft.is_regulated ? "Protected profile" : save.isPending ? "Saving…" : "Save profile"}</button>

      </aside> : <aside className="access-role-editor access-role-editor--blank"><Network size={28} /><p>Select a role to edit its app access.</p></aside>}

    </div>

    {feedback ? <div className="access-roles-panel__feedback" role="status">{feedback}</div> : null}

  </section>;

}

