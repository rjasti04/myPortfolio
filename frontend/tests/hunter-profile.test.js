import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  dom,
  PROFILE,
} from "./hunter-test-helpers.js";

/* R27 and R38 (.claude/specs/2026-10-03-hunter.md): the Profile tab, driven
   against a stubbed fetch. Shared setup is in hunter-test-helpers.js. */

useHunterDom();

let createProfile;
let REGION_CODES;
before(async () => {
  ({ createProfile, REGION_CODES } = await import("../js/hunter/hunter-profile.js"));
});

/** A ctx that records what the tab asks of the shell. */
function fakeCtx() {
  const ctx = { invalidated: [], hook: null };
  ctx.invalidate = (tabId) => ctx.invalidated.push(tabId);
  ctx.setBeforeRefresh = (fn) => {
    ctx.hook = fn;
  };
  return ctx;
}

async function mount(profile = PROFILE, ctx = {}) {
  route("GET /api/hunter/profile", ok(profile));
  const root = container();
  await createProfile(root, ctx).load();
  return root;
}

const legendOf = (node) => node.querySelector(":scope > legend").textContent.trim();
const fieldsetOf = (control) => control.closest("fieldset");

describe("mode picker", () => {
  it("enables the Phase 1 modes and shows the auto modes disabled, labelled Phase 2", async () => {
    const root = await mount();

    for (const mode of ["auto_strong", "auto_all"]) {
      const radio = root.querySelector(`#hunter-mode-${mode}`);
      assert.equal(radio.disabled, true, mode);
      assert.match(root.querySelector(`label[for="hunter-mode-${mode}"]`).textContent, /Phase 2/);
    }
    for (const mode of PROFILE.available_modes) {
      assert.equal(root.querySelector(`#hunter-mode-${mode}`).disabled, false, mode);
    }
    assert.equal(root.querySelector("#hunter-mode-copilot").checked, true);
  });

  it("says a 409 phase_unavailable in words", async () => {
    route("PUT /api/hunter/profile", fail(409, "phase_unavailable"));
    const root = await mount();
    root.querySelector("#hunter-mode-review_each").checked = true;
    submit(root.querySelector("form"));
    await settle();

    const sent = bodyOf(find("PUT", "/api/hunter/profile")[0]);
    assert.equal(sent.apply_mode, "review_each");
    assert.deepEqual(sent.regions, ["US"]);
    const alert = root.querySelector('[role="alert"]');
    assert.ok(alert, "the refusal is announced");
    assert.match(alert.textContent, /Phase 2/);
  });

  it('puts the auto modes under "Coming later (Phase 2)", disabled', async () => {
    const root = await mount();
    const later = root.querySelector(".hunter-modes-later");
    assert.equal(later.getAttribute("role"), "group");
    assert.equal(document.getElementById(later.getAttribute("aria-labelledby")).textContent, "Coming later (Phase 2)");
    const radios = [...later.querySelectorAll('input[name="apply_mode"]')];
    assert.deepEqual(
      radios.map((radio) => radio.value),
      ["auto_strong", "auto_all", "autonomous"],
    );
    assert.ok(radios.every((radio) => radio.disabled));
  });
});

