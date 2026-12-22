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
  DETAIL,
} from "./hunter-test-helpers.js";

/* R27 and R35 (.claude/specs/2026-10-03-hunter.md): the approval card, driven
   against a stubbed fetch. Moved from hunter-ui.test.js; shared setup is in
   hunter-test-helpers.js. */

useHunterDom();

let createReview;
before(async () => {
  ({ createReview } = await import("../js/hunter/hunter-review.js"));
});

describe("approval card", () => {
  it("shows the diff, gates Approve on every claim, and posts the snapshot", async () => {
    route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
    route("POST /api/hunter/applications/app1/approve", ok({}));
    const root = container();
    await createReview(root, {}).open("app1");

    const items = root.querySelectorAll(".hunter-diff-item");
    assert.equal(items.length, 4);
    assert.equal(root.querySelector(".hunter-diff-item--reworded del").textContent, "Worked on Kafka");
    assert.equal(root.querySelector(".hunter-diff-item--reworded ins").textContent, "Led Kafka migration");
    assert.equal(root.querySelector(".hunter-diff-item--added ins").textContent, "Flink");
    assert.equal(root.querySelector(".hunter-diff-item--removed del").textContent, "Perl");
    // A javascript: apply URL is never made a link.
    assert.equal(root.querySelector('a[href^="javascript"]'), null);

    const approve = root.querySelector("#hunter-approve");
    const boxes = root.querySelectorAll('.hunter-claims input[type="checkbox"]');
    const jump = root.querySelector(".hunter-claims-jump");
    assert.equal(boxes.length, 2);
    assert.equal(approve.disabled, true);
    // A disabled Approve says why and leads to the first unticked claim.
    assert.equal(jump.hidden, false);
    assert.equal(jump.textContent.trim(), "Confirm 2 claims first");
    click(jump);
    assert.equal(document.activeElement, boxes[0]);
    boxes[0].checked = true;
    boxes[0].dispatchEvent(new dom.window.Event("change"));
    assert.equal(approve.disabled, true, "one tick of two is not enough");
    assert.equal(jump.textContent.trim(), "Confirm 1 claim first");
    click(jump);
    assert.equal(document.activeElement, boxes[1]);
    boxes[1].checked = true;
    boxes[1].dispatchEvent(new dom.window.Event("change"));
    assert.equal(approve.disabled, false);
    assert.equal(jump.hidden, true);

    click(approve);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/approve")[0]), {
      package_sha256: "a".repeat(64),
      accepted_claims: ["c1", "c2"],
      version: 3,
    });
  });

  it("badges each answer by source and unmasks a special one only on click", async () => {
    route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
    route(
      "GET /api/hunter/answers",
      ok({
        items: [
          {
            question_key: "eeo_disability",
            scope: "global",
            answer_mode: "saved",
            sensitivity: "special",
            value_kind: "select",
            value: "Prefer not to say",
            question_text: null,
            source: "user",
            use_count: 0,
            last_used_at: null,
            updated_at: null,
          },
        ],
      }),
    );
    const root = container();
    await createReview(root, {}).open("app1");

    const answers = [...root.querySelectorAll(".hunter-answer")];
    assert.equal(answers.length, 3);
    assert.match(answers[0].querySelector(".admin-badge").textContent, /Saved answer/);
    assert.match(answers[1].querySelector(".admin-badge").textContent, /AI draft/);
    assert.equal(answers[0].querySelector(".hunter-answer-value").textContent, "Yes");
    assert.equal(find("GET", "/api/hunter/answers").length, 0, "nothing special is fetched up front");
    assert.ok(!root.textContent.includes("Prefer not to say"));

    click(answers[2].querySelector("button"));
    await settle();
    assert.equal(find("GET", "/api/hunter/answers").length, 1);
    assert.equal(answers[2].querySelector(".hunter-answer-value").textContent, "Prefer not to say");
    assert.match(answers[2].textContent, /Private/);
    assert.doesNotMatch(root.textContent, /KMS/, "no infrastructure name on the card");

    // Hide takes the value out of the DOM again and puts Show back, focused.
    click(byText(answers[2], "button", "Hide"));
    assert.ok(!root.textContent.includes("Prefer not to say"));
    const show = byText(answers[2], "button", "Show answer");
    assert.equal(document.activeElement, show);
  });

  it("reloads on snapshot_mismatch and says why", async () => {
    route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
    route("POST /api/hunter/applications/app1/approve", fail(409, "snapshot_mismatch"));
    const root = container();
    await createReview(root, {}).open("app1");
    for (const box of root.querySelectorAll(".hunter-claims input")) {
      box.checked = true;
      box.dispatchEvent(new dom.window.Event("change"));
    }
    click(root.querySelector("#hunter-approve"));
    await settle();
    assert.equal(find("GET", "/api/hunter/applications/app1").length, 2, "the card reloaded");
    assert.match(root.querySelector('[role="alert"]').textContent, /package changed/);
    assert.equal(root.querySelector("#hunter-approve").disabled, true, "the ticks start again");
  });

  for (const [status, code, pattern] of [
    [429, "ai_budget_exhausted", /couldn't record this AI call/],
    [429, "ai_busy", /busy/],
    [409, "l3_claims_unacknowledged", /Tick every unverified claim/],
  ]) {
    it(`says ${code} in words`, async () => {
      route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
      route("POST /api/hunter/applications/app1/tailor", fail(status, code));
      const root = container();
      await createReview(root, {}).open("app1");
      submit(root.querySelector(".hunter-actions form"));
      await settle();
      assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/tailor")[0]), {
        version: 3,
        rewrite_level: 3,
      });
      assert.match(root.querySelector('[role="alert"]').textContent, pattern);
    });
  }

  it("asks for the job description when Hunter could not fetch it, and offers the other actions", async () => {
    const detail = DETAIL();
    detail.application.status = "needs_input";
    detail.application.block_reason = "jd_text_required";
    detail.package = null;
    detail.allowed_actions = ["tailor", "applied", "outcome", "skip"];
    route("GET /api/hunter/applications/app1", () => ok(detail));
    route("POST /api/hunter/applications/app1/tailor", ok({}));
    route("POST /api/hunter/applications/app1/applied", ok({}));
    route("POST /api/hunter/applications/app1/outcome", ok({}));
    route("POST /api/hunter/applications/app1/skip", ok({}));
    const root = container();
    await createReview(root, {}).open("app1");

    const jd = root.querySelector('textarea[name="jd_text"]');
    assert.ok(jd);
    jd.value = "x".repeat(60);
    submit(root.querySelector(".hunter-actions form"));
    await settle();
    assert.equal(bodyOf(find("POST", "/api/hunter/applications/app1/tailor")[0]).jd_text, "x".repeat(60));

    click(byText(root, "button", "I applied"));
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/applied")[0]), { version: 3 });

    root.querySelector('select[name="outcome"]').value = "interviewing";
    click(byText(root, "button", "Record outcome"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/outcome")[0]), {
      outcome: "interviewing",
      version: 3,
    });

    click(byText(root, "button", "Skip"));
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(find("POST", "/api/hunter/applications/app1/skip").length, 1);
  });

  it("offers Retry Fetch when job description is required, and handles ok response", async () => {
    const detail = DETAIL();
    detail.application.status = "needs_input";
    detail.application.block_reason = "jd_text_required";
    detail.package = null;
    detail.allowed_actions = ["tailor", "skip"];
    route("GET /api/hunter/applications/app1", () => ok(detail));
    route("POST /api/hunter/applications/app1/fetch-jd", () =>
      ok({
        status: "ok",
        jd_text: "Fetched job description from site...",
        jd_source: "ats_api",
        fit_score: 85,
      }),
    );
    const root = container();
    const announced = [];
    await createReview(root, { announce: (msg) => announced.push(msg) }).open("app1");

    const retryBtn = root.querySelector("#hunter-fetch-retry-btn");
    assert.ok(retryBtn, "Retry Fetch button should be rendered");
    click(retryBtn);
    await settle();

    assert.equal(find("POST", "/api/hunter/applications/app1/fetch-jd").length, 1);
    assert.ok(announced.includes("Job description fetched."));
  });

  it("handles blocked response from Retry Fetch by displaying warning message", async () => {
    const detail = DETAIL();
    detail.application.status = "needs_input";
    detail.application.block_reason = "jd_text_required";
    detail.package = null;
    detail.allowed_actions = ["tailor", "skip"];
    route("GET /api/hunter/applications/app1", () => ok(detail));
    route("POST /api/hunter/applications/app1/fetch-jd", () =>
      ok({
        status: "blocked",
        reason: "jd_text_required",
        message: "The job site blocked automated retrieval. Please paste the job description below.",
      }),
    );
    const root = container();
    await createReview(root, {}).open("app1");

    const retryBtn = root.querySelector("#hunter-fetch-retry-btn");
    assert.ok(retryBtn);
    click(retryBtn);
    await settle();

    const warn = root.querySelector(".hunter-msg-slot .hunter-msg--warn");
    assert.ok(warn);
    assert.match(warn.textContent, /blocked automated retrieval/);
  });
});

