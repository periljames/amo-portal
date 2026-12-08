import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getCachedUser } from "../../services/auth";
import { listWorkforceHrPositionAccessProfiles } from "../../services/workforceHr";
import { getOrganisationTemplates, applyOrganisationSetup, type OrganisationSetup as Draft } from "../../services/organisationalAuthority";
import { portalErrorMessage } from "../../services/portalError";

export default function OrganisationSetup() {
  const user = getCachedUser();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [template, setTemplate] = useState("");
  const templates = useQuery({ queryKey: ["organisation-templates", user?.amo_id, user?.id], queryFn: getOrganisationTemplates });
  const profiles = useQuery({ queryKey: ["organisation-profile-options", user?.amo_id, user?.id], queryFn: listWorkforceHrPositionAccessProfiles });
  const apply = useMutation({ mutationFn: () => applyOrganisationSetup(draft!), onSuccess: async () => {
    setDraft(null);
    await client.invalidateQueries();
  } });
  return <details className="authority-section"><summary>Start from a suggested organisation</summary>
    <p>Review names, reporting lines and access profiles before applying. This creates vacant positions and an approval policy. Appoint qualified personnel separately.</p>
    {(templates.isError || profiles.isError) && <p role="alert">Setup options could not be loaded. <button type="button" onClick={() => { void templates.refetch(); void profiles.refetch(); }}>Retry</button></p>}
    <label>Starting structure<select value={template} onChange={event => {
      setTemplate(event.target.value);
      const selected = templates.data?.items.find(item => item.code === event.target.value);
      setDraft(selected ? structuredClone(selected.draft) : null);
    }}><option value="">Choose a starting structure</option>{templates.data?.items.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}</select></label>
    {draft && <form className="authority-form" onSubmit={event => { event.preventDefault(); apply.mutate(); }}>
      {draft.units.map((unit, index) => <label key={unit.key}>Unit name<input required value={unit.value.name} onChange={event => setDraft({ ...draft, units: draft.units.map((row, i) => i === index ? { ...row, value: { ...row.value, name: event.target.value } } : row) })} /></label>)}
      {draft.positions.map((position, index) => <fieldset key={position.key}><legend>{position.value.canonical_title}</legend>
        <label>Position title<input required value={position.value.canonical_title} onChange={event => setDraft({ ...draft, positions: draft.positions.map((row, i) => i === index ? { ...row, value: { ...row.value, canonical_title: event.target.value } } : row) })} /></label>
        <label>Reports to<select value={position.parent_key || ""} onChange={event => setDraft({ ...draft, positions: draft.positions.map((row, i) => i === index ? { ...row, parent_key: event.target.value || null } : row) })}><option value="">No parent position</option>{draft.positions.filter(row => row.key !== position.key).map(row => <option key={row.key} value={row.key}>{row.value.canonical_title}</option>)}</select></label>
        <label>Portal access profile<select required value={position.value.access_profile_id || ""} onChange={event => setDraft({ ...draft, positions: draft.positions.map((row, i) => i === index ? { ...row, value: { ...row.value, access_profile_id: event.target.value } } : row) })}><option value="">Choose an existing profile</option>{profiles.data?.filter(profile => !profile.is_regulated).map(profile => <option key={profile.id} value={profile.id}>{profile.display_name}</option>)}</select></label>
      </fieldset>)}
      {apply.isError && <p role="alert">{portalErrorMessage(apply.error, "The organisation draft could not be applied.")}</p>}
      <button type="submit" disabled={apply.isPending}>Apply reviewed starting structure</button>
    </form>}{apply.isSuccess && <p role="status">Starting structure created. Configure and appoint each position in the structure editor.</p>}
  </details>;
}
