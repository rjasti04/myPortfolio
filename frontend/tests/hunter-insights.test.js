import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { useHunterDom, settle, ok, find, route, container, click, byText } from "./hunter-test-helpers.js";

/* R42 (.claude/specs/2026-10-03-hunter.md, Revision 2): Insights shows an
   empty state until there is a submission, "—" for a rate with nothing to
   measure, the funnel once, splits in words (the base resume by `label`,
   never its id) with single-bucket splits hidden, and a loading state that
   keeps the old figures while the window changes. */

useHunterDom();

let createDashboard;

before(async () => {
  ({ createDashboard } = await import("../js/hunter/hunter-dashboard.js"));
});

const FUNNEL = { tailored: 4, submitted: 4, responded: 1, interviewing: 1, offer: 0, rejected: 1, ghosted: 1 };
const EMPTY = { tailored: 2, submitted: 0, responded: 0, interviewing: 0, offer: 0, rejected: 0, ghosted: 0 };
const METRICS = (over = {}) => ({
  days: 30,
  response_rate: 0.25,
  funnel: FUNNEL,
  by_apply_mode: [{ key: "copilot", submitted: 4, responded: 1, response_rate: 0.25, label: null }],
  by_rewrite_level: [
    { key: "1", submitted: 3, responded: 1, response_rate: 0.3333, label: null },
    { key: "3", submitted: 1, responded: 0, response_rate: 0, label: null },
  ],
  by_source: [
    { key: "link", submitted: 3, responded: 1, response_rate: 0.3333, label: null },
    { key: "unknown", submitted: 1, responded: 0, response_rate: 0, label: null },
  ],
  by_master_variant: [
    {
      key: "7d9f0c1e-0000-4000-8000-000000000001",
      submitted: 3,
      responded: 1,
      response_rate: 0.3333,
      label: "Platform resume",
    },
    {
      key: "7d9f0c1e-0000-4000-8000-000000000002",
      submitted: 1,
      responded: 0,
      response_rate: 0,
      label: "Deleted resume",
    },
  ],
  ...over,
});

async function mount(metrics, ctx = {}) {
  route("GET /api/hunter/metrics", metrics);
  const root = container();
  const tab = createDashboard(root, ctx);
  await tab.load();
  return root;
}

const windowButton = (root, days) => root.querySelector(`.hunter-window button[data-days="${days}"]`);