/* R35: the review card as Revision 2 lays it out. The fixture gains the two
   fields the backend now sends, locally rather than in the shared helper. */

const LABELS = ["Summary", "Data Engineer · Acme", "Skills", "Skills"];

function detail(edit = () => {}) {
  const value = DETAIL();
  value.package.diff.forEach((item, index) => {
    item.section_label = LABELS[index];
  });
  value.allowed_outcomes = [];
  edit(value);
  return value;
}

const MASTERS = {
  items: [
    { id: "m1", kind: "master_resume", label: "Data resume", filename: "data.pdf", active: true },
    { id: "m2", kind: "master_resume", label: null, filename: "platform.pdf", active: false },
    { id: "doc9", kind: "tailored_resume", label: null, filename: "tailored.pdf", active: false },
  ],
};

const confirmButton = () => document.body.querySelector(".confirm-modal-confirm");
const cancelButton = () => document.body.querySelector(".confirm-modal-cancel");
const escape = (target, { handled = false } = {}) => {
  const event = new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  if (handled) event.preventDefault();
  target.dispatchEvent(event);
};

async function openCard(value, ctx = {}) {
  route("GET /api/hunter/applications/app1", () => ok(value));
  const root = container();
  const review = createReview(root, ctx);
  await review.open("app1");
  return { root, review };
}

