// The sanitizer and the markdown parser load with the chat instead of with the
// page (.claude/specs/2026-12-29-critical-path-diet.md, R11). main.js must not
// start the chat until both have arrived or failed, and must start it either way.
//
// Boots the real main.js on the real page. jsdom fetches no script, so each
// test plays the browser's part by firing the script's own event.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("Chat loading", () => {
  let dom;
  const vendorScripts = () => [...document.querySelectorAll('script[src^="vendor/"]')];
  const scriptFor = (name) => vendorScripts().find((script) => script.src.endsWith(name));
  const isOpen = () => document.getElementById("chat-toggle-btn").getAttribute("aria-expanded") === "true";

  before(async () => {
    dom = new JSDOM(HTML, { url: "https://rjasti.com/" });
    const { window } = dom;
    // Its placeholder types itself for ever, which would hold the process open.
    window.document.getElementById("terminal-input").remove();
    const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.matchMedia = media;
    window.scrollTo = () => {};
    window.Element.prototype.scrollIntoView = () => {};
    window.Element.prototype.scrollTo = () => {};
    for (const key of [
      ...["window", "document", "localStorage", "sessionStorage", "history", "Element", "HTMLElement", "Node"],
      ...["Event", "CustomEvent", "MutationObserver", "AbortController", "getComputedStyle", "DOMParser"],
    ]) {
      global[key] = key === "window" ? window : window[key];
    }
    global.matchMedia = media;
    global.IntersectionObserver = window.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    global.ResizeObserver = window.ResizeObserver = global.IntersectionObserver;
    global.requestAnimationFrame = window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    global.cancelAnimationFrame = window.cancelAnimationFrame = clearTimeout;
    Object.defineProperty(global, "navigator", { value: { onLine: true, userAgent: "node" }, configurable: true });
    // Timers that would hold the test process open.
    global.setInterval = () => 0;
    global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) });

    await import("../js/main.js");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await settle();
  });

  after(() => dom.window.close());

  it("fetches neither script with the page", () => {
    assert.deepEqual(vendorScripts(), []);
  });

  it("waits for both and for its stylesheet, and opens even when one of them failed", async () => {
    document.getElementById("chat-toggle-btn").click();
    // chat.js itself is a real import here: long enough for it to have arrived.
    for (let i = 0; i < 10; i += 1) await settle();
    assert.deepEqual(
      vendorScripts().map((script) => script.getAttribute("src")),
      ["vendor/purify.min.js", "vendor/marked.min.js"],
    );
    assert.equal(isOpen(), false);

    scriptFor("marked.min.js").dispatchEvent(new Event("load"));
    for (let i = 0; i < 5; i += 1) await settle();
    assert.equal(isOpen(), false, "a reply could still arrive before the sanitizer");

    scriptFor("purify.min.js").dispatchEvent(new Event("error"));
    for (let i = 0; i < 100 && !isOpen(); i += 1) await settle();
    for (let i = 0; i < 5; i += 1) await settle();
    assert.equal(isOpen(), false, "the window would open unstyled");

    document.getElementById("chat-css").dispatchEvent(new Event("load"));
    for (let i = 0; i < 100 && !isOpen(); i += 1) await settle();
    assert.equal(isOpen(), true);
    assert.ok(document.documentElement.classList.contains("chat-styled"));
  });

  it("fetches Activity's stylesheet when a link to it is pointed at, not before", async () => {
    const sheet = document.getElementById("activity-css");
    assert.ok(sheet.hasAttribute("disabled"));
    document
      .querySelector('a[data-target="activity"]')
      .dispatchEvent(new window.Event("pointerover", { bubbles: true }));
    assert.equal(sheet.hasAttribute("disabled"), false);
    sheet.dispatchEvent(new Event("load"));
  });

  it("shows a reply as escaped text while either script is missing", async () => {
    const { renderBotHTML } = await import("../js/chat.js");
    const reply = "**hi** <img src=x onerror=alert(1)>\nthere";
    const escaped = "**hi** &lt;img src=x onerror=alert(1)&gt;<br>there";
    assert.equal(renderBotHTML(reply), escaped, "both missing");
    global.marked = { parse: () => assert.fail("must not parse what it cannot sanitize") };
    try {
      assert.equal(renderBotHTML(reply), escaped, "no sanitizer");
    } finally {
      delete global.marked;
    }
  });
});
