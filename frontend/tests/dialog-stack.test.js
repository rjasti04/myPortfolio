import { describe, it, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

/* One dialog stack for every scrimmed surface (spec 2026-11-06-dialog-stack).

   Five surfaces paint a full-page scrim - the auth modal, the confirm and the
   résumé viewer through modal.js, the keyboard-shortcut overlay and the chat
   widget - and each used to own its Escape listener, Tab trap and "outside"
   test with no idea which was on top. One Escape in a confirm closed the auth
   modal under it; the first click in a login form opened over the chat closed
   the chat; a digit shortcut routed the page behind an open chat; closing an
   outer dialog first un-inerted the page behind the inner one.

   modal.js now owns one ordered stack, and inert, Escape, Tab and "is a dialog
   open" are all derived from it. The first block drives the stack directly;
   the rest mount the real navigation.js, chat.js and palette.js on one
   document and drive them the way a visitor does.

   Every module here shares the one modal.js instance, so each test closes what
   it opened - a leaked layer would make hasOpenLayer() true for the next. */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (rel) => fs.readFileSync(path.join(__dirname, "../js", rel), "utf8");

const GLOBALS = [
  "window",
  "document",
  "localStorage",
  "HTMLElement",
  "getComputedStyle",
  "history",
  "requestAnimationFrame",
  "cancelAnimationFrame",
];

/** A fresh document wired into the globals the modules read. */
function mount(html) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${html}</body></html>`, { url: "https://rjasti.com/" });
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
  // jsdom has no layout, so getFocusableElements() would find nothing and the
  // Tab trap would have no ring to wrap. Every element counts as rendered.
  window.Element.prototype.getClientRects = function () {
    return [{ width: 1, height: 1 }];
  };
  global.window = window;
  global.document = window.document;
  global.localStorage = window.localStorage;
  global.HTMLElement = window.HTMLElement;
  global.getComputedStyle = (...args) => window.getComputedStyle(...args);
  global.history = window.history;
  global.requestAnimationFrame = () => 0;
  global.cancelAnimationFrame = () => {};
  return dom;
}

function unmount() {
  for (const key of GLOBALS) delete global[key];
}

function key(target, name, init = {}) {
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function click(target) {
  target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

const $ = (id) => document.getElementById(id);

let modal;
before(async () => {
  mount("");
  modal = await import("../js/modal.js");
  unmount();
});

describe("the layer stack (modal.js)", () => {
  const PAGE = `
    <p id="live" aria-live="polite"></p>
    <aside id="pre-inert" inert><button>already inert</button></aside>
    <main id="page"><button id="page-btn">page</button></main>
    <div id="a" role="dialog"><button id="a-first">a1</button><button id="a-last">a2</button></div>
    <div id="wrap"><span id="wrap-sibling">x</span>
      <div id="b" role="dialog"><button id="b-first">b1</button><input id="b-mid"><button id="b-last">b2</button></div>
    </div>`;

  beforeEach(() => mount(PAGE));
  afterEach(() => {
    assert.strictEqual(modal.hasOpenLayer(), false, "the test left a layer open");
    unmount();
  });

  it("R1: inerts every sibling on the top layer's ancestor chain, and only those", () => {
    const [a, b] = [$("a"), $("b")];
    modal.pushLayer(a);
    assert.ok($("page").hasAttribute("inert"));
    assert.ok($("wrap").hasAttribute("inert"), "the layer that has not opened yet sits behind A");
    assert.ok(!a.hasAttribute("inert"));

    modal.pushLayer(b);
    for (const id of ["page", "a", "wrap-sibling"]) {
      assert.ok($(id).hasAttribute("inert"), `#${id} is outside the top layer`);
    }
    assert.ok(!b.hasAttribute("inert"), "the top layer is reachable");
    assert.ok(!$("wrap").hasAttribute("inert"), "and so is every ancestor of it");
    assert.ok(!$("live").hasAttribute("inert"), "a live region is never marked");

    modal.removeLayer(b);
    assert.ok(!a.hasAttribute("inert"), "A is the top layer again");
    assert.ok($("page").hasAttribute("inert"));
    assert.ok($("wrap").hasAttribute("inert"));
    assert.ok(!$("wrap-sibling").hasAttribute("inert"), "only marks for the current top layer remain");

    modal.removeLayer(a);
    assert.deepStrictEqual(
      [...document.querySelectorAll("[inert]")].map((el) => el.id),
      ["pre-inert"],
      "nothing this module marked is still inert",
    );
  });

  it("R1: closing the outer layer first keeps the page behind the inner one inert", () => {
    const [a, b] = [$("a"), $("b")];
    modal.pushLayer(a);
    modal.pushLayer(b);
    modal.removeLayer(a);
    assert.ok(modal.isTopLayer(b));
    assert.ok($("page").hasAttribute("inert"), "the page is still behind B");
    assert.ok(a.hasAttribute("inert"), "A is closed but still outside B");
    assert.ok(!b.hasAttribute("inert"));

    modal.removeLayer(b);
    assert.deepStrictEqual(
      [...document.querySelectorAll("[inert]")].map((el) => el.id),
      ["pre-inert"],
    );
  });

  it("R1: openModal/closeModal go through the same stack, in either close order", () => {
    const [a, b] = [$("a"), $("b")];
    modal.openModal(a);
    modal.openModal(b);
    assert.ok(modal.isTopLayer(b));
    modal.closeModal(a, { restoreFocus: false });
    assert.ok($("page").hasAttribute("inert"), "the page stays behind the still-open B");
    modal.closeModal(b, { restoreFocus: false });
    assert.ok(!modal.hasOpenLayer());
    assert.ok($("pre-inert").hasAttribute("inert"), "inert that was there before any layer survives");
  });

  it("R1: pushing a registered layer again does not move it to the top", () => {
    const [a, b] = [$("a"), $("b")];
    modal.pushLayer(a);
    modal.pushLayer(b);
    modal.pushLayer(a);
    assert.ok(modal.isTopLayer(b));
    modal.removeLayer(b);
    modal.removeLayer(a);
  });

  it("R2: one Escape calls only the top layer's onEscape; the next closes the one under it", () => {
    const [a, b] = [$("a"), $("b")];
    const calls = [];
    modal.pushLayer(a, {
      onEscape: () => {
        calls.push("a");
        modal.removeLayer(a);
      },
    });
    modal.pushLayer(b, {
      onEscape: () => {
        calls.push("b");
        modal.removeLayer(b);
      },
    });

    const first = key($("b-first"), "Escape");
    assert.deepStrictEqual(calls, ["b"]);
    assert.ok(first.defaultPrevented, "the stack claims the Escape it handled");
    assert.ok(modal.isTopLayer(a));

    key($("a-first"), "Escape");
    assert.deepStrictEqual(calls, ["b", "a"]);
    assert.ok(!modal.hasOpenLayer());
  });

  it("R2: an Escape already handled by an inner control is left alone", () => {
    const [a, b] = [$("a"), $("b")];
    const calls = [];
    modal.pushLayer(a, { onEscape: () => calls.push("a") });
    modal.pushLayer(b, { onEscape: () => calls.push("b") });

    // A listbox inside the dialog closing itself on Escape.
    const field = $("b-mid");
    const own = (event) => {
      if (event.key === "Escape") event.preventDefault();
    };
    field.addEventListener("keydown", own);
    key(field, "Escape");
    field.removeEventListener("keydown", own);

    assert.deepStrictEqual(calls, [], "neither layer closes");
    assert.ok(modal.isTopLayer(b));
    modal.removeLayer(b);
    modal.removeLayer(a);
  });

  it("R2: three open modals share exactly one document keydown listener", () => {
    // A fresh document, so the stack has not bound its listener to it yet.
    const keydowns = [];
    const add = document.addEventListener.bind(document);
    document.addEventListener = (type, ...rest) => {
      if (type === "keydown") keydowns.push(rest[0]);
      return add(type, ...rest);
    };
    const c = document.createElement("div");
    c.innerHTML = "<button>c</button>";
    document.body.append(c);

    const dialogs = [$("a"), $("b"), c];
    dialogs.forEach((el) => modal.openModal(el));
    assert.strictEqual(keydowns.length, 1);

    // ...and that one listener still closes them one at a time.
    key(document.activeElement, "Escape");
    assert.ok(!c.classList.contains("active"));
    assert.ok($("b").classList.contains("active"));
    assert.ok($("a").classList.contains("active"));
    modal.closeModal($("b"), { restoreFocus: false });
    modal.closeModal($("a"), { restoreFocus: false });
    delete document.addEventListener;
  });

  it("R3: Tab wraps inside the top layer's trap and never reaches the layer under it", () => {
    const [a, b] = [$("a"), $("b")];
    modal.pushLayer(a);
    modal.pushLayer(b);

    $("b-last").focus();
    const forward = key($("b-last"), "Tab");
    assert.ok(forward.defaultPrevented);
    assert.strictEqual(document.activeElement, $("b-first"), "Tab from the last control wraps to the first");

    const back = key($("b-first"), "Tab", { shiftKey: true });
    assert.ok(back.defaultPrevented);
    assert.strictEqual(document.activeElement, $("b-last"), "Shift+Tab wraps back");

    // Were A's trap still live, a Tab from its last control would wrap to its
    // first. Only the top layer's trap runs.
    $("a-last").focus();
    key($("a-last"), "Tab");
    assert.notStrictEqual(document.activeElement, $("a-first"), "the lower layer's ring is never cycled");

    modal.removeLayer(b);
    modal.removeLayer(a);
  });

  it("R3: `trap` narrows the Tab ring without narrowing what stays reachable", () => {
    const wrap = $("wrap");
    const b = $("b");
    modal.pushLayer(wrap, { trap: b });
    assert.ok(!$("wrap-sibling").hasAttribute("inert"), "everything inside the layer stays reachable");
    $("b-last").focus();
    key($("b-last"), "Tab");
    assert.strictEqual(document.activeElement, $("b-first"));
    modal.removeLayer(wrap);
  });

  it("dismissLayersOnNavigate closes only the layers that asked, top first", () => {
    const [a, b] = [$("a"), $("b")];
    const order = [];
    modal.pushLayer(a, {
      onNavigate: () => {
        order.push("a");
        modal.removeLayer(a);
      },
    });
    modal.pushLayer(b);
    modal.pushLayer($("wrap-sibling"), {
      onNavigate: () => {
        order.push("w");
        modal.removeLayer($("wrap-sibling"));
      },
    });

    modal.dismissLayersOnNavigate();
    assert.deepStrictEqual(order, ["w", "a"]);
    assert.ok(modal.isTopLayer(b), "a layer with no onNavigate stays open");
    modal.removeLayer(b);
  });

  it("restoreFocus returns focus to a connected non-inert opener, or falls back to the top layer", () => {
    const [a, b] = [$("a"), $("b")];
    const pageBtn = $("page-btn");

    // Non-LIFO close: A opened from pageBtn, then B opened from a-first.
    // Closing A while B stays open leaves pageBtn inert under B, so focus
    // must land inside B rather than on the inert pageBtn.
    pageBtn.focus();
    modal.openModal(a);
    $("a-first").focus();
    modal.openModal(b);
    $("b-last").focus();
    modal.closeModal(a);
    assert.ok(modal.isTopLayer(b));
    assert.notStrictEqual(document.activeElement, pageBtn, "does not restore focus to the inert opener");
    assert.strictEqual(document.activeElement, $("b-last"), "leaves focus inside B when already inside it");
    // When focus has left the top layer (e.g. blurred to <body>), restoreFocus
    // brings it back to the top layer's first focusable element.
    $("b-last").blur();
    modal.restoreFocus(pageBtn);
    assert.strictEqual(
      document.activeElement,
      $("b-first"),
      "falls back to top layer first focusable when focus was outside B",
    );
    modal.closeModal(b, { restoreFocus: false });

    // Detached opener while a layer is still open -> falls back to top layer without throwing.
    const transient = document.createElement("button");
    document.body.appendChild(transient);
    transient.focus();
    modal.openModal(a);
    modal.openModal(b);
    transient.remove();
    document.activeElement?.blur?.();
    modal.closeModal(a);
    assert.strictEqual(document.activeElement, $("b-first"), "detached opener falls back to top layer");
    modal.closeModal(b, { restoreFocus: false });

    // Opener inside a self-inerted region with no layer open -> leaves focus alone.
    const selfInert = $("pre-inert");
    const innerBtn = document.createElement("button");
    selfInert.appendChild(innerBtn);
    pageBtn.focus();
    modal.restoreFocus(innerBtn);
    assert.strictEqual(document.activeElement, pageBtn, "inert opener with empty stack leaves focus untouched");
    innerBtn.remove();
  });
});

