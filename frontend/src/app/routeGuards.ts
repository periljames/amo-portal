import { isTenantAdmin } from "../utils/tenantAccess";
// src/app/routeGuards.ts
import { getCachedUser, getContext, type PortalUser } from "../services/auth";
import { activeAdminCapabilityCodes } from "../services/adminProfileMode";

const TRAINING_READ = new Set([
  "training.view", "training.people.view", "training.course.view", "training.requirement.view",
  "training.plan.view", "training.budget.view", "training.session.view", "training.attendance.view",
  "training.assessment.view", "training.authorization.view", "training.report.view",
]);

export function isPlatformSuperuser(): boolean {
  const user = getCachedUser();
  return !!user?.is_superuser;
}

export function hasTenantIdentity(): boolean {
  const user = getCachedUser();
  return !!user && !user.is_superuser && !!user.amo_id;
}

export function userHasQmsRolePermission(
  user: PortalUser | null | undefined,
  permission: string,
): boolean {
  // Server-issued grants determine presentation; each API decision is evaluated
  // afresh. Missing capability context never invokes a role or admin fallback.
  return Boolean(user && !user.is_superuser && user.amo_id && user.is_active !== false
    && (user.capability_codes?.includes(permission) || activeAdminCapabilityCodes(user).includes(permission)));
}

export function hasQmsRolePermission(permission: string): boolean {
  return userHasQmsRolePermission(getCachedUser(), permission);
}

export function userHasTrainingRolePermission(
  user: PortalUser | null | undefined,
  permission = "training.view",
  contextDepartment?: string | null,
): boolean {
  if (!user) return false;
  if (user.is_superuser) return false;
  if (!user.amo_id) return false;
  if (isTenantAdmin(user)) return permission.startsWith("training.");
  const trainingLevel = user.module_access?.training;
  if (user.module_access !== undefined && !trainingLevel) return false;
  if (trainingLevel === "view" && !TRAINING_READ.has(permission)) return false;
  if (user.capability_codes?.includes(permission)) return true;
  if (user.role === "QUALITY_MANAGER") return permission.startsWith("training.");
  if (["QUALITY_OFFICER", "QUALITY_SUPPORT_OFFICER"].includes(user.role)) {
    return TRAINING_READ.has(permission) || [
      "training.people.manage", "training.course.manage", "training.requirement.manage",
      "training.plan.manage", "training.budget.manage", "training.session.manage",
      "training.attendance.manage", "training.assessment.create", "training.assessment.perform",
      "training.authorization.prepare", "training.certificate.issue", "training.report.export",
    ].includes(permission);
  }
  if (["ACCOUNTABLE_EXECUTIVE", "BASE_MAINTENANCE_MANAGER", "LINE_MAINTENANCE_MANAGER", "WORKSHOP_MANAGER"].includes(user.role)) {
    return TRAINING_READ.has(permission);
  }
  if (["QUALITY_INSPECTOR", "AUDITOR", "DOCUMENT_CONTROL_OFFICER", "QUALITY_SUPPORT_OFFICER"].includes(user.role)) {
    return TRAINING_READ.has(permission);
  }
  if (["HUMAN_RESOURCES_MANAGER", "HUMAN_RESOURCES_OFFICER"].includes(user.role)) {
    return TRAINING_READ.has(permission) || [
      "training.people.manage", "training.plan.manage", "training.session.manage",
      "training.attendance.manage", "training.report.export",
    ].includes(permission);
  }
  if (user.role === "FINANCE_MANAGER" || user.role === "ACCOUNTS_OFFICER") return ["training.view", "training.plan.view", "training.budget.view", "training.budget.review", "training.budget.approve", "training.report.view", "training.report.export"].includes(permission);
  // `contextDepartment` remains in the signature for route-call compatibility,
  // but labels and department membership never manufacture Training authority.
  void contextDepartment;
  return false;
}

export function hasTrainingRolePermission(permission = "training.view"): boolean {
  return userHasTrainingRolePermission(getCachedUser(), permission, getContext().department);
}