describe("profile form (R38)", () => {
  it("is one form of four fieldsets: About you, How Hunter works, Job intake, Pace & budget", async () => {
    const root = await mount();
    assert.equal(root.querySelectorAll("form").length, 1);
    const sections = [...root.querySelector("form").querySelectorAll(":scope > fieldset")];
    assert.deepEqual(sections.map(legendOf), ["About you", "How Hunter works", "Job intake", "Pace & budget"]);
  });

  it("renders Job intake fields and submits them on save", async () => {
    route("PUT /api/hunter/profile", ok(PROFILE));
    const root = await mount();
    const searches = root.querySelector('[name="jobs_per_day_searches"]');
    const alerts = root.querySelector('[name="jobs_per_day_alerts"]');
    const autoEnrich = root.querySelector('[name="auto_enrich_enabled"]');
    const batchSize = root.querySelector('[name="enrich_batch_size"]');

    assert.ok(searches && alerts && autoEnrich && batchSize);
    // Spec 2026-10-28, R17: the retry cadence is gone; the server ignores it.
    assert.equal(root.querySelector('[name="enrich_retry_minutes"]'), null);
    assert.doesNotMatch(root.textContent, /Auto-fill retry every/);
    assert.equal(searches.value, "10");
    assert.equal(alerts.value, "10");
    assert.equal(autoEnrich.checked, false);
    assert.equal(batchSize.value, "20");

    searches.value = "15";
    alerts.value = "5";
    autoEnrich.checked = true;
    batchSize.value = "25";

    submit(root.querySelector("form"));
    await settle();

    const sent = bodyOf(find("PUT", "/api/hunter/profile")[0]);
    assert.equal(sent.jobs_per_day_searches, 15);
    assert.equal(sent.jobs_per_day_alerts, 5);
    assert.equal(sent.auto_enrich_enabled, true);
    assert.equal(sent.enrich_batch_size, 25);
    assert.equal(Object.hasOwn(sent, "enrich_retry_minutes"), false, "R17: no retry cadence is sent");
  });

  it("keeps the no-reply and follow-up windows, and the pace limits, with no Phase 2 marker (R84)", async () => {
    const root = await mount({ ...PROFILE, follow_up_after_days: 7 });
    const pace = [...root.querySelectorAll("form > fieldset")][3];
    assert.equal(root.querySelector('[name="ai_daily_budget_usd"]'), null, "ai_daily_budget_usd is hidden");
    for (const name of ["ghost_after_days", "follow_up_after_days"]) {
      const control = root.querySelector(`[name="${name}"]`);
      assert.equal(fieldsetOf(control), pace, `${name} sits directly in Pace & budget`);
    }
    assert.doesNotMatch(pace.textContent, /Phase 2/);
    assert.equal(pace.querySelector(".hunter-phase2"), null);
    const limits = pace.querySelector(".hunter-pace");
    for (const name of [
      "pace_max_per_day",
      "pace_min_interval_minutes",
      "pace_active_start_min",
      "pace_active_end_min",
      "pace_timezone",
      "pace_active_days",
      "per_company_cap_30d",
      "max_open_per_company",
      "max_ready_backlog",
    ]) {
      const control = root.querySelector(`[name="${name}"]`);
      assert.ok(limits.contains(control), name);
      assert.equal(control.disabled, false, name);
    }
  });

  it("offers the time zone as a select holding the profile's zone, and the country as a select", async () => {
    const root = await mount({ ...PROFILE, pace_timezone: "Etc/GMT+5" });
    const zone = root.querySelector('[name="pace_timezone"]');
    assert.equal(zone.tagName, "SELECT");
    assert.equal(zone.value, "Etc/GMT+5", "a zone outside the list is kept");
    assert.ok([...zone.options].some((option) => option.value === "America/New_York"));

    const country = root.querySelector('[name="country"]');
    assert.equal(country.tagName, "SELECT");
    assert.equal(country.value, "US");
    assert.ok([...country.options].some((option) => option.value === "GB"));
  });

  it("offers every catalog region as an option and posts the chosen ones as an array", async () => {
    const catalog = JSON.parse(
      readFileSync(new URL("../../server/services/hunter/question_catalog.json", import.meta.url), "utf8"),
    );
    const tagged = new Set(catalog.questions.flatMap((question) => question.regions || []));
    tagged.delete("GLOBAL");
    assert.deepEqual([...REGION_CODES].sort(), [...tagged].sort(), "the options match the catalog");

    route("PUT /api/hunter/profile", ok(PROFILE));
    const root = await mount();
    const options = root.querySelectorAll('.hunter-regions [role="option"]');
    assert.equal(options.length, REGION_CODES.length);
    assert.equal(
      root.querySelector('.hunter-regions [role="option"][data-value="US"]').getAttribute("aria-selected"),
      "true",
    );
    click(root.querySelector('.hunter-regions [role="option"][data-value="GB"]'));
    submit(root.querySelector("form"));
    await settle();

    const sent = bodyOf(find("PUT", "/api/hunter/profile")[0]);
    assert.ok(Array.isArray(sent.regions));
    assert.deepEqual([...sent.regions].sort(), ["GB", "US"]);
    assert.equal(sent.pace_active_days, 31, "Monday to Friday round-trips");
  });

  it("says why Hunter is paused in words, not the code", async () => {
    const root = await mount({ ...PROFILE, paused_at: "2026-10-01T12:00:00Z", paused_reason: "account_inactive" });
    const notice = root.querySelector(".hunter-msg--warn");
    assert.match(notice.textContent, /^Paused since .+: this account lost its staff role/);
    assert.doesNotMatch(root.textContent, /account_inactive|Account inactive/);
    assert.equal(notice.getAttribute("role"), null, "a warning never alerts");
  });

  it("asks before Refresh drops unsaved edits, and Cancel keeps them", async () => {
    const ctx = fakeCtx();
    const root = await mount(PROFILE, ctx);
    assert.equal(typeof ctx.hook, "function");
    assert.equal(await ctx.hook("profile"), true, "nothing unsaved: no question");

    const city = root.querySelector('[name="city"]');
    city.value = "Boston";
    city.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    const unload = new dom.window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    assert.equal(unload.defaultPrevented, true, "leaving the page is guarded");
    assert.equal(await ctx.hook("dashboard"), true, "another tab refreshes freely");

    const asked = ctx.hook("profile");
    await settle();
    assert.match(document.querySelector(".confirm-modal.active").textContent, /Discard your unsaved changes\?/);
    document.querySelector(".confirm-modal.active .confirm-modal-cancel").click();
    assert.equal(await asked, false, "Cancel stops the refresh");
    assert.equal(root.querySelector('[name="city"]').value, "Boston");

    const again = ctx.hook("profile");
    await settle();
    document.querySelector(".confirm-modal.active .confirm-modal-confirm").click();
    assert.equal(await again, true, "Discard lets the refresh run");
    const after = new dom.window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    assert.equal(after.defaultPrevented, false, "and the unload guard goes with the edits");
  });

  it("invalidates Answers and Home after a save, and disarms the unload guard", async () => {
    route("PUT /api/hunter/profile", ok({ ...PROFILE, city: "Boston" }));
    const ctx = fakeCtx();
    const root = await mount(PROFILE, ctx);
    const city = root.querySelector('[name="city"]');
    city.value = "Boston";
    city.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    submit(root.querySelector("form"));
    await settle();

    assert.deepEqual(ctx.invalidated.sort(), ["answers", "pipeline"]);
    assert.equal(document.getElementById("hunter-status").textContent, "Profile saved.");
    const unload = new dom.window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    assert.equal(unload.defaultPrevented, false);
    assert.equal(await ctx.hook("profile"), true);
  });

  it("marks the phone field on a 422 for phone_e164", async () => {
    route("PUT /api/hunter/profile", fail(422, [{ loc: ["body", "phone_e164"], msg: "String should match pattern" }]));
    const root = await mount();
    const phone = root.querySelector('[name="phone_e164"]');
    phone.value = "617 555";
    submit(root.querySelector("form"));
    await settle();

    assert.equal(phone.getAttribute("aria-invalid"), "true");
    assert.match(root.querySelector('[role="alert"]').textContent, /Check Phone/);
  });

  it("hides parse and tailor token limits from the form since token limits are unconstrained", async () => {
    const root = await mount({ ...PROFILE, parse_max_tokens: 5000, tailor_max_tokens: 7000 });
    assert.equal(root.querySelector('[name="parse_max_tokens"]'), null);
    assert.equal(root.querySelector('[name="tailor_max_tokens"]'), null);
  });

  it("renders master job checking toggle and sends job_checking_enabled in payload", async () => {
    route("PUT /api/hunter/profile", ok(PROFILE));
    const root = await mount({ ...PROFILE, job_checking_enabled: true });
    const toggle = root.querySelector("#hunter-job-checking-toggle");
    assert.ok(toggle, "job checking master switch exists");
    assert.equal(toggle.checked, true);

    toggle.checked = false;
    submit(root.querySelector("form"));
    await settle();

    const sent = bodyOf(find("PUT", "/api/hunter/profile")[0]);
    assert.equal(sent.job_checking_enabled, false);
  });
});

