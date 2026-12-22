import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { useHunterDom, settle, dom, ok, find, route, container, click, byText } from "./hunter-test-helpers.js";

/* R1-R19 (.claude/specs/2026-10-29-hunter-board-filters.md): the Home status
   board's client-side filters. The predicate first, with a fixed clock, then
   the bar driven through createPipeline against a stubbed fetch. */

useHunterDom();

let createPipeline;
let createShare;
let filters;
before(async () => {
  ({ createPipeline } = await import("../js/hunter/hunter-pipeline.js"));
  ({ createShare } = await import("../js/hunter/hunter-share.js"));
  filters = await import("../js/hunter/hunter-filters.js");
});

const NOW = Date.parse("2026-10-29T12:00:00Z");
const daysAgo = (days) => new Date(NOW - days * 86_400_000).toISOString();

const app = (overrides) => ({
  id: "a",
  posting_id: "p",
  status: "queued",
  block_reason: null,
  target: "greenhouse",
  title: "Role",
  company: "Co",
  apply_url: null,
  fit_score: null,
  rewrite_level: 1,
  apply_mode_at_decision: null,
  submitted_at: null,
  status_changed_at: "2026-10-01T12:00:00Z",
  ghosted: false,
  version: 1,
  allowed_moves: [],
  ...overrides,
});

const ids = (list) => list.map((item) => item.id);
const keep = (items, set) => ids(filters.filterItems(items, { ...filters.emptyFilters(), ...set }, NOW));

