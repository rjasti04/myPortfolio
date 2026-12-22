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
  submit,
  byText,
} from "./hunter-test-helpers.js";

/* R86 (.claude/specs/2026-10-03-hunter.md, Revision 3): Home's List / Board
   toggle, the eight-column board with its "Move to" select, and the CSV and
   XLSX downloads, driven against a stubbed fetch. */

useHunterDom();

let createPipeline;
let createShare;
let labels;
let board;
before(async () => {
  ({ createPipeline } = await import("../js/hunter/hunter-pipeline.js"));
  ({ createShare } = await import("../js/hunter/hunter-share.js"));
  labels = await import("../js/hunter/hunter-labels.js");
  board = await import("../js/hunter/hunter-board.js");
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
  version: 4,
  allowed_moves: [],
  ...overrides,
});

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

const toBoard = async (root) => {
  click(root.querySelector('[data-view="board"]'));
  await settle();
};

describe("List / Board toggle (R86)", () => {
  it("defaults to List, switches to Board with aria-pressed, and stores nothing", async () => {
    const { root } = await mountHome([app({ id: "a1" })], { queued: 1 });
    const list = root.querySelector('[data-view="list"]');
    const boardBtn = root.querySelector('[data-view="board"]');
    assert.equal(list.closest('[role="group"]').getAttribute("aria-label"), "Show the jobs as");
    assert.equal(list.getAttribute("aria-pressed"), "true");
    assert.equal(root.querySelector("#hunter-board").dataset.layout, "list");
    assert.ok(root.querySelector(".hunter-board-group"), "the grouped list");

    const before = { local: localStorage.length, session: sessionStorage.length };
    await toBoard(root);
    assert.equal(root.querySelector("#hunter-board").dataset.layout, "board");
    assert.equal(root.querySelector('[data-view="board"]').getAttribute("aria-pressed"), "true");
    assert.equal(document.activeElement, root.querySelector('[data-view="board"]'), "focus stays on the toggle");
    assert.equal(boardBtn.isConnected, false, "the card re-rendered");
    assert.deepEqual({ local: localStorage.length, session: sessionStorage.length }, before);
  });
});