/* .claude/specs/2026-10-27-hunter-autonomy-and-site-theme.md: R11 (skills
   inventory), R12 (the "Where you apply" multi-select), R13 (the Autonomous
   mode row), R15 (inline validation) and R16 (alerts accept 0). */

const key = (node, name) =>
  node.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
const type = (node, value) => {
  node.value = value;
  node.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
};
const regionsBox = (root) => root.querySelector(".hunter-regions .hunter-multi");
const option = (root, code) => root.querySelector(`.hunter-regions [role="option"][data-value="${code}"]`);
const STATUS_ON = {
  worker_enabled: true,
  worker_online: true,
  last_ping_at: null,
  consent_state: "ok",
  consent_expires_at: null,
  paused_at: null,
  paused_reason: null,
  warmup_remaining: 0,
  effective_mode: "auto_strong",
  next_slot: null,
  clicks_today: 0,
  portal_automation_available: false,
};

describe("the Autonomous mode (R13)", () => {
  it("renders its row with the label and description, under Phase 2 while the worker is off", async () => {
    const root = await mount();
    const radio = root.querySelector("#hunter-mode-autonomous");
    assert.ok(radio.closest(".hunter-modes-later"), "it sits with the other auto modes");
    assert.equal(radio.disabled, true);
    const text = root.querySelector('label[for="hunter-mode-autonomous"]').textContent;
    assert.match(text, /Autonomous \(even unconfirmed claims\)/);
    assert.match(
      text,
      /Submits fits at or above your auto minimum, even with unconfirmed L3 claims\. Every claim sent is logged on the application\./,
    );
  });

  it("asks for the terms again when moving to it from another auto mode, and Cancel keeps the saved mode", async () => {
    route("GET /api/hunter/automation/status", ok(STATUS_ON));
    const root = await mount({
      ...PROFILE,
      apply_mode: "auto_strong",
      auto_mode_confirmed_at: "2026-10-20T12:00:00Z",
      available_modes: [
        "copilot",
        "review_each",
        "review_documents",
        "auto_strong",
        "auto_all",
        "autonomous",
        "paused",
      ],
    });
    const radio = root.querySelector("#hunter-mode-autonomous");
    assert.equal(radio.disabled, false);
    click(radio);
    await settle();
    const dialog = document.getElementById("hunter-auto-terms");
    assert.ok(dialog, "the terms dialog opened");
    assert.match(dialog.textContent, /Autonomous \(even unconfirmed claims\)/);
    [...dialog.querySelectorAll("button")].find((node) => node.textContent.trim() === "Cancel").click();
    await settle();
    assert.equal(find("PUT", "/api/hunter/profile").length, 0);
    assert.equal(root.querySelector("#hunter-mode-auto_strong").checked, true);
  });
});

