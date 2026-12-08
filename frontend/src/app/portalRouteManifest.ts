import { isTenantAdmin, userBelongsToTenant } from "../utils/tenantAccess";
import { getFirstAccessibleModuleRoute } from "../utils/roleAccess";
import type { PortalUser } from "../services/auth";
import {
  getAllowedDepartments,
  getAssignedDepartment,
  getOperationalAccessUser,
  type DepartmentId,
} from "../utils/departmentAccess";
import { canViewFeature, type ModuleFeature } from "../utils/roleAccess";
import { qmsNavigationItems, type QmsModuleRoute } from "../pages/qms/routes/qmsRouteRegistry";
import { qmsPeopleWorkspacePath, qmsWorkspaceEntryPath } from "../pages/qms/routes/qmsWorkspaceRegistry";
import { userHasQmsRolePermission, userHasTrainingRolePermission } from "./routeGuards";

export type PortalNavIcon =
  | "home" | "work" | "calendar" | "planning" | "production"
  | "maintenance" | "quality" | "documents" | "records"
  | "rostering" | "training" | "reliability" | "stores" | "safety"
  | "workshops" | "settings" | "users" | "billing" | "mail" | "chart";

export type PortalNavItem = {
  id: string;
  label: string;
  path: string;
  icon?: PortalNavIcon;
  exact?: boolean;
  adminOnly?: boolean;
  children?: PortalNavItem[];
};

export type PortalNavGroup = { id: string; label: string; items: PortalNavItem[] };

export type PortalNavigationContext = {
  amoCode: string;
  user: PortalUser | null;
  contextDepartment?: string | null;
  activeDepartment?: string | null;
  pathname?: string;
  adminModeActive?: boolean;
  workforceCanView?: boolean;
};

type FeatureRoute = { id: string; label: string; suffix: string; feature: ModuleFeature };
type FeatureSection = { id: string; label: string; routes: FeatureRoute[] };

const feature = (id: string, label: string, suffix: string, permission: ModuleFeature): FeatureRoute => ({
  id,
  label,
  suffix,
  feature: permission,
});

const PLANNING: FeatureSection[] = [
  { id: "planning-control", label: "Control", routes: [
    feature("planning-dashboard", "Dashboard", "dashboard", "planning.dashboard"),
    feature("planning-utilisation", "Utilisation Monitoring", "utilisation-monitoring", "planning.utilisation-monitoring"),
    feature("planning-forecast", "Forecast / Due List", "forecast-due-list", "planning.forecast-due-list"),
    feature("planning-amp", "AMP", "amp", "planning.amp"),
  ] },
  { id: "planning-work", label: "Work", routes: [
    feature("planning-task-library", "Task Library", "task-library", "planning.task-library"),
    feature("planning-work-packages", "Work Packages", "work-packages", "planning.work-packages"),
    feature("planning-work-orders", "Work Orders", "work-orders", "planning.work-orders"),
    feature("planning-deferments", "Deferments", "deferments", "planning.deferments"),
  ] },
  { id: "planning-assurance", label: "Assurance", routes: [
    feature("planning-ad-sb-eo", "AD / SB / EO Control", "ad-sb-eo-control", "planning.ad-sb-eo-control"),
    feature("planning-non-routine", "Non-Routine Review", "non-routine-review", "planning.non-routine-review"),
    feature("planning-watchlists", "Watchlists", "watchlists", "planning.watchlists"),
    feature("planning-publications", "Publication Review", "publication-review", "planning.publication-review"),
    feature("planning-compliance", "Compliance Actions", "compliance-actions", "planning.compliance-actions"),
  ] },
];