/* Backdrop dismissal (spec 2026-11-11-ux-micro-features, R4). A click event
   alone cannot tell a click on the scrim from a press inside the panel that
   was released over it - both target the backdrop - so the helper also wants
   the pointerdown there. jsdom may lack PointerEvent; a plain Event named
   "pointerdown" is all the helper reads. */
describe("bindBackdropDismiss (modal.js)", () => {
  let dismissed;
  let unbind;
  const backdrop = () => $("scrim");
  const panel = () => $("scrim-panel");
  const down = (target) => target.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));

  beforeEach(() => {
    mount('<div id="scrim"><div id="scrim-panel"><input id="scrim-field"></div></div>');
    dismissed = 0;
  });
  afterEach(() => {
    unbind?.();
    unbind = null;
    unmount();
  });

  it("R4: a press and a click both on the backdrop dismiss", () => {
    unbind = modal.bindBackdropDismiss(backdrop(), () => {
      dismissed += 1;
    });
    down(backdrop());
    click(backdrop());
    assert.strictEqual(dismissed, 1);
  });

  it("R4: a press inside the panel released on the backdrop does not dismiss", () => {
    unbind = modal.bindBackdropDismiss(backdrop(), () => {
      dismissed += 1;
    });
    down($("scrim-field"));
    click(backdrop());
    assert.strictEqual(dismissed, 0, "the drag-out that used to close the dialog");
  });

  it("R4: a press on the backdrop released inside the panel does not dismiss", () => {
    unbind = modal.bindBackdropDismiss(backdrop(), () => {
      dismissed += 1;
    });
    down(backdrop());
    click(panel());
    assert.strictEqual(dismissed, 0);
    // And the stale press does not license a later click with no press of its own.
    click(backdrop());
    assert.strictEqual(dismissed, 0, "the tracked press is reset after every click");
  });

  it("R4: shouldDismiss returning false vetoes the dismiss", () => {
    let allow = false;
    unbind = modal.bindBackdropDismiss(
      backdrop(),
      () => {
        dismissed += 1;
      },
      { shouldDismiss: () => allow },
    );
    down(backdrop());
    click(backdrop());
    assert.strictEqual(dismissed, 0);
    allow = true;
    down(backdrop());
    click(backdrop());
    assert.strictEqual(dismissed, 1, "the veto is asked per click");
  });

  it("R4: after unbind nothing dismisses", () => {
    const off = modal.bindBackdropDismiss(backdrop(), () => {
      dismissed += 1;
    });
    off();
    down(backdrop());
    click(backdrop());
    assert.strictEqual(dismissed, 0);
  });
});

