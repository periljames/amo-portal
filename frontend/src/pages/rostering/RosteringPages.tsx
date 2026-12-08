import "./components/roster-setup-refinement.css";

import { lazy, Suspense, type ReactNode } from "react";
import { CalendarDays, Download } from "lucide-react";
import { Link, useParams } from "react-router-dom";

import { RosterLoading, RosterShell } from "./components/RosterShell";

const LazyCalendarSubscriptionSecurityPanel = lazy(() => import("./components/CalendarSubscriptionSecurityPanel")
  .then((module) => ({ default: module.CalendarSubscriptionSecurityPanel })));
const LazyComplianceImpact = lazy(() => import("./components/ComplianceImpact")
  .then((module) => ({ default: module.ComplianceImpact })));
const LazyDutyLocationAssistant = lazy(() => import("./components/DutyLocationAssistant")
  .then((module) => ({ default: module.DutyLocationAssistant })));
const LazyMyRosterConsentPanel = lazy(() => import("./components/RosterConsentWorkflows")
  .then((module) => ({ default: module.MyRosterConsentPanel })));
const LazyMyRosterWorkspace = lazy(() => import("./components/MyRosterWorkspace")
  .then((module) => ({ default: module.MyRosterWorkspace })));
const LazyRosterDashboard = lazy(() => import("./components/RosterDashboard")
  .then((module) => ({ default: module.RosterDashboard })));
const LazyRosterOperationsWorkspace = lazy(() => import("./components/RosterOperationsWorkspace")
  .then((module) => ({ default: module.RosterOperationsWorkspace })));
const LazyRosterReports = lazy(() => import("./components/RosterReports")
  .then((module) => ({ default: module.RosterReports })));
const LazyUnifiedRosterPlanner = lazy(() => import("./components/UnifiedRosterPlanner")
  .then((module) => ({ default: module.UnifiedRosterPlanner })));
const LazyRosteringSetupWorkspace = lazy(() => import("./components/RosteringSetupWorkspace")
  .then((module) => ({ default: module.RosteringSetupWorkspace })));
function DeferredWorkspace({ label, children }: { label: string; children: ReactNode }) {
  return <Suspense fallback={<RosterLoading label={label} />}>{children}</Suspense>;
}

function useRosterRoot() {
  const { amoCode = "" } = useParams();
  return `/maintenance/${encodeURIComponent(amoCode)}/rostering`;
}

export function RosteringDashboardPage() {
  const root = useRosterRoot();
  return (
    <RosterShell
      eyebrow="Duty rostering · Operational control"
      title="Roster command centre"
      description="See what needs action, review approvals and move directly into planning, compliance or operations."
      actions={<Link className="wr-button wr-button--primary" to={`${root}/calendar`}><CalendarDays size={16} /> Open planner</Link>}
    >
      <DeferredWorkspace label="Opening roster command centre…"><LazyRosterDashboard /></DeferredWorkspace>
    </RosterShell>
  );
}

export function RosterCalendarPage() {
  return (
    <RosterShell
      eyebrow="Planner workspace"
      title="Duty roster planner"
      description="Build controlled duty versions while seeing approved leave, training, unavailability and Quality commitments from their source records."
    >
      <DeferredWorkspace label="Opening duty planner…"><LazyUnifiedRosterPlanner /></DeferredWorkspace>
    </RosterShell>
  );
}

export function ManpowerPlanningBoardPage() {
  return (
    <RosterShell
      eyebrow="Live operations"
      title="Capacity and live coverage"
      description="Compare duty coverage with maintenance demand and reconcile planned versus actual staffing from the operational workspace."
    >
      <DeferredWorkspace label="Opening operations workspace…"><LazyRosterOperationsWorkspace /></DeferredWorkspace>
    </RosterShell>
  );
}

export function MyRosterPage() {
  return (
    <RosterShell eyebrow="Employee self-service" title="My duty and time" description="Review published duty, acknowledge exact proposed changes, request leave, capture attendance and inspect timesheet reconciliation.">
      <DeferredWorkspace label="Checking private duty-location guidance…"><LazyDutyLocationAssistant /></DeferredWorkspace>
      <DeferredWorkspace label="Checking calendar subscription security…"><LazyCalendarSubscriptionSecurityPanel /></DeferredWorkspace>
      <DeferredWorkspace label="Opening controlled duty acknowledgements…"><LazyMyRosterConsentPanel /></DeferredWorkspace>
      <DeferredWorkspace label="Opening your duty workspace…"><LazyMyRosterWorkspace /></DeferredWorkspace>
    </RosterShell>
  );
}

export function TrainingImpactPage() {
  return (
    <RosterShell eyebrow="Compliance impact" title="Training, licence and authorisation coverage" description="See exactly which assignments are affected by expired training, licence validity, authorisation scope or certifying coverage.">
      <DeferredWorkspace label="Opening compliance coverage…"><LazyComplianceImpact /></DeferredWorkspace>
    </RosterShell>
  );
}

export function RosterReportsPage() {
  return (
    <RosterShell
      eyebrow="Reports · Controlled outputs"
      title="Roster reports and exports"
      description="Generate operational summaries or download an exact controlled roster version without mixing reporting into the live operations workspace."
      actions={<span className="wr-header-badge"><Download size={15} /> CSV · XLSX · PDF · ICS</span>}
    >
      <DeferredWorkspace label="Opening roster reports…"><LazyRosterReports /></DeferredWorkspace>
    </RosterShell>
  );
}

export function RosterSettingsPage() {
  return (
    <RosterShell
      eyebrow="Guided setup"
      title="Roster setup"
      description="Configure tenant-owned shifts, reusable work patterns, rules and controlled roster outputs. Planning then consumes those settings without redefining them."
    >
      <DeferredWorkspace label="Opening roster setup…"><LazyRosteringSetupWorkspace /></DeferredWorkspace>
    </RosterShell>
  );
}