const PRODUCTION: FeatureSection[] = [
  { id: "production-control", label: "Control", routes: [
    feature("production-dashboard", "Dashboard", "dashboard", "production.dashboard"),
    feature("production-board", "Control Board", "control-board", "production.control-board"),
  ] },
  { id: "production-execution", label: "Execution", routes: [
    feature("production-work", "Work Order Execution", "work-order-execution", "production.work-order-execution"),
    feature("production-findings", "Findings / Non-Routines", "findings", "production.findings"),
    feature("production-materials", "Materials / Parts", "materials", "production.materials"),
  ] },
  { id: "production-release", label: "Release", routes: [
    feature("production-review", "Review / Inspection", "review-inspection", "production.review-inspection"),
    feature("production-release-prep", "Release Preparation", "release-prep", "production.release-prep"),
    feature("production-compliance", "Compliance Items", "compliance-items", "production.compliance-items"),
  ] },
];

const MAINTENANCE: FeatureSection[] = [
  { id: "maintenance-work", label: "Work", routes: [
    feature("maintenance-dashboard", "Dashboard", "dashboard", "maintenance.dashboard"),
    feature("maintenance-orders", "Work Orders", "work-orders", "maintenance.work-orders"),
    feature("maintenance-packages", "Work Packages", "work-packages", "maintenance.work-packages"),
  ] },
  { id: "maintenance-execution", label: "Execution", routes: [
    feature("maintenance-defects", "Defects", "defects", "maintenance.defects"),
    feature("maintenance-non-routines", "Non-Routines", "non-routines", "maintenance.non-routines"),
    feature("maintenance-parts", "Parts / Tools", "parts-tools", "maintenance.parts-tools"),
  ] },
  { id: "maintenance-assurance", label: "Assurance", routes: [
    feature("maintenance-inspections", "Inspections", "inspections", "maintenance.inspections"),
    feature("maintenance-closeout", "Closeout", "closeout", "maintenance.closeout"),
    feature("maintenance-reports", "Reports", "reports", "maintenance.reports"),
    feature("maintenance-settings", "Settings", "settings", "maintenance.settings"),
  ] },
];

const RECORDS: FeatureSection[] = [
  { id: "records-fleet", label: "Fleet Records", routes: [
    feature("records-dashboard", "Dashboard", "", "production.records.dashboard"),
    feature("records-aircraft", "Aircraft Records", "aircraft", "production.records.aircraft"),
    feature("records-logbooks", "Logbooks", "logbooks", "production.records.logbooks"),
    feature("records-maintenance", "Maintenance Records", "maintenance-records", "production.records.maintenance-records"),
  ] },
  { id: "records-airworthiness", label: "Airworthiness", routes: [
    feature("records-deferrals", "Deferrals", "deferrals", "production.records.deferrals"),
    feature("records-ad-sb", "AD / SB", "airworthiness", "production.records.airworthiness"),
    feature("records-llp", "LLP / Components", "llp", "production.records.llp-components"),
  ] },
  { id: "records-control", label: "Control", routes: [
    feature("records-reconciliation", "Reconciliation", "reconciliation", "production.records.reconciliation"),
    feature("records-traceability", "Traceability", "traceability", "production.records.traceability"),
    feature("records-packs", "Packs", "packs", "production.records.packs"),
    feature("records-settings", "Settings", "settings", "production.records.settings"),
  ] },
];

const ROSTERING: FeatureSection[] = [
  { id: "rostering-personal", label: "Personal", routes: [
    feature("rostering-my-roster", "My Roster", "my-roster", "rostering.my-roster"),
  ] },
  { id: "rostering-planning", label: "Planning", routes: [
    feature("rostering-calendar", "Planner", "calendar", "rostering.calendar"),
    feature("rostering-board", "Operations", "planning-board", "rostering.planning-board"),
  ] },
  { id: "rostering-control", label: "Control", routes: [
    feature("rostering-dashboard", "Command centre", "dashboard", "rostering.dashboard"),
    feature("rostering-settings", "Setup", "settings", "rostering.settings"),
  ] },
];

const tenantBase = (amoCode: string): string => `/maintenance/${encodeURIComponent(amoCode)}`;
const joinPath = (base: string, suffix: string): string => suffix ? `${base}/${suffix}` : base;

