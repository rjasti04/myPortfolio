import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";

/* R26 (.claude/specs/2026-10-03-hunter.md), R22 (2026-12-12-superuser-permissions):
   /hunter.html admits only the admin and a superuser holding the Hunter
   permission from /auth/me, makes no /hunter request for anyone else,
   renders server text as text, and writes every API URL in the literal
   `${API_BASE}/hunter/...` form the backend contract test greps for. */

const ACCESS_TOKEN_KEY = "rj_access_token";
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};

const APPLICATIONS = {
  items: [
    {
      id: "a1",
      posting_id: "p1",
      status: "needs_input",
      status_changed_at: null,
      block_reason: "jd_text_required",
      target: "greenhouse",
      title: "<img src=x onerror=alert(1)>",
      company: "Acme",
      apply_url: null,
      fit_score: 81,
      rewrite_level: 2,
      apply_mode_at_decision: null,
      submitted_at: null,
      ghosted: false,
      version: 1,
    },
    {
      id: "a2",
      posting_id: "p2",
      status: "submitted",
      status_changed_at: null,
      block_reason: null,
      target: "lever",
      title: "Data Engineer",
      company: "Globex",
      apply_url: null,
      fit_score: null,
      rewrite_level: 1,
      apply_mode_at_decision: "copilot",
      submitted_at: null,
      ghosted: true,
      version: 4,
    },
  ],
  counts: { needs_input: 1, submitted: 7 },
};

const METRICS = {
  days: 30,
  response_rate: 0.25,
  funnel: { tailored: 4, submitted: 4, responded: 1, interviewing: 0, offer: 0, rejected: 0, ghosted: 1 },
  by_apply_mode: [],
  by_rewrite_level: [{ key: "2", submitted: 4, responded: 1, response_rate: 0.25 }],
  by_source: [],
  by_master_variant: [],
};

const ALL = ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"];
const PERMISSIONS = { admin: ALL, superuser: ["hunter"] };
const TAB_ORDER = ["pipeline", "dashboard", "resumes", "profile", "answers", "searches", "mail", "vault"];

