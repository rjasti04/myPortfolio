import { describe, it, before } from "node:test";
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
  PROFILE,
} from "./hunter-test-helpers.js";

/* R18 (.claude/specs/2026-10-22-hunter-own-bedrock-keys.md): the Profile
   tab's "AI model" section - render, switch, add (with the step-up retry and
   the key field cleared), test, delete and unconfigured - driven against a
   stubbed fetch of the spec's §2 contract. Shared setup is in
   hunter-test-helpers.js. */

useHunterDom();

let createAIKeys;
let createProfile;
let labels;
let MESSAGES;
before(async () => {
  ({ createAIKeys } = await import("../js/hunter/hunter-ai-keys.js"));
  ({ createProfile } = await import("../js/hunter/hunter-profile.js"));
  labels = await import("../js/hunter/hunter-labels.js");
  ({ MESSAGES } = await import("../js/hunter/hunter-api.js"));
});

const SECRET = "ABSKexample-bedrock-api-key-0123456789";
const BASE = "/api/hunter/ai-keys";

const KEY = (over = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  label: "Personal",
  region: "us-east-1",
  model_id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
  key_hint: "WXYZ",
  reads_documents: true,
  active: false,
  created_at: "2026-10-22T10:00:00Z",
  last_used_at: null,
  last_checked_at: null,
  last_error: null,
  calls: 3,
  input_tokens: 1200,
  output_tokens: 340,
  ...over,
});

const LIST = (over = {}) => ({
  configured: true,
  active_key_id: null,
  system_model_id: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  max_keys: 10,
  regions: ["us-east-1", "us-west-2", "eu-west-1"],
  model_suggestions: ["us.anthropic.claude-sonnet-4-5-20250929-v1:0", "us.amazon.nova-pro-v1:0"],
  keys: [],
  ...over,
});

const STEP_UP_OK = ok({ step_up_expires_at: "2026-10-22T12:05:00Z", max_age_seconds: 300 });
const created = (over = {}) => ({ ok: true, status: 201, json: async () => KEY(over) });
const noContent = () => ({
  ok: true,
  status: 204,
  json: async () => {
    throw new Error("no body");
  },
});

async function mount(list = LIST(), ctx = {}) {
  route(`GET ${BASE}`, ok(list));
  const root = container();
  const section = createAIKeys(root, ctx);
  await section.load();
  return root;
}

const radios = (root) => [...root.querySelectorAll('input[type="radio"][name="hunter-ai-key"]')];
const checkedValue = (root) => radios(root).find((radio) => radio.checked)?.value;
const rowOf = (root, id) => [...root.querySelectorAll(".hunter-ai-key")].find((row) => row.dataset.keyId === id);
const statusSlots = (root) => [...root.querySelectorAll('[role="status"]')];

function fill(
  root,
  { label = "Work", region = "us-west-2", model = "us.amazon.nova-pro-v1:0", key = SECRET, activate = false } = {},
) {
  const form = root.querySelector("#hunter-ai-key-add");
  form.querySelector('[name="label"]').value = label;
  form.querySelector('[name="region"]').value = region;
  form.querySelector('[name="model_id"]').value = model;
  form.querySelector('[name="api_key"]').value = key;
  form.querySelector('[name="activate"]').checked = activate;
  return form;
}

