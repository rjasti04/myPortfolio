import { describe, it, before } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  useHunterDom,
  settle,
  ok,
  fail,
  find,
  route,
  container,
  click,
  byText,
  DETAIL,
} from "./hunter-test-helpers.js";

/* R33 and R34 (.claude/specs/2026-10-03-hunter.md, Revision 2): the Home tab.
   The "Get set up" checklist from /setup, "Your next steps", the mail
   suggestions, the grouped status board and adding a job, driven against a
   stubbed fetch. Shared setup is in hunter-test-helpers.js. */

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
  status_changed_at: null,
  ghosted: false,
  version: 1,
  ...overrides,
});

const SETUP = (overrides = {}) => ({
  profile_ready: false,
  profile_missing: ["legal_first_name", "phone_e164"],
  active_resume: null,
  resumes: 2,
  core_answers: { answered: 5, total: 13, missing: ["work_auth_us"] },
  mail: { connected: false, state: null, provider: null },
  applications: 0,
  complete: false,
  ...overrides,
});

/** The Home tab with its intake card, as hunter.js wires it. */
function mountHome(ctxOverrides = {}) {
  const root = container();
  const ctx = { ...ctxOverrides };
  let pipeline = null;
  ctx.share = createShare({ openReview: (id) => pipeline.openReview(id), onLinked: () => pipeline.load() });
  ctx.share.admit();
  pipeline = createPipeline(root, ctx);
  return { root, ctx, pipeline };
}

const confirmModal = () => document.querySelector(".confirm-modal");

