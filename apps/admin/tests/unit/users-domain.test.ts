/**
 * Users' rules without React (R16), ported from `frontend/js/admin-users.js` and the cases of
 * `frontend/tests/admin-users.test.js`, and held to the server's route for the page size: the
 * page and its filters, the switch rules, what Save is called and what it asks, and the step
 * back from an emptied last page.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  afterSave,
  canonical,
  COLUMNS,
  discardQuestion,
  isFiltered,
  NO_FILTERS,
  PAGE_SIZE,
  panelMode,
  ROLE_TAGS,
  SAVE_FAILED,
  saveLabel,
  saveQuestion,
  savedOf,
  savedText,
  statusNote,
  stepBack,
  usersEmpty,
  usersMeta,
  usersPath,
} from "@/domain/users";
import { account } from "../answers";

const route = readFileSync(join(import.meta.dirname, "../../../../server/routes/admin_routes.py"), "utf8");

describe("the list", () => {
  it("asks for 50 a page, with only the filters that are set, in the old page's order", () => {
    // The old page's 50 (`frontend/js/admin-users.js`), which the server's list must allow.
    expect(PAGE_SIZE).toBe(50);
    const ceiling = route.match(/^ {4}limit: int = Query\(default=\d+, ge=1, le=(\d+)\),$/m)?.[1];
    expect(PAGE_SIZE).toBeLessThanOrEqual(Number(ceiling));
    expect(usersPath(NO_FILTERS, 0)).toBe("/admin/users?offset=0&limit=50");
    expect(usersPath({ search: "dele", role: "superuser", status: "locked", permission: "hunter" }, 50)).toBe(
      "/admin/users?offset=50&limit=50&search=dele&role=superuser&status=locked&permission=hunter",
    );
    expect(usersPath({ ...NO_FILTERS, search: "a&b=c" }, 0)).toBe("/admin/users?offset=0&limit=50&search=a%26b%3Dc");
  });

  it("has the old page's columns, its Access as one per permission", () => {
    expect(COLUMNS.map(({ key, label }) => [key, label])).toEqual([
      ["account", "Account"],
      ["role", "Role"],
      ["owner_analytics", "Analytics"],
      ["client_errors", "Errors"],
      ["visitor_ips", "IPs"],
      ["hunter", "Hunter"],
      ["quant", "Quant"],
      ["status", "Status"],
      ["security", "2FA"],
      ["last", "Last sign-in"],
    ]);
  });

  it("names the role tags as the old page's badges did", () => {
    expect(Object.fromEntries(Object.entries(ROLE_TAGS).map(([key, { label }]) => [key, label]))).toEqual({
      admin: "Admin",
      superuser: "Superuser",
      user: "User",
    });
  });

  it("counts what it found, and says when a filter matched nothing", () => {
    expect(usersMeta(5, false)).toBe("5 accounts");
    expect(usersMeta(1, false)).toBe("1 account");
    expect(usersMeta(1, true)).toBe("1 account match");
    expect(usersMeta(1200, true)).toBe(`${(1200).toLocaleString()} accounts match`);
    expect(isFiltered(NO_FILTERS)).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, status: "locked" })).toBe(true);
    expect(usersEmpty(true)).toBe("No account matches these filters.");
    expect(usersEmpty(false)).toBe("No accounts yet.");
  });

  it("steps back to the last real page when a change empties the page shown", () => {
    // 51 matched: page 2 held one, which stopped matching.
    expect(stepBack({ items: [], total: 50 }, 50)).toBe(0);
    expect(stepBack({ items: [], total: 101 }, 150)).toBe(100);
    expect(stepBack({ items: [], total: 0 }, 50)).toBeNull();
    expect(stepBack({ items: [], total: 10 }, 0)).toBeNull();
    expect(stepBack({ items: [account()], total: 51 }, 50)).toBeNull();
  });

  it("puts permissions in the canonical order", () => {
    expect(canonical(["quant", "owner_analytics", "hunter"])).toEqual(["owner_analytics", "hunter", "quant"]);
  });

  it("notes when a lock ends and when an account was deleted", () => {
    expect(statusNote(account({ status: "locked", locked_until: "2026-12-30T10:00:00Z" }))).toMatch(/^until /);
    expect(statusNote(account({ status: "deleted", deleted_at: "2026-09-20T00:00:00Z" }))).toMatch(/^on /);
    expect(statusNote(account())).toBeNull();
  });
});

describe("the switches", () => {
  it("fix the admin's, with the old page's reason", () => {
    expect(panelMode(account({ role: "admin" }))).toEqual({ kind: "admin", reason: "Set by ADMIN_EMAIL" });
    expect(savedOf(account({ role: "admin", permissions: ["hunter", "quant"] }))).toEqual([]);
  });

  it("hold an unverified, inactive or deleted account's, in the words of the server's 409", () => {
    expect(panelMode(account({ status: "unverified" }))).toEqual({
      kind: "blocked",
      reason: "The address must be verified first",
    });
    expect(panelMode(account({ status: "inactive" })).reason).toBe("Inactive accounts can't be granted access");
    expect(panelMode(account({ status: "deleted" })).reason).toBe("Deleted accounts can't be granted access");
  });

  it("let a blocked superuser lose everything at once, and nothing less", () => {
    const paused = account({ role: "superuser", status: "inactive", permissions: ["visitor_ips", "hunter"] });
    expect(panelMode(paused)).toEqual({
      kind: "revoke-only",
      reason: "Inactive accounts can't be granted access. Their access can only be revoked in full.",
    });
  });

  it("leave an active or locked account editable", () => {
    expect(panelMode(account()).kind).toBe("editable");
    expect(panelMode(account({ status: "locked" })).kind).toBe("editable");
    expect(savedOf(account({ role: "superuser", permissions: ["hunter", "visitor_ips"] }))).toEqual([
      "visitor_ips",
      "hunter",
    ]);
  });
});

describe("Save", () => {
  it("is named by what it does", () => {
    expect(saveLabel([], [])).toBe("Save access");
    expect(saveLabel([], ["hunter"])).toBe("Make superuser");
    expect(saveLabel(["hunter"], [])).toBe("Revoke superuser");
    expect(saveLabel(["hunter"], ["hunter", "quant"])).toBe("Save access");
  });

  it("asks first, naming what is added, the IP warning, and who", () => {
    const user = account();
    expect(saveQuestion(user, [], ["visitor_ips", "hunter"])).toEqual({
      title: "Make delegate (delegate@example.com) a superuser?",
      body:
        "Adds: Visitor IP activity, Hunter. Visitor IP activity shows them the full IP address of every " +
        "anonymous visitor. They will not see other accounts or the contact inbox.",
      confirm: "Make superuser",
      isDestructive: false,
    });
  });

  it("asks before a revoke, which is destructive, and before a change", () => {
    const su = account({ username: "su", email: "su@example.com", role: "superuser" });
    expect(saveQuestion(su, ["visitor_ips", "hunter"], [])).toEqual({
      title: "Revoke superuser access from su (su@example.com)?",
      body: "Removes: Visitor IP activity, Hunter. They lose every area on their next request.",
      confirm: "Revoke superuser",
      isDestructive: true,
    });
    const change = saveQuestion(account({ username: null }), ["hunter"], ["quant"]);
    expect(change.title).toBe("Change access for delegate@example.com?");
    expect(change.body).toBe("Adds: Quant (research). Removes: Hunter.");
  });

  it("asks before dropping unsaved changes", () => {
    expect(discardQuestion(account())).toEqual({
      title: "Discard your changes?",
      body: "The access you changed for delegate (delegate@example.com) has not been saved.",
      confirm: "Discard changes",
      cancel: "Keep editing",
      isDestructive: true,
    });
  });

  it("says what it did, and the old page's sentence when it failed", () => {
    expect(savedText("Make superuser", "a@example.com")).toBe("a@example.com is now a superuser.");
    expect(savedText("Revoke superuser", "a@example.com")).toBe("Superuser access revoked for a@example.com.");
    expect(savedText("Save access", "a@example.com")).toBe("Access updated for a@example.com.");
    expect(SAVE_FAILED).toBe("Could not update access. Try again.");
  });

  it("takes the server's answer as the account's new state", () => {
    const user = account({ superuser_granted_at: null });
    const granted = afterSave(
      user,
      {
        role: "superuser",
        superuser_granted_at: "2026-09-27T00:00:00Z",
        permissions: ["hunter", "visitor_ips"],
      },
      ["visitor_ips", "hunter"],
    );
    expect(granted).toMatchObject({
      role: "superuser",
      superuser_granted_at: "2026-09-27T00:00:00Z",
      permissions: ["visitor_ips", "hunter"],
    });
    const revoked = afterSave(account({ role: "superuser", superuser_granted_at: "2026-09-02T00:00:00Z" }), {}, []);
    expect(revoked).toMatchObject({ role: "user", superuser_granted_at: null, permissions: [] });
  });
});