describe("filterItems (R1-R10)", () => {
  it("keeps every item, in order, when nothing is set (R1)", () => {
    const items = [app({ id: "a" }), app({ id: "b" }), app({ id: "c" })];
    assert.deepEqual(ids(filters.filterItems(items, filters.emptyFilters(), NOW)), ["a", "b", "c"]);
    assert.equal(filters.isFiltering(filters.emptyFilters()), false);
    assert.equal(filters.isFiltering({ ...filters.emptyFilters(), q: "   " }), false, "a blank search is no filter");
  });

  it("searches the title, the company and the link host, never the path (R2)", () => {
    const items = [
      app({ id: "title", title: "Staff Data Engineer", company: "Acme" }),
      app({ id: "company", title: "Analyst", company: "Globex" }),
      app({ id: "host", title: null, company: null, apply_url: "https://boards.greenhouse.io/initech/jobs/1" }),
      app({ id: "other", title: "Designer", company: "Umbrella", apply_url: "https://lever.co/umbrella/jobs/2" }),
    ];
    assert.deepEqual(keep(items, { q: "  ENGINEER " }), ["title"]);
    assert.deepEqual(keep(items, { q: "globex" }), ["company"]);
    assert.deepEqual(keep(items, { q: "greenhouse.io" }), ["host"]);
    assert.deepEqual(keep(items, { q: "jobs" }), [], "the URL path never matches");
  });

  it("keeps one status, or every status in a group (R3)", () => {
    const items = [
      app({ id: "q", status: "queued" }),
      app({ id: "s", status: "submitted" }),
      app({ id: "i", status: "interviewing" }),
      app({ id: "r", status: "rejected" }),
    ];
    assert.deepEqual(keep(items, { status: "submitted" }), ["s"]);
    assert.deepEqual(keep(items, { status: "group:employer" }), ["s", "i"]);
    assert.deepEqual(keep(items, { status: "group:closed" }), ["r"]);
    assert.deepEqual(keep(items, { status: "group:progress" }), ["q"]);
  });

  it('"Needs attention" keeps the five waiting statuses and "No reply" the ghosted (R4)', () => {
    const waiting = ["needs_input", "ready_for_review", "awaiting_submission", "submit_uncertain", "queued"];
    const items = [...waiting, "tailoring", "submitted", "scheduled"].map((status) => app({ id: status, status }));
    assert.deepEqual(keep(items, { attention: true }), waiting);
    assert.deepEqual([...filters.ATTENTION_STATUSES].sort(), [...waiting].sort());
    const replies = [
      app({ id: "quiet", status: "submitted", ghosted: true }),
      app({ id: "heard", status: "submitted" }),
    ];
    assert.deepEqual(keep(replies, { ghosted: true }), ["quiet"]);
  });

  it("bands the fit score as fitBadge tones it (R5)", () => {
    const scores = {
      s85: 85,
      s70: 70,
      s69: 69,
      s40: 40,
      s39: 39,
      s0: 0,
      nil: null,
      undef: undefined,
      blank: "",
      junk: "abc",
    };
    const items = Object.entries(scores).map(([id, fit_score]) => app({ id, fit_score }));
    assert.deepEqual(keep(items, { fit: "strong" }), ["s85", "s70"]);
    assert.deepEqual(keep(items, { fit: "fair" }), ["s85", "s70", "s69", "s40"]);
    assert.deepEqual(keep(items, { fit: "weak" }), ["s39", "s0"]);
    assert.deepEqual(keep(items, { fit: "unscored" }), ["nil", "undef", "blank", "junk"]);
    assert.equal(filters.fitBand(69.5), "strong", 'rounded first, as the badge reads "Fit 70/100"');
  });

  it("matches a job site on the target or the employer target (R6)", () => {
    const items = [
      app({ id: "gh", target: "greenhouse" }),
      app({ id: "li", target: "linkedin", employer_target: "greenhouse" }),
      app({ id: "lv", target: "lever" }),
    ];
    assert.deepEqual(keep(items, { site: "greenhouse" }), ["gh", "li"]);
    assert.deepEqual(keep(items, { site: "linkedin" }), ["li"]);
    assert.deepEqual(keep(items, { site: "lever" }), ["lv"]);
  });

  it("matches where a job came from by the words the Source column shows (R7)", () => {
    const items = [
      app({ id: "via", source: "mail_alert", source_kind: "job_alert" }),
      app({ id: "old", source: "mail_alert", source_kind: null }),
      app({ id: "paste", source: "link", source_kind: "paste" }),
    ];
    assert.deepEqual(keep(items, { source: "Job alert email" }), ["via", "old"]);
    assert.deepEqual(keep(items, { source: "Pasted link" }), ["paste"]);
  });

  it("compares employer match, block reason, rewrite level and apply mode (R8)", () => {
    const items = [
      app({
        id: "a",
        employer_match_state: "matched",
        block_reason: "jd_text_required",
        rewrite_level: 0,
        apply_mode_at_decision: "copilot",
      }),
      app({
        id: "b",
        employer_match_state: "no_match",
        block_reason: "captcha_present",
        rewrite_level: 2,
        apply_mode_at_decision: "auto_all",
      }),
      app({
        id: "c",
        employer_match_state: null,
        block_reason: null,
        rewrite_level: null,
        apply_mode_at_decision: null,
      }),
    ];
    assert.deepEqual(keep(items, { match: "matched" }), ["a"]);
    assert.deepEqual(keep(items, { block: "captcha_present" }), ["b"]);
    assert.deepEqual(keep(items, { rewrite: "0" }), ["a"], "L0 is a level, not an empty field");
    assert.deepEqual(keep(items, { mode: "auto_all" }), ["b"]);
  });

  it("windows by the status change (else the submission) or, for Applied, the submission alone (R9)", () => {
    const items = [
      app({ id: "c3", status_changed_at: daysAgo(3) }),
      app({ id: "c20", status_changed_at: daysAgo(20) }),
      app({ id: "c60", status_changed_at: daysAgo(60) }),
      app({ id: "c120", status_changed_at: daysAgo(120) }),
      app({ id: "s5", status_changed_at: null, submitted_at: daysAgo(5) }),
      app({ id: "s40", status_changed_at: daysAgo(1), submitted_at: daysAgo(40) }),
      app({ id: "none", status_changed_at: null, submitted_at: null }),
      app({ id: "bad", status_changed_at: "not a date" }),
    ];
    assert.deepEqual(keep(items, { when: "changed_7" }), ["c3", "s5", "s40"]);
    assert.deepEqual(keep(items, { when: "changed_30" }), ["c3", "c20", "s5", "s40"]);
    assert.deepEqual(keep(items, { when: "changed_90" }), ["c3", "c20", "c60", "s5", "s40"]);
    assert.deepEqual(keep(items, { when: "stale_30" }), ["c60", "c120"]);
    assert.deepEqual(keep(items, { when: "applied_7" }), ["s5"]);
    assert.deepEqual(keep(items, { when: "applied_30" }), ["s5"]);
    assert.deepEqual(keep(items, { when: "applied_90" }), ["s5", "s40"]);
  });

  it("combines every set filter with AND (R10)", () => {
    const items = [
      app({ id: "gh-wait", target: "greenhouse", status: "needs_input", title: "Data Engineer" }),
      app({ id: "gh-sent", target: "greenhouse", status: "submitted", title: "Data Engineer" }),
      app({ id: "lv-wait", target: "lever", status: "needs_input", title: "Data Engineer" }),
      app({ id: "gh-wait-2", target: "greenhouse", status: "queued", title: "Designer" }),
    ];
    assert.deepEqual(keep(items, { site: "greenhouse", attention: true }), ["gh-wait", "gh-wait-2"]);
    assert.deepEqual(keep(items, { site: "greenhouse", attention: true, q: "data" }), ["gh-wait"]);
  });
});

