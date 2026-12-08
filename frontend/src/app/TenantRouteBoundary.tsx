import { getFirstAccessibleModuleRoute } from "../utils/roleAccess";
import { userBelongsToTenant } from "../utils/tenantAccess";
import { userHasQmsRolePermission } from "./routeGuards";
import { buildPortalNavigation, flattenPortalNavigation } from "./portalRouteManifest";
import React, { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";

import {
  getCachedUser,
  getContext,
  normalizeDepartmentCode,
} from "../services/auth";
import {
  fetchAdminProfileState,
  onAdminProfileChange,
  readCachedAdminProfileState,
  type AdminProfileState,
} from "../services/adminProfileMode";
import {
  getAllowedDepartments,
  getAssignedDepartment,
  getOperationalAccessUser,
  isDepartmentId,
  type DepartmentId,
} from "../utils/departmentAccess";

const DepartmentLayout = React.lazy(() => import("../components/Layout/DepartmentLayout"));

const DEPARTMENT_SEGMENTS = new Set<DepartmentId>([
  "planning",
  "production",
  "maintenance",
  "document-control",
  "quality",
  "reliability",
  "safety",
  "stores",
  "workshops",
  "procurement",
  "admin",
]);

function segments(pathname: string): string[] {
  return pathname.split("/").filter(Boolean).map((value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  });
}

function canonicalTenantSlug(): string | null {
  const context = getContext();
  const user = getCachedUser();
  return user?.amo_slug || user?.amo_code || context.amoSlug || context.amoCode || null;
}

function isPublicTenantRoute(parts: string[]): boolean {
  return parts[2] === "login";
}

function routeDepartment(parts: string[]): DepartmentId | null {
  const segment = normalizeDepartmentCode(parts[2] || "");
  if (segment === "ehm") return "reliability";
  if (segment && DEPARTMENT_SEGMENTS.has(segment as DepartmentId) && isDepartmentId(segment)) {
    return segment;
  }
  return null;
}

function sameTenant(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

const TenantRouteBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const routeParts = useMemo(() => segments(location.pathname), [location.pathname]);
  const currentUser = getCachedUser();
  const isTenantRoute = routeParts[0] === "maintenance" && Boolean(routeParts[1]);
  const isPublicRoute = isTenantRoute && isPublicTenantRoute(routeParts);
  const routeTenant = isTenantRoute ? routeParts[1] : "";
  const isAdminRoute = isTenantRoute && routeParts[2] === "admin";
  const cachedAdminState = routeTenant ? readCachedAdminProfileState(routeTenant) : null;
  const [adminState, setAdminState] = useState<AdminProfileState | null>(cachedAdminState);
  const [adminStateResolved, setAdminStateResolved] = useState(Boolean(cachedAdminState && (!cachedAdminState.active || cachedAdminState.capability_codes)));
  const [adminStateError, setAdminStateError] = useState(false);

  useEffect(() => {
    if (!isTenantRoute || isPublicRoute || !currentUser || !userBelongsToTenant(currentUser, routeTenant)) {
      setAdminState(null);
      setAdminStateResolved(true);
      return;
    }

    let active = true;
    setAdminStateError(false);
    const applyState = (state: AdminProfileState) => {
      if (!active) return;
      setAdminState(state);
      setAdminStateResolved(true);
    };

    const cached = readCachedAdminProfileState(routeTenant);
    if (cached && (!cached.active || cached.capability_codes)) applyState(cached);
    else setAdminStateResolved(false);

    const unsubscribe = onAdminProfileChange(({ amoCode, userId, state }) => {
      if (userId !== currentUser.id) return;
      if (sameTenant(amoCode, routeTenant)) applyState(state);
    });

    fetchAdminProfileState(routeTenant)
      .then(applyState)
      .catch(() => { if (active) { setAdminStateError(true); setAdminStateResolved(true); } });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [currentUser?.id, isPublicRoute, isTenantRoute, routeTenant]);

  if (!isTenantRoute || isPublicRoute || !currentUser) return <>{children}</>;

  if (currentUser.is_superuser || currentUser.role === "SUPERUSER") {
    return <Navigate to="/platform/control" replace state={{ blockedTenantPath: location.pathname }} />;
  }

  const canonicalTenant = canonicalTenantSlug();
  if (!canonicalTenant) return <Navigate to="/login" replace />;
  if (!userBelongsToTenant(currentUser, routeTenant)) {
    return <Navigate to={`/maintenance/${encodeURIComponent(canonicalTenant)}`} replace state={{ blockedTenantPath: location.pathname }} />;
  }

  const assigned = getAssignedDepartment(currentUser, getContext().department);
  const operationalUser = getOperationalAccessUser(currentUser);
  const normalAllowed = getAllowedDepartments(operationalUser, assigned).filter(
    (department): department is Exclude<DepartmentId, "admin"> => department !== "admin",
  );
  const adminActive = adminState?.active && adminState.eligible && adminState.tenant_id === currentUser.amo_id;
  const allowed = adminActive ? [...DEPARTMENT_SEGMENTS].filter(department => department !== "admin") : normalAllowed;
  const home = getFirstAccessibleModuleRoute(canonicalTenant, currentUser, assigned);
  if (!adminStateResolved) {
    return (
      <div className="page-loading" role="status" aria-live="polite">
        <div className="page-loading__card">Confirming tenant access…</div>
      </div>
    );
  }
  if (adminStateError && !userHasQmsRolePermission(currentUser, "qms.dashboard.view") && (isAdminRoute || routeParts[2] === "quality" || routeParts[2] === "qms")) {
    return <div className="page-loading" role="alert"><div className="page-loading__card">Tenant access could not be verified. <button type="button" onClick={() => window.location.reload()}>Retry access check</button></div></div>;
  }

  if (routeParts.length === 2) return <Navigate to={home} replace />;

  if (isAdminRoute) {
    if (!adminState?.eligible || !adminState.active) {
      return <Navigate to={home} replace state={{ blockedAdminPath: location.pathname }} />;
    }
    return <>{children}</>;
  }

  if ((routeParts[2] === "quality" || routeParts[2] === "qms") && !userHasQmsRolePermission(currentUser, "qms.dashboard.view")) {
    if (allowed.includes("quality")) {
      const destinations = flattenPortalNavigation(buildPortalNavigation({ amoCode: canonicalTenant, user: currentUser, activeDepartment: "quality" }))
        .filter(item => item.id !== "home" && !item.children?.length);
      // Module entry is available without elevation. Each operational screen
      // and API still requires its own server-issued capability.
      if (routeParts.length > 3 && destinations.some(item => location.pathname === item.path || location.pathname.startsWith(`${item.path}/`))) return <>{children}</>;
      return <React.Suspense fallback={<div role="status">Opening QMS…</div>}><DepartmentLayout amoCode={canonicalTenant} activeDepartment="quality"><section className="page-section"><h1>QMS</h1>
        {destinations.length ? <><p>Choose an available Quality workspace.</p><ul>{destinations.map(item => <li key={item.id}><Link to={item.path}>{item.label}</Link></li>)}</ul></>
          : <><p>Your account can open QMS, but has no operational Quality permissions assigned.</p><p>Ask your tenant administrator to assign a Quality access profile for your responsibilities.</p></>}
      </section></DepartmentLayout></React.Suspense>;
    }
    const fallback = `/maintenance/${encodeURIComponent(canonicalTenant)}/profile`;
    return <Navigate to={home.endsWith("/quality") ? fallback : home} replace />;
  }
  const requestedDepartment = routeDepartment(routeParts);
  if (requestedDepartment && requestedDepartment !== "admin" && !allowed.includes(requestedDepartment)) {
    return <Navigate to={home} replace state={{ blockedDepartmentPath: location.pathname }} />;
  }

  return <>{children}</>;
};

export default TenantRouteBoundary;
