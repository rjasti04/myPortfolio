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

/* R123 (.claude/specs/2026-10-03-hunter.md, Revision 4): the Prep tab -
   choosing an application, a practice session question by question, the
   summary, and a cited company brief - driven against a stubbed fetch. */

useHunterDom();

let createPrep;
let quoteWindow;
before(async () => {
  ({ createPrep, quoteWindow } = await import("../js/hunter/hunter-prep.js"));
});

const APPS = {
  items: [
    { id: "a1", title: "Data Engineer", company: "Acme <b>Co</b>", status: "submitted" },
    { id: "a2", title: "Analyst", company: null, status: "tailored" },
  ],
  counts: {},
};

const SESSION = (over = {}) => ({
  id: "s1",
  application_id: "a1",
  kind: "behavioral",
  status: "active",
  questions: [
    { id: "q1", text: "Tell me about a <b>conflict</b>.", competency: "Collaboration" },
    { id: "q2", text: "Describe a failure.", competency: "Ownership" },
  ],
  turns: [],
  summary: null,
  created_at: "2026-10-19T10:00:00Z",
  completed_at: null,
  ...over,
});

const TURN = {
  question_id: "q1",
  answer: "I listened.",
  answered_at: "2026-10-19T10:05:00Z",
  feedback: {
    strengths: ["Clear <i>situation</i>"],
    improvements: ["Quantify the result"],
    score: 4,
    outline_hint: "Situation, task, action, result.",
  },
};

const BRIEF = {
  id: "b1",
  application_id: "a1",
  company_name: "Acme",
  status: "ready",
  dropped: 1,
  created_at: "2026-10-19T10:00:00Z",
  sources: [
    {
      id: "S1",
      kind: "job_description",
      title: "Job description",
      url: null,
      text: "We build streaming pipelines.\nOur  TEAM ships Kafka services <script>x</script> every week.",
    },
    {
      id: "S2",
      kind: "note",
      title: "Glassdoor",
      url: "https://example.com/acme",
      text: "Engineers praise the on-call rota.",
    },
  ],
  sections: [
    {
      heading: "What they do",
      bullets: [
        { text: "Ships Kafka services weekly", source_id: "S1", quote: "our team ships kafka services" },
        { text: "Good on-call", source_id: "S2", quote: "praise the on-call rota" },
      ],
    },
  ],
};

async function mount({ sessions = [], briefs = [], choose = "a1" } = {}) {
  route("GET /api/hunter/applications", ok(APPS));
  route("GET /api/hunter/prep/sessions", () => ok({ items: sessions }));
  route("GET /api/hunter/prep/briefs", () => ok({ items: briefs }));
  const host = container();
  const said = [];
  const prep = createPrep(host, { announce: (text) => said.push(text) });
  if (choose) prep.choose(choose);
  await prep.load();
  await settle();
  return { host, prep, said };
}

describe("Prep: the application (R123)", () => {
  it("lists the applications as text, says Practice, and loads nothing more until one is chosen", async () => {
    const { host } = await mount({ choose: null });
    const picker = host.querySelector("#hunter-prep-application");
    assert.equal(document.querySelector(`label[for="${picker.id}"]`).textContent, "Application");
    assert.deepEqual(
      [...picker.options].map((option) => option.textContent),
      ["Choose an application", "Data Engineer · Acme <b>Co</b>", "Analyst"],
    );
    assert.equal(host.querySelector("b"), null);
    assert.match(host.querySelector('[role="note"]').textContent, /Practice/);
    assert.match(host.querySelector('[role="note"]').textContent, /never writes an answer for you/);
    assert.equal(find("GET", "/api/hunter/prep/sessions").length, 0);

    picker.value = "a2";
    picker.dispatchEvent(new dom.window.Event("change"));
    await settle();
    assert.equal(find("GET", "/api/hunter/prep/sessions")[0].url.searchParams.get("application_id"), "a2");
    assert.equal(find("GET", "/api/hunter/prep/briefs")[0].url.searchParams.get("application_id"), "a2");
  });

  it("choose() before the first load picks that application", async () => {
    const { host } = await mount({ choose: "a1" });
    assert.equal(host.querySelector("#hunter-prep-application").value, "a1");
    assert.match(host.querySelector("#hunter-prep-sessions .admin-card-title").textContent, /Practice sessions/);
    assert.equal(document.activeElement, host.querySelector("#hunter-prep-sessions .admin-card-title"));
  });
});

