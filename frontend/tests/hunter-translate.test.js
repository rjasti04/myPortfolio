import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import {
  useHunterDom,
  settle,
  ok,
  fail,
  find,
  bodyOf,
  route,
  container,
  click,
  submit,
} from "./hunter-test-helpers.js";

/* R119-R121, R124 (.claude/specs/2026-10-03-hunter.md, Revision 4): Resumes'
   Translate & LinkedIn card - the language list in words, a resume or pasted
   text, the check in words with each issue (never blocking), Copy, the Word
   download through a blob, and LinkedIn's headline and About with live
   counts, Copy, the English rendering and the never-posts note. */

useHunterDom();

let createTranslate;
let translationIssues;
let linkedinIssues;

before(async () => {
  ({ createTranslate, translationIssues, linkedinIssues } = await import("../js/hunter/hunter-translate.js"));
});

const MASTERS = [
  { id: "d1", kind: "master_resume", label: "Platform", filename: "p.pdf", active: false },
  { id: "d2", kind: "master_resume", label: "Data", filename: "d.pdf", active: true },
];

const CHECK_OK = {
  passed: true,
  numbers: { missing: [], extra: [] },
  entities: { missing: [] },
  length_ratio: 1.1,
  untranslated: [],
};

function mount(masters = MASTERS) {
  const host = container();
  const log = { denied: 0 };
  const tab = createTranslate({
    onDenied: () => {
      log.denied += 1;
    },
  });
  host.appendChild(tab.node);
  tab.update(masters);
  return { host, tab, log };
}

describe("Hunter translation (R119, R120, R124)", () => {
  it("words every issue of a failed check", () => {
    const issues = translationIssues(
      {
        passed: false,
        numbers: { missing: ["40,000"], extra: ["12"] },
        entities: { missing: ["Acme Corp"] },
        length_ratio: 0.3,
        untranslated: ["Skills", "Projects"],
      },
      "de",
    );
    assert.deepEqual(issues, [
      "Number 40,000 is missing from the translation",
      "Number 12 was added in the translation",
      "‘Acme Corp’ was changed",
      "2 sections were not translated",
      "The translation is much shorter than the original",
    ]);
    assert.deepEqual(translationIssues(CHECK_OK, "de"), []);
    assert.deepEqual(translationIssues({ ...CHECK_OK, passed: false, length_ratio: 0.3 }, "ja"), [
      "The translation is much shorter than the original",
    ]);
  });

  it("labels the twelve languages in words and translates the default resume", async () => {
    const { host } = mount();
    const form = host.querySelector(".hunter-translate-form");
    const options = [...form.querySelectorAll('[name="target_lang"] option')].map((node) => node.textContent);
    assert.equal(options.length, 12);
    assert.ok(options.includes("Chinese (Simplified)") && options.includes("Swedish"));
    assert.equal(form.querySelector('[name="document_id"]').value, "d2", "the default resume is chosen");
    form.querySelector('[name="target_lang"]').value = "de";
    route(
      "POST /api/hunter/translations",
      ok({
        id: "t1",
        kind: "translation",
        source_kind: "document",
        source_document_id: "d2",
        target_lang: "de",
        passed: false,
        check_result: {
          passed: false,
          numbers: { missing: ["40,000"], extra: [] },
          entities: { missing: [] },
          length_ratio: 1,
          untranslated: [],
        },
        created_at: "2026-10-20T10:00:00Z",
        output: { resume: { sections: [] } },
      }),
    );
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/translations")[0]), {
      source: "document",
      target_lang: "de",
      document_id: "d2",
    });
    const result = host.querySelector(".hunter-translate-result");
    assert.match(result.textContent, /Translation into German/);
    assert.match(result.textContent, /Check found issues/);
    assert.match(result.textContent, /Number 40,000 is missing from the translation\./);
    assert.match(result.textContent, /Nothing is blocked/);

    route("GET /api/hunter/translations/t1/docx", ok("PK"));
    const created = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (blob) => {
      created.push(blob);
      return "blob:x";
    };
    URL.revokeObjectURL = () => {};
    try {
      click(result.querySelector(".hunter-translate-docx"));
      await settle();
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
    assert.equal(find("GET", "/api/hunter/translations/t1/docx").length, 1);
    assert.equal(created.length, 1, "saved through a blob");
  });

  it("translates pasted text into a read-only textarea with Copy, and asks for text first", async () => {
    const { host } = mount();
    const form = host.querySelector(".hunter-translate-form");
    const pasted = form.querySelector('input[name="source"][value="text"]');
    pasted.checked = true;
    pasted.dispatchEvent(new Event("change", { bubbles: true }));
    assert.equal(form.querySelector('[name="document_id"]').closest(".hunter-field").hidden, true);
    submit(form);
    await settle();
    assert.equal(find("POST", "/api/hunter/translations").length, 0);
    assert.match(form.querySelector('[role="alert"]').textContent, /Paste the text/);

    form.querySelector('[name="text"]').value = "<b>Hello</b>";
    route(
      "POST /api/hunter/translations",
      ok({
        id: "t2",
        kind: "translation",
        source_kind: "text",
        target_lang: "es",
        passed: true,
        check_result: CHECK_OK,
        output: { text: "<b>Hola</b>" },
      }),
    );
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/translations")[0]), {
      source: "text",
      target_lang: "es",
      text: "<b>Hello</b>",
    });
    const area = host.querySelector('textarea[name="translation"]');
    assert.equal(area.readOnly, true);
    assert.equal(area.value, "<b>Hola</b>");
    assert.equal(host.querySelector(".hunter-translate-result b"), null, "never markup");
    assert.match(host.querySelector(".hunter-translate-result").textContent, /Check passed/);
    assert.equal(host.querySelector(".hunter-translate-docx"), null);
    assert.ok(host.querySelector('.hunter-translate-result button[aria-label="Copy the Spanish translation"]'));
  });

  it("shows a server error such as translation_limit by the form", async () => {
    const { host } = mount();
    route("POST /api/hunter/translations", fail(429, "translation_limit"));
    submit(host.querySelector(".hunter-translate-form"));
    await settle();
    assert.match(
      host.querySelector('.hunter-translate-form [role="alert"]').textContent,
      /most translations allowed today/,
    );
  });
});

