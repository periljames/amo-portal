/* eslint react-refresh/only-export-components: ["error", { "allowExportNames": ["useDocumentControlRoute"] }] */
import { type ReactNode } from "react";
import {
  Archive,
  BookOpen,
  ClipboardList,
  FileCog,
  FileSearch,
  FolderTree,
  Gauge,
  Send,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

import DepartmentLayout from "../../components/Layout/DepartmentLayout";
import DocumentationAssistantPanel from "../manuals/DocumentationAssistantPanel";
import DocumentControlJobLauncher from "./DocumentControlJobLauncher";
import DocumentLifecycleHeaderActions from "./DocumentLifecycleHeaderActions";
import { useDocumentControlRoute } from "./documentControlRoute";
import "./documentControlWorkspace.css";
import "./documentControlExperience.css";
import "./documentControlLibraryExperience.css";
import "./dmsLibraryDiscovery.css";

type PrimaryWorkspaceId =
  | "home"
  | "library"
  | "structure"
  | "records"
  | "changes"
  | "distribution"
  | "compliance"
  | "reports"
  | "administration";

type PrimaryWorkspaceRoute = {
  id: PrimaryWorkspaceId;
  label: string;
  path: string;
  icon: typeof Gauge;
  controlOnly?: boolean;
};

/**
 * Daily-use DMS information architecture. Structure is a distinct discovery
 * workspace; lifecycle entities remain grouped under their operational owners.
 */
const PRIMARY_WORKSPACES: PrimaryWorkspaceRoute[] = [
  { id: "home", label: "Home", path: "", icon: Gauge },
  { id: "library", label: "Library", path: "/library", icon: BookOpen },
  { id: "structure", label: "Structure", path: "/structure", icon: FolderTree },
  { id: "records", label: "Records", path: "/reports/records", icon: Archive },
  { id: "changes", label: "Changes", path: "/changes", icon: ClipboardList, controlOnly: true },
  { id: "distribution", label: "Distribution", path: "/distribution", icon: Send, controlOnly: true },
  { id: "compliance", label: "Compliance", path: "/compliance", icon: ShieldCheck, controlOnly: true },
  { id: "reports", label: "Reports", path: "/reports", icon: FileSearch, controlOnly: true },
  { id: "administration", label: "Administration", path: "/administration", icon: Settings, controlOnly: true },
];

function primaryWorkspaceForPath(pathname: string): PrimaryWorkspaceId {
  if (pathname.includes("/reports/records")) return "records";
  if (pathname.includes("/structure")) return "structure";
  if (pathname.includes("/changes")) return "changes";
  if (pathname.includes("/distribution")) return "distribution";
  if (pathname.includes("/compliance")) return "compliance";
  if (pathname.includes("/reports")) return "reports";
  if (pathname.includes("/administration")) return "administration";
  if (pathname.includes("/library")) return "library";

  return "home";
}

function libraryDocumentId(pathname: string): string | undefined {
  const match = pathname.match(/\/document-control\/library\/([^/?#]+)/);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export default function DocumentControlShell({
  title,
  eyebrow = "DOCUMENT CONTROL",
  subtitle,
  actions,
  secondaryActions,
  canControl = true,
  canConfigure = false,
  assistantRevisionId,
  children,
}: {
  title: string;
  eyebrow?: string;
  subtitle: string;
  actions?: ReactNode;
  secondaryActions?: ReactNode;
  canControl?: boolean;
  canConfigure?: boolean;
  assistantRevisionId?: string | null;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { amoCode, tenant, basePath } = useDocumentControlRoute();
  const active = primaryWorkspaceForPath(location.pathname);
  const visibleWorkspaces = PRIMARY_WORKSPACES.filter((workspace) => canControl
    ? ["home", "library", "changes", "distribution"].includes(workspace.id)
    : ["home", "library"].includes(workspace.id));
  const moreWorkspaces = PRIMARY_WORKSPACES.filter(workspace => !visibleWorkspaces.includes(workspace) && (workspace.id !== "administration" || canConfigure));
  const assistantDocumentId = active === "library" ? libraryDocumentId(location.pathname) : undefined;
  const assistantParams = new URLSearchParams(location.search);
  const assistantQuery = assistantParams.get("assistant_query") || "";
  const assistantRequested = assistantParams.get("assistant") === "1";
  const showContextualAssistant = Boolean(tenant && location.pathname.includes("/document-control/library"));
  const lifecycleActions = canControl && tenant && assistantDocumentId
    ? <DocumentLifecycleHeaderActions tenant={tenant} basePath={basePath} manualId={assistantDocumentId} />
    : null;
  const startWork = canControl && !assistantDocumentId ? <DocumentControlJobLauncher basePath={basePath} /> : null;

  const body = (
    <div className="dc-workspace">
      <header className="dc-workspace__header">
        <div>
          <p>{eyebrow}</p>
          <h1>{title}</h1>
          <span>{subtitle}</span>
        </div>
        {actions || lifecycleActions || startWork ? <div className="dc-workspace__header-actions">
          {assistantDocumentId ? <>
            {actions}
            {(lifecycleActions || secondaryActions) && <details className="dc-document-options">
              <summary className="dc-button">Document options</summary>
              <div>{secondaryActions}{lifecycleActions}</div>
            </details>}
          </> : <>{startWork}{lifecycleActions}{actions}</>}
        </div> : null}
      </header>

      {!assistantDocumentId && <nav className="dc-workspace__nav dc-workspace__nav--primary" aria-label="Document Control">
        {visibleWorkspaces.map((workspace) => {
          const Icon = workspace.icon;
          const isActive = active === workspace.id;
          return (
            <button
              type="button"
              key={workspace.id}
              className={isActive ? "active" : ""}
              aria-current={isActive ? "page" : undefined}
              onClick={() => navigate(`${basePath}${workspace.path}`)}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{workspace.label}</span>
            </button>
          );
        })}
        {canControl && <details className="dc-document-options"><summary className="dc-button">More workspaces</summary><div>
          {moreWorkspaces.map(workspace => <button type="button" key={workspace.id} onClick={() => navigate(`${basePath}${workspace.path}`)}>{workspace.label}</button>)}
        {canConfigure&&amoCode&&<button type="button"
          onClick={()=>navigate(`/maintenance/${encodeURIComponent(amoCode)}/doc-control/provider-evidence`)}>
          Provider evidence & retention
        </button>}
        </div></details>}
      </nav>}

      <main className="dc-workspace__content">{children}</main>
      {showContextualAssistant ? <DocumentationAssistantPanel
        tenant={tenant}
        manualId={assistantDocumentId}
          revisionId={assistantRevisionId || assistantParams.get("revision")}
        defaultOpen={assistantRequested}
        initialQuery={assistantQuery}
        initialMode="ASSIST"
        title={assistantDocumentId ? "Document evidence search" : "Controlled information search"}
      /> : null}
    </div>
  );

  if (!amoCode) return body;
  return <DepartmentLayout amoCode={amoCode} activeDepartment="document-control">{body}</DepartmentLayout>;
}

export function DocumentControlStatus({
  status,
  kind = "neutral",
}: {
  status: string;
  kind?: "neutral" | "success" | "warning" | "danger" | "info";
}) {
  return <span className={`dc-status dc-status--${kind}`}>{status.replaceAll("_", " ")}</span>;
}

export function DocumentControlEmpty({
  icon: Icon = FileSearch,
  title,
  message,
  action,
}: {
  icon?: typeof FileSearch;
  title: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div className="dc-empty">
      <Icon size={24} />
      <strong>{title}</strong>
      <p>{message}</p>
      {action}
    </div>
  );
}

export function DocumentControlError({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="dc-error" role="alert">
      <FileCog size={20} />
      <div><strong>Document Control could not complete this request.</strong><span>{message}</span></div>
      {retry ? <button type="button" onClick={retry}>Retry</button> : null}
    </div>
  );
}

export function DocumentControlLoading({ label = "Loading Document Control…" }: { label?: string }) {
  return <div className="dc-loading" role="status"><span /><strong>{label}</strong></div>;
}

export function DocumentControlSection({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="dc-section">
      <header>
        <div><h2>{title}</h2>{description ? <p>{description}</p> : null}</div>
        {actions ? <div>{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

export { useDocumentControlRoute } from "./documentControlRoute";
