import { qmsPageLoaders } from "./app/qmsRouteLoaders";
import WorkspaceLoading from "./components/shared/WorkspaceLoading";
import { isTenantAdmin } from "./utils/tenantAccess";
// src/router.tsx
// App routing
// - Public routes: /login and /maintenance/:amoCode/login
// - Protected routes (JWT required via services/auth): department dashboards,
//   CRS pages, aircraft import, QMS dashboard, and admin user management.
// - Uses RequireAuth wrapper to redirect unauthenticated users back to login.

import React, { Suspense, lazy, useEffect, useState } from "react";
import { Routes, Route, Navigate, Link, useLocation } from "react-router-dom";

import {
  fetchOnboardingStatus,
  getCachedOnboardingStatus,
  getCachedUser,
  getContext,
  isAuthenticated,
  type OnboardingStatus,
} from "./services/auth";
import { canViewFeature, getFirstAccessibleModuleRoute, type ModuleFeature } from "./utils/roleAccess";
import { getOperationalAccessUser } from "./utils/departmentAccess";
import { hasQmsRolePermission, hasTrainingRolePermission, isPlatformSuperuser } from "./app/routeGuards";
import { reportPortalError } from "./services/portalError";

const MyWorkPage = lazy(() => import("./pages/my-work/MyWorkPage"));
const PeoplePage = lazy(() => import("./pages/people/PeoplePage"));

const CHUNK_RECOVERY_PREFIX = "amoportal:route-chunk-recovery:";
const CHUNK_RECOVERY_WINDOW_MS = 60_000;

function isLazyChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || "");
  return /failed to fetch dynamically imported module|importing a module script failed|loading chunk|chunkloaderror|dynamically imported module/i.test(message);
}

async function clearStaleRouteAssetCaches(): Promise<void> {
  if (typeof window === "undefined") return;
  if ("caches" in window) {
    const keys = await window.caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("aerodoc-hybrid-dms-")).map((key) => window.caches.delete(key)));
  }
  if ("serviceWorker" in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.update().catch(() => undefined)));
  }
}

async function loadLazyModule<T>(loader: () => Promise<T>): Promise<T> {
  try {
    const module = await loader();
    if (typeof window !== "undefined") {
      try {
        sessionStorage.removeItem(`${CHUNK_RECOVERY_PREFIX}${window.location.pathname}`);
      } catch {
        // Storage can be unavailable in hardened browser modes.
      }
    }
    return module;
  } catch (error) {
    if (typeof window === "undefined" || !isLazyChunkLoadError(error)) throw error;

    const key = `${CHUNK_RECOVERY_PREFIX}${window.location.pathname}`;
    let lastAttempt = 0;
    try {
      lastAttempt = Number(sessionStorage.getItem(key) || 0);
    } catch {
      // Continue with a one-time recovery attempt even without session storage.
    }
    if (!lastAttempt || Date.now() - lastAttempt > CHUNK_RECOVERY_WINDOW_MS) {
      try {
        sessionStorage.setItem(key, String(Date.now()));
      } catch {
        // Best effort only.
      }
      await clearStaleRouteAssetCaches().catch(() => undefined);
      window.location.reload();
      return new Promise<T>(() => undefined);
    }

    try {
      sessionStorage.removeItem(key);
    } catch {
      // Best effort only.
    }
    throw error;
  }
}

function lazyDefault<T extends React.ComponentType>(loader: () => Promise<{ default: T }>) {
  return lazy(() => loadLazyModule(loader));
}

function lazyNamed<T extends Record<string, React.ComponentType>>(
  loader: () => Promise<T>,
  exportName: keyof T
) {
  return lazy(async () => ({ default: (await loadLazyModule(loader))[exportName] as React.ComponentType }));
}

const PlanningProductionPages = {
  PlanningDashboardPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningDashboardPage"),
  PlanningUtilisationPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningUtilisationPage"),
  PlanningForecastPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningForecastPage"),
  PlanningAmpPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningAmpPage"),
  PlanningTaskLibraryPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningTaskLibraryPage"),
  PlanningAdSbPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningAdSbPage"),
  PlanningWorkPackagesPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningWorkPackagesPage"),
  PlanningWorkOrdersPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningWorkOrdersPage"),
  PlanningDefermentsPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningDefermentsPage"),
  PlanningNonRoutinePage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PlanningNonRoutinePage"),
  WatchlistsPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "WatchlistsPage"),
  PublicationReviewPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "PublicationReviewPage"),
  ComplianceActionsPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ComplianceActionsPage"),
  ProductionDashboardPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionDashboardPage"),
  ProductionControlBoardPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionControlBoardPage"),
  ProductionExecutionPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionExecutionPage"),
  ProductionFindingsPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionFindingsPage"),
  ProductionMaterialsPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionMaterialsPage"),
  ProductionReviewInspectionPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionReviewInspectionPage"),
  ProductionReleasePrepPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionReleasePrepPage"),
  ProductionComplianceItemsPage: lazyNamed(() => import("./pages/PlanningProductionPages"), "ProductionComplianceItemsPage"),
} as const;


const RosteringPages = {
  RosteringDashboardPage: lazyNamed(() => import("./pages/rostering/RosteringPages"), "RosteringDashboardPage"),
  RosterCalendarPage: lazyNamed(() => import("./pages/rostering/RosteringPages"), "RosterCalendarPage"),
  ManpowerPlanningBoardPage: lazyNamed(() => import("./pages/rostering/RosteringPages"), "ManpowerPlanningBoardPage"),
  MyRosterPage: lazyNamed(() => import("./pages/rostering/RosteringPages"), "MyRosterPage"),
  TrainingImpactPage: lazyNamed(() => import("./pages/rostering/RosteringPages"), "TrainingImpactPage"),
  RosterReportsPage: lazyNamed(() => import("./pages/rostering/RosteringPages"), "RosterReportsPage"),
  RosterSettingsPage: lazyNamed(() => import("./pages/rostering/RosteringPages"), "RosterSettingsPage"),
} as const;

