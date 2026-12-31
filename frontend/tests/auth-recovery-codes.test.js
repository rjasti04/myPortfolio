// 2FA recovery codes (spec 2026-11-19-review-followups R25).
//
// The codes are shown once - after turning 2FA on and after a regenerate - and
// must never reach the DOM as markup, nor outlive "I've saved these". The
// sign-in and disable code fields take either a 6-digit TOTP or a recovery
// code, checked client-side by the same rule the server applies (R21), because
// a verify submit spends the single-use pre-auth token whatever the result.
//
// Same harness as auth-2fa.test.js: the real index.html plus the real module,
// since the bugs this guards against live where the markup and module meet.
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const PASSWORD = "[redacted:env-secret]";
const HOSTILE = '<img src=x onerror="window.__pwned=1">';
const CODES = [HOSTILE, ...Array.from({ length: 9 }, (_, i) => `abcde-fgh${i}j`)];
const NEW_CODES = Array.from({ length: 10 }, (_, i) => `vwxyz-qrs${i}t`);

const WINDOW_KEYS = [
  "HTMLElement",
  "Element",
  "Event",
  "CustomEvent",
  "Node",
  "getComputedStyle",
  "MutationObserver",
  "DOMParser",
  "AbortController",
];

function installDom(html, url) {
  const dom = new JSDOM(html, { url });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.sessionStorage = dom.window.sessionStorage;
  Object.defineProperty(global, "navigator", { value: dom.window.navigator, configurable: true });
  for (const key of WINDOW_KEYS) {
    if (dom.window[key] !== undefined) global[key] = dom.window[key];
  }
  global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  dom.window.matchMedia = (query = "") => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  global.matchMedia = dom.window.matchMedia;
  dom.window.scrollTo = () => {};
  document.documentElement.classList.add("js-enabled");
  return dom;
}

function teardownDom(dom) {
  dom.window.close();
  for (const key of ["window", "document", "localStorage", "sessionStorage", ...WINDOW_KEYS]) {
    delete global[key];
  }
}

const $ = (id) => document.getElementById(id);