describe("board columns (R86)", () => {
  it("maps every status to one of the eight columns, in order", () => {
    assert.deepEqual(
      labels.BOARD_COLUMNS.map((column) => column.title),
      ["Discovered", "To prepare", "Ready for review", "Applying", "Applied", "Responded", "Offer", "Closed"],
    );
    const ids = new Set(labels.BOARD_COLUMNS.map((column) => column.id));
    for (const status of Object.keys(labels.STATUSES)) {
      assert.ok(ids.has(labels.boardColumn(status)), status);
    }
    assert.equal(labels.boardColumn("scheduled"), "applying");
    assert.equal(labels.boardColumn("submit_uncertain"), "applying");
    assert.equal(labels.boardColumn("interviewing"), "responded");
    assert.equal(labels.boardColumn("filtered_out"), "closed");
  });

  it('shows each card with its title (else "Job at {host}"), a status chip and the age, counted from the server', async () => {
    const { root } = await mountHome(
      [
        app({ id: "a1", status: "scheduled", title: "Data Engineer" }),
        app({
          id: "a2",
          status: "ready_for_review",
          title: null,
          company: null,
          apply_url: "https://boards.greenhouse.io/acme/jobs/1",
        }),
        app({ id: "a3", status: "interviewing", title: "<img src=x onerror=alert(1)>" }),
      ],
      { scheduled: 1, ready_for_review: 4, interviewing: 1, responded: 2 },
    );
    await toBoard(root);
    const columns = [...root.querySelectorAll(".hunter-kanban [data-column]")];
    assert.deepEqual(
      columns.map((column) => column.querySelector(".hunter-column-title span").textContent),
      ["Discovered", "To prepare", "Ready for review", "Applying", "Applied", "Responded", "Offer", "Closed"],
    );
    const count = (id) => root.querySelector(`[data-column="${id}"] .hunter-count`).textContent;
    assert.equal(count("review"), "4");
    assert.equal(count("responded"), "3", "responded + interviewing");

    const scheduled = root.querySelector('[data-column="applying"] .hunter-kanban-card');
    assert.equal(scheduled.querySelector(".hunter-tile-title").textContent, "Data Engineer");
    assert.match(scheduled.textContent, /Scheduled/);
    assert.ok(scheduled.querySelector("time.hunter-tile-age"));
    assert.equal(
      root.querySelector('[data-column="review"] .hunter-tile-title').textContent,
      "Job at boards.greenhouse.io",
    );
    const markup = root.querySelector('[data-column="responded"] .hunter-tile-title');
    assert.equal(markup.textContent, "<img src=x onerror=alert(1)>");
    assert.equal(root.querySelector(".hunter-kanban img"), null, "text, never markup");
  });

  it('moves a card through a labelled "Move to" select filled from allowed_moves, then reloads', async () => {
    route("POST /api/hunter/applications/a1/move", ok({}));
    const { root } = await mountHome(
      [app({ id: "a1", status: "submitted", allowed_moves: ["responded", "interviewing", "rejected"] })],
      { submitted: 1 },
    );
    await toBoard(root);
    const card = root.querySelector('[data-column="applied"] .hunter-kanban-card');
    const choice = card.querySelector('select[name="to"]');
    assert.equal(document.querySelector(`label[for="${choice.id}"]`).textContent, "Move to");
    assert.deepEqual(
      [...choice.options].map((option) => option.textContent),
      ["Choose a status", "Responded", "Interviewing", "Rejected"],
    );
    assert.equal(find("POST", "/api/hunter/applications/a1/move").length, 0, "choosing alone sends nothing");

    submit(card.querySelector("form"));
    assert.equal(choice.getAttribute("aria-invalid"), "true");
    assert.match(card.querySelector('[role="alert"]').textContent, /Choose a status/);

    const loads = find("GET", "/api/hunter/applications").length;
    choice.value = "interviewing";
    submit(card.querySelector("form"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/a1/move")[0]), { to: "interviewing", version: 4 });
    assert.equal(find("GET", "/api/hunter/applications").length, loads + 1, "reloaded");
    assert.match(document.getElementById("hunter-status").textContent, /Moved Role to Interviewing/);
    assert.equal(root.querySelector("#hunter-board").dataset.layout, "board", "the view survives the reload");
  });

  it("confirms a closing move, sends nothing on cancel, and offers no select without allowed_moves", async () => {
    route("POST /api/hunter/applications/a1/move", fail(409, "move_not_allowed"));
    const { root } = await mountHome([
      app({ id: "a1", status: "ready_for_review", allowed_moves: ["skipped", "queued"] }),
      app({ id: "a2", status: "submitting", allowed_moves: [] }),
    ]);
    await toBoard(root);
    assert.equal(root.querySelector('[data-column="applying"] select'), null);
    const card = root.querySelector('[data-column="review"] .hunter-kanban-card');
    card.querySelector("select").value = "skipped";
    submit(card.querySelector("form"));
    assert.match(document.querySelector(".confirm-modal").textContent, /Move to Skipped\?/);
    click(document.querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("POST", "/api/hunter/applications/a1/move").length, 0);

    card.querySelector("select").value = "queued";
    submit(card.querySelector("form"));
    await settle();
    assert.match(card.querySelector('[role="alert"]').textContent, /That move is not available/);
  });
});

describe("export (R83, R86)", () => {
  function stubDownloads() {
    const saved = [];
    const revoked = [];
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    URL.createObjectURL = (blob) => {
      saved.push({ blob });
      return "blob:hunter-test";
    };
    URL.revokeObjectURL = (url) => revoked.push(url);
    const click = window.HTMLAnchorElement.prototype.click;
    window.HTMLAnchorElement.prototype.click = function capture() {
      saved[saved.length - 1].name = this.download;
      saved[saved.length - 1].inDocument = this.isConnected;
    };
    return {
      saved,
      revoked,
      restore() {
        URL.createObjectURL = create;
        URL.revokeObjectURL = revoke;
        window.HTMLAnchorElement.prototype.click = click;
      },
    };
  }

  const fileResponse = (headers) => ({
    ok: true,
    status: 200,
    headers: { get: (name) => headers[name] ?? null },
    blob: async () => new Blob(["a,b"]),
    json: async () => ({}),
  });

  it("downloads the CSV under the server's filename and revokes the URL", async () => {
    const stub = stubDownloads();
    try {
      route(
        "GET /api/hunter/applications/export",
        fileResponse({ "Content-Disposition": 'attachment; filename="hunter-applications-20261007.csv"' }),
      );
      const { root } = await mountHome([app({ id: "a1" })]);
      click(byText(root, "button", "Download CSV"));
      await settle();
      await new Promise((resolve) => setTimeout(resolve, 5));
      const call = find("GET", "/api/hunter/applications/export")[0];
      assert.equal(call.url.searchParams.get("format"), "csv");
      assert.equal(call.init.headers?.Authorization ?? call.init.headers?.get?.("Authorization"), "Bearer staff-token");
      assert.equal(stub.saved[0].name, "hunter-applications-20261007.csv");
      assert.equal(stub.saved[0].inDocument, true, "through a temporary <a download>");
      assert.equal(document.querySelector("a[download]"), null, "the link is gone");
      assert.deepEqual(stub.revoked, ["blob:hunter-test"]);
      assert.match(
        document.getElementById("hunter-status").textContent,
        /Downloaded hunter-applications-20261007\.csv/,
      );
    } finally {
      stub.restore();
    }
  });

  it("builds the XLSX name when the header is missing, and says when the export was cut", async () => {
    const stub = stubDownloads();
    try {
      route("GET /api/hunter/applications/export", fileResponse({ "X-Hunter-Truncated": "true" }));
      const { root } = await mountHome([app({ id: "a1" })]);
      click(byText(root, "button", "Download XLSX"));
      await settle();
      assert.equal(find("GET", "/api/hunter/applications/export")[0].url.searchParams.get("format"), "xlsx");
      assert.match(stub.saved[0].name, /^hunter-applications-\d{8}\.xlsx$/);
      assert.match(document.getElementById("hunter-status").textContent, /Export cut at 5,000 rows/);
      const note = root.querySelector(".hunter-export .hunter-msg");
      assert.match(note.textContent, /5,000 rows/);
      assert.equal(note.getAttribute("role"), null, "a warning never alerts");
    } finally {
      stub.restore();
    }
  });

  it("says the 429 export_limit inline", async () => {
    route("GET /api/hunter/applications/export", fail(429, "export_limit"));
    const { root } = await mountHome([app({ id: "a1" })]);
    click(byText(root, "button", "Download CSV"));
    await settle();
    assert.match(root.querySelector('.hunter-export [role="alert"]').textContent, /Too many downloads this hour/);
  });

  it("reads filename* and strips path parts from a Content-Disposition", () => {
    assert.equal(board.filenameFrom("attachment; filename*=UTF-8''report%20one.csv"), "report one.csv");
    assert.equal(board.filenameFrom('attachment; filename="../../etc/passwd"'), "passwd");
    assert.equal(board.filenameFrom(null), null);
    assert.equal(board.fallbackFilename("csv", new Date("2026-10-07T23:00:00Z")), "hunter-applications-20261007.csv");
  });
});

describe("fit on the board cards (R17)", () => {
  it('shows "Fit N/100" on a card with a score, and nothing without one', async () => {
    const { root } = await mountHome([
      { id: "f1", status: "queued", title: "Scored", company: "A", fit_score: 82, version: 1, allowed_moves: [] },
      { id: "f2", status: "queued", title: "Unscored", company: "B", fit_score: null, version: 1, allowed_moves: [] },
    ]);
    click(root.querySelector('[data-view="board"]'));
    const scored = root.querySelector('.hunter-kanban-card .hunter-tile-btn[data-application-id="f1"]');
    const fit = scored.querySelector(".hunter-fit");
    assert.equal(fit.querySelector('[aria-hidden="true"]').textContent, "Fit 82/100");
    assert.ok(fit.classList.contains("admin-badge--ok"));
    assert.equal(root.querySelector('.hunter-tile-btn[data-application-id="f2"] .hunter-fit'), null);
  });
});

/* R4-R6 (.claude/specs/2026-10-27-hunter-job-source-attribution.md): where
   each job came from, on the board card and in the list table. */
describe("job source attribution (R4-R6)", () => {
  const sourced = () => [
    app({
      id: "s1",
      status: "queued",
      title: "Alerted",
      source: "mail_alert",
      source_kind: "job_alert",
      target: "linkedin",
    }),
    app({ id: "s2", status: "queued", title: "Bare", source: null, source_kind: null, target: null }),
  ];

  it('sourceLabel() prefers the via, then the source, else ""', () => {
    assert.equal(labels.sourceLabel({ source: "link", source_kind: "paste" }), "Pasted link");
    assert.equal(labels.sourceLabel({ source: "board", source_kind: null }), "Job board");
    assert.equal(labels.sourceLabel({ source: null, source_kind: null }), "");
    assert.equal(labels.sourceLabel(null), "");
    assert.equal(labels.sourceLabel({ source_kind: "brand_new_via" }), "Brand new via", "an unknown code humanizes");
  });

  it("provenanceLabel() joins the via and the vendor, dropping an empty part", () => {
    assert.equal(
      labels.provenanceLabel({ source: "mail_alert", source_kind: "job_alert", target: "linkedin" }),
      "Job alert email · LinkedIn",
    );
    assert.equal(labels.provenanceLabel({ source: "search", target: null }), "Saved search");
    assert.equal(labels.provenanceLabel({ target: "greenhouse" }), "Greenhouse");
    assert.equal(labels.provenanceLabel({}), "");
  });

  it('shows "{via} · {vendor}" on a card, and no source line when all three are missing', async () => {
    const { root } = await mountHome(sourced(), { queued: 2 });
    await toBoard(root);
    const line = root.querySelector('.hunter-tile-btn[data-application-id="s1"] .hunter-tile-source');
    assert.ok(line.classList.contains("hunter-tile-meta"));
    assert.equal(line.textContent, "Job alert email · LinkedIn");
    assert.equal(root.querySelector('.hunter-tile-btn[data-application-id="s2"] .hunter-tile-source'), null);
  });

  it('puts a Source column right after Company in the list, with the same text or "—"', async () => {
    const { root } = await mountHome(sourced(), { queued: 2 });
    const table = root.querySelector("#hunter-board table");
    const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent);
    assert.equal(heads.indexOf("Source"), heads.indexOf("Company") + 1);
    const at = heads.indexOf("Source");
    const cellOf = (id) => table.querySelector(`tbody tr[data-key="${id}"]`).children[at];
    assert.equal(cellOf("s1").textContent, "Job alert email · LinkedIn");
    assert.equal(cellOf("s1").dataset.label, "Source");
    assert.equal(cellOf("s2").textContent, "—");
  });
});

/* R21, R22 (.claude/specs/2026-10-28-hunter-employer-match.md): where the
   employer match took a job, on the card and in the list's Source cell. */
describe("employer match attribution (R21, R22)", () => {
  const matched = () => [
    // Moved from LinkedIn onto the employer's Greenhouse posting.
    app({
      id: "m1",
      title: "Moved",
      source: "board",
      source_kind: "employer_match",
      target: "greenhouse",
      found_on: "linkedin",
      employer_match_state: null,
    }),
    // A late LinkedIn job the match found on the employer's Lever board.
    app({
      id: "m2",
      title: "Late",
      source: "mail_alert",
      source_kind: "job_alert",
      target: "linkedin",
      employer_target: "lever",
      employer_match_state: "late",
    }),
    app({
      id: "m3",
      title: "Plain",
      source: "link",
      source_kind: "paste",
      target: "linkedin",
      employer_match_state: "no_match",
    }),
  ];

  it('employerLabel() reads found_on → target, else target → employer_target, else ""', () => {
    assert.equal(
      labels.employerLabel({ target: "greenhouse", found_on: "linkedin" }),
      "LinkedIn → Greenhouse (employer site)",
    );
    assert.equal(
      labels.employerLabel({ target: "linkedin", employer_target: "ashby" }),
      "LinkedIn → Ashby (employer site)",
    );
    assert.equal(
      labels.employerLabel({ target: "greenhouse", found_on: "indeed", employer_target: "lever" }),
      "Indeed → Greenhouse (employer site)",
      "found_on wins",
    );
    assert.equal(labels.employerLabel({ target: "linkedin", employer_match_state: "no_match" }), "");
    assert.equal(labels.employerLabel({ found_on: "linkedin", target: null }), "");
    assert.equal(labels.employerLabel(null), "");
  });

  it("pins the words of the two new maps", () => {
    assert.equal(labels.EMPLOYER_MATCH_STATES.late, "Also on the employer's site");
    assert.equal(labels.EMPLOYER_MATCH_STATES.unchecked, "Not checked yet");
    assert.equal(Object.keys(labels.EMPLOYER_MATCH_STATES).length, 7);
    assert.equal(labels.BOARD_ORIGINS.harvested, "From a job you saw");
    assert.equal(Object.keys(labels.BOARD_ORIGINS).length, 6);
  });

  it("adds the employer line to a card after the source line, and none when there is no move", async () => {
    const { root } = await mountHome(matched(), { queued: 3 });
    await toBoard(root);
    const card = (id) => root.querySelector(`.hunter-tile-btn[data-application-id="${id}"]`);
    const moved = card("m1").querySelector(".hunter-tile-employer");
    assert.ok(moved.classList.contains("hunter-tile-meta"));
    assert.equal(moved.textContent, "LinkedIn → Greenhouse (employer site)");
    assert.equal(moved.previousElementSibling, card("m1").querySelector(".hunter-tile-source"));
    assert.equal(card("m2").querySelector(".hunter-tile-employer").textContent, "LinkedIn → Lever (employer site)");
    assert.equal(card("m3").querySelector(".hunter-tile-employer"), null);
  });

  it("puts the employer line in the Source cell after the source, keeping the plain text otherwise", async () => {
    const { root } = await mountHome(matched(), { queued: 3 });
    const table = root.querySelector("#hunter-board table");
    const at = [...table.querySelectorAll("thead th")].map((th) => th.textContent).indexOf("Source");
    const cellOf = (id) => table.querySelector(`tbody tr[data-key="${id}"]`).children[at];
    const parts = [...cellOf("m1").querySelector(".hunter-source-cell").children].map((node) => node.textContent);
    assert.deepEqual(parts, ["Found on the employer's site · Greenhouse", "LinkedIn → Greenhouse (employer site)"]);
    assert.equal(cellOf("m3").textContent, "Pasted link · LinkedIn");
    assert.equal(cellOf("m3").querySelector(".hunter-tile-employer"), null);
  });
});

/* R13, R14 (.claude/specs/2026-10-22-hunter-board-corrections.md): the
   un-apply confirm, and the Undo slot above the columns after a board move. */
describe("corrections and undo on the board (R13, R14)", () => {
  const moveAnswer = (overrides = {}) => ({
    application: app({ id: "a1", status: "interviewing", title: "Role", version: 5 }),
    allowed_actions: ["outcome", "undo"],
    ...overrides,
  });
  const slotOf = (root) => root.querySelector('#hunter-board .hunter-msg-slot[role="status"]');

  async function moveOnBoard(root, to) {
    await toBoard(root);
    const card = root.querySelector(".hunter-kanban-card");
    card.querySelector('select[name="to"]').value = to;
    submit(card.querySelector("form"));
    await settle();
    await settle();
  }

  it("confirms an un-apply with what it removes, sends nothing on cancel, and moves on confirm", async () => {
    route("POST /api/hunter/applications/a1/move", ok({}));
    const { root } = await mountHome([
      app({ id: "a1", status: "submitted", allowed_moves: ["responded", "awaiting_submission"] }),
    ]);
    await toBoard(root);
    const card = root.querySelector('[data-column="applied"] .hunter-kanban-card');
    assert.ok([...card.querySelectorAll("option")].some((option) => option.value === "awaiting_submission"));
    card.querySelector("select").value = "awaiting_submission";
    submit(card.querySelector("form"));
    const modal = document.querySelector(".confirm-modal");
    assert.match(modal.textContent, /Move back to Applying\?/);
    assert.match(modal.textContent, /removes the record that you applied and the saved copy of the answers/);
    assert.match(modal.textContent, /The tailored resume stays/);
    assert.match(document.querySelector(".confirm-modal-confirm").textContent, /Move back/);
    click(document.querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("POST", "/api/hunter/applications/a1/move").length, 0);

    submit(card.querySelector("form"));
    click(document.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/a1/move")[0]), {
      to: "awaiting_submission",
      version: 4,
    });
  });

  it("does not confirm a plain correction between post-submission statuses", async () => {
    route("POST /api/hunter/applications/a1/move", ok({}));
    const { root } = await mountHome([app({ id: "a1", status: "offer", allowed_moves: ["interviewing", "rejected"] })]);
    await moveOnBoard(root, "interviewing");
    assert.equal(document.querySelector(".confirm-modal.active"), null);
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/a1/move")[0]), { to: "interviewing", version: 4 });
  });

  it('shows "Moved ..." with Undo above the columns, and Undo posts the new version, reloads and says so', async () => {
    route("POST /api/hunter/applications/a1/move", ok(moveAnswer()));
    route("POST /api/hunter/applications/a1/undo", ok(moveAnswer({ allowed_actions: ["outcome"] })));
    const { root } = await mountHome([app({ id: "a1", status: "offer", allowed_moves: ["interviewing"] })]);
    const empty = slotOf(root);
    assert.equal(empty.textContent, "", "the slot is there, empty, before any move");
    await moveOnBoard(root, "interviewing");

    const slot = slotOf(root);
    assert.equal(slot, empty, "one slot, kept across the reload");
    const columns = root.querySelector(".hunter-board-columns");
    assert.ok(slot.compareDocumentPosition(columns) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, "above the columns");
    assert.match(slot.textContent, /Moved Role to Interviewing\./);
    const undo = slot.querySelector("button");
    assert.equal(undo.getAttribute("aria-label"), "Undo: move Role back");
    assert.equal(undo.textContent.trim(), "Undo");

    const loads = find("GET", "/api/hunter/applications").length;
    click(undo);
    await settle();
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/a1/undo")[0]), { version: 5 });
    assert.equal(find("GET", "/api/hunter/applications").length, loads + 1, "reloaded");
    assert.equal(document.getElementById("hunter-status").textContent, "Move undone.");
    assert.equal(slotOf(root).textContent, "", "the slot is emptied");
  });

  it("offers no Undo when the move's answer does not", async () => {
    route("POST /api/hunter/applications/a1/move", ok(moveAnswer({ allowed_actions: ["outcome"] })));
    const { root } = await mountHome([app({ id: "a1", status: "offer", allowed_moves: ["interviewing"] })]);
    await moveOnBoard(root, "interviewing");
    assert.equal(slotOf(root).textContent, "");
    assert.match(document.getElementById("hunter-status").textContent, /Moved Role to Interviewing/);
  });

  it("says a 409 from Undo in the same slot, as text, and the next load empties it", async () => {
    route(
      "POST /api/hunter/applications/a1/move",
      ok(moveAnswer({ application: app({ id: "a1", title: "<b>x</b>", version: 5 }) })),
    );
    route("POST /api/hunter/applications/a1/undo", fail(409, "undo_not_available"));
    const { root, pipeline } = await mountHome([
      app({ id: "a1", status: "offer", title: "<b>x</b>", allowed_moves: ["interviewing"] }),
    ]);
    await moveOnBoard(root, "interviewing");
    assert.equal(slotOf(root).querySelector("button").getAttribute("aria-label"), "Undo: move <b>x</b> back");
    assert.equal(slotOf(root).querySelector("b"), null, "text, never markup");

    click(slotOf(root).querySelector("button"));
    await settle();
    await settle();
    const slot = slotOf(root);
    assert.match(slot.textContent, /can no longer be undone/);
    assert.equal(slot.querySelector("button"), null, "Undo is gone");
    assert.equal(slot.querySelector('[role="alert"]'), null, "the slot is the live region");

    await pipeline.load();
    assert.equal(slotOf(root).textContent, "");
  });

  it("keeps Undo after a network failure, and hands a lost role to onDenied", async () => {
    let denied = 0;
    route("POST /api/hunter/applications/a1/move", ok(moveAnswer()));
    route("POST /api/hunter/applications/a1/undo", [{ ok: false, status: 503, json: async () => ({}) }, fail(401)]);
    const { root } = await mountHome(
      [app({ id: "a1", status: "offer", allowed_moves: ["interviewing"] })],
      {},
      { onDenied: () => (denied += 1) },
    );
    await moveOnBoard(root, "interviewing");
    click(slotOf(root).querySelector("button"));
    await settle();
    assert.ok(slotOf(root).querySelector(".hunter-msg--error"));
    const again = slotOf(root).querySelector("button");
    assert.equal(again.getAttribute("aria-label"), "Undo: move Role back");
    click(again);
    await settle();
    assert.equal(denied, 1);
  });

  it("paginates kanban column cards when exceeding column limit", async () => {
    const items = Array.from({ length: 7 }, (_, i) =>
      app({ id: `c-${i}`, status: "ready_for_review", title: `Review ${i + 1}` }),
    );
    const { root } = await mountHome(items, { ready_for_review: 7 });
    await toBoard(root);

    const col = root.querySelector('[data-column="review"]');
    assert.ok(col);
    let cards = col.querySelectorAll(".hunter-kanban-card");
    assert.equal(cards.length, 5);

    const pager = col.querySelector(".admin-pager--compact");
    assert.ok(pager);
    assert.match(pager.querySelector(".admin-pager-range").textContent, /1–5 of 7/);

    const nextBtn = pager.querySelector('button[aria-label*="Next"]');
    assert.ok(nextBtn);
    click(nextBtn);

    const updatedCol = root.querySelector('[data-column="review"]');
    cards = updatedCol.querySelectorAll(".hunter-kanban-card");
    assert.equal(cards.length, 2);
    assert.match(updatedCol.querySelector(".admin-pager-range").textContent, /6–7 of 7/);
  });
});