const TechnicalRecordsPages = {
  TechnicalRecordsDashboardPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "TechnicalRecordsDashboardPage"),
  AircraftRecordsPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "AircraftRecordsPage"),
  AircraftRecordDetailPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "AircraftRecordDetailPage"),
  LogbooksPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "LogbooksPage"),
  LogbookByTailPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "LogbookByTailPage"),
  DeferralsPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "DeferralsPage"),
  DeferralDetailPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "DeferralDetailPage"),
  MaintenanceRecordsPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "MaintenanceRecordsPage"),
  MaintenanceRecordDetailPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "MaintenanceRecordDetailPage"),
  AirworthinessPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "AirworthinessPage"),
  ADRegisterPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "ADRegisterPage"),
  ADDetailPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "ADDetailPage"),
  SBRegisterPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "SBRegisterPage"),
  SBDetailPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "SBDetailPage"),
  LLPPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "LLPPage"),
  ComponentsPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "ComponentsPage"),
  ReconciliationPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "ReconciliationPage"),
  TraceabilityPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "TraceabilityPage"),
  PacksPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "PacksPage"),
  TechnicalRecordsSettingsPage: lazyNamed(() => import("./pages/TechnicalRecordsPages"), "TechnicalRecordsSettingsPage"),
} as const;


const LoginPage = lazyDefault(() => import("./pages/LoginPage"));
const ExternalProviderPortalPage = lazyDefault(() => import("./pages/externalProvider/ExternalProviderPortalPage"));
const ExternalPartnerPage = lazyDefault(() => import("./features/externalPartner/ExternalPartnerPage"));
const ExternalProviderQualityPage = lazyDefault(() => import("./pages/externalProvider/ExternalProviderQualityPage"));
const QmsSettingsPage = lazyDefault(qmsPageLoaders.settings);
const ExternalProviderDmsPage = lazyDefault(() => import("./pages/externalProvider/ExternalProviderDmsPage"));
const PlatformControlPage = lazyDefault(() => import("./pages/PlatformControlPage"));
const PlatformTenantsPage = lazyDefault(() => import("./pages/platform/PlatformTenantsPage"));
const PlatformUsersPage = lazyDefault(() => import("./pages/platform/PlatformUsersPage"));
const PlatformBillingPage = lazyDefault(() => import("./pages/platform/PlatformBillingPage"));
const PlatformAnalyticsPage = lazyDefault(() => import("./pages/platform/PlatformAnalyticsPage"));
const PlatformSecurityPage = lazyDefault(() => import("./pages/platform/PlatformSecurityPage"));
const PlatformIntegrationsPage = lazyDefault(() => import("./pages/platform/PlatformIntegrationsPage"));
const PlatformInfrastructurePage = lazyDefault(() => import("./pages/platform/PlatformInfrastructurePage"));
const PasswordResetPage = lazyDefault(() => import("./pages/PasswordResetPage"));
const DashboardPage = lazyDefault(() => import("./pages/DashboardPage"));
const ReliabilityWorkspacePage = lazyDefault(() => import("./pages/reliability/ReliabilityWorkspacePage"));
const AdminUserNewPage = lazyDefault(() => import("./pages/AdminUserNewPage"));
const AdminUserDetailPage = lazyDefault(() => import("./pages/AdminUserDetailPage"));
const AdminDashboardPage = lazyDefault(() => import("./pages/AdminDashboardPage"));
const AdminOverviewPage = lazyDefault(() => import("./pages/AdminOverviewPage"));
const AdminAmoManagementPage = lazyDefault(() => import("./pages/AdminAmoManagementPage"));
const AdminAmoAssetsPage = lazyDefault(() => import("./pages/AdminAmoAssetsPage"));
const AdminUsageSettingsPage = lazyDefault(() => import("./pages/AdminUsageSettingsPage"));
const AdminInvoicesPage = lazyDefault(() => import("./pages/AdminInvoicesPage"));
const AdminInvoiceDetailPage = lazyDefault(() => import("./pages/AdminInvoiceDetailPage"));
const EmailLogsPage = lazyDefault(() => import("./pages/EmailLogsPage"));
const EmailServerSettingsPage = lazyDefault(() => import("./pages/EmailServerSettingsPage"));
const QmsMailIdentityPage = lazyDefault(() => import("./pages/qms/QmsMailIdentityPage"));
const TrainingPage = lazyDefault(() => import("./pages/MyTrainingPage"));
const TrainingCompetencePage = lazyDefault(() => import("./pages/training/TrainingOperatingSystemPage"));
const QmsCanonicalPage = lazyDefault(() => import("./pages/qms/QmsCanonicalPage"));
const QMSTrainingUserPage = lazyDefault(() => import("./pages/QMSTrainingUserPage"));
const QualityCarsPage = lazyDefault(() => import("./pages/QualityCarsPage"));
const PublicCarInvitePage = lazyDefault(() => import("./pages/PublicCarInvitePage"));
const SubscriptionManagementPage = lazyDefault(() => import("./pages/SubscriptionManagementPage"));
const OnboardingPasswordPage = lazyDefault(() => import("./pages/OnboardingPasswordPage"));
const PublicCertificateVerificationPage = lazyDefault(() => import("./pages/PublicCertificateVerificationPage"));
const VerifyScanPage = lazyDefault(() => import("./pages/VerifyScanPage"));

