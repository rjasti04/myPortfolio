import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { useHunterDom, settle, ok, fail, bodyOf, route, container, click } from "./hunter-test-helpers.js";

/* R4, R6-R9 (.claude/specs/2026-10-30-hunter-queued-skip-batch.md):
   Queued jobs skippable, row checkboxes in List view, select all & indeterminate state,
   selection bar, and bulk skip execution. */

useHunterDom();

let createPipeline;
let createShare;
before(async () => {
  ({ createPipeline } = await import("../js/hunter/hunter-pipeline.js"));
  ({ createShare } = await import("../js/hunter/hunter-share.js"));
});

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
  allowed_moves: ["skipped", "tailoring"],
  ...overrides,
});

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

describe("Queued job skip and row checkboxes (R4, R6)", () => {
  it("renders Skip button on queued job row and card when allowed_moves includes skipped (R4)", async () => {
    const { root } = await mountHome({
      items: [
        app({ id: "q1", status: "queued", title: "Queued Backend Dev", allowed_moves: ["skipped", "tailoring"] }),
      ],
      counts: { queued: 1 },
    });

    const skipBtn = root.querySelector('#hunter-board [data-quick-id="q1"]');
    assert.ok(skipBtn, "Skip button exists on queued job");
    assert.equal(skipBtn.textContent, "Skip");
    assert.equal(skipBtn.getAttribute("aria-label"), "Skip Queued Backend Dev");

    // Switch to Kanban board
    click(root.querySelector('[data-view="board"]'));
    await settle();
    const cardSkip = root.querySelector('#hunter-board [data-quick-id="q1"]');
    assert.ok(cardSkip, "Skip button exists on board card");
    const moveSelect = root.querySelector("#hunter-board .hunter-kanban-card select");
    assert.ok(moveSelect, "Move to select exists");
    assert.ok(
      [...moveSelect.options].some((o) => o.value === "skipped"),
      "Move to contains skipped",
    );
  });

  it("renders row checkboxes for skippable jobs, and empty cell for non-skippable jobs (R6)", async () => {
    const { root } = await mountHome({
      items: [
        app({ id: "q1", status: "queued", title: "Job 1", allowed_moves: ["skipped"] }),
        app({ id: "t1", status: "tailoring", title: "Job 2", allowed_moves: [] }),
      ],
      counts: { queued: 1, tailoring: 1 },
    });

    const table = root.querySelector("#hunter-board table.hunter-app-table");
    assert.ok(table);

    // Header select checkbox
    const selectAll = table.querySelector("thead th input.hunter-select-all");
    assert.ok(selectAll, "Header Select All checkbox exists");
    assert.equal(selectAll.getAttribute("aria-label"), "Select all applications");
    assert.equal(table.querySelector("thead th").textContent, "Select");

    // Row 1 (skippable)
    const row1 = table.querySelector('tbody tr[data-key="q1"]');
    const cb1 = row1.querySelector("input.hunter-app-select");
    assert.ok(cb1, "Checkbox rendered for skippable application");
    assert.equal(cb1.dataset.id, "q1");
    assert.equal(cb1.getAttribute("aria-label"), "Select Job 1");

    // Row 2 (not skippable)
    const row2 = table.querySelector('tbody tr[data-key="t1"]');
    const cb2 = row2.querySelector("input.hunter-app-select");
    assert.equal(cb2, null, "No checkbox for non-skippable application");
    assert.equal(row2.children[0].textContent, "", "Empty cell rendered");
  });
});

describe("Checkbox selection & Select All logic (R7)", () => {
  it("Select All checks all skippable jobs, unchecking deselects all, partial selection sets indeterminate (R7)", async () => {
    const { root } = await mountHome({
      items: [
        app({ id: "q1", status: "queued", title: "Job 1", allowed_moves: ["skipped"] }),
        app({ id: "q2", status: "queued", title: "Job 2", allowed_moves: ["skipped"] }),
        app({ id: "t1", status: "tailoring", title: "Job 3", allowed_moves: [] }),
      ],
      counts: { queued: 2, tailoring: 1 },
    });

    const table = root.querySelector("#hunter-board table.hunter-app-table");
    const selectAll = table.querySelector("thead th input.hunter-select-all");
    const cb1 = table.querySelector('tbody tr[data-key="q1"] input.hunter-app-select');
    const cb2 = table.querySelector('tbody tr[data-key="q2"] input.hunter-app-select');

    assert.equal(selectAll.checked, false);
    assert.equal(selectAll.indeterminate, false);

    // Select job 1
    cb1.checked = true;
    cb1.dispatchEvent(new Event("change"));
    await settle();

    assert.equal(selectAll.checked, false);
    assert.equal(selectAll.indeterminate, true, "Header is indeterminate for partial selection");

    // Select job 2
    cb2.checked = true;
    cb2.dispatchEvent(new Event("change"));
    await settle();

    assert.equal(selectAll.checked, true, "Header is checked when all skippable are selected");
    assert.equal(selectAll.indeterminate, false);

    // Uncheck header Select All
    selectAll.checked = false;
    selectAll.dispatchEvent(new Event("change"));
    await settle();

    assert.equal(cb1.checked, false);
    assert.equal(cb2.checked, false);
    assert.equal(selectAll.checked, false);
    assert.equal(selectAll.indeterminate, false);

    // Check header Select All
    selectAll.checked = true;
    selectAll.dispatchEvent(new Event("change"));
    await settle();

    assert.equal(cb1.checked, true);
    assert.equal(cb2.checked, true);
    assert.equal(selectAll.checked, true);
    assert.equal(selectAll.indeterminate, false);
  });
});