describe("skills inventory (R11)", () => {
  const INVENTORY = [
    { name: "Kafka", years: 6, level: "expert" },
    { name: "Flink", years: null, level: null },
  ];
  const rows = (root) => [...root.querySelectorAll(".hunter-skills .hunter-skill-row")];

  it("renders the existing inventory as editable rows", async () => {
    const root = await mount({ ...PROFILE, skills_inventory: INVENTORY });
    const section = root.querySelector("fieldset.hunter-skills");
    assert.equal(legendOf(section), "Skills inventory");
    const [kafka, flink] = rows(root);
    assert.equal(rows(root).length, 2);
    assert.equal(kafka.querySelector('[name="skill_name"]').value, "Kafka");
    const years = kafka.querySelector('[name="skill_years"]');
    assert.equal(years.value, "6");
    assert.deepEqual([years.min, years.max, years.step], ["0", "60", "0.5"]);
    assert.equal(kafka.querySelector('[name="skill_name"]').maxLength, 80);
    const level = kafka.querySelector('[name="skill_level"]');
    assert.equal(level.tagName, "SELECT", "the level is the custom combobox over a hidden select");
    assert.ok(level.classList.contains("sr-only"));
    assert.equal(level.value, "expert");
    assert.deepEqual(
      [...level.options].map((node) => node.value),
      ["", "familiar", "proficient", "expert"],
    );
    assert.equal(flink.querySelector('[name="skill_years"]').value, "");
    assert.equal(flink.querySelector('[name="skill_level"]').value, "");
    for (const control of kafka.querySelectorAll("input")) {
      assert.ok(root.querySelector(`label[for="${control.id}"]`), `${control.name} is labelled`);
    }
  });

  it("adds a row with focus on its name, removes a row, and sends [{name, years?, level?}] without blank rows", async () => {
    route("PUT /api/hunter/profile", ok(PROFILE));
    const root = await mount({ ...PROFILE, skills_inventory: INVENTORY });
    const add = [...root.querySelectorAll(".hunter-skills button")].find(
      (node) => node.textContent.trim() === "Add skill",
    );
    click(add);
    assert.equal(rows(root).length, 3);
    assert.equal(document.activeElement, rows(root)[2].querySelector('[name="skill_name"]'));
    type(rows(root)[2].querySelector('[name="skill_name"]'), "  Spark  ");
    rows(root)[2].querySelector('[name="skill_years"]').value = "2.5";
    click(add);
    assert.equal(rows(root).length, 4, "a fourth, blank row");

    const remove = rows(root)[1].querySelector(".hunter-skill-remove");
    assert.equal(remove.getAttribute("aria-label"), "Remove Flink");
    click(remove);
    assert.equal(rows(root).length, 3);
    assert.equal(
      document.activeElement,
      rows(root)[1].querySelector('[name="skill_name"]'),
      "focus moves to the next row",
    );

    submit(root.querySelector("form"));
    await settle();
    const sent = bodyOf(find("PUT", "/api/hunter/profile")[0]);
    assert.deepEqual(sent.skills_inventory, [
      { name: "Kafka", years: 6, level: "expert" },
      { name: "Spark", years: 2.5 },
    ]);
  });

  it("stops at 200 rows: Add disables, and removing one enables it again", async () => {
    const full = Array.from({ length: 200 }, (_, i) => ({ name: `Skill ${i}`, years: null, level: null }));
    const root = await mount({ ...PROFILE, skills_inventory: full });
    const add = [...root.querySelectorAll(".hunter-skills button")].find(
      (node) => node.textContent.trim() === "Add skill",
    );
    assert.equal(rows(root).length, 200);
    assert.equal(add.disabled, true);
    assert.match(document.getElementById(add.getAttribute("aria-describedby")).textContent, /200/);
    click(rows(root)[0].querySelector(".hunter-skill-remove"));
    assert.equal(add.disabled, false);
    click(add);
    assert.equal(rows(root).length, 200);
    assert.equal(add.disabled, true);
  });

  it("needs a name once a row holds years, and blocks Save on it", async () => {
    const root = await mount();
    const add = [...root.querySelectorAll(".hunter-skills button")].find(
      (node) => node.textContent.trim() === "Add skill",
    );
    click(add);
    const row = rows(root)[0];
    const name = row.querySelector('[name="skill_name"]');
    type(row.querySelector('[name="skill_years"]'), "3");
    assert.equal(name.required, true);
    submit(root.querySelector("form"));
    await settle();
    assert.equal(find("PUT", "/api/hunter/profile").length, 0);
    assert.equal(document.activeElement, name);
    assert.equal(name.getAttribute("aria-invalid"), "true");
    assert.equal(document.getElementById(`${name.id}-error`).textContent, "This field is required.");
  });
});