const QualityAuditAssuranceDashboardPage = lazyDefault(() => import("./pages/qualityAudits/QualityAuditAssuranceDashboardPage"));
const QualityAuditsWorkspacePage = lazyDefault(qmsPageLoaders.auditWorkspace);
const QualityAuditPlanSchedulePage = lazyDefault(qmsPageLoaders.auditPlan);
const QualityAuditScopesPage = lazyDefault(qmsPageLoaders.auditScopes);
const QualityAuditRegisterPage = lazyDefault(qmsPageLoaders.auditRegister);
const QualityFindingDetailPage = lazyDefault(() => import("./pages/qualityAudits/QualityFindingDetailPage"));
const QualityAuditRecycleBinPage = lazyDefault(() => import("./pages/qualityAudits/QualityAuditRecycleBinPage"));
const QualityAuditScheduleDetailPage = lazyDefault(() => import("./pages/QualityAuditScheduleDetailPage"));
const QualityEvidenceViewerPage = lazyDefault(() => import("./pages/QualityEvidenceViewerPage"));

const ManualReaderPage = lazyDefault(() => import("./pages/manuals/ManualReaderPage"));
const ProductionWorkspacePage = lazyDefault(() => import("./pages/ProductionWorkspacePage"));
const UserProfilePage = lazyDefault(() => import("./pages/UserProfilePage"));
const AdminAccessGovernancePage = lazyDefault(() => import("./pages/AdminAccessGovernancePage"));
const MaintenanceDashboardPage = lazyDefault(() => import("./pages/maintenance/MaintenanceDashboardPage"));
const MaintenanceWorkOrdersPage = lazyDefault(() => import("./pages/maintenance/MaintenanceWorkOrdersPage"));
const MaintenanceWorkOrderDetailPage = lazyDefault(() => import("./pages/maintenance/MaintenanceWorkOrderDetailPage"));
const MaintenanceWorkPackagesPage = lazyDefault(() => import("./pages/maintenance/MaintenanceWorkPackagesPage"));
const MaintenanceDefectsPage = lazyDefault(() => import("./pages/maintenance/MaintenanceDefectsPage"));
const MaintenanceDefectDetailPage = lazyDefault(() => import("./pages/maintenance/MaintenanceDefectDetailPage"));
const MaintenanceNonRoutinesPage = lazyDefault(() => import("./pages/maintenance/MaintenanceNonRoutinesPage"));
const MaintenanceNonRoutineDetailPage = lazyDefault(() => import("./pages/maintenance/MaintenanceNonRoutineDetailPage"));
const MaintenanceInspectionsPage = lazyDefault(() => import("./pages/maintenance/MaintenanceInspectionsPage"));
const MaintenanceInspectionDetailPage = lazyDefault(() => import("./pages/maintenance/MaintenanceInspectionDetailPage"));
const MaintenancePartsToolsPage = lazyDefault(() => import("./pages/maintenance/MaintenancePartsToolsPage"));
const MaintenanceCloseoutPage = lazyDefault(() => import("./pages/maintenance/MaintenanceCloseoutPage"));
const MaintenanceReportsPage = lazyDefault(() => import("./pages/maintenance/MaintenanceReportsPage"));
const MaintenanceSettingsPage = lazyDefault(() => import("./pages/maintenance/MaintenanceSettingsPage"));

type RequireAuthProps = {
  children: React.ReactElement;
};

type RequireTenantAdminProps = {
  children: React.ReactElement;
};

type RequireQmsPermissionProps = {
  permission: string;
  children: React.ReactElement;
};

const RequireQmsPermission: React.FC<RequireQmsPermissionProps> = ({ permission, children }) => {
  if (isPlatformSuperuser()) {
    return <Navigate to="/platform/control" replace />;
  }
  if (!hasQmsRolePermission(permission)) {
    if (permission === "qms.external.view") {
      const amo = window.location.pathname.split("/")[2] || "";
      return <main style={{maxWidth:640,margin:"48px auto",padding:28,border:"1px solid #d9e2ea",borderRadius:12,lineHeight:1.6}}>
        <h1>Vendor account administration</h1>
        <p>This page is for the AMO Quality team. Your current staff account does not have access.</p>
        <p>Provider representatives should use the vendor portal to accept an invitation or sign in.</p>
        <p><Link to={`/vendor/login?amo=${encodeURIComponent(amo)}`}>Open vendor portal</Link></p>
        <p><Link to={`/maintenance/${encodeURIComponent(amo)}/login`}>Sign in with an authorized staff account</Link></p>
      </main>;
    }
    return (
      <div style={{ padding: "2rem" }}>
        You do not have permission to access this QMS page.
      </div>
    );
  }
  return children;
};

const RequireTrainingPermission: React.FC<{ permission?: string; children: React.ReactElement }> = ({ permission = "training.view", children }) => {
  if (isPlatformSuperuser()) return <Navigate to="/platform/control" replace />;
  if (!hasTrainingRolePermission(permission)) return <div style={{ padding: "2rem" }}>You do not have permission to access the Training &amp; Competence Operating System. Your personal records remain available under My Training.</div>;
  return children;
};


function inferAmoCodeFromPath(pathname: string): string | null {
  // supports:
  // /maintenance/:amoCode/login
  // /maintenance/:amoCode/admin
  // /maintenance/:amoCode/:department/...
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && parts[0] === "maintenance") {
    return parts[1] || null;
  }
  return null;
}

