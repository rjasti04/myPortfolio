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
  submit,
  click,
  byText,
  PROFILE,
} from "./hunter-test-helpers.js";

/* R84 (.claude/specs/2026-10-03-hunter.md, Revision 3): the automation pieces
   of the Profile tab - the auto modes behind the terms and the step-up, the
   worker and consent chips, pause and resume, and the pace preview - driven
   against a stubbed fetch. */

useHunterDom();

let createProfile;
before(async () => {
  ({ createProfile } = await import("../js/hunter/hunter-profile.js"));
});

const ALL_MODES = ["copilot", "review_each", "review_documents", "auto_strong", "auto_all", "paused"];

const STATUS = (over = {}) => ({
  worker_enabled: true,
  worker_online: true,
  last_ping_at: "2026-10-07T11:59:00Z",
  consent_state: "ok",
  consent_expires_at: null,
  paused_at: null,
  paused_reason: null,
  warmup_remaining: 0,
  effective_mode: "copilot",
  next_slot: "2026-10-07T14:00:00Z",
  clicks_today: 2,
  portal_automation_available: false,
  ...over,
});

const GRANT = ok({ step_up_expires_at: "2026-10-07T12:05:00Z", max_age_seconds: 300 });

async function mount(profile, status, ctx = {}) {
  route("GET /api/hunter/profile", ok({ ...PROFILE, available_modes: ALL_MODES, follow_up_after_days: 7, ...profile }));
  if (status) route("GET /api/hunter/automation/status", ok(status));
  const root = container();
  await createProfile(root, { user: { is_totp_enabled: false }, ...ctx }).load();
  return root;
}

const termsDialog = () => document.getElementById("hunter-auto-terms");
const stepUpDialog = () => document.getElementById("hunter-stepup");

async function passStepUp() {
  const dialog = stepUpDialog();
  assert.ok(dialog, "the step-up dialog opened");
  dialog.querySelector("#hunter-stepup-password").value = "pw";
  submit(dialog.querySelector("form"));
  await settle();
  await settle();
}

