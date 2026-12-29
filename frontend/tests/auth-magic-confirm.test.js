// Regression cover for magic-link login CSRF (#12, 2026-11-08).
//
// Opening the SPA with a magic token redeemed it on the spot. Anyone can have
// a link mailed for their own account, so a link planted on a page or in a
// message signed the visitor's browser into the sender's account - replacing
// their own session - with nothing on screen to say so. Now nothing is
// redeemed until the visitor confirms, and the dialog names the full address
// the token carries (`hint`, domain as punycode) so a stranger's account is
// recognisable.
//
// These drive the real index.html and the real confirm dialog, like
// auth-2fa.test.js: the defect was the order of two calls inside initAuthUI,
// which only shows when the module runs against the page.
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// AbortController too: setupNavUI scopes its document listener with a signal,
// and jsdom's addEventListener rejects an AbortSignal from Node's realm.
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
  // modal.js restores the scroll position on close; jsdom has no layout.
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

/* A token shaped like the server's: only the payload matters to the client,
   which never checks the signature. */
const tokenWith = (claims) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

const pathOf = (url) => String(url).replace(/^.*\/api/, "");
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const ACCESS = "stored.access.token";
const REFRESH = "stored.refresh.token";

describe("Magic-link sign-in confirmation", () => {
  let dom;
  let authUi;
  let calls = [];
  let verifyAnswer = null;

  const verifyCalls = () => calls.filter((c) => c.route === "/auth/magic-link/verify");
  const confirmDialog = () => document.querySelector(".confirm-modal");
  const isOpen = () => confirmDialog()?.classList.contains("active") === true;
  const bodyText = () => document.getElementById("confirm-modal-body").textContent;

  /* Runs the auth-UI init as the page does on load, with a mailed token handed
     over by the pre-boot script, and waits for the confirm dialog. */
  async function openWith(token) {
    window.__rjAuthLink = { kind: "magic_token", token };
    authUi.initAuthUI();
    await flush();
    assert.ok(isOpen(), "the confirm dialog should be up");
  }

  async function choose(selector) {
    document.querySelector(selector).dispatchEvent(new window.Event("click", { bubbles: true }));
    await flush();
  }

  /* The question takes no yes for the first 0.7 s. */
  async function chooseLater(selector) {
    const { now } = Date;
    Date.now = () => now() + 700;
    try {
      await choose(selector);
    } finally {
      Date.now = now;
    }
  }

  before(async () => {
    dom = installDom(fs.readFileSync(path.join(repoRoot, "frontend", "index.html"), "utf8"), "https://rjasti.com/");

    global.fetch = async (url, options = {}) => {
      const route = pathOf(url);
      calls.push({ route, options });
      const body = (data) => ({ ok: true, status: 200, json: async () => data });
      if (route === "/auth/magic-link/verify") return body(verifyAnswer);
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
      return body({});
    };

    // Started as auth-loader.js does, with no link to take.
    authUi = await import("../js/auth-ui.js");
    authUi.initAuthUI();
    await flush();
  });

  after(() => {
    delete global.fetch;
    teardownDom(dom);
  });

  beforeEach(() => {
    calls = [];
    verifyAnswer = null;
    localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("asks before redeeming, naming the address the link was sent to", async () => {
    await openWith(tokenWith({ sub: "u9", type: "magic", hint: "rajeev@gmail.com" }));

    assert.equal(verifyCalls().length, 0, "nothing may be redeemed before the visitor agrees");
    assert.equal(document.getElementById("confirm-modal-title").textContent, "Finish signing in?");
    assert.match(bodyText(), /signs this browser in as rajeev@gmail\.com\./);
    assert.doesNotMatch(bodyText(), /replaces that session/, "nobody is signed in here yet");
    assert.match(bodyText(), /Not now/, "the body names the way out");
    assert.equal(document.querySelector(".confirm-modal-confirm").textContent, "Sign in");
    assert.equal(document.querySelector(".confirm-modal-cancel").textContent, "Not now");

    await choose(".confirm-modal-cancel");
  });

  it('falls back to "the account it was sent for" when there is no hint, or no payload', async () => {
    for (const token of [tokenWith({ sub: "u9", type: "magic" }), "not-a-jwt", "a.%%%.c"]) {
      await openWith(token);
      assert.match(bodyText(), /signs this browser in as the account it was sent for\./, token);
      assert.equal(verifyCalls().length, 0);
      await choose(".confirm-modal-cancel");
    }
  });

  it("sets the hint as text, so a crafted one cannot inject markup", async () => {
    await openWith(tokenWith({ hint: "<img src=x onerror=alert(1)>@evil.example" }));
    const body = document.getElementById("confirm-modal-body");
    assert.equal(body.children.length, 0, "no element may be parsed out of the hint");
    assert.match(body.textContent, /<img src=x onerror=alert\(1\)>@evil\.example/);
    await choose(".confirm-modal-cancel");
  });

  it("warns that an existing session will be replaced", async () => {
    localStorage.setItem("rj_access_token", ACCESS);
    localStorage.setItem("rj_refresh_token", REFRESH);
    await openWith(tokenWith({ hint: "owner@example.com" }));

    assert.match(
      bodyText(),
      /owner@example\.com\. You're already signed in here, and continuing replaces that session\./,
    );
    assert.equal(verifyCalls().length, 0);
    await choose(".confirm-modal-cancel");
  });

  it('"Not now" redeems nothing, keeps the session, and drops the token', async () => {
    localStorage.setItem("rj_access_token", ACCESS);
    localStorage.setItem("rj_refresh_token", REFRESH);
    const token = tokenWith({ hint: "rajeev@gmail.com" });
    window.__rjAuthLink = { kind: "magic_token", token };
    authUi.initAuthUI();
    await flush();
    assert.ok(isOpen());
    assert.equal(window.__rjAuthLink, undefined, "gone before the visitor has answered");

    await choose(".confirm-modal-cancel");

    assert.equal(isOpen(), false, "the dialog closes");
    assert.equal(verifyCalls().length, 0, "cancel must not redeem the link");
    assert.equal(localStorage.getItem("rj_access_token"), ACCESS);
    assert.equal(localStorage.getItem("rj_refresh_token"), REFRESH);
    assert.equal(window.location.search, "", "the single-use token leaves the address bar");
    assert.equal(window.location.href, "https://rjasti.com/");
  });

  it('"Sign in" redeems the link once and announces the new session', async () => {
    verifyAnswer = { access_token: "new.access.token", refresh_token: "new.refresh.token", token_type: "bearer" };
    const token = tokenWith({ hint: "rajeev@gmail.com" });
    let changed = 0;
    const onChange = () => {
      changed += 1;
    };
    window.addEventListener("auth-changed", onChange);
    try {
      await openWith(token);
      await chooseLater(".confirm-modal-confirm");
    } finally {
      window.removeEventListener("auth-changed", onChange);
    }

    assert.equal(verifyCalls().length, 1, "the link is redeemed exactly once");
    assert.deepEqual(JSON.parse(verifyCalls()[0].options.body), { token });
    assert.equal(changed, 1, "auth-changed fires once the tokens are stored");
    assert.equal(localStorage.getItem("rj_access_token"), "new.access.token");
    assert.equal(document.getElementById("auth-modal").classList.contains("hidden"), true);
    assert.equal(window.location.href, "https://rjasti.com/");
  });

  it('"Sign in" still hands a 2FA account on to the code panel', async () => {
    verifyAnswer = { requires_2fa: true, pre_auth_token: "pre.auth.token" };
    await openWith(tokenWith({ hint: "rajeev@gmail.com" }));
    await chooseLater(".confirm-modal-confirm");

    assert.equal(verifyCalls().length, 1);
    assert.equal(document.getElementById("2fa-pre-auth-token-input").value, "pre.auth.token");
    assert.equal(document.getElementById("auth-tab-2fa-verify").classList.contains("active"), true);
    assert.equal(localStorage.getItem("rj_access_token"), null, "no session until the code is checked");
  });
});

/* A dirty auth form survives a stray backdrop click (spec
   2026-11-11-ux-micro-features, R6). Losing a half-typed sign-in to a click on
   the scrim was the costliest way to dismiss the modal, so the backdrop path
   is vetoed while a visible field holds input. Escape and the close button
   are deliberate and still close it. Same real index.html as above, on a
   fresh document and a fresh auth-ui.js instance. */
describe("Auth modal backdrop dismissal", () => {
  let dom;

  const authModal = () => document.getElementById("auth-modal");
  const isOpen = () => authModal().classList.contains("active") && !authModal().classList.contains("hidden");
  const open = () => {
    window.dispatchEvent(new window.Event("request-login-modal"));
    assert.ok(isOpen(), "the auth modal should be up");
  };
  const backdropClick = () => {
    authModal().dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    authModal().dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  const type = (id, value) => {
    document.getElementById(id).value = value;
  };

  before(async () => {
    dom = installDom(fs.readFileSync(path.join(repoRoot, "frontend", "index.html"), "utf8"), "https://rjasti.com/");
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    (await import("../js/auth-ui.js?backdrop")).initAuthUI();
    await flush();
  });

  after(async () => {
    await flush();
    delete global.fetch;
    teardownDom(dom);
  });

  beforeEach(() => {
    for (const form of document.querySelectorAll("#auth-modal form")) form.reset();
  });

  it("closes on a backdrop click when nothing is typed, or only in a hidden panel", () => {
    open();
    // The register panel is not the one showing, so its field does not count.
    type("register-email", "someone@example.com");
    backdropClick();
    assert.equal(isOpen(), false);
  });

  it("stays open on a backdrop click while a visible field holds input", () => {
    open();
    type("login-email", "rajeev@example.com");
    backdropClick();
    assert.equal(isOpen(), true, "a stray click must not throw the typed form away");
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });

  it("still closes on Escape with a dirty form", () => {
    open();
    type("login-password", "half-typed");
    document.body.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    assert.equal(isOpen(), false);
  });

  it("still closes on the close button with a dirty form", () => {
    open();
    type("login-email", "rajeev@example.com");
    document
      .getElementById("auth-modal-close")
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    assert.equal(isOpen(), false);
  });
});