describe("review card layout (R35)", () => {
  it("titles the card with the job, then puts the next step before the resume changes", async () => {
    const { root } = await openCard(detail());
    assert.equal(root.querySelector(".hunter-review-title").textContent, "Staff Data Engineer");
    const facts = root.querySelector(".hunter-facts");
    assert.ok(
      root.querySelector(".admin-card-head .hunter-facts"),
      "hunter-facts is part of admin-card-head as secondary header",
    );
    assert.match(facts.textContent, /Acme/);
    assert.match(facts.textContent, /Ready for review/);
    assert.match(facts.textContent, /Greenhouse/);
    assert.doesNotMatch(facts.textContent, /greenhouse/, "never the raw target");

    const next = byText(root, "h3", "Next step");
    const changes = byText(root, "h3", "Resume changes");
    assert.ok(next.compareDocumentPosition(changes) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.match(next.parentElement.textContent, /Review the resume changes and approve them/);
    const primary = next.parentElement.querySelector(".admin-btn--primary");
    assert.equal(primary.id, "hunter-approve", "Approve is the main action in ready_for_review");
  });

  it('falls back to "Job at {host}" when the posting has no title', async () => {
    const { root } = await openCard(
      detail((value) => {
        value.posting.title = null;
        value.application.title = null;
        value.posting.apply_url = "https://www.boards.greenhouse.io/acme/jobs/1";
      }),
    );
    assert.equal(root.querySelector(".hunter-review-title").textContent, "Job at boards.greenhouse.io");
  });

  it("is a modal dialog named by its title, with the page behind it inert until it closes", async () => {
    route("GET /api/hunter/applications/app1", () => ok(detail()));
    const shell = container();
    const behind = document.createElement("button");
    behind.className = "hunter-tile-btn";
    behind.dataset.applicationId = "app1";
    const live = document.createElement("p");
    live.setAttribute("aria-live", "polite");
    const host = document.createElement("div");
    shell.append(behind, live, host);
    behind.focus();
    const outside = container();
    await createReview(host, {}).open("app1");

    assert.equal(host.getAttribute("role"), "dialog");
    assert.equal(host.getAttribute("aria-modal"), "true");
    assert.equal(host.getAttribute("aria-labelledby"), host.querySelector(".hunter-review-title").id);
    assert.equal(behind.hasAttribute("inert"), true, "the page behind the card is out of reach");
    assert.equal(live.hasAttribute("inert"), false, "a live region stays audible");
    assert.equal(outside.hasAttribute("inert"), false, "body-level layers (confirm, toasts) stay live");

    click(byText(host, "button", "Close"));
    assert.equal(host.hidden, true);
    assert.equal(behind.hasAttribute("inert"), false, "closing gives the page back");
    assert.equal(document.activeElement, behind, "inert is lifted before focus returns to the tile");
    shell.remove();
    outside.remove();
  });

  it('shows fit as the board does, and "No reply" for a ghosted job', async () => {
    const { root } = await openCard(
      detail((value) => {
        value.application.ghosted = true;
      }),
    );
    const facts = root.querySelector(".hunter-facts");
    assert.ok(facts.querySelector(".hunter-fit"), "the toned fit badge");
    assert.match(facts.textContent, /Fit 88\/100/);
    assert.match(facts.textContent, /No reply/);
    assert.doesNotMatch(facts.textContent, /Ghosted/);
  });

  /* R7 (.claude/specs/2026-10-27-hunter-job-source-attribution.md). */
  it("says how the job came in before the vendor, and nothing when the posting has no source", async () => {
    const { root } = await openCard(
      detail((value) => {
        value.posting.source = "link";
        value.posting.source_kind = "paste";
      }),
    );
    const via = root.querySelector(".hunter-facts .hunter-source");
    assert.equal(via.textContent, "Via pasted link");
    const vendor = [...root.querySelectorAll(".hunter-facts .admin-muted")].find(
      (span) => span.textContent === "Greenhouse",
    );
    assert.ok(
      via.compareDocumentPosition(vendor) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      "before the vendor span",
    );

    const bare = await openCard(
      detail((value) => {
        value.posting.source = null;
        value.posting.source_kind = null;
      }),
    );
    assert.equal(bare.root.querySelector(".hunter-facts .hunter-source"), null);
    assert.match(bare.root.querySelector(".hunter-facts").textContent, /Greenhouse/, "the vendor still shows");
  });

  it("says a package with no unverified claims traces to the resume, in plain words", async () => {
    const { root } = await openCard(
      detail((value) => {
        value.package.unverified_claims = [];
      }),
    );
    const shield = root.querySelector(".hunter-claims-shield");
    assert.equal(shield.textContent, "Every change traces to your resume");
    assert.equal(root.querySelector(".hunter-claims-jump"), null, "nothing to jump to");
    assert.equal(root.querySelector("#hunter-approve").disabled, false);
  });

  it('says "Waiting on" only in needs_input, as a warning that does not alert', async () => {
    const ready = await openCard(
      detail((value) => {
        value.application.block_reason = "ai_busy";
      }),
    );
    assert.doesNotMatch(ready.root.textContent, /Waiting on/);

    const parked = await openCard(
      detail((value) => {
        value.application.status = "needs_input";
        value.application.block_reason = "ai_busy";
      }),
    );
    const warning = byText(parked.root, ".hunter-msg", "Waiting on");
    assert.equal(warning.textContent, "Waiting on: The AI was busy: tailor it again");
    assert.ok(warning.classList.contains("hunter-msg--warn"));
    assert.equal(warning.getAttribute("role"), null);
  });
});

describe("resume changes (R35)", () => {
  it("pins only the next step; the resume diff header scrolls with the diff", async () => {
    const { root } = await openCard(detail());
    const sticky = root.querySelector(".hunter-review-sticky");
    assert.ok(sticky, "sticky container wraps the next step");
    assert.ok(sticky.querySelector(".hunter-next"), "hunter-next is inside sticky");
    assert.equal(sticky.querySelector(".hunter-diff-bar"), null, "the diff bar is not pinned");

    const diffBar = root.querySelector(".hunter-diff-bar");
    assert.equal(sticky.nextElementSibling, diffBar, "the diff bar follows the pinned next step");
    assert.equal(diffBar.querySelector(".hunter-subtitle").textContent, "Resume changes");
    assert.match(diffBar.querySelector(".hunter-hint").textContent, /tailored\.pdf · L3/);
    const download = diffBar.querySelector(".admin-btn.admin-btn--quiet");
    assert.ok(download, "download button is quiet admin-btn");
    assert.match(download.textContent, /Download tailored resume/);
  });

  it("places Re-tailor and Skip buttons side-by-side in hunter-action-row", async () => {
    route("POST /api/hunter/applications/app1/tailor", ok({}));
    const { root } = await openCard(
      detail((val) => {
        val.allowed_actions = ["tailor", "skip"];
      }),
    );
    const row = root.querySelector(".hunter-next .hunter-action-row");
    assert.ok(row, "action row is present");
    const retailor = byText(row, "button", "Re-tailor");
    const skip = byText(row, "button", "Skip");
    assert.ok(retailor, "Re-tailor button is in action row");
    assert.ok(skip, "Skip button is in action row");
    assert.equal(retailor.parentElement, row);
    assert.equal(skip.parentElement, row);
    assert.equal(retailor.getAttribute("form"), "hunter-tailor-form-app1");

    click(retailor);
    await settle();
    assert.equal(find("POST", "/api/hunter/applications/app1/tailor").length, 1);
  });

  it("labels each item by section, changed first, unchanged in a closed <details>", async () => {
    const { root } = await openCard(detail());
    const sections = [...root.querySelectorAll(".hunter-diff-section")].map((node) => node.textContent);
    assert.deepEqual(sections, ["Data Engineer · Acme", "Skills", "Skills", "Summary"]);

    const kept = root.querySelector("details.hunter-diff-kept");
    assert.equal(kept.open, false, "closed by default");
    assert.equal(kept.querySelector("summary").textContent, "Show unchanged (1)");
    assert.equal(kept.querySelectorAll(".hunter-diff-item").length, 1, "still in the DOM");
    assert.match(kept.textContent, /Built pipelines/);
    const first = root.querySelector(".hunter-diff-item");
    assert.ok(first.classList.contains("hunter-diff-item--reworded"), "a changed bullet comes first");
  });

  it("falls back to the bare section when an item has no section_label", async () => {
    const { root } = await openCard(
      detail((value) => {
        delete value.package.diff[1].section_label;
      }),
    );
    assert.equal(root.querySelector(".hunter-diff-item--reworded .hunter-diff-section").textContent, "Experience");
  });

  it("counts confirmed claims as boxes are ticked", async () => {
    const { root } = await openCard(detail());
    const count = root.querySelector(".hunter-claims-count");
    assert.equal(count.textContent, "0 of 2 claims confirmed");
    const boxes = root.querySelectorAll('.hunter-claims input[type="checkbox"]');
    boxes[0].checked = true;
    boxes[0].dispatchEvent(new dom.window.Event("change"));
    assert.equal(count.textContent, "1 of 2 claims confirmed");
    boxes[1].checked = true;
    boxes[1].dispatchEvent(new dom.window.Event("change"));
    assert.equal(count.textContent, "2 of 2 claims confirmed");
    assert.equal(root.querySelector("#hunter-approve").getAttribute("aria-describedby"), count.id);
  });

  it("words flags and claim reasons, never showing a raw code", async () => {
    const { root } = await openCard(
      detail((value) => {
        value.package.diff[1].flags = ["number:40%", "scope_verb:Led"];
        value.package.unverified_claims[0].reason = "new_number_scope_verb;not_in_source";
      }),
    );
    const flags = [...root.querySelectorAll(".hunter-diff-item--reworded .admin-badge")].map(
      (node) => node.textContent,
    );
    assert.ok(flags.includes("New number: 40%"));
    assert.ok(flags.includes("New scope verb: Led"));
    const claim = root.querySelector(".hunter-claims .hunter-check-label").textContent;
    assert.match(claim, /New number, new scope verb and not supported by your resume/);
    assert.doesNotMatch(root.textContent, /number:40%|scope_verb|not_in_source|new_number/);
  });
});

/* R18, R19 (.claude/specs/2026-10-30-hunter-tailoring-truthfulness.md): a
   rewrite that came back as the L1 reorder says so. */

const FELL_BACK = (edit = () => {}) =>
  detail((value) => {
    value.allowed_actions = ["tailor", "skip"];
    value.application.rewrite_level = 1;
    value.package.rewrite_level = 1;
    value.package.verification = {
      tailoring: { requested_level: 3, applied_level: 1, fallback_reason: "coverage_floor" },
    };
    edit(value);
  });

const fallbackNote = (root) =>
  [...root.querySelectorAll(".hunter-msg--warn")].find((node) => node.textContent.startsWith("You asked for"));

describe("tailoring fallback (R18, R19)", () => {
  it("says what was asked for, what was made and why", async () => {
    const { root } = await openCard(FELL_BACK());
    assert.equal(
      fallbackNote(root).textContent,
      "You asked for L3, but this resume is L1, a reorder of your own bullets, because the draft covered fewer job requirements than reordering your bullets. Re-tailor to try again.",
    );
    assert.doesNotMatch(root.textContent, /coverage_floor/);
  });

  it("shows nothing for a kept draft or a package older than the record", async () => {
    for (const value of [
      detail(),
      detail((v) => {
        v.package.verification = { tailoring: null };
      }),
      detail((v) => {
        v.package.verification = { tailoring: { requested_level: 2, applied_level: 2, fallback_reason: null } };
      }),
    ]) {
      const { root } = await openCard(value);
      assert.equal(fallbackNote(root), undefined);
    }
  });

  it("never reads a reason as markup", async () => {
    const { root } = await openCard(
      FELL_BACK((value) => {
        value.package.verification.tailoring.fallback_reason = "<img src=x onerror=alert(1)>";
      }),
    );
    assert.equal(fallbackNote(root).querySelector("img"), null);
  });

  it("offers the level asked for when re-tailoring", async () => {
    const { root } = await openCard(FELL_BACK());
    assert.equal(root.querySelector('select[name="rewrite_level"]').value, "3");
  });

  it("otherwise offers the level on the application", async () => {
    const { root } = await openCard(
      detail((value) => {
        value.allowed_actions = ["tailor", "skip"];
        value.application.rewrite_level = 2;
      }),
    );
    assert.equal(root.querySelector('select[name="rewrite_level"]').value, "2");
  });
});

describe("tailoring JD truncation warning (R3)", () => {
  it("renders a warning when jd_truncated is true", async () => {
    const value = detail((v) => {
      v.package.verification = {
        tailoring: { requested_level: 2, applied_level: 2, fallback_reason: null, jd_truncated: true },
      };
    });
    const { root } = await openCard(value);
    const warn = [...root.querySelectorAll(".hunter-msg--warn")].find((node) =>
      node.textContent.includes("exceeded 30,000 characters"),
    );
    assert.ok(warn);
    assert.equal(
      warn.textContent,
      "The job description exceeded 30,000 characters; tailoring used the first 30,000 characters.",
    );
  });

  it("renders no warning when jd_truncated is false or absent", async () => {
    for (const val of [
      detail(),
      detail((v) => {
        v.package.verification = {
          tailoring: { requested_level: 2, applied_level: 2, fallback_reason: null, jd_truncated: false },
        };
      }),
      detail((v) => {
        v.package.verification = { tailoring: null };
      }),
    ]) {
      const { root } = await openCard(val);
      const warn = [...root.querySelectorAll(".hunter-msg--warn")].find((node) =>
        node.textContent.includes("exceeded 30,000 characters"),
      );
      assert.equal(warn, undefined);
    }
  });
});

/* R11 (.claude/specs/2026-10-27-hunter-tailoring-followups.md): the Job match
   block from package.verification.coverage, directly after the diff bar. */

const COVERAGE = (edit = () => {}) => {
  const coverage = {
    supported: ["Kafka", "Flink", "Spark", "Airflow"],
    covered: ["Kafka", "Flink", "Spark"],
    in_bullets: ["Kafka"],
    missing: ["Airflow"],
    score: 0.75,
    bullet_score: 0.25,
  };
  edit(coverage);
  return detail((value) => {
    value.package.verification = { coverage };
  });
};

describe("job match coverage (R11)", () => {
  it("renders the line and the missing list right after the diff bar", async () => {
    const { root } = await openCard(
      COVERAGE((coverage) => {
        coverage.missing = ["Airflow", "dbt"];
      }),
    );
    const block = root.querySelector("section.hunter-coverage");
    assert.ok(block, "the Job match block renders");
    assert.equal(root.querySelector(".hunter-diff-bar").nextElementSibling, block, "directly after the diff bar");
    assert.equal(block.querySelector("h4").textContent, "Job match");
    assert.equal(
      block.querySelector(".hunter-coverage-line").textContent,
      "Covers 3 of 4 job requirements you have (75%)",
    );
    const list = block.querySelector("ul.hunter-coverage-missing");
    assert.equal(list.getAttribute("aria-label"), "Requirements not in this resume");
    assert.deepEqual(
      [...list.querySelectorAll("li")].map((li) => li.textContent),
      ["Airflow", "dbt"],
    );
    assert.equal(
      block.querySelector(".hunter-hint").textContent,
      "Add any you truly have to your skills inventory, then re-tailor.",
    );
  });

  it("uses the all-covered wording and no list when nothing is missing", async () => {
    const { root } = await openCard(
      COVERAGE((coverage) => {
        coverage.covered = [...coverage.supported];
        coverage.missing = [];
        coverage.score = 1;
      }),
    );
    const block = root.querySelector("section.hunter-coverage");
    assert.equal(block.querySelector(".hunter-coverage-line").textContent, "Covers all 4 job requirements you have");
    assert.equal(block.querySelector("ul"), null);
    assert.equal(block.querySelector(".hunter-hint"), null);
  });

  it("renders nothing when coverage is absent, null or has no supported terms", async () => {
    for (const value of [
      detail(),
      detail((v) => {
        v.package.verification = { coverage: null };
      }),
      detail((v) => {
        delete v.package.verification;
      }),
      COVERAGE((coverage) => {
        coverage.supported = [];
        coverage.covered = [];
        coverage.missing = [];
      }),
    ]) {
      const { root } = await openCard(value);
      assert.ok(root.querySelector(".hunter-diff-bar"), "the card still renders");
      assert.equal(root.querySelector(".hunter-coverage"), null);
    }
  });

  it("sets a hostile missing term as literal text, never markup", async () => {
    const term = "<img src=x onerror=alert(1)>";
    const { root } = await openCard(
      COVERAGE((coverage) => {
        coverage.missing = [term];
      }),
    );
    const list = root.querySelector("ul.hunter-coverage-missing");
    assert.equal(root.querySelector(".hunter-coverage img"), null, "no img element");
    assert.equal(list.querySelector("li").textContent, term);
    assert.equal(list.querySelector("li").children.length, 0);
  });
});

describe("tailoring (R35)", () => {
  it('lists the masters under Base resume, defaults to "", and keeps the body exact', async () => {
    route("GET /api/hunter/documents", ok(MASTERS));
    route("POST /api/hunter/applications/app1/tailor", ok({}));
    const { root } = await openCard(
      detail((value) => {
        value.application.master_document_id = "m2";
      }),
    );
    const form = root.querySelector(".hunter-actions form");
    const base = form.querySelector('select[name="master_document_id"]');
    assert.deepEqual(
      [...base.options].map((option) => [option.value, option.textContent]),
      [
        ["", "Default resume"],
        ["m1", "Data resume (default)"],
        ["m2", "platform.pdf"],
      ],
    );
    assert.equal(base.value, "", "never preselects the app's master or the active one");
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/tailor")[0]), { version: 3, rewrite_level: 3 });
  });

  it("sends master_document_id only when a master is picked", async () => {
    route("GET /api/hunter/documents", ok(MASTERS));
    route("POST /api/hunter/applications/app1/tailor", ok({}));
    const { root } = await openCard(detail());
    const form = root.querySelector(".hunter-actions form");
    form.querySelector('select[name="master_document_id"]').value = "m2";
    form.querySelector('select[name="rewrite_level"]').value = "1";
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/tailor")[0]), {
      version: 3,
      master_document_id: "m2",
      rewrite_level: 1,
    });
  });

  it("labels the rewrite levels in words", async () => {
    const { root } = await openCard(detail());
    const level = root.querySelector('select[name="rewrite_level"]');
    assert.equal(level.querySelector('option[value="2"]').textContent, "L2 · Reword to the posting");
  });

  it("says a failed tailoring inline, reloads the card and tells Home", async () => {
    let changes = 0;
    route("POST /api/hunter/applications/app1/tailor", fail(502, "tailoring_failed"));
    const { root } = await openCard(detail(), {
      onChanged: () => {
        changes += 1;
      },
    });
    submit(root.querySelector(".hunter-actions form"));
    await settle();
    assert.equal(find("GET", "/api/hunter/applications/app1").length, 2, "the card reloaded");
    assert.match(root.querySelector('[role="alert"]').textContent, /Tailoring failed/);
    assert.equal(changes, 1, "Home reloads to show the parked status");
  });
});

