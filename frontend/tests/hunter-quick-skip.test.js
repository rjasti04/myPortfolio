import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import {
  useHunterDom,
  settle,
  dom,
  ok,
  fail,
  bodyOf,
  find,
  route,
  container,
  click,
  byText,
} from "./hunter-test-helpers.js";

/* R1-R10 (.claude/specs/2026-10-29-hunter-quick-skip.md): one-click Skip and
   Reopen on the Home board's List rows and Board cards, and skipped jobs kept
   off the board until "Show skipped" is on, driven against a stubbed fetch. */

useHunterDom();

let createPipeline;
let createShare;
let filters;
before(async () => {
  ({ createPipeline } = await import("../js/hunter/hunter-pipeline.js"));
  ({ createShare } = await import("../js/hunter/hunter-share.js"));
  filters = await import("../js/hunter/hunter-filters.js");
});

const app = (overrides) => ({
  id: "a",
  posting_id: "p",
  status: "discovered",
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
  version: 3,
  allowed_moves: [],
  ...overrides,
});

const SKIPPABLE = ["queued", "skipped", "filtered_out"];

/** `pages` answers successive GET /applications calls; the last one repeats. */
async function mountHome(pages, extra = {}) {
  const answers = (Array.isArray(pages) ? pages : [pages]).map((page) => ok(page));
  route("GET /api/hunter/applications", () => (answers.length > 1 ? answers.shift() : answers[0]));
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

const rowIds = (root, group) =>
  [...root.querySelectorAll(`#hunter-board [data-group="${group}"] tbody .hunter-app-open`)].map(
    (node) => node.dataset.applicationId,
  );
const cardIds = (root) =>
  [...root.querySelectorAll("#hunter-board .hunter-kanban-card .hunter-tile-btn")].map(
    (node) => node.dataset.applicationId,
  );
const quickOf = (root, id) => root.querySelector(`#hunter-board [data-quick-id="${id}"]`);
const chipOf = (root) => root.querySelector('#hunter-board .hunter-chip[data-filter="skipped"]');
const slotOf = (root) => root.querySelector('#hunter-board .hunter-msg-slot[role="status"]');
const toBoard = async (root) => {
  click(root.querySelector('[data-view="board"]'));
  await settle();
};

/** The move's answer, with Undo offered. */
const moved = (item, status) =>
  ok({ application: { ...item, status, version: item.version + 1 }, allowed_actions: ["undo"] });

describe("skipped jobs stay off the board (R1-R4)", () => {
  it("hides them as data unless shown or asked for by status, and showing is not a filter (R1)", () => {
    const items = [app({ id: "d" }), app({ id: "s", status: "skipped" })];
    const empty = filters.emptyFilters();
    assert.equal(empty.skipped, false);
    assert.deepEqual(
      filters.visibleItems(items, empty).map((item) => item.id),
      ["d"],
    );
    assert.deepEqual(
      filters.visibleItems(items, { ...empty, skipped: true }).map((item) => item.id),
      ["d", "s"],
    );
    assert.deepEqual(
      filters.visibleItems(items, { ...empty, status: "skipped" }).map((item) => item.id),
      ["d", "s"],
    );
    const counts = { discovered: 1, skipped: 4 };
    assert.deepEqual(filters.visibleCounts(counts, empty), { discovered: 1 });
    assert.deepEqual(counts, { discovered: 1, skipped: 4 }, "the server counts are not changed");
    assert.deepEqual(filters.visibleCounts(counts, { ...empty, skipped: true }), counts);
    assert.equal(filters.isFiltering({ ...empty, skipped: true }), false, "showing more is not narrowing");
  });

  it('draws "Show skipped" with its count only when a job is skipped, and Clear filters turns it off (R2)', async () => {
    const none = await mountHome({ items: [app({ id: "d" })], counts: { discovered: 1 } });
    assert.equal(chipOf(none.root), null, "nothing skipped: no toggle");

    const { root } = await mountHome({ items: [app({ id: "d" }), app({ id: "s", status: "skipped" })], counts: {} });
    const chip = chipOf(root);
    assert.match(chip.textContent, /Show skipped\s*1$/);
    assert.equal(chip.getAttribute("aria-pressed"), "false");
    click(chip);
    assert.equal(chip.getAttribute("aria-pressed"), "true");
    const search = root.querySelector('#hunter-board input[name="q"]');
    search.value = "role";
    search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    click(byText(root, "#hunter-board .hunter-board-filtered button", "Clear filters"));
    assert.equal(chipOf(root).getAttribute("aria-pressed"), "false");
  });

  it("leaves them out of List and Board, counts included, until shown or chosen by status (R3)", async () => {
    const { root } = await mountHome({
      items: [
        app({ id: "d1", title: "Open role" }),
        app({ id: "r1", status: "rejected", title: "Rejected role" }),
        app({ id: "s1", status: "skipped", title: "Skipped role" }),
      ],
      counts: { discovered: 1, rejected: 2, skipped: 5 },
    });
    const requests = find("GET", "/api/hunter/applications").length;
    const closedCount = () =>
      root.querySelector("#hunter-board details.hunter-closed summary .hunter-count").textContent;
    assert.deepEqual(rowIds(root, "closed"), ["r1"]);
    assert.equal(closedCount(), "2", "the server skipped count is left out");
    assert.equal(
      root.querySelector("#hunter-board .admin-card-meta").textContent,
      "8 tracked",
      "tracked still counts every job",
    );

    click(chipOf(root));
    assert.deepEqual(rowIds(root, "closed"), ["r1", "s1"]);
    assert.equal(closedCount(), "7");

    click(chipOf(root));
    await toBoard(root);
    const closedColumn = () => root.querySelector('[data-column="closed"]');
    assert.equal(closedColumn().querySelector(".hunter-count").textContent, "2");
    assert.equal(closedColumn().querySelector('[data-application-id="s1"]'), null);
    click(chipOf(root));
    assert.equal(closedColumn().querySelector(".hunter-count").textContent, "7");
    assert.ok(closedColumn().querySelector('[data-application-id="s1"]'));
    click(chipOf(root));

    const wrap = root.querySelector('#hunter-board select[name="status"]').closest(".hunter-select-wrap");
    click(wrap.querySelector(".hunter-select-trigger"));
    click(wrap.querySelector('.hunter-select-item[data-value="skipped"]'));
    assert.deepEqual(cardIds(root), ["s1"], 'Status "Skipped" shows them with the toggle off');
    assert.equal(find("GET", "/api/hunter/applications").length, requests, "no request");
  });

  it("says so when every job is skipped (R4)", async () => {
    const { root } = await mountHome({ items: [app({ id: "s1", status: "skipped" })], counts: { skipped: 1 } });
    assert.equal(
      root.querySelector("#hunter-board .hunter-board-results").textContent,
      "Only skipped jobs here. Choose Show skipped to see them.",
    );
  });
});

describe("one-click Skip and Reopen (R5-R10)", () => {
  it("gives List rows an Action column: Skip where allowed, Reopen on a shown skipped job, else nothing (R5)", async () => {
    const { root } = await mountHome({
      items: [
        app({ id: "d1", title: "Data Engineer", allowed_moves: SKIPPABLE }),
        app({ id: "q1", status: "queued", title: "Queued role", allowed_moves: [] }),
        app({ id: "s1", status: "skipped", title: "Old role", allowed_moves: ["queued"] }),
      ],
      counts: {},
    });
    const heads = [...root.querySelectorAll('#hunter-board [data-group="open"] thead th')].map((th) => th.textContent);
    assert.deepEqual(heads, ["Select", "Role", "Company", "Source", "Status", "Age", "Fit", "Action"]);
    const skip = quickOf(root, "d1");
    assert.equal(skip.textContent, "Skip");
    assert.equal(skip.getAttribute("aria-label"), "Skip Data Engineer");
    assert.ok(skip.closest("td.admin-cell-action"));
    const queuedCell = quickOf(root, "q1");
    assert.equal(queuedCell, null);
    const queuedRow = root.querySelector('#hunter-board tr[data-key="q1"] td.admin-cell-action');
    assert.equal(queuedRow.textContent, "", "no move allowed: an empty cell");

    click(chipOf(root));
    const reopen = quickOf(root, "s1");
    assert.equal(reopen.textContent, "Reopen");
    assert.equal(reopen.getAttribute("aria-label"), "Reopen Old role");
  });

  it('puts Skip on a Board card between its open button and "Move to", which stays as it was (R6)', async () => {
    const { root } = await mountHome({
      items: [
        app({ id: "d1", title: "Data Engineer", allowed_moves: SKIPPABLE }),
        app({ id: "s1", status: "skipped", title: "Old role", allowed_moves: ["queued"] }),
      ],
      counts: {},
    });
    await toBoard(root);
    const card = root.querySelector('[data-column="discovered"] .hunter-kanban-card');
    const parts = [...card.children].map((node) => node.className);
    assert.deepEqual(parts, ["hunter-tile-btn", "hunter-action-row", "hunter-form hunter-form--inline hunter-move"]);
    assert.equal(card.querySelector('[data-quick-id="d1"]').getAttribute("aria-label"), "Skip Data Engineer");
    assert.deepEqual(
      [...card.querySelector('select[name="to"]').options].map((option) => option.value),
      ["", ...SKIPPABLE],
      '"Move to" still lists every allowed move',
    );
    click(chipOf(root));
    assert.equal(quickOf(root, "s1").getAttribute("aria-label"), "Reopen Old role");
  });

  it("skips with no confirm, reloads without the job, and offers Undo in the slot (R7)", async () => {
    const d1 = app({ id: "d1", title: "Data Engineer", allowed_moves: SKIPPABLE });
    route("POST /api/hunter/applications/d1/move", moved(d1, "skipped"));
    route("POST /api/hunter/applications/d1/undo", ok({ application: d1, allowed_actions: [] }));
    const { root } = await mountHome([
      { items: [d1], counts: { discovered: 1 } },
      { items: [{ ...d1, status: "skipped", version: 4, allowed_moves: ["queued"] }], counts: { skipped: 1 } },
      { items: [d1], counts: { discovered: 1 } },
    ]);
    click(quickOf(root, "d1"));
    await settle();
    assert.equal(document.querySelector(".confirm-modal:not([hidden])"), null, "no confirm dialog");
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/d1/move")[0]), { to: "skipped", version: 3 });
    assert.equal(find("GET", "/api/hunter/applications").length, 2, "reloaded");
    assert.equal(root.querySelector('#hunter-board [data-application-id="d1"]'), null, "gone from the default view");
    assert.match(slotOf(root).textContent, /Skipped Data Engineer\./);

    click(byText(root, "#hunter-board .hunter-msg-slot button", "Undo"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/d1/undo")[0]), { version: 4 });
    assert.deepEqual(rowIds(root, "open"), ["d1"], "back after Undo");
  });

  it("reopens a shown skipped job to Queued with no confirm (R8)", async () => {
    const s1 = app({ id: "s1", status: "skipped", title: "Old role", allowed_moves: ["queued"] });
    route("POST /api/hunter/applications/s1/move", moved(s1, "queued"));
    const { root } = await mountHome([
      { items: [app({ id: "d1" }), s1], counts: {} },
      { items: [app({ id: "d1" }), { ...s1, status: "queued", version: 4, allowed_moves: [] }], counts: {} },
    ]);
    click(chipOf(root));
    click(quickOf(root, "s1"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/s1/move")[0]), { to: "queued", version: 3 });
    assert.match(slotOf(root).textContent, /Reopened Old role as Queued\./);
    assert.ok(byText(root, "#hunter-board .hunter-msg-slot button", "Undo"));
  });

  it("moves focus to the next job's button in the same list or column, else the card heading (R9)", async () => {
    const d1 = app({ id: "d1", title: "First", allowed_moves: SKIPPABLE });
    const d2 = app({ id: "d2", title: "Second", allowed_moves: SKIPPABLE });
    route("POST /api/hunter/applications/d1/move", moved(d1, "skipped"));
    route("POST /api/hunter/applications/d2/move", moved(d2, "skipped"));
    const skippedOf = (item) => ({ ...item, status: "skipped", version: 4, allowed_moves: ["queued"] });
    const { root } = await mountHome([
      { items: [d1, d2], counts: {} },
      { items: [skippedOf(d1), d2], counts: {} },
      { items: [skippedOf(d1), skippedOf(d2)], counts: {} },
    ]);
    click(quickOf(root, "d1"));
    await settle();
    assert.equal(document.activeElement, quickOf(root, "d2"), "the next job's Skip");
    click(quickOf(root, "d2"));
    await settle();
    assert.equal(
      document.activeElement,
      root.querySelector("#hunter-board .admin-card-title"),
      "none left: the heading",
    );
  });

  it("moves focus down a Board column the same way (R9)", async () => {
    const d1 = app({ id: "d1", title: "First", allowed_moves: SKIPPABLE });
    const d2 = app({ id: "d2", title: "Second", allowed_moves: SKIPPABLE });
    route("POST /api/hunter/applications/d1/move", moved(d1, "skipped"));
    const { root } = await mountHome([
      { items: [d1, d2], counts: {} },
      { items: [{ ...d1, status: "skipped", version: 4 }, d2], counts: {} },
    ]);
    await toBoard(root);
    click(quickOf(root, "d1"));
    await settle();
    assert.equal(document.activeElement, root.querySelector('[data-column="discovered"] [data-quick-id="d2"]'));
    assert.equal(root.querySelector("#hunter-board").dataset.layout, "board");
  });

  it("hands a lost role to onDenied, reloads on a 409, and keeps the button on any other failure (R10)", async () => {
    const d1 = app({ id: "d1", title: "Data Engineer", allowed_moves: SKIPPABLE });
    let denied = 0;
    route("POST /api/hunter/applications/d1/move", [fail(401), fail(409, "version_conflict"), fail(500)]);
    const { root } = await mountHome(
      { items: [d1], counts: {} },
      {
        onDenied: () => {
          denied += 1;
        },
      },
    );

    click(quickOf(root, "d1"));
    await settle();
    assert.equal(denied, 1);

    const loads = find("GET", "/api/hunter/applications").length;
    click(quickOf(root, "d1"));
    await settle();
    assert.equal(find("GET", "/api/hunter/applications").length, loads + 1, "a 409 reloads");
    assert.notEqual(slotOf(root).textContent.trim(), "", "and says why");

    const button = quickOf(root, "d1");
    click(button);
    await settle();
    assert.equal(find("GET", "/api/hunter/applications").length, loads + 1, "any other failure does not reload");
    assert.notEqual(slotOf(root).textContent.trim(), "");
    assert.equal(document.activeElement, button, "focus back on the button");
    assert.equal(denied, 1);
  });
});
