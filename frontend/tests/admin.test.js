import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

/* The /admin page: the role gate, the tabs each role gets, the shared
   reporting window, sign-out, and the copy of the SPA header it wears. */

const ACCESS_TOKEN_KEY = "rj_access_token";
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const REPORTS = {
  overview: { sessions: 5, distinct_ips: 4, active_sessions: 1, event_types: [], devices: [] },
  funnel: { total_hits: 0, steps: [], transitions: [] },
  commands: { commands: [] },
  llm: { turns: 0, input_tokens: 0, output_tokens: 0, cache_hit_rate: 0, mean_latency_ms: null, by_model: [] },
};
const IP_PAGE = { window_days: 30, total_events: 0, total_ips: 0, offset: 0, limit: 25, sort: "last_seen", items: [] };
const USER_PAGE = { items: [], total: 0, offset: 0, limit: 50 };
const ALL = ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"];
// What /auth/me reports by role, unless a test names the permissions (ADR-037).
const PERMISSIONS = { admin: ALL, superuser: ["owner_analytics", "client_errors", "visitor_ips"], user: [] };

describe("Admin page", () => {
  let dom;
  let initAdminPage;
  let calls;
  let respond;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
  const $ = (id) => document.getElementById(id);
  const visible = (id) => !$(id).hidden;

  const staff =
    (role, overrides = {}, permissions = PERMISSIONS[role] || []) =>
    (url) => {
      const path = url.pathname;
      if (path.endsWith("/auth/me")) return ok({ username: "owner", email: "owner@example.com", role, permissions });
      if (path.endsWith("/auth/logout")) return ok({});
      if (overrides[path]) return overrides[path](url);
      const report = Object.keys(REPORTS).find((key) => path.endsWith(`/admin/analytics/${key}`));
      if (report) return ok(REPORTS[report]);
      if (path.endsWith("/admin/analytics/ip-activity")) return ok(IP_PAGE);
      if (path.endsWith("/admin/users")) return ok(USER_PAGE);
      return status(404);
    };
  const paths = () => calls.map((url) => url.pathname);

  before(async () => {
    const html = readFileSync(new URL("../admin.html", import.meta.url), "utf8");
    dom = new JSDOM(html, { url: "https://rjasti.com/admin", pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.MutationObserver = dom.window.MutationObserver;
    global.Element = dom.window.Element;
    // jsdom's EventTarget accepts only its own AbortSignal.
    global.AbortController = dom.window.AbortController;
    // auth.js announces sign-out with `new Event('auth-changed')`.
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    dom.window.scrollTo = () => {};
    calls = [];
    respond = () => status(404);
    global.fetch = async (url) => {
      const parsed = new URL(String(url));
      calls.push(parsed);
      return respond(parsed);
    };
    ({ initAdminPage } = await import("../js/admin.js"));
    document.dispatchEvent(new dom.window.Event("DOMContentLoaded"));
    await settle();
  });

  after(() => {
    dom.window.close();
    for (const name of [
      "window",
      "document",
      "localStorage",
      "getComputedStyle",
      "requestAnimationFrame",
      "MutationObserver",
      "Element",
      "AbortController",
      "Event",
      "fetch",
    ]) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls.length = 0;
    respond = () => status(404);
    localStorage.clear();
    dom.window.history.replaceState(null, "", "/admin");
  });

  it("shows the sign-in state, and asks for nothing, when signed out", async () => {
    await initAdminPage();

    assert.equal(visible("admin-state-signin"), true);
    assert.equal(visible("admin-state-content"), false);
    assert.deepEqual(calls, []);
    assert.equal($("nav-login-btn").getAttribute("href"), "/");
  });

  it("shows a retry state when the role check itself fails", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "saved-token");
    respond = (url) => (url.pathname.endsWith("/auth/me") ? status(503) : status(404));

    await initAdminPage();

    assert.equal(visible("admin-state-error"), true);
    assert.deepEqual(
      paths().map((path) => path.split("/").at(-1)),
      ["me"],
    );
  });

  it("denies a plain user before any admin request", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "user-token");
    respond = staff("user");

    await initAdminPage();

    assert.equal(visible("admin-state-denied"), true);
    assert.deepEqual(
      paths().map((path) => path.split("/").at(-1)),
      ["me"],
    );
    // Still signed in, so the header shows the account menu, not a login link.
    assert.ok($("nav-user-btn"));
  });

  it("gives the admin three tabs and loads each one only when opened", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");

    await initAdminPage();

    assert.equal(visible("admin-state-content"), true);
    assert.equal(visible("admin-tabs"), true);
    for (const tab of ["overview", "visitors", "users", "inbox", "theme", "logs"]) {
      assert.equal(visible(`admin-tab-${tab}`), true, tab);
    }
    assert.match($("admin-role-badge").textContent, /Admin/);
    assert.equal(paths()[0].endsWith("/auth/me"), true);
    assert.equal(paths().filter((path) => path.includes("/admin/analytics/")).length, 5);
    assert.equal(
      paths().some((path) => path.endsWith("/ip-activity") || path.endsWith("/admin/users")),
      false,
    );
    assert.match($("admin-panel-overview").textContent, /Distinct IPs/);

    $("admin-tab-visitors").click();
    await settle();
    assert.equal(visible("admin-panel-visitors"), true);
    assert.equal(visible("admin-panel-overview"), false);
    assert.equal($("admin-tab-visitors").getAttribute("aria-selected"), "true");
    assert.equal(dom.window.location.hash, "#visitors");
    assert.equal(paths().filter((path) => path.endsWith("/ip-activity")).length, 1);

    $("admin-tab-users").click();
    await settle();
    assert.equal(paths().filter((path) => path.endsWith("/admin/users")).length, 1);
    // The users list does not depend on the reporting window; refresh sits in the toolbar.
    // R11: the picker is concealed in place (visibility + inert), not removed,
    // so the controls row keeps its space.
    assert.equal($("admin-window").hidden, false);
    assert.equal($("admin-window").classList.contains("admin-window--concealed"), true);
    assert.equal($("admin-window").hasAttribute("inert"), true);
    assert.equal($("admin-refresh").parentElement.classList.contains("admin-toolbar"), true);
    assert.equal($("admin-refresh").previousElementSibling.classList.contains("admin-search"), true);

    // Going back does not refetch what is already on screen, and restores the refresh.
    $("admin-tab-overview").click();
    await settle();
    assert.equal($("admin-refresh").parentElement.id, "admin-controls");
    assert.equal(paths().filter((path) => path.includes("/admin/analytics/overview")).length, 1);
    assert.equal($("admin-window").classList.contains("admin-window--concealed"), false);
    assert.equal($("admin-window").hasAttribute("inert"), false);
  });

  it("opens Visitors from the Distinct IPs tile (R9)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();

    const tile = [...$("admin-panel-overview").querySelectorAll(".admin-kpi")].find(
      (node) => node.querySelector(".admin-kpi-label").textContent === "Distinct IPs",
    );
    assert.equal(tile.tagName, "BUTTON");
    tile.click();
    await settle();
    assert.equal(visible("admin-panel-visitors"), true);
    assert.equal($("admin-tab-visitors").getAttribute("aria-selected"), "true");
    assert.equal(document.activeElement, $("admin-tab-visitors"), "focus follows to the tab it opened");
    assert.equal(paths().filter((path) => path.endsWith("/ip-activity")).length, 1);
  });

  it("asks the overview to compare with the previous window (R8)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();
    const overview = calls.find((url) => url.pathname.endsWith("/admin/analytics/overview"));
    assert.equal(overview.searchParams.get("compare"), "true");
  });

  it("gives a superuser the overview and visitors, with no admin-only request", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser");
    dom.window.history.replaceState(null, "", "/admin#users");

    await initAdminPage();

    assert.equal(visible("admin-state-content"), true);
    assert.equal(visible("admin-tabs"), true);
    assert.equal(visible("admin-tab-overview"), true);
    assert.equal(visible("admin-tab-visitors"), true);
    assert.equal(visible("admin-tab-users"), false);
    assert.equal(visible("admin-tab-theme"), false, "the Theme tab is admin-only (R10)");
    assert.equal(visible("admin-tab-logs"), false, "the Logs tab is admin-only");
    assert.equal(visible("admin-tab-inbox"), false, "the Inbox tab is admin-only (R16)");
    assert.equal(visible("admin-panel-overview"), true, "an admin-only hash falls back to the overview");
    assert.match($("admin-role-badge").textContent, /Superuser/);
    assert.equal(
      paths().some((path) => path.endsWith("/ip-activity")),
      false,
      "visitors loads only when opened",
    );

    $("admin-tab-visitors").click();
    await settle();
    assert.equal(visible("admin-panel-visitors"), true);
    assert.equal(paths().filter((path) => path.endsWith("/ip-activity")).length, 1);
    assert.equal(
      paths().some((path) => path.includes("/admin/users")),
      false,
    );
  });

  // R55, R84 (.claude/specs/2026-11-28-quant.md): Quant is the admin's alone,
  // reached from the staff nav and the account menu, not a hero button.
  it("links Quant in the staff nav for the admin only, never for a superuser or a plain user (R55, R84)", async () => {
    assert.equal($("nav-menu-quant").hidden, true, "hidden before the gate answers");
    assert.equal(document.getElementById("admin-quant-link"), null, "the hero carries no Quant button");

    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();
    const link = $("nav-menu-quant");
    assert.equal(link.hidden, false);
    assert.equal(link.getAttribute("href"), "/quant");
    assert.equal(link.querySelector(".nav-label").textContent, "Quant");
    assert.equal(link.getAttribute("aria-current"), null);
    $("nav-user-btn").click();
    assert.equal($("nav-quant-btn").getAttribute("href"), "/quant/");
    assert.equal($("nav-quant-btn").getAttribute("aria-current"), null);

    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser");
    await initAdminPage();
    assert.equal($("nav-menu-quant").hidden, true, "a superuser without Quant sees no way in");
    assert.equal(document.getElementById("nav-quant-btn"), null);
    assert.equal(document.getElementById("nav-hunter-btn"), null, "nor Hunter, without that permission");
    assert.equal($("nav-menu-hunter").hidden, true);

    localStorage.setItem(ACCESS_TOKEN_KEY, "user-token");
    respond = staff("user");
    await initAdminPage();
    assert.equal($("nav-menu-quant").hidden, true);
    assert.equal(document.getElementById("nav-quant-btn"), null);

    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();
    assert.equal($("nav-menu-quant").hidden, false);
    localStorage.clear();
    await initAdminPage();
    assert.equal($("nav-menu-quant").hidden, true, "and none once signed out");
    assert.equal(
      paths().some((path) => path.includes("/quant")),
      false,
      "the admin page asks Quant nothing",
    );
  });

  /* R21 (.claude/specs/2026-12-12-superuser-permissions.md): a superuser's tabs,
     panels and links follow the permissions /auth/me names, and no panel the
     account lacks is requested at all. */
  const AGGREGATES = ["overview", "funnel", "locations", "llm"];
  const analytics = () =>
    paths()
      .filter((path) => path.includes("/admin/analytics/"))
      .map((path) => path.split("/").at(-1));

  it("gives a client-error-only superuser the Overview with the errors panel alone (R21)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser", { "/api/admin/analytics/errors": () => ok({ total: 0, groups: [] }) }, [
      "client_errors",
    ]);
    dom.window.history.replaceState(null, "", "/admin#visitors");

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-state-content"), true);
    assert.equal(visible("admin-tab-overview"), true);
    assert.equal(visible("admin-tab-visitors"), false, "Visitors needs visitor IP activity");
    assert.equal(visible("admin-tabs"), false, "a tab list of one is hidden");
    assert.deepEqual(analytics(), ["errors"], "no aggregate panel is requested");
    const titles = [...$("admin-panel-overview").querySelectorAll(".admin-card-title")].map((node) => node.textContent);
    assert.deepEqual(titles, ["Client errors"]);
    assert.equal(
      paths().some((path) => path.endsWith("/ip-activity")),
      false,
    );
  });

  it("gives an owner-analytics-only superuser the four aggregates and no errors panel (R21)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser", {}, ["owner_analytics"]);

    await initAdminPage();
    await settle();

    assert.deepEqual(analytics().sort(), [...AGGREGATES].sort());
    assert.equal(visible("admin-tab-visitors"), false);
    assert.doesNotMatch($("admin-panel-overview").textContent, /Client errors/);
    const tile = [...$("admin-panel-overview").querySelectorAll(".admin-kpi")].find(
      (node) => node.querySelector(".admin-kpi-label").textContent === "Distinct IPs",
    );
    assert.notEqual(tile.tagName, "BUTTON", "no drill-down to a tab this account lacks");
  });

  it("gives a visitor-IP-only superuser the Visitors tab alone, and no analytics request (R21)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser", {}, ["visitor_ips"]);

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-tab-overview"), false);
    assert.equal(visible("admin-tab-visitors"), true);
    assert.equal(visible("admin-panel-visitors"), true, "it opens on the one tab it has");
    assert.deepEqual(analytics(), ["ip-activity"]);
    assert.equal(paths().filter((path) => path.endsWith("/ip-activity")).length, 1);
  });

  it('shows a Hunter-and-Quant superuser "nothing on this page", linking to both (R21)', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser", {}, ["hunter", "quant"]);

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-state-empty"), true);
    assert.equal(visible("admin-state-content"), false);
    assert.equal(visible("admin-state-denied"), false);
    assert.match($("admin-state-empty").textContent, /Nothing on this page for your account/);
    const links = [...$("admin-state-empty-links").querySelectorAll("a")].map((link) => link.getAttribute("href"));
    assert.deepEqual(links, ["/hunter/", "/quant/", "/"]);
    assert.deepEqual(paths(), ["/api/auth/me"], "nothing else is requested");
    assert.equal($("nav-menu-hunter").hidden, false);
    assert.equal($("nav-menu-quant").hidden, false);
    assert.ok($("nav-hunter-btn"));
    assert.ok($("nav-quant-btn"));
  });

  it("links only what a single-permission superuser holds (R21)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser", {}, ["quant"]);
    await initAdminPage();
    assert.deepEqual(
      [...$("admin-state-empty-links").querySelectorAll("a")].map((link) => link.getAttribute("href")),
      ["/quant/", "/"],
    );
    assert.equal($("nav-menu-hunter").hidden, true);
    assert.equal(document.getElementById("nav-hunter-btn"), null);

    respond = staff("superuser", {}, ["hunter", "owner_analytics"]);
    await initAdminPage();
    await settle();
    assert.equal(visible("admin-state-content"), true);
    assert.equal($("nav-menu-hunter").hidden, false);
    assert.equal($("nav-menu-quant").hidden, true);
    assert.ok($("nav-hunter-btn"));
    assert.equal(document.getElementById("nav-quant-btn"), null);
    assert.equal(visible("admin-state-empty"), false);
  });

  it("keeps the Theme tab from a superuser, even by address, and asks for no theme route (R10)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser");
    dom.window.history.replaceState(null, "", "/admin#theme");

    await initAdminPage();

    assert.equal(visible("admin-tab-theme"), false);
    assert.equal(visible("admin-panel-theme"), false);
    assert.equal(visible("admin-panel-overview"), true);
    assert.equal(
      paths().some((path) => path.endsWith("/theme")),
      false,
    );
  });

  it("keeps the Inbox from a superuser, even by address, and asks for no contact route (R16)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "superuser-token");
    respond = staff("superuser");
    dom.window.history.replaceState(null, "", "/admin#inbox");

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-tab-inbox"), false);
    assert.equal(visible("admin-panel-inbox"), false);
    assert.equal(visible("admin-panel-overview"), true);
    assert.equal(
      paths().some((path) => path.includes("/admin/contact")),
      false,
    );
  });

  it("opens the Inbox for the admin, with no reporting window (R16)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin", { "/api/admin/contact": () => ok({ total: 0, items: [] }) });
    dom.window.history.replaceState(null, "", "/admin#inbox");

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-tab-inbox"), true);
    assert.equal(visible("admin-panel-inbox"), true);
    const call = calls.find((url) => url.pathname.endsWith("/admin/contact"));
    assert.equal(call.searchParams.get("include_archived"), "false");
    assert.equal($("admin-window").classList.contains("admin-window--concealed"), true);
    assert.match($("admin-panel-inbox").textContent, /No messages in the inbox/);
  });

  it("opens the Theme tab for the admin, with no reporting window (R10)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin", { "/api/theme": () => ok({ theme: null }) });
    dom.window.history.replaceState(null, "", "/admin#theme");

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-panel-theme"), true);
    assert.equal(paths().filter((path) => path.endsWith("/api/theme")).length, 1);
    assert.equal($("admin-window").classList.contains("admin-window--concealed"), true);
    assert.ok($("admin-panel-theme").querySelector('[role="combobox"]'));
  });

  it("opens the tab named in the address", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    dom.window.history.replaceState(null, "", "/admin#users");

    await initAdminPage();

    assert.equal(visible("admin-panel-users"), true);
    assert.equal(paths().filter((path) => path.endsWith("/admin/users")).length, 1);
    assert.equal(
      paths().some((path) => path.includes("/admin/analytics/")),
      false,
    );
  });

  it("moves between tabs with the arrow keys", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();

    const key = (name) =>
      $("admin-tabs").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: name, bubbles: true }));
    key("ArrowRight");
    assert.equal(document.activeElement, $("admin-tab-visitors"));
    assert.equal($("admin-tab-visitors").tabIndex, 0);
    assert.equal($("admin-tab-overview").tabIndex, -1);
    key("End");
    assert.equal(document.activeElement, $("admin-tab-logs"), "Logs is the last tab");
    key("ArrowRight");
    assert.equal(document.activeElement, $("admin-tab-overview"));
    await settle();
  });

  it("opens Logs from #logs?…, and keeps its filters in the hash across tab switches", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    const base = staff("admin");
    const emptyLogs = {
      status: "connected",
      key: "logs:list",
      total_buffered: 0,
      scanned: 0,
      has_more: false,
      next_cursor: null,
      gap: false,
      summary: [],
      summary_scanned: 0,
      logs: [],
    };
    respond = (url) => (url.pathname.endsWith("/admin/logs") ? ok(emptyLogs) : base(url));
    dom.window.history.replaceState(null, "", "/admin#logs?service=httpd&level=ERROR");

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-panel-logs"), true, "the query does not stop the hash naming the tab");
    assert.equal(dom.window.location.hash, "#logs?service=httpd&level=ERROR", "selecting Logs kept the query");
    const logsCall = calls.find((url) => url.pathname.endsWith("/admin/logs"));
    assert.equal(logsCall.searchParams.get("service"), "httpd");
    assert.equal(logsCall.searchParams.get("level"), "ERROR");

    $("admin-tab-overview").click();
    await settle();
    assert.equal(dom.window.location.hash, "");
    $("admin-tab-logs").click();
    await settle();
    assert.equal(
      dom.window.location.hash,
      "#logs?service=httpd&level=ERROR",
      "coming back restores the filters in the URL",
    );
  });

  it("reloads the open tab for a new reporting window", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();
    calls.length = 0;

    document.querySelector('.admin-window-btn[data-days="7"]').click();
    await settle();

    assert.equal(calls.filter((url) => url.searchParams.get("days") === "7").length, 5);
    assert.equal(document.querySelector('.admin-window-btn[aria-pressed="true"]').dataset.days, "7");

    $("admin-tab-visitors").click();
    await settle();
    const ip = calls.find((url) => url.pathname.endsWith("/ip-activity"));
    assert.equal(ip.searchParams.get("days"), "7");
  });

  it("refreshes the open tab on demand and says when it last loaded", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();
    assert.match($("admin-updated").textContent, /^Updated /);
    calls.length = 0;

    $("admin-refresh").click();
    await settle();
    // Only the open tab reloads, and it reloads although its window is unchanged.
    assert.equal(paths().filter((path) => path.includes("/admin/analytics/")).length, 5);
    assert.equal(
      paths().some((path) => path.endsWith("/ip-activity") || path.endsWith("/admin/users")),
      false,
    );
    assert.equal($("admin-refresh").hasAttribute("aria-busy"), false);

    // Signing out takes the timestamp with the figures.
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    await initAdminPage();
    assert.equal($("admin-updated").textContent, "");
  });

  it("clears every figure when the session ends elsewhere", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin");
    await initAdminPage();
    assert.notEqual($("admin-panel-overview").textContent, "");

    localStorage.clear();
    dom.window.dispatchEvent(new dom.window.Event("auth-changed"));
    await settle();

    assert.equal(visible("admin-state-signin"), true);
    assert.equal(visible("admin-state-content"), false);
    for (const tab of ["overview", "visitors", "users"]) {
      assert.equal($(`admin-panel-${tab}`).textContent, "", tab);
    }
    assert.equal($("admin-role-badge").textContent, "");
  });

  it("survives a token refresh in another tab, but not a sign-out or another account", async () => {
    const jwt = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.y`;
    localStorage.setItem(ACCESS_TOKEN_KEY, jwt("admin-id"));
    respond = staff("admin");
    await initAdminPage();
    const storage = () => dom.window.dispatchEvent(new dom.window.StorageEvent("storage", { key: ACCESS_TOKEN_KEY }));

    calls.length = 0;
    localStorage.setItem(ACCESS_TOKEN_KEY, jwt("admin-id"));
    storage();
    await settle();
    assert.deepEqual(calls, [], "a rotated token for the same account changes nothing");
    assert.notEqual($("admin-panel-overview").textContent, "");

    localStorage.setItem(ACCESS_TOKEN_KEY, jwt("someone-else"));
    storage();
    await settle();
    assert.equal(paths().filter((path) => path.endsWith("/auth/me")).length, 1, "another account re-runs the gate");

    localStorage.removeItem(ACCESS_TOKEN_KEY);
    storage();
    await settle();
    assert.equal(visible("admin-state-signin"), true);
    assert.equal($("admin-panel-overview").textContent, "");
  });

  it("shows the denied state, without looping, when a data route refuses", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = staff("admin", { "/api/admin/analytics/overview": () => status(403) });

    await initAdminPage();
    await settle();

    assert.equal(visible("admin-state-denied"), true);
    assert.equal($("admin-panel-overview").textContent, "");
    assert.equal(paths().filter((path) => path.endsWith("/auth/me")).length, 2);
  });

  it("signs out from the account menu and takes the figures with it", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    localStorage.setItem("rj_refresh_token", "refresh");
    respond = staff("admin");
    await initAdminPage();

    $("nav-user-btn").click();
    assert.equal($("nav-user-btn").getAttribute("aria-expanded"), "true");
    assert.equal($("nav-admin-btn").getAttribute("aria-current"), "page");
    assert.equal($("nav-admin-btn").getAttribute("href"), "/admin/");
    $("nav-logout-btn").click();
    await settle();

    assert.equal(localStorage.getItem(ACCESS_TOKEN_KEY), null);
    assert.ok(paths().some((path) => path.endsWith("/auth/logout")));
    assert.equal($("admin-panel-overview").textContent, "");
    assert.equal(visible("admin-state-content"), false);
  });

  it("renders the signed-in name as text", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "admin-token");
    respond = (url) =>
      url.pathname.endsWith("/auth/me")
        ? ok({ username: "<img src=x onerror=alert(1)>", email: "x@example.com", role: "admin" })
        : staff("admin")(url);

    await initAdminPage();

    assert.equal(document.querySelector("#admin-who img"), null);
    assert.match($("admin-who").textContent, /<img src=x/);
    assert.equal(document.querySelector("#nav-auth-container img"), null);
  });

  describe("header", () => {
    const parse = (file) => new JSDOM(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).window.document;
    const index = parse("index.html");
    const admin = parse("admin.html");
    const squash = (node) => node.outerHTML.replace(/\s+/g, " ").trim();

    it("is the SPA header, control for control", () => {
      for (const id of ["theme-customizer-dropdown", "hamburger-toggle", "worldcup-link", "ucl-link", "theme-toggle"]) {
        assert.equal(squash(admin.getElementById(id)), squash(index.getElementById(id)), `#${id} drifted`);
      }
      assert.equal(squash(admin.querySelector(".nav-menu-title")), squash(index.querySelector(".nav-menu-title")));
      assert.equal(squash(admin.querySelector(".nav-menu-close")), squash(index.querySelector(".nav-menu-close")));
      assert.equal(admin.querySelector(".nav-menu-subtitle").textContent.trim(), "Staff navigation");
      const shape = (doc) =>
        [...doc.querySelector("#header").children].map((node) => `${node.tagName}#${node.id}.${node.className}`);
      assert.deepEqual(shape(admin), shape(index));
      const actions = (doc) => [...doc.querySelector("#header .header-actions").children].map((node) => node.id);
      assert.deepEqual(actions(admin), actions(index));
    });

    it("lists the staff pages, not the portfolio sections (R6)", () => {
      const links = [...admin.querySelectorAll("#nav-menu .nav-menu-links a")].map((link) => ({
        label: link.textContent.trim(),
        href: link.getAttribute("href"),
        current: link.getAttribute("aria-current"),
      }));
      assert.deepEqual(links, [
        { label: "Dashboard", href: "/admin/", current: "page" },
        { label: "Hunter", href: "/hunter", current: null },
        { label: "Quant", href: "/quant", current: null },
        { label: "View site", href: "/", current: null },
      ]);
      // The same link markup as the SPA nav: icon, label, arrow.
      for (const link of admin.querySelectorAll("#nav-menu .nav-menu-links a")) {
        assert.ok(link.querySelector(".nav-icon"));
        assert.ok(link.querySelector(".nav-label"));
        assert.ok(link.querySelector(".nav-arrow"));
        assert.equal(link.dataset.target, undefined, "nothing routes in place on /admin");
      }
      assert.equal(admin.querySelector('#nav-menu a[href^="/#"]'), null, "no portfolio section links");
      // Hunter and Quant ship hidden until the gate names an account holding each (R21).
      assert.equal(admin.querySelectorAll('#nav-menu a[href^="/quant"]').length, 1);
      assert.equal(admin.getElementById("nav-menu-quant").hasAttribute("hidden"), true);
      assert.equal(admin.getElementById("nav-menu-hunter").hasAttribute("hidden"), true);
      assert.equal(admin.getElementById("admin-quant-link"), null, "no Quant button in the hero (R55)");
    });

    it("carries the page footnote to the privacy note", () => {
      assert.ok(admin.querySelector('.admin-footnote a[href="/privacy"]'));
    });

    it("keeps the aggregate panel off the visitor Activity section", () => {
      const activityJs = readFileSync(new URL("../js/activity.js", import.meta.url), "utf8");
      assert.equal(index.getElementById("act-owner"), null);
      assert.doesNotMatch(activityJs, /owner-analytics|admin-overview/);
    });
  });
});