/**
 * RequireAuth
 * - Checks if a JWT token exists (via isAuthenticated()).
 * - If not, redirects to the correct login URL:
 *   * /maintenance/:amoCode/login when an AMO slug is present in the URL.
 *   * /login for generic access.
 * - Preserves the "from" location in state for post-login redirect.
 */
const RequireAuth: React.FC<RequireAuthProps> = ({ children }) => {
  const location = useLocation();
  const [onboardingStatus, setOnboardingStatus] = useState<OnboardingStatus | null>(
    getCachedOnboardingStatus()
  );
  const [onboardingChecked, setOnboardingChecked] = useState(
    !!getCachedOnboardingStatus()
  );
  const isAuthed = isAuthenticated();
  const isOnboardingRoute = location.pathname.includes("/onboarding");

  useEffect(() => {
    if (!isAuthed || onboardingChecked) return;
    let active = true;
    fetchOnboardingStatus()
      .then((status) => {
        if (!active) return;
        setOnboardingStatus(status);
        setOnboardingChecked(true);
      })
      .catch(() => {
        if (!active) return;
        setOnboardingChecked(true);
      });
    return () => {
      active = false;
    };
  }, [isAuthed, onboardingChecked]);

  if (!isAuthed) {
    const amoCode = inferAmoCodeFromPath(location.pathname);
    const target = amoCode ? `/maintenance/${amoCode}/login` : "/login";

    return (
      <Navigate
        to={target}
        replace
        state={{ from: location.pathname + location.search }}
      />
    );
  }

  if (!onboardingChecked && !isOnboardingRoute) {
    return <PageRouteLoading label="Preparing workspace…" />;
  }

  if (
    onboardingStatus &&
    !onboardingStatus.is_complete &&
    !isOnboardingRoute
  ) {
    const amoCode = inferAmoCodeFromPath(location.pathname) || "system";
    return <Navigate to={`/maintenance/${amoCode}/onboarding/setup`} replace />;
  }

  return children;
};

/**
 * RequireTenantAdmin
 * - Requires the user to be a superuser or AMO admin.
 * - Falls back to the AMO overview (or login) when unauthorized.
 */
const RequireTenantAdmin: React.FC<RequireTenantAdminProps> = ({ children }) => {
  const location = useLocation();
  const amoCode = inferAmoCodeFromPath(location.pathname);
  const currentUser = getCachedUser();
  const tenantAdmin = isTenantAdmin(currentUser);

  if (!currentUser) {
    const target = amoCode ? `/maintenance/${amoCode}/login` : "/login";
    return (
      <Navigate
        to={target}
        replace
        state={{ from: location.pathname + location.search }}
      />
    );
  }

  if (!tenantAdmin) {
    const fallback = amoCode
      ? getFirstAccessibleModuleRoute(amoCode, currentUser, getContext().department)
      : "/login";
    return <Navigate to={fallback} replace />;
  }

  return children;
};

const DepartmentHomeRedirect: React.FC = () => {
  const location = useLocation();
  const amoCode = inferAmoCodeFromPath(location.pathname) || "system";
  return <Navigate to={getFirstAccessibleModuleRoute(amoCode, getCachedUser(), getContext().department)} replace />;
};

const RequireFeatureAccess: React.FC<{ feature: ModuleFeature; children: React.ReactElement }> = ({ feature, children }) => {
  const location = useLocation();
  const currentUser = getCachedUser();
  const amoCode = inferAmoCodeFromPath(location.pathname) || getContext().amoSlug || getContext().amoCode || "system";
  if (!canViewFeature(getOperationalAccessUser(currentUser), feature, getContext().department)) {
    return <Navigate to={getFirstAccessibleModuleRoute(amoCode, currentUser, getContext().department)} replace />;
  }
  return children;
};

const PageRouteLoading: React.FC<{ label?: string }> = ({ label }) => <WorkspaceLoading label={label} />;

type PortalRouteErrorBoundaryInnerProps = {
  children: React.ReactNode;
  resetKey: string;
};

