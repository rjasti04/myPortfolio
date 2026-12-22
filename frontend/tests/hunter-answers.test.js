import { describe, it, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  useHunterDom,
  settle,
  ok,
  fail,
  bodyOf,
  find,
  route,
  container,
  click,
  submit,
  dom,
} from "./hunter-test-helpers.js";

/* R37 (.claude/specs/2026-10-03-hunter.md, Revision 2): the Answers tab,
   driven against a stubbed fetch. The catalog entries mirror
   server/services/hunter/question_catalog.json (phrasings and notes trimmed);
   `core` is what GET /hunter/catalog adds from CORE_QUESTION_KEYS. */

useHunterDom();

let createAnswers;
before(async () => {
  ({ createAnswers } = await import("../js/hunter/hunter-answers.js"));
});

const NOTES = {
  work_auth_us: "This yes/no question is lawful before an offer.",
  needs_sponsorship_now: "Employers can lawfully ask this.",
  protected_veteran_status: "Covered federal contractors must invite this pre-offer under VEVRAA (41 CFR 60-300.42).",
  skills_list: "Workday My Experience has a Skills typeahead.",
  desired_employment_type: "Also a bot search filter.",
  arbitration_agreement_acknowledgement: "This is a binding contract and is generally enforceable under the FAA.",
};

const q = (key, rest) => ({
  key,
  voluntary: false,
  truth_critical: false,
  ai_may_draft: false,
  regions: [],
  notes: NOTES[key],
  core: false,
  ...rest,
});

const CATALOG = {
  version: "2026-10",
  count: 6,
  regions: ["US"],
  questions: [
    q("skills_list", {
      category: "experience_skills",
      typical_phrasings: ["Skills"],
      answer_type: "multi_select",
      sensitivity: "standard",
      voluntary: true,
      default_mode: "ask",
      options: null,
    }),
    q("work_auth_us", {
      category: "work_authorization",
      typical_phrasings: ["Are you legally authorized to work in the United States?"],
      answer_type: "boolean",
      sensitivity: "personal",
      truth_critical: true,
      default_mode: "ask",
      options: ["Yes", "No"],
      regions: ["US"],
      core: true,
    }),
    q("needs_sponsorship_now", {
      category: "work_authorization",
      typical_phrasings: ["Do you now require sponsorship for an employment visa (e.g., H-1B)?"],
      answer_type: "boolean",
      sensitivity: "personal",
      truth_critical: true,
      default_mode: "ask",
      options: ["Yes", "No"],
      regions: ["US"],
      core: true,
    }),
    q("protected_veteran_status", {
      category: "eeo_self_id",
      typical_phrasings: ["Veteran Status"],
      answer_type: "single_select",
      sensitivity: "special_category",
      voluntary: true,
      default_mode: "decline",
      options: [
        "I identify as one or more of the classifications of protected veteran",
        "I am not a protected veteran",
        "I don't wish to answer",
      ],
      regions: ["US"],
      core: true,
    }),
    q("desired_employment_type", {
      category: "logistics_availability",
      typical_phrasings: ["What type of employment are you seeking?"],
      answer_type: "multi_select",
      sensitivity: "standard",
      default_mode: "ask",
      options: ["Full-time", "Part-time", "Contract", "Contract-to-hire", "Temporary", "Internship", "Seasonal"],
    }),
    q("arbitration_agreement_acknowledgement", {
      category: "consent_attestation",
      typical_phrasings: [
        "I agree that any claims arising from my application or employment will be resolved by final and binding arbitration",
      ],
      answer_type: "boolean",
      sensitivity: "standard",
      default_mode: "ask",
      options: ["I agree", "I do not agree"],
      regions: ["US"],
    }),
  ],
};

const stored = (question_key, value, extra = {}) => ({
  question_key,
  scope: "global",
  answer_mode: "saved",
  sensitivity: "normal",
  value_kind: "text",
  value,
  question_text: null,
  source: "user",
  use_count: 0,
  last_used_at: null,
  updated_at: "2026-10-06T10:00:00Z",
  ...extra,
});

/** Echoes a PUT back as the stored row, as answers.put_answer does. */
const echo = (call) => {
  const body = bodyOf(call);
  const key = decodeURIComponent(call.url.pathname.split("/").pop());
  return ok(stored(key, body.value ?? null, { answer_mode: body.answer_mode, value_kind: body.value_kind }));
};