describe("Hunter Insights (R42)", () => {
  it("shows the first-application empty state on the longest window, and its button opens Home", async () => {
    const opened = [];
    const root = await mount(() => ok(METRICS({ funnel: EMPTY, response_rate: 0 })), {
      openTab: (id) => opened.push(id),
    });
    assert.match(root.textContent, /No applications sent in the last 30 days\./);
    assert.match(root.textContent, /Try a longer window: 90 days or 1 year\./);
    assert.ok(root.querySelector(".hunter-window"), "the window picker stays visible");
    assert.equal(root.querySelector(".admin-kpis"), null, "no rates in place of the empty state");

    click(windowButton(root, 365));
    await settle();
    assert.match(
      root.textContent,
      /Insights appear once you've sent your first application\. Mark a job as applied from Home\./,
    );
    click(byText(root, "button", "Go to Home"));
    assert.deepEqual(opened, ["pipeline"]);
  });

  it('shows "—" for a rate with no submissions, never 0.0% or NaN', async () => {
    const root = await mount(() =>
      ok(
        METRICS({
          by_rewrite_level: [
            { key: "1", submitted: 4, responded: 1, response_rate: 0.25, label: null },
            { key: "2", submitted: 0, responded: 0, response_rate: 0, label: null },
          ],
        }),
      ),
    );
    const split = root.querySelector('[data-split="by_rewrite_level"]');
    const details = [...split.querySelectorAll(".admin-bar-detail")].map((node) => node.textContent);
    assert.deepEqual(details, ["1 responded · 25.0%", "0 responded · —"]);
    assert.doesNotMatch(root.textContent, /NaN/);
  });

  it("renders the funnel once, with the response rate", async () => {
    const root = await mount(() => ok(METRICS()));
    assert.match(root.textContent, /25\.0%/);
    const named = (text) =>
      [...root.querySelectorAll(".admin-kpi-label, .admin-bar-label")].filter((node) => node.textContent === text);
    for (const stage of ["Tailored", "Submitted", "Responded", "Interviewing", "Offers", "Rejected", "Ghosted"]) {
      assert.equal(named(stage).length, 1, `${stage} appears once`);
    }
  });

  it("co-locates response rate kpi tile and reporting window inside .hunter-dashboard-top", async () => {
    const root = await mount(() => ok(METRICS()));
    const topRow = root.querySelector(".hunter-dashboard-top");
    assert.ok(topRow, "hunter-dashboard-top container exists");
    const kpis = topRow.querySelector(".hunter-kpis");
    const windowPicker = topRow.querySelector(".hunter-window");
    assert.ok(kpis, "hunter-kpis is inside hunter-dashboard-top");
    assert.ok(windowPicker, "hunter-window is inside hunter-dashboard-top");
    assert.equal(topRow.firstElementChild, kpis, "kpis comes first in DOM order for row layout");
    assert.equal(topRow.lastElementChild, windowPicker, "window picker comes after kpis");
  });

  it("labels splits in words: the base resume by label, never its id", async () => {
    const root = await mount(() => ok(METRICS()));
    const labels = (key) =>
      [...root.querySelectorAll(`[data-split="${key}"] .admin-bar-label`)].map((node) => node.textContent);
    assert.deepEqual(labels("by_master_variant"), ["Platform resume", "Deleted resume"]);
    assert.doesNotMatch(root.textContent, /7d9f0c1e/);
    assert.deepEqual(labels("by_source"), ["A link you added", "Not recorded"]);
    assert.match(labels("by_rewrite_level")[0], /^L1 /);
  });

  it("hides a split with a single bucket", async () => {
    const root = await mount(() => ok(METRICS()));
    assert.equal(root.querySelector('[data-split="by_apply_mode"]'), null);
    assert.doesNotMatch(root.textContent, /By apply mode/);
    assert.ok(root.querySelector('[data-split="by_master_variant"]'));
  });

  it("refetches on a window change and shows loading while keeping the old figures", async () => {
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const answers = [ok(METRICS()), pending];
    const root = await mount(() => answers.shift());
    const ninety = windowButton(root, 90);
    click(ninety);
    await settle();
    const metrics = find("GET", "/api/hunter/metrics");
    assert.equal(metrics.length, 2);
    assert.equal(metrics[1].url.searchParams.get("days"), "90");
    assert.equal(ninety.getAttribute("aria-pressed"), "true");
    assert.equal(ninety.getAttribute("aria-busy"), "true");
    assert.equal(root.querySelector(".hunter-dashboard").getAttribute("aria-busy"), "true");
    assert.match(root.textContent, /25\.0%/, "the old figures stay while loading");

    release(ok(METRICS({ days: 90, response_rate: 0.5, funnel: { ...FUNNEL, submitted: 2 } })));
    await settle();
    assert.equal(ninety.hasAttribute("aria-busy"), false);
    assert.equal(root.querySelector(".hunter-dashboard").hasAttribute("aria-busy"), false);
    assert.match(root.textContent, /50\.0%/);
    assert.match(root.textContent, /last 90 days/);
  });

  it("supports custom date range button and popover", async () => {
    const root = await mount(() => ok(METRICS()));
    const customBtn = root.querySelector("#hunter-custom-btn");
    assert.ok(customBtn, "custom button exists in hunter-window");
    assert.equal(customBtn.textContent.trim(), "Custom");

    click(customBtn);
    const popovers = document.querySelectorAll(".admin-calendar-popover");
    const popover = popovers[popovers.length - 1];
    assert.ok(popover, "popover opens on custom button click");
    assert.equal(popover.hidden, false);
    assert.equal(customBtn.getAttribute("aria-expanded"), "true");

    // Click cancel to close
    const cancelBtn = popover.querySelector(".admin-calendar-btn--cancel");
    click(cancelBtn);
    assert.equal(popover.hidden, true);
    assert.equal(customBtn.getAttribute("aria-expanded"), "false");
  });

  it("supports custom date range query and refetches with start_date and end_date", async () => {
    const root = await mount(() => ok(METRICS()));
    const customBtn = root.querySelector("#hunter-custom-btn");
    click(customBtn);
    const popovers = document.querySelectorAll(".admin-calendar-popover");
    const popover = popovers[popovers.length - 1];

    let activeDays1 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    if (activeDays1.length < 2) {
      click(popover.querySelector(".admin-calendar-nav--prev"));
      activeDays1 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    }
    assert.ok(activeDays1.length >= 2);
    click(activeDays1[0]);
    const activeDays2 = Array.from(popover.querySelectorAll(".admin-calendar-day:not([disabled])"));
    click(activeDays2[1]);
    const applyBtn = popover.querySelector(".admin-calendar-btn--apply");
    assert.equal(applyBtn.disabled, false);
    click(applyBtn);
    await settle();

    const metrics = find("GET", "/api/hunter/metrics");
    const lastCall = metrics[metrics.length - 1];
    assert.ok(lastCall.url.searchParams.get("start_date"));
    assert.ok(lastCall.url.searchParams.get("end_date"));
    assert.equal(customBtn.getAttribute("aria-pressed"), "true");
  });
});

/* R108, R124 (Revision 4): Dashboard's Retargeting suggestions - the period,
   each suggestion's title, detail and evidence as a sentence of counts, an
   action that opens the right tab (or, for a winner, stops and adopts after
   a confirm), and Dismiss. */