describe("Prep: practice sessions (R123)", () => {
  it("starts a session of a kind and length, answers in a labelled textarea, shows feedback as text", async () => {
    const { host, said } = await mount();
    const start = host.querySelector(".hunter-prep-start");
    const kind = start.querySelector('[name="kind"]');
    assert.deepEqual(
      [...kind.options].map((option) => option.textContent),
      ["Behavioral", "Technical", "Role fit"],
    );
    const count = start.querySelector('[name="question_count"]');
    assert.deepEqual(
      [...count.options].map((option) => option.value),
      ["3", "4", "5", "6", "7", "8"],
    );
    assert.equal(count.value, "5");
    kind.value = "technical";
    count.value = "3";
    route("POST /api/hunter/prep/sessions", ok(SESSION({ kind: "technical" })));
    submit(start);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/prep/sessions")[0]), {
      application_id: "a1",
      kind: "technical",
      question_count: 3,
    });

    const view = host.querySelector("#hunter-prep-session");
    assert.match(view.querySelector(".admin-card-title").textContent, /Practice: Technical interview/);
    assert.equal(view.querySelector(".hunter-prep-question").textContent, "Tell me about a <b>conflict</b>.");
    assert.equal(view.querySelector("b"), null);
    assert.match(view.textContent, /Question 1 of 2/);
    const answer = view.querySelector('textarea[name="answer"]');
    assert.equal(document.querySelector(`label[for="${answer.id}"]`).textContent, "Your answer");

    submit(view.querySelector(".hunter-prep-answer-form"));
    assert.equal(answer.getAttribute("aria-invalid"), "true");
    assert.match(view.querySelector('[role="alert"]').textContent, /Write your answer first/);

    answer.value = "  I listened.  ";
    route("POST /api/hunter/prep/sessions/s1/answers", ok(TURN));
    submit(view.querySelector(".hunter-prep-answer-form"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/prep/sessions/s1/answers")[0]), {
      question_id: "q1",
      answer: "I listened.",
    });
    const feedback = host.querySelector(".hunter-prep-feedback");
    assert.match(feedback.textContent, /Score: 4 of 5/);
    assert.match(feedback.textContent, /Clear <i>situation<\/i>/);
    assert.match(feedback.textContent, /Quantify the result/);
    assert.match(feedback.textContent, /Situation, task, action, result/);
    assert.equal(feedback.querySelector("i"), null);
    assert.equal(document.activeElement, feedback);
    assert.ok(said.some((text) => /Feedback ready/.test(text)));
    assert.equal(byText(host, "button", "Get new feedback").type, "submit", "answering again replaces it");
  });

  it("moves between questions and finishes with the summary", async () => {
    const { host, said } = await mount({
      sessions: [
        {
          id: "s1",
          application_id: "a1",
          kind: "behavioral",
          status: "active",
          question_count: 2,
          answered: 1,
          mean_score: 4,
          created_at: "2026-10-19T10:00:00Z",
          completed_at: null,
        },
      ],
    });
    route("GET /api/hunter/prep/sessions/s1", ok(SESSION({ turns: [TURN] })));
    click(byText(host, "button", "Continue"));
    await settle();
    assert.match(host.textContent, /Question 2 of 2/, "opens at the first unanswered question");
    click(byText(host, "button", "Previous question"));
    assert.match(host.textContent, /Question 1 of 2/);
    assert.equal(host.querySelector('textarea[name="answer"]').value, "I listened.");

    route(
      "POST /api/hunter/prep/sessions/s1/complete",
      ok({ question_count: 2, answered: 1, mean_score: 4, weakest_competency: "Ownership" }),
    );
    click(byText(host, "button", "Finish practice"));
    await settle();
    const summary = host.querySelector(".hunter-prep-summary");
    assert.match(summary.textContent, /You answered 1 of 2 questions. Mean score: 4 of 5/);
    assert.match(summary.textContent, /Work on next: Ownership/);
    assert.equal(host.querySelector('textarea[name="answer"]'), null, "a finished session takes no answers");
    assert.equal(document.activeElement, summary);
    assert.ok(said.some((text) => /Practice finished/.test(text)));
  });

  it("says a refusal inline in words", async () => {
    const { host } = await mount();
    route("POST /api/hunter/prep/sessions", fail(422, "jd_text_required"));
    submit(host.querySelector(".hunter-prep-start"));
    await settle();
    assert.match(host.querySelector('#hunter-prep-sessions [role="alert"]').textContent, /Paste the job description/);
    route("POST /api/hunter/prep/sessions", fail(429, "prep_limit"));
    submit(host.querySelector(".hunter-prep-start"));
    await settle();
    assert.match(
      host.querySelector('#hunter-prep-sessions [role="alert"]').textContent,
      /most practice sessions allowed today/,
    );
  });
});