let invalidated;
async function mount(items = []) {
  route("GET /api/hunter/catalog", ok(CATALOG));
  route("GET /api/hunter/answers", ok({ items }));
  const root = container();
  invalidated = [];
  const tab = createAnswers(root, {
    getRegions: () => ["US"],
    invalidate: (id) => invalidated.push(id),
    onDenied() {},
  });
  await tab.load();
  return root;
}

const item = (root, key) => root.querySelector(`.hunter-question[data-key="${key}"]`);
const chip = (root, code) => root.querySelector(`.hunter-chip[data-category="${code}"]`);
const typeInto = (node, text) => {
  node.value = text;
  node.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
};
const check = (box) => {
  box.checked = true;
  box.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
};

beforeEach(() => {
  document.getElementById("hunter-status").textContent = "";
});

describe("Answers: order and progress", () => {
  it('lists the key questions first, with "n of N answered"', async () => {
    const root = await mount([stored("work_auth_us", "Yes")]);
    const cards = [...root.querySelectorAll(".admin-card")];
    assert.match(cards[0].querySelector(".admin-card-title").textContent, /Key questions/);
    const keys = [...cards[0].querySelectorAll(".hunter-question")].map((node) => node.dataset.key);
    assert.deepEqual(keys, ["work_auth_us", "needs_sponsorship_now", "protected_veteran_status"]);
    // A special-category key question declines by default, as /hunter/setup counts it.
    assert.equal(cards[0].querySelector(".admin-card-meta").textContent, "2 of 3 answered");
    assert.equal(root.querySelector(".hunter-answers-done"), null);
    assert.ok(!cards[1].querySelector('[data-key="work_auth_us"]'), "a key question is not listed twice");
  });

  it("shows the done state once every key question is answered", async () => {
    const root = await mount([stored("work_auth_us", "Yes")]);
    const form = item(root, "needs_sponsorship_now").querySelector("form");
    check(form.querySelector('input[value="No"]'));
    route("PUT /api/hunter/answers/needs_sponsorship_now", echo);
    submit(form);
    await settle();

    assert.equal(root.querySelector(".hunter-answers-key .admin-card-meta").textContent, "3 of 3 answered");
    assert.match(root.querySelector(".hunter-answers-done").textContent, /All key questions answered/);
    assert.equal(document.getElementById("hunter-status").textContent, "Answer saved.");
    assert.deepEqual(invalidated, ["pipeline"], "the setup checklist recounts");
  });

  it("filters by category chip, with progress text, .is-active and aria-pressed", async () => {
    const root = await mount([stored("desired_employment_type", ["Full-time"], { value_kind: "multi_select" })]);
    const chips = [...root.querySelectorAll(".hunter-chip")];
    assert.deepEqual(
      chips.map((node) => node.textContent),
      ["Location and availability 1/1", "Experience and skills 0/1", "Consents and acknowledgements 0/1"],
    );
    // Opens on the first category with an open question.
    assert.equal(chip(root, "experience_skills").getAttribute("aria-pressed"), "true");

    click(chip(root, "consent_attestation"));
    const active = chip(root, "consent_attestation");
    assert.ok(active.classList.contains("is-active"));
    assert.equal(active.getAttribute("aria-pressed"), "true");
    assert.equal(chip(root, "experience_skills").getAttribute("aria-pressed"), "false");
    assert.ok(!chip(root, "experience_skills").classList.contains("is-active"));
    const shown = [...root.querySelectorAll(".hunter-category-host .hunter-question")].map((node) => node.dataset.key);
    assert.deepEqual(shown, ["arbitration_agreement_acknowledgement"]);
    for (const node of chips) assert.equal(node.tagName, "BUTTON");
  });
});

