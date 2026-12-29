// Regression cover for the header's session handling (codebase review C4,
// C14(b)).
//
// C4: when the access token had expired and /auth/refresh answered 429, 5xx or
// never completed, authenticatedFetch deliberately kept both tokens and handed
// back the original 401 from /auth/me. setupNavUI read that status alone,
// called it a rejected credential and cleared them anyway - so a rate-limited
// refresh, which the Activity page can provoke on its own, signed the visitor
// out.
//
// C14(b): setupNavUI runs on every `auth-changed` and added a document-level
// outside-click listener each time without removing the last one.
//
// Drives the real index.html, as auth-2fa.test.js does: setupNavUI builds the
// header against markup the page owns.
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

/* setupNavUI awaits /auth/me and, on a 401, the refresh behind it. A few
   macrotask turns is enough for both mocked round trips to settle. */
async function renderHeader() {
  window.dispatchEvent(new window.Event("auth-changed"));
  await renderHeader.settle();
}
renderHeader.settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const pathOf = (url) => String(url).replace(/^.*\/api/, "");

describe("Header session handling", () => {
  let dom;
  // What /auth/refresh answers; /auth/me answers 401 unless `signedIn`.
  let refreshStatus = 429;
  let signedIn = false;
  let username = "owner";
  // Set by a test that holds the next /auth/me open; called with its answer.
  let holdMe = null;
  let role = "user";
  // What /auth/me reports; null means "by role": the admin all five, others none.
  let permissions = null;
  const ALL = ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"];

  before(async () => {
    dom = installDom(fs.readFileSync(path.join(repoRoot, "frontend", "index.html"), "utf8"), "https://rjasti.com/");

    global.fetch = async (url) => {
      const route = pathOf(url);
      if (route === "/auth/refresh") {
        return { ok: false, status: refreshStatus, json: async () => ({}) };
      }
      if (route === "/auth/me" && holdMe) return holdMe();
      if (route === "/auth/me") {
        if (!signedIn) return { ok: false, status: 401, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "u1",
            email: "owner@example.com",
            username,
            is_totp_enabled: false,
            is_active: true,
            role,
            permissions: permissions ?? (role === "admin" ? ALL : []),
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    (await import("../js/auth-ui.js")).initAuthUI();
  });

  after(() => {
    delete global.fetch;
    teardownDom(dom);
  });

  beforeEach(() => {
    localStorage.setItem("rj_access_token", "expired-access");
    localStorage.setItem("rj_refresh_token", "refresh-0");
    signedIn = false;
    username = "owner";
    role = "user";
    permissions = null;
  });

  for (const status of [429, 500, 503]) {
    it(`keeps both tokens when /auth/me 401s and the refresh behind it answers ${status}`, async () => {
      refreshStatus = status;
      await renderHeader();

      assert.equal(localStorage.getItem("rj_access_token"), "expired-access");
      assert.equal(
        localStorage.getItem("rj_refresh_token"),
        "refresh-0",
        "a refresh the server could not answer says nothing about the credential",
      );
    });
  }

  const jwt = (sub) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
  const profile = (name) => ({
    ok: true,
    status: 200,
    json: async () => ({ id: name, email: `${name}@example.com`, username: name, role: "user", permissions: [] }),
  });
  const held = () => {
    let respond;
    holdMe = () => {
      holdMe = null;
      return new Promise((resolve) => (respond = resolve));
    };
    return (answer) => respond(answer);
  };

  it("does not put the account menu back when /auth/me answers after a sign-out", async () => {
    localStorage.setItem("rj_access_token", jwt("ann"));
    const respond = held();
    await renderHeader();
    localStorage.clear();
    await renderHeader();
    assert.ok(document.getElementById("nav-login-btn"));

    respond(profile("ann"));
    await renderHeader.settle();

    assert.equal(document.getElementById("nav-user-btn"), null);
    assert.ok(document.getElementById("nav-login-btn"));
  });

  it("shows the account that is here now, not the one /auth/me was asked about", async () => {
    localStorage.setItem("rj_access_token", jwt("ann"));
    const respond = held();
    await renderHeader();
    // Another tab switched account, which fires no auth-changed here.
    localStorage.setItem("rj_access_token", jwt("ben"));
    signedIn = true;
    username = "ben";
    respond(profile("ann"));
    await renderHeader.settle();

    assert.equal(document.getElementById("nav-user-btn").title, "Account menu for ben");
  });

  it("still clears the tokens when the server refuses the refresh token", async () => {
    refreshStatus = 401;
    await renderHeader();

    assert.equal(localStorage.getItem("rj_access_token"), null);
    assert.equal(localStorage.getItem("rj_refresh_token"), null);
  });

  it("keeps one outside-click listener however often the header re-renders", async () => {
    signedIn = true;
    const clickListeners = [];
    const realAdd = document.addEventListener.bind(document);
    document.addEventListener = (type, listener, options) => {
      if (type === "click") clickListeners.push(options?.signal ?? null);
      return realAdd(type, listener, options);
    };
    try {
      await renderHeader();
      await renderHeader();
      await renderHeader();
    } finally {
      delete document.addEventListener;
    }

    assert.ok(document.getElementById("nav-user-btn"), "precondition: the signed-in header rendered");
    const scoped = clickListeners.filter(Boolean);
    assert.equal(scoped.length, 3, "each render registers its listener with a signal");
    assert.deepEqual(
      scoped.map((signal) => signal.aborted),
      [true, true, false],
      "every render but the last has had its listener removed",
    );
  });

  // Codebase review U1: the account control was a <div aria-haspopup> with no
  // role, no tab stop and a one-letter name, so Logout and every account
  // action were out of reach from a keyboard.
  describe("account menu (U1)", () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const key = (target, name, init = {}) =>
      target.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }),
      );

    beforeEach(async () => {
      signedIn = true;
    });

    it("is a named disclosure button, not a div", async () => {
      await renderHeader();
      const btn = document.getElementById("nav-user-btn");
      assert.equal(btn.tagName, "BUTTON");
      assert.equal(btn.getAttribute("type"), "button");
      assert.equal(btn.getAttribute("aria-expanded"), "false");
      assert.equal(btn.getAttribute("aria-controls"), "nav-user-dropdown");
      assert.equal(btn.hasAttribute("aria-haspopup"), false, "a disclosure, not an ARIA menu");
      assert.match(btn.getAttribute("aria-label"), /owner/);
      for (const icon of document.querySelectorAll("#nav-auth-container i")) {
        assert.equal(icon.getAttribute("aria-hidden"), "true");
      }
    });

    it("shows an accessible Admin link to the admin and to a superuser with an admin-page permission (R23)", async () => {
      for (const [who, held] of [
        ["admin", null],
        ["superuser", ["owner_analytics"]],
        ["superuser", ["client_errors"]],
        ["superuser", ["visitor_ips"]],
      ]) {
        role = who;
        permissions = held;
        await renderHeader();
        const link = document.getElementById("nav-admin-btn");
        assert.ok(link, `${role} must see the link`);
        assert.equal(link.tagName, "A");
        assert.equal(link.getAttribute("href"), "/admin/");
        assert.equal(link.textContent.trim(), "Admin");
      }

      role = "superuser";
      permissions = ["hunter", "quant"];
      await renderHeader();
      assert.equal(document.getElementById("nav-admin-btn"), null, "nothing on /admin for Hunter and Quant alone");

      role = "user";
      permissions = null;
      await renderHeader();
      assert.equal(document.getElementById("nav-admin-btn"), null, "a user must not see the link");
    });

    it("shows the Hunter link beside Admin to an account holding Hunter only (R23)", async () => {
      for (const [who, held] of [
        ["admin", null],
        ["superuser", ["owner_analytics", "hunter"]],
      ]) {
        role = who;
        permissions = held;
        await renderHeader();
        const link = document.getElementById("nav-hunter-btn");
        assert.ok(link, `${role} must see the link`);
        assert.equal(link.getAttribute("href"), "/hunter/");
        assert.equal(link.textContent.trim(), "Hunter");
        assert.equal(link.previousElementSibling.id, "nav-admin-btn");
      }

      role = "superuser";
      permissions = ["owner_analytics", "client_errors", "visitor_ips", "quant"];
      await renderHeader();
      assert.equal(document.getElementById("nav-hunter-btn"), null, "a superuser without Hunter must not see the link");

      role = "user";
      permissions = null;
      await renderHeader();
      assert.equal(document.getElementById("nav-hunter-btn"), null, "a user must not see the link");
    });

    it("shows Quant alone to a superuser holding Quant alone (R23)", async () => {
      role = "superuser";
      permissions = ["quant"];
      await renderHeader();
      assert.ok(document.getElementById("nav-quant-btn"));
      assert.equal(document.getElementById("nav-admin-btn"), null);
      assert.equal(document.getElementById("nav-hunter-btn"), null);
    });

    it("shows the Quant link right after Hunter to the admin, never to an account without Quant (R83, R23)", async () => {
      role = "admin";
      await renderHeader();
      const link = document.getElementById("nav-quant-btn");
      assert.ok(link, "the admin must see the link");
      assert.equal(link.tagName, "A");
      assert.equal(link.getAttribute("href"), "/quant/");
      assert.equal(link.textContent.trim(), "Quant");
      assert.equal(link.previousElementSibling.id, "nav-hunter-btn");
      assert.equal(link.querySelector("i").getAttribute("aria-hidden"), "true");

      for (const [who, held] of [
        ["superuser", ["owner_analytics", "client_errors", "visitor_ips", "hunter"]],
        ["user", null],
      ]) {
        role = who;
        permissions = held;
        await renderHeader();
        assert.equal(document.getElementById("nav-quant-btn"), null, `a ${role} without Quant must not see the link`);
      }
    });

    it("takes the username as text, never as markup", async () => {
      username = '"><img src=x onerror=alert(1)>';
      await renderHeader();
      const container = document.getElementById("nav-auth-container");
      assert.equal(container.querySelector("img"), null);
      const signedInAs = document.getElementById("nav-user-email");
      assert.equal(signedInAs.textContent, username, "the menu head shows it verbatim");
      assert.equal(signedInAs.children.length, 0);
      assert.equal(document.getElementById("nav-user-btn").getAttribute("aria-label"), `Account menu for ${username}`);
    });

    it("opens into the menu, walks it with arrows, and Escape returns to the button", async () => {
      await renderHeader();
      const btn = document.getElementById("nav-user-btn");
      const dropdown = document.getElementById("nav-user-dropdown");
      btn.focus();
      btn.click();
      await flush();

      assert.equal(btn.getAttribute("aria-expanded"), "true");
      assert.ok(dropdown.classList.contains("show"));
      assert.ok(document.body.classList.contains("dropdown-open"));
      assert.ok(document.getElementById("nav-auth-container").classList.contains("is-open"));
      assert.equal(document.activeElement.id, "nav-username-btn");

      for (let i = 0; i < 6; i += 1) key(document.activeElement, "ArrowDown");
      assert.equal(document.activeElement.id, "nav-username-btn", "ArrowDown wraps after the last item");
      key(document.activeElement, "ArrowUp");
      assert.equal(document.activeElement.id, "nav-delete-account-btn", "ArrowUp wraps before the first");
      key(document.activeElement, "Home");
      assert.equal(document.activeElement.id, "nav-username-btn");
      key(document.activeElement, "End");
      assert.equal(document.activeElement.id, "nav-delete-account-btn");

      key(document.activeElement, "Escape");
      assert.equal(btn.getAttribute("aria-expanded"), "false");
      assert.ok(!dropdown.classList.contains("show"));
      assert.ok(!document.body.classList.contains("dropdown-open"));
      assert.ok(!document.getElementById("nav-auth-container").classList.contains("is-open"));
      assert.equal(document.activeElement, btn);
    });

    it("Tab out closes it; a blur that goes nowhere (a Safari click) does not", async () => {
      await renderHeader();
      const btn = document.getElementById("nav-user-btn");
      const dropdown = document.getElementById("nav-user-dropdown");
      btn.click();
      await flush();

      document.activeElement.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      assert.ok(dropdown.classList.contains("show"), "no relatedTarget: stay open so the click can land");

      const outside = document.createElement("button");
      document.body.appendChild(outside);
      outside.focus();
      assert.ok(!dropdown.classList.contains("show"));
      assert.equal(btn.getAttribute("aria-expanded"), "false");
      assert.equal(document.activeElement, outside, "Tab carries on; focus is not pulled back");
      outside.remove();
    });

    it("choosing an item reports the menu closed, and its dialog returns focus to the button", async () => {
      await renderHeader();
      const btn = document.getElementById("nav-user-btn");
      btn.click();
      await flush();
      document.getElementById("nav-change-pw-btn").click();
      await flush();

      assert.equal(btn.getAttribute("aria-expanded"), "false");
      assert.notEqual(document.activeElement, btn, "precondition: the dialog took focus");
      // openModal recorded the active element when the item asked for the
      // dialog. That used to be the item, hidden by now, so focus fell to
      // <body>; closing the menu first makes it the button.
      key(document.activeElement, "Escape");
      await flush();
      await flush();
      assert.equal(document.activeElement, btn);
    });

    it("closes the auth modal when the close button is clicked", async () => {
      await renderHeader();
      window.dispatchEvent(new window.Event("request-login-modal"));
      await flush();

      const modal = document.getElementById("auth-modal");
      assert.equal(modal.classList.contains("hidden"), false);

      const closeBtn = document.getElementById("auth-modal-close");
      closeBtn.click();
      await flush();

      assert.equal(modal.classList.contains("hidden"), true);
      assert.equal(modal.getAttribute("aria-hidden"), "true");
    });
  });
});