class PortalRouteErrorBoundaryInner extends React.Component<PortalRouteErrorBoundaryInnerProps, { hasError: boolean }> {
  constructor(props: PortalRouteErrorBoundaryInnerProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(previousProps: PortalRouteErrorBoundaryInnerProps) {
    if (previousProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: Error) {
    console.error("Portal route render failure", error);
    reportPortalError(error, {
      source: "runtime",
      title: "This page encountered a display problem",
      message: "The page can be retried safely. Records already saved to the server are not affected.",
      dedupeKey: `route-boundary:${this.props.resetKey}`,
    });
  }

  private retry = () => this.setState({ hasError: false });

  render() {
    if (this.state.hasError) {
      return (
        <div className="page-loading" role="alert">
          <div className="page-loading__card">
            <div className="page-loading__label">This page encountered a temporary display problem. Your saved records are safe.</div>
            <button type="button" className="btn btn-primary" onClick={this.retry}>Try again</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const PortalRouteErrorBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  return (
    <PortalRouteErrorBoundaryInner resetKey={`${location.pathname}${location.search}`}>
      {children}
    </PortalRouteErrorBoundaryInner>
  );
};

/**
 * AppRouter
 * - Defines all app routes.
 * - BrowserRouter is already applied in src/main.tsx.
 */
export const AppRouter: React.FC = () => {
  return (
    <PortalRouteErrorBoundary>
      <Suspense fallback={<PageRouteLoading label="Loading portal workspace…" />}>
        <Routes>

      {/* Root â†’ login */}
      <Route path="/" element={<Navigate to="/login" replace />} />

      {/* Platform login */}
      <Route path="/login" element={<LoginPage />} />
      {/* External principals are authenticated by a separate HttpOnly cookie,
          never the staff JWT or employee RequireAuth hierarchy. */}
      <Route path="/vendor/*" element={<ExternalProviderPortalPage />} />
      <Route path="/partner/:tenant/*" element={<ExternalPartnerPage />} />
      <Route path="/maintenance/:amoCode/quality/external-accounts/*"
        element={<RequireAuth><RequireQmsPermission permission="qms.external.view"><ExternalProviderQualityPage /></RequireQmsPermission></RequireAuth>} />

      {/* Document Control retains authority for external originals, legal hold,
          and disposition; this route is not subject to unrelated QMS audit roles. */}
      <Route path="/maintenance/:amoCode/doc-control/provider-evidence"
        element={<RequireAuth><ExternalProviderDmsPage /></RequireAuth>} />

      {/* Platform superuser control plane */}
      <Route
        path="/platform/control"
        element={
          <RequireAuth>
            <PlatformControlPage />
          </RequireAuth>
        }
      />

      <Route path="/platform/tenants" element={<RequireAuth><PlatformTenantsPage /></RequireAuth>} />
      <Route path="/platform/users" element={<RequireAuth><PlatformUsersPage /></RequireAuth>} />
      <Route path="/platform/billing" element={<RequireAuth><PlatformBillingPage /></RequireAuth>} />
      <Route path="/platform/analytics" element={<RequireAuth><PlatformAnalyticsPage /></RequireAuth>} />
      <Route path="/platform/security" element={<RequireAuth><PlatformSecurityPage /></RequireAuth>} />
      <Route path="/platform/integrations" element={<RequireAuth><PlatformIntegrationsPage /></RequireAuth>} />
      <Route path="/platform/infrastructure" element={<RequireAuth><PlatformInfrastructurePage /></RequireAuth>} />

      <Route
        path="/verify/certificate/:certificateNumber"
        element={<PublicCertificateVerificationPage />}
      />
      <Route path="/verify/scan" element={<VerifyScanPage />} />


      {/* AMO-specific login, e.g. /maintenance/safarilink/login */}
      <Route path="/maintenance/:amoCode/login" element={<LoginPage />} />

      {/* Password reset */}
      <Route path="/reset-password" element={<PasswordResetPage />} />

      {/* CAR invite response page (external auditees) */}
      <Route path="/car-invite" element={<PublicCarInvitePage />} />

      {/* If someone visits /maintenance/:amoCode directly, send them somewhere safe */}
      <Route
        path="/maintenance/:amoCode"
        element={<DepartmentHomeRedirect />}
      />

      {/* Admin dashboard (System Admin area) */}
      <Route
        path="/maintenance/:amoCode/admin"
        element={<Navigate to="overview" replace />}
      />

      {/* Admin - overview */}
      <Route
        path="/maintenance/:amoCode/admin/overview"
        element={
          <RequireAuth>
            <AdminOverviewPage />
          </RequireAuth>
        }
      />

      {/* Admin - AMO management */}
      <Route
        path="/maintenance/:amoCode/admin/amos"
        element={
          <RequireAuth>
            <AdminAmoManagementPage />
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/admin/amo-profile"
        element={
          <RequireAuth>
            <Navigate to="../amos" relative="path" replace />
          </RequireAuth>
        }
      />

      {/* Admin - users */}
      <Route
        path="/maintenance/:amoCode/admin/users"
        element={
          <RequireAuth>
            <AdminDashboardPage />
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/admin/users/:userId"
        element={
          <RequireAuth>
            <RequireTenantAdmin>
              <AdminUserDetailPage />
            </RequireTenantAdmin>
          </RequireAuth>
        }
      />

      {/* Admin - create user */}
      <Route
        path="/maintenance/:amoCode/admin/users/new"
        element={
          <RequireAuth>
            <AdminUserNewPage />
          </RequireAuth>
        }
      />

      <Route
        path="/maintenance/:amoCode/access-governance"
        element={
          <RequireAuth>
            <AdminAccessGovernancePage />
          </RequireAuth>
        }
      />

      {/* Admin - AMO asset setup */}
      <Route
        path="/maintenance/:amoCode/admin/amo-assets"
        element={
          <RequireAuth>
            <AdminAmoAssetsPage />
          </RequireAuth>
        }
      />

      {/* Admin - billing */}
      <Route
        path="/maintenance/:amoCode/admin/billing"
        element={
          <RequireAuth>
            <RequireTenantAdmin>
              <SubscriptionManagementPage />
            </RequireTenantAdmin>
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/admin/invoices"
        element={
          <RequireAuth>
            <RequireTenantAdmin>
              <AdminInvoicesPage />
            </RequireTenantAdmin>
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/admin/invoices/:invoiceId"
        element={
          <RequireAuth>
            <RequireTenantAdmin>
              <AdminInvoiceDetailPage />
            </RequireTenantAdmin>
          </RequireAuth>
        }
      />

      {/* Admin - usage throttling */}
      <Route
        path="/maintenance/:amoCode/admin/settings"
        element={
          <RequireAuth>
            <RequireTenantAdmin>
              <AdminUsageSettingsPage />
            </RequireTenantAdmin>
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/admin/email-logs"
        element={
          <RequireAuth>
            <EmailLogsPage />
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/admin/email-settings"
        element={
          <RequireAuth>
            <EmailServerSettingsPage />
          </RequireAuth>
        }
      />

      {/* Onboarding / password setup */}
      <Route
        path="/maintenance/:amoCode/onboarding"
        element={<Navigate to="setup" replace />}
      />
      <Route
        path="/maintenance/:amoCode/onboarding/setup"
        element={
          <RequireAuth>
            <OnboardingPasswordPage />
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/profile"
        element={
          <RequireAuth>
            <UserProfilePage />
          </RequireAuth>
        }
      />


      <Route path="/maintenance/:amoCode/my-work" element={<RequireAuth><MyWorkPage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/my-work/:section" element={<RequireAuth><MyWorkPage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/people" element={<RequireAuth><PeoplePage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/people/:section" element={<RequireAuth><PeoplePage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering" element={<RequireAuth><RequireFeatureAccess feature="rostering.dashboard"><RosteringPages.RosteringDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering/dashboard" element={<RequireAuth><RequireFeatureAccess feature="rostering.dashboard"><RosteringPages.RosteringDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering/calendar" element={<RequireAuth><RequireFeatureAccess feature="rostering.calendar"><RosteringPages.RosterCalendarPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering/planning-board" element={<RequireAuth><RequireFeatureAccess feature="rostering.planning-board"><RosteringPages.ManpowerPlanningBoardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering/my-roster" element={<RequireAuth><RequireFeatureAccess feature="rostering.my-roster"><RosteringPages.MyRosterPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering/training-impact" element={<RequireAuth><RequireFeatureAccess feature="rostering.training-impact"><RosteringPages.TrainingImpactPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering/reports" element={<RequireAuth><RequireFeatureAccess feature="rostering.reports"><RosteringPages.RosterReportsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/rostering/settings" element={<RequireAuth><RequireFeatureAccess feature="rostering.settings"><RosteringPages.RosterSettingsPage /></RequireFeatureAccess></RequireAuth>} />

      <Route path="/maintenance/:amoCode/planning" element={<RequireAuth><RequireFeatureAccess feature="planning.dashboard"><PlanningProductionPages.PlanningDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/dashboard" element={<RequireAuth><RequireFeatureAccess feature="planning.dashboard"><PlanningProductionPages.PlanningDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/utilisation-monitoring" element={<RequireAuth><RequireFeatureAccess feature="planning.utilisation-monitoring"><PlanningProductionPages.PlanningUtilisationPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/forecast-due-list" element={<RequireAuth><RequireFeatureAccess feature="planning.forecast-due-list"><PlanningProductionPages.PlanningForecastPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/amp" element={<RequireAuth><RequireFeatureAccess feature="planning.amp"><PlanningProductionPages.PlanningAmpPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/task-library" element={<RequireAuth><RequireFeatureAccess feature="planning.task-library"><PlanningProductionPages.PlanningTaskLibraryPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/ad-sb-eo-control" element={<RequireAuth><RequireFeatureAccess feature="planning.ad-sb-eo-control"><PlanningProductionPages.PlanningAdSbPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/work-packages" element={<RequireAuth><RequireFeatureAccess feature="planning.work-packages"><PlanningProductionPages.PlanningWorkPackagesPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/work-orders" element={<RequireAuth><RequireFeatureAccess feature="planning.work-orders"><PlanningProductionPages.PlanningWorkOrdersPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/deferments" element={<RequireAuth><RequireFeatureAccess feature="planning.deferments"><PlanningProductionPages.PlanningDefermentsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/non-routine-review" element={<RequireAuth><RequireFeatureAccess feature="planning.non-routine-review"><PlanningProductionPages.PlanningNonRoutinePage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/watchlists" element={<RequireAuth><RequireFeatureAccess feature="planning.watchlists"><PlanningProductionPages.WatchlistsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/publication-review" element={<RequireAuth><RequireFeatureAccess feature="planning.publication-review"><PlanningProductionPages.PublicationReviewPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/planning/compliance-actions" element={<RequireAuth><RequireFeatureAccess feature="planning.compliance-actions"><PlanningProductionPages.ComplianceActionsPage /></RequireFeatureAccess></RequireAuth>} />

      <Route path="/maintenance/:amoCode/production/dashboard" element={<RequireAuth><RequireFeatureAccess feature="production.dashboard"><PlanningProductionPages.ProductionDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/control-board" element={<RequireAuth><RequireFeatureAccess feature="production.control-board"><PlanningProductionPages.ProductionControlBoardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/work-order-execution" element={<RequireAuth><RequireFeatureAccess feature="production.work-order-execution"><PlanningProductionPages.ProductionExecutionPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/findings" element={<RequireAuth><RequireFeatureAccess feature="production.findings"><PlanningProductionPages.ProductionFindingsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/materials" element={<RequireAuth><RequireFeatureAccess feature="production.materials"><PlanningProductionPages.ProductionMaterialsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/review-inspection" element={<RequireAuth><RequireFeatureAccess feature="production.review-inspection"><PlanningProductionPages.ProductionReviewInspectionPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/release-prep" element={<RequireAuth><RequireFeatureAccess feature="production.release-prep"><PlanningProductionPages.ProductionReleasePrepPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/compliance-items" element={<RequireAuth><RequireFeatureAccess feature="production.compliance-items"><PlanningProductionPages.ProductionComplianceItemsPage /></RequireFeatureAccess></RequireAuth>} />


      <Route
        path="/maintenance/:amoCode/production"
        element={
          <RequireAuth>
            <Navigate to="dashboard" replace />
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/production/workspace"
        element={
          <RequireAuth>
            <ProductionWorkspacePage />
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/production/fleet"
        element={
          <RequireAuth>
            <ProductionWorkspacePage />
          </RequireAuth>
        }
      />
      <Route
        path="/maintenance/:amoCode/production/fleet/:tailId"
        element={
          <RequireAuth>
            <ProductionWorkspacePage />
          </RequireAuth>
        }
      />

      <Route path="/production" element={<RequireAuth><ProductionWorkspacePage /></RequireAuth>} />
      <Route path="/production/fleet" element={<RequireAuth><ProductionWorkspacePage /></RequireAuth>} />
      <Route path="/production/fleet/:tailId" element={<RequireAuth><ProductionWorkspacePage /></RequireAuth>} />

      <Route path="/maintenance/:amoCode/maintenance" element={<RequireAuth><RequireFeatureAccess feature="maintenance.dashboard"><MaintenanceDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/dashboard" element={<RequireAuth><RequireFeatureAccess feature="maintenance.dashboard"><MaintenanceDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/work-orders" element={<RequireAuth><RequireFeatureAccess feature="maintenance.work-orders"><MaintenanceWorkOrdersPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/work-orders/:woId" element={<RequireAuth><RequireFeatureAccess feature="maintenance.work-orders"><MaintenanceWorkOrderDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/work-packages" element={<RequireAuth><RequireFeatureAccess feature="maintenance.work-packages"><MaintenanceWorkPackagesPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/defects" element={<RequireAuth><RequireFeatureAccess feature="maintenance.defects"><MaintenanceDefectsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/defects/:defectId" element={<RequireAuth><RequireFeatureAccess feature="maintenance.defects"><MaintenanceDefectDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/non-routines" element={<RequireAuth><RequireFeatureAccess feature="maintenance.non-routines"><MaintenanceNonRoutinesPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/non-routines/:nrId" element={<RequireAuth><RequireFeatureAccess feature="maintenance.non-routines"><MaintenanceNonRoutineDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/inspections" element={<RequireAuth><RequireFeatureAccess feature="maintenance.inspections"><MaintenanceInspectionsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/inspections/:inspectionId" element={<RequireAuth><RequireFeatureAccess feature="maintenance.inspections"><MaintenanceInspectionDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/parts-tools" element={<RequireAuth><RequireFeatureAccess feature="maintenance.parts-tools"><MaintenancePartsToolsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/closeout" element={<RequireAuth><RequireFeatureAccess feature="maintenance.closeout"><MaintenanceCloseoutPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/reports" element={<RequireAuth><RequireFeatureAccess feature="maintenance.reports"><MaintenanceReportsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/maintenance/settings" element={<RequireAuth><RequireFeatureAccess feature="maintenance.settings"><MaintenanceSettingsPage /></RequireFeatureAccess></RequireAuth>} />

      <Route path="/maintenance/:amoCode/production/records" element={<RequireAuth><RequireFeatureAccess feature="production.records.dashboard"><TechnicalRecordsPages.TechnicalRecordsDashboardPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/aircraft" element={<RequireAuth><RequireFeatureAccess feature="production.records.aircraft"><TechnicalRecordsPages.AircraftRecordsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/aircraft/:tailId" element={<RequireAuth><RequireFeatureAccess feature="production.records.aircraft"><TechnicalRecordsPages.AircraftRecordDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/logbooks" element={<RequireAuth><RequireFeatureAccess feature="production.records.logbooks"><TechnicalRecordsPages.LogbooksPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/logbooks/:tailId" element={<RequireAuth><RequireFeatureAccess feature="production.records.logbooks"><TechnicalRecordsPages.LogbookByTailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/deferrals" element={<RequireAuth><RequireFeatureAccess feature="production.records.deferrals"><TechnicalRecordsPages.DeferralsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/deferrals/:deferralId" element={<RequireAuth><RequireFeatureAccess feature="production.records.deferrals"><TechnicalRecordsPages.DeferralDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/maintenance-records" element={<RequireAuth><RequireFeatureAccess feature="production.records.maintenance-records"><TechnicalRecordsPages.MaintenanceRecordsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/maintenance-records/:recordId" element={<RequireAuth><RequireFeatureAccess feature="production.records.maintenance-records"><TechnicalRecordsPages.MaintenanceRecordDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/airworthiness" element={<RequireAuth><RequireFeatureAccess feature="production.records.airworthiness"><TechnicalRecordsPages.AirworthinessPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/airworthiness/ad" element={<RequireAuth><RequireFeatureAccess feature="production.records.airworthiness"><TechnicalRecordsPages.ADRegisterPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/airworthiness/ad/:adId" element={<RequireAuth><RequireFeatureAccess feature="production.records.airworthiness"><TechnicalRecordsPages.ADDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/airworthiness/sb" element={<RequireAuth><RequireFeatureAccess feature="production.records.airworthiness"><TechnicalRecordsPages.SBRegisterPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/airworthiness/sb/:sbId" element={<RequireAuth><RequireFeatureAccess feature="production.records.airworthiness"><TechnicalRecordsPages.SBDetailPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/llp" element={<RequireAuth><RequireFeatureAccess feature="production.records.llp-components"><TechnicalRecordsPages.LLPPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/components" element={<RequireAuth><RequireFeatureAccess feature="production.records.llp-components"><TechnicalRecordsPages.ComponentsPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/reconciliation" element={<RequireAuth><RequireFeatureAccess feature="production.records.reconciliation"><TechnicalRecordsPages.ReconciliationPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/traceability" element={<RequireAuth><RequireFeatureAccess feature="production.records.traceability"><TechnicalRecordsPages.TraceabilityPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/packs" element={<RequireAuth><RequireFeatureAccess feature="production.records.packs"><TechnicalRecordsPages.PacksPage /></RequireFeatureAccess></RequireAuth>} />
      <Route path="/maintenance/:amoCode/production/records/settings" element={<RequireAuth><RequireFeatureAccess feature="production.records.settings"><TechnicalRecordsPages.TechnicalRecordsSettingsPage /></RequireFeatureAccess></RequireAuth>} />


      {/* Canonical Quality route surface. Register, workflow, reporting, feedback, and archive views are remastered in QmsCanonicalPage. */}
      <Route
        path="/maintenance/:amoCode/quality"
        element={
          <RequireAuth>
            <RequireQmsPermission permission="qms.dashboard.view">
              <QmsCanonicalPage />
            </RequireQmsPermission>
          </RequireAuth>
        }
      />

      <Route path="/maintenance/:amoCode/quality/documents/reader/:docId/revisions/:revId/view" element={<RequireAuth><RequireQmsPermission permission="qms.document.view"><ManualReaderPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/documents/:docId/revisions/:revId/view" element={<RequireAuth><RequireQmsPermission permission="qms.document.view"><ManualReaderPage /></RequireQmsPermission></RequireAuth>} />

      <Route path="/maintenance/:amoCode/quality/audits" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditAssuranceDashboardPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/dashboard" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditAssuranceDashboardPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/workspace" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditsWorkspacePage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/program" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/program/:programmeId/items/:itemId/schedule" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/checklists" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/templates" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><Navigate to="../checklists" relative="path" replace /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/new" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><Navigate to="../plan?create=1" relative="path" replace /></RequireQmsPermission></RequireAuth>} />
      {/* Authoritative schedule create/edit (weekend confirmation lives here). Do not redirect to calendar. */}
      <Route path="/maintenance/:amoCode/quality/audits/plan" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditPlanSchedulePage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/scopes" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditScopesPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/schedule" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><Navigate to="../plan" relative="path" replace /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/register" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditRegisterPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/findings-actions" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><Navigate to="../register?tab=findings" replace /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/bin" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditRecycleBinPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/audits/schedules/:scheduleId" element={<RequireAuth><RequireQmsPermission permission="qms.audit.view"><QualityAuditScheduleDetailPage /></RequireQmsPermission></RequireAuth>} />

      <Route path="/maintenance/:amoCode/quality/findings" element={<RequireAuth><RequireQmsPermission permission="qms.finding.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/findings/register" element={<RequireAuth><RequireQmsPermission permission="qms.finding.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/findings/:findingId/overview" element={<RequireAuth><RequireQmsPermission permission="qms.finding.view"><QualityFindingDetailPage /></RequireQmsPermission></RequireAuth>} />

      <Route path="/maintenance/:amoCode/quality/cars" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/register" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/new" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/overdue" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/due-soon" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/awaiting-auditee" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/awaiting-quality-review" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/awaiting-effectiveness-review" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/closed" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/cars/:carId/*" element={<RequireAuth><RequireQmsPermission permission="qms.car.view"><QualityCarsPage /></RequireQmsPermission></RequireAuth>} />

      {/* Dedicated Training & Competence route surface. Keep these before the generic /quality/* route so training never falls into the canonical Quality table reader. */}
      <Route path="/maintenance/:amoCode/training/competence" element={<RequireAuth><RequireTrainingPermission><TrainingCompetencePage /></RequireTrainingPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/training/competence/people/:userId/*" element={<RequireAuth><RequireTrainingPermission permission="training.people.view"><QMSTrainingUserPage /></RequireTrainingPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/training/competence/*" element={<RequireAuth><RequireTrainingPermission><TrainingCompetencePage /></RequireTrainingPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/training" element={<RequireAuth><TrainingPage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/training/*" element={<RequireAuth><TrainingPage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/:department/training" element={<RequireAuth><TrainingPage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/:department/training/*" element={<RequireAuth><TrainingPage /></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/evidence-vault" element={<RequireAuth><RequireQmsPermission permission="qms.evidence.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/evidence-vault/search" element={<RequireAuth><RequireQmsPermission permission="qms.evidence.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/evidence-vault/audit-packages" element={<RequireAuth><RequireQmsPermission permission="qms.evidence.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/evidence-vault/immutable-archive" element={<RequireAuth><RequireQmsPermission permission="qms.evidence.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/evidence-vault/:evidenceId" element={<RequireAuth><RequireQmsPermission permission="qms.evidence.view"><QualityEvidenceViewerPage /></RequireQmsPermission></RequireAuth>} />


      <Route path="/maintenance/:amoCode/quality/mail-identity/*" element={<RequireAuth><RequireQmsPermission permission="qms.settings.view"><QmsMailIdentityPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/settings/*" element={<RequireAuth><RequireQmsPermission permission="qms.settings.view"><QmsSettingsPage /></RequireQmsPermission></RequireAuth>} />

      {/* Provider scope is a governed cross-functional read surface. Technical
          and Safety managers may inspect supplier qualification without the
          broader QMS dashboard capability or any Quality decision rights. */}
      <Route path="/maintenance/:amoCode/quality/suppliers/*"
        element={<RequireAuth><RequireQmsPermission permission="qms.supplier.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />
      <Route path="/maintenance/:amoCode/quality/*" element={<RequireAuth><RequireQmsPermission permission="qms.dashboard.view"><QmsCanonicalPage /></RequireQmsPermission></RequireAuth>} />

      <Route path="/maintenance/:amoCode/reliability/*" element={<RequireAuth><ReliabilityWorkspacePage /></RequireAuth>} />

      {/* Department dashboard, e.g. /maintenance/safarilink/maintenance */}
      <Route
        path="/maintenance/:amoCode/:department"
        element={
          <RequireAuth>
            <DashboardPage />
          </RequireAuth>
        }
      />

      {/* Catch-all â†’ login */}
      <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    </PortalRouteErrorBoundary>
  );
};

export default AppRouter;