function featureSections(
  base: string,
  sections: FeatureSection[],
  user: PortalUser | null,
  contextDepartment?: string | null,
): PortalNavItem[] {
  return sections.flatMap((section) => {
    const children = section.routes
      .filter((route) => canViewFeature(user, route.feature, contextDepartment))
      .map<PortalNavItem>((route) => ({ id: route.id, label: route.label, path: joinPath(base, route.suffix) }));
    return children.length ? [{ id: section.id, label: section.label, path: children[0].path, children }] : [];
  });
}

function qualitySections(amoCode: string, user: PortalUser | null): PortalNavItem[] {
  const labels: Record<QmsModuleRoute["section"], string> = {
    command: "Work",
    assurance: "Assurance",
    control: "Controls",
    reporting: "Reports",
    administration: "Settings & email",
  };
  const groups = new Map<QmsModuleRoute["section"], PortalNavItem[]>();
  for (const route of qmsNavigationItems(amoCode)) {
    if (!userHasQmsRolePermission(user, route.permission)) continue;
    const children = groups.get(route.section) ?? [];
    children.push({ id: `qms-${route.id}`, label: route.navigationLabel, path: route.path,
    });
    groups.set(route.section, children);
  }
  const work = groups.get("command") ?? [];
  if (userHasQmsRolePermission(user, "qms.change.view")) work.push({ id: "qms-missions", label: "Missions", path: qmsWorkspaceEntryPath(amoCode, "missions") });
  if (userHasQmsRolePermission(user, "qms.people.view")) work.push({ id: "qms-people", label: "People & authorizations", path: qmsPeopleWorkspacePath(amoCode),  });
  if (work.length) groups.set("command", work);
  return Array.from(groups.entries()).map(([section, children]) => ({
    id: `qms-${section}`,
    label: labels[section],
    path: children[0].path,
    children,
  }));
}

function documentControlSections(base: string): PortalNavItem[] {
  return [
    { id: "doc-home", label: "Home", path: base },
    { id: "doc-library", label: "Library", path: joinPath(base, "library") },
    { id: "doc-changes", label: "Changes", path: joinPath(base, "changes") },
    { id: "doc-distribution", label: "Distribution", path: joinPath(base, "distribution") },
    { id: "doc-compliance", label: "Compliance", path: joinPath(base, "compliance") },
    { id: "doc-reports", label: "Reports", path: joinPath(base, "reports") },
    { id: "doc-administration", label: "Administration", path: joinPath(base, "administration") },
  ];
}

function simpleDepartmentBranch(
  base: string,
  department: "safety" | "stores" | "workshops",
  label: string,
  icon: PortalNavIcon,
): PortalNavItem {
  return {
    id: `department-${department}`,
    label,
    icon,
    path: `${base}/${department}`,
    children: [{
      id: `${department}-workspace`,
      label: "Workspace",
      path: `${base}/${department}`,
      children: [
        { id: `${department}-home`, label: "Home", path: `${base}/${department}`, exact: true },
        { id: `${department}-operations`, label: "Operations", path: `${base}/${department}/operations` },
        { id: `${department}-settings`, label: "Configuration", path: `${base}/${department}/settings` },
      ],
    }],
  };
}