describe("auto modes (R60, R84)", () => {
  it('stay disabled under "Coming later" when the worker is not enabled, with the chip in words', async () => {
    const root = await mount(
      { available_modes: PROFILE.available_modes },
      STATUS({ worker_enabled: false, worker_online: false }),
    );
    for (const mode of ["auto_strong", "auto_all"])
      assert.equal(root.querySelector(`#hunter-mode-${mode}`).disabled, true, mode);
    assert.ok(root.querySelector(".hunter-modes-later"));
    const chip = root.querySelector("[data-worker]");
    assert.equal(chip.dataset.worker, "disabled");
    assert.match(chip.textContent, /not available/);
  });

  it("become selectable when the worker is enabled, and choosing one asks for the terms, then the step-up, then saves", async () => {
    route("PUT /api/hunter/profile", [
      fail(403, "step_up_required"),
      ok({
        ...PROFILE,
        available_modes: ALL_MODES,
        apply_mode: "auto_strong",
        auto_mode_confirmed_at: "2026-10-07T12:00:00Z",
        warmup_remaining: 5,
      }),
    ]);
    route("POST /api/hunter/step-up", GRANT);
    const root = await mount({}, STATUS());
    assert.equal(root.querySelector(".hunter-modes-later"), null, 'no "Coming later" group');
    const radio = root.querySelector("#hunter-mode-auto_strong");
    assert.equal(radio.disabled, false);
    assert.doesNotMatch(root.querySelector('label[for="hunter-mode-auto_strong"]').textContent, /Phase 2/);

    click(radio);
    await settle();
    const dialog = termsDialog();
    assert.ok(dialog, "the terms dialog opened");
    assert.equal(dialog.tagName, "DIALOG");
    assert.equal(find("PUT", "/api/hunter/profile").length, 0, "nothing is saved before the terms");

    // Continue without the box: an inline alert on the box, nothing sent.
    submit(dialog.querySelector("form"));
    const box = dialog.querySelector('input[name="automation_terms_ack"]');
    assert.equal(box.getAttribute("aria-invalid"), "true");
    assert.match(dialog.querySelector('[role="alert"]').textContent, /Tick the box/);

    route("GET /api/hunter/automation/status", ok(STATUS({ effective_mode: "auto_strong", warmup_remaining: 5 })));
    route(
      "GET /api/hunter/profile",
      ok({
        ...PROFILE,
        available_modes: ALL_MODES,
        apply_mode: "auto_strong",
        auto_mode_confirmed_at: "2026-10-07T12:00:00Z",
        warmup_remaining: 5,
      }),
    );
    box.checked = true;
    submit(dialog.querySelector("form"));
    await settle();
    assert.equal(termsDialog(), null, "the terms dialog closed");
    await passStepUp();

    const puts = find("PUT", "/api/hunter/profile");
    assert.equal(puts.length, 2, "retried once after the step-up");
    assert.equal(bodyOf(puts[1]).apply_mode, "auto_strong");
    assert.equal(bodyOf(puts[1]).automation_terms_ack, true);
    assert.equal(stepUpDialog(), null);
    assert.match(document.getElementById("hunter-status").textContent, /Auto \(strong fits\)/);
    assert.match(
      root.querySelector("#hunter-automation").textContent,
      /next 5 automatic submissions wait for your approval/,
    );
  });

  it("puts the saved mode back when the terms are cancelled, and sends nothing", async () => {
    const root = await mount({}, STATUS());
    click(root.querySelector("#hunter-mode-auto_all"));
    await settle();
    click(byText(termsDialog(), "button", "Cancel"));
    await settle();
    assert.equal(termsDialog(), null);
    assert.equal(root.querySelector("#hunter-mode-copilot").checked, true);
    assert.equal(find("PUT", "/api/hunter/profile").length, 0);
  });

  it("says a refusal in words: terms_not_acknowledged, profile_incomplete, no_active_resume", async () => {
    for (const [code, text] of [
      ["terms_not_acknowledged", /Tick the box/],
      ["profile_incomplete", /Finish your profile/],
      ["no_active_resume", /default resume/],
    ]) {
      route("PUT /api/hunter/profile", fail(422, code));
      const root = await mount({}, STATUS());
      click(root.querySelector("#hunter-mode-auto_strong"));
      await settle();
      termsDialog().querySelector('input[name="automation_terms_ack"]').checked = true;
      submit(termsDialog().querySelector("form"));
      await settle();
      assert.match(root.querySelector('.hunter-profile-form [role="alert"]').textContent, text, code);
      assert.equal(root.querySelector("#hunter-mode-copilot").checked, true, "the saved mode is back");
      root.remove();
    }
  });

  it("marks a pace field on a 422 that names it", async () => {
    route(
      "PUT /api/hunter/profile",
      fail(422, [{ loc: ["body", "pace_max_per_day"], msg: "Input should be less than or equal to 25" }]),
    );
    const root = await mount({}, STATUS());
    submit(root.querySelector("form"));
    await settle();
    const control = root.querySelector('[name="pace_max_per_day"]');
    assert.equal(control.getAttribute("aria-invalid"), "true");
    assert.match(root.querySelector('[role="alert"]').textContent, /Check Applications per day/);
  });
});