describe('"Where you apply" multi-select (R12)', () => {
  it("lists the region groups first, then countries by name, in an aria-multiselectable listbox", async () => {
    const root = await mount();
    const box = regionsBox(root);
    const list = box.querySelector('[role="listbox"]');
    assert.equal(list.getAttribute("aria-multiselectable"), "true");
    assert.equal(root.querySelectorAll('.hunter-regions input[type="checkbox"]').length, 0, "no checkbox grid");
    const codes = [...list.querySelectorAll('[role="option"]')].map((node) => node.dataset.value);
    assert.deepEqual(codes.slice(0, 4), ["REMOTE", "EU", "EEA", "LATAM"]);
    const names = [...list.querySelectorAll('[role="option"]')].slice(4).map((node) => node.textContent);
    assert.deepEqual(
      names,
      [...names].sort((a, b) => a.localeCompare(b)),
    );
    const trigger = box.querySelector('[role="combobox"]');
    assert.match(trigger.getAttribute("aria-labelledby"), /hunter-regions-legend/);
  });

  it("filters by name or by code, and says when nothing matches", async () => {
    const root = await mount();
    const box = regionsBox(root);
    click(box.querySelector('[role="combobox"]'));
    const search = box.querySelector('input[type="search"]');
    assert.equal(document.activeElement, search, "opening focuses the search");
    type(search, "kingdom");
    assert.equal(option(root, "GB").hidden, false);
    assert.equal(option(root, "US").hidden, true);
    type(search, "gb");
    assert.equal(option(root, "GB").hidden, false);
    assert.equal(option(root, "DE").hidden, true);
    type(search, "zzzz");
    assert.equal(box.querySelector(".hunter-multi-empty").hidden, false);
    type(search, "");
    assert.equal(option(root, "DE").hidden, false);
  });

  it("selects and deselects by click, shows a chip per choice, and a chip removes its own", async () => {
    route("PUT /api/hunter/profile", ok(PROFILE));
    const root = await mount();
    const box = regionsBox(root);
    const chips = () => [...box.querySelectorAll(".hunter-multi-chip-text")].map((node) => node.textContent);
    assert.equal(chips().length, 1);
    click(option(root, "GB"));
    click(option(root, "EU"));
    assert.equal(option(root, "GB").getAttribute("aria-selected"), "true");
    assert.equal(chips().length, 3);
    click(option(root, "GB"));
    assert.equal(option(root, "GB").getAttribute("aria-selected"), "false", "a second click deselects");
    assert.equal(chips().length, 2);

    const removeUs = [...box.querySelectorAll(".hunter-multi-chip-remove")].find((node) =>
      /United States/.test(node.getAttribute("aria-label")),
    );
    click(removeUs);
    assert.equal(option(root, "US").getAttribute("aria-selected"), "false");
    assert.equal(chips().length, 1);
    assert.equal(document.activeElement, box.querySelector(".hunter-multi-chip-remove"), "focus stays on a chip");

    submit(root.querySelector("form"));
    await settle();
    assert.deepEqual(bodyOf(find("PUT", "/api/hunter/profile")[0]).regions, ["EU"]);
  });

  it("stops at 20: the rest are disabled with a hint until one is removed", async () => {
    route("PUT /api/hunter/profile", ok(PROFILE));
    const twenty = REGION_CODES.slice(0, 20);
    const root = await mount({ ...PROFILE, regions: twenty });
    const box = regionsBox(root);
    const outside = REGION_CODES[20];
    assert.equal(option(root, outside).getAttribute("aria-disabled"), "true");
    assert.equal(box.querySelector(".hunter-multi-cap").hidden, false);
    click(option(root, outside));
    assert.equal(option(root, outside).getAttribute("aria-selected"), "false", "a disabled option is not chosen");
    click(option(root, twenty[0]));
    assert.equal(option(root, outside).hasAttribute("aria-disabled"), false);
    assert.equal(box.querySelector(".hunter-multi-cap").hidden, true);
    click(option(root, outside));
    submit(root.querySelector("form"));
    await settle();
    const sent = bodyOf(find("PUT", "/api/hunter/profile")[0]).regions;
    assert.equal(sent.length, 20);
    assert.deepEqual([...sent].sort(), [...twenty.slice(1), outside].sort());
  });

  it("works from the keyboard: Enter opens, arrows move, Enter and Space toggle, Escape closes to the trigger", async () => {
    const root = await mount();
    const box = regionsBox(root);
    const trigger = box.querySelector('[role="combobox"]');
    const search = box.querySelector('input[type="search"]');
    trigger.focus();
    key(trigger, "Enter");
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(document.activeElement, search);
    key(search, "ArrowDown");
    const first = box.querySelector('[role="option"]');
    assert.equal(document.activeElement, first);
    key(first, " ");
    assert.equal(first.getAttribute("aria-selected"), "true", "Space toggles on");
    key(first, "Enter");
    assert.equal(first.getAttribute("aria-selected"), "false", "Enter toggles off");
    key(first, "ArrowUp");
    const options = [...box.querySelectorAll('[role="option"]')];
    assert.equal(document.activeElement, options[options.length - 1], "ArrowUp wraps to the end");
    key(document.activeElement, "Home");
    assert.equal(document.activeElement, first);
    key(first, "Escape");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(box.querySelector(".hunter-multi-menu").hidden, true);
    assert.equal(document.activeElement, trigger);

    key(trigger, " ");
    type(search, "germany");
    const enter = new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    search.dispatchEvent(enter);
    assert.equal(enter.defaultPrevented, true, "Enter in the search never submits the form");
    assert.equal(option(root, "DE").getAttribute("aria-selected"), "true", "it picks the first match");
    assert.equal(find("PUT", "/api/hunter/profile").length, 0);
  });
});