function departmentBranch(
  amoCode: string,
  department: Exclude<DepartmentId, "admin">,
  user: PortalUser | null,
  contextDepartment?: string | null,
): PortalNavItem | null {
  const base = tenantBase(amoCode);
  const featureBranch = (id: string, label: string, icon: PortalNavIcon, slug: string, sections: FeatureSection[]): PortalNavItem => ({
    id,
    label,
    icon,
    path: `${base}/${slug}`,
    children: featureSections(`${base}/${slug}`, sections, user, contextDepartment),
  });
  if (department === "planning") return featureBranch("department-planning", "Planning", "planning", "planning", PLANNING);
  if (department === "production") return featureBranch("department-production", "Production", "production", "production", PRODUCTION);
  if (department === "maintenance") return featureBranch("department-maintenance", "Maintenance", "maintenance", "maintenance", MAINTENANCE);
  if (department === "quality") return { id: "department-quality", label: "Quality & Compliance", icon: "quality", path: `${base}/quality`, children: qualitySections(amoCode, user) };
  if (department === "document-control") return { id: "department-document-control", label: "Document Control", icon: "documents", path: `${base}/document-control`, children: documentControlSections(`${base}/document-control`) };
  if (department === "reliability") return {
    id: "department-reliability",
    label: "Reliability",
    icon: "reliability",
    path: `${base}/reliability`,
    children: [
      {
        id: "reliability-command",
        label: "Command",
        path: `${base}/reliability`,
        children: [
          { id: "reliability-workbench", label: "Workbench", path: `${base}/reliability`, exact: true },
          { id: "reliability-events", label: "Occurrences", path: `${base}/reliability/events` },
          { id: "reliability-alerts", label: "Alerts", path: `${base}/reliability/alerts` },
          { id: "reliability-fracas", label: "FRACAS", path: `${base}/reliability/cases` },
          { id: "reliability-sources", label: "Source Control", path: `${base}/reliability/sources` },
          { id: "reliability-ingestion", label: "Ingestion Batches", path: `${base}/reliability/ingestion` },
        ],
      },
      {
        id: "reliability-analysis",
        label: "Analysis",
        path: `${base}/reliability/fleet`,
        children: [
          { id: "reliability-fleet", label: "Fleet", path: `${base}/reliability/fleet` },
          { id: "reliability-systems", label: "ATA Systems", path: `${base}/reliability/systems` },
          { id: "reliability-components", label: "Components", path: `${base}/reliability/components` },
          { id: "reliability-engines", label: "Engine Trends", path: `${base}/reliability/engines` },
          { id: "reliability-calculations", label: "KPI Calculations", path: `${base}/reliability/calculations` },
          { id: "ehm-dashboard", label: "EHM Dashboard", path: `${base}/ehm/dashboard` },
          { id: "ehm-trends", label: "EHM Trends", path: `${base}/ehm/trends` },
          { id: "ehm-uploads", label: "EHM Uploads", path: `${base}/ehm/uploads` },
        ],
      },
      {
        id: "reliability-governance",
        label: "Governance",
        path: `${base}/reliability/program`,
        children: [
          { id: "reliability-compliance", label: "Compliance Control", path: `${base}/reliability/compliance` },
          { id: "reliability-program", label: "Programme", path: `${base}/reliability/program` },
          { id: "reliability-changes", label: "Programme Changes", path: `${base}/reliability/changes` },
          { id: "reliability-handoffs", label: "Module Handoffs", path: `${base}/reliability/handoffs` },
          { id: "reliability-meetings", label: "Review Meetings", path: `${base}/reliability/meetings` },
          { id: "reliability-authority", label: "Authority Packages", path: `${base}/reliability/authority` },
          { id: "reliability-ai", label: "AI Reviews", path: `${base}/reliability/ai` },
          { id: "reliability-reports", label: "Controlled Reports", path: `${base}/reliability/reports` },
          { id: "reliability-data-quality", label: "Data Quality", path: `${base}/reliability/data-quality` },
        ],
      },
    ],
  };
  if (department === "safety") return simpleDepartmentBranch(base, "safety", "Safety Management", "safety");
  if (department === "procurement") return {
    id: "department-procurement",
    label: "Procurement & Supply Chain",
    icon: "stores",
    path: `${base}/procurement`,
    children: [{
      id: "procurement-workspace",
      label: "Workspace",
      path: `${base}/procurement`,
      children: [
        { id: "procurement-command", label: "Command", path: `${base}/procurement/command` },
        { id: "procurement-requests", label: "Requests", path: `${base}/procurement/requests` },
        { id: "procurement-sourcing", label: "Sourcing", path: `${base}/procurement/sourcing` },
        { id: "procurement-orders", label: "Orders", path: `${base}/procurement/orders` },
        { id: "procurement-receiving", label: "Receiving", path: `${base}/procurement/receiving` },
        { id: "procurement-suppliers", label: "Suppliers", path: `${base}/procurement/suppliers` },
        { id: "procurement-control", label: "Quality Control", path: `${base}/procurement/control` },
        { id: "procurement-documents", label: "Documents", path: `${base}/procurement/documents` },
      ],
    }],
  };
  if (department === "stores") return simpleDepartmentBranch(base, "stores", "Procurement & Stores", "stores");
  if (department === "workshops") return simpleDepartmentBranch(base, "workshops", "Workshops", "workshops");
  return null;
}