describe("Prep: company brief (R123)", () => {
  it("validates notes, posts them with the Wikipedia toggle, and shows cited bullets", async () => {
    const { host } = await mount();
    const form = host.querySelector(".hunter-brief-form");
    const wiki = form.querySelector('[name="include_wikipedia"]');
    assert.equal(wiki.checked, true);
    assert.equal(
      document.querySelector(`label[for="${wiki.id}"]`).textContent,
      "Include the company's Wikipedia summary",
    );
    click(byText(form, "button", "Add a note"));
    const title = form.querySelector('[name="note_title"]');
    assert.equal(document.activeElement, title);
    form.querySelector('[name="note_text"]').value = "Some text";
    submit(form);
    assert.equal(title.getAttribute("aria-invalid"), "true");
    assert.match(form.querySelector('[role="alert"]').textContent, /Note 1: give it a title/);

    title.value = "Glassdoor";
    form.querySelector('[name="note_url"]').value = "http://example.com";
    submit(form);
    assert.match(form.querySelector('[role="alert"]').textContent, /https link/);
    form.querySelector('[name="note_url"]').value = "https://example.com/acme";
    wiki.checked = false;
    route("POST /api/hunter/prep/briefs", ok(BRIEF));
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/prep/briefs")[0]), {
      application_id: "a1",
      include_wikipedia: false,
      notes: [{ title: "Glassdoor", text: "Some text", url: "https://example.com/acme" }],
    });

    const view = host.querySelector("#hunter-prep-brief");
    assert.match(view.querySelector(".admin-card-title").textContent, /Company brief: Acme/);
    assert.match(view.textContent, /1 point was left out/);
    const cites = [...view.querySelectorAll(".hunter-cite-button")];
    assert.deepEqual(
      cites.map((node) => node.textContent),
      ["[S1] Job description", "[S2] Your note: Glassdoor"],
    );
  });

  it("shows the quote highlighted in its source text on activation, as text", async () => {
    const { host } = await mount({
      briefs: [
        {
          id: "b1",
          application_id: "a1",
          company_name: "Acme",
          status: "ready",
          bullets: 2,
          dropped: 1,
          created_at: "2026-10-19T10:00:00Z",
        },
      ],
    });
    route("GET /api/hunter/prep/briefs/b1", ok(BRIEF));
    click(byText(host, "#hunter-prep-briefs button", "Open"));
    await settle();
    const cite = host.querySelector(".hunter-cite-button");
    const panel = document.getElementById(cite.getAttribute("aria-controls"));
    assert.equal(panel.hidden, true);
    click(cite);
    assert.equal(cite.getAttribute("aria-expanded"), "true");
    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelector("mark").textContent, "Our  TEAM ships Kafka services");
    assert.match(panel.querySelector("blockquote").textContent, /We build streaming pipelines/);
    assert.match(panel.querySelector("blockquote").textContent, /<script>x<\/script>/);
    assert.equal(panel.querySelector("script"), null);
    click(cite);
    assert.equal(panel.hidden, true);

    const second = host.querySelectorAll(".hunter-cite-button")[1];
    click(second);
    const link = document.getElementById(second.getAttribute("aria-controls")).querySelector("a");
    assert.equal(link.getAttribute("href"), "https://example.com/acme");
    assert.equal(link.rel, "noopener noreferrer");
  });

  it("says when nothing could be cited", async () => {
    const { host } = await mount();
    route("POST /api/hunter/prep/briefs", ok({ ...BRIEF, status: "empty", sections: [], dropped: 3 }));
    submit(host.querySelector(".hunter-brief-form"));
    await settle();
    assert.match(host.querySelector("#hunter-prep-brief").textContent, /No point in this brief could be traced/);
  });
});

describe("quoteWindow", () => {
  it("folds case and whitespace, keeps a window, and returns null when absent", () => {
    const text = `${"x".repeat(300)} Hello   World ${"y".repeat(300)}`;
    const view = quoteWindow(text, "hello world", 10);
    assert.equal(view.match, "Hello   World");
    assert.equal(view.before, `…${"x".repeat(9)} `);
    assert.equal(view.after, ` ${"y".repeat(9)}…`);
    assert.equal(quoteWindow(text, "absent words"), null);
    assert.equal(quoteWindow(text, "a.b(c"), null, "regex characters are literal");
  });
});

describe("Prep note (R21)", () => {
  it("dismisses the note, remembers it per key, and leaves other tabs' notes alone", async () => {
    localStorage.setItem("hunter.notes.dismissed", JSON.stringify(["searches"]));
    const { host } = await mount();
    const note = host.querySelector(".hunter-searches-note");
    assert.equal(note.hidden, false, "another tab's dismissal does not hide it");
    click(note.querySelector('[aria-label="Hide this note"]'));
    assert.equal(note.hidden, true);
    assert.deepEqual(JSON.parse(localStorage.getItem("hunter.notes.dismissed")), ["searches", "prep"]);
  });
});