function type(input, value) {
  input.value = value;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

async function settle(fn) {
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = () => 0;
  try {
    await fn();
    await new Promise((resolve) => realSetTimeout(resolve, 0));
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
}

const submit = (id) =>
  settle(async () => {
    $(id).dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });

const pathOf = (url) => String(url).replace(/^.*\/api/, "");
const codesBox = () => document.querySelector(".twofa-codes:not([hidden])");
const shownCodes = () => Array.from(document.querySelectorAll(".twofa-codes-list code"), (c) => c.textContent);
const buttonNamed = (name) => Array.from(codesBox().querySelectorAll("button")).find((b) => b.textContent === name);

describe("2FA recovery codes UI", () => {
  let dom;
  let auth;
  let calls = [];
  // Set by a test that answers the next request for codes itself.
  let holdCodes = null;

  before(async () => {
    dom = installDom(fs.readFileSync(path.join(repoRoot, "frontend", "index.html"), "utf8"), "https://rjasti.com/");
    localStorage.setItem("rj_access_token", "header.payload.signature");

    global.fetch = async (url, options = {}) => {
      const route = pathOf(url);
      calls.push({ route, options });
      const body = (data) => ({ ok: true, status: 200, json: async () => data });
      if (holdCodes && /^\/auth\/2fa\/(enable|recovery-codes)$/.test(route)) return holdCodes(body);
      if (route === "/auth/me") {
        return body({
          id: "u1",
          email: "owner@example.com",
          username: "owner",
          created_at: new Date().toISOString(),
          is_active: true,
          is_totp_enabled: false,
          email_verified_at: new Date().toISOString(),
        });
      }
      if (route === "/auth/2fa/setup")
        return body({ secret: "JBSWY3DPEHPK3PXP", qr_code: "data:image/png;base64,AA==" });
      // A fresh array per call: dismissal empties the one it was handed.
      if (route === "/auth/2fa/enable") return body({ message: "2FA enabled", recovery_codes: [...CODES] });
      if (route === "/auth/2fa/recovery-codes") return body({ recovery_codes: [...NEW_CODES] });
      return body({});
    };

    (await import("../js/auth-ui.js")).initAuthUI();
    auth = await import("../js/auth.js");
  });

  after(() => {
    delete global.fetch;
    teardownDom(dom);
  });

  beforeEach(() => {
    calls = [];
  });

  async function enable() {
    await settle(async () => {
      window.dispatchEvent(new window.Event("request-2fa-setup-modal"));
    });
    type($("2fa-enable-password"), PASSWORD);
    type($("2fa-enable-code"), "123456");
    await submit("2fa-enable-form");
  }

  it("shows the codes once after enabling, as text, and focuses their heading", async () => {
    await enable();

    assert.ok(codesBox(), "the code list should appear");
    assert.deepEqual(shownCodes(), CODES);
    assert.equal(codesBox().querySelector("img"), null, "a code must never become markup");
    assert.equal(window.__pwned, undefined);
    assert.equal($("2fa-enable-form").hidden, true, "the spent enrolment form steps aside");
    assert.equal($("2fa-secret-text").textContent, "", "the TOTP secret is spent and gone");
    assert.equal(document.activeElement, codesBox().querySelector("h4"));
  });

  it("downloads every code as a Blob, with no network request", async () => {
    let blob = null;
    const realCreate = URL.createObjectURL;
    const realRevoke = URL.revokeObjectURL;
    const realClick = window.HTMLAnchorElement.prototype.click;
    let download = null;
    URL.createObjectURL = (b) => {
      blob = b;
      return "blob:https://rjasti.com/x";
    };
    URL.revokeObjectURL = () => {};
    window.HTMLAnchorElement.prototype.click = function click() {
      download = this.download;
    };
    try {
      buttonNamed("Download .txt").click();
    } finally {
      URL.createObjectURL = realCreate;
      URL.revokeObjectURL = realRevoke;
      window.HTMLAnchorElement.prototype.click = realClick;
    }

    assert.ok(blob, "a Blob should be handed to createObjectURL");
    assert.match(download, /\.txt$/);
    const text = await blob.text();
    for (const code of CODES) assert.ok(text.includes(code), `missing ${code}`);
    assert.equal(calls.length, 0, "the download must not touch the network");
    assert.equal(document.querySelector('a[href^="blob:"]'), null, "the temporary link is removed");
  });

  it('clears the codes from the DOM and memory after "I\'ve saved these"', async () => {
    await settle(async () => {
      buttonNamed("I've saved these").click();
    });

    assert.equal(codesBox(), null);
    assert.equal(document.querySelectorAll(".twofa-codes-list code").length, 0);
    assert.equal($("2fa-enable-form").hidden, false, "the form is back for the next enrolment");
    assert.equal($("auth-modal").classList.contains("hidden"), true, "the post-enable flow closes the dialog");
  });

  it("accepts a TOTP or a recovery code at the client, mirroring the server", () => {
    for (const ok of ["123456", "ABCDE-FGH1J", " abcde fgh1j ", "oOiIl-abcde"]) {
      assert.equal(auth.isTwoFactorCode(ok), true, ok);
    }
    for (const bad of ["12345", "abc", "1234567", "abcde-fghuj", "<script>", ""]) {
      assert.equal(auth.isTwoFactorCode(bad), false, bad);
    }
  });

  it("blocks a malformed sign-in code before it spends the pre-auth token", async () => {
    window.dispatchEvent(new window.Event("request-login-modal"));
    $("2fa-pre-auth-token-input").value = "live.pre.auth";
    const input = $("2fa-verify-code");
    assert.equal(input.getAttribute("maxlength"), "11");
    assert.equal(input.getAttribute("autocomplete"), "one-time-code");
    assert.equal(input.hasAttribute("pattern"), false, "a digits-only pattern would refuse a recovery code");

    for (const bad of ["12345", "abc"]) {
      type(input, bad);
      await submit("2fa-verify-form");
      assert.equal(
        calls.some((c) => c.route === "/auth/2fa/verify"),
        false,
        bad,
      );
      assert.equal(input.getAttribute("aria-invalid"), "true");
      assert.match($("2fa-verify-error").textContent, /recovery code/);
      assert.equal($("2fa-pre-auth-token-input").value, "live.pre.auth", "the token is not spent");
    }

    type(input, "ABCDE-FGH1J");
    await submit("2fa-verify-form");
    const verify = calls.find((c) => c.route === "/auth/2fa/verify");
    assert.ok(verify, "a recovery-format code should reach the server");
    assert.equal(JSON.parse(verify.options.body).code, "ABCDE-FGH1J");
  });

  it("lets the disable form take a recovery code", async () => {
    await settle(async () => {
      window.dispatchEvent(new window.Event("request-2fa-manage-modal"));
    });
    type($("2fa-disable-password"), PASSWORD);
    type($("2fa-disable-code"), "abcde-fgh1j");
    assert.equal($("2fa-disable-submit-btn").getAttribute("aria-disabled"), "false");
    type($("2fa-disable-code"), "12345");
    assert.equal($("2fa-disable-submit-btn").getAttribute("aria-disabled"), "true");
  });

  it("regenerates with password and TOTP, then shows the new set the same way", async () => {
    await settle(async () => {
      window.dispatchEvent(new window.Event("request-2fa-manage-modal"));
    });
    const toggle = $("2fa-regen-toggle");
    toggle.click();
    assert.equal($("2fa-regen-form").hidden, false);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");

    type($("2fa-regen-password"), PASSWORD);
    type($("2fa-regen-code"), "abcde-fgh1j");
    await submit("2fa-regen-form");
    assert.equal(
      calls.some((c) => c.route === "/auth/2fa/recovery-codes"),
      false,
      "a recovery code cannot mint new ones",
    );

    type($("2fa-regen-code"), "654321");
    await submit("2fa-regen-form");
    const regen = calls.find((c) => c.route === "/auth/2fa/recovery-codes");
    assert.ok(regen);
    assert.equal(regen.options.method, "POST");
    assert.deepEqual(JSON.parse(regen.options.body), { current_password: PASSWORD, code: "654321" });

    assert.deepEqual(shownCodes(), NEW_CODES);
    assert.equal($("2fa-regen").hidden, true);

    await settle(async () => {
      buttonNamed("I've saved these").click();
    });
    assert.equal(codesBox(), null);
    assert.equal($("2fa-regen").hidden, false);
    assert.equal($("2fa-regen-form").hidden, true);
    assert.equal(document.activeElement, toggle, "focus returns to the control that started it");
  });

  // Weekly audit 20261122-C2: Escape and the close button went straight
  // through closeModal, whose onClose clears the one-time codes.
  const confirmDialog = () => document.querySelector(".confirm-modal.active");
  const confirmButton = (cls) => confirmDialog().querySelector(cls);
  /* Says yes to a question a mailed link brought up: it takes no click for 0.7 s. */
  const agree = () => {
    const button = confirmButton(".confirm-modal-confirm");
    button.click();
    assert.ok(confirmDialog(), "not in the instant it appears");
    const { now } = Date;
    Date.now = () => now() + 700;
    try {
      button.click();
    } finally {
      Date.now = now;
    }
  };
  const pressEscape = () =>
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  it("asks before Escape closes over unsaved codes, and Cancel keeps them on screen", async () => {
    await enable();
    assert.ok(codesBox());

    pressEscape();
    assert.ok(confirmDialog(), "Escape asks first");
    assert.deepEqual(shownCodes(), CODES, "the codes are still on screen while it asks");
    assert.equal($("auth-modal").classList.contains("hidden"), false);

    await settle(async () => {
      confirmButton(".confirm-modal-cancel").click();
    });
    assert.equal(confirmDialog(), null);
    assert.deepEqual(shownCodes(), CODES, "Cancel keeps the codes");
    assert.equal($("auth-modal").classList.contains("active"), true);

    // A second Escape on the question itself is a cancel, not a close.
    pressEscape();
    assert.ok(confirmDialog());
    await settle(async () => {
      pressEscape();
    });
    assert.equal(confirmDialog(), null);
    assert.deepEqual(shownCodes(), CODES);
  });

  it('asks before the close button closes over unsaved codes; "Close anyway" clears them', async () => {
    assert.ok(codesBox(), "the set from the previous case is still shown");
    $("auth-modal-close").click();
    assert.ok(confirmDialog(), "the close button asks first");
    assert.deepEqual(shownCodes(), CODES);

    await settle(async () => {
      confirmButton(".confirm-modal-confirm").click();
    });
    assert.equal(codesBox(), null, "confirmed: the codes are gone");
    assert.equal(document.querySelectorAll(".twofa-codes-list code").length, 0);
    assert.equal($("auth-modal").classList.contains("hidden"), true);
  });

  it("closes on Escape without asking when no codes are shown", async () => {
    await settle(async () => {
      window.dispatchEvent(new window.Event("request-login-modal"));
    });
    assert.equal($("auth-modal").classList.contains("active"), true);
    pressEscape();
    assert.equal(confirmDialog(), null);
    assert.equal($("auth-modal").classList.contains("hidden"), true);
  });

  it("drops a shown set when the dialog closes without dismissal", async () => {
    await enable();
    assert.ok(codesBox());
    window.dispatchEvent(new window.Event("request-sessions-modal"));
    assert.equal(codesBox(), null);
  });

  /* The codes are sent once, and by then the old set is dead. They used to be
     put into the closed dialog, and wiped when it was next opened. */
  describe("codes that arrive after the dialog was left", () => {
    const jwt = (sub) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
    let answerCodes;

    beforeEach(() => {
      localStorage.setItem("rj_access_token", jwt("ann"));
      holdCodes = (body) => {
        holdCodes = null;
        return new Promise((resolve) => (answerCodes = (codes) => resolve(body({ recovery_codes: [...codes] }))));
      };
    });

    async function askForNewCodes() {
      await settle(async () => {
        window.dispatchEvent(new window.Event("request-2fa-manage-modal"));
      });
      if ($("2fa-regen-form").hidden) $("2fa-regen-toggle").click();
      type($("2fa-regen-password"), PASSWORD);
      type($("2fa-regen-code"), "654321");
      await submit("2fa-regen-form");
    }

    for (const [name, ask, codes, panel] of [
      ["turning 2FA on", enable, CODES, "auth-tab-2fa-setup"],
      ["making a new set", askForNewCodes, NEW_CODES, "auth-tab-2fa-manage"],
    ]) {
      it(`opens the dialog again to show them after ${name}`, async () => {
        await ask();
        pressEscape();
        assert.equal($("auth-modal").classList.contains("active"), false, "precondition: closed");

        await settle(async () => answerCodes(codes));

        assert.equal($("auth-modal").classList.contains("active"), true);
        assert.equal($(panel).classList.contains("active"), true);
        assert.deepEqual(shownCodes(), codes);
        assert.equal(document.activeElement, codesBox().querySelector("h4"));
        await settle(async () => buttonNamed("I've saved these").click());
      });

      it(`does not show them to another account after ${name}`, async () => {
        await ask();
        pressEscape();
        localStorage.setItem("rj_access_token", jwt("ben"));

        await settle(async () => answerCodes(codes));

        assert.equal(codesBox(), null);
        assert.equal(document.querySelectorAll(".twofa-codes-list code").length, 0);
      });
    }

    it("keeps unsaved codes when a mailed link is opened, unless the visitor lets them go", async () => {
      const openLink = async () => {
        window.__rjAuthLink = { kind: "reset_token", token: "aaa.bbb.ccc" };
        await settle(async () => window.dispatchEvent(new window.Event("request-mailed-link")));
      };
      await askForNewCodes();
      await settle(async () => answerCodes(NEW_CODES));

      await openLink();
      assert.ok(confirmDialog(), "asks first");
      await settle(async () => confirmButton(".confirm-modal-cancel").click());
      assert.deepEqual(shownCodes(), NEW_CODES);
      assert.equal(window.__rjAuthLink, undefined, "and the link does not open later, unasked");

      await openLink();
      await settle(async () => agree());
      assert.equal(codesBox(), null);
      assert.ok($("auth-tab-reset-password").classList.contains("active"));
      assert.equal($("reset-token-input").value, "aaa.bbb.ccc");
      pressEscape();
    });

    it("keeps unsaved codes when the address asks for a new password", async () => {
      await askForNewCodes();
      await settle(async () => answerCodes(NEW_CODES));

      await settle(async () => window.dispatchEvent(new window.Event("request-forgot-password-modal")));

      assert.deepEqual(shownCodes(), NEW_CODES);
      assert.equal(confirmDialog(), null, "nobody clicked anything, so nothing is asked");
      pressEscape();
      await settle(async () => confirmButton(".confirm-modal-confirm").click());
    });

    const openLink = async (kind, token) => {
      window.__rjAuthLink = { kind, token };
      await settle(async () => window.dispatchEvent(new window.Event("request-mailed-link")));
    };

    it("asks once when a second link is opened over them, and opens the newest", async () => {
      await askForNewCodes();
      await settle(async () => answerCodes(NEW_CODES));
      await openLink("reset_token", "first");
      await openLink("reset_token", "second");
      assert.deepEqual(shownCodes(), NEW_CODES);

      await settle(async () => agree());

      assert.equal(codesBox(), null);
      assert.ok($("auth-tab-reset-password").classList.contains("active"));
      assert.equal($("reset-token-input").value, "second");
      pressEscape();
    });

    for (const [kind, route] of [
      ["verify_token", "/auth/verify-email"],
      ["magic_token", "/auth/magic-link/verify"],
    ]) {
      for (const [outcome, ok, status] of [
        ["accepted", true, 200],
        ["refused", false, 400],
      ]) {
        it(`are not wiped by a ${kind} link ${outcome} after they came up`, async () => {
          await askForNewCodes();
          let answerLink;
          const realFetch = global.fetch;
          global.fetch = (url, options) =>
            String(url).endsWith(route)
              ? new Promise((resolve) => {
                  answerLink = () => resolve({ ok, status, json: async () => ({ detail: "x" }) });
                })
              : realFetch(url, options);
          try {
            await openLink(kind, "aaa.bbb.ccc");
            if (kind === "magic_token") await settle(async () => agree());
            assert.ok(answerLink, "precondition: the link was sent");
            await settle(async () => answerCodes(NEW_CODES));
            await settle(async () => answerLink());
          } finally {
            global.fetch = realFetch;
          }

          assert.equal($("auth-modal").classList.contains("active"), true);
          assert.deepEqual(shownCodes(), NEW_CODES);
          assert.ok($("auth-tab-2fa-manage").classList.contains("active"));
          await settle(async () => buttonNamed("I've saved these").click());
        });
      }
    }

    /* The server can take a while to check a link. */
    async function linkWithSlowAnswer(kind, route) {
      let answer;
      const realFetch = global.fetch;
      global.fetch = (url, options) =>
        String(url).endsWith(route)
          ? new Promise((resolve) => (answer = () => resolve({ ok: true, status: 200, json: async () => ({}) })))
          : realFetch(url, options);
      try {
        await openLink(kind, "aaa.bbb.ccc");
        if (kind === "magic_token") await settle(async () => agree());
      } finally {
        global.fetch = realFetch;
      }
      return () => settle(async () => answer());
    }

    it("a late answer does not close what a newer link opened", async () => {
      const answer = await linkWithSlowAnswer("magic_token", "/auth/magic-link/verify");
      await openLink("reset_token", "newer");
      await answer();
      assert.ok($("auth-tab-reset-password").classList.contains("active"));
      assert.equal($("auth-modal").classList.contains("active"), true);
      assert.equal($("reset-token-input").value, "newer");
      pressEscape();
    });

    it("a late answer does not open a dialog under a question", async () => {
      const answer = await linkWithSlowAnswer("verify_token", "/auth/verify-email");
      await openLink("magic_token", "aaa.bbb.ccc");
      await answer();
      assert.ok(confirmDialog());
      assert.equal($("auth-modal").classList.contains("active"), false);
      await settle(async () => confirmButton(".confirm-modal-cancel").click());
    });

    it("a link closes the question an earlier link asked", async () => {
      await openLink("magic_token", "aaa.bbb.ccc");
      assert.ok(confirmDialog());
      await openLink("reset_token", "aaa.bbb.ccc");
      assert.equal(confirmDialog(), null);
      assert.ok($("auth-tab-reset-password").classList.contains("active"));
      pressEscape();
    });

    it("answers an open question with no rather than show them under it", async () => {
      const { confirmAction } = await import("../js/confirm-dialog.js");
      await askForNewCodes();
      pressEscape();
      let answered = null;
      confirmAction({ title: "Delete this chat?", body: "" }).then((ok) => (answered = ok));

      await settle(async () => answerCodes(NEW_CODES));

      assert.equal(answered, false);
      assert.equal(confirmDialog(), null);
      assert.deepEqual(shownCodes(), NEW_CODES);
      await settle(async () => buttonNamed("I've saved these").click());
    });

    for (const [form, event, fields] of [
      [
        "change-password-form",
        "request-change-password-modal",
        {
          "change-current-password": PASSWORD,
          "change-new-password": "Str0ng-Passw0rd!",
          "change-confirm-password": "Str0ng-Passw0rd!",
        },
      ],
      ["username-form", "request-change-username-modal", { "username-input": "ann_new" }],
    ]) {
      it(`are not closed by a late answer to ${form}`, async () => {
        await askForNewCodes();
        await settle(async () => {
          window.dispatchEvent(new window.Event(event));
        });
        for (const [id, value] of Object.entries(fields)) type($(id), value);
        let answerForm;
        const realFetch = global.fetch;
        global.fetch = (url, options) =>
          /\/auth\/(change-password|username)$/.test(String(url))
            ? new Promise((resolve) => {
                answerForm = () => resolve({ ok: true, status: 200, json: async () => ({ username: "ann_new" }) });
              })
            : realFetch(url, options);
        try {
          await submit(form);
          assert.ok(answerForm, "precondition: the form was sent");
          await settle(async () => answerCodes(NEW_CODES));
          const realSetTimeout = globalThis.setTimeout;
          // Run the form's delayed close at once.
          globalThis.setTimeout = (fn) => realSetTimeout(fn, 0);
          answerForm();
          for (let i = 0; i < 5; i += 1) await new Promise((resolve) => realSetTimeout(resolve, 1));
          globalThis.setTimeout = realSetTimeout;
        } finally {
          global.fetch = realFetch;
        }

        assert.equal($("auth-modal").classList.contains("active"), true);
        assert.deepEqual(shownCodes(), NEW_CODES);
        await settle(async () => buttonNamed("I've saved these").click());
      });
    }

    it("comes back from another panel to show them", async () => {
      await askForNewCodes();
      await settle(async () => {
        window.dispatchEvent(new window.Event("request-sessions-modal"));
      });

      await settle(async () => answerCodes(NEW_CODES));

      assert.equal($("auth-tab-2fa-manage").classList.contains("active"), true);
      assert.deepEqual(shownCodes(), NEW_CODES);
      await settle(async () => buttonNamed("I've saved these").click());
    });
  });
});