describe("Bulk selection bar and bulk skip execution (R8, R9)", () => {
  it("shows selection bar when items selected, and Deselect all clears selection (R8, R9)", async () => {
    const { root } = await mountHome({
      items: [
        app({ id: "q1", status: "queued", title: "Job 1", allowed_moves: ["skipped"] }),
        app({ id: "q2", status: "queued", title: "Job 2", allowed_moves: ["skipped"] }),
      ],
      counts: { queued: 2 },
    });

    const openGroup = root.querySelector('#hunter-board [data-group="open"]');
    assert.equal(openGroup.querySelector(".hunter-selection-bar"), null, "No bar initially");

    const cb1 = root.querySelector('tbody tr[data-key="q1"] input.hunter-app-select');
    cb1.checked = true;
    cb1.dispatchEvent(new Event("change"));
    await settle();

    const bar = openGroup.querySelector(".hunter-selection-bar");
    assert.ok(bar, "Selection bar appears");
    assert.equal(bar.querySelector(".hunter-selection-count").textContent, "1 selected");
    const skipBtn = bar.querySelector(".hunter-bulk-skip");
    assert.ok(skipBtn, "Skip selected button present");
    const clearBtn = bar.querySelector(".hunter-bulk-clear");
    assert.ok(clearBtn, "Deselect all button present");

    // Deselect all
    click(clearBtn);
    await settle();

    assert.equal(openGroup.querySelector(".hunter-selection-bar"), null, "Bar removed");
    assert.equal(cb1.checked, false, "Checkbox unchecked");
  });

  it("executes bulk skip successfully, reloads, announces, and reports in slot (R9)", async () => {
    let bulkSkipCalledWith = null;
    route("POST /api/hunter/applications/bulk-skip", (req) => {
      bulkSkipCalledWith = bodyOf(req);
      return ok({ skipped_ids: ["q1", "q2"], count: 2 });
    });

    const page1 = {
      items: [
        app({ id: "q1", status: "queued", title: "Job 1", allowed_moves: ["skipped"] }),
        app({ id: "q2", status: "queued", title: "Job 2", allowed_moves: ["skipped"] }),
      ],
      counts: { queued: 2 },
    };
    const page2 = {
      items: [],
      counts: { queued: 0 },
    };

    const { root } = await mountHome([page1, page2]);

    const selectAll = root.querySelector("thead th input.hunter-select-all");
    selectAll.checked = true;
    selectAll.dispatchEvent(new Event("change"));
    await settle();

    const skipBtn = root.querySelector(".hunter-bulk-skip");
    assert.ok(skipBtn);
    click(skipBtn);
    await settle();

    assert.deepEqual(bulkSkipCalledWith, { application_ids: ["q1", "q2"] });
    assert.equal(document.getElementById("hunter-status").textContent, "Skipped 2 jobs.");
    const slot = root.querySelector('#hunter-board .hunter-msg-slot[role="status"]');
    assert.match(slot.textContent, /Skipped 2 jobs\./);
    assert.equal(root.querySelector(".hunter-selection-bar"), null, "Selection cleared");
  });

  it("handles bulk skip failure by displaying error and preserving selection (R9)", async () => {
    route("POST /api/hunter/applications/bulk-skip", fail(500, { message: "Server database failure" }));

    const { root } = await mountHome({
      items: [app({ id: "q1", status: "queued", title: "Job 1", allowed_moves: ["skipped"] })],
      counts: { queued: 1 },
    });

    const cb1 = root.querySelector('tbody tr[data-key="q1"] input.hunter-app-select');
    cb1.checked = true;
    cb1.dispatchEvent(new Event("change"));
    await settle();

    const skipBtn = root.querySelector(".hunter-bulk-skip");
    click(skipBtn);
    await settle();

    const slot = root.querySelector('#hunter-board .hunter-msg-slot[role="status"]');
    assert.match(slot.textContent, /Something went wrong/);
    assert.ok(root.querySelector(".hunter-selection-bar"), "Selection bar preserved");
    assert.equal(cb1.checked, true, "Checkbox still checked");
  });

  it("calls ctx.onDenied on 401/403 (R9)", async () => {
    route("POST /api/hunter/applications/bulk-skip", fail(401, { detail: "unauthorized" }));

    let deniedCalled = false;
    const { root } = await mountHome(
      {
        items: [app({ id: "q1", status: "queued", title: "Job 1", allowed_moves: ["skipped"] })],
        counts: { queued: 1 },
      },
      {
        onDenied: () => {
          deniedCalled = true;
        },
      },
    );

    const cb1 = root.querySelector('tbody tr[data-key="q1"] input.hunter-app-select');
    cb1.checked = true;
    cb1.dispatchEvent(new Event("change"));
    await settle();

    const skipBtn = root.querySelector(".hunter-bulk-skip");
    click(skipBtn);
    await settle();

    assert.equal(deniedCalled, true, "onDenied callback invoked");
  });
});
