import { describe, expect, it } from "vitest";

import type { AccountRole, PortalUser } from "../services/auth";
import { userHasQmsRolePermission } from "./routeGuards";

function user(role: AccountRole, overrides: Partial<PortalUser> = {}): PortalUser {
  return {
    id: `${role.toLowerCase()}-1`,
    amo_id: "amo-1",
    department_id: "quality-1",
    staff_code: "QMS-001",
    email: `${role.toLowerCase()}@example.test`,
    first_name: "Quality",
    last_name: "User",
    full_name: "Quality User",
    role,
    position_title: role.replaceAll("_", " "),
    phone: null,
    regulatory_authority: null,
    licence_number: null,
    licence_state_or_country: null,
    licence_expires_on: null,
    is_active: true,
    is_superuser: false,
    is_amo_admin: false,
    must_change_password: false,
    last_login_at: null,
    last_login_ip: null,
    created_at: "2026-09-03T00:00:00Z",
    updated_at: "2026-09-03T00:00:00Z",
    ...overrides,
  };
}

describe("QMS server capability projection", () => {
  it("never infers operational access from a role, title or standing administrator flag", () => {
    for (const role of ["QUALITY_OFFICER", "QUALITY_MANAGER", "ACCOUNTABLE_EXECUTIVE", "AMO_ADMIN"] as const) {
      const actor = user(role, { is_amo_admin: true, capability_codes: [] });
      expect(userHasQmsRolePermission(actor, "qms.audit.manage")).toBe(false);
      expect(userHasQmsRolePermission(actor, "qms.audit.programme.approve")).toBe(false);
    }
  });
  it("uses the actual server grant for every configured persona", () => {
    const actor = user("TECHNICIAN", { capability_codes: ["qms.audit.view", "qms.audit.programme.quality_review"] });
    expect(userHasQmsRolePermission(actor, "qms.audit.view")).toBe(true);
    expect(userHasQmsRolePermission(actor, "qms.audit.programme.quality_review")).toBe(true);
    expect(userHasQmsRolePermission(actor, "qms.audit.programme.approve")).toBe(false);
  });
  it("shows server-projected Admin View capabilities without manufacturing them locally", () => {
    const actor = user("AMO_ADMIN", { is_amo_admin: true, capability_codes: ["qms.audit.programme.approve"] });
    expect(userHasQmsRolePermission(actor, "qms.audit.programme.approve")).toBe(true);
    expect(userHasQmsRolePermission({ ...actor, capability_codes: [] }, "qms.audit.programme.approve")).toBe(false);
    expect(userHasQmsRolePermission({ ...actor, is_superuser: true }, "qms.audit.programme.approve")).toBe(false);
  });
});