describe("Get set up (R33)", () => {
  it("renders the five items in order from /setup, each with a text state", async () => {
    route("GET /api/hunter/setup", ok(SETUP()));
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const checklist = root.querySelector("#hunter-setup");
    assert.ok(checklist, "the checklist shows until complete");
    assert.match(checklist.textContent, /Get set up/);
    const items = [...checklist.querySelectorAll(".hunter-setup-item")];
    assert.deepEqual(
      items.map((item) => item.dataset.item),
      ["resume", "profile", "answers", "mail", "job"],
    );
    assert.match(items[0].textContent, /Choose a default resume/);
    assert.match(items[1].textContent, /legal first name, phone/);
    assert.match(items[2].textContent, /5 of 13 answered/, "the total is the server's, not a local 14");
    assert.match(items[3].textContent, /Email \(optional\)/);
    assert.match(items[4].textContent, /First job/);
    for (const item of items) assert.match(item.textContent, /Done|To do/, "state is in words, not colour alone");
    assert.match(checklist.textContent, /0 of 5 done/);
  });

  it("shows the default resume by name when one is set", async () => {
    route(
      "GET /api/hunter/setup",
      ok(SETUP({ active_resume: { id: "d1", name: "Data resume" }, profile_ready: true, profile_missing: [] })),
    );
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const resume = root.querySelector('.hunter-setup-item[data-item="resume"]');
    assert.match(resume.textContent, /Data resume/);
    assert.ok(resume.classList.contains("is-done"));
    assert.match(root.querySelector("#hunter-setup").textContent, /2 of 5 done/);
  });

  it("opens each item's tab, and the first-job item focuses the link field", async () => {
    route("GET /api/hunter/setup", ok(SETUP()));
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const opened = [];
    const { root, pipeline } = mountHome({ openTab: (tab) => opened.push(tab) });
    await pipeline.load();
    for (const key of ["resume", "profile", "answers", "mail"]) {
      click(root.querySelector(`.hunter-setup-item[data-item="${key}"] button`));
    }
    assert.deepEqual(opened, ["resumes", "profile", "answers", "mail"]);
    click(root.querySelector('.hunter-setup-item[data-item="job"] button'));
    assert.equal(document.activeElement, root.querySelector('.hunter-intake input[name="url"]'));
  });

  it("hides when the server says setup is complete", async () => {
    route("GET /api/hunter/setup", ok(SETUP({ complete: true })));
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    assert.equal(root.querySelector("#hunter-setup"), null);
  });

  it("hides silently on a 404 from /setup, without a re-gate", async () => {
    route("GET /api/hunter/applications", ok({ items: [app({ id: "a1" })], counts: { queued: 1 } }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    let denied = 0;
    const { root, pipeline } = mountHome({
      onDenied: () => {
        denied += 1;
      },
    });
    assert.equal(await pipeline.load(), true);
    assert.equal(find("GET", "/api/hunter/setup").length, 1);
    assert.equal(root.querySelector("#hunter-setup"), null);
    assert.equal(root.querySelector('[role="alert"]'), null, "no error is shown for it");
    assert.equal(denied, 0);
    assert.ok(root.querySelector("#hunter-board"));
  });
});

describe("Your next steps (R34)", () => {
  it("lists the four waiting statuses, most urgent first, each with its action", async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [
          app({ id: "q", status: "queued", title: "Queued role" }),
          app({ id: "s", status: "submitted", title: "Sent role" }),
          app({ id: "w", status: "awaiting_submission", title: "Apply role" }),
          app({ id: "r", status: "ready_for_review", title: "Review role" }),
          app({
            id: "n",
            status: "needs_input",
            block_reason: "jd_text_required",
            title: null,
            company: null,
            apply_url: "https://boards.greenhouse.io/acme/jobs/1",
          }),
        ],
        counts: {},
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const steps = root.querySelector("#hunter-needs-input");
    const rows = [...steps.querySelectorAll(".hunter-next-step")];
    assert.deepEqual(
      rows.map((row) => row.dataset.status),
      ["needs_input", "ready_for_review", "awaiting_submission", "queued"],
    );
    assert.match(rows[0].textContent, /Job at boards\.greenhouse\.io/);
    assert.match(rows[0].textContent, /Paste the job description/);
    assert.match(rows[0].textContent, /Needs your input/);
    assert.match(rows[1].textContent, /Review role · Co/);
    assert.match(rows[3].textContent, /Tailor your resume for this job/);
    assert.doesNotMatch(steps.textContent, /Sent role/);
  });

  it("shows Auto-fill details button when needs_input exists and triggers enrich endpoint", async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [
          app({
            id: "n",
            status: "needs_input",
            block_reason: "jd_text_required",
            title: "LinkedIn Job",
            company: "Corp",
          }),
        ],
        counts: { needs_input: 1 },
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    route(
      "POST /api/hunter/enrich",
      ok({ processed: 1, enriched: 1, failed: 0, message: "Enriched 1 application(s)." }),
    );

    const { root, pipeline } = mountHome();
    await pipeline.load();

    const enrichBtn = root.querySelector("#hunter-enrich-all-btn");
    assert.ok(enrichBtn);
    assert.match(enrichBtn.textContent, /Auto-fill details/);

    click(enrichBtn);
    await settle();

    assert.equal(find("POST", "/api/hunter/enrich").length, 1);
    assert.equal(find("GET", "/api/hunter/applications").length, 2, "the pipeline reloads after auto-fill");
  });

  it('says "You\'re all caught up." in one line when nothing waits and no suggestion is pending (R18)', async () => {
    route("GET /api/hunter/applications", ok({ items: [app({ status: "submitted" })], counts: { submitted: 1 } }));
    route("GET /api/hunter/suggestions", ok({ items: [{ id: "old", status: "approved" }] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const inbox = root.querySelector(".hunter-inboxes");
    assert.equal(inbox.children.length, 1);
    assert.equal(inbox.querySelector("#hunter-caught-up").textContent, "You're all caught up.");
    assert.equal(root.querySelector("#hunter-needs-input"), null);
    assert.equal(root.querySelector("#hunter-suggestions"), null);
  });

  it("keeps both cards when suggestions failed, so the error shows (R18)", async () => {
    route("GET /api/hunter/applications", ok({ items: [app({ status: "submitted" })], counts: { submitted: 1 } }));
    route("GET /api/hunter/suggestions", fail(500));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    assert.equal(root.querySelector("#hunter-caught-up"), null);
    assert.match(root.querySelector("#hunter-needs-input").textContent, /Nothing needs you right now/);
    assert.ok(root.querySelector('#hunter-suggestions [role="alert"]'));
  });
});

describe("mail suggestions (R34)", () => {
  const SUGGESTIONS = [
    {
      id: "s1",
      application_id: "a2",
      title: "Role B",
      company: "B",
      source: "mail",
      from_state: "submitted",
      to_state: "interviewing",
      confidence: "0.9",
      rule_id: "r1",
      status: "pending",
      created_at: null,
      decided_at: null,
    },
    {
      id: "s2",
      application_id: "a1",
      title: "Role A",
      company: "A",
      source: "mail",
      from_state: "submitted",
      to_state: "rejected",
      confidence: null,
      rule_id: "r2",
      status: "pending",
      created_at: null,
      decided_at: null,
    },
    {
      id: "s3",
      application_id: "a3",
      title: "Role C",
      company: "C",
      source: "mail",
      from_state: "awaiting_submission",
      to_state: "submitted",
      confidence: "0.8",
      rule_id: "r3",
      status: "pending",
      created_at: null,
      decided_at: null,
    },
  ];

  it('reads "Mark as {status}", and marking as Interviewing reloads the board', async () => {
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: SUGGESTIONS }));
    route("POST /api/hunter/suggestions/s1/approve", ok({}));
    route("POST /api/hunter/suggestions/s2/decline", ok({}));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const suggestions = root.querySelector("#hunter-suggestions");
    assert.match(suggestions.textContent, /Submitted → Interviewing/);
    assert.match(suggestions.textContent, /90% sure/);
    const mark = suggestions.querySelector('[aria-label="Mark Role B as Interviewing"]');
    assert.match(mark.textContent, /Mark as Interviewing/);
    click(mark);
    await settle();
    assert.equal(confirmModal()?.classList.contains("active") ?? false, false, "Interviewing does not confirm");
    assert.equal(find("POST", "/api/hunter/suggestions/s1/approve").length, 1);
    assert.equal(find("GET", "/api/hunter/applications").length, 2, "the board reloads");

    click(root.querySelector('#hunter-suggestions [aria-label="Dismiss suggestion for Role A"]'));
    await settle();
    assert.equal(find("POST", "/api/hunter/suggestions/s2/decline").length, 1);
  });

  it("confirms before marking as rejected, and a cancel sends nothing", async () => {
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: SUGGESTIONS }));
    route("POST /api/hunter/suggestions/s2/approve", ok({}));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    click(root.querySelector('[aria-label="Mark Role A as Rejected"]'));
    await settle();
    assert.ok(confirmModal().classList.contains("active"));
    assert.match(confirmModal().querySelector(".confirm-modal-title").textContent, /Role A as rejected/);
    assert.ok(confirmModal().querySelector(".confirm-modal-confirm").classList.contains("is-destructive"));
    click(confirmModal().querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("POST", "/api/hunter/suggestions/s2/approve").length, 0);
  });

  it("confirms marking as applied without the destructive style", async () => {
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: SUGGESTIONS }));
    route("POST /api/hunter/suggestions/s3/approve", ok({}));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    click(root.querySelector('[aria-label="Mark Role C as Submitted"]'));
    await settle();
    const modal = confirmModal();
    assert.equal(modal.querySelector(".confirm-modal-title").textContent, "Mark as applied?");
    assert.equal(
      modal.querySelector(".confirm-modal-body").textContent,
      "This records the application as sent and keeps its resume as the record.",
    );
    assert.equal(modal.querySelector(".confirm-modal-confirm").classList.contains("is-destructive"), false);
    click(modal.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(find("POST", "/api/hunter/suggestions/s3/approve").length, 1);
  });

  it("shows an already-decided suggestion inline and reloads", async () => {
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: SUGGESTIONS }));
    route("POST /api/hunter/suggestions/s1/approve", fail(409, "suggestion_decided"));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    click(root.querySelector('[aria-label="Mark Role B as Interviewing"]'));
    await settle();
    assert.equal(find("GET", "/api/hunter/suggestions").length, 2, "the inbox reloads");
    const alert = root.querySelector('#hunter-suggestions [role="alert"]');
    assert.match(alert.textContent, /already decided/);
  });
});

