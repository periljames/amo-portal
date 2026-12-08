import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { getCachedUser } from "../../services/auth";
import { listWorkforceHrOrgUnits, listWorkforceHrPositions } from "../../services/workforceHr";
import { listBaseStations } from "../../services/foundations";
import { getOrganogram } from "../../services/organisationalAuthority";
import type { AdminUserCreatePayload } from "../../services/adminUsers";

type Appointment = NonNullable<AdminUserCreatePayload["initial_appointment"]>;
export default function EmployeeAppointment({ value, onChange, disabled, departmentId, onProfileResolved, onDepartmentResolved }: {
  value: Appointment | undefined; onChange: (value: Appointment | undefined) => void; disabled: boolean;
  departmentId: string;
  onProfileResolved: (profileId: string, title: string) => void;
  onDepartmentResolved: (departmentId: string) => void;
}) {
  const user = getCachedUser();
  const scope = [user?.amo_id, user?.id];
  const units = useQuery({ queryKey: ["onboarding-units", ...scope], queryFn: () => listWorkforceHrOrgUnits(false), enabled: !!value });
  const positions = useQuery({ queryKey: ["onboarding-positions", ...scope], queryFn: () => listWorkforceHrPositions(false), enabled: !!value });
  const bases = useQuery({ queryKey: ["onboarding-bases", ...scope], queryFn: () => listBaseStations(), enabled: !!value });
  const tree = useQuery({ queryKey: ["organogram", ...scope], queryFn: () => getOrganogram(), enabled: !!value });
  const selected = tree.data?.positions.find(position => position.position_id === value?.position_id);
  const parent = tree.data?.positions.find(position => position.position_id === selected?.reports_to_position_id);
  useEffect(() => {
    if (!value || value.org_unit_id || !units.data) return;
    const matches = units.data.filter(unit => unit.is_active && unit.legacy_department_id === departmentId);
    const active = units.data.filter(unit => unit.is_active);
    const unit = matches.length === 1 ? matches[0] : active.length === 1 ? active[0] : undefined;
    if (unit) {
      onChange({ ...value, org_unit_id: unit.id });
      if (unit.legacy_department_id) onDepartmentResolved(unit.legacy_department_id);
    }
  }, [value, units.data, departmentId, onChange, onDepartmentResolved]);
  const set = (key: keyof Appointment, next: string) => value && onChange({ ...value, [key]: next });
  return <fieldset className="form-row--span-2" disabled={disabled}><legend>Organisation appointment</legend>
    <label className="admin-checkbox-row"><input type="checkbox" checked={!!value} onChange={event => {
      const today = new Date(); today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
      onChange(event.target.checked ? { org_unit_id: "", position_id: "", effective_from: today.toISOString().slice(0, 10) } : undefined);
    }} />Assign this employee's initial position</label>
    {value && <div className="admin-form-grid">
      {(units.isError || positions.isError || bases.isError || tree.isError) && <p role="alert">The organisation could not be verified. Refresh before assigning an appointment.</p>}
      <label className="form-row">Organisation unit<select required value={value.org_unit_id} onChange={event => {
        set("org_unit_id", event.target.value);
        onDepartmentResolved(units.data?.find(unit => unit.id === event.target.value)?.legacy_department_id || "");
      }}><option value="">Select a unit</option>{units.data?.filter(unit => unit.is_active).map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</select></label>
      <label className="form-row">Position<select required value={value.position_id} onChange={event => {
        set("position_id", event.target.value);
        const position = positions.data?.find(position => position.id === event.target.value);
        if (position?.access_profile_id) onProfileResolved(position.access_profile_id, position.canonical_title);
      }}><option value="">Select a position</option>{positions.data?.filter(position => position.is_active && position.access_profile_id).map(position => <option key={position.id} value={position.id}>{position.canonical_title}</option>)}</select></label>
      {bases.data?.some(base => base.is_active) && <label className="form-row">Operating base<select value={value.base_station_id || ""} onChange={event => set("base_station_id", event.target.value)}><option value="">No base restriction</option>{bases.data.filter(base => base.is_active).map(base => <option key={base.id} value={base.id}>{base.code} · {base.name}</option>)}</select></label>}
      <details className="form-row--span-2"><summary>Starts {value.effective_from} · Change date</summary><label className="form-row">Effective from<input required type="date" value={value.effective_from} onChange={event => set("effective_from", event.target.value)} /></label></details>
      {selected && <p className="form-row--span-2">Reports to {parent ? `${parent.title} · ${parent.holder_user_ids.length} current holder${parent.holder_user_ids.length === 1 ? "" : "s"}` : "root position"}.</p>}
    </div>}
  </fieldset>;
}
