/**
 * The gate (R6) and what goes with a session (R7), ported from `frontend/tests/admin.test.js`:
 * nothing of the admin page is asked for before `/auth/me` admits the account, and nothing of
 * one account is left, or arrives late, once the session has ended or changed.
 */
import { AUTH_CHANGED } from "@shared/auth/tokens.ts";
import { describe, expect, it, vi } from "vitest";
import { adminRoutes, overviewReport } from "../answers";
import { superuser, tokenFor, user } from "../stand-in";
import { act, fromAnotherTab, heading, later, open, type Sent, screen, settle, status, waitFor } from "./page";

const OTHER_ID = "33333333-3333-4333-8333-333333333333";

/** The requests to the admin routes, by route. */
const adminAsked = (sent: { route: string }[]) =>
  sent.filter(({ route }) => route.includes(" /admin/")).map(({ route }) => route);

/** What the admin had on screen. */
const ADMIN_FIGURE = "4,321";
const adminData = () => ({ ...adminRoutes(), "GET /admin/analytics/overview": overviewReport({ sessions: 4321 }) });

/** Nothing that was on screen is left. */
const isGone = () => {
  expect(screen.queryByText(ADMIN_FIGURE)).toBeNull();
  expect(screen.queryByRole("navigation", { name: "Admin sections" })).toBeNull();
  expect(screen.queryByRole("heading", { level: 1, name: "Overview" })).toBeNull();
};

