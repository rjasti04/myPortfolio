import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

/* The Activity section's two tabs, on the real index.html markup: App
   activity by default, and Session activity - the visitor's own visit
   log - accessible to all visitors without login. */

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const REPORTS = {
  overview: { sessions: 5, distinct_ips: 4, active_sessions: 1, event_types: [], devices: [], daily_events: [] },
  funnel: { total_hits: 0, steps: [], transitions: [] },
  locations: { total_visitors: 0, located_visitors: 0, locations: [] },
  llm: { turns: 0, input_tokens: 0, output_tokens: 0, cache_hit_rate: 0, mean_latency_ms: null, by_model: [] },
};

describe("Activity tabs", () => {
  let dom;
  let calls;
  let respond;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
  const $ = (id) => document.getElementById(id);
  const visible = (id) => !$(id).hidden;
  const reports = (url) => {
    const key = Object.keys(REPORTS).find((name) => url.pathname.endsWith(`/analytics/app/${name}`));
    return key ? ok(REPORTS[key]) : status(404);
  };
  const appCalls = () => calls.filter((url) => url.pathname.includes("/analytics/app/"));
  const key = (name) =>
    $("act-tabs").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: name, bubbles: true }));

  const realSetInterval = globalThis.setInterval;

  before(async () => {
    globalThis.setInterval = (...args) => {
      const timer = realSetInterval(...args);
      timer.unref?.();
      return timer;
    };
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    dom = new JSDOM(html, { url: "https://rjasti.com/", pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.MutationObserver = dom.window.MutationObserver;
    global.HTMLElement = dom.window.HTMLElement;
    global.Element = dom.window.Element;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    calls = [];
    respond = () => status(404);
    global.fetch = async (url) => {
      const parsed = new URL(String(url));
      calls.push(parsed);
      return respond(parsed);
    };
    const { initActivity } = await import("../js/activity.js");
    initActivity();
  });

  after(() => {
    globalThis.setInterval = realSetInterval;
    dom.window.close();
    for (const name of [
      "window",
      "document",
      "localStorage",
      "sessionStorage",
      "getComputedStyle",
      "requestAnimationFrame",
      "MutationObserver",
      "HTMLElement",
      "Element",
      "Event",
      "fetch",
    ]) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls.length = 0;
    respond = reports;
  });

  it("opens on App activity as the default tab, with Session activity hidden", () => {
    assert.equal($("act-tab-app").getAttribute("aria-selected"), "true");
    assert.equal(visible("act-panel-app"), true);
    assert.equal(visible("act-panel-session"), false);
    assert.equal($("act-tab-session").tabIndex, -1);
    assert.equal($("admin-css").hasAttribute("disabled"), true, "the report styles wait for the tab to load");
  });

  it("loads the overview without requiring sign-in when App activity tab is opened", async () => {
    $("act-tab-app").click();
    await settle();

    assert.equal(visible("act-panel-app"), true);
    assert.equal(visible("act-panel-session"), false);
    assert.equal($("act-tab-app").getAttribute("aria-selected"), "true");

    // The report waits for its stylesheet, which this tab switches on.
    assert.equal($("admin-css").hasAttribute("disabled"), false);
    $("admin-css").dispatchEvent(new Event("load"));
    await settle();

    assert.equal(visible("app-act-controls"), true);
    assert.deepEqual(
      appCalls()
        .map((url) => `${url.pathname.split("/").at(-1)}?${url.searchParams}`)
        .sort(),
      // The city report answers whole weeks only, so it asks for the nearest
      // one (weekly audit 20261122-S1).
      ["funnel?days=30", "llm?days=30", "locations?days=28", "overview?days=30"],
    );
    assert.equal(
      calls.some((url) => url.pathname.includes("/admin/")),
      false,
    );
    assert.match($("app-act-overview").textContent, /Distinct IPs/);
    assert.match($("app-act-updated").textContent, /^Updated /);
  });

  it("reloads for a new window, and not for the same one", async () => {
    $("app-act-window").querySelector('[data-days="7"]').click();
    await settle();
    assert.equal(appCalls().length, 4);
    assert.ok(appCalls().every((url) => url.searchParams.get("days") === "7"));
    assert.equal($("app-act-window").querySelector('[data-days="7"]').getAttribute("aria-pressed"), "true");

    calls.length = 0;
    key("ArrowRight");
    assert.equal(document.activeElement, $("act-tab-session"));
    assert.equal(visible("act-panel-session"), true);
    key("Home");
    await settle();
    assert.equal(document.activeElement, $("act-tab-app"));
    assert.deepEqual(appCalls(), [], "figures already on screen are not refetched");
  });

  it("switches views when clicking tabs", async () => {
    $("act-tab-session").click();
    assert.equal($("act-tab-session").getAttribute("aria-selected"), "true");
    assert.equal(visible("act-panel-session"), true);
    assert.equal(visible("act-panel-app"), false);

    $("act-tab-app").click();
    await settle();
    assert.equal($("act-tab-app").getAttribute("aria-selected"), "true");
    assert.equal(visible("act-panel-app"), true);
    assert.equal(visible("act-panel-session"), false);
  });

  it("refresh button forces a reload of the current window", async () => {
    calls.length = 0;
    $("app-act-refresh").click();
    await settle();
    assert.equal(appCalls().length, 4);
    assert.ok(appCalls().every((url) => url.searchParams.get("days") === "7"));
  });

  it("custom date range picker opens, applies selection, and reloads with dates", async () => {
    calls.length = 0;
    const customBtn = $("app-act-custom-btn");
    assert.ok(customBtn, "custom button exists in controls");
    customBtn.click();
    await settle();

    const popover = document.querySelector(".admin-calendar-popover");
    assert.ok(popover, "calendar popover is in DOM");
    assert.equal(popover.hidden, false);
    assert.equal(customBtn.getAttribute("aria-expanded"), "true");

    let days1 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    if (days1.length < 2) {
      popover.querySelector(".admin-calendar-nav--prev").click();
      days1 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    }
    assert.ok(days1.length >= 2, "calendar renders selectable days");

    // Pick first and second selectable days
    days1[0].click();
    const days2 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    days2[1].click();

    const applyBtn = popover.querySelector(".admin-calendar-btn--apply");
    assert.equal(applyBtn.disabled, false);
    applyBtn.click();
    await settle();

    assert.equal(popover.hidden, true);
    assert.equal(customBtn.getAttribute("aria-pressed"), "true");
    assert.notEqual(customBtn.textContent.trim(), "Custom");
    assert.equal($("app-act-window").querySelector('[data-days="7"]').getAttribute("aria-pressed"), "false");

    assert.equal(appCalls().length, 4);
    assert.ok(appCalls().every((url) => url.searchParams.has("start_date") && url.searchParams.has("end_date")));

    // Clicking a preset button resets custom button
    calls.length = 0;
    $("app-act-window").querySelector('[data-days="30"]').click();
    await settle();

    assert.equal(customBtn.getAttribute("aria-pressed"), "false");
    assert.equal(customBtn.textContent.trim(), "Custom");
    assert.equal($("app-act-window").querySelector('[data-days="30"]').getAttribute("aria-pressed"), "true");
    assert.equal(appCalls().length, 4);
    const days = (key) =>
      appCalls()
        .find((url) => url.pathname.endsWith(`/${key}`))
        .searchParams.get("days");
    assert.deepEqual(["overview", "funnel", "llm"].map(days), ["30", "30", "30"]);
    assert.equal(days("locations"), "28", "the city report asks for whole weeks");
  });

  // Moved from the old admin page's test (admin.test.js) when the page left
  // frontend/ (.claude/specs/2026-12-24-integration.md R9): the owner-only
  // aggregates never join the visitor Activity section, which reaches the
  // Overview only through App activity's lazy import.
  it("keeps the aggregate panel off the visitor Activity section", () => {
    const index = new JSDOM(readFileSync(new URL("../index.html", import.meta.url), "utf8")).window.document;
    const activityJs = readFileSync(new URL("../js/activity.js", import.meta.url), "utf8");
    assert.equal(index.getElementById("act-owner"), null);
    assert.doesNotMatch(activityJs, /owner-analytics|admin-overview/);
  });
});
