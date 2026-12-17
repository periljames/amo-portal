import "../../pages/my-work/staff-work.css";
import { useWorkforcePermissions } from "../../hooks/useWorkforcePermissions";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
} from "react";
import PortalUpdateMenuItem from "../feedback/PortalUpdateMenuItem";
import { Link, useLocation, useNavigate } from "react-router-dom";
import PortalErrorBoundary from "../feedback/PortalErrorBoundary";
import "../../styles/qms-workspace-usability.css";
import "../../styles/qms-mobile.css";
import {
  BarChart3,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  CreditCard,
  Factory,
  FileText,
  Gauge,
  GraduationCap,
  Grid2X2,
  Home,
  LogOut,
  Mail,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  User,
  Users,
  Warehouse,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";

import {
  buildPortalNavigation,
  flattenPortalNavigation,
  isPortalPathActive,
  portalNavItemHasActiveDescendant,
  type PortalNavGroup,
  type PortalNavIcon,
  type PortalNavItem,
} from "../../app/portalRouteManifest";
import {
  endSession,
  getCachedUser,
} from "../../services/auth";
import {
  activateAdminProfile,
  deactivateAdminProfile,
  fetchAdminProfileState,
  onAdminProfileChange,
  readCachedAdminProfileState,
  type AdminProfileState,
  type AdminViewPeriod,
} from "../../services/adminProfileMode";
import { useColorScheme } from "../../hooks/useColorScheme";
import { usePortalAppearance } from "../../hooks/usePortalAppearance";
import { BrandContext } from "../Brand/BrandContext";
import { BrandLogo } from "../Brand/BrandLogo";
import { BrandProvider } from "../Brand/BrandProvider";
import LiveStatusIndicator from "../realtime/LiveStatusIndicator";
import { MessagingHeaderLaunchers } from "../messaging/MessagingHub";
import { currentPortalApp, getPortalApps } from "../../app/portalApps";
const PortalAppSelector = lazy(() => import("./PortalAppSelector"));

type Props = {
  amoCode: string;
  activeDepartment: string;
  children: React.ReactNode;
  showPollingErrorBanner?: boolean;
};

type AccentId = "tenant" | "blue" | "teal" | "green" | "amber" | "violet";

type NavBranchProps = {
  item: PortalNavItem;
  pathname: string;
  search: string;
  level: 0 | 1 | 2;
  expanded: Set<string>;
  favourites: Set<string>;
  onToggle: (id: string) => void;
  onFavourite: (item: PortalNavItem) => void;
  onNavigate: (path: string) => void;
};

const SIDEBAR_MIN = 236;
const SIDEBAR_MAX = 420;
const SIDEBAR_DEFAULT = 284;
const MAX_RECENT = 7;

const ICONS: Record<PortalNavIcon, LucideIcon> = {
  home: Home,
  work: ClipboardCheck,
  calendar: CalendarDays,
  planning: CalendarDays,
  production: Factory,
  maintenance: Wrench,
  quality: ShieldCheck,
  documents: FileText,
  records: BookOpen,
  rostering: CalendarDays,
  training: GraduationCap,
  reliability: Gauge,
  stores: Warehouse,
  safety: ShieldCheck,
  workshops: Wrench,
  settings: Settings,
  users: Users,
  billing: CreditCard,
  mail: Mail,
  chart: BarChart3,
};

const ACCENTS: Array<{ id: AccentId; label: string }> = [
  { id: "tenant", label: "Tenant" },
  { id: "blue", label: "Blue" },
  { id: "teal", label: "Teal" },
  { id: "green", label: "Green" },
  { id: "amber", label: "Amber" },
  { id: "violet", label: "Violet" },
];

function clampSidebarWidth(value: number): number {
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(value)));
}

function readPreference(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writePreference(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* Current navigation stays usable when preference storage is unavailable. */ }
}

function readBoolean(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  const value = readPreference(key);
  return value === null ? fallback : value === "1";
}

function readWidth(key: string): number {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT;
  const saved = readPreference(key);
  if (saved === null) return SIDEBAR_DEFAULT;
  const value = Number(saved);
  return Number.isFinite(value) ? clampSidebarWidth(value) : SIDEBAR_DEFAULT;
}

