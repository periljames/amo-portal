import { expect, test } from "@playwright/test";
import { mockQualityShell } from "./helpers/mockQualityShell";

test.setTimeout(120_000);
test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await mockQualityShell(page);
  await page.route("**/doc-control/workspace/t/tenant-a/dashboard", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ default_workspace: "LIBRARY", capabilities: { control: false, configure: false, admin_all: false }, metrics: {}, recent_activity: [] }) }));
  await page.route("**/doc-control/workspace/t/tenant-a/*work", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: [], limit: 30 }) }));
  await page.addInitScript(() => {
    sessionStorage.setItem("amo_portal_token", `e30.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.fixture`);
    localStorage.setItem("amo_code", "AMO-A");
    localStorage.setItem("amo_slug", "tenant-a");
    localStorage.setItem("amo_department", "quality");
    localStorage.setItem("amo_onboarding_status", JSON.stringify({ is_complete: true }));
    localStorage.setItem("amo_current_user", JSON.stringify({ id: "quality-user-a", amo_id: "amo-a", amo_slug: "tenant-a", amo_code: "AMO-A", role: "QUALITY_OFFICER", department_code: "quality", full_name: "Quality User", is_active: true, is_superuser: false, is_amo_admin: false, module_access: { quality: "view", documents: "view" }, capability_codes: [] }));
  });
});

test("QMS opens without Admin View and explains missing operational permissions", async ({ page }) => {
  await page.goto("/maintenance/tenant-a/quality");
  await expect(page.getByRole("heading", { name: "QMS", exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("Your account can open QMS, but has no operational Quality permissions assigned.")).toBeVisible();
  await page.getByRole("button", { name: "Switch app", exact: true }).click();
  await expect(page.getByRole("button", { name: "QMS", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Administration", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Document Control", exact: true }).focus();
  await expect(page.getByRole("button", { name: "Open app", exact: true })).toHaveCSS("color", "rgb(16, 45, 64)");
  await page.getByRole("button", { name: "Open app", exact: true }).click();
  await expect(page).toHaveURL(/\/document-control$/);
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  const navigation = page.locator(".tenant-shell__sidebar");
  await expect(navigation.getByRole("button", { name: "Department Workspaces", exact: true })).toHaveCount(0);
  await expect(navigation.getByRole("link", { name: /Planning|Procurement/ })).toHaveCount(0);
});

test("QMS entry and app switching fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/maintenance/tenant-a/quality");
  await expect(page.getByRole("heading", { name: "QMS", exact: true })).toBeVisible({ timeout: 90_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Switch app", exact: true }).click();
  await expect(page.getByRole("button", { name: "QMS", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Switch app", exact: true })).toBeFocused();
});

test("an incomplete Document Control dashboard keeps app navigation available", async ({ page }) => {
  await page.route("**/doc-control/workspace/t/tenant-a/dashboard", route => route.fulfill({ contentType: "application/json", body: "{}" }));
  await page.goto("/maintenance/tenant-a/document-control");
  await expect(page.getByText("Document Control returned an incomplete dashboard. Please retry.", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Switch app", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "This page could not be displayed" })).toHaveCount(0);
});