/* The SPA's own surfaces. A cut-down index.html: the same tree shape the stack
   walks (header, main and the chat widget inside .layout; the dialogs and the
   overlay as <body> children), with only the ids the modules look up. */
const SPA = `
  <p id="route-announcer" role="status" aria-live="polite"></p>
  <div class="layout">
    <header id="header">
      <nav>
        <a href="#home" data-target="home">Home</a>
        <a href="#about" data-target="about">About</a>
        <a href="#ai" data-target="ai">AI</a>
      </nav>
    </header>
    <main id="main-content">
      <section id="home" tabindex="-1" class="active"><button id="page-btn">page</button></section>
      <section id="about" tabindex="-1"></section>
      <section id="ai" tabindex="-1">
        <div id="ai-layout">
          <aside id="ai-sidebar">
            <button id="sidebar-close-btn">Close sidebar</button>
            <div id="ai-sidebar-history"></div>
          </aside>
          <div id="ai-sidebar-scrim"></div>
          <button id="sidebar-open-btn">Open sidebar</button>
          <div id="ai-page-container">
            <div id="ai-page-messages"></div>
            <form id="ai-page-form"><textarea id="ai-page-input"></textarea><button id="ai-page-send-btn" type="submit"></button></form>
          </div>
        </div>
      </section>
    </main>
    <div class="chat-widget">
      <div class="chat-dialog hidden" id="chat-dialog" role="dialog" aria-hidden="true">
        <button type="button" id="widget-new-chat-btn">New chat</button>
        <button type="button" id="chat-close-btn">Close chat</button>
        <span id="chat-status" data-state="online">Online</span>
        <div id="chat-messages" aria-live="polite"></div>
        <form id="chat-form">
          <input type="text" id="chat-input" />
          <button type="submit" id="chat-send">Send</button>
        </form>
      </div>
      <button type="button" id="chat-toggle-btn" aria-expanded="false">Chat</button>
    </div>
  </div>
  <div id="test-dialog" role="dialog" aria-hidden="true">
    <input id="test-dialog-field" />
    <button type="button" id="test-dialog-close">Close</button>
  </div>
  <div id="keyboard-overlay" class="keyboard-overlay" role="dialog" aria-hidden="true">
    <div class="keyboard-overlay-content">
      <button type="button" id="close-overlay-btn">Close</button>
      <a href="#home" id="overlay-link">Home</a>
    </div>
  </div>`;