describe("Hunter page gate (R26)", () => {
  let dom;
  let initHunterPage;
  let TABS;
  let ctx;
  let calls;
  let respond;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code, detail) => ({ ok: false, status: code, json: async () => (detail ? { detail } : {}) });
  const $ = (id) => document.getElementById(id);
  const visible = (id) => !$(id).hidden;
  const paths = () => calls.map((call) => call.url.pathname);
  const hunterCalls = () => paths().filter((path) => path.includes("/hunter"));

  const staff =
    (role, overrides = {}, permissions = PERMISSIONS[role] || []) =>
    (url) => {
      const path = url.pathname;
      if (path.endsWith("/auth/me"))
        return ok({ username: "owner", email: "owner@example.com", role, permissions, is_totp_enabled: false });
      if (path.endsWith("/auth/logout")) return ok({});
      if (overrides[path]) return overrides[path](url);
      if (path === "/api/hunter/setup")
        return ok({
          profile_ready: true,
          profile_missing: [],
          active_resume: { id: "d1", name: "Resume" },
          resumes: 1,
          core_answers: { answered: 14, total: 14, missing: [] },
          mail: { connected: true, state: "active", provider: "gmail_oauth" },
          applications: 1,
          complete: true,
        });
      if (path === "/api/hunter/applications") return ok(APPLICATIONS);
      if (path === "/api/hunter/suggestions") return ok({ items: [] });
      return status(404);
    };

  before(async () => {
    const html = readFileSync(new URL("../hunter.html", import.meta.url), "utf8");
    dom = new JSDOM(html, { url: "https://rjasti.com/hunter.html", pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.MutationObserver = dom.window.MutationObserver;
    global.Element = dom.window.Element;
    global.AbortController = dom.window.AbortController;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    dom.window.scrollTo = () => {};
    calls = [];
    respond = () => status(404);
    global.fetch = async (url, init = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, method: init.method || "GET", body: init.body });
      return respond(parsed, init);
    };
    ({ initHunterPage, TABS, ctx } = await import("../js/hunter/hunter.js"));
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
    dom.window.history.replaceState(null, "", "/hunter.html");
  });

  it("shows the sign-in state, and asks for nothing, when signed out", async () => {
    await initHunterPage();
    assert.equal(visible("hunter-state-signin"), true);
    assert.equal(visible("hunter-state-content"), false);
    assert.deepEqual(calls, []);
  });

  for (const role of ["user", "viewer", undefined]) {
    it(`denies role ${role} and makes no /hunter request`, async () => {
      localStorage.setItem(ACCESS_TOKEN_KEY, "token");
      respond = staff(role);

      const admitted = await initHunterPage();
      await settle();

      assert.equal(admitted, false);
      assert.equal(visible("hunter-state-denied"), true);
      assert.equal(visible("hunter-state-content"), false);
      assert.equal($("nav-menu-quant").hidden, true, "no Quant link in the staff nav (R84)");
      assert.deepEqual(paths(), ["/api/auth/me"]);
      assert.deepEqual(hunterCalls(), []);
      assert.deepEqual(
        [...$("hunter-panel-pipeline").children].map((el) => el.id),
        ["hunter-kpi-bar"],
      );
    });
  }

  it("shows the retry state, with no /hunter request, when /auth/me fails", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    respond = (url) => (url.pathname.endsWith("/auth/me") ? status(503) : status(404));
    await initHunterPage();
    assert.equal(visible("hunter-state-error"), true);
    assert.deepEqual(hunterCalls(), []);
  });

  for (const role of ["admin", "superuser"]) {
    it(`admits ${role} and loads only the opening tab, after /auth/me`, async () => {
      localStorage.setItem(ACCESS_TOKEN_KEY, "token");
      respond = staff(role);

      const admitted = await initHunterPage();
      await settle();

      assert.equal(admitted, true);
      assert.equal(visible("hunter-state-content"), true);
      assert.equal(paths()[0], "/api/auth/me");
      assert.deepEqual([...hunterCalls()].sort(), [
        "/api/hunter/applications",
        "/api/hunter/follow-ups",
        "/api/hunter/setup",
        "/api/hunter/suggestions",
      ]);
      assert.match($("hunter-role-badge").textContent, role === "admin" ? /Admin/ : /Superuser/);
      assert.equal($("nav-hunter-btn").getAttribute("aria-current"), "page");
      // R83: Quant is the admin's alone, right after Hunter.
      const quant = $("nav-quant-btn");
      if (role === "admin") {
        assert.ok(quant, "the admin must see the Quant link");
        assert.equal(quant.getAttribute("href"), "/quant/");
        assert.equal(quant.textContent.trim(), "Quant");
        assert.equal(quant.previousElementSibling.id, "nav-hunter-btn");
      } else {
        assert.equal(quant, null, "a superuser without Quant must not see the Quant link");
      }
      // R84: the staff nav's Quant link likewise shows for Quant holders alone.
      assert.equal($("nav-menu-quant").hidden, role !== "admin");
      assert.equal($("nav-menu-hunter").hidden, false, "this page shows in the staff nav once admitted");
    });
  }

  it("denies a superuser holding every permission but Hunter, with no /hunter request (R22)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    respond = staff("superuser", {}, ["owner_analytics", "client_errors", "visitor_ips", "quant"]);
    const admitted = await initHunterPage();
    await settle();
    assert.equal(admitted, false);
    assert.equal(visible("hunter-state-denied"), true);
    assert.deepEqual(hunterCalls(), []);
    assert.equal($("nav-menu-hunter").hidden, true);
  });

  it("links Quant for a superuser holding Hunter and Quant, and the admin page only with an admin-page permission (R22)", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    respond = staff("superuser", {}, ["hunter", "quant"]);
    assert.equal(await initHunterPage(), true);
    await settle();
    assert.equal($("nav-quant-btn").getAttribute("href"), "/quant/");
    assert.equal($("nav-menu-quant").hidden, false);
    assert.equal(document.getElementById("nav-admin-btn"), null, "nothing on /admin for this account");

    respond = staff("superuser", {}, ["hunter", "visitor_ips"]);
    await initHunterPage();
    await settle();
    assert.ok($("nav-admin-btn"));
    assert.equal(document.getElementById("nav-quant-btn"), null);
    assert.equal($("nav-menu-quant").hidden, true);
  });

  it("renders server-provided text as text, never as markup", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    respond = staff("superuser");
    await initHunterPage();
    await settle();

    const panel = $("hunter-panel-pipeline");
    assert.equal(panel.querySelector("img"), null);
    assert.ok(panel.textContent.includes("<img src=x onerror=alert(1)>"));
    // The server's counts make the board's total, not the length of the page.
    assert.equal(panel.querySelector("#hunter-board .admin-card-meta").textContent, "8 tracked");
    assert.ok(panel.querySelector("#hunter-needs-input").textContent.includes("Paste the job description"));
  });

  it("loads a tab only when it is opened", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    respond = staff("admin", { "/api/hunter/metrics": () => ok(METRICS) });
    await initHunterPage();
    await settle();
    assert.equal(hunterCalls().includes("/api/hunter/metrics"), false);

    $("hunter-tab-dashboard").click();
    await settle();
    assert.equal(visible("hunter-panel-dashboard"), true);
    assert.equal($("hunter-tab-dashboard").getAttribute("aria-selected"), "true");
    const metrics = calls.find((call) => call.url.pathname === "/api/hunter/metrics");
    assert.equal(metrics.url.searchParams.get("days"), "30");
    assert.match($("hunter-panel-dashboard").textContent, /25\.0%/);
    assert.equal(dom.window.location.hash, "#dashboard");
  });

  it("shows the denied state, without looping, when a Hunter route refuses", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    respond = staff("superuser", { "/api/hunter/applications": () => status(403) });
    await initHunterPage();
    await settle();
    assert.equal(visible("hunter-state-denied"), true);
    assert.equal(paths().filter((path) => path.endsWith("/auth/me")).length, 2);
    assert.deepEqual(
      [...$("hunter-panel-pipeline").children].map((el) => el.id),
      ["hunter-kpi-bar"],
    );
  });

  /* R43: the shell. */
  const admit = async (overrides = {}) => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    respond = staff("admin", overrides);
    await initHunterPage();
    await settle();
  };
  /* Counts pushState and replaceState, then hands both back to History. */
  const spyHistory = () => {
    const history = dom.window.history;
    const counts = { push: 0, replace: 0 };
    const { pushState, replaceState } = history;
    history.pushState = function (...args) {
      counts.push += 1;
      return pushState.apply(this, args);
    };
    history.replaceState = function (...args) {
      counts.replace += 1;
      return replaceState.apply(this, args);
    };
    counts.restore = () => {
      delete history.pushState;
      delete history.replaceState;
    };
    return counts;
  };
  const metricsCalls = () => paths().filter((path) => path === "/api/hunter/metrics").length;

  it("orders the tabs Home, Insights, then the setup group (R15)", () => {
    assert.deepEqual(TABS, TAB_ORDER);
    const tabs = [...document.querySelectorAll("#hunter-tabs [role=tab]")];
    assert.deepEqual(
      tabs.map((tab) => tab.dataset.tab),
      TAB_ORDER,
    );
    assert.deepEqual(
      tabs.map((tab) => tab.textContent.trim()),
      ["Home", "Insights", "Resumes", "Profile", "Answers", "Searches", "Email", "Vault"],
    );
    assert.deepEqual(
      tabs.filter((tab) => tab.dataset.groupStart).map((tab) => [tab.dataset.tab, tab.dataset.groupStart]),
      [["resumes", "setup"]],
    );
    const groups = [...$("hunter-tab-select").querySelectorAll("optgroup")];
    assert.deepEqual(
      groups.map((group) => [group.label, [...group.querySelectorAll("option")].map((option) => option.value)]),
      [
        ["Daily", TAB_ORDER.slice(0, 2)],
        ["Setup", TAB_ORDER.slice(2)],
      ],
    );
    const css = readFileSync(new URL("../hunter.css", import.meta.url), "utf8");
    assert.match(css, /\[data-group-start="setup"\]/);
    assert.match(css, /content: "Daily" \/ ""/);
    assert.match(css, /content: "Setup" \/ ""/);
    const panels = [...document.querySelectorAll(".hunter-shell [role=tabpanel]")];
    assert.deepEqual(
      panels.map((panel) => panel.id),
      TAB_ORDER.map((id) => `hunter-panel-${id}`),
    );
    // The ids are unchanged: Home is still #pipeline, Insights still #dashboard.
    assert.ok($("hunter-tab-pipeline") && $("hunter-panel-dashboard"));
  });

  it("puts a labelled phone select outside the tab strip and the header, in tab order (R43)", () => {
    const select = $("hunter-tab-select");
    assert.equal(select.closest("#hunter-tabs"), null);
    assert.equal(select.closest("#header"), null);
    assert.ok(select.closest(".hunter-shell"));
    assert.equal(document.querySelector('label[for="hunter-tab-select"]').textContent.trim(), "Choose section");
    assert.deepEqual(
      [...select.options].map((option) => option.value),
      TAB_ORDER,
    );
  });

  it("provides a bespoke Liquid Glass section dropdown synchronized with the hidden select", async () => {
    await admit();
    const trigger = $("hunter-section-trigger");
    const menu = $("hunter-section-menu");
    const select = $("hunter-tab-select");
    assert.ok(trigger, "trigger exists");
    assert.ok(menu, "menu exists");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(menu.hidden, true);
    assert.equal($("hunter-section-trigger-label").textContent.trim(), "Home");

    // Click trigger opens menu
    trigger.click();
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(menu.hidden, false);

    // Clicking an option switches tab and synchronizes
    const insightsOption = menu.querySelector('.hunter-section-item[data-tab="dashboard"]');
    assert.ok(insightsOption);
    insightsOption.click();
    await settle();

    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(select.value, "dashboard");
    assert.equal($("hunter-section-trigger-label").textContent.trim(), "Insights");
    assert.equal(insightsOption.getAttribute("aria-selected"), "true");
    assert.equal(visible("hunter-panel-dashboard"), true);

    // Reopen and test Escape key to close
    trigger.click();
    assert.equal(menu.hidden, false);
    menu.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
  });

  it("swaps the strip for the select below 1024px or in portrait, and shows persistent sidebar on desktop landscape (R2, R3)", () => {
    const css = readFileSync(new URL("../hunter.css", import.meta.url), "utf8");
    assert.match(
      css,
      /@media \(width < 1024px\), \(orientation: portrait\) \{\s*\.hunter-tab-select-wrap \{\s*display: block;/,
    );
    assert.match(
      css,
      /@media \(width >= 1024px\) and \(orientation: landscape\) \{\s*\.hunter-shell \{\s*display: grid;/,
    );
  });

  it("pushes history for a click and the select, and replaces it for arrow keys (R43, R8)", async () => {
    await admit();
    const history = spyHistory();
    try {
      $("hunter-tab-resumes").click();
      assert.deepEqual([history.push, history.replace], [1, 0]);
      assert.equal(dom.window.location.hash, "#resumes");

      $("hunter-tab-resumes").dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      assert.deepEqual([history.push, history.replace], [1, 1]);
      assert.equal($("hunter-tab-profile").getAttribute("aria-selected"), "true");
      assert.equal(document.activeElement, $("hunter-tab-profile"));
      assert.equal(dom.window.location.hash, "#profile");

      $("hunter-tab-profile").dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      assert.deepEqual([history.push, history.replace], [1, 2]);
      assert.equal($("hunter-tab-answers").getAttribute("aria-selected"), "true");
      assert.equal(document.activeElement, $("hunter-tab-answers"));
      assert.equal(dom.window.location.hash, "#answers");

      $("hunter-tab-answers").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      assert.deepEqual([history.push, history.replace], [1, 3]);
      assert.equal($("hunter-tab-profile").getAttribute("aria-selected"), "true");
      assert.equal(document.activeElement, $("hunter-tab-profile"));

      const select = $("hunter-tab-select");
      select.value = "vault";
      select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      assert.deepEqual([history.push, history.replace], [2, 3]);
      assert.equal($("hunter-tab-vault").getAttribute("aria-selected"), "true");
      assert.notEqual(document.activeElement, $("hunter-tab-vault"), "the select never moves focus");
    } finally {
      history.restore();
    }
    await settle();
  });

  it("sets aria-orientation on the tabs container (R8)", async () => {
    await admit();
    const list = $("hunter-tabs");
    assert.ok(
      list.getAttribute("aria-orientation") === "horizontal" || list.getAttribute("aria-orientation") === "vertical",
    );
  });

  it("gives the logo an accessible name containing its visible text RJ (WCAG 2.5.3, R9)", () => {
    const logo = $("logo-home-link");
    assert.ok(logo);
    assert.match(logo.getAttribute("aria-label"), /^RJ\b/);
  });

  it("counts a due follow-up in Needs attention and the Home badge, on first load and after Refresh (R12)", async () => {
    const due = {
      items: [
        {
          application_id: "a2",
          title: "Data Engineer",
          company: "Globex",
          submitted_at: null,
          follow_up_count: 0,
          draft: {},
        },
      ],
    };
    const overrides = {
      "/api/hunter/follow-ups": () => ok(due),
      // Nothing waiting, nothing suggested: the follow-up is the whole total.
      "/api/hunter/applications": () => ok({ items: [], counts: { submitted: 3 } }),
    };
    await admit(overrides);
    assert.equal($("hunter-followups").querySelector(".admin-card-meta").textContent, "1");
    assert.equal($("kpi-attention").textContent, "1");
    assert.equal($("hunter-tab-pipeline").dataset.badge, "1");

    const painted = [];
    const observer = new dom.window.MutationObserver(() => painted.push($("kpi-attention").textContent));
    observer.observe($("kpi-attention"), { childList: true, characterData: true, subtree: true });
    $("hunter-refresh").click();
    await settle();
    observer.disconnect();
    assert.equal($("kpi-attention").textContent, "1");
    assert.equal($("hunter-tab-pipeline").dataset.badge, "1");
    assert.ok(!painted.includes("0"), `never painted 0 (painted ${JSON.stringify(painted)})`);
  });

  it("moves across the Setup divider with the arrow keys, and shows the KPI bar on Home only (R15, R20)", async () => {
    await admit();
    const history = spyHistory();
    const key = (node, name) =>
      node.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: name, bubbles: true }));
    try {
      assert.equal($("hunter-kpi-bar").hidden, false, "Home shows it");
      assert.equal($("hunter-window").hidden, true, "Home hides window picker");
      $("hunter-tab-dashboard").click();
      assert.equal($("hunter-kpi-bar").hidden, true, "Insights hides KPI bar");
      assert.equal($("hunter-window").hidden, false, "Insights shows window picker");
      key($("hunter-tab-dashboard"), "ArrowRight");
      assert.equal($("hunter-tab-resumes").getAttribute("aria-selected"), "true");
      assert.equal($("hunter-kpi-bar").hidden, true);
      assert.equal($("hunter-window").hidden, true);
      key($("hunter-tab-resumes"), "ArrowLeft");
      assert.equal($("hunter-tab-dashboard").getAttribute("aria-selected"), "true");
      key($("hunter-tab-resumes"), "End");
      assert.equal($("hunter-tab-vault").getAttribute("aria-selected"), "true");
      assert.equal($("hunter-kpi-bar").hidden, true);
      assert.equal($("hunter-window").hidden, true);
      key($("hunter-tab-vault"), "Home");
      assert.equal($("hunter-tab-pipeline").getAttribute("aria-selected"), "true");
      assert.equal($("hunter-kpi-bar").hidden, false, "back on Home it shows again");
      assert.equal($("hunter-window").hidden, true, "back on Home window picker is hidden");
      assert.equal(document.querySelector('#kpi-budget, [data-metric="budget"]'), null, "no AI Status tile (R13)");
      assert.equal(document.querySelectorAll(".hunter-kpi-tile").length, 3);
    } finally {
      history.restore();
    }
    await settle();
  });

  it("selects a tab once for Back, through hashchange alone, and writes no history (R43)", async () => {
    await admit();
    const tab = $("hunter-tab-searches");
    const records = [];
    const observer = new dom.window.MutationObserver((list) => records.push(...list));
    observer.observe(tab, { attributes: true, attributeFilter: ["aria-selected"] });
    dom.window.history.replaceState(null, "", "/hunter.html#searches");
    const history = spyHistory();
    try {
      // A browser fires both on a fragment traversal.
      dom.window.dispatchEvent(new dom.window.Event("popstate"));
      dom.window.dispatchEvent(new dom.window.Event("hashchange"));
      await settle();
      records.push(...observer.takeRecords());
      assert.equal(records.length, 1);
      assert.equal(tab.getAttribute("aria-selected"), "true");
      assert.equal(visible("hunter-panel-searches"), true);
      assert.deepEqual([history.push, history.replace], [0, 0]);
    } finally {
      observer.disconnect();
      history.restore();
    }
  });

  it("closes the review card on Back to another tab, so nothing is left inert", async () => {
    const detail = {
      application: { ...APPLICATIONS.items[0], title: "Data Engineer", status: "queued", block_reason: null },
      posting: null,
      package: null,
      answers_plan: [],
      events: [],
      allowed_actions: [],
    };
    await admit({ "/api/hunter/applications/a1": () => ok(detail) });
    const history = spyHistory();
    try {
      await ctx.openApplication("a1");
      await settle();
      const card = document.querySelector(".hunter-review");
      assert.equal(card.hidden, false);
      assert.equal(card.getAttribute("role"), "dialog");
      assert.equal($("hunter-tabs").closest("[inert]") !== null, true, "the tab bar is out of reach behind the card");

      dom.window.history.replaceState(null, "", "/hunter.html#resumes");
      dom.window.dispatchEvent(new dom.window.Event("hashchange"));
      await settle();
      assert.equal(card.hidden, true, "leaving Home closed the card");
      assert.equal(visible("hunter-panel-resumes"), true);
      assert.equal(document.querySelectorAll("[inert]").length, 0, "nothing on the page is left inert");
    } finally {
      history.restore();
    }
  });

  it("reloads a tab on its next selection after ctx.invalidate (R43)", async () => {
    await admit({ "/api/hunter/metrics": () => ok(METRICS) });
    $("hunter-tab-dashboard").click();
    await settle();
    $("hunter-tab-pipeline").click();
    $("hunter-tab-dashboard").click();
    await settle();
    assert.equal(metricsCalls(), 1, "a second selection is served from the lazy-load cache");

    ctx.invalidate("dashboard");
    $("hunter-tab-pipeline").click();
    $("hunter-tab-dashboard").click();
    await settle();
    assert.equal(metricsCalls(), 2);
  });

  it("lets a tab cancel Refresh, and drops that hook on sign-out without calling it (R43)", async () => {
    await admit({ "/api/hunter/metrics": () => ok(METRICS) });
    $("hunter-tab-dashboard").click();
    await settle();
    const seen = [];
    ctx.setBeforeRefresh((tabId) => {
      seen.push(tabId);
      return false;
    });
    $("hunter-refresh").click();
    await settle();
    assert.deepEqual(seen, ["dashboard"]);
    assert.equal(metricsCalls(), 1);

    await initHunterPage();
    await settle();
    assert.deepEqual(seen, ["dashboard"], "clearPrivateContent never calls the hook");
    $("hunter-tab-dashboard").click();
    await settle();
    $("hunter-refresh").click();
    await settle();
    assert.deepEqual(seen, ["dashboard"]);
    assert.equal(metricsCalls(), 3);
  });

  it("wears admin.html's header, control for control, but for which link is current", () => {
    const parse = (name) => new JSDOM(readFileSync(new URL(`../${name}`, import.meta.url), "utf8")).window.document;
    const squash = (node) =>
      node.outerHTML
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/ class="active"| aria-current="page"/g, "")
        // admin.html links the React Admin, /admin/; hunter.html, removed in its own PR, still says /admin.
        .replace(/ href="\/admin\/"/g, ' href="/admin"')
        .replace(/\s+/g, " ")
        .trim();
    assert.equal(
      squash(parse("hunter.html").getElementById("header")),
      squash(parse("admin.html").getElementById("header")),
    );
  });

  it("lists only Dashboard, Hunter (current), Quant (hidden until the gate) and View site in the primary nav (R6, R84)", () => {
    const doc = new JSDOM(readFileSync(new URL("../hunter.html", import.meta.url), "utf8")).window.document;
    const links = [...doc.querySelectorAll("#nav-menu .nav-menu-links a")];
    assert.deepEqual(
      links.map((link) => [link.getAttribute("href"), link.querySelector(".nav-label").textContent]),
      [
        ["/admin", "Dashboard"],
        ["/hunter", "Hunter"],
        ["/quant", "Quant"],
        ["/", "View site"],
      ],
    );
    assert.deepEqual(
      links.map((link) => link.getAttribute("aria-current")),
      [null, "page", null, null],
    );
    // Hunter and Quant ship hidden; the gate reveals each for an account holding it (R22).
    assert.deepEqual(
      links.map((link) => link.hidden),
      [false, true, true, false],
    );
    assert.equal(doc.querySelector('#nav-menu a[href^="/#"]'), null, "no portfolio section links");
  });

  it("places hunter-refresh and mobile nav in hunter-topbar, moves hunter-window and hunter-kpi-bar outside topbar, and eliminates admin-controls", () => {
    const doc = new JSDOM(readFileSync(new URL("../hunter.html", import.meta.url), "utf8")).window.document;
    const refresh = doc.getElementById("hunter-refresh");
    assert.ok(refresh, "hunter-refresh exists");
    assert.equal(refresh.parentElement.classList.contains("hunter-topbar"), true, "parent is hunter-topbar");
    assert.equal(refresh.parentElement.classList.contains("admin-hero"), true, "parent is admin-hero");
    const selectWrap = doc.getElementById("hunter-tab-select-wrap");
    assert.ok(selectWrap, "hunter-tab-select-wrap exists");
    assert.equal(
      selectWrap.parentElement.classList.contains("hunter-topbar"),
      true,
      "mobile select is in hunter-topbar",
    );
    const windowPicker = doc.getElementById("hunter-window");
    assert.ok(windowPicker, "hunter-window exists");
    assert.equal(
      windowPicker.parentElement.classList.contains("hunter-topbar"),
      false,
      "hunter-window parent is outside hunter-topbar",
    );
    const kpiBar = doc.getElementById("hunter-kpi-bar");
    assert.ok(kpiBar, "hunter-kpi-bar exists");
    assert.equal(
      kpiBar.parentElement.classList.contains("hunter-topbar"),
      false,
      "hunter-kpi-bar parent is outside hunter-topbar",
    );
    assert.equal(kpiBar.parentElement.id, "hunter-panel-pipeline", "hunter-kpi-bar is inside hunter-panel-pipeline");
    assert.equal(doc.getElementById("hunter-controls"), null, "hunter-controls container removed");
    assert.equal(doc.querySelector(".admin-nav .admin-controls"), null, "no admin-controls in admin-nav");
  });

  it("aligns admin-nav vertical height to match hunter-panel on desktop landscape", () => {
    const css = readFileSync(new URL("../hunter.css", import.meta.url), "utf8");
    assert.match(css, /align-items: stretch;/);
    assert.match(css, /\.hunter-shell \.admin-nav \{\s*grid-column: 1;[\s\S]*?height: 100%;/);
  });

  describe("module source", () => {
    const dir = new URL("../js/hunter/", import.meta.url);
    const sources = readdirSync(dir)
      .filter((name) => name.endsWith(".js"))
      .map((name) => [name, readFileSync(new URL(name, dir), "utf8")]);
    const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

    it("never writes markup", () => {
      for (const [name, text] of sources) {
        assert.doesNotMatch(code(text), /innerHTML|outerHTML\s*=|insertAdjacentHTML|document\.write/, name);
      }
    });

    it("writes every /hunter URL as a literal ${API_BASE}/hunter/... template", () => {
      let count = 0;
      for (const [name, text] of sources) {
        for (const match of code(text).matchAll(/\/hunter\//g)) {
          const before = code(text).slice(Math.max(0, match.index - 11), match.index);
          assert.equal(before, "${API_BASE}", `${name}: a /hunter/ URL not in the \${API_BASE} form`);
          count += 1;
        }
      }
      assert.ok(count >= 30, `expected the full route set, found ${count} URLs`);
    });

    it("stores nothing in web storage but the dismissed-notes list, in hunter-ui.js (R21)", () => {
      for (const [name, text] of sources) {
        if (name === "hunter-ui.js") continue;
        assert.doesNotMatch(code(text), /localStorage|sessionStorage|indexedDB/, name);
      }
      const ui = code(sources.find(([name]) => name === "hunter-ui.js")[1]);
      assert.doesNotMatch(ui, /sessionStorage|indexedDB/);
      assert.match(ui, /NOTES_KEY = "hunter\.notes\.dismissed"/);
      for (const match of ui.matchAll(/localStorage\.(\w+)\(([^,)]*)/g)) {
        assert.ok(["getItem", "setItem"].includes(match[1]), match[0]);
        assert.equal(match[2], "NOTES_KEY", "the one key");
      }
      // No other way in: no bracket access and no alias that could escape the check above.
      assert.doesNotMatch(ui, /localStorage\s*\[/);
      assert.doesNotMatch(ui, /=\s*(?:window\.)?localStorage\b(?!\s*\.)/);
      // What is stored is a note's name, never user data: every caller passes a
      // string literal from the fixed set of notes.
      for (const [name, text] of sources) {
        for (const call of code(text).matchAll(/\bdismiss(?:ible)?Note\(([^)]*)\)/g)) {
          if (name === "hunter-ui.js") continue;
          assert.match(call[1], /,\s*"(resumes|searches)"\s*$/, `${name}: ${call[0]}`);
        }
      }
    });
  });
});