function supportingBranches(amoCode: string, user: PortalUser | null, contextDepartment?: string | null, workforceCanView = false): PortalNavItem[] {
  const base = tenantBase(amoCode);
  const result: PortalNavItem[] = [{ id: "people", label: "People & Organisation", icon: "users", path: `${base}/people`, children: [
    { id: "people-directory", label: "People & contracts", path: `${base}/people`, exact: true },
    { id: "people-organisation", label: "Organisation & appointments", path: `${base}/people/organisation` },
    { id: "people-employment", label: "Employment changes", path: `${base}/people/employment` },
    { id: "people-operations", label: "Leave & time", path: `${base}/people/operations` },
    { id: "people-batch", label: "Batch setup", path: `${base}/people/batch` },
    { id: "people-authority", label: "Authority & approvals", path: `${base}/people/authority` },
  ] }];
  if (!workforceCanView) result.splice(0, 1);
  result.push({ id: "my-work", label: "My Work", icon: "work", path: `${base}/my-work`, children: [
    { id: "my-work-tasks", label: "My assignments", path: `${base}/my-work`, exact: true },
    { id: "my-work-leave", label: "Request leave & balances", path: `${base}/my-work/leave` },
    { id: "my-work-team", label: "Work I supervise", path: `${base}/my-work/team` },
    { id: "my-work-duty", label: "My duty & time", path: `${base}/my-work/duty` },
  ] });
  const records = featureSections(`${base}/production/records`, RECORDS, user, contextDepartment);
  if (records.length) result.push({ id: "technical-records", label: "Technical Records", icon: "records", path: `${base}/production/records`, children: records });
  const rostering = featureSections(`${base}/rostering`, ROSTERING.filter((section) => section.id !== "rostering-personal"), user, contextDepartment);
  if (rostering.length) result.push({ id: "duty-rostering", label: "Duty Rostering", icon: "rostering", path: `${base}/rostering`, children: rostering });
  if (userHasTrainingRolePermission(user, "training.view", contextDepartment)) {
    result.push({
      id: "training-competence",
      label: "Training & Competence",
      icon: "training",
      path: `${base}/training/competence/control-room`,
      children: [
        { id: "training-control-room", label: "Control Room", path: `${base}/training/competence/control-room` },
        { id: "training-people", label: "People & Competence", path: `${base}/training/competence/people` },
        { id: "training-requirements", label: "Requirements Matrix", path: `${base}/training/competence/requirements` },
        { id: "training-plan", label: "Training Plan", path: `${base}/training/competence/plan` },
        { id: "training-sessions", label: "Sessions & Attendance", path: `${base}/training/competence/sessions` },
        { id: "training-assessments", label: "Assessments", path: `${base}/training/competence/assessments` },
        { id: "training-authorizations", label: "Authorizations / Decisions", path: `${base}/training/competence/authorizations` },
        { id: "training-certificates", label: "Certificates", path: `${base}/training/competence/certificates` },
        { id: "training-budget", label: "Budget & Finance", path: `${base}/training/competence/budget` },
        { id: "training-reports", label: "Records & Reports", path: `${base}/training/competence/reports` },
        { id: "training-settings", label: "Templates / Settings", path: `${base}/training/competence/settings` },
      ],
    });
  }
  return result;
}

