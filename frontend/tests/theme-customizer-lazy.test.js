import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

// The palette editor is lazy: main.js imports theme-customizer.js on the first
// click of #palette-toggle (a hover or focus only prefetches it). That click is
// also the one navigation.js opens the dropdown with, synchronously, before the
// module - and so its own click listener and open observer - exists. What this
// file pins down is that the first click still ends with the panel open AND
// filled with what is on screen, and that later clicks reach the panel's own
// handler without initialising it a second time.
//
// It boots the real main.js and the real navigation.js against the panel's
// markup, the way sw-update.test.js imports main.js, then fires
// DOMContentLoaded by hand: the JSDOM's own has long gone by the time the
// module's listener is attached.

const ROOT = new URL("../js/", import.meta.url);

const FIXTURE = `<!DOCTYPE html><html><head>
  <meta name="theme-color" content="#D88D31">
</head><body>
  <button type="button" id="home-theme-shuffle">Randomize</button>
  <p id="home-theme-status"></p>

  <div class="header-dropdown" id="theme-customizer-dropdown">
    <button type="button" id="palette-toggle" aria-expanded="false"></button>
    <div class="header-dropdown-menu" aria-hidden="true">
      <div class="header-dropdown-container customizer-content">
        <button type="button" id="theme-customizer-save"></button>
        <div id="theme-save-form" hidden>
          <input type="text" id="theme-save-name" />
          <button type="button" id="theme-save-confirm"></button>
          <button type="button" id="theme-save-cancel"></button>
        </div>
        <div id="theme-chips"></div>
        <button type="button" id="theme-customizer-shuffle"></button>
        <p id="theme-customizer-status"></p>
        <button type="button" id="color-primary" data-color-value="#D88D31" aria-expanded="false">
          <span id="hex-primary">#D88D31</span>
        </button>
        <button type="button" id="color-secondary" data-color-value="#36C987" aria-expanded="false">
          <span id="hex-secondary">#36C987</span>
        </button>
        <button type="button" id="color-accent" data-color-value="#9442D7" aria-expanded="false">
          <span id="hex-accent">#9442D7</span>
        </button>
        <div id="theme-color-popover" hidden>
          <span id="color-popover-title"></span>
          <span id="color-popover-preview"></span>
          <input type="text" id="color-popover-hex" />
          <button type="button" id="color-popover-close"></button>
          <div id="color-popover-swatches"></div>
        </div>
        <button type="button" id="theme-customizer-reset">Reset</button>
        <button type="button" id="theme-customizer-apply">Apply</button>
      </div>
    </div>
  </div>
</body></html>`;

// A macrotask turn: lets the dynamic import, its .then and the dropdown's
// MutationObserver callback all land.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function until(predicate, label) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await settle();
  }
  assert.fail(`timed out waiting for ${label}`);
}

