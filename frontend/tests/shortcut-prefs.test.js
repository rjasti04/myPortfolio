import { describe, it, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

/* The single-key shortcut preference (spec 2026-11-11-ux-micro-features, R1-R3).

   A switch in #keyboard-overlay turns the digits and ? off and back on, the
   choice lives in localStorage["rj-shortcut-keys"], blocked storage must not
   break init, and the `shortcuts` command (terminal and Ctrl+K palette) is the
   way back to the overlay once ? no longer opens it.

   navigation.js is imported fresh per test (a query string per instance) so
   each test reads the preference at init; modal.js is shared, so every test
   closes what it opened. */

const PAGE = `
  <p id="route-announcer" role="status" aria-live="polite"></p>
  <div class="layout">
    <header id="header">
      <nav>
        <a href="#home" data-target="home">Home</a>
        <a href="#about" data-target="about">About</a>
      </nav>
    </header>
    <main id="main-content">
      <section id="home" tabindex="-1" class="active"><button id="page-btn">page</button></section>
      <section id="about" tabindex="-1"></section>
    </main>
  </div>
  <div class="keyboard-overlay" id="keyboard-overlay" role="dialog" aria-modal="true" aria-hidden="true">
    <div class="keyboard-overlay-content">
      <button type="button" id="close-overlay-btn">Close</button>
      <button type="button" role="switch" aria-checked="true" id="shortcut-keys-switch" class="shortcut-switch">
        Single-key shortcuts<span class="shortcut-switch-state" aria-hidden="true"></span>
      </button>
    </div>
  </div>`;

const GLOBALS = [
  "window",
  "document",
  "localStorage",
  "HTMLElement",
  "CustomEvent",
  "getComputedStyle",
  "history",
  "requestAnimationFrame",
  "cancelAnimationFrame",
];

function throwingStorage() {
  const boom = () => {
    throw new Error("SecurityError: The operation is insecure.");
  };
  return { getItem: boom, setItem: boom, removeItem: boom, clear: boom, key: boom };
}

function mount({ stored = null, blocked = false } = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${PAGE}</body></html>`, { url: "https://rjasti.com/" });
  const { window } = dom;
  window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  window.scrollTo = () => {};
  window.Element.prototype.scrollTo = function () {};
  window.Element.prototype.scrollIntoView = function () {};
  window.Element.prototype.getClientRects = function () {
    return [{ width: 1, height: 1 }];
  };
  if (blocked) {
    const storage = throwingStorage();
    Object.defineProperty(window, "localStorage", { get: () => storage, configurable: true });
  } else if (stored !== null) {
    window.localStorage.setItem("rj-shortcut-keys", stored);
  }
  global.window = window;
  global.document = window.document;
  global.localStorage = window.localStorage;
  global.HTMLElement = window.HTMLElement;
  global.CustomEvent = window.CustomEvent;
  global.getComputedStyle = (...args) => window.getComputedStyle(...args);
  global.history = window.history;
  global.requestAnimationFrame = () => 0;
  global.cancelAnimationFrame = () => {};
  return dom;
}

const $ = (id) => document.getElementById(id);
const overlayOpen = () => $("keyboard-overlay").classList.contains("active");
const activeSection = () => document.querySelector("main section.active")?.id;

function key(target, name, init = {}) {
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function click(target) {
  target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

let modal;
let instance = 0;

before(async () => {
  mount();
  modal = await import("../js/modal.js");
  await import("../js/app-logic.js");
  for (const k of GLOBALS) delete global[k];
});

async function boot(options) {
  mount(options);
  window.AppLogic = globalThis.AppLogic;
  const nav = await import(`../js/navigation.js?prefs=${instance++}`);
  nav.initNavigation();
  return nav;
}

describe("single-key shortcut preference", () => {
  afterEach(() => {
    if (overlayOpen()) click($("close-overlay-btn"));
    assert.equal(modal.hasOpenLayer(), false, "the test left a layer open");
    for (const k of GLOBALS) delete global[k];
  });

  it("R1: the switch defaults on, and a click flips aria-checked and the stored value", async () => {
    await boot();
    const sw = $("shortcut-keys-switch");
    assert.equal(sw.getAttribute("aria-checked"), "true");
    assert.ok(!document.body.classList.contains("shortcut-keys-off"));

    click(sw);
    assert.equal(sw.getAttribute("aria-checked"), "false");
    assert.equal(window.localStorage.getItem("rj-shortcut-keys"), "off");
    assert.ok(document.body.classList.contains("shortcut-keys-off"));

    click(sw);
    assert.equal(sw.getAttribute("aria-checked"), "true");
    assert.equal(window.localStorage.getItem("rj-shortcut-keys"), "on");
    assert.ok(!document.body.classList.contains("shortcut-keys-off"));
  });

  it('R1: the stored "off" survives a reload', async () => {
    await boot({ stored: "off" });
    assert.equal($("shortcut-keys-switch").getAttribute("aria-checked"), "false");
    assert.ok(document.body.classList.contains("shortcut-keys-off"));
  });

  it("R1: a throwing localStorage does not throw from init, and the switch still works", async () => {
    mount({ blocked: true });
    window.AppLogic = globalThis.AppLogic;
    const nav = await import(`../js/navigation.js?prefs=${instance++}`);
    assert.doesNotThrow(() => nav.initNavigation());
    const sw = $("shortcut-keys-switch");
    assert.equal(sw.getAttribute("aria-checked"), "true", "blocked storage falls back to on");
    assert.doesNotThrow(() => click(sw));
    assert.equal(sw.getAttribute("aria-checked"), "false", "the page keeps the choice");
    key($("page-btn"), "2");
    assert.equal(activeSection(), "home");
  });

  it('R2: off - "2" does not route, "?" does not open the overlay, the hints are hidden', async () => {
    await boot({ stored: "off" });
    $("page-btn").focus();
    const digit = key($("page-btn"), "2");
    assert.equal(activeSection(), "home");
    assert.equal(digit.defaultPrevented, false);
    const help = key($("page-btn"), "?");
    assert.equal(overlayOpen(), false);
    assert.equal(help.defaultPrevented, false);
    assert.ok(document.body.classList.contains("shortcut-keys-off"), "the CSS hook that hides .nav-shortcut");
  });

  it('R2: on - "2" routes and "?" opens and closes the overlay, as before', async () => {
    await boot({ stored: "on" });
    $("page-btn").focus();
    key($("page-btn"), "?");
    assert.ok(overlayOpen());
    assert.equal(document.activeElement, $("close-overlay-btn"));
    key($("close-overlay-btn"), "?");
    assert.equal(overlayOpen(), false);
    key(document.body, "2");
    assert.equal(activeSection(), "about");
  });

  it("R2: switching off from inside the overlay still lets ? and Escape close it", async () => {
    await boot();
    key($("page-btn"), "?");
    click($("shortcut-keys-switch"));
    key($("shortcut-keys-switch"), "?");
    assert.equal(overlayOpen(), false, "? closes an open overlay even when off");
    assert.equal(modal.hasOpenLayer(), false);
  });

  it("R5: the overlay closes on a backdrop press that starts and ends on it, not on a click alone", async () => {
    await boot();
    key($("page-btn"), "?");
    const overlay = $("keyboard-overlay");
    click(overlay);
    assert.ok(overlayOpen(), "a click with no pointerdown on the backdrop is ignored");
    overlay.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    click(overlay);
    assert.equal(overlayOpen(), false);
  });

  it("R3: the `shortcuts` command opens the overlay through the ? path, even with the keys off", async () => {
    await boot({ stored: "off" });
    const { createRegistry } = await import("../js/terminal/registry.js");
    const command = createRegistry().get("shortcuts");
    assert.ok(command, "the registry has a shortcuts command");
    assert.ok(!command.hidden, "the palette and help list it");
    $("page-btn").focus();
    command.run({}, []);
    const overlay = $("keyboard-overlay");
    assert.ok(overlay.classList.contains("active"));
    assert.equal(overlay.getAttribute("aria-hidden"), "false");
    assert.ok(modal.isTopLayer(overlay), "it registers on the layer stack");
    assert.equal(document.activeElement, $("close-overlay-btn"));
    key($("close-overlay-btn"), "Escape");
    assert.equal(overlayOpen(), false);
    assert.equal(document.activeElement, $("page-btn"), "focus goes back where it was");
  });

  it("R3: run from the Ctrl+K palette, the overlay ends up open with focus on its close button", async () => {
    await boot();
    const { createRegistry } = await import("../js/terminal/registry.js");
    const { initPalette } = await import("../js/terminal/palette.js");
    const registry = createRegistry();
    let hashChanged = false;
    window.addEventListener("hashchange", () => {
      hashChanged = true;
    });
    const palette = initPalette({
      registry,
      run: async (line) => registry.get(line).run({}, []),
      panel: document.createElement("div"), // a terminal not in the active section
      navigate: () => {},
    });
    $("page-btn").focus();
    palette.open();
    const field = document.getElementById("cmd-palette-input");
    field.value = "shortcuts";
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    key(field, "Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.ok(document.querySelector(".cmd-palette").hidden, "the palette closed");
    assert.ok(overlayOpen(), "the overlay is open after the palette closed");
    assert.equal(document.activeElement, $("close-overlay-btn"));
    assert.equal(window.location.hash, "", "no detour to #about, which would dismiss the overlay");
    assert.equal(hashChanged, false);
  });
});