describe("chips, pause and resume (R61, R84)", () => {
  it('shows the worker, the consent with its expiry and "Confirm again", which asks the terms and a step-up', async () => {
    route("POST /api/hunter/automation/confirm", [fail(403, "step_up_required"), ok(STATUS())]);
    route("POST /api/hunter/step-up", GRANT);
    const root = await mount(
      { apply_mode: "auto_all", auto_mode_confirmed_at: "2026-09-10T12:00:00Z" },
      STATUS({ consent_state: "expiring", consent_expires_at: "2026-10-10T12:00:00Z", effective_mode: "auto_all" }),
    );
    assert.match(root.querySelector('[data-worker="online"]').textContent, /Worker online/);
    const consent = root.querySelector("[data-consent]");
    assert.equal(consent.dataset.consent, "expiring");
    assert.match(consent.textContent, /Consent expiring soon/);
    assert.match(consent.textContent, /Expires /);

    click(root.querySelector("#hunter-auto-confirm"));
    await settle();
    termsDialog().querySelector('input[name="automation_terms_ack"]').checked = true;
    submit(termsDialog().querySelector("form"));
    await settle();
    await passStepUp();
    const posts = find("POST", "/api/hunter/automation/confirm");
    assert.equal(posts.length, 2);
    assert.deepEqual(bodyOf(posts[1]), { automation_terms_ack: true });
    assert.match(document.getElementById("hunter-status").textContent, /another 30 days/);
  });

  it('offers "Pause everything" whenever the mode is not copilot, with no step-up', async () => {
    const copilot = await mount({}, STATUS());
    assert.equal(copilot.querySelector("#hunter-auto-pause"), null);
    copilot.remove();

    route(
      "POST /api/hunter/automation/pause",
      ok(STATUS({ paused_at: "2026-10-07T12:00:00Z", paused_reason: "user" })),
    );
    const root = await mount({ apply_mode: "review_each" }, STATUS());
    route(
      "GET /api/hunter/automation/status",
      ok(STATUS({ paused_at: "2026-10-07T12:00:00Z", paused_reason: "user" })),
    );
    click(root.querySelector("#hunter-auto-pause"));
    await settle();
    assert.equal(find("POST", "/api/hunter/automation/pause").length, 1);
    assert.equal(find("POST", "/api/hunter/step-up").length, 0);
    assert.match(root.querySelector(".hunter-paused").textContent, /Paused since .+: you paused Hunter/);
    assert.equal(root.querySelector("#hunter-auto-pause"), null, "no second pause while paused");
  });

  it("shows a paused banner with the reason in words and Resume behind a step-up", async () => {
    route("POST /api/hunter/automation/resume", [fail(403, "step_up_required"), ok(STATUS())]);
    route("POST /api/hunter/step-up", GRANT);
    const root = await mount(
      { apply_mode: "auto_strong", auto_mode_confirmed_at: "2026-10-01T12:00:00Z" },
      STATUS({ paused_at: "2026-10-06T12:00:00Z", paused_reason: "auto_anomaly" }),
    );
    const banner = root.querySelector(".hunter-paused");
    assert.match(banner.textContent, /several automatic submissions in a row went wrong/);
    assert.doesNotMatch(banner.textContent, /auto_anomaly/);
    assert.equal(banner.querySelector(".hunter-msg--warn").getAttribute("role"), null, "a warning never alerts");

    route("GET /api/hunter/automation/status", ok(STATUS()));
    click(root.querySelector("#hunter-auto-resume"));
    await settle();
    await passStepUp();
    assert.equal(find("POST", "/api/hunter/automation/resume").length, 2);
    assert.equal(root.querySelector(".hunter-paused"), null);
    assert.equal(document.getElementById("hunter-status").textContent, "Hunter resumed.");
  });

  it("offers no Resume for an account_inactive pause", async () => {
    const root = await mount({}, STATUS({ paused_at: "2026-10-06T12:00:00Z", paused_reason: "account_inactive" }));
    assert.match(root.querySelector(".hunter-paused").textContent, /lost its staff role/);
    assert.equal(root.querySelector("#hunter-auto-resume"), null);
  });

  it("a cancelled step-up resumes nothing and says so", async () => {
    route("POST /api/hunter/automation/resume", fail(403, "step_up_required"));
    const root = await mount({}, STATUS({ paused_at: "2026-10-06T12:00:00Z", paused_reason: "user" }));
    click(root.querySelector("#hunter-auto-resume"));
    await settle();
    click(byText(stepUpDialog(), "button", "Cancel"));
    await settle();
    assert.equal(find("POST", "/api/hunter/automation/resume").length, 1, "not retried");
    assert.match(root.querySelector("#hunter-automation .hunter-msg--info").textContent, /cancelled/);
  });
});

describe("pace preview (R84)", () => {
  it("shows the next slot and today's count from /automation/status", async () => {
    const root = await mount({}, STATUS());
    const preview = root.querySelector("#hunter-pace-preview");
    assert.match(preview.textContent, /Next submission slot: /);
    assert.match(preview.textContent, /today: 2 of 5/);
  });

  it("says when no slot is open", async () => {
    const root = await mount({}, STATUS({ next_slot: null, clicks_today: 5 }));
    assert.match(root.querySelector("#hunter-pace-preview").textContent, /No submission slot is open/);
  });
});