describe("inline validation (R15) and the alerts field (R16)", () => {
  it("shows a min violation as you type, linked by aria-describedby, and clears it once valid", async () => {
    const root = await mount();
    const pace = root.querySelector('[name="pace_min_interval_minutes"]');
    type(pace, "1");
    assert.equal(pace.getAttribute("aria-invalid"), "true");
    const error = document.getElementById(`${pace.id}-error`);
    assert.equal(error.textContent, "Must be at least 15.");
    assert.ok(pace.getAttribute("aria-describedby").split(" ").includes(error.id));
    type(pace, "30");
    assert.equal(pace.hasAttribute("aria-invalid"), false);
    assert.equal(document.getElementById(`${pace.id}-error`), null);
    assert.equal((pace.getAttribute("aria-describedby") || "").includes("-error"), false);
  });

  it("checks on blur as well", async () => {
    const root = await mount();
    const fit = root.querySelector('[name="auto_min_fit_score"]');
    fit.value = "101";
    fit.dispatchEvent(new dom.window.FocusEvent("blur"));
    assert.equal(document.getElementById(`${fit.id}-error`).textContent, "Must be at most 100.");
  });

  it("blocks Save while a field is invalid and moves focus to it", async () => {
    route("PUT /api/hunter/profile", ok(PROFILE));
    const root = await mount();
    const pace = root.querySelector('[name="pace_min_interval_minutes"]');
    pace.value = "1";
    submit(root.querySelector("form"));
    await settle();
    assert.equal(find("PUT", "/api/hunter/profile").length, 0, "nothing is sent");
    assert.equal(document.activeElement, pace);
    assert.equal(pace.getAttribute("aria-invalid"), "true");
    assert.match(root.querySelector('[role="alert"]').textContent, /Fix the highlighted fields/);
  });

  it("accepts 0 jobs a day from email alerts, and sends it (R16)", async () => {
    route("PUT /api/hunter/profile", ok(PROFILE));
    const root = await mount();
    const alerts = root.querySelector('[name="jobs_per_day_alerts"]');
    assert.equal(alerts.min, "0");
    assert.equal(document.getElementById(`${alerts.id}-hint`).textContent, "0 to 50; 0 turns alert capture off.");
    type(alerts, "0");
    assert.equal(alerts.hasAttribute("aria-invalid"), false, "0 is valid");
    submit(root.querySelector("form"));
    await settle();
    assert.equal(bodyOf(find("PUT", "/api/hunter/profile")[0]).jobs_per_day_alerts, 0);
  });
});
