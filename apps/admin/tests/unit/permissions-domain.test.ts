/** The tab rules, ported from `admin.js` with their cases, and the words of `js/permissions.js`. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { User } from "@shared/types/auth.ts";
import { describe, expect, it } from "vitest";
import {
  allowedTabs,
  firstTab,
  hasAdminPage,
  includesPanel,
  isStaff,
  otherPages,
  PERMISSIONS,
} from "@/domain/permissions";
import { PERMISSION_INFO } from "@/domain/labels/permissions";
import { TAB_LABELS } from "@/domain/labels/shell";
import { PERMISSION_OPTIONS } from "@/domain/labels/users";

const account = (role: User["role"], permissions: string[] = []) => ({ role, permissions });

describe("who sees which tab", () => {
  it("gives the admin every tab, in the old page's order, whatever is stored", () => {
    expect(allowedTabs(account("admin"))).toEqual(["overview", "visitors", "users", "inbox", "theme", "logs"]);
    expect(firstTab(account("admin"))).toBe("overview");
  });

  it("gives a superuser Overview and Visitors only, per permission", () => {
    expect(allowedTabs(account("superuser", ["owner_analytics", "visitor_ips"]))).toEqual(["overview", "visitors"]);
    expect(allowedTabs(account("superuser", ["client_errors"]))).toEqual(["overview"]);
    expect(allowedTabs(account("superuser", ["owner_analytics"]))).toEqual(["overview"]);
  });

  it("opens Visitors first for a visitor-IP-only superuser", () => {
    expect(allowedTabs(account("superuser", ["visitor_ips"]))).toEqual(["visitors"]);
    expect(firstTab(account("superuser", ["visitor_ips"]))).toBe("visitors");
  });

  it("gives a plain user nothing, even with permissions stored, and keeps them out", () => {
    expect(allowedTabs(account("user", ["owner_analytics"]))).toEqual([]);
    expect(isStaff(account("user"))).toBe(false);
    expect(isStaff(null)).toBe(false);
  });

  it('leaves a Hunter-and-Quant superuser with "nothing here", linking to both', () => {
    const user = account("superuser", ["hunter", "quant"]);
    expect(isStaff(user)).toBe(true);
    expect(hasAdminPage(user)).toBe(false);
    expect(allowedTabs(user)).toEqual([]);
    expect(otherPages(user).map(({ href }) => href)).toEqual(["/hunter/", "/quant/"]);
    expect(otherPages(account("superuser", ["quant"])).map(({ label }) => label)).toEqual(["Quant"]);
    expect(hasAdminPage(account("admin"))).toBe(true);
  });

  it("asks for Overview's panels only as they are held", () => {
    const errorsOnly = account("superuser", ["client_errors"]);
    expect(includesPanel(errorsOnly, "errors")).toBe(true);
    expect(includesPanel(errorsOnly, "overview")).toBe(false);
    const analyticsOnly = account("superuser", ["owner_analytics"]);
    for (const panel of ["overview", "funnel", "locations", "llm"] as const) {
      expect(includesPanel(analyticsOnly, panel)).toBe(true);
    }
    expect(includesPanel(analyticsOnly, "errors")).toBe(false);
    expect(includesPanel(account("admin"), "errors")).toBe(true);
  });
});

describe("the words", () => {
  const live = readFileSync(join(import.meta.dirname, "../../../../frontend/js/permissions.js"), "utf8");

  // The backend contract test holds this too (R9); this one fails first, beside the code.
  it("are the live permission labels and descriptions, in the live order", () => {
    expect(live).toContain(`export const PERMISSIONS = [${PERMISSIONS.map((key) => `"${key}"`).join(", ")}];`);
    for (const key of PERMISSIONS) {
      expect(live).toContain(`label: ${JSON.stringify(PERMISSION_INFO[key].label)}`);
      expect(live).toContain(`description: ${JSON.stringify(PERMISSION_INFO[key].description)}`);
    }
    expect(PERMISSION_OPTIONS.map(([, label]) => label)).toEqual([
      "Any access",
      "Owner analytics",
      "Client error report",
      "Visitor IP activity",
      "Hunter",
      "Quant (research)",
    ]);
  });

  // The old page's tab buttons (`frontend/admin.html`), id for id and word for word.
  it("are the old page's tab names", () => {
    expect(Object.entries(TAB_LABELS)).toEqual([
      ["overview", "Overview"],
      ["visitors", "Visitors"],
      ["users", "Users"],
      ["inbox", "Inbox"],
      ["theme", "Theme"],
      ["logs", "Logs"],
    ]);
  });
});