/* --- The bar on Home -------------------------------------------------------- */

async function mountHome(items, counts = {}, extra = {}) {
  route("GET /api/hunter/applications", ok({ items, counts }));
  route("GET /api/hunter/suggestions", ok({ items: [] }));
  const root = container();
  const ctx = { announce: (text) => (document.getElementById("hunter-status").textContent = text), ...extra };
  let pipeline = null;
  ctx.share = createShare({ openReview: (id) => pipeline.openReview(id), onLinked: () => pipeline.load() });
  ctx.share.admit();
  pipeline = createPipeline(root, ctx);
  await pipeline.load();
  return { root, pipeline };
}

const barOf = (root) => root.querySelector('#hunter-board form[role="search"]');
const searchOf = (root) => root.querySelector('#hunter-board input[name="q"]');
const openIds = (root) =>
  [...root.querySelectorAll('#hunter-board [data-group="open"] tbody [data-application-id]')].map(
    (node) => node.dataset.applicationId,
  );
const cardIds = (root) =>
  [...root.querySelectorAll("#hunter-board .hunter-kanban-card [data-application-id]")].map(
    (node) => node.dataset.applicationId,
  );
const lineOf = (root) => root.querySelector("#hunter-board .hunter-board-filtered-text");

function type(root, text) {
  const box = searchOf(root);
  box.focus();
  box.value = text;
  box.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  return box;
}

/** Picks `value` in the bar's `name` combobox the way a pointer does. */
function choose(root, name, value) {
  const wrap = root.querySelector(`#hunter-board select[name="${name}"]`).closest(".hunter-select-wrap");
  click(wrap.querySelector(".hunter-select-trigger"));
  click(wrap.querySelector(`.hunter-select-item[data-value="${value}"]`));
}

const chipOf = (root, key) => root.querySelector(`#hunter-board .hunter-chip[data-filter="${key}"]`);

const toView = async (root, id) => {
  click(root.querySelector(`[data-view="${id}"]`));
  await settle();
};

