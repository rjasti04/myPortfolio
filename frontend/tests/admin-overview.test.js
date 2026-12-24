import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";

/* The aggregate report (the old admin page's Overview tab, now drawn by the
   SPA's App activity tab): the four aggregate panels, open to the admin and
   to superusers. The mount owns the role gate; this module owns the
   figures, their failure states and the stale-window guard. */

describe("Admin overview tab", () => {
  let dom;
  let createOverview;
  let eventSeries;
  let formatDelta;
  let respond;
  let calls;
  let root;
  let denied;
  let overview;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

  const FIXTURES = {
    overview: {
      window_days: 30,
      sessions: 12,
      distinct_ips: 9,
      active_sessions: 1,
      devices: [
        { device: "desktop", count: 8 },
        { device: "mobile", count: 4 },
      ],
      event_types: [
        { type: "page_view", count: 40 },
        { type: "click", count: 12 },
      ],
      // Today, as the UTC day the chart buckets by. The trend card windows back
      // from the real clock, so a fixed date (2026-09-01) aged out of the
      // 30-day window and the card drew its empty state instead of the plot.
      daily_events: [{ day: new Date().toISOString().slice(0, 10), count: 20 }],
    },
    funnel: {
      window_days: 30,
      total_hits: 40,
      steps: [{ path: "/#resume", hits: 25, sessions: 8, share: 0.62 }],
      transitions: [{ from: "/#resume", to: "/#contact", weight: 6 }],
    },
    locations: {
      window_days: 30,
      total_visitors: 9,
      located_visitors: 7,
      locations: [
        {
          city: "Charlotte",
          region: "North Carolina",
          country: "United States",
          country_code: "US",
          visitors: 4,
          sessions: 6,
        },
        { city: null, region: "Virginia", country: "United States", country_code: "US", visitors: 2, sessions: 2 },
        // GeoJS's answer is third-party text.
        {
          city: "<b>Paris</b>",
          region: "Ile-de-France",
          country: "France",
          country_code: "FR",
          visitors: 1,
          sessions: 1,
        },
      ],
    },
    llm: {
      window_days: 30,
      turns: 20,
      input_tokens: 5000,
      output_tokens: 1800,
      cache_read_tokens: 400,
      cache_creation_tokens: 100,
      cache_hits: 15,
      cache_hit_rate: 0.75,
      mean_latency_ms: 812.4,
      by_model: [{ model_id: "test-model", turns: 20, input_tokens: 5000, output_tokens: 1800 }],
    },
    errors: {
      total: 9,
      groups: [
        {
          name: "TypeError",
          message: "Cannot read properties of null (reading 'x')",
          path: "/#resume",
          count: 7,
          sessions: 3,
          last_seen: new Date(Date.now() - 5 * 60_000).toISOString(),
          stack_head: "TypeError: x\n    at render (main.js:1:2)",
        },
        {
          name: "Error",
          message: "Load failed",
          path: "/",
          count: 2,
          sessions: 1,
          last_seen: new Date().toISOString(),
          stack_head: "",
        },
      ],
    },
  };

  const serveAll = () => (url) => {
    const key = Object.keys(FIXTURES).find((k) => url.includes(`/analytics/${k}`));
    return key ? ok(FIXTURES[key]) : status(404);
  };

  before(async () => {
    dom = new JSDOM('<!DOCTYPE html><html><body><div id="panel"></div></body></html>', {
      url: "http://localhost:8080/admin",
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.fetch = async (url) => {
      calls.push(String(url));
      return respond(String(url));
    };
    ({ createOverview, eventSeries, formatDelta } = await import("../js/admin-overview.js"));
  });

  after(() => {
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.fetch;
  });

  beforeEach(() => {
    calls = [];
    denied = 0;
    root = document.getElementById("panel");
    root.replaceChildren();
    dom.window.localStorage.setItem("rj_access_token", "token");
    overview = createOverview(root, {
      onDenied: () => {
        denied += 1;
      },
    });
  });

  it("paints every panel, headline figures first", async () => {
    respond = serveAll();
    await overview.load(30);

    const titles = [...root.querySelectorAll(".admin-card-title")].map((n) => n.textContent);
    assert.deepEqual(titles, [
      "Traffic",
      "Devices",
      "Event mix",
      "Where visitors go",
      "Visitors by city",
      "Client errors",
      "AI usage",
    ]);
    const kpis = Object.fromEntries(
      [...root.querySelectorAll(".admin-kpis .admin-kpi")].map((tile) => [
        tile.querySelector(".admin-kpi-label").textContent,
        tile.querySelector(".admin-kpi-value").textContent,
      ]),
    );
    assert.deepEqual(kpis, {
      Sessions: "12",
      "Distinct IPs": "9",
      "Live now": "1",
      Events: "52",
    });
    assert.match(root.textContent, /\/#resume/);
    assert.match(root.textContent, /then \/#contact/);
    assert.doesNotMatch(root.textContent, /Cache hit rate/);
    assert.match(root.textContent, /812 ms/);
    assert.equal(denied, 0);
  });

  const tile = (label) =>
    [...root.querySelectorAll(".admin-kpis .admin-kpi")].find(
      (node) => node.querySelector(".admin-kpi-label").textContent === label,
    );
  const withOverview = (extra) => (url) =>
    url.includes("/analytics/overview") ? ok({ ...FIXTURES.overview, ...extra }) : serveAll()(url);

  it("names the population the Distinct IPs tile counts (R3)", async () => {
    respond = serveAll();
    await overview.load(30);
    assert.equal(tile("Distinct IPs").querySelector(".admin-kpi-hint").textContent, "All sessions, signed in or not");
  });

  it("asks the admin route to compare with the previous window (R8)", async () => {
    respond = serveAll();
    await overview.load(30);
    const asked = new URL(calls.find((url) => url.includes("/analytics/overview")));
    assert.equal(asked.searchParams.get("compare"), "true");
    assert.equal(asked.searchParams.get("days"), "30");
    // Only the overview compares; the other panels are unchanged.
    assert.equal(calls.filter((url) => url.includes("compare=")).length, 1);
  });

  it("words each delta: rise, fall, no change, new (R8)", () => {
    assert.deepEqual(formatDelta(112, 100, 30), { text: "+12% vs previous 30 days", trend: "up" });
    assert.deepEqual(formatDelta(95, 100, 7), { text: "\u22125% vs previous 7 days", trend: "down" });
    assert.deepEqual(formatDelta(100, 100, 30), { text: "No change", trend: "flat" });
    assert.deepEqual(formatDelta(1001, 1000, 30), { text: "No change", trend: "flat" }, "rounds to a whole percent");
    assert.deepEqual(formatDelta(4, 0, 30), { text: "New", trend: "up" });
    assert.deepEqual(formatDelta(0, 0, 30), { text: "No change", trend: "flat" });
    assert.deepEqual(formatDelta(150, 100, { startDate: "2026-09-01", endDate: "2026-09-14" }), {
      text: "+50% vs previous period",
      trend: "up",
    });
    assert.equal(formatDelta(5, undefined, 30), null, "nothing to compare, no line");
    assert.equal(formatDelta(null, 5, 30), null);
  });

  it("puts a delta on Sessions, Distinct IPs and Events, never on Live now (R8)", async () => {
    respond = withOverview({ previous: { sessions: 10, distinct_ips: 0, events: 52 } });
    await overview.load(30);

    const delta = (label) => tile(label).querySelector(".admin-kpi-delta")?.textContent ?? null;
    assert.equal(delta("Sessions"), "+20% vs previous 30 days");
    assert.equal(delta("Distinct IPs"), "New");
    assert.equal(delta("Events"), "No change");
    assert.equal(delta("Live now"), null);
    assert.ok(tile("Sessions").querySelector(".admin-kpi-delta--up"));
    assert.ok(tile("Events").querySelector(".admin-kpi-delta--flat"));
  });

  it("shows no delta when the payload has no previous block (R8)", async () => {
    respond = serveAll();
    await overview.load(30);
    assert.equal(root.querySelector(".admin-kpi-delta"), null);
  });

  it('says "previous period" for a custom range (R8)', async () => {
    respond = withOverview({ previous: { sessions: 24, distinct_ips: 9, events: 52 } });
    await overview.load({ startDate: "2026-09-01", endDate: "2026-09-14" });
    assert.equal(tile("Sessions").querySelector(".admin-kpi-delta").textContent, "\u221250% vs previous period");
  });

  it("keeps Distinct IPs a plain figure unless Visitors is allowed (R9)", async () => {
    respond = serveAll();
    await overview.load(30);
    assert.equal(tile("Distinct IPs").tagName, "DIV");
    assert.equal(root.querySelector(".admin-kpis button"), null);

    let allowed = false;
    let opened = 0;
    root.replaceChildren();
    const gated = createOverview(root, {
      canOpenVisitors: () => allowed,
      onOpenVisitors: () => {
        opened += 1;
      },
    });
    await gated.load(30);
    assert.equal(tile("Distinct IPs").tagName, "DIV", "a role without Visitors gets no button");

    allowed = true;
    await gated.load(30);
    const button = tile("Distinct IPs");
    assert.equal(button.tagName, "BUTTON");
    assert.equal(button.type, "button");
    assert.match(button.textContent, /Open the Visitors tab/);
    assert.equal(root.querySelectorAll(".admin-kpis button").length, 1, "only Distinct IPs drills down");
    button.click();
    assert.equal(opened, 1);
  });

  it("fills the days the API leaves out, and sums a year by week back from today", () => {
    const now = Date.parse("2026-09-28T15:00:00Z");
    const week = eventSeries(
      [
        { day: "2026-09-26", count: 4 },
        { day: "2026-09-28", count: 2 },
      ],
      7,
      now,
    );
    assert.deepEqual(
      week.map((point) => point.count),
      [0, 0, 0, 0, 4, 0, 2],
      "a quiet day is a zero, not a gap",
    );

    // A day just before the window (its partial first day) is kept; older is not.
    const edges = eventSeries(
      [
        { day: "2026-09-21", count: 3 },
        { day: "2025-01-01", count: 9 },
      ],
      7,
      now,
    );
    assert.equal(edges.length, 8);
    assert.equal(edges[0].count, 3);

    const year = eventSeries(
      [
        { day: "2026-09-28", count: 5 },
        { day: "2026-09-22", count: 3 },
        { day: "2026-09-21", count: 1 },
      ],
      365,
      now,
    );
    assert.equal(year.length, 53);
    assert.equal(new Date(year.at(-1).from).toISOString().slice(0, 10), "2026-09-22");
    assert.equal(year.at(-1).count, 8, "the latest column is the seven days ending today");
    assert.equal(year.at(-2).count, 1);
    assert.equal(
      year.reduce((sum, point) => sum + point.count, 0),
      9,
    );
  });

  it("draws the trend as one keyboard stop that reads each day out", async () => {
    respond = serveAll();
    await overview.load(30);

    const plot = root.querySelector(".admin-trend-plot");
    assert.equal(plot.tabIndex, 0);
    assert.match(plot.getAttribute("aria-label"), /^Events per day, .+ in total/);
    // An img's children are presentational; the chart's readout must not be (20261001-U1).
    assert.equal(plot.getAttribute("role"), "group");
    assert.equal(plot.getAttribute("aria-roledescription"), "chart");
    const columns = root.querySelectorAll(".admin-trend-col");
    assert.ok(columns.length === 30 || columns.length === 31, `${columns.length} columns`);

    plot.focus();
    plot.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    assert.equal(root.querySelector(".admin-trend-col.is-active"), columns[0]);
    assert.match(root.querySelector(".admin-trend [aria-live]").textContent, /: \d+ events?$/);
    assert.equal(root.querySelector(".admin-trend-tip").hidden, false);
  });

  it("splits sessions by device, with the colour following the device", async () => {
    const devicesFrom = (devices) => (url) =>
      url.includes("/analytics/overview") ? ok({ ...FIXTURES.overview, devices }) : serveAll()(url);
    const legend = () =>
      [...root.querySelectorAll(".admin-legend-item")].map((item) => [
        item.querySelector(".admin-legend-label").textContent,
        item.querySelector(".admin-legend-value").textContent,
        item.querySelector(".admin-legend-share").textContent,
        item.querySelector(".admin-legend-swatch").classList.contains("admin-split-seg--secondary"),
      ]);

    respond = serveAll();
    await overview.load(30);
    assert.equal(root.querySelector(".admin-split-hero-value").textContent, "67%");
    assert.deepEqual(legend(), [
      ["desktop", "8", "67%", false],
      ["mobile", "4", "33%", true],
    ]);

    respond = devicesFrom([
      { device: "mobile", count: 9 },
      { device: "desktop", count: 3 },
    ]);
    await overview.load(30);
    assert.match(root.querySelector(".admin-split-hero-label").textContent, /mobile/);
    assert.equal(legend()[0][3], true, "mobile keeps its colour when it leads");
  });

  it("pulses the live tile only while someone is here", async () => {
    respond = serveAll();
    await overview.load(30);
    assert.ok(root.querySelector(".admin-kpi--live"));

    respond = (url) =>
      url.includes("/analytics/overview") ? ok({ ...FIXTURES.overview, active_sessions: 0 }) : serveAll()(url);
    await overview.load(30);
    assert.equal(root.querySelector(".admin-kpi--live"), null);
    assert.ok(root.querySelector(".admin-kpi--quiet"));
  });

  it("renders a place name from GeoJS as text", async () => {
    respond = serveAll();
    await overview.load(30);
    assert.equal(root.querySelector("b"), null);
    assert.match(root.textContent, /<b>Paris<\/b>/);
  });

  const cityCard = () =>
    [...root.querySelectorAll(".admin-card")].find(
      (node) => node.querySelector(".admin-card-title")?.textContent === "Visitors by city",
    );
  const serveLocations = (body) => (url) =>
    url.includes("/analytics/locations") ? ok({ window_days: 30, ...body }) : serveAll()(url);

  it("counts visitors per place, naming a row by its city or else its region", async () => {
    respond = serveAll();
    await overview.load(30);

    const rows = [...cityCard().querySelectorAll(".admin-bar")].map((row) => [
      row.querySelector(".admin-bar-label").textContent,
      row.querySelector(".admin-bar-value").textContent,
      row.querySelector(".admin-bar-detail").textContent,
    ]);
    assert.deepEqual(rows, [
      ["Charlotte", "4", "North Carolina, United States · 6 sessions"],
      // No city from GeoJS: the region is the place.
      ["Virginia", "2", "United States · 2 sessions"],
      ["<b>Paris</b>", "1", "Ile-de-France, France · 1 session"],
    ]);
    assert.equal(cityCard().querySelector(".admin-bar-label").title, "Charlotte, North Carolina, United States");
  });

  it("says how many of the window's visitors the places cover", async () => {
    respond = serveAll();
    await overview.load(30);
    // Only an address already seen on the Visitors tab has a stored location.
    assert.match(cityCard().textContent, /7 of 9 located/);
    assert.match(cityCard().querySelector(".admin-note").textContent, /2 visitors have no stored location yet/);

    respond = serveLocations({ ...FIXTURES.locations, located_visitors: 9 });
    await overview.load(30);
    assert.equal(cityCard().querySelector(".admin-note"), null, "nothing is missing, so nothing to say");
  });

  it("shows an empty state rather than bars when no visitor has a place", async () => {
    respond = serveLocations({ total_visitors: 5, located_visitors: 0, locations: [] });
    await overview.load(30);
    assert.equal(cityCard().querySelector(".admin-bar"), null);
    assert.match(cityCard().textContent, /None of this window's visitors has a stored location yet/);
    assert.match(cityCard().textContent, /0 of 5 located/);

    respond = serveLocations({ total_visitors: 0, located_visitors: 0, locations: [] });
    await overview.load(30);
    assert.match(cityCard().textContent, /No visitors in this window/);
    assert.doesNotMatch(cityCard().textContent, /located/);
  });

  // Weekly audit 20261122-S1: the public twin answers only rolling whole weeks.
  it("names the whole-week window the city card shows when it differs from the tab's", async () => {
    respond = serveLocations({ ...FIXTURES.locations, window_days: 28 });
    await overview.load(30);
    assert.match(cityCard().querySelector(".admin-card-meta").textContent, /7 of 9 located · last 28 days/);

    respond = serveLocations({ ...FIXTURES.locations, window_days: 30 });
    await overview.load(30);
    assert.doesNotMatch(cityCard().textContent, /last 30 days/, "the same window needs no note");
  });

  it("explains a refused custom range on the public city report", async () => {
    respond = (url) => (url.includes("/analytics/locations") ? status(422) : serveAll()(url));
    await overview.load({ startDate: "2026-09-01", endDate: "2026-09-14" });
    assert.equal(root.querySelector(".admin-card--error"), null);
    assert.match(cityCard().textContent, /City counts are shown for the preset windows, not a custom range/);
    assert.equal(cityCard().querySelector("button"), null);
  });

  it("asks the public city report for the nearest whole-week window", async () => {
    const { placeWindow } = await import("../js/app-activity.js");
    assert.deepEqual([7, 30, 90, 365, 1, 8].map(placeWindow), [7, 28, 91, 364, 7, 7]);
    const custom = { startDate: "2026-09-01", endDate: "2026-09-14" };
    assert.equal(placeWindow(custom), custom, "a custom range goes as it is");
  });

  it("explains a window too short for the public city report instead of failing it", async () => {
    // The anonymous twin refuses under a week, so one quiet day is never one
    // visitor's visit. That is a refusal with nothing to retry.
    respond = (url) => (url.includes("/analytics/locations") ? status(422) : serveAll()(url));
    await overview.load({ startDate: "2026-09-01", endDate: "2026-09-03" });
    assert.equal(root.querySelector(".admin-card--error"), null);
    assert.match(cityCard().textContent, /City counts are shown for windows of 7 days or more/);
    assert.equal(cityCard().querySelector("button"), null);

    // The same status over a window long enough is a real failure.
    await overview.load(30);
    assert.equal(root.querySelector(".admin-card--error .admin-card-title").textContent, "Visitors by city");
  });

  it("reports a failed places panel under its own title", async () => {
    respond = (url) => (url.includes("/analytics/locations") ? status(500) : serveAll()(url));
    await overview.load(30);
    const failed = root.querySelector(".admin-card--error");
    assert.equal(failed.querySelector(".admin-card-title").textContent, "Visitors by city");
    assert.ok(failed.querySelector('[role="alert"]'));
    assert.equal(
      calls.some((url) => url.includes("/analytics/commands")),
      false,
    );
  });

  it("reports a failed panel instead of painting zeroes, and can retry it", async () => {
    const all = serveAll();
    respond = (url) => (url.includes("/analytics/llm") ? status(500) : all(url));
    await overview.load(30);

    const failed = root.querySelector(".admin-card--error");
    assert.ok(failed, "a 500 must not be painted as a measurement");
    assert.equal(failed.querySelector('[role="alert"]').textContent, "Could not load this panel.");
    assert.match(root.textContent, /Event mix/);

    respond = serveAll();
    calls = [];
    failed.querySelector("button").click();
    await tick();
    assert.equal(root.querySelector(".admin-card--error"), null);
    assert.equal(calls.filter((url) => url.includes("days=30")).length, 5);
  });

  /* UI/UX review 2026-12-11: with the API down, App activity stamped
     "Updated 3:54 PM" over five failure cards, and the tiles read "—" over
     their usual descriptions, like a quiet window. */
  it("reports a load where no panel answered as not painted, and says so on the tiles", async () => {
    respond = () => status(500);
    const painted = await overview.load(30);
    assert.equal(painted, false, "the caller must not stamp failure cards as fresh data");
    const hints = [...root.querySelectorAll(".admin-kpi-hint")].map((node) => node.textContent);
    assert.deepEqual(hints, Array(4).fill("Couldn't load"));
    assert.ok(root.querySelector(".admin-card--error"), "the panels still show their failure cards");

    // One panel answering is fresh data, and the tiles keep their meaning.
    const all = serveAll();
    respond = (url) => (url.includes("/analytics/llm") ? status(500) : all(url));
    assert.equal(await overview.load(30), true);
    assert.match(root.querySelector(".admin-kpi-hint").textContent, /Browser tabs/);
  });

  it("asks every panel for the same window", async () => {
    respond = serveAll();
    await overview.load(90);
    assert.equal(calls.length, 5);
    assert.ok(calls.every((url) => url.includes("days=90")));
  });

  it("paints only the latest window when an earlier one answers last (C14)", async () => {
    let releaseSlow;
    const slow = new Promise((resolve) => {
      releaseSlow = resolve;
    });
    respond = async (url) => {
      const days = Number(new URL(url).searchParams.get("days"));
      if (days === 90) await slow;
      const key = Object.keys(FIXTURES).find((k) => url.includes(`/analytics/${k}`));
      const body = key === "overview" ? { ...FIXTURES.overview, sessions: 1000 + days } : FIXTURES[key];
      return ok(body);
    };

    const stale = overview.load(90);
    await tick();
    await overview.load(7);
    releaseSlow();
    assert.equal(await stale, false, "the stale answer reports that it was dropped");

    assert.match(root.textContent, /1,?007/, "the 7-day figures are painted");
    assert.doesNotMatch(root.textContent, /1,?090/, "the stale 90-day answer is discarded");
    assert.equal(root.dataset.busy, "false");
  });

  it("announces a repaint once it is whole, not the skeleton (20260928-U1)", async () => {
    assert.equal(root.getAttribute("aria-live"), "polite");
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    respond = async (url) => {
      await held;
      return serveAll()(url);
    };
    const pending = overview.load(30);
    assert.equal(root.getAttribute("aria-busy"), "true");
    release();
    assert.equal(await pending, true);
    assert.equal(root.hasAttribute("aria-busy"), false);
    assert.notEqual(root.querySelector(".admin-kpis"), null);
  });

  it("clears itself and hands back when the API refuses", async () => {
    respond = serveAll();
    await overview.load(30);
    assert.notEqual(root.textContent, "");

    respond = (url) => (url.includes("/analytics/funnel") ? status(403) : serveAll()(url));
    await overview.load(30);
    assert.equal(root.textContent, "", "no partial aggregate may stay on screen");
    assert.equal(denied, 1);
  });

  it("clear() empties the tab and drops an answer still in flight", async () => {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    respond = async (url) => {
      await held;
      return serveAll()(url);
    };
    const pending = overview.load(30);
    overview.clear();
    release();
    assert.equal(await pending, false);
    assert.equal(root.textContent, "");
    assert.equal(root.hasAttribute("aria-busy"), false, "a cleared tab is not left busy");
  });

  it("does not paginate cards when items fit within the page size", async () => {
    respond = serveAll();
    await overview.load(30);
    const pagers = root.querySelectorAll(".admin-grid--3 .admin-pager");
    assert.equal(pagers.length, 0, "cards with <= 5 items should not show pagers");
  });

  it("paginates cards in admin-grid--3 when items exceed page size", async () => {
    const manyEvents = Array.from({ length: 7 }, (_, i) => ({
      type: `event_${i + 1}`,
      count: (7 - i) * 10,
    }));
    respond = (url) => {
      if (url.includes("/analytics/overview")) {
        return ok({ ...FIXTURES.overview, event_types: manyEvents });
      }
      return serveAll()(url);
    };
    await overview.load(30);

    const eventCard = root.querySelectorAll(".admin-grid--3 .admin-card")[0];
    const pager = eventCard.querySelector(".admin-pager");
    assert.ok(pager, "card with > 5 items must render a pager");

    const range = pager.querySelector(".admin-pager-range");
    assert.match(range.textContent, /1–5 of 7/);

    const prevBtn = pager.querySelectorAll("button")[0];
    const nextBtn = pager.querySelectorAll("button")[1];
    assert.equal(prevBtn.disabled, true);
    assert.equal(nextBtn.disabled, false);

    let labels = [...eventCard.querySelectorAll(".admin-bar-label")].map((el) => el.textContent);
    assert.deepEqual(labels, ["event_1", "event_2", "event_3", "event_4", "event_5"]);

    // Advance to page 2
    nextBtn.click();
    const pagerPage2 = eventCard.querySelector(".admin-pager");
    assert.match(pagerPage2.querySelector(".admin-pager-range").textContent, /6–7 of 7/);
    const prevBtn2 = pagerPage2.querySelectorAll("button")[0];
    const nextBtn2 = pagerPage2.querySelectorAll("button")[1];
    assert.equal(prevBtn2.disabled, false);
    assert.equal(nextBtn2.disabled, true);

    labels = [...eventCard.querySelectorAll(".admin-bar-label")].map((el) => el.textContent);
    assert.deepEqual(labels, ["event_6", "event_7"]);

    // Return to page 1
    prevBtn2.click();
    const pagerPage1 = eventCard.querySelector(".admin-pager");
    assert.match(pagerPage1.querySelector(".admin-pager-range").textContent, /1–5 of 7/);
    assert.equal(pagerPage1.querySelectorAll("button")[0].disabled, true);
    assert.equal(pagerPage1.querySelectorAll("button")[1].disabled, false);
    labels = [...eventCard.querySelectorAll(".admin-bar-label")].map((el) => el.textContent);
    assert.deepEqual(labels, ["event_1", "event_2", "event_3", "event_4", "event_5"]);
  });

  const errorsCard = () =>
    [...root.querySelectorAll(".admin-card")].find(
      (node) => node.querySelector(".admin-card-title")?.textContent === "Client errors",
    );
  const serveErrors = (body) => (url) => (url.includes("/analytics/errors") ? ok(body) : serveAll()(url));

  it("lists client error groups with counts, sessions and the window total (R11)", async () => {
    respond = serveAll();
    await overview.load(30);

    const asked = calls.find((url) => url.includes("/admin/analytics/errors"));
    assert.ok(asked, "the staff mount asks the errors route");
    assert.equal(new URL(asked).searchParams.get("days"), "30");

    const errors = errorsCard();
    assert.equal(errors.querySelector(".admin-card-meta").textContent, "9 errors");
    const rows = [...errors.querySelectorAll(".admin-error")];
    assert.equal(rows.length, 2);
    assert.equal(
      rows[0].querySelector(".admin-error-message").textContent,
      "Cannot read properties of null (reading 'x')",
    );
    assert.equal(rows[0].querySelector(".admin-error-where").textContent, "TypeError · /#resume");
    assert.equal(rows[0].querySelector(".admin-error-count").textContent, "7 occurrences");
    assert.match(rows[0].querySelector(".admin-error-facts").textContent, /^3 sessions · last seen 5 min ago$/);
    assert.ok(rows[0].querySelector(".admin-error-facts time[datetime]"));
    assert.match(rows[1].querySelector(".admin-error-facts").textContent, /^1 session · last seen just now$/);

    const stack = rows[0].querySelector("details.admin-error-stack");
    assert.equal(stack.open, false, "the stack starts folded");
    assert.equal(stack.querySelector("summary").textContent, "Stack trace");
    assert.equal(stack.querySelector("pre").textContent, "TypeError: x\n    at render (main.js:1:2)");
    assert.equal(rows[1].querySelector("pre"), null, "no stack, no empty <pre>");
    assert.match(rows[1].querySelector("details").textContent, /No stack was recorded/);
  });

  it("keeps an HTML payload in an error group as text (R11)", async () => {
    const payload = '<img src=x onerror="window.__pwned=1">';
    respond = serveErrors({
      total: 1,
      groups: [
        {
          name: "<b>Boom</b>",
          message: payload,
          path: "/<script>",
          count: 1,
          sessions: 1,
          last_seen: new Date().toISOString(),
          stack_head: payload,
        },
      ],
    });
    await overview.load(30);

    const errors = errorsCard();
    assert.equal(root.querySelector("img"), null, "no element is created from the payload");
    assert.equal(root.querySelector(".admin-error b"), null);
    assert.equal(root.querySelector(".admin-error script"), null);
    assert.equal(errors.querySelector(".admin-error-message").textContent, payload);
    assert.equal(errors.querySelector("pre").textContent, payload);
    assert.equal(errors.querySelector(".admin-error-where").textContent, "<b>Boom</b> · /<script>");
    assert.equal(dom.window.__pwned, undefined);
  });

  it("shows an empty state when the window has no client errors (R11)", async () => {
    respond = serveErrors({ total: 0, groups: [] });
    await overview.load(30);
    const errors = errorsCard();
    assert.equal(errors.querySelector(".admin-error"), null);
    assert.match(errors.querySelector(".admin-empty").textContent, /No client errors in this window/);
    assert.equal(errors.querySelector(".admin-card-meta").textContent, "0 errors");
  });

  it("pages a long error list five groups at a time (R11)", async () => {
    const groups = Array.from({ length: 12 }, (_, i) => ({
      name: "Error",
      message: `failure ${i + 1}`,
      path: "/",
      count: 12 - i,
      sessions: 1,
      last_seen: new Date().toISOString(),
      stack_head: "Error",
    }));
    respond = serveErrors({ total: 78, groups });
    await overview.load(30);
    const messages = () => [...errorsCard().querySelectorAll(".admin-error-message")].map((n) => n.textContent);
    assert.deepEqual(messages(), ["failure 1", "failure 2", "failure 3", "failure 4", "failure 5"]);
    errorsCard().querySelectorAll(".admin-pager button")[1].click();
    assert.equal(messages()[0], "failure 6");
  });

  it("reports a failed errors panel under its own title, and a 403 hands back (R11)", async () => {
    respond = (url) => (url.includes("/analytics/errors") ? status(500) : serveAll()(url));
    await overview.load(30);
    const failed = root.querySelector(".admin-card--error");
    assert.equal(failed.querySelector(".admin-card-title").textContent, "Client errors");
    assert.ok(failed.querySelector('[role="alert"]'));
    assert.match(root.textContent, /AI usage/, "the other panels still paint");

    respond = (url) => (url.includes("/analytics/errors") ? status(403) : serveAll()(url));
    await overview.load(30);
    assert.equal(root.textContent, "", "a refused errors route clears the tab like any other");
    assert.equal(denied, 1);
  });

  it("requests and draws only the panels includePanel allows (R21)", async () => {
    respond = serveAll();
    const errorsOnly = createOverview(root, { includePanel: (key) => key === "errors" });
    await errorsOnly.load(30);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/admin\/analytics\/errors/);
    assert.deepEqual(
      [...root.querySelectorAll(".admin-card-title")].map((n) => n.textContent),
      ["Client errors"],
    );
    assert.equal(root.querySelector(".admin-kpis"), null, "no headline figures without owner analytics");

    calls = [];
    const aggregatesOnly = createOverview(root, { includePanel: (key) => key !== "errors" });
    await aggregatesOnly.load(30);
    assert.equal(calls.length, 4);
    assert.equal(
      calls.some((url) => url.includes("/analytics/errors")),
      false,
    );
    assert.doesNotMatch(root.textContent, /Client errors/);
    assert.match(root.textContent, /AI usage/);
  });

  it("never asks for or draws client errors on the public App activity mount (R11)", async () => {
    // The shape app-activity.js passes: the four anonymous `/analytics/app` twins.
    const base = "http://localhost:8000";
    const publicPanels = ["overview", "funnel", "locations", "llm"].map((key) => ({
      key,
      url: (query) => `${base}/analytics/app/${key}?days=${query}`,
    }));
    respond = (url) => {
      const key = Object.keys(FIXTURES).find((k) => url.includes(`/analytics/app/${k}`));
      return key ? ok(FIXTURES[key]) : status(404);
    };
    root.replaceChildren();
    const app = createOverview(root, { panels: publicPanels });
    assert.equal(await app.load(30), true);

    assert.equal(calls.length, 4);
    assert.equal(
      calls.some((url) => url.includes("/errors")),
      false,
      "no request to the errors route",
    );
    assert.equal(errorsCard(), undefined, "no Client errors card");
    assert.equal(root.querySelector(".admin-error"), null);
    assert.equal(root.querySelector(".admin-card--error"), null);
  });
});
