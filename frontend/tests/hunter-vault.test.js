import { describe, it, mock, before } from "node:test";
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

/* R27 (.claude/specs/2026-10-03-hunter.md): the vault, its step-up and its 30-second re-mask, driven against a
   stubbed fetch. Moved from hunter-ui.test.js; shared setup is in
   hunter-test-helpers.js. */

useHunterDom();

let createVault;
let MESSAGES;
before(async () => {
  ({ createVault } = await import("../js/hunter/hunter-vault.js"));
  ({ MESSAGES } = await import("../js/hunter/hunter-api.js"));
});

describe("vault", () => {
  const ACCOUNTS = {
    operator_access_notice: "The site operator can technically decrypt stored passwords.",
    items: [
      {
        id: "v1",
        vendor: "workday",
        company_name: "Acme",
        tenant_host: "acme.wd5.myworkdayjobs.com",
        login_url: null,
        login_email: "me@example.com",
        username: null,
        origin: "imported",
        state: "active",
        auth_kind: "password",
        rotation_recommended: false,
        has_password: true,
        secret_version: 1,
        created_at: null,
        last_login_at: null,
        purged_at: null,
      },
    ],
  };

  it("shows the operator notice before the add form", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    const root = container();
    await createVault(root, {}).load();
    const notice = root.querySelector("#hunter-vault-notice");
    const form = root.querySelector("#hunter-vault-add");
    assert.match(notice.textContent, /technically decrypt/);
    assert.ok(notice.compareDocumentPosition(form) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("reveals through step-up, then removes the password from the DOM after 30 s", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    route("POST /api/hunter/vault/accounts/v1/reveal", [
      fail(403, "step_up_required"),
      ok({
        login_url: "https://acme.wd5.myworkdayjobs.com",
        login_email: "me@example.com",
        username: null,
        password: "Tr0ub4dor&3",
      }),
    ]);
    route("POST /api/hunter/step-up", ok({ step_up_expires_at: "2026-10-03T12:05:00Z", max_age_seconds: 300 }));
    const root = container();
    await createVault(root, { user: { is_totp_enabled: true } }).load();

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      click(root.querySelector(".hunter-reveal"));
      await settle();
      const dialog = document.getElementById("hunter-stepup");
      assert.ok(dialog, "the step-up dialog opened");
      assert.equal(dialog.tagName, "DIALOG");
      assert.ok(dialog.hasAttribute("open"));
      const code = dialog.querySelector("#hunter-stepup-code");
      assert.ok(code, "a 2FA account is asked for the code");
      dialog.querySelector("#hunter-stepup-password").value = "hunter2";
      code.value = "123456";
      submit(dialog.querySelector("form"));
      await settle();

      assert.deepEqual(bodyOf(find("POST", "/api/hunter/step-up")[0]), { password: "hunter2", code: "123456" });
      assert.equal(find("POST", "/api/hunter/vault/accounts/v1/reveal").length, 2, "retried once after step-up");
      assert.equal(document.getElementById("hunter-stepup"), null, "the dialog is gone");
      assert.equal(root.querySelector(".hunter-secret-value").textContent, "Tr0ub4dor&3");

      mock.timers.tick(29_999);
      assert.ok(root.textContent.includes("Tr0ub4dor&3"));
      mock.timers.tick(1);
      assert.equal(root.querySelector(".hunter-secret-value"), null, "removed, not hidden");
      assert.ok(!document.body.innerHTML.includes("Tr0ub4dor&3"));
      assert.ok(!JSON.stringify({ ...localStorage }).includes("Tr0ub4dor"));
      assert.ok(!JSON.stringify({ ...sessionStorage }).includes("Tr0ub4dor"));
    } finally {
      mock.timers.reset();
    }
  });

  it("drops a reveal that answers after sign-out: no password in the page, nothing announced", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    let answer;
    const late = new Promise((resolve) => {
      answer = resolve;
    });
    route("POST /api/hunter/vault/accounts/v1/reveal", () => late.then(() => ok({ password: "late-secret-9" })));
    const root = container();
    const tab = createVault(root, { user: { is_totp_enabled: false } });
    await tab.load();
    const status = document.getElementById("hunter-status");
    const before = status ? status.textContent : "";
    click(root.querySelector(".hunter-reveal"));
    await settle();
    tab.clear(); // sign-out or a lost role while the request is in flight
    answer();
    await settle();
    assert.doesNotMatch(document.body.textContent, /late-secret-9/);
    if (status) assert.equal(status.textContent, before, "nothing was announced");
  });

  it("asks for no code when 2FA is off, and a cancelled step-up reveals nothing", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    route("POST /api/hunter/vault/accounts/v1/reveal", fail(403, "step_up_required"));
    const root = container();
    await createVault(root, { user: { is_totp_enabled: false } }).load();
    click(root.querySelector(".hunter-reveal"));
    await settle();
    const dialog = document.getElementById("hunter-stepup");
    assert.equal(dialog.querySelector("#hunter-stepup-code"), null);
    click(byText(dialog, "button", "Cancel"));
    await settle();
    assert.equal(document.getElementById("hunter-stepup"), null);
    assert.equal(find("POST", "/api/hunter/step-up").length, 0);
    assert.equal(root.querySelector(".hunter-secret-value"), null);
  });

  it("exports through step-up as a CSV download, and shows a generated password once, masked", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    route("POST /api/hunter/vault/export", [fail(403, "step_up_required"), ok("vendor,password\nworkday,x")]);
    route("POST /api/hunter/step-up", ok({ step_up_expires_at: "2026-10-03T12:05:00Z", max_age_seconds: 300 }));
    route("POST /api/hunter/vault/accounts", ok({ account: ACCOUNTS.items[0], generated_password: "G3n-Pass!" }));
    const blobs = [];
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      blobs.push(blob);
      return "blob:test";
    };
    try {
      const root = container();
      await createVault(root, { user: { is_totp_enabled: false } }).load();
      click(byText(root, "button", "Export CSV"));
      click(document.body.querySelector(".confirm-modal-confirm"));
      await settle();
      const dialog = document.getElementById("hunter-stepup");
      dialog.querySelector("#hunter-stepup-password").value = "pw";
      submit(dialog.querySelector("form"));
      await settle();
      assert.equal(find("POST", "/api/hunter/vault/export").length, 2);
      assert.equal(blobs.length, 1);
      assert.equal(blobs[0].type, "text/csv");

      const form = root.querySelector("#hunter-vault-add");
      form.querySelector('select[name="mode"]').value = "generate";
      form.querySelector('input[name="login_url"]').value = "https://acme.wd5.myworkdayjobs.com/login";
      form.querySelector('input[name="login_email"]').value = "me@example.com";
      submit(form);
      await settle();
      const sent = bodyOf(find("POST", "/api/hunter/vault/accounts")[0]);
      assert.equal(sent.mode, "generate");
      assert.equal(sent.password, undefined);
      const out = root.querySelector("#hunter-generated-password");
      assert.equal(out.type, "password");
      assert.equal(out.value, "G3n-Pass!");
      click(byText(root, "button", "Show"));
      assert.equal(out.type, "text");
    } finally {
      URL.createObjectURL = originalCreate;
    }
  });

  it("saves a typed password only through step-up, and clears the field after", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    route("POST /api/hunter/vault/accounts", [
      fail(403, "step_up_required"),
      ok({ account: ACCOUNTS.items[0], generated_password: null }),
    ]);
    route("POST /api/hunter/step-up", ok({ step_up_expires_at: "2026-10-03T12:05:00Z", max_age_seconds: 300 }));
    const root = container();
    await createVault(root, { user: { is_totp_enabled: false } }).load();
    const form = root.querySelector("#hunter-vault-add");
    form.querySelector('select[name="mode"]').value = "import";
    form.querySelector('input[name="login_url"]').value = "https://acme.wd5.myworkdayjobs.com/login";
    form.querySelector('input[name="login_email"]').value = "me@example.com";
    form.querySelector('input[name="password"]').value = "Portal-Only-1";
    submit(form);
    await settle();

    const dialog = document.getElementById("hunter-stepup");
    assert.ok(dialog, "a typed password asks for the step-up");
    dialog.querySelector("#hunter-stepup-password").value = "pw";
    submit(dialog.querySelector("form"));
    await settle();

    const posts = find("POST", "/api/hunter/vault/accounts");
    assert.equal(posts.length, 2, "retried once after step-up");
    assert.equal(bodyOf(posts[1]).password, "Portal-Only-1");
    assert.equal(form.querySelector('input[name="password"]').value, "");
    assert.equal(document.getElementById("hunter-stepup"), null);
  });

  /* R40 (Revision 2): purpose line, list first, row-scoped errors, a quiet
     countdown, vendor labels, and Export confirming before step-up. */

  const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);

  it("renders the purpose line after the operator notice", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    const root = container();
    await createVault(root, {}).load();
    const notice = root.querySelector("#hunter-vault-notice");
    const purpose = root.querySelector(".hunter-vault-purpose");
    assert.ok(purpose, "a purpose line is shown");
    assert.match(purpose.textContent, /^Keep the logins you create on employer job portals in one place\./);
    assert.match(purpose.textContent, /asks for your password and authenticator code\.$/);
    assert.ok(follows(notice, purpose), "the notice comes first");
  });

  it('renders the account list before the "Add account" details', async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    const root = container();
    await createVault(root, {}).load();
    const row = root.querySelector('.hunter-account[data-id="v1"]');
    const details = root.querySelector("#hunter-vault-add").closest("details");
    assert.ok(row && details);
    assert.equal(details.open, false, "the add form starts folded");
    assert.ok(follows(row, details), "the list comes first");
    assert.match(row.textContent, /acme\.wd5\.myworkdayjobs\.com/, "the tenant host, as text");
    assert.match(row.textContent, /me@example\.com/);
    assert.match(row.textContent, /Active/, "the state in words");
    assert.match(row.textContent, /No login recorded/);
  });

  it("shows a Reveal 429 inside that account's row, and nowhere else", async () => {
    route(
      "GET /api/hunter/vault/accounts",
      ok({
        ...ACCOUNTS,
        items: [
          ACCOUNTS.items[0],
          {
            ...ACCOUNTS.items[0],
            id: "v2",
            company_name: "Beta",
            tenant_host: "beta.greenhouse.io",
            vendor: "greenhouse",
          },
        ],
      }),
    );
    route("POST /api/hunter/vault/accounts/v1/reveal", fail(429, "reveal_rate_limited"));
    const root = container();
    await createVault(root, {}).load();
    const status = document.getElementById("hunter-status");
    status.textContent = "";
    click(root.querySelector('.hunter-account[data-id="v1"] .hunter-reveal'));
    await settle();
    const alerts = root.querySelectorAll('[role="alert"]');
    assert.equal(alerts.length, 1, "one inline error");
    assert.equal(alerts[0].textContent, MESSAGES.reveal_rate_limited);
    assert.equal(alerts[0].closest(".hunter-account").dataset.id, "v1", "on the row that failed");
    assert.equal(status.textContent, "", "not repeated in the live region");
  });

  it("announces the reveal once at the start and once at the end, with a visible countdown between", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    route(
      "POST /api/hunter/vault/accounts/v1/reveal",
      ok({
        login_url: "https://acme.wd5.myworkdayjobs.com",
        login_email: "me@example.com",
        username: null,
        password: "S3cret-Now",
      }),
    );
    const root = container();
    await createVault(root, {}).load();
    const status = document.getElementById("hunter-status");
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      click(root.querySelector(".hunter-reveal"));
      await settle();
      assert.match(status.textContent, /^Password shown for 30 seconds/);
      const countdown = root.querySelector(".hunter-countdown");
      assert.equal(countdown.textContent, "Hides in 30 s");
      mock.timers.tick(1_000);
      assert.equal(countdown.textContent, "Hides in 29 s");
      mock.timers.tick(28_000);
      assert.equal(countdown.textContent, "Hides in 1 s");
      assert.match(status.textContent, /^Password shown for 30 seconds/, "the countdown is not announced");
      mock.timers.tick(999);
      assert.ok(root.textContent.includes("S3cret-Now"));
      mock.timers.tick(1);
      assert.equal(root.querySelector(".hunter-secret-value"), null);
      assert.ok(!document.body.innerHTML.includes("S3cret-Now"));
      assert.match(status.textContent, /^Password hidden again/);
    } finally {
      mock.timers.reset();
    }
  });

  it('labels the vendor "Workday", never the raw "workday"', async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    const root = container();
    await createVault(root, {}).load();
    const row = root.querySelector('.hunter-account[data-id="v1"]');
    const vendorBadge = [...row.querySelectorAll(".admin-badge")].map((node) => node.textContent.trim());
    assert.ok(vendorBadge.includes("Workday"));
    assert.ok(!/\bworkday\b/.test(row.textContent), "no raw vendor code in the row");
    const option = root.querySelector('#hunter-vault-add select[name="vendor"] option[value="workday"]');
    assert.equal(option.textContent, "Workday");
  });

  it("confirms an export before the step-up, and Cancel sends nothing", async () => {
    route("GET /api/hunter/vault/accounts", ok(ACCOUNTS));
    route("POST /api/hunter/vault/export", fail(403, "step_up_required"));
    const root = container();
    await createVault(root, { user: { is_totp_enabled: false } }).load();
    click(byText(root, "button", "Export CSV"));
    await settle();
    const modal = document.querySelector(".confirm-modal");
    assert.ok(modal.classList.contains("active") || modal.hasAttribute("open"), "the confirm is open");
    assert.match(modal.querySelector(".confirm-modal-body").textContent, /plain text/);
    assert.equal(document.getElementById("hunter-stepup"), null, "no step-up before the confirm");
    assert.equal(find("POST", "/api/hunter/vault/export").length, 0);
    click(modal.querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("POST", "/api/hunter/vault/export").length, 0, "Cancel sends nothing");
    assert.equal(find("POST", "/api/hunter/step-up").length, 0);
    assert.equal(document.getElementById("hunter-stepup"), null);
  });
});