describe("Answers: controls round-trip", () => {
  it("saves an optionless multi-select textarea as a list, one item per line", async () => {
    const root = await mount();
    click(chip(root, "experience_skills"));
    const textarea = item(root, "skills_list").querySelector("textarea");
    assert.ok(textarea, "a textarea, not a text input");
    assert.match(item(root, "skills_list").textContent, /One per line/);
    typeInto(textarea, "Python\nAustin, TX\n\n  Go  ");
    route("PUT /api/hunter/answers/skills_list", echo);
    submit(item(root, "skills_list").querySelector("form"));
    await settle();

    const sent = bodyOf(find("PUT", "/api/hunter/answers/skills_list")[0]);
    assert.deepEqual(sent, {
      scope: "global",
      answer_mode: "saved",
      value_kind: "multi_select",
      value: ["Python", "Austin, TX", "Go"],
    });
    assert.equal(chip(root, "experience_skills").textContent, "Experience and skills 1/1");
  });

  it("reloads a stored list one per line", async () => {
    const root = await mount([stored("skills_list", ["Python", "Go"], { value_kind: "multi_select" })]);
    click(chip(root, "experience_skills"));
    assert.equal(item(root, "skills_list").querySelector("textarea").value, "Python\nGo");
  });

  it("shows a multi-select with options as checkboxes and saves the checked option texts", async () => {
    const root = await mount();
    click(chip(root, "logistics_availability"));
    const form = item(root, "desired_employment_type").querySelector("form");
    const boxes = [...form.querySelectorAll('input[type="checkbox"]')];
    assert.equal(boxes.length, 7);
    check(boxes.find((box) => box.value === "Full-time"));
    check(boxes.find((box) => box.value === "Contract"));
    route("PUT /api/hunter/answers/desired_employment_type", echo);
    submit(form);
    await settle();

    const sent = bodyOf(find("PUT", "/api/hunter/answers/desired_employment_type")[0]);
    assert.equal(sent.value_kind, "multi_select");
    assert.deepEqual(sent.value, ["Full-time", "Contract"]);
    const reloaded = [...item(root, "desired_employment_type").querySelectorAll("input:checked")].map(
      (box) => box.value,
    );
    assert.deepEqual(reloaded, ["Full-time", "Contract"]);
  });

  it("shows a boolean with options as radios with the option text, and round-trips it", async () => {
    const root = await mount();
    click(chip(root, "consent_attestation"));
    const form = item(root, "arbitration_agreement_acknowledgement").querySelector("form");
    const radios = [...form.querySelectorAll('input[type="radio"]')];
    assert.deepEqual(
      radios.map((radio) => form.querySelector(`label[for="${radio.id}"]`).textContent),
      ["I agree", "I do not agree"],
    );
    check(radios[0]);
    route("PUT /api/hunter/answers/arbitration_agreement_acknowledgement", echo);
    submit(form);
    await settle();

    const sent = bodyOf(find("PUT", "/api/hunter/answers/arbitration_agreement_acknowledgement")[0]);
    assert.equal(sent.value, "I agree");
    assert.equal(item(root, "arbitration_agreement_acknowledgement").querySelector("input:checked").value, "I agree");
  });

  it('reloads a stored "Yes" checked', async () => {
    const root = await mount([stored("work_auth_us", "Yes")]);
    const checked = item(root, "work_auth_us").querySelector("input:checked");
    assert.ok(checked, "the saved answer is selected");
    assert.equal(checked.value, "Yes");
  });

  it('selects "Use this answer" when a value is typed or chosen', async () => {
    const root = await mount();
    click(chip(root, "experience_skills"));
    const form = item(root, "skills_list").querySelector("form");
    const mode = form.querySelector('select[name="answer_mode"]');
    assert.equal(mode.value, "ask");
    assert.equal(mode.selectedOptions[0].textContent, "Ask me each time");
    typeInto(form.querySelector("textarea"), "Python");
    assert.equal(mode.value, "saved");
    assert.equal(mode.selectedOptions[0].textContent, "Use this answer");

    const keyForm = item(root, "work_auth_us").querySelector("form");
    check(keyForm.querySelector('input[value="No"]'));
    assert.equal(keyForm.querySelector('select[name="answer_mode"]').value, "saved");
  });

  it("marks the field aria-invalid on a 422, with the error inline", async () => {
    const root = await mount();
    click(chip(root, "experience_skills"));
    const form = item(root, "skills_list").querySelector("form");
    typeInto(form.querySelector("textarea"), "Python");
    route(
      "PUT /api/hunter/answers/skills_list",
      fail(422, [{ loc: ["body", "value"], msg: "Input should be a valid list", type: "list_type" }]),
    );
    submit(form);
    await settle();

    assert.equal(form.querySelector("textarea").getAttribute("aria-invalid"), "true");
    const alert = form.querySelector('[role="alert"]');
    assert.ok(alert, "the error sits inline on the question");
    assert.match(alert.textContent, /valid list/);
    assert.equal(document.getElementById("hunter-status").textContent, "", "not repeated in the live region");
  });
});