function readStringArray(key: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(readPreference(key) || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function labelForDepartment(value: string): string {
  const labels: Record<string, string> = {
    "admin-amos": "AMO Management",
    "admin-assets": "AMO Assets & Setup",
    "admin-users": "User Management",
    "admin-overview": "Administration Overview",
    planning: "Planning",
    production: "Production",
    maintenance: "Maintenance",
    quality: "Quality & Compliance",
    "document-control": "Document Control",
    reliability: "Reliability",
    safety: "Safety Management",
    stores: "Procurement & Stores",
    workshops: "Workshops",
    admin: "Administration",
  };
  return labels[value] || value.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function leafItems(groups: PortalNavGroup[]): PortalNavItem[] {
  const flattened = flattenPortalNavigation(groups);
  const seen = new Set<string>();
  return flattened.filter((item) => {
    if (item.children?.length || seen.has(item.path)) return false;
    seen.add(item.path);
    return true;
  });
}

function NavBranch({
  item,
  pathname,
  search,
  level,
  expanded,
  favourites,
  onToggle,
  onFavourite,
  onNavigate,
}: NavBranchProps): React.ReactElement {
  const active = isPortalPathActive(pathname, item, search);
  const isLeaf = !item.children?.length;
  const expandOnLabel = /\/(?:quality|qms)(?:\/|$)/.test(pathname);
  const workspaceOpen = Boolean(
    new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("workspace"),
  );
  // Query workspaces live under Quality pathname with no sidebar leaf — still mark the department.
  const queryWorkspaceChild =
    !isLeaf
    && active
    && workspaceOpen
    && /\/quality$/i.test((item.path.split("?")[0] || "").replace(/\/$/, ""));
  const childActive =
    portalNavItemHasActiveDescendant(item, pathname, search) || queryWorkspaceChild;
  // Expand state is user/auto driven — do not force-open when a descendant is active,
  // or Collapse becomes a no-op on first-child routes.
  const open = !item.children?.length ? false : expanded.has(item.id);
  const Icon = level === 0 && item.icon ? ICONS[item.icon] : null;
  const nextLevel = Math.min(2, level + 1) as 0 | 1 | 2;

  return (
    <div className={`tenant-nav__branch tenant-nav__branch--level-${level}`}>
      <div className={`tenant-nav__row${active && isLeaf ? " is-active" : ""}${childActive ? " has-active-child" : ""}${isLeaf ? " is-leaf" : ""}`}>
        <button
          type="button"
          className="tenant-nav__link"
          data-preload-route={isLeaf || !expandOnLabel ? item.path : undefined}
          onClick={() => !isLeaf && expandOnLabel ? onToggle(item.id) : onNavigate(item.path)}
          aria-label={!isLeaf && expandOnLabel ? `${open ? "Collapse" : "Expand"} ${item.label}` : undefined}
          aria-expanded={!isLeaf && expandOnLabel ? open : undefined}
          aria-controls={!isLeaf && expandOnLabel ? `tenant-nav-children-${item.id}` : undefined}
          aria-current={active && isLeaf ? "page" : undefined}
          title={item.label}
        >
          {Icon ? <Icon size={17} strokeWidth={2} aria-hidden="true" /> : <span className="tenant-nav__rail" aria-hidden="true" />}
          <span>{item.label}</span>
          {!isLeaf && expandOnLabel ? <ChevronRight size={15} className={`tenant-nav__branch-chevron${open ? " is-open" : ""}`} aria-hidden="true"/> : null}
        </button>
        {isLeaf ? (
          <button
            type="button"
            className={`tenant-nav__favourite${favourites.has(item.id) ? " is-selected" : ""}`}
            onClick={() => onFavourite(item)}
            aria-label={`${favourites.has(item.id) ? "Remove" : "Add"} ${item.label} ${favourites.has(item.id) ? "from" : "to"} favourites`}
            aria-pressed={favourites.has(item.id)}
            title={favourites.has(item.id) ? "Remove favourite" : "Add favourite"}
          >
            <Star size={13} fill={favourites.has(item.id) ? "currentColor" : "none"} aria-hidden="true" />
          </button>
        ) : !expandOnLabel ? <button type="button" className="tenant-nav__expand" onClick={() => onToggle(item.id)} aria-label={`${open ? "Collapse" : "Expand"} ${item.label}`} aria-expanded={open} aria-controls={`tenant-nav-children-${item.id}`}><ChevronRight size={15} style={{transform:open?"rotate(90deg)":undefined}} aria-hidden="true"/></button> : null}
      </div>
      {open && item.children?.length ? (
        <div id={`tenant-nav-children-${item.id}`} className="tenant-nav__children">
          {item.children.map((child) => (
            <NavBranch
              key={child.id}
              item={child}
              pathname={pathname}
              search={search}
              level={nextLevel}
              expanded={expanded}
              favourites={favourites}
              onToggle={onToggle}
              onFavourite={onFavourite}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function NavigationGroups({
  groups,
  pathname,
  search,
  expanded,
  favourites,
  onToggle,
  onFavourite,
  onNavigate,
}: {
  groups: PortalNavGroup[];
  pathname: string;
  search: string;
  expanded: Set<string>;
  favourites: Set<string>;
  onToggle: (id: string) => void;
  onFavourite: (item: PortalNavItem) => void;
  onNavigate: (path: string) => void;
}): React.ReactElement {
  const [collapsedOverrides, setCollapsedOverrides] = useState<Record<string, boolean>>({});
  const collapsedGroups = useMemo(() => new Set(groups
    .filter((group) => collapsedOverrides[group.id] ?? (
      group.id.startsWith("admin-")
      && !group.items.some((item) => isPortalPathActive(pathname, item, search)
        || portalNavItemHasActiveDescendant(item, pathname, search))
    ))
    .map((group) => group.id)), [collapsedOverrides, groups, pathname, search]);
  return (
    <nav id="tenant-navigation" className="tenant-nav" aria-label="Portal navigation">
      {groups.map((group) => (
        <section key={group.id} className="tenant-nav__group" aria-labelledby={`tenant-nav-${group.id}`}>
          <h2 id={`tenant-nav-${group.id}`}><button type="button"
            aria-expanded={!collapsedGroups.has(group.id)} aria-controls={`tenant-nav-items-${group.id}`}
            onClick={() => setCollapsedOverrides((previous) => ({
              ...previous,
              [group.id]: !collapsedGroups.has(group.id),
            }))}>{group.label}<ChevronDown size={14} aria-hidden /></button></h2>
          <div id={`tenant-nav-items-${group.id}`} className="tenant-nav__items" hidden={collapsedGroups.has(group.id)}>
            {group.id === "search-results" && !group.items.length ? <p className="tenant-nav__empty" role="status">No pages match your search. Try another name.</p> : null}
            {group.items.map((item) => (
              <NavBranch
                key={item.id}
                item={item}
                pathname={pathname}
                search={search}
                level={0}
                expanded={expanded}
                favourites={favourites}
                onToggle={onToggle}
                onFavourite={onFavourite}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        </section>
      ))}
    </nav>
  );
}

const DepartmentLayoutImpl: React.FC<Props> = ({
  amoCode,
  activeDepartment,
  children,
  showPollingErrorBanner = false,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const currentUser = getCachedUser();
  const standingAdmin = Boolean(
    currentUser && !currentUser.is_superuser
    && (currentUser.is_amo_admin || currentUser.role === "AMO_ADMIN"),
  );
  const identity = `${currentUser?.id || "anon"}:${currentUser?.amo_id || amoCode}`;
  const pinnedKey = `amo_sidebar_pinned:${identity}`;
  const widthKey = `amo_sidebar_width:${identity}`;
  const accentKey = `amo_portal_accent:${identity}`;
  const recentKey = `amo_portal_recent:${identity}`;
  const favouritesKey = `amo_portal_favourites:${identity}`;
  const { scheme, setScheme } = useColorScheme();
  const { density, setDensity, motion, setMotion } = usePortalAppearance();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);
  const [pinned, setPinned] = useState(() => readBoolean(pinnedKey, false));
  const [wideNavigation, setWideNavigation] = useState(() => window.matchMedia("(min-width: 901px)").matches);
  const pinnedVisible = pinned && wideNavigation;
  const [sidebarWidth, setSidebarWidth] = useState(() => readWidth(widthKey));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [profileOpen, setProfileOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [recentPaths, setRecentPaths] = useState<string[]>(() => readStringArray(recentKey));
  const [favourites, setFavourites] = useState<Set<string>>(() => new Set(readStringArray(favouritesKey)));
  const [accent, setAccent] = useState<AccentId>(() => {
    if (typeof window === "undefined") return "tenant";
    const saved = readPreference(accentKey) as AccentId | null;
    return ACCENTS.some((item) => item.id === saved) ? (saved as AccentId) : "tenant";
  });
  const [adminProfile, setAdminProfile] = useState<AdminProfileState | null>(() => readCachedAdminProfileState(amoCode));
  const [adminProfileBusy, setAdminProfileBusy] = useState(false);
  const [adminProfileError, setAdminProfileError] = useState<string | null>(null);
  const [adminViewPeriod, setAdminViewPeriod] = useState<AdminViewPeriod>("FOUR_HOURS");
  const profileRef = useRef<HTMLDivElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 901px)");
    const update = () => { setWideNavigation(media.matches); setDrawerOpen(false); };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const workforcePermissions = useWorkforcePermissions();
  const workforceCanView = Boolean(
    workforcePermissions.isSuccess
    && (workforcePermissions.data?.permissions || []).includes("workforce.view_sensitive"),
  );
  const navigation = useMemo(
    () => buildPortalNavigation({
      amoCode,
      user: currentUser,
      contextDepartment: activeDepartment,
      activeDepartment,
      pathname: location.pathname,
      adminModeActive: Boolean(adminProfile?.active),
      workforceCanView,
    }),
    [activeDepartment, adminProfile, amoCode, currentUser, location.pathname, workforceCanView],
  );
  const apps = getPortalApps({amoCode,workforceCanView,user:currentUser,contextDepartment:activeDepartment,adminModeActive:Boolean(adminProfile?.active)});
  const activeApp = currentPortalApp(apps, location.pathname);
  const openApps = () => { setDrawerOpen(false); setProfileOpen(false); setAppsOpen(true); };
  const closeApps = () => {setAppsOpen(false);requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('.tenant-shell__topbar button[aria-label="Switch app"]')?.focus({preventScroll:true}));};
  const leaves = useMemo(() => leafItems(navigation), [navigation]);
  const homePath = activeApp?.path || navigation[0]?.items.find((item) => item.id === "home")?.path || `/maintenance/${encodeURIComponent(amoCode)}`;
  const personalWorkRoot = `/maintenance/${encodeURIComponent(amoCode)}/my-work`;
  const assignedWorkPath = personalWorkRoot;
  const canOverseeWork = (workforcePermissions.data?.permissions || []).some(p => ["roster.view_department", "roster.view_all"].includes(p));
  const canReviewLeave = (workforcePermissions.data?.permissions || []).some(p => ["leave.review", "leave.approve", "leave.manage_balances"].includes(p));

  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return [];
    return leaves
      .filter((item) => `${item.label} ${item.path}`.toLowerCase().includes(query))
      .slice(0, 12);
  }, [leaves, searchQuery]);

  const favouriteItems = useMemo(
    () => leaves.filter((item) => favourites.has(item.id)),
    [favourites, leaves],
  );
  const recentItems = useMemo(() => {
    const pinnedLeafPaths = new Set(
      navigation
        .filter((group) => group.id !== "favourites" && group.id !== "recent")
        .flatMap((group) => leafItems([group]).map((item) => item.path)),
    );
    return recentPaths
      .map((path) => leaves.find((item) => item.path === path))
      .filter((item): item is PortalNavItem => Boolean(item))
      .filter((item) => !pinnedLeafPaths.has(item.path));
  }, [leaves, navigation, recentPaths]);

  const visibleNavigation = useMemo<PortalNavGroup[]>(() => {
    if (searchQuery.trim()) {
      return [{ id: "search-results", label: "Search results", items: searchResults }];
    }
    const utility: PortalNavGroup[] = [];
    if (favouriteItems.length) utility.push({ id: "favourites", label: "Favourites", items: favouriteItems });
    if (recentItems.length) utility.push({ id: "recent", label: "Recent", items: recentItems });
    return [...utility, ...navigation];
  }, [favouriteItems, navigation, recentItems, searchQuery, searchResults]);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAdminProfileChange(({ amoCode: changedAmoCode, userId, state }) => {
      if (!active || userId !== currentUser?.id) return;
      if (changedAmoCode.trim().toLowerCase() !== amoCode.trim().toLowerCase()) return;
      setAdminProfile(state);
    });

    fetchAdminProfileState(amoCode)
      .then((state) => { if (active) setAdminProfile(state); })
      .catch(() => { if (active) setAdminProfile((previous) => previous || { eligible: false, active: false }); });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [amoCode, currentUser?.id]);

  useEffect(() => {
    document.documentElement.dataset.portalAccent = accent;
    document.body.dataset.portalAccent = accent;
    writePreference(accentKey, accent);
  }, [accent, accentKey]);

  useEffect(() => { writePreference(pinnedKey, pinned ? "1" : "0"); }, [pinned, pinnedKey]);
  useEffect(() => { writePreference(widthKey, String(sidebarWidth)); }, [sidebarWidth, widthKey]);
  useEffect(() => { writePreference(recentKey, JSON.stringify(recentPaths)); }, [recentKey, recentPaths]);
  useEffect(() => { writePreference(favouritesKey, JSON.stringify([...favourites])); }, [favourites, favouritesKey]);

  useEffect(() => {
    const best = [...leaves]
      .filter((item) => isPortalPathActive(location.pathname, item, location.search))
      .sort((left, right) => right.path.length - left.path.length)[0];
    if (!best) return;
    setRecentPaths((previous) => [best.path, ...previous.filter((path) => path !== best.path)].slice(0, MAX_RECENT));
  }, [leaves, location.pathname, location.search]);

  useEffect(() => {
    if (!profileOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileRef.current?.contains(event.target)) {
        setProfileOpen(false);
        setAppearanceOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProfileOpen(false);
        setAppearanceOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [profileOpen]);

  useEffect(() => {
    if (!drawerOpen || pinnedVisible) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const sidebar = sidebarRef.current;
    const focusable = () => Array.from(sidebar?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
    ) || []);
    focusable()[0]?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawerOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const controls = focusable();
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previousFocus?.focus({ preventScroll: true });
    };
  }, [drawerOpen, pinnedVisible]);

  useEffect(() => {
    const activeIds = new Set<string>();
    const workspaceOpen = Boolean(
      new URLSearchParams(location.search.startsWith("?") ? location.search.slice(1) : location.search).get("workspace"),
    );
    const walk = (items: PortalNavItem[]) => {
      for (const item of items) {
        const path = (item.path.split("?")[0] || "").replace(/\/$/, "");
        if (
          portalNavItemHasActiveDescendant(item, location.pathname, location.search)
          || (workspaceOpen && item.children?.length && /\/quality$/i.test(path) && isPortalPathActive(location.pathname, item, location.search))
        ) {
          activeIds.add(item.id);
        }
        if (item.children) walk(item.children);
      }
    };
    navigation.forEach((group) => walk(group.items));
    if (activeIds.size) setExpanded((previous) => new Set([...previous, ...activeIds]));
  }, [location.pathname, location.search, navigation]);

  const navigateFromDrawer = useCallback((path: string) => {
    navigate(path);
    setSearchQuery("");
    if (!pinnedVisible) setDrawerOpen(false);
  }, [navigate, pinnedVisible]);

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else {
        const siblingsOf = (items: PortalNavItem[]): string[] => {
          if (items.some(item => item.id === id)) return items.map(item => item.id);
          return items.flatMap(item => siblingsOf(item.children || []));
        };
        if (activeDepartment === "quality") navigation.flatMap(group => siblingsOf(group.items)).forEach(sibling => next.delete(sibling));
        next.add(id);
      }
      return next;
    });
  }, [navigation, activeDepartment]);

  const toggleFavourite = useCallback((item: PortalNavItem) => {
    setFavourites((previous) => {
      const next = new Set(previous);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  }, []);

  const startResize = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (!pinned) return;
    event.preventDefault();
    const startX = event.clientX;
    const minimumWidth = activeDepartment === "quality" ? 360 : 0;
    const startWidth = Math.max(sidebarWidth, minimumWidth);
    const onMove = (moveEvent: PointerEvent) => setSidebarWidth(Math.max(minimumWidth, clampSidebarWidth(startWidth + moveEvent.clientX - startX)));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  }, [activeDepartment, pinned, sidebarWidth]);

  const toggleAdminProfile = useCallback(async () => {
    if ((!adminProfile?.eligible && !standingAdmin) || adminProfileBusy) return;
    setAdminProfileBusy(true);
    setAdminProfileError(null);
    try {
      const next = adminProfile?.active
        ? await deactivateAdminProfile(amoCode)
        : await activateAdminProfile(amoCode, adminViewPeriod);
      setAdminProfile(next);
      setProfileOpen(false);
      // Reload the authenticated projection and mounted query state across this
      // authority boundary; no prior officer/manager capability cache survives.
      window.location.assign(next.active ? `/maintenance/${encodeURIComponent(amoCode)}/admin/overview` : homePath);
    } catch (error) {
      setAdminProfileError(error instanceof Error ? error.message : "Admin profile could not be changed.");
    } finally {
      setAdminProfileBusy(false);
    }
  }, [adminProfile, adminProfileBusy, adminViewPeriod, amoCode, homePath, standingAdmin]);

  const handleSignOut = useCallback(() => {
    endSession("manual");
  }, []);

  const drawerVisible = pinnedVisible || drawerOpen;
  const shellStyle = { "--tenant-sidebar-width": activeDepartment === "quality" ? `min(${Math.max(360, sidebarWidth)}px, calc(100vw - 24px))` : `${sidebarWidth}px` } as React.CSSProperties;

  return (
    <BrandProvider nameOverride={amoCode.toUpperCase()} logoSource="amo">
      <BrandContext.Consumer>
        {(brand) => (
          <div
            className={`tenant-shell${pinnedVisible ? " tenant-shell--pinned" : ""}${drawerVisible ? " tenant-shell--drawer-open" : ""}`}
            data-workspace-module={activeDepartment}
            style={shellStyle}
          >
            {!pinnedVisible && drawerOpen ? (
              <button className="tenant-shell__scrim" type="button" aria-label="Close navigation" onClick={() => setDrawerOpen(false)} />
            ) : null}

            <aside
              ref={sidebarRef}
              className="tenant-shell__sidebar"
              id="tenant-navigation"
              aria-label={activeDepartment === "quality" ? "QMS navigation" : "Portal navigation drawer"}
              aria-hidden={!drawerVisible}
              inert={!drawerVisible || appsOpen}
              role={!pinnedVisible ? "dialog" : undefined}
              aria-modal={!pinnedVisible && drawerVisible ? true : undefined}
            >
              <header className="tenant-shell__sidebar-header">
                <button className="tenant-shell__brand" type="button" onClick={() => navigateFromDrawer(homePath)} title="Open department home">
                  <BrandLogo size={30} />
                  <span>
                    <strong>{brand.name || amoCode.toUpperCase()}</strong>
                    <small>{activeApp ? `${activeApp.name} App` : "AMO Portal"}</small>
                  </span>
                </button>
                <div className="tenant-shell__sidebar-actions">
                  {wideNavigation ? <button type="button" className="tenant-shell__icon-button" onClick={() => setPinned((value) => !value)} aria-label={pinned ? "Unpin navigation" : "Pin navigation"} title={pinned ? "Unpin navigation" : "Pin navigation"}>
                    {pinned ? <PinOff size={16} /> : <Pin size={16} />}
                  </button> : null}
                  {!pinnedVisible ? (
                    <button type="button" className="tenant-shell__icon-button" onClick={() => setDrawerOpen(false)} aria-label="Close navigation"><X size={17} /></button>
                  ) : null}
                </div>
              </header>

              <div className="tenant-shell__nav-tools">
                <button type="button" className="tenant-shell__apps-button" onClick={openApps}><Grid2X2 size={18}/> Apps <ChevronRight size={14}/></button>
                <label className="tenant-shell__search">
                  <Search size={15} aria-hidden="true" />
                  <span className="sr-only">Search navigation</span>
                  <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search pages" autoComplete="off" />
                  {searchQuery ? <button type="button" onClick={() => setSearchQuery("")} aria-label="Clear navigation search"><X size={13} /></button> : null}
                </label>
                {!searchQuery && (favouriteItems.length || recentItems.length) ? (
                  <div className="tenant-shell__nav-summary" aria-label="Navigation shortcuts">
                    {favouriteItems.length ? <span><Star size={12} fill="currentColor" /> {favouriteItems.length} favourite{favouriteItems.length === 1 ? "" : "s"}</span> : null}
                    {recentItems.length ? <span><Clock3 size={12} /> {recentItems.length} recent</span> : null}
                  </div>
                ) : null}
              </div>

              <NavigationGroups
                groups={visibleNavigation}
                pathname={location.pathname}
                search={location.search}
                expanded={expanded}
                favourites={favourites}
                onToggle={toggleExpanded}
                onFavourite={toggleFavourite}
                onNavigate={navigateFromDrawer}
              />

              {pinnedVisible ? <button type="button" className="tenant-shell__resize-handle" onPointerDown={startResize} aria-label="Resize navigation" title="Drag to resize navigation" /> : null}
            </aside>

            <div className="tenant-shell__workspace" inert={appsOpen || (drawerOpen && !pinnedVisible)}>
              <header className="tenant-shell__topbar">
                <div className="tenant-shell__topbar-start">
                  <button type="button" className="tenant-shell__menu-button" onClick={() => pinnedVisible ? setPinned(false) : setDrawerOpen((value) => !value)} aria-label={drawerVisible ? "Close navigation" : "Open navigation"} aria-expanded={drawerVisible} aria-controls="tenant-navigation">
                    {drawerVisible || pinned ? <PanelLeftClose size={19} /> : <Menu size={20} />}
                  </button>
                  <button className="tenant-shell__compact-brand" type="button" onClick={() => navigate(homePath)} aria-label="Open department home"><BrandLogo size={22} /></button>
                  <div className="tenant-shell__context">
                    <strong>{activeApp?.name || labelForDepartment(activeDepartment)}</strong>
                    <span>{brand.name || amoCode.toUpperCase()}</span>
                  </div>
                  {adminProfile?.active ? <span className="tenant-shell__admin-chip"><Sparkles size={13} /> Admin View active</span> : null}
                </div>

                <div className="tenant-shell__topbar-actions">
                  <button type="button" className="tenant-shell__apps-button" onClick={openApps} aria-label="Switch app" title="Switch app"><Grid2X2 size={18}/><span>Apps</span></button>
                  <LiveStatusIndicator compact />
                  <button type="button" className="tenant-shell__icon-button tenant-shell__assigned-work" onClick={() => navigateFromDrawer(assignedWorkPath)} aria-label="Assigned work" title="Assigned work"><ClipboardCheck size={17} /></button>
                  <MessagingHeaderLaunchers />
                  <div className="tenant-shell__profile" ref={profileRef}>
                    <button type="button" className="tenant-shell__profile-trigger" onClick={() => setProfileOpen((value) => !value)} aria-label="Account and appearance" aria-expanded={profileOpen} aria-haspopup="menu">
                      <span className="tenant-shell__avatar">
                        {(currentUser?.first_name?.[0] || currentUser?.full_name?.[0] || "U").toUpperCase()}
                        {(currentUser?.last_name?.[0] || "").toUpperCase()}
                      </span>
                      <span className="tenant-shell__profile-name">{currentUser?.full_name || currentUser?.email || "User"}</span>
                      <ChevronDown size={14} aria-hidden="true" />
                    </button>

                    {profileOpen ? (
                      <div className="tenant-shell__profile-menu" role="menu">
                        <PortalUpdateMenuItem />
                        <button type="button" role="menuitem" onClick={openApps}><Grid2X2 size={15}/> Switch app</button>
                        <button type="button" role="menuitem" onClick={() => { setProfileOpen(false); navigate(assignedWorkPath); }}><ClipboardCheck size={15} /> Assigned work</button>
                        <button type="button" role="menuitem" onClick={() => { setProfileOpen(false); navigate(`/maintenance/${encodeURIComponent(amoCode)}/profile`); }}><User size={15} /> View profile</button>
                        {adminProfile?.eligible || standingAdmin ? (
                          <div className="tenant-shell__admin-view" role="group" aria-label="Admin View">
                            {!adminProfile?.active ? <label><span>Admin View duration</span>
                              <select aria-label="Admin View duration" value={adminViewPeriod} onChange={event => setAdminViewPeriod(event.target.value as AdminViewPeriod)} disabled={adminProfileBusy}>
                                <option value="FOUR_HOURS">4 hours (default)</option><option value="UNTIL_MIDNIGHT">Until midnight (AMO time)</option><option value="TWENTY_FOUR_HOURS">24 hours</option><option value="ONE_WEEK">1 week</option>
                              </select></label> : <p>Active until {adminProfile.expires_at ? new Date(adminProfile.expires_at).toLocaleString() : "session expiry"}</p>}
                          <button type="button" role="menuitem" onClick={() => void toggleAdminProfile()} disabled={adminProfileBusy || (!adminProfile?.eligible && !standingAdmin)}>
                            {adminProfile?.active ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
                            {adminProfileBusy ? "Updating Admin View…" : adminProfile?.active ? "Turn off Admin View" : "Activate Admin View"}
                          </button>
                          </div>
                        ) : null}
                        <button type="button" role="menuitem" onClick={() => setAppearanceOpen((value) => !value)} aria-expanded={appearanceOpen}>
                          <SlidersHorizontal size={15} /> Appearance
                          <ChevronRight size={14} className="tenant-shell__profile-chevron" />
                        </button>

                        {appearanceOpen ? (
                          <div className="tenant-shell__appearance" aria-label="Appearance settings">
                            <label>
                              <span>Theme</span>
                              <select aria-label="Theme" value={scheme} onChange={(event) => setScheme(event.target.value as "system" | "light" | "dark")}>
                                <option value="system">System</option>
                                <option value="light">Light</option>
                                <option value="dark">Dark</option>
                              </select>
                            </label>
                            <label>
                              <span>Density</span>
                              <select aria-label="Density" value={density} onChange={(event) => setDensity(event.target.value as "comfortable" | "compact")}>
                                <option value="comfortable">Comfortable</option>
                                <option value="compact">Compact</option>
                              </select>
                            </label>
                            <label>
                              <span>Motion</span>
                              <select aria-label="Motion" value={motion} onChange={(event) => setMotion(event.target.value as "system" | "full" | "reduced")}>
                                <option value="system">System</option>
                                <option value="full">Full</option>
                                <option value="reduced">Reduced</option>
                              </select>
                            </label>
                            <div className="tenant-shell__accent-picker">
                              <span>Accent</span>
                              <div>
                                {ACCENTS.map((item) => (
                                  <button key={item.id} type="button" className={`tenant-shell__accent tenant-shell__accent--${item.id}${accent === item.id ? " is-selected" : ""}`} onClick={() => setAccent(item.id)} aria-label={`Use ${item.label} accent`} aria-pressed={accent === item.id} title={item.label} />
                                ))}
                              </div>
                            </div>
                          </div>
                        ) : null}

                        {adminProfileError ? <div className="tenant-shell__profile-error" role="alert">{adminProfileError}</div> : null}
                        <div className="tenant-shell__profile-divider" />
                        <button type="button" role="menuitem" className="is-danger" onClick={handleSignOut}><LogOut size={15} /> Sign out</button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </header>

              <main className="tenant-shell__main">
                {showPollingErrorBanner ? <div className="tenant-shell__status-banner" role="status">Live data is temporarily delayed. Cached tenant data remains visible.</div> : null}
                <nav className="tenant-shell__daily-actions" aria-label="Everyday actions">
                  <Link to={personalWorkRoot}>My work</Link>
                  <Link to={`${personalWorkRoot}/leave`}>Request leave</Link>
                  <Link to={`${personalWorkRoot}/duty`}>My duty &amp; time</Link>
                  {canOverseeWork ? <Link to={`${personalWorkRoot}/team`}>Team work</Link> : null}
                  {canReviewLeave ? <Link to={`${personalWorkRoot}/approvals`}>Leave approvals</Link> : null}
                </nav>
                <div className="tenant-shell__content">
                  <PortalErrorBoundary key={location.pathname} inline title="This workspace is unavailable">
                    {children}
                  </PortalErrorBoundary>
                </div>
              </main>
            </div>
            {appsOpen ? <div className="portal-apps-boundary"><PortalErrorBoundary inline title="Apps could not be opened" onExit={closeApps} exitLabel="Back to work"><Suspense fallback={<div className="portal-apps-loading" role="status">Opening apps… <button type="button" onClick={closeApps}>Cancel</button></div>}><PortalAppSelector apps={apps} pathname={location.pathname} tenantName={brand.name || amoCode.toUpperCase()} onClose={closeApps} onSelect={path=>{setAppsOpen(false);navigate(path);}}/></Suspense></PortalErrorBoundary></div> : null}
          </div>
        )}
      </BrandContext.Consumer>
    </BrandProvider>
  );
};

export default DepartmentLayoutImpl;