describe("outcomes and confirms (R35)", () => {
  const submitted = (outcomes) =>
    detail((value) => {
      value.application.status = "submitted";
      value.package = null;
      value.allowed_actions = ["outcome", "skip"];
      if (outcomes === undefined) delete value.allowed_outcomes;
      else value.allowed_outcomes = outcomes;
    });

  it("offers only allowed_outcomes, with status labels", async () => {
    const { root } = await openCard(submitted(["interviewing", "rejected"]));
    const options = [...root.querySelectorAll('select[name="outcome"] option')].map((option) => [
      option.value,
      option.textContent,
    ]);
    assert.deepEqual(options, [
      ["interviewing", "Interviewing"],
      ["rejected", "Rejected"],
    ]);
    assert.ok(
      root.querySelector(".hunter-outcome .admin-btn--primary"),
      "Record outcome is the main action once submitted",
    );
  });

  it("offers every outcome when the field is absent, and none when it is empty", async () => {
    const all = await openCard(submitted(undefined));
    assert.equal(all.root.querySelectorAll('select[name="outcome"] option').length, 5);
    const none = await openCard(submitted([]));
    assert.equal(none.root.querySelector('select[name="outcome"]'), null);
    assert.equal(byText(none.root, "button", "Record outcome"), undefined);
  });

  it("confirms a rejected outcome, and a cancel sends nothing", async () => {
    route("POST /api/hunter/applications/app1/outcome", ok({}));
    const { root } = await openCard(submitted(["interviewing", "rejected"]));
    root.querySelector('select[name="outcome"]').value = "rejected";
    click(byText(root, "button", "Record outcome"));
    assert.match(document.querySelector(".confirm-modal").textContent, /Rejected/);
    click(cancelButton());
    await settle();
    assert.equal(find("POST", "/api/hunter/applications/app1/outcome").length, 0);

    click(byText(root, "button", "Record outcome"));
    click(confirmButton());
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/outcome")[0]), {
      outcome: "rejected",
      version: 3,
    });
  });

  it("confirms Skip, and a cancel sends nothing", async () => {
    route("POST /api/hunter/applications/app1/skip", ok({}));
    const { root } = await openCard(detail());
    click(byText(root, "button", "Skip"));
    assert.match(document.querySelector(".confirm-modal").textContent, /Skip this job\?/);
    assert.match(document.querySelector(".confirm-modal").textContent, /It moves to Closed/);
    assert.ok(confirmButton().classList.contains("is-destructive"));
    click(cancelButton());
    await settle();
    assert.equal(find("POST", "/api/hunter/applications/app1/skip").length, 0);

    click(byText(root, "button", "Skip"));
    click(confirmButton());
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/skip")[0]), { version: 3 });
  });

  it('confirms "I applied" without the destructive styling', async () => {
    route("POST /api/hunter/applications/app1/applied", ok({}));
    const { root } = await openCard(
      detail((value) => {
        value.application.status = "awaiting_submission";
        value.allowed_actions = ["applied", "skip"];
      }),
    );
    const applied = byText(root, "button", "I applied");
    assert.ok(applied.classList.contains("admin-btn--primary"));
    click(applied);
    assert.match(document.querySelector(".confirm-modal").textContent, /keeps this resume as the record/);
    assert.equal(confirmButton().classList.contains("is-destructive"), false);
    click(confirmButton());
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/applied")[0]), { version: 3 });
  });
});