describe("main.js: source wiring", () => {
  const source = readFileSync(new URL("main.js", ROOT), "utf8");

  it("has no static import of theme-customizer.js", () => {
    assert.doesNotMatch(source, /^\s*import\s[^;]*from\s+["']\.\/theme-customizer\.js["']/m);
    assert.match(source, /import\(\s*["']\.\/theme-customizer\.js["']\s*\)/, "it is loaded by a dynamic import()");
  });

  it("takes the eager palette engine from theme-palette.js", () => {
    for (const file of ["main.js", "theme.js", "site-theme.js", "admin-theme.js", "admin-theme-library.js"]) {
      const text = readFileSync(new URL(file, ROOT), "utf8");
      assert.doesNotMatch(
        text,
        /^\s*import\s[^;]*from\s+["']\.\/theme-customizer\.js["']/m,
        `${file} statically imports theme-customizer.js`,
      );
    }
  });

  // The contrast-change listener used to be bound inside initThemeCustomizer,
  // so lazy-loading the panel would have left a saved palette deaf to a
  // mid-visit high-contrast switch until the panel was first opened.
  it("watches the contrast preference at boot, not on first open", () => {
    assert.match(source, /boot\(\s*["']contrastWatch["']\s*,\s*watchContrastPreference\s*\)/);
  });
});

describe("theme-palette.js: watchContrastPreference", () => {
  it("re-applies a saved palette when the contrast preference changes, binding once", async () => {
    const dom = new JSDOM("<!DOCTYPE html><body></body>", { url: "https://rjasti.com/" });
    const listeners = [];
    dom.window.matchMedia = () => ({
      matches: false,
      addEventListener: (type, fn) => {
        if (type === "change") listeners.push(fn);
      },
    });
    const saved = { window: globalThis.window, document: globalThis.document };
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    try {
      const palette = await import(new URL("theme-palette.js?contrast-watch", ROOT).href);
      palette.watchContrastPreference();
      palette.watchContrastPreference();
      assert.equal(listeners.length, 1, "idempotent: every page may call it");
    } finally {
      globalThis.window = saved.window;
      globalThis.document = saved.document;
    }
  });
});

describe("main.js: lazy theme customizer", () => {
  let dom;
  let rolled;
  let paletteClickListeners = 0;

  const dropdown = () => document.getElementById("theme-customizer-dropdown");
  const toggle = () => document.getElementById("palette-toggle");
  const control = (key) => document.getElementById(`color-${key}`).dataset.colorValue;

  before(async () => {
    dom = new JSDOM(FIXTURE, { url: "https://rjasti.com/" });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.HTMLElement = dom.window.HTMLElement;
    global.Element = dom.window.Element;
    global.Event = dom.window.Event;
    // Other initialisers main.js boots: one passes a Node-realm AbortSignal to
    // a jsdom listener unless the controller comes from the same window.
    global.AbortController = dom.window.AbortController;
    dom.window.scrollTo = () => {};
    global.MutationObserver = dom.window.MutationObserver;
    global.getComputedStyle = (...args) => dom.window.getComputedStyle(...args);
    global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    dom.window.matchMedia = () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
    global.matchMedia = dom.window.matchMedia;
    Object.defineProperty(global, "navigator", {
      value: { onLine: true, userAgent: "node", sendBeacon: () => true },
      configurable: true,
      writable: true,
    });
    global.setInterval = () => 0;
    global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) });

    // Count the panel's own click listener: main.js adds one to load the
    // module and navigation.js one to open the dropdown, and every extra
    // `initThemeCustomizer` would add another.
    const add = dom.window.HTMLButtonElement.prototype.addEventListener;
    dom.window.HTMLButtonElement.prototype.addEventListener = function (type, ...rest) {
      if (this.id === "palette-toggle" && type === "click") paletteClickListeners++;
      return add.call(this, type, ...rest);
    };

    await import("../js/main.js");
    // A roll from the landing view: the palette the panel has to open showing.
    rolled = (await import("../js/theme-palette.js")).applyRandomTheme();
    document.dispatchEvent(new dom.window.Event("DOMContentLoaded"));
  });

  after(() => {
    delete global.fetch;
    dom.window.close();
  });

  it("opens and fills the panel on the click that loads it", async () => {
    const before = paletteClickListeners;
    toggle().click();

    // navigation.js opens it synchronously, before the import has landed.
    assert.ok(dropdown().classList.contains("is-open"), "the first click opens the panel at once");

    await until(() => control("primary") === rolled.primary, "the panel to fill");
    assert.equal(control("secondary"), rolled.secondary);
    assert.equal(control("accent"), rolled.accent);
    assert.equal(document.getElementById("hex-primary").textContent, rolled.primary);
    assert.equal(paletteClickListeners - before, 1, "the panel bound its click listener once");
  });

  it("rolls back to what it opened showing when that first open is cancelled", async () => {
    const painted = document.body.style.getPropertyValue("--accent-fill");
    document.getElementById("color-primary").dataset.colorValue = "#123456";
    document.getElementById("theme-customizer-shuffle").click();
    assert.notEqual(document.body.style.getPropertyValue("--accent-fill"), painted, "the shuffle previews");

    toggle().click(); // navigation.js closes it
    await settle();
    assert.ok(!dropdown().classList.contains("is-open"));
    assert.equal(
      document.body.style.getPropertyValue("--accent-fill"),
      painted,
      "the first open took the same snapshot an observed open would have",
    );
  });

  it("later clicks go through the bound handler without initialising again", async () => {
    const before = paletteClickListeners;
    toggle().click();
    await settle();
    await settle();

    assert.ok(dropdown().classList.contains("is-open"));
    assert.equal(control("primary"), rolled.primary, "the reopened panel still shows the roll");
    assert.equal(paletteClickListeners, before, "no second initThemeCustomizer");
  });
});