describe("the Home filter bar (R11-R19)", () => {
  it("is a labelled search landmark with Search, Status, two toggles and More filters, in List and Board (R11)", async () => {
    const { root } = await mountHome(
      [app({ id: "a1", status: "queued" }), app({ id: "a2", status: "submitted", ghosted: true })],
      { queued: 1, submitted: 1 },
    );
    const bar = barOf(root);
    assert.ok(bar, "the bar is drawn");
    assert.equal(bar.getAttribute("aria-label"), "Filter jobs");
    const search = bar.querySelector('input[type="search"][name="q"]');
    assert.equal(bar.querySelector(`label[for="${search.id}"]`).textContent, "Search jobs");
    const status = bar.querySelector('select[name="status"]');
    assert.ok(status.classList.contains("sr-only"), "the native select is the hidden control");
    assert.equal(bar.querySelector(`label[for="${status.id}"]`).textContent, "Status");
    assert.ok(status.closest(".hunter-select-wrap").querySelector('[role="combobox"]'));
    const chips = [...bar.querySelectorAll("button.hunter-chip")];
    assert.deepEqual(
      chips.map((chip) => chip.dataset.filter),
      ["attention", "ghosted"],
    );
    assert.match(chips[0].textContent, /Needs attention\s*1$/);
    assert.match(chips[1].textContent, /No reply\s*1$/);
    for (const chip of chips) assert.equal(chip.getAttribute("aria-pressed"), "false");
    assert.match(bar.querySelector("details.hunter-board-more > summary").textContent, /More filters/);

    await toView(root, "board");
    assert.ok(barOf(root), "Board has the bar too");
  });

  it('is absent from an empty board, which still says "No jobs yet." (R11)', async () => {
    const { root } = await mountHome([], {});
    assert.equal(barOf(root), null);
    assert.match(root.querySelector("#hunter-board").textContent, /No jobs yet\. Add a job link above\./);
  });

  it("narrows the table as you type, keeps focus in the same box and sends nothing (R12)", async () => {
    const { root } = await mountHome(
      [
        app({ id: "eng", title: "Data Engineer", company: "Acme" }),
        app({ id: "des", title: "Designer", company: "Globex" }),
        app({ id: "host", title: null, company: null, apply_url: "https://boards.greenhouse.io/initech/jobs/9" }),
      ],
      { queued: 3 },
    );
    const requests = find("GET", "/api/hunter/applications").length;
    const box = type(root, "glob");
    assert.deepEqual(openIds(root), ["des"]);
    assert.equal(document.activeElement, box, "focus stays in the search box");
    type(root, "GREENHOUSE");
    assert.equal(searchOf(root), box, "the bar was not redrawn");
    assert.deepEqual(openIds(root), ["host"]);
    assert.equal(find("GET", "/api/hunter/applications").length, requests, "filtering sends no request");
  });

  it("narrows by Status and by a toggle, which reads aria-pressed (R12)", async () => {
    const { root } = await mountHome(
      [
        app({ id: "q1", status: "queued" }),
        app({ id: "n1", status: "needs_input" }),
        app({ id: "s1", status: "submitted", ghosted: true }),
        app({ id: "r1", status: "rejected" }),
      ],
      { queued: 1, needs_input: 1, submitted: 1, rejected: 1 },
    );
    const statusValues = [...root.querySelectorAll('#hunter-board select[name="status"] option')].map(
      (option) => option.value,
    );
    assert.deepEqual(statusValues, [
      "",
      "group:progress",
      "group:employer",
      "group:closed",
      "needs_input",
      "queued",
      "submitted",
      "rejected",
    ]);
    choose(root, "status", "group:employer");
    assert.deepEqual(openIds(root), ["s1"]);
    choose(root, "status", "");
    assert.deepEqual(openIds(root), ["n1", "q1", "s1"]);

    click(chipOf(root, "attention"));
    assert.equal(chipOf(root, "attention").getAttribute("aria-pressed"), "true");
    assert.deepEqual(openIds(root), ["n1", "q1"]);
    click(chipOf(root, "attention"));
    assert.equal(chipOf(root, "attention").getAttribute("aria-pressed"), "false");
    click(chipOf(root, "ghosted"));
    assert.deepEqual(openIds(root), ["s1"]);
  });

  it("narrows the Board columns and counts the cards shown, not the server counts (R13)", async () => {
    const { root } = await mountHome(
      [
        app({ id: "q1", status: "queued", target: "greenhouse" }),
        app({ id: "q2", status: "queued", target: "lever" }),
        app({ id: "s1", status: "submitted", target: "lever" }),
      ],
      { queued: 40, submitted: 12 },
    );
    await toView(root, "board");
    const count = (column) => root.querySelector(`[data-column="${column}"] .hunter-count`).textContent;
    assert.equal(count("prepare"), "40", "with no filter, the server count");
    choose(root, "site", "lever");
    assert.deepEqual(cardIds(root), ["q2", "s1"]);
    assert.equal(count("prepare"), "1");
    assert.equal(count("applied"), "1");
  });

  it("says how many show, and Clear filters restores the board with focus in the search (R14)", async () => {
    const announced = [];
    const { root } = await mountHome(
      [app({ id: "a1", title: "Data Engineer" }), app({ id: "a2", title: "Designer" })],
      { queued: 2 },
      { announce: (text) => announced.push(text) },
    );
    assert.equal(lineOf(root).getAttribute("role"), "status");
    assert.equal(lineOf(root).textContent, "");
    const clearButton = () => byText(root, "#hunter-board .hunter-board-filtered button", "Clear filters");
    assert.equal(clearButton().hidden, true, "nothing to clear yet");

    type(root, "design");
    assert.equal(lineOf(root).textContent, "Showing 1 of 2 jobs. Downloads include every job.");
    assert.equal(clearButton().hidden, false);

    click(clearButton());
    assert.deepEqual(openIds(root), ["a1", "a2"]);
    assert.equal(searchOf(root).value, "");
    assert.equal(document.activeElement, searchOf(root));
    assert.equal(announced.at(-1), "Filters cleared.");
    assert.equal(lineOf(root).textContent, "");
  });

  it("says the filters cover the loaded jobs when the server counts more (R14)", async () => {
    const { root } = await mountHome([app({ id: "a1" }), app({ id: "a2" })], { queued: 600 });
    type(root, "role");
    assert.equal(
      lineOf(root).textContent,
      "Showing 2 of 2 jobs. Downloads include every job. Filters cover the 2 most recently updated jobs.",
    );
  });

  it("says nothing matches and keeps the bar, in List and Board (R15)", async () => {
    const { root } = await mountHome([app({ id: "a1" })], { queued: 1 });
    type(root, "zzz");
    const results = () => root.querySelector("#hunter-board .hunter-board-results");
    assert.equal(results().textContent, "No jobs match these filters.");
    assert.equal(root.querySelector("#hunter-board table"), null);
    await toView(root, "board");
    assert.equal(results().textContent, "No jobs match these filters.");
    assert.ok(barOf(root));
    assert.equal(searchOf(root).value, "zzz", "the view switch keeps the filter");
  });

  it("draws a More filters select only where it can narrow, with the values present, in label order (R16)", async () => {
    const { root, pipeline } = await mountHome(
      [
        app({ id: "a", target: "greenhouse", fit_score: 85 }),
        app({ id: "b", target: "greenhouse", fit_score: 20, status: "needs_input", block_reason: "jd_text_required" }),
      ],
      {},
    );
    const more = () => root.querySelector("#hunter-board details.hunter-board-more");
    const optionsOf = (name) =>
      [...more().querySelector(`select[name="${name}"]`).options].map((option) => [option.value, option.textContent]);
    assert.deepEqual(
      [...more().querySelectorAll("select")].map((node) => node.name),
      ["fit", "when", "block"],
    );
    assert.deepEqual(optionsOf("block"), [
      ["", "Any reason"],
      ["jd_text_required", "Paste the job description"],
    ]);
    assert.deepEqual(
      optionsOf("fit").map(([value]) => value),
      ["", "strong", "fair", "weak"],
    );
    assert.deepEqual(
      optionsOf("when").map(([value]) => value),
      ["", "changed_7", "changed_30", "changed_90", "stale_30"],
      'no "Applied in" choice before anything is applied',
    );

    const setCount = () => more().querySelector("summary .hunter-count");
    assert.equal(setCount().hidden, true);
    choose(root, "block", "jd_text_required");
    assert.equal(setCount().textContent, "1");
    assert.deepEqual(openIds(root), ["b"]);

    more().open = true;
    more().dispatchEvent(new dom.window.Event("toggle"));
    await pipeline.load();
    assert.equal(more().open, true, "the open disclosure survives a reload");
    assert.equal(more().querySelector('select[name="block"]').value, "jd_text_required");
  });

  it("orders the job sites as the vendor map does and hides a site select with one site (R16)", async () => {
    const { root } = await mountHome(
      [
        app({ id: "l", target: "lever" }),
        app({ id: "g", target: "greenhouse" }),
        app({ id: "i", target: "linkedin", employer_target: "ashby" }),
      ],
      {},
    );
    const site = [...root.querySelectorAll('#hunter-board select[name="site"] option')].map(
      (option) => option.textContent,
    );
    assert.deepEqual(site, ["Any site", "Greenhouse", "Lever", "Ashby", "LinkedIn"]);

    const single = await mountHome([app({ id: "x" }), app({ id: "y" })], {});
    assert.equal(
      single.root.querySelector('#hunter-board select[name="site"]'),
      null,
      "every job on Greenhouse: nothing to choose",
    );
  });

  it("keeps the filters across a reload and a view switch, stores nothing, and clear() resets them (R17)", async () => {
    const items = [app({ id: "a1", title: "Data Engineer" }), app({ id: "a2", title: "Designer" })];
    const { root, pipeline } = await mountHome(items, { queued: 2 });
    const stored = { local: localStorage.length, session: sessionStorage.length };
    type(root, "design");
    await pipeline.load();
    assert.equal(searchOf(root).value, "design");
    assert.deepEqual(openIds(root), ["a2"]);
    await toView(root, "board");
    assert.deepEqual(cardIds(root), ["a2"]);
    await toView(root, "list");
    assert.deepEqual(openIds(root), ["a2"]);
    assert.deepEqual({ local: localStorage.length, session: sessionStorage.length }, stored, "nothing is stored");

    pipeline.clear();
    await pipeline.load();
    assert.equal(searchOf(root).value, "");
    assert.deepEqual(openIds(root), ["a1", "a2"]);
  });

  it("goes back to the first page on a filter change, and opens Closed when only closed jobs match (R18)", async () => {
    const open = Array.from({ length: 25 }, (_, i) => app({ id: `q${i}`, title: `Role ${i}` }));
    const closed = [
      app({ id: "r0", status: "rejected", title: "Old role" }),
      app({ id: "r1", status: "withdrawn", title: "Old role" }),
    ];
    const { root } = await mountHome([...open, ...closed], { queued: 25, rejected: 1, withdrawn: 1 });
    const range = () => root.querySelector('#hunter-board [data-group="open"] .admin-pager-range').textContent;
    const next = [...root.querySelectorAll('#hunter-board [data-group="open"] .admin-pager button')].find((node) =>
      /Next/.test(node.textContent),
    );
    click(next);
    assert.match(range(), /11–20 of 25/);
    type(root, "role");
    assert.match(range(), /1–10 of 25/);

    assert.equal(root.querySelector("#hunter-board details.hunter-closed").open, false);
    choose(root, "status", "group:closed");
    assert.match(root.querySelector('#hunter-board [data-group="open"]').textContent, /Nothing in progress\./);
    assert.equal(root.querySelector("#hunter-board details.hunter-closed").open, true);
  });

  it("puts each Board column back on its first page on a filter change (R18)", async () => {
    const items = Array.from({ length: 7 }, (_, i) =>
      app({ id: `c${i}`, status: "ready_for_review", title: `Review ${i}` }),
    );
    const { root } = await mountHome(items, { ready_for_review: 7 });
    await toView(root, "board");
    click(root.querySelector('[data-column="review"] .admin-pager--compact button[aria-label*="Next"]'));
    assert.deepEqual(cardIds(root), ["c5", "c6"]);
    type(root, "review");
    assert.deepEqual(cardIds(root), ["c0", "c1", "c2", "c3", "c4"]);
  });

  it("leaves j and k to a filter combobox, while a toggle still passes them on (R19)", async () => {
    const { root } = await mountHome([app({ id: "a1", status: "submitted" })], { submitted: 1 });
    const press = (node) => node.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "j", bubbles: true }));
    const trigger = root.querySelector('#hunter-board .hunter-board-filters [role="combobox"]');
    trigger.focus();
    press(trigger);
    assert.equal(document.activeElement, trigger, "the combobox keeps focus");
    const chip = chipOf(root, "ghosted");
    chip.focus();
    press(chip);
    assert.equal(document.activeElement.dataset.applicationId, "a1", "j from a toggle moves to the first card");
  });
});