describe("loading, errors and Esc (R35)", () => {
  it("offers Close and Retry while loading", async () => {
    let release;
    route(
      "GET /api/hunter/applications/app1",
      () =>
        new Promise((resolve) => {
          release = () => resolve(ok(detail()));
        }),
    );
    const root = container();
    const opening = createReview(root, {}).open("app1");
    await settle();
    assert.ok(byText(root, "button", "Close"));
    assert.ok(byText(root, "button", "Retry"));
    release();
    await opening;
  });

  it("offers Close and Retry on an error, and Retry refetches", async () => {
    route("GET /api/hunter/applications/app1", [fail(500), ok(detail())]);
    const root = container();
    const review = createReview(root, {});
    await review.open("app1");
    assert.ok(root.querySelector('[role="alert"]'));
    assert.ok(byText(root, "button", "Close"));
    click(byText(root, "button", "Retry"));
    await settle();
    assert.equal(find("GET", "/api/hunter/applications/app1").length, 2);
    assert.match(root.textContent, /Resume changes/);

    click(byText(root, "button", "Close"));
    assert.equal(root.hidden, true);
  });

  it("closes on Esc from inside the card and returns focus to the re-rendered tile", async () => {
    const board = container();
    const tile = document.createElement("button");
    tile.className = "hunter-tile-btn";
    tile.dataset.applicationId = "app1";
    board.appendChild(tile);
    tile.focus();
    const { root } = await openCard(detail());
    assert.equal(document.activeElement, root.querySelector(".hunter-review-title"));

    // The board re-renders while the card is open: the old tile is gone.
    const fresh = tile.cloneNode(true);
    tile.replaceWith(fresh);

    escape(document.body);
    assert.equal(root.hidden, false, "Esc is handled on the card, not the document");
    escape(document.activeElement, { handled: true });
    assert.equal(root.hidden, false, "an Esc another handler took is ignored");

    escape(document.activeElement);
    assert.equal(root.hidden, true);
    assert.equal(document.activeElement, fresh);
    board.remove();
  });

  it("stays open on Esc while the job-description box has text, and focuses it", async () => {
    const { root } = await openCard(
      detail((value) => {
        value.application.status = "needs_input";
        value.application.block_reason = "jd_text_required";
        value.package = null;
        value.allowed_actions = ["tailor", "skip"];
      }),
    );
    const jd = root.querySelector('textarea[name="jd_text"]');
    jd.value = "Some pasted text";
    root.querySelector(".hunter-review-title").focus();
    escape(document.activeElement);
    assert.equal(root.hidden, false);
    assert.equal(document.activeElement, jd);

    jd.value = "";
    escape(jd);
    assert.equal(root.hidden, true);
  });
});