function adminGroups(amoCode: string): PortalNavGroup[] {
  const base = `${tenantBase(amoCode)}/admin`;
  const item = (id: string, label: string, suffix: string, icon: PortalNavIcon): PortalNavItem => ({ id, label, icon, path: joinPath(base, suffix), adminOnly: true });
  return [
    { id: "admin-organisation", label: "Organisation", items: [
      item("admin-overview", "Administration Overview", "overview", "settings"),
      item("admin-amos", "AMO Management", "amos", "home"),
      item("admin-assets", "AMO Assets & Setup", "amo-assets", "documents"),
    ] },
    { id: "admin-access", label: "People & Access", items: [
      item("admin-users", "Accounts & access", "users", "users"),
      { id: "administrator-governance", label: "Administrator Governance", icon: "users", path: `${tenantBase(amoCode)}/access-governance` },
    ] },
    { id: "admin-configuration", label: "Portal Configuration", items: [
      item("admin-settings", "Usage & Limits", "settings", "settings"),
      item("admin-email", "Email Server", "email-settings", "mail"),
      item("admin-email-logs", "Email Logs", "email-logs", "mail"),
    ] },
    { id: "admin-commercial", label: "Commercial", items: [
      item("admin-billing", "Billing & Usage", "billing", "billing"),
      item("admin-invoices", "Invoices", "invoices", "billing"),
    ] },
  ];
}

export function buildPortalNavigation(context: PortalNavigationContext): PortalNavGroup[] {
  const { amoCode, user, contextDepartment, adminModeActive = false } = context;
  if (!user || !user.amo_id || !user.is_active || user.is_superuser || user.role === "SUPERUSER") return [];
  if ((user.amo_code || user.amo_slug) && !userBelongsToTenant(user, amoCode)) return [];
  const administrationActive = adminModeActive;
  if (context.activeDepartment === "quality") {
    const qualityBase = `${tenantBase(amoCode)}/quality`;
    return [{ id: "qms-app", label: "QMS App", items: [
      { id: "home", label: "Overview", icon: "quality", path: qualityBase, exact: true },
      ...qualitySections(amoCode, user),
    ] }];
  }
  const operationalUser = getOperationalAccessUser(user);
  // Tenant administration includes every tenant workspace.
  const effectiveUser = operationalUser;
  const assigned = getAssignedDepartment(user, contextDepartment);
  const allowed = getAllowedDepartments(effectiveUser, assigned).filter(
    (department): department is Exclude<DepartmentId, "admin"> => department !== "admin",
  );
  const scope: Array<Exclude<DepartmentId, "admin">> = [...allowed].sort((left, right) => Number(right === assigned) - Number(left === assigned));
  const base = tenantBase(amoCode);
  const moduleVisible = (module: string): boolean => (
    administrationActive || effectiveUser?.module_access === undefined
    || Boolean(effectiveUser.module_access[module])
  );
  const canGovernAdministratorAccess = Boolean(user.amo_id && !user.is_superuser);
  const groups: PortalNavGroup[] = [{
    id: "workspace",
    label: "Workspace",
    items: [
      { id: "home", label: "Home", icon: "home", path: getFirstAccessibleModuleRoute(amoCode, user, assigned), exact: true },
      ...(moduleVisible("training") ? [{ id: "my-training", label: "My Training", icon: "training" as const, path: `${base}/training` }] : []),
      ...(moduleVisible("rostering") ? [{ id: "my-roster", label: "My Roster", icon: "calendar" as const, path: `${base}/rostering/my-roster` }] : []),
      ...(canGovernAdministratorAccess && !administrationActive ? [{
        id: "administrator-governance",
        label: "Administrator Governance",
        icon: "users" as const,
        path: `${base}/access-governance`,
      }] : []),
    ],
  }];
  const departments = scope
    .filter(department => department === "quality" && isTenantAdmin(effectiveUser)
      || moduleVisible(department === "document-control" ? "documents" : department))
    .map((department) => departmentBranch(amoCode, department, effectiveUser, contextDepartment))
    .filter((navItem): navItem is PortalNavItem => Boolean(navItem));
  if (administrationActive) groups.push(...adminGroups(amoCode));
  if (departments.length) groups.push({ id: "departments", label: "Department Workspaces", items: departments });
  const shared = supportingBranches(amoCode, effectiveUser, contextDepartment, context.workforceCanView).filter(item => item.id === "people" || item.id === "my-work" || moduleVisible(
    item.id === "technical-records" ? "technical_records" : (item.id === "duty-rostering" || item.id === "people") ? "rostering" : "training",
  ));
  if (shared.length) groups.push({ id: "shared-workspaces", label: "Records & People", items: shared });
  // The app switcher uses the complete catalogue. Inside an app, expose only
  // that app's sections, choosing the most specific scope (records before production).
  if (context.pathname) {
    const pathname = context.pathname.replace(/\/$/, "")
      .replace(/\/(publications|manuals)(?:\/.*)?$/, "/document-control")
      .replace(/\/ehm(?:\/.*)?$/, "/reliability");
    if (pathname === `${base}/admin` || pathname.startsWith(`${base}/admin/`)) {
      return administrationActive ? adminGroups(amoCode) : [];
    }
    const branch = [...departments, ...shared]
      .map(item => ({ item, scope: item.id === "training-competence" ? `${base}/training/competence` : item.path }))
      .filter(({ scope }) => pathname === scope || pathname.startsWith(`${scope}/`))
      .sort((a, b) => b.scope.length - a.scope.length)[0]?.item;
    if (branch) return [{ id: `${branch.id}-app`, label: branch.label, items: [
      ...((branch.children || []).some(item => item.path === branch.path) ? [] : [{ id: "home", label: "Overview", path: branch.path, icon: branch.icon, exact: true }]),
      ...(branch.children || []),
    ] }];
    const personal = groups[0].items.find(item => item.id !== "home" && (pathname === item.path || pathname.startsWith(`${item.path}/`)));
    if (personal) return [{ id: `${personal.id}-app`, label: personal.label, items: [personal] }];
  }
  return groups;
}

