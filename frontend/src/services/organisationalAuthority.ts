import { apiGet, apiPost } from "./crs";
import { apiRequest, qualityPath } from "./apiClient";

export type Organogram = {
  as_of: string; topology_basis: "CURRENT" | "HISTORICAL";
  people: Record<string, string>;
  units: Array<{ id: string; name: string; parent_id: string | null; unit_type: string }>;
  positions: Array<{ position_id: string; title: string; reports_to_position_id: string | null; holder_user_ids: string[]; vacant: boolean }>;
  appointments: Array<{ id: string; user_id: string; position_id: string | null; org_unit_id: string; base_station_id: string | null; placement_type: string; effective_from: string; effective_to: string | null }>;
  relationships: Array<{ user_id: string; code: string; manager_user_id: string | null; reporting_chain: string[]; chain_status: string; functional_manager_user_id: string | null; functional_status: string }>;
  unresolved_user_ids: string[];
};
export type DecisionAuthority = {
  id: string; user_id: string; placement_id: string; capability: string;
  valid_from: string; valid_to: string | null; delegable: boolean; record_type: string | null;
  reason: string; revoked_at: string | null;
};
export type AuthorityDelegation = {
  id: string; authority_id: string; recipient_user_id: string; valid_from: string;
  valid_to: string; reason: string; revoked_at: string | null;
};
export type ApprovalStage = {
  key: string; label: string; capability: string;
  routing: "LINE_MANAGER" | "FUNCTIONAL_MANAGER" | "POSITION" | "REVIEWER_POOL";
  position_id: string | null; reviewer_user_ids: string[]; quorum: number; independent: boolean; due_days: number;
};
export type ApprovalPolicy = { id: string; entity_type: string; version: number; definition: { stages: ApprovalStage[] }; published_at: string };
export type WorkspaceContext = {
  user_id: string; workspaces: Array<"personal" | "manager" | "executive">;
  capability_codes: string[]; pending_decisions: number; awaiting_approval: number;
  manager: { user_id: string | null; status: string };
  appointments: Array<{ id: string; title: string; effective_from: string; effective_to: string | null; base_station_id: string | null }>;
  team: Array<{ user_id: string; name: string }>;
};

const fresh = { cache: "no-store" as const, offline: { cache: false, allowStaleFallback: false } };
export type OrganisationSetup = {
  units: Array<{ key: string; parent_key: string | null; value: { code: string; name: string; unit_type: string } }>;
  positions: Array<{ key: string; parent_key: string | null; value: { code: string; canonical_title: string; management_level: string; access_profile_id: string | null; is_supervisory: boolean } }>;
  quality_position_key: string; executive_position_key: string;
};
export const getOrganisationTemplates = () => apiGet<{ items: Array<{ code: string; label: string; draft: OrganisationSetup }> }>("/workforce/hr/organisation-templates", fresh);
export const applyOrganisationSetup = (draft: OrganisationSetup) => apiPost("/workforce/hr/organisation-setup", draft);
export const getOrganogram = (onDate?: string) => apiGet<Organogram>(`/workforce/hr/organogram${onDate ? `?on_date=${encodeURIComponent(onDate)}` : ""}`, fresh);
export const getDecisionAuthorities = () => apiGet<{ items: DecisionAuthority[]; total: number }>("/accounts/admin/decision-authorities?limit=200", fresh);
export const getMyDecisionAuthorities = () => apiGet<{ items: DecisionAuthority[] }>("/auth/decision-authorities", fresh);
export const getAuthorityDelegations = () => apiGet<{ items: AuthorityDelegation[] }>("/auth/authority-delegations", fresh);
export const getApprovalPolicies = () => apiGet<{ items: ApprovalPolicy[] }>("/accounts/admin/approval-policies", fresh);
export const grantDecisionAuthority = (body: Omit<DecisionAuthority, "id" | "user_id" | "revoked_at">) => apiPost<DecisionAuthority>("/accounts/admin/decision-authorities", body);
export const revokeDecisionAuthority = (id: string, reason: string) => apiPost(`/accounts/admin/decision-authorities/${encodeURIComponent(id)}/revoke`, { reason });
export const grantAuthorityDelegation = (body: Omit<AuthorityDelegation, "id" | "revoked_at">) => apiPost<AuthorityDelegation>("/auth/authority-delegations", body);
export const revokeAuthorityDelegation = (id: string, reason: string) => apiPost(`/auth/authority-delegations/${encodeURIComponent(id)}/revoke`, { reason });
export const publishApprovalPolicy = (stages: ApprovalStage[]) => apiPost<ApprovalPolicy>("/accounts/admin/approval-policies/AUDIT_PROGRAMME", { stages });
export const evaluateMyCapability = (capability: string, department?: string) => apiGet<{ allowed: boolean; code: string; assignment_ids: string[] }>(`/auth/access-context/evaluate?capability=${encodeURIComponent(capability)}${department ? `&department_id=${encodeURIComponent(department)}` : ""}`, fresh);
export const getWorkspaceContext = (amoCode: string) => apiRequest<WorkspaceContext>(qualityPath(amoCode, "/work-inbox/workspace-context"), { cacheTtlMs: 0, persistCache: false });
export const getDelegationRecipients = (authorityId: string, search = "") => apiGet<{ items: Array<{ id: string; name: string }> }>(`/auth/delegation-recipients?authority_id=${encodeURIComponent(authorityId)}&search=${encodeURIComponent(search)}`, fresh);
export const inspectEffectiveAccess = (userId: string, department = "") => apiGet<{ name: string; capabilities: Array<{ capability: string; allowed: boolean; code: string; assignment_ids: string[] }> }>(`/accounts/admin/users/${encodeURIComponent(userId)}/effective-access${department ? `?department_id=${encodeURIComponent(department)}` : ""}`, fresh);