describe("Phase 2 states (R85)", () => {
  it("says when a scheduled card goes, that Hunter submits it, and offers Unschedule", async () => {
    route("POST /api/hunter/applications/app1/unschedule", ok({}));
    const value = detail((v) => {
      v.application.status = "scheduled";
      v.allowed_actions = ["unschedule", "skip"];
      v.executor = "form_bot";
      v.scheduled_at = "2026-10-08T14:30:00Z";
    });
    const { root } = await openCard(value);
    const next = root.querySelector(".hunter-next");
    assert.match(next.querySelector(".hunter-next-text").textContent, /^Scheduled for .+2026/);
    const who = next.querySelector(".hunter-executor");
    assert.equal(who.dataset.executor, "hunter");
    assert.match(who.textContent, /^Hunter will submit this at .+2026/);

    click(root.querySelector("#hunter-unschedule"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/unschedule")[0]), { version: 3 });
    assert.equal(
      document.getElementById("hunter-status").textContent,
      "Taken off the schedule. It is back in Ready for review.",
    );
  });

  it('says "You submit" when the executor is the user', async () => {
    const { root } = await openCard(detail());
    const who = root.querySelector(".hunter-executor");
    assert.equal(who.dataset.executor, "user");
    assert.match(who.textContent, /^You submit/);
  });

  it("explains submit_uncertain and resolves it either way behind a confirm", async () => {
    route("POST /api/hunter/applications/app1/resolve-uncertain", ok({}));
    const value = detail((v) => {
      v.application.status = "submit_uncertain";
      v.allowed_actions = ["resolve_uncertain"];
      v.executor = "form_bot";
    });
    const { root } = await openCard(value);
    assert.match(root.querySelector(".hunter-next-text").textContent, /saw no confirmation/);
    assert.equal(root.querySelector(".hunter-executor"), null, "past submission, nobody is named");

    click(byText(root, "button", "It was submitted"));
    assert.match(document.querySelector(".confirm-modal").textContent, /Mark it as submitted\?/);
    assert.equal(confirmButton().classList.contains("is-destructive"), false, "not styled as destructive");
    click(cancelButton());
    await settle();
    assert.equal(find("POST", "/api/hunter/applications/app1/resolve-uncertain").length, 0);

    click(byText(root, "button", "It was not submitted"));
    assert.ok(confirmButton().classList.contains("is-destructive"));
    click(confirmButton());
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/resolve-uncertain")[0]), {
      outcome: "not_submitted",
      version: 3,
    });

    route("GET /api/hunter/applications/app1", () => ok(value));
    click(byText(root, "button", "It was submitted"));
    click(confirmButton());
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/resolve-uncertain")[1]), {
      outcome: "submitted",
      version: 3,
    });
  });

  it("labels the new event types and the worker actor in the history", async () => {
    const value = detail((v) => {
      v.events = [
        {
          id: 1,
          event_type: "auto_approved",
          from_status: null,
          to_status: null,
          actor: "system",
          reason_code: null,
          created_at: "2026-10-07T10:00:00Z",
        },
        {
          id: 2,
          event_type: "lease_claimed",
          from_status: null,
          to_status: null,
          actor: "worker",
          reason_code: null,
          created_at: "2026-10-07T11:00:00Z",
        },
        {
          id: 3,
          event_type: "submit_clicked",
          from_status: null,
          to_status: null,
          actor: "worker",
          reason_code: null,
          created_at: "2026-10-07T11:01:00Z",
        },
        {
          id: 4,
          event_type: "transition",
          from_status: "submitting",
          to_status: "submit_uncertain",
          actor: "worker",
          reason_code: "confirmation_missing",
          created_at: "2026-10-07T11:02:00Z",
        },
      ];
    });
    const { root } = await openCard(value);
    const text = root.querySelector(".hunter-events").textContent;
    assert.match(text, /Approved automatically · by Hunter/);
    assert.match(text, /Hunter started submitting · by Hunter's browser/);
    assert.match(text, /Hunter clicked submit/);
    assert.match(text, /Submitting → Submission unconfirmed/);
    assert.match(text, /The employer showed no confirmation/);
    assert.doesNotMatch(text, /lease_claimed|submit_clicked|auto_approved|worker\b/);
  });
});

describe("Phase 3 links and sponsor chip (R122, R123, R125)", () => {
  const LOOKUP = (over = {}) => ({
    data_loaded: true,
    imports: [{ source: "uscis_hub", fiscal_year: 2025, imported_at: "2026-01-01T00:00:00Z", employers: 10 }],
    company: "Acme",
    company_key: "acme",
    match: "exact",
    employers: [
      {
        name_key: "acme",
        display_name: "ACME <b>INC</b>",
        state: "CA",
        match: "exact",
        approvals: 140,
        denials: 2,
        initial_approvals: 40,
        initial_denials: 1,
        continuing_approvals: 100,
        continuing_denials: 1,
        lca_certified: 50,
        lca_denied: 0,
        lca_withdrawn: 1,
        wage_median: 150000,
        top_titles: [],
        years: [
          {
            source: "uscis_hub",
            fiscal_year: 2025,
            initial_approvals: 30,
            initial_denials: 0,
            continuing_approvals: 90,
            continuing_denials: 0,
            lca_certified: 0,
            lca_denied: 0,
            lca_withdrawn: 0,
            wage_median: null,
          },
          {
            source: "dol_lca",
            fiscal_year: 2025,
            initial_approvals: 0,
            initial_denials: 0,
            continuing_approvals: 0,
            continuing_denials: 0,
            lca_certified: 48,
            lca_denied: 0,
            lca_withdrawn: 1,
            wage_median: 150000,
          },
        ],
      },
    ],
    disclaimer: "Public data; not legal advice.",
    ...over,
  });

  async function openWith({ lookup = LOOKUP(), contacts = { items: [{ id: "c1" }, { id: "c2" }] } } = {}) {
    route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
    route("GET /api/hunter/sponsors/lookup", () => (lookup ? ok(lookup) : fail(500)));
    route("GET /api/hunter/contacts", () => (contacts ? ok(contacts) : fail(500)));
    const opened = { network: [], prep: [] };
    const root = container();
    const review = createReview(root, {
      openNetwork: (filter) => opened.network.push(filter),
      openPrep: (id) => opened.prep.push(id),
    });
    const first = review.open("app1");
    return { root, review, opened, first };
  }

  it("renders the card before the lookups answer, then fills the slot", async () => {
    let release;
    route("GET /api/hunter/applications/app1", () => ok(DETAIL()));
    route(
      "GET /api/hunter/sponsors/lookup",
      () =>
        new Promise((resolve) => {
          release = () => resolve(ok(LOOKUP()));
        }),
    );
    route("GET /api/hunter/contacts", ok({ items: [{ id: "c1" }] }));
    const root = container();
    await createReview(root, { openPrep: () => {}, openNetwork: () => {} }).open("app1");
    assert.ok(root.querySelector(".hunter-review-title"), "the card is up");
    assert.equal(root.querySelector(".hunter-sponsor"), null);
    assert.equal(root.querySelector(".hunter-review-people"), null, "contacts wait on lookup");
    release();
    await settle();
    assert.ok(root.querySelector(".hunter-sponsor"));
    assert.match(root.querySelector(".hunter-review-people").textContent, /You know 1 person at Acme/);
  });

  it("shows the sponsor chip with the newest year, the sources and the disclaimer, as text", async () => {
    const { root, first } = await openWith();
    await first;
    await settle();
    const chip = root.querySelector(".hunter-sponsor");
    assert.equal(chip.querySelector(".admin-badge").textContent, "H-1B sponsor");
    const detail = chip.querySelector(".hunter-sponsor-detail").textContent;
    assert.match(detail, /ACME <b>INC<\/b> \(CA\)/);
    assert.match(detail, /FY2025: 120 H-1B approvals \(USCIS H-1B Employer Data Hub\)/);
    assert.match(detail, /FY2025: 48 LCAs certified \(DOL LCA disclosure data\)/);
    assert.equal(chip.querySelector("b"), null);
    assert.equal(chip.querySelector("small").textContent, "Public data; not legal advice.");
    assert.equal(find("GET", "/api/hunter/sponsors/lookup")[0].url.searchParams.get("application_id"), "app1");
  });

  it("labels likely and none, and shows nothing without data or on a failure", async () => {
    let card = await openWith({ lookup: LOOKUP({ match: "likely" }) });
    await card.first;
    await settle();
    assert.equal(card.root.querySelector(".hunter-sponsor .admin-badge").textContent, "Likely H-1B sponsor");

    card = await openWith({ lookup: LOOKUP({ match: "none", employers: [] }) });
    await card.first;
    await settle();
    assert.equal(card.root.querySelector(".hunter-sponsor .admin-badge").textContent, "No sponsor record");
    assert.match(card.root.querySelector(".hunter-sponsor").textContent, /No match for Acme/);

    card = await openWith({ lookup: LOOKUP({ data_loaded: false, imports: [], match: "none", employers: [] }) });
    await card.first;
    await settle();
    assert.equal(card.root.querySelector(".hunter-sponsor"), null);
    assert.ok(card.root.querySelector(".hunter-review-people"), "the company key still finds contacts");

    card = await openWith({ lookup: null });
    await card.first;
    await settle();
    assert.equal(card.root.querySelector(".hunter-sponsor"), null);
    assert.ok(card.root.querySelector(".hunter-review-people"), "contacts do not wait on the sponsor lookup");
    assert.equal(card.root.querySelector('[role="alert"]'), null, "advisory: a failed lookup says nothing");
  });

  it('links "You know N people" to Network filtered by company_key', async () => {
    const { root, opened, first } = await openWith();
    await first;
    await settle();
    assert.equal(find("GET", "/api/hunter/contacts")[0].url.searchParams.get("company_key"), "acme");
    const people = root.querySelector(".hunter-review-people");
    assert.match(people.textContent, /You know 2 people at Acme/);
    click(people);
    assert.deepEqual(opened.network, [{ company_key: "acme", company: "Acme" }]);
    assert.equal(root.hidden, true, "the card closes");
  });

  it("says nothing about people when there are none", async () => {
    const { root, first } = await openWith({ contacts: { items: [] } });
    await first;
    await settle();
    assert.equal(root.querySelector(".hunter-review-people"), null);
  });

  it("keeps the slot across a reload without asking again", async () => {
    const { root, review, first } = await openWith();
    await first;
    await settle();
    await review.open("app1");
    await settle();
    assert.equal(find("GET", "/api/hunter/sponsors/lookup").length, 1);
    assert.ok(root.querySelector(".hunter-sponsor"));
  });
});