describe("Workday automation in the Vault (R69, R72, R74, R87)", () => {
  const WD = (over = {}) => ({
    id: "w1",
    vendor: "workday",
    company_name: "Acme",
    tenant_host: "acme.wd5.myworkdayjobs.com",
    login_url: null,
    login_email: "me@example.com",
    username: null,
    origin: "generated",
    state: "active",
    auth_kind: "password",
    rotation_recommended: false,
    has_password: true,
    secret_version: 1,
    created_at: null,
    last_login_at: null,
    purged_at: null,
    bot_access_enabled: false,
    status_checks_enabled: true,
    last_status_check_at: "2026-10-07T06:00:00Z",
    next_status_check_at: "2026-10-07T18:00:00Z",
    ...over,
  });
  const LIST = (items) => ({ operator_access_notice: "The operator can decrypt these.", items });
  const STATUS = (over = {}) => ({
    worker_enabled: true,
    worker_online: true,
    last_ping_at: null,
    consent_state: "ok",
    consent_expires_at: null,
    paused_at: null,
    paused_reason: null,
    warmup_remaining: 0,
    effective_mode: "copilot",
    next_slot: null,
    clicks_today: 0,
    portal_automation_available: false,
    portal_automation_enabled: false,
    portal_automation_offered: true,
    portal_consent_text: "Workday terms restrict automated use.\nHunter creates an account in your name.",
    portal_consent_version: "wd-2026-10",
    portal_consent_expires_at: null,
    ...over,
  });
  const GRANT = ok({ step_up_expires_at: "2026-10-07T12:05:00Z", max_age_seconds: 300 });
  const days = (n) => new Date(Date.now() + n * 86_400_000).toISOString();

  async function mountVault(items, status) {
    route("GET /api/hunter/vault/accounts", ok(LIST(items)));
    if (status !== undefined) route("GET /api/hunter/automation/status", status);
    const root = container();
    await createVault(root, { user: { is_totp_enabled: false } }).load();
    return root;
  }
  const passStepUp = async () => {
    const dialog = document.getElementById("hunter-stepup");
    assert.ok(dialog, "the step-up opened");
    dialog.querySelector("#hunter-stepup-password").value = "pw";
    submit(dialog.querySelector("form"));
    await settle();
    await settle();
  };

  it("words every portal state", async () => {
    const { PORTAL_STATES } = await import("../js/hunter/hunter-labels.js");
    const expected = {
      pending_creation: /creating this account/,
      awaiting_verification: /verification email/,
      active: /Active/,
      needs_attention: /needs you to check/,
      locked_out: /Locked out/,
      user_managed: /You manage this account/,
      deletion_requested: /Deletion requested/,
      purged: /Removed/,
    };
    for (const [state, text] of Object.entries(expected)) assert.match(PORTAL_STATES[state].label, text, state);
    const root = await mountVault([WD({ state: "needs_attention" })], ok(STATUS()));
    assert.match(root.querySelector(".hunter-account").textContent, /Hunter needs you to check this account/);
    assert.doesNotMatch(root.querySelector(".hunter-account").textContent, /needs_attention/);
  });

  it("hides the consent card when the operator has not offered Workday and the user never opted in", async () => {
    const root = await mountVault([WD()], ok(STATUS({ portal_automation_offered: false })));
    assert.equal(root.querySelector("#hunter-portal-consent"), null);
    const none = await mountVault([WD()]);
    assert.equal(none.querySelector("#hunter-portal-consent"), null, "a failed status drops only the card");
    assert.ok(none.querySelector(".hunter-account"));
  });

  it("shows the consent as text above the list, and enables only with the box ticked, through the step-up", async () => {
    route("PUT /api/hunter/portal-automation", [
      fail(403, "step_up_required"),
      ok(STATUS({ portal_automation_enabled: true })),
    ]);
    route("POST /api/hunter/step-up", GRANT);
    const root = await mountVault([WD()], ok(STATUS({ portal_consent_text: "<b>Terms</b>\nline two" })));
    const consent = root.querySelector("#hunter-portal-consent");
    assert.ok(
      consent.compareDocumentPosition(root.querySelector(".hunter-vault-list")) &
        dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    );
    assert.equal(consent.querySelector(".hunter-consent-text").textContent, "<b>Terms</b>\nline two");
    assert.equal(consent.querySelector("b"), null, "never markup");
    const box = consent.querySelector("#hunter-portal-consent-ack");
    assert.equal(box.checked, false);
    assert.match(box.closest("label").textContent, /I have read this and accept it/);

    click(consent.querySelector("#hunter-portal-enable"));
    await settle();
    assert.equal(find("PUT", "/api/hunter/portal-automation").length, 0);
    assert.equal(box.getAttribute("aria-invalid"), "true");
    assert.match(consent.querySelector('[role="alert"]').textContent, /Tick the box/);

    route(
      "GET /api/hunter/automation/status",
      ok(
        STATUS({
          portal_automation_enabled: true,
          portal_automation_available: true,
          portal_consent_expires_at: days(30),
        }),
      ),
    );
    box.checked = true;
    click(consent.querySelector("#hunter-portal-enable"));
    await settle();
    await passStepUp();
    const puts = find("PUT", "/api/hunter/portal-automation");
    assert.equal(puts.length, 2, "retried once after the step-up");
    assert.deepEqual(bodyOf(puts[1]), { vendor: "workday", enabled: true, consent_version: "wd-2026-10" });
    const fresh = root.querySelector("#hunter-portal-consent");
    assert.match(fresh.textContent, /On/);
    assert.match(fresh.textContent, /Consent valid until/);
    assert.equal(fresh.querySelector("#hunter-portal-confirm"), null, "no Confirm again while the consent is fresh");
    assert.ok(fresh.querySelector("#hunter-portal-disable"));
  });

  it("disables with no step-up, offers Confirm again near expiry, and says why it is not running", async () => {
    route("PUT /api/hunter/portal-automation", ok(STATUS()));
    const root = await mountVault(
      [WD()],
      ok(
        STATUS({
          portal_automation_enabled: true,
          portal_automation_available: true,
          portal_consent_expires_at: days(3),
        }),
      ),
    );
    const consent = root.querySelector("#hunter-portal-consent");
    assert.ok(consent.querySelector("#hunter-portal-confirm"), "Confirm again within 5 days of expiry");

    route("GET /api/hunter/automation/status", ok(STATUS()));
    click(consent.querySelector("#hunter-portal-disable"));
    await settle();
    assert.deepEqual(bodyOf(find("PUT", "/api/hunter/portal-automation")[0]), { vendor: "workday", enabled: false });
    assert.equal(find("POST", "/api/hunter/step-up").length, 0);

    const off = await mountVault(
      [WD()],
      ok(
        STATUS({
          portal_automation_enabled: true,
          portal_automation_available: false,
          portal_automation_offered: false,
          portal_consent_expires_at: days(10),
        }),
      ),
    );
    assert.match(off.querySelector("#hunter-portal-consent").textContent, /switched off on this server/);
    const lapsed = await mountVault(
      [WD()],
      ok(
        STATUS({
          portal_automation_enabled: true,
          portal_automation_available: false,
          portal_consent_expires_at: days(-1),
        }),
      ),
    );
    const card = lapsed.querySelector("#hunter-portal-consent");
    assert.match(card.textContent, /consent has lapsed/);
    assert.ok(card.querySelector("#hunter-portal-confirm"));
  });

  it("with the operator switch off and a lapsed consent, blames the server and offers only Disable", async () => {
    const root = await mountVault(
      [WD()],
      ok(
        STATUS({
          portal_automation_enabled: true,
          portal_automation_available: false,
          portal_automation_offered: false,
          portal_consent_expires_at: days(-1),
        }),
      ),
    );
    const card = root.querySelector("#hunter-portal-consent");
    assert.match(card.textContent, /switched off on this server/);
    assert.doesNotMatch(card.textContent, /consent has lapsed/);
    assert.equal(card.querySelector("#hunter-portal-confirm"), null, "a confirmation cannot succeed");
    assert.equal(card.querySelector("#hunter-portal-consent-ack"), null);
    assert.ok(card.querySelector("#hunter-portal-disable"));
  });

  it("keeps focus on the card after Enable and Disable redraw it (WCAG 2.4.3)", async () => {
    route("PUT /api/hunter/portal-automation", ok(STATUS()));
    const root = await mountVault([WD()], ok(STATUS()));
    route(
      "GET /api/hunter/automation/status",
      ok(
        STATUS({
          portal_automation_enabled: true,
          portal_automation_available: true,
          portal_consent_expires_at: days(30),
        }),
      ),
    );
    root.querySelector("#hunter-portal-consent-ack").checked = true;
    click(root.querySelector("#hunter-portal-enable"));
    await settle();
    assert.equal(
      document.activeElement,
      root.querySelector("#hunter-portal-disable"),
      "on the control that answers it now",
    );

    route("GET /api/hunter/automation/status", ok(STATUS()));
    click(root.querySelector("#hunter-portal-disable"));
    await settle();
    assert.equal(document.activeElement, root.querySelector("#hunter-portal-enable"));
  });

  it('turns "Let Hunter sign in" on through the step-up and redraws the row', async () => {
    route("POST /api/hunter/vault/accounts/w1/bot-access", [
      fail(403, "step_up_required"),
      ok(WD({ bot_access_enabled: true })),
    ]);
    route("POST /api/hunter/step-up", GRANT);
    const root = await mountVault([WD()], ok(STATUS()));
    const box = root.querySelector('input[name="bot_access"]');
    assert.equal(document.querySelector(`label[for="${box.id}"]`).textContent, "Let Hunter sign in");
    assert.match(
      document.getElementById(box.getAttribute("aria-describedby")).textContent,
      /once per attempt, never retries/,
    );
    box.checked = true;
    box.dispatchEvent(new window.Event("change"));
    await settle();
    await passStepUp();
    const posts = find("POST", "/api/hunter/vault/accounts/w1/bot-access");
    assert.equal(posts.length, 2);
    assert.deepEqual(bodyOf(posts[1]), { enabled: true });
    const fresh = root.querySelector('input[name="bot_access"]');
    assert.equal(fresh.checked, true);
    assert.equal(document.activeElement, fresh, "focus stays on the switch");
  });

  it("puts the switch back when the step-up is cancelled", async () => {
    route("POST /api/hunter/vault/accounts/w1/bot-access", fail(403, "step_up_required"));
    const root = await mountVault([WD()], ok(STATUS()));
    const box = root.querySelector('input[name="bot_access"]');
    box.checked = true;
    box.dispatchEvent(new window.Event("change"));
    await settle();
    click(byText(document.getElementById("hunter-stepup"), "button", "Cancel"));
    await settle();
    assert.equal(box.checked, false);
    assert.match(root.querySelector(".hunter-account-msg").textContent, /cancelled/);
  });

  it("toggles daily status checks with no step-up, showing the last and next check", async () => {
    route("PATCH /api/hunter/vault/accounts/w1/status-checks", ok(WD({ status_checks_enabled: false })));
    const root = await mountVault([WD()], ok(STATUS()));
    const box = root.querySelector('input[name="status_checks"]');
    assert.equal(document.querySelector(`label[for="${box.id}"]`).textContent, "Check application status daily");
    const hint = document.getElementById(box.getAttribute("aria-describedby")).textContent;
    assert.match(hint, /Last checked .+next check /);
    box.checked = false;
    box.dispatchEvent(new window.Event("change"));
    await settle();
    assert.deepEqual(bodyOf(find("PATCH", "/api/hunter/vault/accounts/w1/status-checks")[0]), { enabled: false });
    assert.equal(find("POST", "/api/hunter/step-up").length, 0);
    assert.equal(root.querySelector('input[name="status_checks"]').checked, false);
  });

  it("offers no Workday switches on other vendors", async () => {
    const root = await mountVault([WD({ id: "g1", vendor: "greenhouse" })], ok(STATUS()));
    assert.equal(root.querySelector('input[name="bot_access"]'), null);
  });

  const VENDOR = (vendor, label, over = {}) => ({
    vendor,
    label,
    applies: true,
    experimental: true,
    enabled: false,
    available: false,
    consent_text: `${label} terms.`,
    consent_version: `${vendor}-v1`,
    consent_expires_at: null,
    ...over,
  });
  const VENDORS_STATUS = (over = {}) =>
    STATUS({
      portal_vendors: [
        VENDOR("workday", "Workday", { experimental: false }),
        VENDOR("icims", "iCIMS"),
        VENDOR("mygreenhouse", "MyGreenhouse", { applies: false }),
        ...(over.extra || []),
      ],
    });

  it("draws one consent card per portal vendor, Workday first and unchanged, each with its own text (R94, R125)", async () => {
    const root = await mountVault([WD()], ok(VENDORS_STATUS()));
    const cards = [...root.querySelectorAll(".hunter-portal-card")];
    assert.deepEqual(
      cards.map((node) => node.dataset.vendor),
      ["workday", "icims", "mygreenhouse"],
    );
    assert.equal(cards[0].id, "hunter-portal-consent");
    assert.ok(cards[0].querySelector("#hunter-portal-enable"));
    assert.doesNotMatch(cards[0].textContent, /Experimental/);
    const icims = root.querySelector("#hunter-portal-consent-icims");
    assert.match(icims.textContent, /iCIMS automation/);
    assert.match(icims.textContent, /Experimental/);
    assert.match(icims.textContent, /Off/);
    assert.equal(icims.querySelector(".hunter-consent-text").textContent, "iCIMS terms.");
    assert.match(
      root.querySelector("#hunter-portal-consent-mygreenhouse").textContent,
      /only to read your application statuses/,
    );
  });

  it("enables another vendor with its own consent version through the step-up", async () => {
    route("PUT /api/hunter/portal-automation", [fail(403, "step_up_required"), ok({})]);
    route("POST /api/hunter/step-up", GRANT);
    const root = await mountVault([WD()], ok(VENDORS_STATUS()));
    const icims = root.querySelector("#hunter-portal-consent-icims");
    click(icims.querySelector("#hunter-portal-enable-icims"));
    await settle();
    assert.match(icims.querySelector('[role="alert"]').textContent, /Tick the box to accept the iCIMS terms first/);
    assert.equal(find("PUT", "/api/hunter/portal-automation").length, 0);
    icims.querySelector("#hunter-portal-consent-icims-ack").checked = true;
    click(icims.querySelector("#hunter-portal-enable-icims"));
    await settle();
    await passStepUp();
    const puts = find("PUT", "/api/hunter/portal-automation");
    assert.equal(puts.length, 2);
    assert.deepEqual(bodyOf(puts[1]), { vendor: "icims", enabled: true, consent_version: "icims-v1" });
  });

  it("says why an enabled vendor is not running, and disables it with no step-up", async () => {
    route("PUT /api/hunter/portal-automation", ok({}));
    const root = await mountVault(
      [WD()],
      ok(VENDORS_STATUS({ extra: [VENDOR("taleo", "Oracle Taleo", { enabled: true })] })),
    );
    const taleo = root.querySelector("#hunter-portal-consent-taleo");
    assert.match(taleo.textContent, /On, but not running/);
    assert.match(taleo.textContent, /so Hunter does not use Oracle Taleo/);
    click(taleo.querySelector("#hunter-portal-disable-taleo"));
    await settle();
    assert.deepEqual(bodyOf(find("PUT", "/api/hunter/portal-automation")[0]), { vendor: "taleo", enabled: false });
  });

  it("lets an Oracle or MyGreenhouse import leave the password empty, and says why", async () => {
    route("POST /api/hunter/vault/accounts", ok({ ...WD(), vendor: "oracle" }));
    const root = await mountVault([], ok(STATUS()));
    const form = root.querySelector("#hunter-vault-add");
    const vendor = form.querySelector('select[name="vendor"]');
    const password = form.querySelector('[name="password"]');
    assert.equal(document.querySelector(`label[for="${password.id}"]`).textContent, "Password");
    vendor.value = "oracle";
    vendor.dispatchEvent(new Event("change", { bubbles: true }));
    assert.equal(document.querySelector(`label[for="${password.id}"]`).textContent, "Password (optional)");
    assert.match(
      document.getElementById(password.getAttribute("aria-describedby")).textContent,
      /code sent to your email/,
    );
    form.querySelector('[name="login_url"]').value = "https://acme.fa.oraclecloud.com/sign-in";
    form.querySelector('[name="login_email"]').value = "me@example.com";
    submit(form);
    await settle();
    await settle();
    const posts = find("POST", "/api/hunter/vault/accounts");
    assert.equal(posts.length, 1);
    assert.equal("password" in bodyOf(posts[0]), false);
    assert.equal(bodyOf(posts[0]).vendor, "oracle");
  });
});

