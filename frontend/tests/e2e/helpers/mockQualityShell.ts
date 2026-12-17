import type { Page } from "@playwright/test";

const QUALITY_VIEW_CAPABILITIES = [
  "qms.dashboard.view", "qms.inbox.view", "qms.calendar.view", "qms.audit.view",
  "qms.finding.view", "qms.car.view", "qms.document.view", "qms.training.view",
  "qms.supplier.view", "qms.equipment.view", "qms.risk.view", "qms.change.view",
  "qms.management_review.view", "qms.reports.view", "qms.external.view",
  "qms.evidence.view", "qms.evidence.download", "qms.settings.view", "qms.people.view",
];

const QUALITY_MANAGER_CAPABILITIES = [
  ...QUALITY_VIEW_CAPABILITIES,
  "qms.audit.execute", "qms.audit.manage", "qms.audit.notice.manage", "qms.audit.programme.quality_review",
  "qms.calendar.manage", "qms.finding.create", "qms.car.close", "qms.car.issue", "qms.car.manage",
  "qms.car.reject", "qms.car.respond", "qms.car.review", "qms.change.manage", "qms.document.approve",
  "qms.document.archive", "qms.document.create", "qms.document.publish", "qms.document.review",
  "qms.document.revision", "qms.equipment.manage", "qms.evidence.archive", "qms.management_review.manage",
  "qms.reports.export", "qms.reports.manage", "qms.risk.manage", "qms.settings.manage",
  "qms.supplier.manage", "qms.training.manage", "qms.authorization.prepare", "qms.authorization.approve",
  "qms.authorization.review", "qms.authorization.exemption.approve", "qms.authorization.policy.manage",
  "qms.authorization.oversight",
];

export function projectedCapabilities(role: string): string[] {
  if (role === "QUALITY_MANAGER") return QUALITY_MANAGER_CAPABILITIES;
  if (role === "QUALITY_OFFICER" || role === "QUALITY_SUPPORT_OFFICER") return [
    ...QUALITY_VIEW_CAPABILITIES, "qms.training.manage", "qms.authorization.prepare", "qms.audit.execute",
    "qms.audit.manage", "qms.audit.notice.manage", "qms.calendar.manage", "qms.finding.create",
    "qms.car.issue", "qms.car.manage", "qms.car.respond", "qms.reports.export",
  ];
  if (role === "ACCOUNTABLE_EXECUTIVE") return [
    ...QUALITY_VIEW_CAPABILITIES, "qms.reports.export", "qms.reports.attest_authority",
    "qms.audit.programme.approve", "qms.authorization.oversight",
  ];
  if (role === "VIEW_ONLY") return QUALITY_VIEW_CAPABILITIES;
  if (role === "AUDITOR") return [
    "qms.people.view", "qms.dashboard.view", "qms.inbox.view", "qms.calendar.view", "qms.audit.view",
    "qms.audit.execute", "qms.finding.view", "qms.finding.create", "qms.car.view", "qms.document.view",
    "qms.evidence.view", "qms.evidence.download", "qms.management_review.view", "qms.supplier.view",
    "qms.equipment.view", "qms.risk.view", "qms.change.view", "qms.training.view",
  ];
  return [];
}

export async function mockQualityShell(page: Page): Promise<void> {
  await page.route("**/*", async route => {
    const request = route.request();
    if (["document", "stylesheet", "script", "image", "font", "media", "manifest"].includes(request.resourceType())) return route.continue();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path.endsWith("/auth/me")) {
      const user = await page.evaluate(() => JSON.parse(localStorage.getItem("amo_current_user") || "{}"));
      return json({ ...user, capability_codes: user.capability_codes || projectedCapabilities(user.role || "") });
    }
    if (path.endsWith("/auth/refresh")) {
      const session = await page.evaluate(() => ({ user: JSON.parse(localStorage.getItem("amo_current_user") || "{}"), access_token: sessionStorage.getItem("amo_portal_token") || localStorage.getItem("amo_portal_token") }));
      return json({ ...session, token_type: "bearer", expires_in: 3600, amo: { id: "amo-a", amo_code: "AMO-A", name: "Tenant A", login_slug: "tenant-a" }, department: { id: "department-quality", code: "quality", name: "Quality" } });
    }
    if (path === "/time") return json({ epoch_ms: Date.now() });
    if (["/readyz", "/livez", "/healthz", "/health"].includes(path)) return json({ status: "alive", ready: true, live: true });
    if (path.endsWith("/workforce/permissions")) return json({ permissions: [] });
    if (path.includes("/accounts/onboarding/status")) return json({ is_complete: true, missing: [] });
    if (path.startsWith("/api/chat/threads") || path.endsWith("/tasks/my")) return json([]);
    if (path.includes("/api/notifications/me/unread-count")) return json({ notifications: 0, messages: 0, total: 0 });
    return json({});
  });
}