describe("the SPA surfaces on the stack", () => {
  let instance = 0;
  let nav;
  let initChat;

  beforeEach(async () => {
    mount(SPA);
    global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    nav = await import(`../js/navigation.js?stack=${instance++}`);
    ({ initChat } = await import("../js/chat.js"));
    assert.strictEqual(modal.hasOpenLayer(), false, "a previous test leaked a layer");
    nav.initNavigation();
    initChat();
  });

  afterEach(() => {
    assert.strictEqual(modal.hasOpenLayer(), false, "the test left a layer open");
    delete global.fetch;
    unmount();
  });

  const widget = () => document.querySelector(".chat-widget");
  const chatOpen = () => !$("chat-dialog").classList.contains("hidden");
  const activeSection = () => document.querySelector("main section.active")?.id;
  const openChat = () => {
    click($("chat-toggle-btn"));
    assert.ok(chatOpen(), "the toggle opens the chat");
  };

  it("R4: a digit shortcut does nothing while any layer is open, the chat included", () => {
    openChat();
    key(document.body, "2");
    assert.strictEqual(activeSection(), "home", "the page behind the chat did not route");
    assert.strictEqual(window.location.hash, "");
    key($("chat-input"), "Escape");

    const layer = $("test-dialog");
    modal.pushLayer(layer);
    key(document.body, "2");
    assert.strictEqual(activeSection(), "home");
    modal.removeLayer(layer);

    // Control: with the stack empty the shortcut still routes.
    key(document.body, "2");
    assert.strictEqual(activeSection(), "about");
  });

  it("R4: isModalOpen asks the stack - the hand-kept selector list is gone", () => {
    const nav = source("navigation.js");
    assert.ok(!nav.includes("pdf-modal.active"));
    assert.match(nav, /function isModalOpen\(\) \{\s*return hasOpenLayer\(\);\s*\}/);
  });

  it("R5: the open chat is a layer - the page is inert, the toggle is not, Tab stays in the dialog", () => {
    openChat();
    assert.ok(modal.isTopLayer(widget()), ".chat-widget is the registered layer");
    assert.ok($("main-content").hasAttribute("inert"));
    assert.ok($("header").hasAttribute("inert"));
    assert.strictEqual($("chat-toggle-btn").closest("[inert]"), null, "the visible close control stays reachable");
    assert.ok(!$("route-announcer").hasAttribute("inert"));

    $("chat-send").focus();
    key($("chat-send"), "Tab");
    assert.strictEqual(document.activeElement, $("widget-new-chat-btn"), "Tab wraps inside #chat-dialog");

    key($("widget-new-chat-btn"), "Escape");
    assert.ok(!chatOpen());
    assert.ok(!document.body.classList.contains("chat-open"));
    assert.strictEqual(document.activeElement, $("chat-toggle-btn"), "Escape returns focus to the toggle");
    assert.ok(!$("main-content").hasAttribute("inert"), "closing removes the layer");
  });

  it("R5: closing from the toggle removes the layer too, and chat.js has no Escape/Tab handler of its own", () => {
    openChat();
    click($("chat-toggle-btn"));
    assert.ok(!chatOpen());
    assert.ok(!modal.hasOpenLayer());
    assert.ok(!source("chat.js").includes("handleFocusTrap"), "the chat's own trap is deleted");
  });

  it("R6: a dialog over the chat owns its clicks and its Escape; the chat stays open under it", () => {
    openChat();
    const dialog = $("test-dialog");
    modal.openModal(dialog);
    assert.ok(modal.isTopLayer(dialog));
    assert.ok(widget().closest("[inert]"), "the chat is behind the dialog");

    click($("test-dialog-field"));
    assert.ok(chatOpen(), "a click inside the dialog does not close the chat");

    key($("test-dialog-field"), "Escape");
    assert.ok(!dialog.classList.contains("active"), "one Escape closes the dialog");
    assert.ok(chatOpen(), "...and only the dialog");
    assert.ok(modal.isTopLayer(widget()), "the chat is the top layer again");
    assert.ok($("main-content").hasAttribute("inert"), "and the page is still behind it");

    // A click whose own handler has already closed the dialog it was in.
    modal.openModal(dialog);
    const closer = () => modal.closeModal(dialog, { restoreFocus: false });
    $("test-dialog-close").addEventListener("click", closer);
    click($("test-dialog-close"));
    assert.ok(chatOpen(), "a dialog's close button does not close the chat behind it");

    // Back on top, a click on the page outside the widget still closes it.
    click(document.body);
    assert.ok(!chatOpen());
    assert.ok(!modal.hasOpenLayer());
  });

  it("R8: a route change closes the chat and focuses the incoming section, on setActiveSection, back/forward, and deferred view transitions", () => {
    // Boot sync has not run yet; the first setActiveSection marks routeSyncedOnce.
    nav.setActiveSection("home");

    openChat();
    $("chat-input").focus();
    nav.setActiveSection("ai");
    assert.ok(!chatOpen());
    assert.ok(!document.body.classList.contains("chat-open"));
    assert.ok(!widget().contains(document.activeElement), "navigating focuses nothing in the chat");
    assert.strictEqual(document.activeElement, $("ai"), "direct navigation focuses the incoming section");

    openChat();
    $("chat-input").focus();
    nav.syncSectionWithHash("#home");
    assert.strictEqual(activeSection(), "home");
    assert.ok(!chatOpen());
    assert.ok(!document.body.classList.contains("chat-open"));
    assert.ok(!$("main-content").hasAttribute("inert"));
    assert.strictEqual(document.activeElement, $("home"), "hash sync focuses the incoming section");

    // View transition path: startViewTransition defers its callback, so the
    // chat stays open (and keeps focus) until the swap callback runs, then
    // closes and moves focus to the incoming section in the same synchronous step.
    openChat();
    $("chat-input").focus();
    let swapCallback = null;
    document.startViewTransition = (cb) => {
      swapCallback = cb;
      return { finished: Promise.resolve() };
    };
    try {
      nav.setActiveSection("about");
      assert.ok(chatOpen(), "chat remains open before the view-transition callback runs");
      assert.strictEqual(document.activeElement, $("chat-input"), "focus does not drop to <body> before the swap");
      swapCallback();
      assert.ok(!chatOpen(), "swap callback dismisses the chat");
      assert.strictEqual(document.activeElement, $("about"), "swap callback focuses the incoming section immediately");
    } finally {
      delete document.startViewTransition;
    }
  });

  it("R8: a layer without onNavigate survives a route change", () => {
    const dialog = $("test-dialog");
    modal.openModal(dialog);
    nav.setActiveSection("about");
    assert.ok(dialog.classList.contains("active"));
    modal.closeModal(dialog, { restoreFocus: false });
  });

  it("R9: the keyboard overlay is a layer - ? opens it, Tab wraps, Escape closes and restores focus", () => {
    const overlay = $("keyboard-overlay");
    $("page-btn").focus();
    key($("page-btn"), "?");
    assert.ok(overlay.classList.contains("active"));
    assert.ok(modal.isTopLayer(overlay));
    assert.ok($("main-content").closest("[inert]"), "the page is behind the overlay");
    assert.strictEqual(document.activeElement, $("close-overlay-btn"));

    $("overlay-link").focus();
    const tab = key($("overlay-link"), "Tab");
    assert.ok(tab.defaultPrevented);
    assert.strictEqual(document.activeElement, $("close-overlay-btn"), "Tab past the last control wraps");
    key($("close-overlay-btn"), "Tab", { shiftKey: true });
    assert.strictEqual(document.activeElement, $("overlay-link"), "Shift+Tab wraps back");

    key($("overlay-link"), "Escape");
    assert.ok(!overlay.classList.contains("active"));
    assert.ok(!modal.hasOpenLayer());
    assert.strictEqual(document.activeElement, $("page-btn"), "focus goes back where it was");

    // ? still toggles it both ways.
    key($("page-btn"), "?");
    assert.ok(overlay.classList.contains("active"));
    key($("close-overlay-btn"), "?");
    assert.ok(!overlay.classList.contains("active"));
    assert.ok(!modal.hasOpenLayer());
  });

  it("R10: Ctrl/Cmd+K does not open the palette over a layer, and still opens it otherwise", async () => {
    const { initPalette } = await import("../js/terminal/palette.js");
    const palette = initPalette({
      registry: { visible: () => [], get: () => null },
      run: () => {},
      panel: null,
      navigate: () => {},
    });
    const paletteOpen = () => document.body.classList.contains("cmd-palette-open");

    openChat();
    key(document.body, "k", { ctrlKey: true });
    assert.ok(!paletteOpen(), "not over the chat");
    key($("chat-input"), "Escape");

    const dialog = $("test-dialog");
    modal.openModal(dialog);
    key(document.body, "k", { metaKey: true });
    assert.ok(!paletteOpen(), "not over a modal dialog");
    modal.closeModal(dialog, { restoreFocus: false });

    key(document.body, "k", { ctrlKey: true });
    assert.ok(paletteOpen(), "opens with no layer open");
    palette.close();
  });

  // Last in the block: confirm-dialog.js builds its dialog once, into whichever
  // document is current at its first use.
  it("R7: Escape in a confirm over the drawer sidebar closes only the confirm", async () => {
    const { confirmAction } = await import("../js/confirm-dialog.js");
    Object.defineProperty(window, "innerWidth", { value: 500, configurable: true });
    const layout = $("ai-layout");

    click($("sidebar-open-btn"));
    assert.ok(!layout.classList.contains("sidebar-hidden"), "the drawer is open");

    const answer = confirmAction({ title: "Delete this chat?", body: "It cannot be undone." });
    const confirm = document.querySelector(".confirm-modal");
    assert.ok(modal.isTopLayer(confirm));

    key(document.activeElement, "Escape");
    assert.strictEqual(await answer, false, "Escape cancels the confirm");
    assert.ok(!confirm.classList.contains("active"));
    assert.ok(!layout.classList.contains("sidebar-hidden"), "the sidebar under it stays open");

    // With no layer open, the drawer's own Escape still works.
    key(document.body, "Escape");
    assert.ok(layout.classList.contains("sidebar-hidden"));
  });
});