describe("the gate", () => {
  it("shows the sign-in state, and asks for nothing, when signed out", async () => {
    const { sent } = await open("/", {}, { isLoggedIn: false });
    expect(await heading("Sign in required")).toBeVisible();
    expect(screen.getByRole("link", { name: "Go to the portfolio" })).toHaveAttribute("href", "/");
    expect(sent).toEqual([]);
  });

  it("treats a session the server refuses as signed out", async () => {
    const { to, sent } = await open("/", { "GET /auth/me": status(401), "POST /auth/refresh": status(401) });
    expect(await heading("Sign in required")).toBeVisible();
    expect(to("POST /auth/refresh")).toHaveLength(1);
    expect(localStorage.getItem("rj_access_token")).toBeNull();
    expect(adminAsked(sent)).toEqual([]);
  });

  it("denies a plain user before any admin request, and lets them log out", async () => {
    const { sent } = await open("/", {}, { account: user({ role: "user" }) });
    expect(await heading("No access")).toBeVisible();
    expect(screen.getByText("This account doesn't have admin access. Only the site owner can grant it.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Logout" })).toBeVisible();
    await settle();
    expect(sent.map(({ route }) => route)).toEqual(["GET /auth/me"]);
  });

  it("shows a retry state when the check itself fails, and admits on a retry", async () => {
    let isDown = true;
    const { user: person, to } = await open("/", {
      ...adminData(),
      "GET /auth/me": () => (isDown ? status(503) : user()),
    });
    expect(await heading("Couldn't check access")).toBeVisible();
    expect(screen.getByText("Couldn't reach the server. Try again in a moment.")).toBeVisible();
    isDown = false;
    await person.click(screen.getByRole("button", { name: "Try again" }));
    expect(await heading("Overview")).toBeVisible();
    expect(to("GET /auth/me")).toHaveLength(2);
  });

  it("says the same when no answer comes back at all", async () => {
    await open("/", { "GET /auth/me": () => Promise.reject(new TypeError("Failed to fetch")) });
    expect(await heading("Couldn't check access")).toBeVisible();
  });

  it('shows a superuser with none of the three "nothing here", linking only to what they hold', async () => {
    const { sent } = await open("/", {}, { account: superuser(["hunter"]) });
    expect(await heading("Nothing on this page for your account")).toBeVisible();
    expect(screen.getByText("Your access is on other staff pages.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Hunter" })).toHaveAttribute("href", "/hunter.html");
    expect(screen.queryByRole("link", { name: "Open Quant" })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to portfolio" })).toHaveAttribute("href", "/");
    await settle();
    expect(adminAsked(sent)).toEqual([]);
  });

  it("links a Quant-only superuser to Quant alone", async () => {
    await open("/", {}, { account: superuser(["quant"]) });
    await heading("Nothing on this page for your account");
    expect(screen.getByRole("link", { name: "Open Quant" })).toHaveAttribute("href", "/quant/");
    expect(screen.queryByRole("link", { name: "Open Hunter" })).toBeNull();
  });

  it("asks for nothing of the admin page until /auth/me has admitted the account", async () => {
    const me = later<unknown>();
    const { sent } = await open("/", { ...adminData(), "GET /auth/me": () => me.answer });
    expect(await screen.findByText("Checking access…")).toBeVisible();
    await settle();
    expect(sent.map(({ route }) => route)).toEqual(["GET /auth/me"]);
    me.give(user());
    expect(await screen.findByText(ADMIN_FIGURE)).toBeVisible();
    expect(adminAsked(sent).length).toBeGreaterThan(0);
  });

  it("ends in no access, without going round, when an admin route refuses", async () => {
    const { to } = await open("/", { ...adminData(), "GET /admin/analytics/overview": status(403) });
    expect(await heading("No access")).toBeVisible();
    await settle();
    await settle();
    expect(to("GET /auth/me")).toHaveLength(2);
    isGone();
  });

  it("writes the account's name as text", async () => {
    const name = "<img src=x onerror=alert(1)>";
    const { container } = await open("/", adminData(), { account: user({ username: name }) });
    await heading("Overview");
    const menu = screen.getByRole("button", { name: `Account menu for ${name}` });
    expect(menu.textContent).toContain(name);
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("the end of a session", () => {
  it("clears the page at once on Logout, then ends the session", async () => {
    // jsdom has nowhere to go, and says so.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ending = later<unknown>();
    const { user: person, to } = await open("/", { ...adminData(), "POST /auth/logout": () => ending.answer });
    await screen.findByText(ADMIN_FIGURE);
    await person.click(screen.getByRole("button", { name: "Account menu for owner" }));
    await person.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await waitFor(isGone);
    ending.give({ message: "ok" });
    await waitFor(() => expect(localStorage.getItem("rj_access_token")).toBeNull());
    expect(to("POST /auth/logout")).toHaveLength(1);
  });

  it("clears every figure when the session ends in this tab", async () => {
    await open("/", adminData());
    await screen.findByText(ADMIN_FIGURE);
    localStorage.clear();
    act(() => void window.dispatchEvent(new Event(AUTH_CHANGED)));
    expect(await heading("Sign in required")).toBeVisible();
    isGone();
  });

  it("asks again for somebody else signed in in this tab, and keeps nothing of the first", async () => {
    const { to } = await open("/", {
      ...adminData(),
      "GET /auth/me": ({ token }: Sent) =>
        token?.includes(btoa(JSON.stringify({ sub: OTHER_ID })))
          ? superuser(["visitor_ips"], { id: OTHER_ID })
          : user(),
    });
    await screen.findByText(ADMIN_FIGURE);
    localStorage.setItem("rj_access_token", tokenFor(OTHER_ID));
    act(() => void window.dispatchEvent(new Event(AUTH_CHANGED)));
    expect(await heading("Visitors")).toBeVisible();
    expect(to("GET /auth/me")).toHaveLength(2);
    expect(screen.queryByText(ADMIN_FIGURE)).toBeNull();
    expect(screen.queryByRole("link", { name: "Users" })).toBeNull();
  });

  it("survives a token renewed in another tab, but not a sign-out or another account there", async () => {
    const { to } = await open("/", {
      ...adminData(),
      "GET /auth/me": ({ token }: Sent) =>
        token?.includes(btoa(JSON.stringify({ sub: OTHER_ID }))) ? user({ id: OTHER_ID, username: "other" }) : user(),
    });
    await screen.findByText(ADMIN_FIGURE);

    // The same account, a new token.
    localStorage.setItem("rj_access_token", tokenFor(user().id));
    fromAnotherTab("rj_access_token");
    fromAnotherTab("theme");
    await settle();
    expect(to("GET /auth/me")).toHaveLength(1);
    expect(screen.getByText(ADMIN_FIGURE)).toBeVisible();

    localStorage.setItem("rj_access_token", tokenFor(OTHER_ID));
    fromAnotherTab("rj_access_token");
    expect(await screen.findByRole("button", { name: "Account menu for other" })).toBeVisible();
    expect(to("GET /auth/me")).toHaveLength(2);

    localStorage.removeItem("rj_access_token");
    fromAnotherTab("rj_access_token");
    expect(await heading("Sign in required")).toBeVisible();
    isGone();
  });

  it("takes everything away when the account loses its access", async () => {
    let isLost = false;
    await open("/", {
      ...adminData(),
      "GET /auth/me": () => (isLost ? user({ role: "user" }) : user()),
    });
    await screen.findByText(ADMIN_FIGURE);
    isLost = true;
    act(() => void window.dispatchEvent(new Event(AUTH_CHANGED)));
    expect(await heading("No access")).toBeVisible();
    isGone();
  });

  it("never paints an answer that arrives after the session changed", async () => {
    const late = later<unknown>();
    let calls = 0;
    await open("/", {
      ...adminData(),
      "GET /admin/analytics/overview": () => (++calls === 1 ? late.answer : overviewReport({ sessions: 55 })),
      "GET /auth/me": ({ token }: Sent) =>
        token?.includes(btoa(JSON.stringify({ sub: OTHER_ID }))) ? user({ id: OTHER_ID, username: "other" }) : user(),
    });
    await heading("Overview");
    localStorage.setItem("rj_access_token", tokenFor(OTHER_ID));
    fromAnotherTab("rj_access_token");
    expect(await screen.findByRole("button", { name: "Account menu for other" })).toBeVisible();
    expect(await screen.findByText("55")).toBeVisible();
    late.give(overviewReport({ sessions: 4321 }));
    await settle();
    expect(screen.queryByText(ADMIN_FIGURE)).toBeNull();
    expect(screen.getByText("55")).toBeVisible();
  });
});