describe("Hunter retargeting suggestions (R108, R124)", () => {
  const REPORT = (over = {}) => ({
    id: "r1",
    period_start: "2026-10-06T00:00:00Z",
    period_end: "2026-10-20T00:00:00Z",
    created_at: "2026-10-20T00:00:00Z",
    dismissed_count: 0,
    suggestions: [
      {
        id: "search_no_response:s1",
        rule: "search_no_response",
        title: "A search is not getting responses",
        detail: 'Nothing you applied to from "<b>Data</b>" has answered. Edit its criteria.',
        evidence: { submitted: 8, responded: 0 },
        action: { kind: "edit_search", target_id: "s1", value: null },
      },
      {
        id: "fit_threshold:80",
        rule: "fit_threshold",
        title: "Low-fit applications are not answering",
        detail: "Raise it.",
        evidence: { responses: 5 },
        action: { kind: "set_auto_min_fit_score", target_id: null, value: 80 },
      },
      {
        id: "experiment_leader:e1",
        rule: "experiment_leader",
        title: "A resume variant is winning",
        detail: "Adopt it.",
        evidence: {},
        action: { kind: "adopt_winner", target_id: "e1", value: "d2" },
      },
    ],
    ...over,
  });
  let evidenceText;
  before(async () => {
    ({ evidenceText } = await import("../js/hunter/hunter-insights.js"));
  });

  async function mountWith(report, ctx = {}) {
    route("GET /api/hunter/insights/retargeting", report);
    return mount(() => ok(METRICS()), ctx);
  }

  it("words evidence as one sentence of counts", () => {
    assert.equal(evidenceText({ submitted: 8, responded: 0 }), "Based on 8 sent and 0 answered.");
    assert.equal(
      evidenceText({ discovered: 1200, ghost_suspected: 700, odd_key: 2 }),
      "Based on 1,200 listings found, 700 looked stale and 2 odd key.",
    );
    assert.equal(evidenceText({}), "");
  });

  it("shows the period and each suggestion as text, with actions that open the right tab", async () => {
    const opened = [];
    const root = await mountWith(ok(REPORT()), { openTab: (id) => opened.push(id) });
    await settle();
    const card = root.querySelector(".hunter-retarget-card");
    assert.ok(card && !card.hidden);
    assert.match(
      card.querySelector(".hunter-retarget-period").textContent,
      /^From .+ to .+\. Hunter looks again every two weeks\.$/,
    );
    const items = card.querySelectorAll(".hunter-retarget");
    assert.equal(items.length, 3);
    assert.equal(items[0].querySelector("b"), null, "server text is never markup");
    assert.match(items[0].textContent, /Search with no replies/);
    assert.equal(items[0].querySelector(".hunter-retarget-evidence").textContent, "Based on 8 sent and 0 answered.");
    click(items[0].querySelector(".hunter-retarget-action"));
    click(items[1].querySelector(".hunter-retarget-action"));
    assert.deepEqual(opened, ["searches", "profile"]);
    assert.equal(items[2].querySelector(".hunter-retarget-action").textContent.trim(), "Make the winner active");
    assert.equal(
      items[0].querySelector(".hunter-retarget-dismiss").getAttribute("aria-label"),
      "Dismiss: A search is not getting responses",
    );
  });

  it("stops and adopts a winner only after a confirm", async () => {
    const invalidated = [];
    const root = await mountWith(ok(REPORT()), { invalidate: (id) => invalidated.push(id) });
    await settle();
    route("POST /api/hunter/experiments/e1/stop", ok({ id: "e1", status: "stopped" }));
    const item = root.querySelector('.hunter-retarget[data-rule="experiment_leader"]');
    click(item.querySelector(".hunter-retarget-action"));
    await settle();
    click(document.body.querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("POST", "/api/hunter/experiments/e1/stop").length, 0, "a cancel sends nothing");
    click(item.querySelector(".hunter-retarget-action"));
    await settle();
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    const posts = find("POST", "/api/hunter/experiments/e1/stop");
    assert.equal(posts.length, 1);
    assert.equal(posts[0].init.body, JSON.stringify({ adopt_winner: true }));
    assert.ok(invalidated.includes("resumes"));
  });

  it("dismisses a suggestion and redraws from the answer", async () => {
    const root = await mountWith(ok(REPORT()));
    await settle();
    const left = REPORT();
    left.suggestions = left.suggestions.slice(1);
    left.dismissed_count = 1;
    route("POST /api/hunter/insights/retargeting/r1/dismiss", ok(left));
    click(root.querySelector(".hunter-retarget .hunter-retarget-dismiss"));
    await settle();
    const posts = find("POST", "/api/hunter/insights/retargeting/r1/dismiss");
    assert.equal(posts[0].init.body, JSON.stringify({ suggestion_id: "search_no_response:s1" }));
    assert.equal(root.querySelectorAll(".hunter-retarget").length, 2);
    assert.match(root.querySelector(".hunter-retarget-card").textContent, /1 suggestion dismissed\./);
  });

  it("says when there is nothing to suggest, and stays out of the way without the route", async () => {
    const root = await mountWith(ok(REPORT({ suggestions: [] })));
    await settle();
    assert.match(root.querySelector(".hunter-retarget-card").textContent, /No suggestions for this period/);
    route("GET /api/hunter/insights/retargeting", { ok: false, status: 404, json: async () => ({}) });
    const bare = await mount(() => ok(METRICS()));
    await settle();
    assert.equal(bare.querySelector(".hunter-retarget-card").hidden, true);
  });
});