/* R21 (.claude/specs/2026-10-28-hunter-employer-match.md): in Autonomous
   mode the card lists what still waits for the owner. */
describe("what Autonomous mode still leaves for you (R21)", () => {
  const MODES = [...ALL_MODES, "autonomous"];
  const later = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
  const VENDOR = (vendor, label, over = {}) => ({
    vendor,
    label,
    applies: true,
    experimental: false,
    enabled: true,
    available: true,
    consent_text: "t",
    consent_version: "v",
    consent_expires_at: later(20),
    autonomous_enabled: false,
    autonomous_consent_text: "Hunter creates accounts.",
    autonomous_consent_version: "a1",
    autonomous_expires_at: null,
    ...over,
  });
  const MATCH = (over = {}) => ({
    items: [],
    employer_match: { enabled: true, matched_7d: 4, pending: 2, late: 1, unmatched: 3, ...over },
  });
  const autonomous = {
    apply_mode: "autonomous",
    available_modes: MODES,
    auto_mode_confirmed_at: "2026-10-20T12:00:00Z",
  };
  const waits = (root) => root.querySelector("#hunter-auto-waits");

  it("lists the employer match counts and each portal without Autonomous accounts", async () => {
    route("GET /api/hunter/discovery/status", ok(MATCH()));
    const root = await mount(
      autonomous,
      STATUS({
        effective_mode: "autonomous",
        portal_vendors: [
          VENDOR("workday", "Workday"),
          VENDOR("icims", "iCIMS", { autonomous_enabled: true, autonomous_expires_at: later(-2) }),
          VENDOR("taleo", "Oracle Taleo", { autonomous_enabled: true, autonomous_expires_at: later(10) }),
          VENDOR("oracle", "Oracle Recruiting Cloud", { enabled: false, available: false }),
          VENDOR("mygreenhouse", "MyGreenhouse", { applies: false, autonomous_consent_text: "" }),
        ],
      }),
    );
    const list = waits(root);
    assert.ok(list, "the list is drawn");
    assert.equal(list.querySelector("ul").getAttribute("aria-labelledby"), list.querySelector("h4").id);
    const items = [...list.querySelectorAll("li")].map((li) => li.textContent);
    assert.deepEqual(items, [
      "3 LinkedIn/Indeed jobs Hunter could not find on an employer site.",
      "1 found on the employer site but already tailored for LinkedIn.",
      "4 matched this week.",
      "Workday: Autonomous accounts are off, so its jobs wait for your approval.",
      "iCIMS: your consent to Autonomous accounts has lapsed. Confirm it again in Vault.",
    ]);
    assert.equal(find("GET", "/api/hunter/discovery/status").length >= 1, true);
  });

  it("drops zero counts and hides the list when nothing waits", async () => {
    route("GET /api/hunter/discovery/status", ok(MATCH({ matched_7d: 0, late: 0, unmatched: 1 })));
    const one = await mount(autonomous, STATUS({ portal_vendors: [] }));
    assert.deepEqual(
      [...waits(one).querySelectorAll("li")].map((li) => li.textContent),
      ["1 LinkedIn/Indeed job Hunter could not find on an employer site."],
    );
    route("GET /api/hunter/discovery/status", ok(MATCH({ matched_7d: 0, late: 0, unmatched: 0 })));
    const none = await mount(autonomous, STATUS({ portal_vendors: [] }));
    assert.equal(waits(none), null);
  });

  it("hides the list when the discovery status fails, and outside Autonomous mode", async () => {
    route("GET /api/hunter/discovery/status", fail(500));
    const failed = await mount(autonomous, STATUS({ portal_vendors: [] }));
    assert.equal(waits(failed), null);
    assert.ok(failed.querySelector("#hunter-automation"), "the card itself still renders");
    route("GET /api/hunter/discovery/status", ok(MATCH()));
    const copilot = await mount({ available_modes: MODES }, STATUS({ portal_vendors: [VENDOR("workday", "Workday")] }));
    assert.equal(waits(copilot), null);
  });
});