/* R15 (.claude/specs/2026-10-22-hunter-board-corrections.md): "Undo last
   move" and "Reopen as" on the card, both through its act(). */
describe("undo and reopen on the card (R15)", () => {
  const closed = (status, moves, actions = ["reopen"]) =>
    detail((value) => {
      value.application.status = status;
      value.application.allowed_moves = moves;
      value.package = null;
      value.allowed_actions = actions;
    });

  it('offers "Undo last move" only when allowed, posts the version and reloads with a note', async () => {
    route("POST /api/hunter/applications/app1/undo", ok({}));
    const none = await openCard(closed("interviewing", ["offer"], ["outcome"]));
    assert.equal(byText(none.root, "button", "Undo last move"), undefined);

    const { root } = await openCard(closed("skipped", ["queued"], ["reopen", "undo"]));
    const loads = find("GET", "/api/hunter/applications/app1").length;
    click(byText(root, "button", "Undo last move"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/undo")[0]), { version: 3 });
    assert.equal(find("GET", "/api/hunter/applications/app1").length, loads + 1, "the card reloaded");
    assert.match(root.querySelector(".hunter-msg--ok").textContent, /Move undone\./);
  });

  it("reloads the card on undo_not_available and says why in words", async () => {
    route("POST /api/hunter/applications/app1/undo", fail(409, "undo_not_available"));
    const { root } = await openCard(closed("skipped", ["queued"], ["reopen", "undo"]));
    const loads = find("GET", "/api/hunter/applications/app1").length;
    click(byText(root, "button", "Undo last move"));
    await settle();
    assert.equal(find("GET", "/api/hunter/applications/app1").length, loads + 1, "the card reloaded");
    assert.match(root.querySelector('[role="alert"]').textContent, /can no longer be undone/);
  });

  it('reopens a closed job through a labelled "Reopen as" select of status labels', async () => {
    route("POST /api/hunter/applications/app1/move", ok({}));
    const { root } = await openCard(closed("rejected", ["submitted", "interviewing", "withdrawn"]));
    const choice = root.querySelector('.hunter-actions form.hunter-form--inline select[name="to"]');
    assert.equal(document.querySelector(`label[for="${choice.id}"]`).textContent, "Reopen as");
    assert.deepEqual(
      [...choice.options].map((option) => [option.value, option.textContent]),
      [
        ["submitted", "Submitted"],
        ["interviewing", "Interviewing"],
        ["withdrawn", "Withdrawn"],
      ],
    );
    choice.value = "interviewing";
    submit(choice.form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/applications/app1/move")[0]), { to: "interviewing", version: 3 });
    assert.match(root.querySelector(".hunter-msg--ok").textContent, /Reopened as Interviewing\./);
  });

  it("offers no Reopen form without allowed_moves or without the action", async () => {
    const empty = await openCard(closed("skipped", []));
    assert.equal(empty.root.querySelector('select[name="to"]'), null);
    assert.equal(byText(empty.root, "button", "Reopen"), undefined);
    const notAllowed = await openCard(closed("skipped", ["queued"], []));
    assert.equal(notAllowed.root.querySelector('select[name="to"]'), null);
  });
});

/* R13 (.claude/specs/2026-10-27-hunter-autonomy-and-site-theme.md): an
   Autonomous approval's `auto_approved` event lists the claims it sent
   unconfirmed; the card shows them as plain text. */
describe("claims an Autonomous approval sent (R13)", () => {
  const approved = (details) => ({
    id: 7,
    event_type: "auto_approved",
    from_status: null,
    to_status: null,
    actor: "system",
    reason_code: null,
    created_at: "2026-10-27T10:00:00Z",
    details,
  });

  it('says "Sent with N unconfirmed claims" and lists each claim as literal text', async () => {
    const value = detail((v) => {
      v.events = [
        {
          id: 6,
          event_type: "transition",
          from_status: "queued",
          to_status: "ready_for_review",
          actor: "system",
          reason_code: null,
          created_at: "2026-10-27T09:00:00Z",
          details: null,
        },
        approved({
          autonomous: true,
          unconfirmed_claims: [
            { id: "c1", text: "<img src=x onerror=alert(1)>Led Kafka", reason: "leadership_not_in_master" },
            { id: "c2", text: "Flink", reason: "skill_not_in_master" },
          ],
        }),
      ];
    });
    const { root } = await openCard(value);
    const section = root.querySelector(".hunter-sent-claims");
    assert.ok(section, "the section renders");
    assert.equal(section.querySelector("h3").textContent, "Sent with 2 unconfirmed claims");
    assert.equal(section.getAttribute("aria-labelledby"), section.querySelector("h3").id);
    const texts = [...section.querySelectorAll("li .hunter-claim-text")].map((node) => node.textContent);
    assert.deepEqual(texts, ["<img src=x onerror=alert(1)>Led Kafka", "Flink"]);
    assert.equal(section.querySelector("img"), null, "the XSS term stays text");
    assert.match(section.textContent, /Skill not in master/);
  });

  it("says one claim in the singular, and shows nothing for a non-autonomous approval", async () => {
    const one = await openCard(
      detail((v) => {
        v.events = [
          approved({
            autonomous: true,
            unconfirmed_claims: [{ id: "c1", text: "Flink", reason: "skill_not_in_master" }],
          }),
        ];
      }),
    );
    assert.equal(one.root.querySelector(".hunter-sent-claims h3").textContent, "Sent with 1 unconfirmed claim");

    const plain = await openCard(
      detail((v) => {
        v.events = [approved(null), approved({ autonomous: false, unconfirmed_claims: [{ id: "c1", text: "Flink" }] })];
      }),
    );
    assert.equal(plain.root.querySelector(".hunter-sent-claims"), null);
  });
});

/* R14, R21 (.claude/specs/2026-10-28-hunter-employer-match.md): the employer
   match's label in the facts, and "Switch to employer site" on a late job. */
describe("employer match on the card (R14, R21)", () => {
  const late = (edit = () => {}) =>
    detail((value) => {
      value.application.target = "linkedin";
      value.application.employer_match_state = "late";
      value.application.employer_target = "greenhouse";
      value.posting.target = "linkedin";
      value.posting.employer_match_state = "late";
      value.posting.employer_target = "greenhouse";
      edit(value);
    });
  const switchButton = (root) => root.querySelector("#hunter-employer-switch");

  it("shows the employer label in the facts, and none without a match", async () => {
    const { root } = await openCard(late());
    assert.equal(
      root.querySelector(".hunter-facts .hunter-employer").textContent,
      "LinkedIn → Greenhouse (employer site)",
    );
    const moved = await openCard(
      detail((value) => {
        value.posting.found_on = "indeed";
      }),
    );
    assert.equal(
      moved.root.querySelector(".hunter-facts .hunter-employer").textContent,
      "Indeed → Greenhouse (employer site)",
    );
    const plain = await openCard(detail());
    assert.equal(plain.root.querySelector(".hunter-facts .hunter-employer"), null);
  });

  it("offers the switch only for a late job in Ready for review", async () => {
    const { root } = await openCard(late());
    assert.match(switchButton(root).textContent, /Switch to employer site/);
    const notLate = await openCard(detail());
    assert.equal(switchButton(notLate.root), null);
    const approved = await openCard(
      late((value) => {
        value.application.status = "scheduled";
      }),
    );
    assert.equal(switchButton(approved.root), null);
  });

  it("posts the version and redraws from the returned detail, without reading it again", async () => {
    const after = detail((value) => {
      value.application.status = "queued";
      value.application.target = "greenhouse";
      value.application.found_on = "linkedin";
      value.application.version = 4;
      value.posting.found_on = "linkedin";
      value.package = null;
      value.allowed_actions = ["tailor", "skip"];
    });
    route("POST /api/hunter/applications/app1/employer-switch", ok(after));
    const { root } = await openCard(late());
    const loads = find("GET", "/api/hunter/applications/app1").length;
    click(switchButton(root));
    await settle();
    const posts = find("POST", "/api/hunter/applications/app1/employer-switch");
    assert.equal(posts.length, 1);
    assert.deepEqual(bodyOf(posts[0]), { version: 3 });
    assert.equal(find("GET", "/api/hunter/applications/app1").length, loads, "drawn from the answer");
    assert.equal(switchButton(root), null, "no longer late");
    assert.equal(
      root.querySelector(".hunter-facts .hunter-employer").textContent,
      "LinkedIn → Greenhouse (employer site)",
    );
    assert.match(root.querySelector(".hunter-msg--ok").textContent, /Switched to the employer's site/);
  });

  it("says why in words when the switch is refused", async () => {
    const { MESSAGES } = await import("../js/hunter/hunter-api.js");
    route("POST /api/hunter/applications/app1/employer-switch", fail(409, "invalid_transition"));
    const { root } = await openCard(late());
    click(switchButton(root));
    await settle();
    assert.ok(root.querySelector('[role="alert"]').textContent.includes(MESSAGES.invalid_transition));

    route("POST /api/hunter/applications/app1/employer-switch", fail(503, "employer_unreadable"));
    const again = await openCard(late());
    click(switchButton(again.root));
    await settle();
    assert.ok(again.root.querySelector('[role="alert"]').textContent.includes(MESSAGES.employer_unreadable));
  });
});

describe("outreach drafts in review card", () => {
  it("renders application notes, linkedin dm, and cold email with counts", async () => {
    const detailWithOutreach = DETAIL();
    detailWithOutreach.outreach_drafts = {
      application_note: {
        text: "Principal Data Engineer scaling real-time pricing APIs to 200k/min. Exact structural parallel to your streaming infrastructure.",
        char_count: 125,
        sentence_count: 2,
      },
      linkedin_dm: {
        text: "Hi Jordan, I noticed your search for a Principal Data Engineer. I lead data platform engineering at Nicholas & Co, scaling distributed APIs to 200k executions/min. Open to a brief 10-minute chat?",
        word_count: 32,
      },
      cold_email: {
        subject: "Real-time Event Streaming Architecture & Scale",
        body: "Hi Jordan,\n\nI noticed your team is building out high-throughput distributed pipelines. Here are 3 areas of structural alignment from my background:\n- Real-time pricing API handling 200k exec/min\n- Replaced third-party pricing vendors with in-house platforms\n- Unified customer master data using Zoho MDM\n\nOpen to a brief conversation next week?",
        word_count: 48,
        bullets: [
          "Real-time pricing API handling 200k exec/min",
          "Replaced third-party pricing vendors with in-house platforms",
          "Unified customer master data using Zoho MDM",
        ],
      },
      generated_at: "2026-11-01T21:00:00Z",
    };
    route("GET /api/hunter/applications/app_outreach", () => ok(detailWithOutreach));
    const root = container();
    await createReview(root, {}).open("app_outreach");

    const section = root.querySelector(".hunter-outreach-section");
    assert.ok(section, "outreach section exists");
    assert.match(section.textContent, /Tailored Outreach & Application Notes/);

    const cards = root.querySelectorAll(".hunter-outreach-card");
    assert.equal(cards.length, 3);
    assert.match(cards[0].textContent, /Application Note/);
    assert.match(cards[0].textContent, /125 \/ 400 chars/);
    assert.match(cards[1].textContent, /LinkedIn Recruiter \/ Hiring Manager DM/);
    assert.match(cards[1].textContent, /32 words/);
    assert.match(cards[2].textContent, /Value-Driven Cold Email/);
    assert.match(cards[2].textContent, /Subject:/);

    const mailto = cards[2].querySelector('a[href^="mailto:"]');
    assert.ok(mailto);
    assert.match(mailto.href, /subject=Real-time%20Event%20Streaming/);
  });
});