export function flattenPortalNavigation(groups: PortalNavGroup[]): PortalNavItem[] {
  const result: PortalNavItem[] = [];
  const visit = (item: PortalNavItem) => { result.push(item); item.children?.forEach(visit); };
  groups.forEach((group) => group.items.forEach(visit));
  return result;
}

export function isPortalPathActive(
  pathname: string,
  item: PortalNavItem,
  search: string = "",
): boolean {
  const path = (item.path.split("?")[0] || "/").replace(/\/$/, "") || "/";
  const current = pathname.replace(/\/$/, "") || "/";
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const workspace = (params.get("workspace") || "").trim().toLowerCase();
  const targetParams = new URLSearchParams(item.path.split("?")[1] || "");
  if (targetParams.size) {
    return current === path && [...targetParams].every(([key, value]) => params.get(key) === value);
  }

  // Query workspaces (People / Missions / Intelligence) share the Quality pathname with
  // Control Room Home — exact Home must not steal aria-current while a workspace is open.
  if (item.exact && workspace && /\/quality$/i.test(path) && current === path) {
    return false;
  }

  return item.exact ? current === path : current === path || current.startsWith(`${path}/`);
}

/** True when this item or any nested descendant matches the current location. */
export function portalNavItemHasActiveDescendant(
  item: PortalNavItem,
  pathname: string,
  search: string = "",
): boolean {
  if (!item.children?.length) return false;
  return item.children.some(
    (child) =>
      isPortalPathActive(pathname, child, search)
      || portalNavItemHasActiveDescendant(child, pathname, search),
  );
}
