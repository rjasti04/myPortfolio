import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { useHunterDom, settle, ok, fail, bodyOf, find, route, container, submit } from "./hunter-test-helpers.js";

/* R21 (.claude/specs/2026-10-28-hunter-employer-match.md): under each
   applying vendor's consent card in the Vault, "Let Autonomous mode create
   employer accounts", with its own consent text and expiry, through the
   step-up when turned on - driven against a stubbed fetch. */

useHunterDom();

let createVault;
let MESSAGES;
before(async () => {
  ({ createVault } = await import("../js/hunter/hunter-vault.js"));
  ({ MESSAGES } = await import("../js/hunter/hunter-api.js"));
});

const days = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const GRANT = ok({ step_up_expires_at: "2026-10-28T12:05:00Z", max_age_seconds: 300 });

const VENDOR = (vendor, label, over = {}) => ({
  vendor,
  label,
  applies: true,
  experimental: true,
  enabled: true,
  available: true,
  consent_text: `${label} terms.`,
  consent_version: `${vendor}-v1`,
  consent_expires_at: days(20),
  autonomous_enabled: false,
  autonomous_consent_text: `${label}: Hunter creates accounts on its own.`,
  autonomous_consent_version: `${vendor}-auto-v1`,
  autonomous_expires_at: null,
  ...over,
});

const STATUS = (vendors, over = {}) => ({
  worker_enabled: true,
  worker_online: true,
  last_ping_at: null,
  consent_state: "ok",
  consent_expires_at: null,
  paused_at: null,
  paused_reason: null,
  warmup_remaining: 0,
  effective_mode: "autonomous",
  next_slot: null,
  clicks_today: 0,
  portal_automation_available: true,
  portal_automation_enabled: true,
  portal_automation_offered: true,
  portal_consent_text: "Workday terms.",
  portal_consent_version: "wd-2026-10",
  portal_consent_expires_at: days(20),
  portal_vendors: vendors,
  ...over,
});

async function mountVault(status) {
  route("GET /api/hunter/vault/accounts", ok({ operator_access_notice: "The operator can decrypt these.", items: [] }));
  route("GET /api/hunter/automation/status", ok(status));
  const root = container();
  await createVault(root, { user: { is_totp_enabled: false } }).load();
  return root;
}

async function passStepUp() {
  const dialog = document.getElementById("hunter-stepup");
  assert.ok(dialog, "the step-up opened");
  dialog.querySelector("#hunter-stepup-password").value = "pw";
  submit(dialog.querySelector("form"));
  await settle();
  await settle();
}

const flip = async (box, checked) => {
  box.checked = checked;
  box.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
};

