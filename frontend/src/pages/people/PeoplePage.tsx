import { lazy, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import DepartmentLayout from "../../components/Layout/DepartmentLayout";
import { getCachedUser } from "../../services/auth";
import { getWorkforceHrDashboard } from "../../services/workforceHr";
import { useWorkforcePermissions } from "../../hooks/useWorkforcePermissions";
import { errorMessage } from "../rostering/rosterUi";
import { RosterLoading, RosterError } from "./PeopleUI";
import "../../styles/rostering-workforce.css";
import "./components/workforce-hr-workspace.css";
import "./people.css";
const Directory = lazy(() => import("./components/WorkforcePeopleDirectory").then(m => ({ default: m.WorkforcePeopleDirectory })));
const Employment = lazy(() => import("./components/WorkforceGovernancePanel").then(m => ({ default: m.WorkforceGovernancePanel })));
const Batch = lazy(() => import("./components/WorkforceBulkSetupPanel").then(m => ({ default: m.WorkforceBulkSetupPanel })));
const Operations = lazy(() => import("./components/WorkforceOperationsWorkspace").then(m => ({ default: m.WorkforceOperationsWorkspace })));
const Organisation = lazy(() => import("./OrganisationPanel"));
const Authority = lazy(() => import("./AuthorityPanel"));
const titles: Record<string, string> = { directory: "People & contracts", organisation: "Organisation & appointments", employment: "Employment changes", operations: "Leave & time", batch: "Batch setup", authority: "Authority & approvals" };
export default function PeoplePage() {
 const { amoCode = "", section = "directory" } = useParams();
 const user = getCachedUser();
 const permissions = useWorkforcePermissions();
 const canView = permissions.isSuccess && permissions.data.permissions.includes("workforce.view_sensitive");
 const access = useQuery({ queryKey: ["workforce", "hr", "dashboard", "access", user?.amo_id, user?.id], queryFn: () => getWorkforceHrDashboard(1), enabled: canView, staleTime: 60_000 });
 let content;
 if (!titles[section]) content = <RosterError title="Page not found" message="Choose a People & Organisation section from the navigation." />;
 else if (permissions.isError) content = <RosterError message={errorMessage(permissions.error)} onRetry={() => void permissions.refetch()} />;
 else if (permissions.isPending || permissions.fetchStatus === "paused") content = <RosterLoading label="Verifying personnel access…" />;
 else if (!canView) content = <RosterError title="Access restricted" message="Your account does not have permission to view personnel information." />;
 else if (access.isError) content = <RosterError message={errorMessage(access.error)} onRetry={() => void access.refetch()} />;
 else if (!access.data) content = <RosterLoading label="Loading people controls…" />;
 else { const d=access.data; content=<Suspense fallback={<RosterLoading label="Opening workspace…" />}>
 {section === "directory" && <Directory canManageContracts={d.can_manage_contracts} />}
 {section === "organisation" && <Organisation canManage={d.can_manage_contracts} />}
 {section === "employment" && <Employment canManage={d.can_manage_contracts} initialMode="personnel" />}
 {section === "operations" && <Operations />}
 {section === "batch" && <Batch canManageContracts={d.can_manage_contracts} canManagePatterns={d.can_assign_patterns} />}
 {section === "authority" && <Authority />}
 </Suspense>; }
 return <DepartmentLayout amoCode={amoCode} activeDepartment="people"><main className="people-app"><header className="people-app__header"><p>People & Organisation</p><h1>{titles[section] || "Page not found"}</h1></header>{content}</main></DepartmentLayout>;
}
