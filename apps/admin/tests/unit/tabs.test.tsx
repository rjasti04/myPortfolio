/**
 * Tabs by permission (R11), ported from `frontend/tests/admin.test.js`: Overview for owner
 * analytics or the client error report, with only the panels each holds; Visitors for visitor
 * IP activity; Users, Inbox, Theme and Logs for the admin alone. A tab or a panel that is not
 * shown is never requested, even by address.
 */
import type { User } from "@shared/types/auth.ts";
import { describe, expect, it } from "vitest";
import type { Permission } from "@/domain/permissions";
import { adminRoutes } from "../answers";
import { superuser, user } from "../stand-in";
import { onPhone } from "./setup";
import { address, heading, open, openMenu, screen, settle, waitFor } from "./page";

const ALL = ["Overview", "Visitors", "Users", "Inbox", "Theme", "Logs"];
const AGGREGATES = ["overview", "funnel", "locations", "llm"];

/** The admin routes asked, by their last part, without repeats. */
const asked = (sent: { route: string }[]) =>
  [
    ...new Set(sent.filter(({ route }) => route.startsWith("GET /admin/")).map(({ route }) => route.split("/").at(-1))),
  ].sort();

/** The names in the tab list; none when there is no list. */
const tabNames = () => {
  const nav = screen.queryByRole("navigation", { name: "Admin sections" });
  return nav ? [...nav.querySelectorAll("a")].map((link) => link.textContent) : [];
};

interface Case {
  who: string;
  account: User;
  tabs: string[];
  first: string;
  requests: string[];
}

const as = (permissions: Permission[]) => superuser(permissions);

const CASES: Case[] = [
  { who: "the admin", account: user(), tabs: ALL, first: "Overview", requests: [...AGGREGATES, "errors"] },
  {
    who: "an owner-analytics superuser",
    account: as(["owner_analytics"]),
    tabs: [],
    first: "Overview",
    requests: AGGREGATES,
  },
  {
    who: "a client-error superuser",
    account: as(["client_errors"]),
    tabs: [],
    first: "Overview",
    requests: ["errors"],
  },
  {
    who: "a visitor-IP superuser",
    account: as(["visitor_ips"]),
    tabs: [],
    first: "Visitors",
    requests: ["ip-activity"],
  },
  {
    who: "an analytics and visitor-IP superuser",
    account: as(["owner_analytics", "visitor_ips"]),
    tabs: ["Overview", "Visitors"],
    first: "Overview",
    requests: AGGREGATES,
  },
  {
    who: "an error-report and visitor-IP superuser",
    account: as(["client_errors", "visitor_ips"]),
    tabs: ["Overview", "Visitors"],
    first: "Overview",
    requests: ["errors"],
  },
  {
    who: "a superuser with all three, and Hunter and Quant",
    account: as(["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"]),
    tabs: ["Overview", "Visitors"],
    first: "Overview",
    requests: [...AGGREGATES, "errors"],
  },
];

describe("the tabs an account may open", () => {
  it.each(CASES)("are the old page's for $who", async ({ account, tabs, first, requests }) => {
    const { sent } = await open("/", adminRoutes(), { account });
    expect(await heading(first)).toBeVisible();
    // A list of one is noise: the old page hid it too.
    expect(tabNames()).toEqual(tabs);
    await waitFor(() => expect(asked(sent)).toEqual([...requests].sort()));
    await settle();
    expect(asked(sent)).toEqual([...requests].sort());
  });

  it.each(["users", "inbox", "theme", "logs"])("keep %s from a superuser, even by address", async (tab) => {
    const { sent } = await open(`/${tab}`, adminRoutes(), { account: as(["owner_analytics", "visitor_ips"]) });
    expect(await heading("Overview")).toBeVisible();
    expect(address()).toBe("/admin/");
    await settle();
    expect(asked(sent)).toEqual([...AGGREGATES].sort());
  });

  it("keep Overview from a visitor-IP superuser by address, and ask none of its panels", async () => {
    const { sent } = await open("/", adminRoutes(), { account: as(["visitor_ips"]) });
    await heading("Visitors");
    expect(address()).toBe("/admin/visitors");
    await settle();
    expect(asked(sent)).toEqual(["ip-activity"]);
  });

  it("load each tab only when it is opened", async () => {
    const { sent, user: person } = await open("/", adminRoutes());
    await heading("Overview");
    await settle();
    expect(asked(sent)).not.toContain("ip-activity");
    await person.click(screen.getByRole("link", { name: "Visitors" }));
    expect(await heading("Visitors")).toBeVisible();
    await waitFor(() => expect(asked(sent)).toContain("ip-activity"));
    await person.click(screen.getByRole("link", { name: "Users" }));
    expect(await heading("Users")).toBeVisible();
    expect(screen.getByRole("link", { name: "Users" })).toHaveAttribute("aria-current", "page");
  });

  it("are offered as a bottom bar with a More dialog on phone widths", async () => {
    onPhone();
    const { user: person } = await open("/visitors", adminRoutes());
    await heading("Visitors");
    expect(screen.getByRole("link", { name: "Visitors" })).toHaveAttribute("aria-current", "page");
    await person.click(screen.getByRole("button", { name: "More" }));
    const dialog = await screen.findByRole("dialog", { name: "More sections" });
    expect(dialog).toBeVisible();
    await person.click(screen.getByRole("link", { name: "Logs" }));
    expect(await heading("Logs")).toBeVisible();
    expect(address()).toBe("/admin/logs");
  });

  it("show the role, and offer Hunter and Quant only to an account that holds each", async () => {
    const { user: person } = await open("/", adminRoutes(), { account: as(["owner_analytics", "hunter"]) });
    await heading("Overview");
    expect(screen.getByText("Superuser")).toBeVisible();
    await openMenu(person, "Account menu for staff");
    expect(await screen.findByRole("menuitem", { name: "Hunter" })).toHaveAttribute("href", "/hunter/");
    expect(screen.queryByRole("menuitem", { name: "Quant" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Back to portfolio" })).toHaveAttribute("href", "/");
  });
});