describe("status board (R34)", () => {
  it("lists open applications in one table and folds Closed in a <details> with a chevron (R16, R17)", async () => {
    const changed = new Date(Date.now() - 3 * 86_400_000 - 60_000).toISOString();
    route(
      "GET /api/hunter/applications",
      ok({
        items: [
          app({ id: "a1", status: "ready_for_review", title: "Role A", company: "A", fit_score: 70 }),
          app({
            id: "a2",
            status: "interviewing",
            title: "Role B",
            company: "B <b>Co</b>",
            status_changed_at: changed,
          }),
          app({
            id: "a3",
            status: "rejected",
            title: null,
            company: "Gamma",
            apply_url: "https://boards.greenhouse.io/gamma/jobs/9",
          }),
        ],
        counts: { ready_for_review: 1, interviewing: 2, offer: 1, rejected: 4 },
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    assert.equal(root.querySelector("#hunter-board .admin-card-meta").textContent, "8 tracked");
    const tables = [...root.querySelectorAll("#hunter-board table")];
    assert.equal(tables.length, 2);
    const [main, closedTable] = tables;
    assert.equal(main.querySelector("caption").textContent, "Applications");
    assert.deepEqual(
      [...main.querySelectorAll("thead th")].map((th) => th.textContent),
      ["Select", "Role", "Company", "Source", "Status", "Age", "Fit", "Action"],
    );
    const rows = [...main.querySelectorAll("tbody tr")];
    assert.deepEqual(
      rows.map((row) => row.dataset.key),
      ["a1", "a2"],
      "one row per open application, in board order",
    );
    const role = rows[1].querySelector("td button.hunter-app-open");
    assert.equal(role.textContent, "Role B");
    assert.equal(role.dataset.applicationId, "a2");
    assert.equal(rows[1].children[2].textContent, "B <b>Co</b>", "company as text");
    assert.equal(main.querySelector("b"), null);
    assert.match(rows[1].children[4].textContent, /Interviewing/);
    assert.match(rows[1].children[5].textContent, /3d/);
    assert.match(rows[1].children[5].textContent, /3 days in this status/);
    assert.match(rows[0].children[6].textContent, /Fit 70\/100/);
    assert.equal(rows[1].children[6].textContent, "—", "no score, no badge");

    const closed = root.querySelector("details.hunter-closed");
    assert.equal(closed.open, false, "Closed is folded by default");
    assert.match(closed.querySelector("summary").textContent, /Closed\s*4/);
    assert.ok(closed.querySelector("summary .hunter-chevron"));
    assert.equal(closedTable.closest("details"), closed);
    assert.equal(closedTable.querySelector("caption").textContent, "Closed applications");
    assert.equal(closedTable.querySelector(".hunter-app-open").textContent, "Job at boards.greenhouse.io");
    assert.equal(root.querySelector(".hunter-column"), null, "no per-status columns in List");
    const css = readFileSync(new URL("../hunter.css", import.meta.url), "utf8");
    assert.match(css, /\.hunter-closed\[open\] > summary \.hunter-chevron \{\s*transform: rotate\(90deg\)/);
  });

  it("opens the approval card from a board tile", async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [
          app({
            id: "app1",
            status: "ready_for_review",
            title: "Staff Data Engineer",
            company: "Acme",
            fit_score: 88,
            rewrite_level: 3,
            version: 3,
          }),
        ],
        counts: { ready_for_review: 1 },
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    click(root.querySelector('.hunter-app-open[data-application-id="app1"]'));
    await settle();
    const review = root.querySelector(".hunter-review");
    assert.equal(review.hidden, false);
    assert.match(review.textContent, /Resume changes/);
  });
});

describe("adding a job (R34)", () => {
  it('names the pasted job, offers "Open it", and opens the card from it', async () => {
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    route(
      "POST /api/hunter/links",
      ok({
        created: true,
        application_id: "app1",
        posting_id: "p1",
        status: "discovered",
        block_reason: null,
        canonical_key: "gh:acme:1",
        target: "greenhouse",
      }),
    );
    route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const form = root.querySelector(".hunter-intake form");
    form.querySelector('input[name="url"]').value = "https://boards.greenhouse.io/acme/jobs/1";
    click(form.querySelector('button[type="submit"]'));
    await settle();

    const linked = root.querySelector(".hunter-intake .hunter-linked");
    assert.match(linked.textContent, /Added Job at boards\.greenhouse\.io\./);
    assert.doesNotMatch(linked.textContent, /\(greenhouse\)|\bgreenhouse\b(?!\.io)/, "never the raw target");
    assert.equal(find("GET", "/api/hunter/applications").length, 2, "Home reloads after the add");
    const open = byText(linked, "button", "Open it");
    assert.ok(open);
    click(open);
    await settle();
    const review = root.querySelector(".hunter-review");
    assert.equal(review.hidden, false);
    assert.match(review.textContent, /Resume changes/);
  });

  it("keeps a bad link inline and posts nothing", async () => {
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const form = root.querySelector(".hunter-intake form");
    form.querySelector('input[name="url"]').value = "not a link";
    click(form.querySelector('button[type="submit"]'));
    await settle();
    assert.match(root.querySelector('.hunter-intake [role="alert"]').textContent, /full http or https link/);
    assert.equal(form.querySelector('input[name="url"]').getAttribute("aria-invalid"), "true");
    assert.equal(find("POST", "/api/hunter/links").length, 0);
  });
});

describe("Phase 2 states on Home (R85)", () => {
  it('puts an unconfirmed submission first in "Your next steps", and labels the new states on the board', async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [
          app({ id: "q", status: "queued" }),
          app({ id: "u", status: "submit_uncertain", title: "Unsure" }),
          app({ id: "s", status: "scheduled" }),
          app({ id: "v", status: "awaiting_verification" }),
          app({ id: "m", status: "submitting" }),
        ],
        counts: { queued: 1, submit_uncertain: 1, scheduled: 1, awaiting_verification: 1, submitting: 1 },
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    const steps = [...root.querySelectorAll("#hunter-needs-input .hunter-next-step")];
    assert.equal(steps[0].dataset.status, "submit_uncertain");
    assert.match(steps[0].textContent, /Submission unconfirmed/);
    assert.match(steps[0].textContent, /say whether it went through/);

    const titles = [...root.querySelectorAll("#hunter-board tbody td:nth-child(5) .admin-badge")].map(
      (node) => node.textContent,
    );
    for (const text of ["Scheduled", "Submitting", "Awaiting verification", "Submission unconfirmed"]) {
      assert.ok(titles.includes(text), text);
    }
    assert.doesNotMatch(root.textContent, /submit_uncertain|awaiting_verification/);
  });
});

describe("Home layout and figures (R12, R13, R14, R17)", () => {
  it("renders add-job, review, setup, inbox, follow-ups and the board, in that order (R14)", async () => {
    route("GET /api/hunter/setup", ok(SETUP()));
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    assert.deepEqual(
      [...root.children].map((node) => node.className),
      [
        "hunter-intake-host",
        "hunter-review",
        "hunter-setup-host",
        "hunter-inboxes",
        "hunter-followups-host",
        "hunter-board-host",
      ],
    );
  });

  it("draws Add a job as one compact row - link, Paste, Add - with the phone disclosure under it (R14)", async () => {
    route("GET /api/hunter/applications", ok({ items: [], counts: {} }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const intake = root.querySelector(".hunter-intake");
    assert.equal(intake.getAttribute("aria-label"), "Add a job");
    const row = intake.querySelector("form .hunter-field-row");
    assert.deepEqual(
      [...row.children].map((node) => (node.tagName === "INPUT" ? "input" : node.textContent.trim())),
      ["input", "Paste", "Add"],
    );
    const input = row.querySelector('input[name="url"]');
    assert.equal(intake.querySelector(`label[for="${input.id}"]`).textContent, "Job posting link", "still labelled");
    assert.equal(intake.querySelector(".hunter-hint:not(details .hunter-hint)"), null, "no card hint paragraph");
    assert.equal(input.getAttribute("aria-describedby"), null);
    const details = intake.querySelector("details");
    assert.match(details.querySelector("summary").textContent, /Add from your phone or another site/);
    assert.ok(
      intake.querySelector("form").compareDocumentPosition(details) &
        document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("counts waiting applications, pending suggestions and due follow-ups as Needs attention, in the KPI and the tab badge (R12, R13)", async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [app({ id: "q", status: "queued" }), app({ id: "s", status: "submitted" })],
        counts: { queued: 2, submitted: 3 },
      }),
    );
    route(
      "GET /api/hunter/suggestions",
      ok({ items: [{ id: "s1", status: "pending", title: "T", to_state: "interviewing" }] }),
    );
    route(
      "GET /api/hunter/follow-ups",
      ok({
        items: [
          { application_id: "a1", title: "One", company: "A", draft: {} },
          { application_id: "a2", title: "Two", company: "B", draft: {} },
        ],
      }),
    );
    const badges = [];
    const { pipeline } = mountHome({ setTabBadge: (tab, count) => badges.push([tab, count]) });
    await pipeline.load();
    assert.equal(document.getElementById("kpi-attention").textContent, "5", "2 queued + 1 suggestion + 2 follow-ups");
    assert.deepEqual(badges.at(-1), ["pipeline", 5]);
    assert.equal(document.getElementById("kpi-budget"), null);
    assert.equal(document.querySelectorAll("#hunter-kpi-bar .hunter-kpi-tile").length, 3);

    // A failed follow-ups request counts as none, not as an error.
    route("GET /api/hunter/follow-ups", fail(500));
    await pipeline.load();
    assert.equal(document.getElementById("kpi-attention").textContent, "3");
    assert.deepEqual(badges.at(-1), ["pipeline", 3]);
  });

  it('reads "Fit N/100" with its meaning, toned by band (R17)', async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [
          app({ id: "hi", status: "queued", fit_score: 70 }),
          app({ id: "mid", status: "queued", fit_score: 69 }),
          app({ id: "mid2", status: "queued", fit_score: 40 }),
          app({ id: "lo", status: "queued", fit_score: 39 }),
        ],
        counts: {},
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();
    const fit = (id) => root.querySelector(`tr[data-key="${id}"] .hunter-fit`);
    assert.equal(fit("hi").querySelector('[aria-hidden="true"]').textContent, "Fit 70/100");
    assert.equal(fit("hi").title, "Fit score 70 out of 100 - how closely the posting matches your profile");
    assert.equal(fit("hi").querySelector(".sr-only").textContent, fit("hi").title);
    assert.deepEqual(
      ["hi", "mid", "mid2", "lo"].map((id) => [...fit(id).classList].find((name) => /--(ok|info|muted)$/.test(name))),
      ["admin-badge--ok", "admin-badge--info", "admin-badge--info", "admin-badge--muted"],
    );
  });

  it("paginates next steps and applications list view when items exceed page limit", async () => {
    const nextStepsApps = Array.from({ length: 15 }, (_, i) =>
      app({ id: `step-${i}`, status: "needs_input", title: `Job ${i + 1}` }),
    );
    const listApps = Array.from({ length: 12 }, (_, i) =>
      app({ id: `list-${i}`, status: "submitted", title: `Submitted ${i + 1}` }),
    );
    route(
      "GET /api/hunter/applications",
      ok({
        items: [...nextStepsApps, ...listApps],
        counts: { needs_input: 15, submitted: 12 },
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));
    const { root, pipeline } = mountHome();
    await pipeline.load();

    // 1. Next steps pagination
    const nextStepsCard = root.querySelector("#hunter-needs-input");
    assert.ok(nextStepsCard);
    let stepRows = nextStepsCard.querySelectorAll(".hunter-next-step");
    assert.equal(stepRows.length, 10);
    const stepPager = nextStepsCard.querySelector(".admin-pager");
    assert.ok(stepPager);
    assert.match(stepPager.querySelector(".admin-pager-range").textContent, /1–10 of 15/);

    const stepNextBtn = [...stepPager.querySelectorAll("button")].find((b) => /Next/.test(b.textContent));
    click(stepNextBtn);
    stepRows = root.querySelectorAll("#hunter-needs-input .hunter-next-step");
    assert.equal(stepRows.length, 5);
    assert.match(root.querySelector("#hunter-needs-input .admin-pager-range").textContent, /11–15 of 15/);

    // 2. Board list view pagination
    const boardGroup = root.querySelector('#hunter-board [data-group="open"]');
    assert.ok(boardGroup);
    let tableRows = boardGroup.querySelectorAll("tbody tr");
    assert.equal(tableRows.length, 10);
    const boardPager = boardGroup.querySelector(".admin-pager");
    assert.ok(boardPager);
    assert.match(boardPager.querySelector(".admin-pager-range").textContent, /1–10 of 27/);

    const boardNextBtn = [...boardPager.querySelectorAll("button")].find((b) => /Next/.test(b.textContent));
    click(boardNextBtn);
    tableRows = root.querySelectorAll('#hunter-board [data-group="open"] tbody tr');
    assert.equal(tableRows.length, 10);
    assert.match(root.querySelector('#hunter-board [data-group="open"] .admin-pager-range').textContent, /11–20 of 27/);
  });
});

describe("Home on a phone (R19)", () => {
  it("puts the link on its own row with Paste and Add under it, and the KPI tiles in a three-column strip", () => {
    const css = readFileSync(new URL("../hunter.css", import.meta.url), "utf8");
    const start = css.indexOf("/* R19:");
    assert.ok(start > 0);
    const block = css.slice(start);
    assert.match(block, /@media \(width <= 640px\) \{/);
    assert.match(block, /\.hunter-intake-form \.hunter-field-row \{\s*flex-wrap: wrap;/);
    assert.match(block, /\.hunter-intake-form \.hunter-field-row > \.hunter-input \{\s*flex: 1 1 100%;/);
    assert.match(block, /\.hunter-kpi-bar \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
  });
});

describe("KPI quick-filters and board keyboard hint (R10)", () => {
  const openIds = (root) =>
    [...root.querySelectorAll('#hunter-board [data-group="open"] tbody [data-application-id]')].map(
      (node) => node.dataset.applicationId,
    );

  const kpiBtn = (metric) => document.querySelector(`#hunter-kpi-bar button.hunter-kpi-tile[data-metric="${metric}"]`);

  it("renders #hunter-kpi-bar as a group of three toggle buttons without overriding aria-labels", () => {
    const kpiBar = document.getElementById("hunter-kpi-bar");
    assert.equal(kpiBar.getAttribute("role"), "group");
    assert.equal(kpiBar.getAttribute("aria-label"), "Pipeline metrics summary");
    const buttons = [...kpiBar.querySelectorAll("button.hunter-kpi-tile")];
    assert.deepEqual(
      buttons.map((b) => [b.type, b.dataset.metric, b.getAttribute("aria-pressed"), b.getAttribute("aria-label")]),
      [
        ["button", "active", "false", null],
        ["button", "attention", "false", null],
        ["button", "interviews", "false", null],
      ],
    );
  });

  it("toggles KPI quick-filters in memory, syncs filter bar controls and aria-pressed/.is-active, and keeps focus", async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [
          app({ id: "q1", status: "queued", title: "Queued role" }),
          app({ id: "t1", status: "tailoring", title: "Tailoring role" }),
          app({ id: "s1", status: "submitted", title: "Submitted role" }),
          app({ id: "i1", status: "interviewing", title: "Interview role" }),
          app({ id: "r1", status: "rejected", title: "Rejected role" }),
        ],
        counts: { queued: 1, tailoring: 1, submitted: 1, interviewing: 1, rejected: 1 },
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));

    const kpiBar = document.getElementById("hunter-kpi-bar");
    const { root, pipeline } = mountHome({ kpiSlot: kpiBar });
    const stored = { local: localStorage.length, session: sessionStorage.length };

    try {
      await pipeline.load();

      const activeBtn = kpiBtn("active");
      const attentionBtn = kpiBtn("attention");
      const employerBtn = kpiBtn("interviews");
      const statusSelect = root.querySelector('#hunter-board select[name="status"]');
      const statusTriggerLabel = statusSelect.closest(".hunter-select-wrap").querySelector(".hunter-select-label");
      const attentionChip = root.querySelector('#hunter-board .hunter-chip[data-filter="attention"]');

      assert.deepEqual(openIds(root), ["q1", "t1", "s1", "i1"]);

      // 1. Click "Active Applications" -> group:progress
      activeBtn.focus();
      click(activeBtn);
      assert.deepEqual(openIds(root), ["q1", "t1"]);
      assert.equal(activeBtn.getAttribute("aria-pressed"), "true");
      assert.equal(activeBtn.classList.contains("is-active"), true);
      assert.equal(attentionBtn.getAttribute("aria-pressed"), "false");
      assert.equal(employerBtn.getAttribute("aria-pressed"), "false");
      assert.equal(statusSelect.value, "group:progress");
      assert.equal(statusTriggerLabel.textContent, "All in progress");
      assert.equal(document.activeElement, activeBtn, "focus remains on clicked KPI button");

      // Click again -> toggles back off
      click(activeBtn);
      assert.deepEqual(openIds(root), ["q1", "t1", "s1", "i1"]);
      assert.equal(activeBtn.getAttribute("aria-pressed"), "false");
      assert.equal(activeBtn.classList.contains("is-active"), false);
      assert.equal(statusSelect.value, "");
      assert.equal(statusTriggerLabel.textContent, "Any status");

      // 2. Click "Needs Attention" -> attention: true
      attentionBtn.focus();
      click(attentionBtn);
      assert.deepEqual(openIds(root), ["q1"]);
      assert.equal(attentionBtn.getAttribute("aria-pressed"), "true");
      assert.equal(attentionBtn.classList.contains("is-active"), true);
      assert.equal(attentionChip.getAttribute("aria-pressed"), "true");
      assert.equal(attentionChip.classList.contains("is-active"), true);
      assert.equal(document.activeElement, attentionBtn);

      // Click again -> toggles back off
      click(attentionBtn);
      assert.deepEqual(openIds(root), ["q1", "t1", "s1", "i1"]);
      assert.equal(attentionBtn.getAttribute("aria-pressed"), "false");
      assert.equal(attentionBtn.classList.contains("is-active"), false);
      assert.equal(attentionChip.getAttribute("aria-pressed"), "false");
      assert.equal(attentionChip.classList.contains("is-active"), false);

      // 3. Click "With Employers" -> group:employer
      employerBtn.focus();
      click(employerBtn);
      assert.deepEqual(openIds(root), ["s1", "i1"]);
      assert.equal(employerBtn.getAttribute("aria-pressed"), "true");
      assert.equal(employerBtn.classList.contains("is-active"), true);
      assert.equal(statusSelect.value, "group:employer");
      assert.equal(statusTriggerLabel.textContent, "All with employer");
      assert.equal(document.activeElement, employerBtn);

      // Switching directly from With Employers to Active Applications swaps active state
      click(activeBtn);
      assert.deepEqual(openIds(root), ["q1", "t1"]);
      assert.equal(employerBtn.getAttribute("aria-pressed"), "false");
      assert.equal(employerBtn.classList.contains("is-active"), false);
      assert.equal(activeBtn.getAttribute("aria-pressed"), "true");
      assert.equal(activeBtn.classList.contains("is-active"), true);

      // Zero web storage writes
      assert.deepEqual({ local: localStorage.length, session: sessionStorage.length }, stored);
    } finally {
      pipeline.clear();
    }
  });

  it("syncs KPI buttons from filter bar changes, Clear filters, and pipeline.clear()", async () => {
    route(
      "GET /api/hunter/applications",
      ok({
        items: [app({ id: "q1", status: "queued" }), app({ id: "s1", status: "submitted" })],
        counts: { queued: 1, submitted: 1 },
      }),
    );
    route("GET /api/hunter/suggestions", ok({ items: [] }));

    const kpiBar = document.getElementById("hunter-kpi-bar");
    const { root, pipeline } = mountHome({ kpiSlot: kpiBar });
    await pipeline.load();

    // Filter bar -> KPI buttons
    const statusWrap = root.querySelector('#hunter-board select[name="status"]').closest(".hunter-select-wrap");
    click(statusWrap.querySelector(".hunter-select-trigger"));
    click(statusWrap.querySelector('.hunter-select-item[data-value="group:employer"]'));
    assert.equal(kpiBtn("interviews").getAttribute("aria-pressed"), "true");
    assert.equal(kpiBtn("interviews").classList.contains("is-active"), true);

    click(root.querySelector('#hunter-board .hunter-chip[data-filter="attention"]'));
    assert.equal(kpiBtn("attention").getAttribute("aria-pressed"), "true");
    assert.equal(kpiBtn("attention").classList.contains("is-active"), true);

    // Clear filters -> resets KPI buttons
    click(byText(root, "#hunter-board .hunter-board-filtered button", "Clear filters"));
    for (const metric of ["active", "attention", "interviews"]) {
      assert.equal(kpiBtn(metric).getAttribute("aria-pressed"), "false");
      assert.equal(kpiBtn(metric).classList.contains("is-active"), false);
    }

    // Re-activate via KPI click, then pipeline.clear() resets KPI buttons without touching storage
    click(kpiBtn("active"));
    assert.equal(kpiBtn("active").getAttribute("aria-pressed"), "true");
    const stored = { local: localStorage.length, session: sessionStorage.length };
    pipeline.clear();
    for (const metric of ["active", "attention", "interviews"]) {
      assert.equal(kpiBtn(metric).getAttribute("aria-pressed"), "false");
      assert.equal(kpiBtn(metric).classList.contains("is-active"), false);
    }
    assert.deepEqual({ local: localStorage.length, session: sessionStorage.length }, stored);
  });

  it("adds a subtle keyboard shortcuts hint to .hunter-board-tools and keeps interactive KPI CSS before R19", async () => {
    route("GET /api/hunter/applications", ok({ items: [app({ id: "q1", status: "queued" })], counts: { queued: 1 } }));
    route("GET /api/hunter/suggestions", ok({ items: [] }));

    const { root, pipeline } = mountHome({ kpiSlot: document.getElementById("hunter-kpi-bar") });
    try {
      await pipeline.load();
      const tools = root.querySelector("#hunter-board .hunter-board-tools");
      assert.ok(tools, "board tools rendered");
      const hint = tools.querySelector(".hunter-kbd-hint");
      assert.ok(hint, ".hunter-kbd-hint rendered inside .hunter-board-tools");
      assert.equal(hint.textContent, "j / k: move · Enter: open");
    } finally {
      pipeline.clear();
    }

    const css = readFileSync(new URL("../hunter.css", import.meta.url), "utf8");
    const r19Start = css.indexOf("/* R19:");
    assert.ok(r19Start > 0);
    const beforeR19 = css.slice(0, r19Start);
    assert.match(beforeR19, /\.hunter-kpi-tile\[aria-pressed="true"\],\s*\.hunter-kpi-tile\.is-active/);
    assert.match(beforeR19, /\.hunter-kbd-hint/);
  });
});