describe("AI model section: render", () => {
  it("is a labelled radio group: System key first, then each saved key with its details", async () => {
    const root = await mount(
      LIST({
        keys: [KEY(), KEY({ id: "k2", label: "Lab", reads_documents: false, last_error: "ai_key_refused", calls: 1 })],
      }),
    );

    const heading = root.querySelector("#hunter-ai-keys-title");
    assert.equal(heading.textContent.trim(), "AI model");
    const group = root.querySelector('[role="radiogroup"]');
    assert.equal(group.getAttribute("aria-labelledby"), "hunter-ai-keys-title");

    const all = radios(root);
    assert.deepEqual(
      all.map((radio) => radio.value),
      ["system", KEY().id, "k2"],
    );
    for (const radio of all) {
      assert.ok(root.querySelector(`label[for="${radio.id}"]`), "every radio has a label");
    }
    assert.equal(checkedValue(root), "system", "active_key_id null is the System key");

    const system = root.querySelector(`label[for="${all[0].id}"]`).textContent;
    assert.match(system, /System key/);
    assert.match(system, /claude-haiku-4-5/);
    assert.match(system, /Recorded in your daily AI usage/);

    const first = rowOf(root, KEY().id).textContent;
    assert.match(first, /Personal/);
    assert.match(first, /us\.anthropic\.claude-sonnet-4-5-20250929-v1:0/);
    assert.match(first, /us-east-1/);
    assert.match(first, /…WXYZ/);
    assert.match(first, /Reads resumes/);
    assert.match(first, /3 calls · 1,200 in \/ 340 out tokens/);

    const second = rowOf(root, "k2");
    assert.match(second.textContent, /Can't read resume files/);
    assert.match(second.textContent, /1 call · /);
    const warn = [...second.querySelectorAll(".admin-badge--warn")].map((node) => node.textContent);
    assert.ok(warn.includes(labels.AI_KEY_ERRORS.ai_key_refused), "last_error reads in words, in a warn badge");
    assert.doesNotMatch(second.textContent, /ai_key_refused/);

    assert.ok(rowOf(root, "k2").querySelector(".hunter-ai-key-test"), "a Test button");
    assert.ok(rowOf(root, "k2").querySelector(".hunter-ai-key-delete"), "a Delete button");
    assert.ok(statusSlots(root).length >= 1, 'a role="status" message slot');
  });

  it("checks the active key, and sets up regions and user model input in the add form", async () => {
    const root = await mount(LIST({ active_key_id: KEY().id, keys: [KEY({ active: true })] }));
    assert.equal(checkedValue(root), KEY().id);

    const form = root.querySelector("#hunter-ai-key-add");
    const region = form.querySelector('select[name="region"]');
    assert.deepEqual(
      [...region.options].map((option) => option.value),
      ["us-east-1", "us-west-2", "eu-west-1"],
    );
    const model = form.querySelector('[name="model_id"]');
    assert.equal(model.tagName, "INPUT");
    assert.equal(model.type, "text");
    assert.equal(model.getAttribute("list"), null);
    assert.equal(form.querySelector("datalist"), null);

    const key = form.querySelector('[name="api_key"]');
    assert.equal(key.type, "password");
    assert.equal(key.getAttribute("autocomplete"), "off");
    assert.equal(key.getAttribute("spellcheck"), "false");
    for (const name of ["label", "region", "model_id", "api_key"]) {
      const control = form.querySelector(`[name="${name}"]`);
      assert.ok(form.querySelector(`label[for="${control.id}"]`), `${name} is labelled`);
    }
    assert.equal(form.querySelector('[name="activate"]').closest("label").textContent.trim(), "Make it active");
    assert.match(form.textContent, /technically decrypt/);
  });

  it("hides the add form at max_keys", async () => {
    const root = await mount(LIST({ max_keys: 1, keys: [KEY()] }));
    assert.equal(root.querySelector("#hunter-ai-key-add"), null);
    assert.match(root.textContent, /Delete one to add another/);
  });

  it("never writes server text as markup", async () => {
    const root = await mount(LIST({ keys: [KEY({ label: "<img src=x onerror=alert(1)>" })] }));
    assert.equal(root.querySelector("img"), null);
    assert.match(rowOf(root, KEY().id).textContent, /<img src=x/);
  });
});

describe("AI model section: switching (R11)", () => {
  it("PUTs the chosen key, then the System key as null", async () => {
    route(`PUT ${BASE}/active`, (call) => {
      const { key_id: keyId } = bodyOf(call);
      return ok(LIST({ active_key_id: keyId, keys: [KEY({ active: keyId !== null })] }));
    });
    const root = await mount(LIST({ keys: [KEY()] }));

    const mine = radios(root)[1];
    mine.checked = true;
    mine.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await settle();
    assert.deepEqual(bodyOf(find("PUT", `${BASE}/active`)[0]), { key_id: KEY().id });
    assert.equal(checkedValue(root), KEY().id);
    assert.match(document.getElementById("hunter-status").textContent, /Personal/);

    const system = radios(root)[0];
    system.checked = true;
    system.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await settle();
    assert.deepEqual(bodyOf(find("PUT", `${BASE}/active`)[1]), { key_id: null });
    assert.equal(checkedValue(root), "system");
    assert.match(document.getElementById("hunter-status").textContent, /System key/);
  });

  it("puts the previous radio back on a refusal, and says why in the status slot", async () => {
    route(`PUT ${BASE}/active`, fail(404, "not_found"));
    const root = await mount(LIST({ keys: [KEY()] }));
    const mine = radios(root)[1];
    mine.checked = true;
    mine.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await settle();

    assert.equal(checkedValue(root), "system", "restored");
    const slot = statusSlots(root).find((node) => node.textContent);
    assert.ok(slot, 'the error sits in a role="status" slot');
    assert.equal(slot.textContent, MESSAGES.not_found);
  });
});

describe("AI model section: adding (R4, R18)", () => {
  it("asks for the step-up on step_up_required, retries once, and clears the key field", async () => {
    route(`POST ${BASE}`, [
      fail(403, "step_up_required"),
      created({ id: "k9", label: "Work", active: true, region: "us-west-2" }),
    ]);
    route("POST /api/hunter/step-up", STEP_UP_OK);
    const root = await mount();
    const form = fill(root, { activate: true });
    submit(form);
    await settle();

    assert.equal(form.querySelector('[name="api_key"]').value, "", "blanked as soon as it was sent");
    const dialog = document.getElementById("hunter-stepup");
    assert.ok(dialog, "the existing step-up dialog opened");
    dialog.querySelector("#hunter-stepup-password").value = "pw";
    submit(dialog.querySelector("form"));
    await settle();

    const posts = find("POST", BASE);
    assert.equal(posts.length, 2, "retried once after the step-up");
    assert.deepEqual(bodyOf(posts[1]), {
      label: "Work",
      region: "us-west-2",
      model_id: "us.amazon.nova-pro-v1:0",
      api_key: SECRET,
      activate: true,
    });
    assert.equal(document.getElementById("hunter-stepup"), null);
    assert.equal(form.querySelector('[name="api_key"]').value, "");
    assert.equal(form.querySelector('[name="label"]').value, "", "a saved form starts over");
    assert.equal(checkedValue(root), "k9", "the new key is active");
    assert.ok(rowOf(root, "k9"));
    assert.ok(!root.innerHTML.includes(SECRET), "the key is nowhere in the page");
    assert.ok(!JSON.stringify({ ...localStorage, ...sessionStorage }).includes(SECRET));
  });

  it("a cancelled step-up saves nothing and still clears the key field", async () => {
    route(`POST ${BASE}`, fail(403, "step_up_required"));
    const root = await mount();
    const form = fill(root);
    submit(form);
    await settle();
    click(document.getElementById("hunter-stepup").querySelector(".admin-btn--quiet"));
    await settle();

    assert.equal(find("POST", BASE).length, 1);
    assert.equal(document.getElementById("hunter-stepup"), null);
    assert.equal(form.querySelector('[name="api_key"]').value, "");
    assert.match(form.textContent, /Nothing was saved/);
  });

  it("a refused probe reads in words and clears the key field", async () => {
    route(`POST ${BASE}`, fail(422, "ai_key_refused"));
    const root = await mount();
    const form = fill(root);
    submit(form);
    await settle();

    const slot = form.querySelector('[role="status"]');
    assert.equal(slot.textContent, MESSAGES.ai_key_refused);
    assert.equal(form.querySelector('[role="alert"]'), null, "the status slot is polite");
    assert.equal(form.querySelector('[name="api_key"]').value, "");
    assert.equal(form.querySelector('[name="label"]').value, "Work", "the rest is kept to fix and resend");
    assert.equal(radios(root).length, 1, "nothing was added");
  });

  it("a 422 field error marks the field it names, and the key field is still cleared", async () => {
    route(`POST ${BASE}`, fail(422, [{ loc: ["body", "model_id"], msg: "String should match pattern" }]));
    const root = await mount();
    const form = fill(root, { model: "bad id" });
    submit(form);
    await settle();

    assert.equal(form.querySelector('[name="model_id"]').getAttribute("aria-invalid"), "true");
    assert.match(form.querySelector('[role="status"]').textContent, /Check Model ID/);
    assert.equal(form.querySelector('[name="api_key"]').value, "");
  });

  it("checks the empty fields before sending, and clears the key field then too", async () => {
    const root = await mount();
    const form = fill(root, { label: "   " });
    submit(form);
    await settle();

    assert.equal(find("POST", BASE).length, 0);
    assert.equal(form.querySelector('[name="label"]').getAttribute("aria-invalid"), "true");
    assert.equal(form.querySelector('[name="api_key"]').value, "");
  });
});

describe("AI model section: test and delete (R12)", () => {
  it("Test re-probes the key and shows the new result", async () => {
    route(`POST ${BASE}/${KEY().id}/test`, ok(KEY({ reads_documents: false, last_error: "ai_key_throttled" })));
    const root = await mount(LIST({ keys: [KEY()] }));
    click(rowOf(root, KEY().id).querySelector(".hunter-ai-key-test"));
    await settle();

    assert.equal(find("POST", `${BASE}/${KEY().id}/test`).length, 1);
    const row = rowOf(root, KEY().id);
    assert.match(row.textContent, /Can't read resume files/);
    assert.match(row.textContent, new RegExp(labels.AI_KEY_ERRORS.ai_key_throttled.split(":")[0]));
    assert.match(
      statusSlots(root)
        .map((node) => node.textContent)
        .join(" "),
      /failed its test/,
    );
    assert.equal(document.activeElement, row.querySelector(".hunter-ai-key-test"), "focus stays on Test");
  });

  it("Test on a working key says so", async () => {
    route(`POST ${BASE}/${KEY().id}/test`, ok(KEY({ last_checked_at: "2026-10-22T11:00:00Z" })));
    const root = await mount(LIST({ keys: [KEY({ last_error: "ai_key_refused" })] }));
    click(rowOf(root, KEY().id).querySelector(".hunter-ai-key-test"));
    await settle();
    assert.doesNotMatch(rowOf(root, KEY().id).textContent, /AWS refused/);
    assert.match(
      statusSlots(root)
        .map((node) => node.textContent)
        .join(" "),
      /Personal works, and it can read resume files/,
    );
  });

  it("Delete confirms first: Cancel sends nothing, confirming deletes and falls back to the System key", async () => {
    route(`DELETE ${BASE}/${KEY().id}`, noContent());
    const root = await mount(LIST({ active_key_id: KEY().id, keys: [KEY({ active: true })] }));

    click(rowOf(root, KEY().id).querySelector(".hunter-ai-key-delete"));
    await settle();
    let modal = document.querySelector(".confirm-modal.active");
    assert.ok(modal, "the confirm is open");
    click(modal.querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("DELETE", `${BASE}/${KEY().id}`).length, 0);
    assert.ok(rowOf(root, KEY().id));

    click(rowOf(root, KEY().id).querySelector(".hunter-ai-key-delete"));
    await settle();
    modal = document.querySelector(".confirm-modal.active");
    assert.match(modal.textContent, /Personal/);
    click(modal.querySelector(".confirm-modal-confirm"));
    await settle();

    assert.equal(find("DELETE", `${BASE}/${KEY().id}`).length, 1);
    assert.equal(rowOf(root, KEY().id), undefined);
    assert.equal(checkedValue(root), "system");
  });

  it("a delete back under max_keys brings the add form back", async () => {
    route(`DELETE ${BASE}/${KEY().id}`, noContent());
    const root = await mount(LIST({ max_keys: 1, keys: [KEY()] }));
    assert.equal(root.querySelector("#hunter-ai-key-add"), null);
    click(rowOf(root, KEY().id).querySelector(".hunter-ai-key-delete"));
    await settle();
    click(document.querySelector(".confirm-modal.active .confirm-modal-confirm"));
    await settle();
    assert.ok(root.querySelector("#hunter-ai-key-add"));
  });
});

describe("AI model section: unconfigured and failures (R17)", () => {
  it("configured: false keeps the System key and replaces the form with an explanation", async () => {
    const root = await mount(LIST({ configured: false }));
    assert.deepEqual(
      radios(root).map((radio) => radio.value),
      ["system"],
    );
    assert.equal(root.querySelector("#hunter-ai-key-add"), null);
    assert.equal(root.querySelector('[name="api_key"]'), null);
    assert.match(root.textContent, /Personal keys are not set up on this server yet\./);
  });

  it("a failed load says so without an alert, and a lost role clears the section", async () => {
    route(`GET ${BASE}`, fail(500));
    const root = container();
    await createAIKeys(root, {}).load();
    assert.match(root.textContent, /Could not load your AI keys/);
    assert.equal(root.querySelector('[role="alert"]'), null);

    route(`GET ${BASE}`, fail(403));
    const gone = container();
    let denied = 0;
    await createAIKeys(gone, {
      onDenied: () => {
        denied += 1;
      },
    }).load();
    assert.equal(denied, 1);
    assert.equal(gone.childNodes.length, 0);
  });
});

describe("AI model section in the Profile tab", () => {
  it("sits after the profile form, outside it, its payload and its unsaved-edits guard", async () => {
    route("GET /api/hunter/profile", ok(PROFILE));
    route("PUT /api/hunter/profile", ok(PROFILE));
    route(`GET ${BASE}`, ok(LIST({ keys: [KEY()] })));
    const root = container();
    let hook = null;
    await createProfile(root, {
      setBeforeRefresh: (fn) => {
        hook = fn;
      },
    }).load();

    const profileForm = root.querySelector(".hunter-profile-form");
    const section = root.querySelector(".hunter-ai-keys");
    assert.ok(section, "the AI model section is mounted");
    assert.equal(section.tagName, "SECTION");
    assert.equal(profileForm.contains(section), false, "never nested in the profile form");
    assert.equal(section.querySelector("form")?.closest(".hunter-profile-form") ?? null, null);
    assert.ok(profileForm.compareDocumentPosition(section) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);

    const name = section.querySelector('[name="label"]');
    name.value = "Typing";
    name.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    assert.equal(await hook("profile"), true, "typing a key name is not an unsaved profile edit");

    submit(profileForm);
    await settle();
    const sent = bodyOf(find("PUT", "/api/hunter/profile")[0]);
    // `region` is the profile's own State or province field, so it is not checked here.
    for (const field of ["label", "model_id", "api_key", "activate", "key_id"]) {
      assert.equal(field in sent, false, `${field} is not in the profile payload`);
    }
  });
});

describe("labels for every new code (spec §2)", () => {
  const CODES = [
    "ai_key_refused",
    "ai_key_throttled",
    "ai_key_model_unavailable",
    "ai_key_unreadable",
    "ai_key_no_documents",
    "ai_key_limit",
    "ai_key_label_taken",
    "ai_key_rate_limited",
    "ai_keys_not_configured",
  ];

  it("hunter-labels.js and the MESSAGES map word each one", () => {
    for (const code of CODES) {
      assert.ok(Object.hasOwn(labels.AI_KEY_ERRORS, code), `AI_KEY_ERRORS.${code}`);
      assert.notEqual(labels.aiKeyErrorLabel(code), labels.humanize(code), `${code} is not the humanized fallback`);
      assert.ok(Object.hasOwn(MESSAGES, code), `MESSAGES.${code}`);
    }
  });

  it("the ones a tailoring job can be blocked by are block reasons too (R15)", () => {
    for (const code of [
      "ai_key_refused",
      "ai_key_throttled",
      "ai_key_model_unavailable",
      "ai_key_unreadable",
      "ai_key_no_documents",
    ]) {
      assert.notEqual(labels.blockReasonLabel(code), labels.humanize(code), code);
    }
  });
});