describe("Hunter LinkedIn text (R121, R124)", () => {
  const ROW = (text, over = {}) => ({
    id: "l1",
    kind: "linkedin_headline",
    target_lang: "fr",
    passed: true,
    check_result: {
      passed: true,
      numbers: { invented: [] },
      entities: { invented: [] },
      length: { limit: 220, original: 10, truncated: false },
      consistency: null,
    },
    output: { text, english: "Data engineer", tone: "warm", limit: 220 },
    ...over,
  });

  it("words the LinkedIn check", () => {
    assert.deepEqual(
      linkedinIssues(
        {
          passed: false,
          numbers: { invented: ["15"] },
          entities: { invented: ["Google"] },
          length: { limit: 2600, original: 2900, truncated: true },
          consistency: null,
        },
        "About section",
      ),
      [
        "Number 15 is not in your resume",
        "‘Google’ is not in your resume",
        "The About section was too long and was cut to 2,600 characters",
      ],
    );
  });

  it("writes a headline and About with live counts, Copy, the English rendering and the never-posts note", async () => {
    const { host } = mount();
    assert.match(host.querySelector(".hunter-linkedin-note").textContent, /Hunter never posts to LinkedIn/);
    const form = host.querySelector(".hunter-linkedin-form");
    assert.equal(form.querySelector('[name="target_lang"]').value, "en");
    form.querySelector('[name="target_lang"]').value = "fr";
    form.querySelector('[name="tone"]').value = "warm";
    route(
      "POST /api/hunter/linkedin-text",
      ok({
        headline: ROW("Ingénieur données"),
        about: ROW("À propos", {
          kind: "linkedin_about",
          passed: false,
          check_result: {
            passed: false,
            numbers: { invented: ["15"] },
            entities: { invented: [] },
            length: { limit: 2600, original: 8, truncated: false },
            consistency: null,
          },
          output: { text: "À propos", english: "About me", tone: "warm", limit: 2600 },
        }),
      }),
    );
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/linkedin-text")[0]), { target_lang: "fr", tone: "warm" });
    const headline = host.querySelector('.hunter-linkedin-part[data-part="headline"]');
    const area = headline.querySelector("textarea");
    assert.equal(area.value, "Ingénieur données");
    const count = headline.querySelector(".hunter-char-count");
    assert.equal(count.textContent, "17 of 220 characters");
    assert.ok(area.getAttribute("aria-describedby").includes(count.id));
    area.value = "x".repeat(221);
    area.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal(count.textContent, "221 of 220 characters");
    assert.equal(area.getAttribute("aria-invalid"), "true");
    assert.ok(headline.querySelector('button[aria-label="Copy the LinkedIn Headline"]'));
    assert.match(headline.querySelector(".hunter-linkedin-english").textContent, /Data engineer/);
    assert.match(headline.textContent, /Check passed/);
    const about = host.querySelector('.hunter-linkedin-part[data-part="about"]');
    assert.equal(about.querySelector(".hunter-char-count").textContent, "8 of 2,600 characters");
    assert.match(about.textContent, /Number 15 is not in your resume\./);
  });

  it("sends the chosen resume, and words no_master_resume", async () => {
    const { host } = mount();
    const form = host.querySelector(".hunter-linkedin-form");
    form.querySelector('[name="document_id"]').value = "d1";
    route("POST /api/hunter/linkedin-text", fail(409, "no_master_resume"));
    submit(form);
    await settle();
    assert.equal(bodyOf(find("POST", "/api/hunter/linkedin-text")[0]).document_id, "d1");
    assert.match(form.querySelector('[role="alert"]').textContent, /Choose a default resume/);
  });

  it("renders bespoke Liquid Glass dropdowns for LinkedIn options with custom listbox menus", () => {
    const { host } = mount();
    const form = host.querySelector(".hunter-linkedin-form");
    const toneWrap = form.querySelector('[name="tone"]').closest(".hunter-select-wrap");
    assert.ok(toneWrap, "toneWrap exists");
    const trigger = toneWrap.querySelector(".hunter-select-trigger");
    const menu = toneWrap.querySelector(".hunter-select-menu");
    assert.ok(trigger, "trigger exists");
    assert.ok(menu, "menu exists");
    assert.equal(trigger.getAttribute("role"), "combobox");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(menu.hidden, true);
    assert.equal(toneWrap.querySelector(".hunter-select-label").textContent.trim(), "Neutral");

    // Click trigger opens menu
    trigger.click();
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(menu.hidden, false);

    // Pick "Confident"
    const confidentItem = menu.querySelector('.hunter-select-item[data-value="confident"]');
    assert.ok(confidentItem, "confident option exists");
    confidentItem.click();

    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(form.querySelector('[name="tone"]').value, "confident");
    assert.equal(toneWrap.querySelector(".hunter-select-label").textContent.trim(), "Confident");
    assert.equal(confidentItem.getAttribute("aria-selected"), "true");
  });
});
