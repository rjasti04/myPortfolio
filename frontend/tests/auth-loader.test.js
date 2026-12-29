// The account code left the first load (.claude/specs/2026-12-29-critical-path-diet.md).
// auth-loader.js decides when auth-ui.js and auth-modal.css are fetched and
// started. These tests hand it a stand-in for the module and play the browser's
// part for the stylesheet, so each trigger, failure and retry is one step.
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const source = (name) => readFileSync(new URL(`../js/${name}`, import.meta.url), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const FIXTURE = `<!doctype html><html><head>
  <link rel="stylesheet" href="auth-modal.css" id="auth-modal-css" disabled />
</head><body>
  <div class="toast-container" id="toast-container"></div>
  <button type="button" id="nav-login-btn"><i class="fas fa-right-to-bracket"></i></button>
  <button type="button" id="other">Other</button>
</body></html>`;

const GLOBALS = ["window", "document", "localStorage", "Element", "HTMLElement", "Event", "AbortController"];

let dom;

/** Boots the loader on a fresh page. `blocked` makes storage throw. */
async function boot({
  url = "https://rjasti.com/",
  stored = {},
  link = null,
  blocked = false,
  onLine = true,
  failImport = false,
} = {}) {
  dom = new JSDOM(FIXTURE, { url });
  const { window } = dom;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  for (const key of GLOBALS) {
    Object.defineProperty(global, key, { value: window[key], configurable: true, writable: true });
  }
  Object.defineProperty(global, "navigator", { value: { onLine }, configurable: true });
  global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  for (const [key, value] of Object.entries(stored)) window.localStorage.setItem(key, value);
  if (blocked) {
    global.localStorage = {
      getItem() {
        throw new Error("storage is blocked");
      },
    };
  }
  if (link) window.__rjAuthLink = link;

  const page = {
    imports: 0,
    inits: 0,
    opened: 0,
    linkAtInit: undefined,
    // Set to reject the next import.
    failImport,
    failInit: false,
    button: () => window.document.getElementById("nav-login-btn"),
    sheet: () => window.document.getElementById("auth-modal-css"),
    fetching: () => !window.document.getElementById("auth-modal-css").hasAttribute("disabled"),
    click: () => page.button().click(),
    toast: () => window.document.getElementById("toast-container").textContent,
    async styles(type = "load") {
      page.sheet().dispatchEvent(new window.Event(type));
      await settle();
    },
  };
  // What auth-ui.js does when started: take the link, then listen for itself.
  const module = {
    initAuthUI({ whenStyled }) {
      page.inits += 1;
      if (page.failInit) throw new Error("a bug in auth-ui.js");
      page.linkAtInit = window.__rjAuthLink;
      delete window.__rjAuthLink;
      window.addEventListener("request-login-modal", () => whenStyled(() => (page.opened += 1)));
    },
  };
  const { initAuthLoader } = await import("../js/auth-loader.js");
  initAuthLoader({
    loadLazyModule: (importer, init) =>
      importer().then((loaded) => {
        init(loaded);
        return loaded;
      }),
    importModule: async () => {
      page.imports += 1;
      if (page.failImport) throw new TypeError("Failed to fetch dynamically imported module");
      return module;
    },
  });
  await settle();
  return page;
}

afterEach(() => {
  dom.window.close();
  for (const key of [...GLOBALS, "requestAnimationFrame"]) delete global[key];
});

describe("Account code: when it loads", () => {
  it("fetches nothing for a signed-out visitor", async () => {
    const page = await boot();
    assert.equal(page.imports, 0);
    assert.equal(page.fetching(), false);
  });

  for (const key of ["rj_access_token", "rj_refresh_token"]) {
    it(`starts at once when ${key} is stored, and opens nothing`, async () => {
      const page = await boot({ stored: { [key]: "token" } });
      assert.equal(page.inits, 1, "the header does not wait for the dialog's stylesheet");
      assert.equal(page.fetching(), true, "which is on its way");
      await page.styles();
      assert.deepEqual([page.imports, page.inits, page.opened], [1, 1, 0]);
    });
  }

  it("counts blocked storage as signed out", async () => {
    const page = await boot({ blocked: true });
    assert.equal(page.imports, 0);
    page.click();
    await page.styles();
    assert.equal(page.opened, 1, "and Sign in still works");
  });

  for (const type of ["pointerenter", "focus"]) {
    it(`${type} on Sign in downloads, and starts and opens nothing`, async () => {
      const page = await boot();
      page.button().dispatchEvent(new window.Event(type));
      await page.styles();
      assert.deepEqual([page.imports, page.inits, page.opened], [1, 0, 0]);
      assert.equal(page.button().hasAttribute("aria-busy"), false);

      page.click();
      await settle();
      assert.deepEqual([page.imports, page.inits, page.opened], [1, 1, 1], "the click uses that download");
    });
  }

  it("names the storage keys auth.js uses, and imports neither account module statically", async () => {
    await boot();
    const { SESSION_KEYS } = await import("../js/auth-loader.js");
    const auth = source("auth.js");
    const keyOf = (name) => auth.match(new RegExp(`export const ${name} = "([^"]+)"`))[1];
    assert.deepEqual(SESSION_KEYS, [keyOf("AUTH_TOKEN_KEY"), keyOf("REFRESH_TOKEN_KEY")]);
    for (const name of ["auth-loader.js", "main.js"]) {
      assert.doesNotMatch(source(name), /^\s*import\s[^;]*["']\.\/auth(-ui)?\.js["']/m, name);
    }
  });
});

describe("Account code: Sign in", () => {
  it("shows it is working in the same task as the click, and opens once when all of it is here", async () => {
    const page = await boot();
    page.button().focus();
    page.click();
    const icon = page.button().querySelector("i");
    assert.equal(page.button().getAttribute("aria-busy"), "true");
    assert.ok(icon.classList.contains("fa-spinner") && !icon.classList.contains("fa-right-to-bracket"));
    assert.equal(page.button().disabled, false);

    page.click();
    page.click();
    await settle();
    assert.equal(page.inits, 0, "the script is here, and must wait for its stylesheet");

    await page.styles();
    assert.deepEqual([page.imports, page.inits, page.opened], [1, 1, 1]);
    assert.equal(page.button().hasAttribute("aria-busy"), false);
    assert.equal(icon.className, "fas fa-right-to-bracket");
    assert.equal(document.activeElement, page.button());
  });

  it("opens for the chat's request-login-modal, and for no other button", async () => {
    const page = await boot();
    document.getElementById("other").click();
    await settle();
    assert.equal(page.imports, 0);
    window.dispatchEvent(new Event("request-login-modal"));
    await page.styles();
    assert.equal(page.opened, 1);
  });

  it("leaves every later click to auth-ui.js", async () => {
    const page = await boot();
    page.click();
    await page.styles();
    page.click();
    await settle();
    assert.deepEqual([page.imports, page.inits, page.opened], [1, 1, 1]);
    assert.equal(page.button().hasAttribute("aria-busy"), false);
  });

  it("says so when the script fails, and the next click tries again", async () => {
    const page = await boot({ onLine: false });
    page.failImport = true;
    page.click();
    await page.styles();
    assert.deepEqual([page.inits, page.opened], [0, 0]);
    assert.match(page.toast(), /Couldn't open sign-in/);
    assert.equal(page.button().hasAttribute("aria-busy"), false);

    page.failImport = false;
    page.click();
    assert.equal(page.button().getAttribute("aria-busy"), "true");
    await page.styles();
    assert.deepEqual([page.imports, page.inits, page.opened], [2, 1, 1]);
  });

  it("never opens without the stylesheet", async () => {
    const page = await boot();
    page.click();
    await page.styles("error");
    assert.deepEqual([page.inits, page.opened], [0, 0]);
    assert.match(page.toast(), /Couldn't open sign-in/);

    page.click();
    assert.equal(page.fetching(), true, "the retry fetches it again");
    await page.styles();
    assert.deepEqual([page.inits, page.opened], [1, 1]);
  });

  it("leaves a bug in the account code to the error reporter, not to the failed-load message", async () => {
    const page = await boot();
    page.failInit = true;
    // The runner fails a test on any unhandled rejection. This one is the point.
    const runners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    try {
      const rejection = new Promise((resolve) => process.once("unhandledRejection", resolve));
      page.click();
      await page.styles();
      assert.match((await rejection).message, /a bug in auth-ui/);
    } finally {
      runners.forEach((listener) => process.on("unhandledRejection", listener));
    }
    assert.equal(page.toast(), "");
    assert.equal(page.button().hasAttribute("aria-busy"), false);
  });

  it("does not say or open anything after a failure nobody was waiting on", async () => {
    const page = await boot({ stored: { rj_access_token: "token" }, failImport: true });
    await page.styles();
    assert.equal(page.toast(), "");
    page.failImport = false;
    page.click();
    await settle();
    assert.deepEqual([page.inits, page.opened], [1, 1]);
  });

  it("keeps a signed-in header without the stylesheet, and holds its dialogs until a retry brings it", async () => {
    const page = await boot({ stored: { rj_access_token: "token" } });
    await page.styles("error");
    assert.deepEqual([page.inits, page.toast()], [1, ""]);

    const ask = () => window.dispatchEvent(new Event("request-login-modal"));
    ask();
    await page.styles("error");
    assert.equal(page.opened, 0);
    assert.match(page.toast(), /Couldn't open sign-in/);

    ask();
    ask();
    ask();
    await page.styles();
    assert.equal(page.opened, 1, "three requests in the wait are one dialog");
  });
});

describe("Account code: mailed links", () => {
  for (const kind of ["reset_token", "verify_token", "magic_token"]) {
    it(`takes ${kind} out of an older link's query string before anything has loaded`, async () => {
      const page = await boot({ url: `https://rjasti.com/?ref=mail&${kind}=abc.def#about` });
      assert.equal(window.location.href, "https://rjasti.com/?ref=mail#about", "only the token is ours to take");
      assert.deepEqual(window.__rjAuthLink, { kind, token: "abc.def" });
      assert.equal(page.imports, 1, "and starts the account code");
      await page.styles();
      assert.deepEqual(page.linkAtInit, { kind, token: "abc.def" });
    });
  }

  it("keeps the fragment's token when a query string has one too, and clears both", async () => {
    const handed = { kind: "reset_token", token: "from-the-fragment" };
    const page = await boot({ url: "https://rjasti.com/?magic_token=from-the-query", link: handed });
    assert.equal(window.location.search, "");
    await page.styles();
    assert.deepEqual(page.linkAtInit, handed);
  });

  it("ignores an empty token, and leaves an ordinary query string as it was", async () => {
    let page = await boot({ url: "https://rjasti.com/?reset_token=&s=a%20b" });
    assert.equal(window.location.search, "?s=a+b");
    assert.equal(page.imports, 0);
    dom.window.close();
    page = await boot({ url: "https://rjasti.com/?s=a%20b" });
    assert.equal(window.location.search, "?s=a%20b");
  });

  it("never puts the login form over a link's own panel", async () => {
    const page = await boot({ link: { kind: "reset_token", token: "abc" } });
    page.click();
    await page.styles();
    assert.deepEqual([page.inits, page.opened], [1, 0]);
  });

  it("keeps the link through a failed load, and the click that retries opens its panel", async () => {
    const link = { kind: "reset_token", token: "abc" };
    const page = await boot({ link });
    await page.styles("error");
    assert.match(page.toast(), /Couldn't open sign-in/);
    assert.deepEqual(window.__rjAuthLink, link);

    page.click();
    await page.styles();
    assert.deepEqual(page.linkAtInit, link);
    assert.equal(page.opened, 0);
  });
});