describe("Answers: special-category questions", () => {
  const VALUE = "I am not a protected veteran";

  it("renders no control and no value until Show, and removes both on Hide", async () => {
    const root = await mount([
      stored("protected_veteran_status", VALUE, { sensitivity: "special", value_kind: "select" }),
    ]);
    let node = item(root, "protected_veteran_status");
    assert.equal(node.querySelector("input, select, textarea"), null);
    assert.ok(!node.textContent.includes(VALUE));
    assert.match(node.textContent, /Answered — hidden/);
    assert.match(node.textContent, /Use this answer/);

    click(node.querySelector("button"));
    node = item(root, "protected_veteran_status");
    const checked = node.querySelector("input:checked");
    assert.ok(checked, "the control renders with the value");
    assert.equal(checked.value, VALUE);
    assert.ok(node.textContent.includes(VALUE));
    assert.equal(node.querySelector('input[type="password"]'), null, "no .type flipping");

    click([...node.querySelectorAll("button")].find((btn) => btn.textContent.includes("Hide")));
    node = item(root, "protected_veteran_status");
    assert.equal(node.querySelector("input, select, textarea"), null);
    assert.ok(!node.textContent.includes(VALUE));
  });

  it('says "Not answered" with the default mode when nothing is stored', async () => {
    const root = await mount();
    const node = item(root, "protected_veteran_status");
    assert.match(node.textContent, /Not answered/);
    assert.match(node.textContent, /Decline to answer/);
  });
});

describe("Answers: names and text", () => {
  it("names each control by its question: a label for one control, a legend for a group", async () => {
    const root = await mount();
    click(chip(root, "experience_skills"));
    const textarea = item(root, "skills_list").querySelector("textarea");
    assert.equal(root.querySelector(`label[for="${textarea.id}"]`).textContent, "Skills");

    const group = item(root, "work_auth_us").querySelector("fieldset");
    assert.equal(group.querySelector("legend").textContent, "Are you legally authorized to work in the United States?");

    for (const labelNode of root.querySelectorAll("label[for]")) {
      const target = document.getElementById(labelNode.htmlFor);
      assert.ok(target, `label "${labelNode.textContent}" points at a control`);
      assert.notEqual(target.tagName, "FIELDSET", "no label points at a fieldset");
    }
  });

  it("never shows the catalog notes or a raw code", async () => {
    const root = await mount([
      stored("work_auth_us", "Yes"),
      stored("needs_sponsorship_now", null, { answer_mode: "ask", source: "catalog_default" }),
    ]);
    for (const code of ["experience_skills", "logistics_availability", "consent_attestation"]) {
      click(chip(root, code));
      const text = root.textContent;
      for (const note of Object.values(NOTES)) assert.ok(!text.includes(note), `notes hidden: ${note}`);
      assert.doesNotMatch(text, /\b[a-z]+(?:_[a-z0-9]+)+\b/, "no snake_case code on screen");
    }
    const text = root.textContent;
    assert.match(text, /Ask me each time/);
    assert.match(text, /Catalog default/);
    assert.doesNotMatch(text, /\bsaved\b/);
  });
});

describe("Answers: Save per row (R24)", () => {
  it("is quiet and disabled until the row differs from what is saved, then disabled again after a save", async () => {
    const root = await mount([stored("work_auth_us", "Yes")]);
    const form = item(root, "work_auth_us").querySelector("form");
    const save = form.querySelector('button[type="submit"]');
    assert.ok(save.classList.contains("admin-btn--quiet"));
    assert.equal(save.classList.contains("admin-btn--primary"), false);
    assert.equal(save.disabled, true, "nothing changed yet");
    check(form.querySelector('input[value="No"]'));
    assert.equal(save.disabled, false);
    check(form.querySelector('input[value="Yes"]'));
    assert.equal(save.disabled, true, "back to the saved value");
    check(form.querySelector('input[value="No"]'));
    route("PUT /api/hunter/answers/work_auth_us", echo);
    click(save);
    await settle();
    assert.equal(find("PUT", "/api/hunter/answers/work_auth_us").length, 1);
    const again = item(root, "work_auth_us").querySelector('button[type="submit"]');
    assert.equal(again.disabled, true, "re-disabled after the save");
    assert.notEqual(document.activeElement, document.body, "focus is not dropped");
  });
});
