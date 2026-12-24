/**
 * Old addresses (R12): the live page's `admin.html`, each `#tab`, and `#logs?…` with its
 * filters, which move into the query. A tab the account may not open goes to the first it may.
 */
import { describe, expect, it } from "vitest";
import { adminRoutes } from "../answers";
import { superuser } from "../stand-in";
import { address, heading, open } from "./page";

const TABS = [
  ["overview", "Overview", "/admin/"],
  ["visitors", "Visitors", "/admin/visitors"],
  ["users", "Users", "/admin/users"],
  ["inbox", "Inbox", "/admin/inbox"],
  ["theme", "Theme", "/admin/theme"],
  ["logs", "Logs", "/admin/logs"],
] as const;

describe("the live page's addresses", () => {
  it.each(["/admin.html", "/admin", "/admin/admin.html", "/admin/index.html"])(
    "open Overview from %s",
    async (path) => {
      await open(path, adminRoutes(), { isWholePath: true });
      expect(await heading("Overview")).toBeVisible();
      expect(address()).toBe("/admin/");
    },
  );

  it.each(TABS)("lead admin.html#%s to its tab", async (tab, name, path) => {
    await open(`/admin.html#${tab}`, adminRoutes(), { isWholePath: true });
    expect(await heading(name)).toBeVisible();
    expect(address()).toBe(path);
  });

  it.each(TABS)("lead #%s inside the folder to its tab", async (tab, name, path) => {
    await open(`/#${tab}`, adminRoutes());
    expect(await heading(name)).toBeVisible();
    expect(address()).toBe(path);
  });

  it("carry Logs' filters into the query", async () => {
    await open("/admin.html#logs?service=httpd&level=ERROR", adminRoutes(), { isWholePath: true });
    expect(await heading("Logs")).toBeVisible();
    expect(address()).toBe("/admin/logs?service=httpd&level=ERROR");
  });

  it("lead a fragment that names no tab to the first one", async () => {
    await open("/admin.html#nothing", adminRoutes(), { isWholePath: true });
    expect(await heading("Overview")).toBeVisible();
    // As on the live page, a fragment that is not a tab's is left alone.
    expect(window.location.pathname).toBe("/admin/");
  });

  it("lead an address that is no tab to the first one", async () => {
    await open("/nowhere", adminRoutes());
    expect(await heading("Overview")).toBeVisible();
    expect(address()).toBe("/admin/");
  });

  it.each(["#overview", "#users", "#logs?level=ERROR"])(
    "lead %s to Visitors for a visitor-IP superuser, the first tab they may open",
    async (hash) => {
      await open(`/admin.html${hash}`, adminRoutes(), { isWholePath: true, account: superuser(["visitor_ips"]) });
      expect(await heading("Visitors")).toBeVisible();
      expect(address()).toBe("/admin/visitors");
    },
  );
});
