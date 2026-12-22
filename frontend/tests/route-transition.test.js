import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";

// The router's View Transitions path. jsdom has no `startViewTransition`, so
// every other test only ever exercises the fallback; this file stubs the API
// and pins what the transition path promises: a direction read from the nav
// order, no transition for the boot sync or for the view already showing, the
// incoming view's `section-enter` suppressed, and an instant scroll to the top
// that runs inside the swap rather than after it.
const ORDER = ["home", "about", "resume", "hobbies", "apps", "activity", "ai", "contact"];

const FIXTURE = `<!DOCTYPE html><html><body>
  <header id="header"><nav>${ORDER.map((id) => `<a href="#${id}" data-target="${id}">${id}</a>`).join("")}</nav></header>
  <div id="route-announcer"></div>
  <main id="main-content">${ORDER.map((id) => `<section id="${id}" tabindex="-1"${id === "home" ? ' class="active"' : ""}></section>`).join("")}</main>
</body></html>`;

describe("Route view transitions", () => {
  let dom;
  let nav;
  let calls;
  let scrolls;
  let instance = 0;

  const section = (id) => document.getElementById(id);
  const root = () => document.documentElement;

  beforeEach(async () => {
    dom = new JSDOM(FIXTURE, { url: "https://rjasti.com/" });
    const { window } = dom;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.scrollTo = (options) => scrolls.push(options);
    global.window = window;
    global.document = window.document;
    global.localStorage = window.localStorage;
    global.getComputedStyle = (...args) => window.getComputedStyle(...args);
    global.history = window.history;
    // The header's compact-on-scroll handler is all that asks; it is not under test.
    global.requestAnimationFrame = () => 0;
    global.cancelAnimationFrame = () => {};

    calls = [];
    scrolls = [];
    // Records what the old snapshot would see, then runs the swap the way the
    // browser does: once, before the new snapshot.
    window.document.startViewTransition = (update) => {
      const record = {
        direction: root().dataset.routeDirection,
        outgoingName: window.document.querySelector("section.active")?.style.viewTransitionName,
      };
      calls.push(record);
      update();
      record.incomingName = window.document.querySelector("section.active")?.style.viewTransitionName;
      return { finished: Promise.resolve() };
    };

    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    nav = await import(`../js/navigation.js?case=${instance++}`);
    nav.initNavigation();
  });

  afterEach(() => {
    for (const key of [
      "window",
      "document",
      "localStorage",
      "getComputedStyle",
      "history",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ]) {
      delete global[key];
    }
  });

  it("does not transition the boot sync", () => {
    // initNavigation's own syncSectionWithHash is the boot render.
    assert.strictEqual(calls.length, 0);
    assert.ok(section("home").classList.contains("active"));
  });

  it("slides forward to a later view and back to an earlier one", () => {
    nav.navigateToSection("resume");
    nav.navigateToSection("about");

    assert.deepStrictEqual(
      calls.map((call) => call.direction),
      ["forward", "back"],
    );
    assert.strictEqual(calls[0].outgoingName, "route-out");
    assert.strictEqual(calls[0].incomingName, "route-in");
    assert.ok(section("about").classList.contains("active"));
  });

  it("suppresses the incoming view's own entrance and keeps it suppressed when re-selected", () => {
    nav.navigateToSection("apps");
    assert.ok(section("apps").classList.contains("is-route-swap"));

    // Re-clicking the view already showing must neither transition nor drop
    // the class - dropping it replays `section-enter` on a page in place.
    nav.navigateToSection("apps");
    assert.strictEqual(calls.length, 1);
    assert.ok(section("apps").classList.contains("is-route-swap"));

    nav.navigateToSection("home");
    assert.ok(!section("apps").classList.contains("is-route-swap"));
  });

  it("scrolls to the top instantly, inside the swap", () => {
    nav.navigateToSection("contact");
    assert.deepStrictEqual(scrolls.at(-1), { top: 0, behavior: "instant" });
  });

  it("falls back to a direct render when the API is missing", () => {
    delete document.startViewTransition;
    nav.navigateToSection("hobbies");
    assert.strictEqual(calls.length, 0);
    assert.ok(section("hobbies").classList.contains("active"));
    assert.ok(!section("hobbies").classList.contains("is-route-swap"));
  });
});