describe("vault add pattern (R22, R23)", () => {
  const NOTICE = "The site operator can technically decrypt stored passwords.";

  it('with no accounts: no Export CSV, the add form closed after the list, and "Add a portal account" opens it', async () => {
    route("GET /api/hunter/vault/accounts", ok({ operator_access_notice: NOTICE, items: [] }));
    const root = container();
    await createVault(root, {}).load();
    assert.equal(byText(root, "button", "Export CSV"), undefined);
    const details = root.querySelector("details.hunter-vault-add-details");
    assert.equal(details.open, false);
    const list = details.previousElementSibling;
    assert.match(list.querySelector(".admin-card-title").textContent, /Portal accounts/);
    click(byText(list, "button", "Add a portal account"));
    assert.equal(details.open, true);
    assert.equal(document.activeElement, details.querySelector("#hunter-vault-add select, #hunter-vault-add input"));
    assert.match(
      root.querySelector("#hunter-vault-notice").textContent,
      /technically decrypt/,
      "the notice is unchanged",
    );
    assert.equal(root.querySelector("#hunter-vault-notice button"), null, "and not dismissible");
  });

  it("with an account: Export CSV shows, and the add form stays closed", async () => {
    route(
      "GET /api/hunter/vault/accounts",
      ok({
        operator_access_notice: NOTICE,
        items: [
          {
            id: "v1",
            vendor: "workday",
            company_name: "Acme",
            tenant_host: "acme.wd5.myworkdayjobs.com",
            login_url: null,
            login_email: "me@example.com",
            username: null,
            origin: "imported",
            state: "active",
            auth_kind: "password",
            rotation_recommended: false,
            has_password: true,
            secret_version: 1,
            created_at: null,
            last_login_at: null,
            purged_at: null,
          },
        ],
      }),
    );
    const root = container();
    await createVault(root, {}).load();
    assert.ok(byText(root, "button", "Export CSV"));
    assert.equal(root.querySelector("details.hunter-vault-add-details").open, false);
  });
});