describe("Autonomous account switch (R21)", () => {
  it("sits under each applying vendor's card with its own text, and not under MyGreenhouse", async () => {
    const root = await mountVault(
      STATUS([
        VENDOR("workday", "Workday", { experimental: false }),
        VENDOR("icims", "iCIMS"),
        VENDOR("mygreenhouse", "MyGreenhouse", { applies: false, autonomous_consent_text: "" }),
      ]),
    );
    const workday = root.querySelector("#hunter-portal-consent");
    const box = workday.querySelector("#hunter-portal-autonomous");
    assert.ok(box, "Workday has the switch, from its vendor entry");
    assert.equal(box.type, "checkbox");
    assert.equal(box.checked, false);
    assert.equal(box.disabled, false);
    assert.match(box.closest(".hunter-check").textContent, /Let Autonomous mode create employer accounts/);
    const text = workday.querySelector("#hunter-portal-autonomous-text");
    assert.equal(text.textContent, "Workday: Hunter creates accounts on its own.");
    assert.ok(box.getAttribute("aria-describedby").split(" ").includes(text.id));
    const icims = root.querySelector("#hunter-portal-consent-icims");
    assert.ok(icims.querySelector("#hunter-portal-autonomous-icims"));
    assert.equal(root.querySelector("#hunter-portal-consent-mygreenhouse .hunter-portal-autonomous"), null);
  });

  it('shows an opt-in as on with its expiry, and a lapsed one as off with "Consent expired"', async () => {
    const root = await mountVault(
      STATUS([
        VENDOR("workday", "Workday", { autonomous_enabled: true, autonomous_expires_at: days(25) }),
        VENDOR("icims", "iCIMS", { autonomous_enabled: true, autonomous_expires_at: days(-1) }),
      ]),
    );
    const on = root.querySelector("#hunter-portal-autonomous");
    assert.equal(on.checked, true);
    assert.match(root.querySelector("#hunter-portal-autonomous-hint").textContent, /Consent valid until/);
    const lapsed = root.querySelector("#hunter-portal-autonomous-icims");
    assert.equal(lapsed.checked, false);
    assert.match(root.querySelector("#hunter-portal-autonomous-icims-hint").textContent, /Consent expired/);
  });

  it("turns on through the step-up with the autonomous consent version, then redraws", async () => {
    route("PUT /api/hunter/portal-automation/autonomous", [fail(403, "step_up_required"), ok({})]);
    route("POST /api/hunter/step-up", GRANT);
    const root = await mountVault(STATUS([VENDOR("workday", "Workday"), VENDOR("icims", "iCIMS")]));
    route(
      "GET /api/hunter/automation/status",
      ok(
        STATUS([
          VENDOR("workday", "Workday"),
          VENDOR("icims", "iCIMS", { autonomous_enabled: true, autonomous_expires_at: days(30) }),
        ]),
      ),
    );
    await flip(root.querySelector("#hunter-portal-autonomous-icims"), true);
    await passStepUp();
    const puts = find("PUT", "/api/hunter/portal-automation/autonomous");
    assert.equal(puts.length, 2, "retried once after the step-up");
    assert.deepEqual(bodyOf(puts[1]), { vendor: "icims", enabled: true, consent_version: "icims-auto-v1" });
    assert.equal(find("PUT", "/api/hunter/portal-automation").length, 0, "the vendor switch is untouched");
    const fresh = root.querySelector("#hunter-portal-autonomous-icims");
    assert.equal(fresh.checked, true);
    assert.equal(document.activeElement, fresh, "focus stays on the switch after the redraw");
  });

  it("turns off with no step-up", async () => {
    route("PUT /api/hunter/portal-automation/autonomous", ok({}));
    const root = await mountVault(
      STATUS([VENDOR("workday", "Workday", { autonomous_enabled: true, autonomous_expires_at: days(10) })]),
    );
    const before = find("POST", "/api/hunter/step-up").length;
    await flip(root.querySelector("#hunter-portal-autonomous"), false);
    const puts = find("PUT", "/api/hunter/portal-automation/autonomous");
    assert.deepEqual(bodyOf(puts[puts.length - 1]), { vendor: "workday", enabled: false });
    assert.equal(find("POST", "/api/hunter/step-up").length, before);
  });

  it("is disabled while the vendor's own automation is off", async () => {
    const root = await mountVault(
      STATUS([VENDOR("workday", "Workday"), VENDOR("icims", "iCIMS", { enabled: false, available: false })]),
    );
    const box = root.querySelector("#hunter-portal-autonomous-icims");
    assert.equal(box.disabled, true);
    assert.match(
      root.querySelector("#hunter-portal-autonomous-icims-hint").textContent,
      /Turn on iCIMS automation above first/,
    );
  });

  it("puts the switch back and says why when the server refuses", async () => {
    route("PUT /api/hunter/portal-automation/autonomous", fail(409, "portal_automation_off"));
    const root = await mountVault(STATUS([VENDOR("workday", "Workday")]));
    const box = root.querySelector("#hunter-portal-autonomous");
    await flip(box, true);
    assert.equal(box.checked, false);
    const alert = root.querySelector('.hunter-portal-autonomous [role="alert"]');
    assert.ok(alert.textContent.includes(MESSAGES.portal_automation_off));
  });

  it("has a message for every code the route can refuse with", () => {
    for (const code of [
      "portal_automation_off",
      "portal_automation_disabled",
      "portal_consent_required",
      "unknown_vendor",
      "step_up_required",
    ]) {
      assert.ok(MESSAGES[code], code);
    }
  });
});
