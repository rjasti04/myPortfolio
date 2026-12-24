import { describe, it, afterEach } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const INDEX_HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const STYLES_CSS = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

function setupDom({ compact = false, mobileSkills = false, seenHint = null, blockStorage = false } = {}) {
  const dom = new JSDOM(INDEX_HTML, { url: "https://rjasti.com/" });
  const { window } = dom;

  const listeners = new Set();
  const compactQuery = {
    matches: compact,
    media: "(max-width: 1150px)",
    addEventListener(_type, fn) {
      listeners.add(fn);
    },
    removeEventListener(_type, fn) {
      listeners.delete(fn);
    },
  };

  window.matchMedia = (query) => {
    if (query === "(max-width: 1150px)") return compactQuery;
    if (query === "(max-width: 640px)") {
      return { matches: mobileSkills, media: query, addEventListener() {}, removeEventListener() {} };
    }
    if (query === "(pointer: coarse) and (max-width: 768px)") {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    }
    return { matches: false, addEventListener() {}, removeEventListener() {} };
  };
  window.IntersectionObserver = class {
    observe() {}
    disconnect() {}
  };
  window.scrollTo = () => {};
  window.requestAnimationFrame = (cb) => {
    if (typeof cb === "function") cb();
    return 0;
  };
  window.cancelAnimationFrame = () => {};

  if (seenHint !== null) {
    window.localStorage.setItem("rj-mobile-hint-seen", seenHint);
  }

  let storageMock = window.localStorage;
  if (blockStorage) {
    storageMock = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("SecurityError");
      },
    };
    Object.defineProperty(window, "localStorage", { value: storageMock, configurable: true });
  }

  // Simulate `--mobile-bottom-nav: 1` from styles.css in JSDOM.
  window.document.documentElement.style.setProperty("--mobile-bottom-nav", "1");

  global.window = window;
  global.document = window.document;
  global.HTMLElement = window.HTMLElement;
  global.localStorage = storageMock;
  global.getComputedStyle = (...args) => window.getComputedStyle(...args);
  global.history = window.history;
  global.requestAnimationFrame = window.requestAnimationFrame;
  global.cancelAnimationFrame = window.cancelAnimationFrame;
  global.IntersectionObserver = window.IntersectionObserver;

  return { dom, window };
}

function cleanupGlobals() {
  for (const key of [
    "window",
    "document",
    "HTMLElement",
    "localStorage",
    "getComputedStyle",
    "history",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "IntersectionObserver",
  ]) {
    delete global[key];
  }
}

describe("Phase 1 UI/UX flows (R3, R6)", () => {
  let caseId = 0;

  afterEach(() => {
    cleanupGlobals();
  });

  it("keeps mobile bottom nav switched off in CSS, styles intact and no label rules", () => {
    assert.match(STYLES_CSS, /--mobile-bottom-nav:\s*0;/);
    assert.match(STYLES_CSS, /@media \(width <=1150px\)[\s\S]*?--mobile-bottom-nav-height:\s*0px;/);
    assert.match(STYLES_CSS, /@media \(width <=1150px\)\s*\{[\s\S]*?\.mobile-bottom-nav\s*\{[^}]*display:\s*flex;/);
    assert.doesNotMatch(STYLES_CSS, /\.mobile-bottom-nav-label\b/);
  });

  it("renders icon-only .mobile-bottom-nav links with accessible labels and no text description below icons (R3)", async () => {
    const { window } = setupDom({ compact: true });
    const doc = window.document;
    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    const nav = await import(`../js/navigation.js?case=${caseId++}`);
    nav.initNavigation();

    const links = [...doc.querySelectorAll(".mobile-bottom-nav a")];
    assert.equal(links.length, 8);
    assert.equal(doc.querySelectorAll(".mobile-bottom-nav-label").length, 0);
    for (const link of links) {
      const icon = link.querySelector("i.fas");
      assert.ok(icon, "expected Font Awesome icon inside mobile bottom nav link");
      assert.equal(icon.getAttribute("aria-hidden"), "true");
      assert.equal(link.textContent.trim(), "", "mobile bottom nav link must be icon-only with no text below icon");
      assert.ok(link.getAttribute("aria-label")?.trim(), "expected aria-label on icon-only mobile bottom nav link");
      assert.equal(link.title, link.getAttribute("aria-label"));
    }
  });

  it("adds #activity tab panel explainers (R6)", () => {
    const doc = new JSDOM(INDEX_HTML).window.document;
    const appIntro = doc.querySelector("#act-panel-app > .act-panel-intro");
    const sessionIntro = doc.querySelector("#act-panel-session > .act-panel-intro");
    assert.ok(appIntro, "expected .act-panel-intro at top of #act-panel-app");
    assert.match(appIntro.textContent, /aggregate/i);
    assert.ok(sessionIntro, "expected .act-panel-intro at top of #act-panel-session");
    assert.match(sessionIntro.textContent, /Browser.*FastAPI.*Kafka.*PostgreSQL/);
  });

  it("renders #home Ask my AI CTA as an icon-only .home-social.nav-cta without .home-social-label", () => {
    const doc = new JSDOM(INDEX_HTML).window.document;
    const aiLink = doc.querySelector('#home .home-socials a[href="#ai"]');
    assert.ok(aiLink, 'expected #home .home-socials a[href="#ai"]');
    assert.equal(aiLink.classList.contains("home-social"), true);
    assert.equal(aiLink.classList.contains("nav-cta"), true);
    assert.equal(aiLink.classList.contains("home-social--labeled"), false);
    assert.equal(aiLink.querySelector(".home-social-label"), null);
    assert.equal(aiLink.textContent.trim(), "");
    assert.equal(aiLink.getAttribute("aria-label"), "Ask my AI");
    assert.equal(aiLink.getAttribute("title"), "Ask my AI");
    const icon = aiLink.querySelector("i.fas.fa-robot");
    assert.ok(icon, "expected fa-robot icon inside #home Ask my AI CTA");
    assert.equal(icon.getAttribute("aria-hidden"), "true");
  });

  it("routes section bridges in sequence and keeps #home free of injected vertical blocks (R3)", async () => {
    const { window } = setupDom({ compact: false });
    const doc = window.document;

    assert.equal(doc.querySelector("#home .section-next-bridge"), null, "#home must not have a footer bridge");
    assert.equal(doc.querySelector("#home .mobile-wayfinding-hint"), null);

    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    const nav = await import(`../js/navigation.js?case=${caseId++}`);
    nav.initNavigation();

    const expectedChain = [
      ["about", "resume"],
      ["resume", "hobbies"],
      ["hobbies", "apps"],
      ["apps", "activity"],
      ["activity", "contact"],
    ];

    for (const [fromId, toId] of expectedChain) {
      const bridgeLink = doc.querySelector(`#${fromId} .section-next-bridge a[data-target="${toId}"]`);
      assert.ok(bridgeLink, `expected bridge from #${fromId} to #${toId}`);
      bridgeLink.click();
      assert.ok(doc.getElementById(toId).classList.contains("active"), `expected #${toId} to activate`);
      assert.equal(window.location.hash, `#${toId}`);
      const bottomActive = doc.querySelector(`.mobile-bottom-nav a[data-target="${toId}"]`);
      assert.ok(bottomActive.classList.contains("active"));
      assert.equal(bottomActive.getAttribute("aria-current"), "page");
    }
  });

  it("shows mobile wayfinding hint on first compact visit and dismisses on button or navigation (R3)", async () => {
    const { window } = setupDom({ compact: true });
    const doc = window.document;
    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    const nav = await import(`../js/navigation.js?case=${caseId++}`);
    nav.initNavigation();

    const hint = doc.querySelector(".mobile-wayfinding-hint");
    assert.ok(hint, "expected .mobile-wayfinding-hint on first compact visit");
    assert.equal(hint.closest("#home"), null, "hint must live outside #home");
    doc.querySelector(".mobile-wayfinding-hint-dismiss").click();
    assert.equal(doc.querySelector(".mobile-wayfinding-hint"), null);
    assert.equal(window.localStorage.getItem("rj-mobile-hint-seen"), "1");

    cleanupGlobals();

    // Subsequent visit skips the hint when persisted.
    const second = setupDom({ compact: true, seenHint: "1" });
    await import("../js/app-logic.js");
    second.window.AppLogic = globalThis.AppLogic;
    const nav2 = await import(`../js/navigation.js?case=${caseId++}`);
    nav2.initNavigation();
    assert.equal(second.window.document.querySelector(".mobile-wayfinding-hint"), null);

    cleanupGlobals();

    // First section switch also dismisses the hint.
    const third = setupDom({ compact: true });
    await import("../js/app-logic.js");
    third.window.AppLogic = globalThis.AppLogic;
    const nav3 = await import(`../js/navigation.js?case=${caseId++}`);
    nav3.initNavigation();
    assert.ok(third.window.document.querySelector(".mobile-wayfinding-hint"));
    third.window.document.querySelector('#about .section-next-bridge a[data-target="resume"]').click();
    assert.equal(third.window.document.querySelector(".mobile-wayfinding-hint"), null);
    assert.equal(third.window.localStorage.getItem("rj-mobile-hint-seen"), "1");
  });

  // Weekly audit 20261122-U6: the hint read its own copy of the breakpoint,
  // and every navigation start stacked another anonymous change listener.
  it("keeps one compact-viewport listener for the hint however often navigation starts", async () => {
    const { window } = setupDom({ compact: true });
    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    const { compactViewport } = await import("../js/config.js");
    const live = [];
    const add = compactViewport.addEventListener;
    const remove = compactViewport.removeEventListener;
    compactViewport.addEventListener = (type, fn) => {
      if (type === "change") live.push(fn);
    };
    compactViewport.removeEventListener = (type, fn) => {
      const i = live.indexOf(fn);
      if (type === "change" && i !== -1) live.splice(i, 1);
    };
    try {
      const nav = await import(`../js/navigation.js?case=${caseId++}`);
      nav.initNavigation();
      nav.initNavigation();
      const hintListeners = live.filter((fn) => String(fn).includes("renderMobileWayfindingHint"));
      assert.equal(hintListeners.length, 1);
    } finally {
      compactViewport.addEventListener = add;
      compactViewport.removeEventListener = remove;
    }
    const source = (await import("node:fs")).readFileSync(new URL("../js/navigation.js", import.meta.url), "utf8");
    assert.equal(source.includes('"(max-width: 1150px)"'), false, "the breakpoint lives in config.js only");
  });

  it("handles blocked localStorage gracefully for the mobile wayfinding hint", async () => {
    const { window } = setupDom({ compact: true, blockStorage: true });
    const doc = window.document;
    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    const nav = await import(`../js/navigation.js?case=${caseId++}`);

    assert.doesNotThrow(() => nav.initNavigation());
    const dismissBtn = doc.querySelector(".mobile-wayfinding-hint-dismiss");
    assert.ok(dismissBtn, "hint renders even when localStorage throws");
    assert.doesNotThrow(() => dismissBtn.click());
    assert.equal(doc.querySelector(".mobile-wayfinding-hint"), null);
  });
});

describe("Phase 3a Chat UI/UX flows (R7, A11Y-7)", () => {
  const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const originalFetch = globalThis.fetch;
  const originalEvent = globalThis.Event;
  const originalKeyboardEvent = globalThis.KeyboardEvent;

  afterEach(() => {
    if (originalNavigatorDesc) {
      Object.defineProperty(globalThis, "navigator", originalNavigatorDesc);
    }
    globalThis.fetch = originalFetch;
    globalThis.Event = originalEvent;
    globalThis.KeyboardEvent = originalKeyboardEvent;
    cleanupGlobals();
  });

  function sseBody(frames) {
    const encoder = new TextEncoder();
    const chunks = frames.map((frame) => encoder.encode(`${frame}\n`));
    return {
      getReader() {
        let i = 0;
        return {
          read: async () =>
            i < chunks.length ? { value: chunks[i++], done: false } : { value: undefined, done: true },
          cancel: async () => {},
          releaseLock() {},
        };
      },
    };
  }

  function setupChatDom({ onLine = true, seedSessions = null } = {}) {
    const { dom, window } = setupDom({ compact: false });
    window.Element.prototype.scrollTo = () => {};
    window.Element.prototype.scrollIntoView = () => {};
    global.Event = window.Event;
    global.KeyboardEvent = window.KeyboardEvent;

    let onlineState = onLine;
    Object.defineProperty(window.navigator, "onLine", {
      get: () => onlineState,
      configurable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: window.navigator,
      configurable: true,
      writable: true,
    });

    if (seedSessions !== null) {
      window.localStorage.setItem("rj_chat_sessions", JSON.stringify(seedSessions));
    }

    const fetchCalls = [];
    global.fetch = async (url, options = {}) => {
      const target = String(url);
      fetchCalls.push({ url: target, method: options.method || "GET", body: options.body || null });
      if (target.includes("/chat/stream")) {
        return {
          ok: true,
          status: 200,
          body: sseBody(['data: {"type":"delta","text":"Hello from Rajeev AI"}', "data: [DONE]"]),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    return {
      dom,
      window,
      doc: window.document,
      fetchCalls,
      setOnline: (val) => {
        onlineState = val;
      },
    };
  }

  it("shows #chat-widget-starters on empty thread, hides after message/append, and submits clicked chip", async () => {
    assert.doesNotMatch(STYLES_CSS, /\.chat-widget-starter-chip\s*\{[^}]*--glass-sheen/);
    assert.match(STYLES_CSS, /\.chat-widget-starter-chip\s*\{[^}]*min-height:\s*var\(--min-touch-target\)/);

    const { doc, fetchCalls } = setupChatDom();
    const { initChat } = await import("../js/chat.js");
    initChat();

    const starters = doc.getElementById("chat-widget-starters");
    const chatMessages = doc.getElementById("chat-messages");
    const chatForm = doc.getElementById("chat-form");
    const chatInput = doc.getElementById("chat-input");
    const firstChip = starters?.querySelector(".chat-widget-starter-chip");

    assert.ok(starters, "expected #chat-widget-starters");
    assert.equal(starters.hidden, false, "starters must be visible on an empty thread");
    assert.equal(
      chatMessages.querySelector(".chat-widget-starter-chip"),
      null,
      "chips must stay outside #chat-messages",
    );
    assert.ok(firstChip, "expected at least one starter chip");

    let submitEvents = 0;
    let submittedInputValue = null;
    chatForm.addEventListener(
      "submit",
      () => {
        submitEvents += 1;
        submittedInputValue = chatInput.value;
      },
      true,
    );

    const expectedPrompt = firstChip.getAttribute("data-prompt");
    firstChip.click();
    assert.equal(submitEvents, 1, "clicking a starter chip must submit the widget form");
    assert.equal(submittedInputValue, expectedPrompt, "chip click must populate #chat-input before submit");

    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(starters.hidden, true, "starters must hide once a message is appended");
    assert.ok(
      fetchCalls.some((c) => c.url.includes("/chat/stream") && String(c.body).includes(expectedPrompt)),
      "expected /chat/stream request with starter prompt",
    );

    // Starting a new empty chat reveals starters again; reopening saved thread hides them.
    doc.getElementById("widget-new-chat-btn").click();
    assert.equal(starters.hidden, false, "starters must reappear on a new empty thread");

    const savedRow = [...doc.querySelectorAll("#ai-sidebar-history .history-item-open")].find((btn) =>
      btn.textContent.includes("What does Rajeev"),
    );
    assert.ok(savedRow, "expected saved session button in sidebar");
    savedRow.click();
    assert.equal(starters.hidden, true, "starters must hide when opening a thread with messages");
  });

  it("closes widget and navigates to #ai when #widget-expand-ai-btn is clicked", async () => {
    const { window, doc } = setupChatDom();
    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    const nav = await import("../js/navigation.js");
    nav.initNavigation();

    const { initChat } = await import("../js/chat.js");
    initChat();

    const toggleBtn = doc.getElementById("chat-toggle-btn");
    const dialog = doc.getElementById("chat-dialog");
    const expandBtn = doc.getElementById("widget-expand-ai-btn");
    const aiSection = doc.getElementById("ai");
    const aiInput = doc.getElementById("ai-page-input");

    assert.ok(expandBtn, "expected #widget-expand-ai-btn");
    assert.equal(expandBtn.querySelector("i")?.getAttribute("aria-hidden"), "true");

    toggleBtn.click();
    assert.equal(dialog.classList.contains("hidden"), false);
    assert.equal(doc.body.classList.contains("chat-open"), true);

    expandBtn.click();
    assert.equal(dialog.classList.contains("hidden"), true);
    assert.equal(dialog.getAttribute("aria-hidden"), "true");
    assert.equal(doc.body.classList.contains("chat-open"), false);
    assert.equal(aiSection.classList.contains("active"), true);
    assert.equal(window.location.hash, "#ai");
    assert.equal(doc.activeElement, aiInput);
  });

  it("syncs #ai-topbar-status with #chat-status across online, offline, and unavailable states", async () => {
    const { window, doc, setOnline } = setupChatDom({ onLine: true });
    const { initChat } = await import("../js/chat.js");
    initChat();

    const chatStatus = doc.getElementById("chat-status");
    const topbarStatus = doc.getElementById("ai-topbar-status");
    assert.ok(topbarStatus, "expected #ai-topbar-status");
    assert.equal(chatStatus.dataset.state, "online");
    assert.equal(topbarStatus.dataset.state, "online");
    assert.equal(topbarStatus.textContent, "Online");

    setOnline(false);
    window.dispatchEvent(new window.Event("offline"));
    assert.equal(chatStatus.dataset.state, "offline");
    assert.equal(topbarStatus.dataset.state, "offline");
    assert.equal(topbarStatus.textContent, "Offline");

    setOnline(true);
    window.dispatchEvent(new window.Event("online"));
    assert.equal(chatStatus.dataset.state, "online");
    assert.equal(topbarStatus.dataset.state, "online");
    assert.equal(topbarStatus.textContent, "Online");

    cleanupGlobals();
    const unavailEnv = setupChatDom({ onLine: true });
    initChat({ apiConfigured: () => false });
    const unavailChatStatus = unavailEnv.doc.getElementById("chat-status");
    const unavailTopbarStatus = unavailEnv.doc.getElementById("ai-topbar-status");
    assert.equal(unavailChatStatus.dataset.state, "unavailable");
    assert.equal(unavailTopbarStatus.dataset.state, "unavailable");
    assert.equal(unavailTopbarStatus.textContent, "Unavailable");
  });

  it("supports ArrowDown, ArrowUp, Home, End, and Escape keyboard navigation on .session-dropdown-menu (A11Y-7)", async () => {
    const { window, doc } = setupChatDom({
      seedSessions: [
        {
          id: "sess-1",
          conversationId: "conv-1",
          title: "Architecture chat",
          messages: [{ text: "Hi", sender: "user" }],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
    });
    const { initChat } = await import("../js/chat.js");
    initChat();

    const menuBtn = doc.querySelector("#ai-sidebar-history .session-menu-btn");
    const dropdown = doc.querySelector("#ai-sidebar-history .session-dropdown-menu");
    assert.ok(menuBtn && dropdown, "expected session menu button and dropdown");

    const items = [...dropdown.querySelectorAll('[role="menuitem"]')];
    assert.ok(items.length >= 2, "expected Rename and Delete menu items");

    menuBtn.click();
    assert.equal(dropdown.classList.contains("hidden"), false);
    assert.equal(menuBtn.getAttribute("aria-expanded"), "true");
    assert.equal(doc.activeElement, items[0]);

    const key = (k) => {
      const evt = new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
      doc.activeElement.dispatchEvent(evt);
      return evt;
    };

    const down1 = key("ArrowDown");
    assert.equal(down1.defaultPrevented, true);
    assert.equal(doc.activeElement, items[1]);

    const downWrap = key("ArrowDown");
    assert.equal(downWrap.defaultPrevented, true);
    assert.equal(doc.activeElement, items[0]);

    const upWrap = key("ArrowUp");
    assert.equal(upWrap.defaultPrevented, true);
    assert.equal(doc.activeElement, items[items.length - 1]);

    const homeEvt = key("Home");
    assert.equal(homeEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, items[0]);

    const endEvt = key("End");
    assert.equal(endEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, items[items.length - 1]);

    key("Escape");
    assert.equal(dropdown.classList.contains("hidden"), true);
    assert.equal(menuBtn.getAttribute("aria-expanded"), "false");
    assert.equal(doc.activeElement, menuBtn);
  });

  it("shows local session thumbs feedback inside .msg-actions without body additions or fetch calls", async () => {
    const { doc, fetchCalls } = setupChatDom({
      seedSessions: [
        {
          id: "sess-2",
          conversationId: "conv-2",
          title: "Feedback chat",
          messages: [
            { text: "Explain Kafka", sender: "user" },
            { text: "Kafka is an event streaming platform.", sender: "bot" },
          ],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
    });
    const { initChat } = await import("../js/chat.js");
    initChat();

    const actions = doc.querySelector("#ai-page-messages .chat-message.bot .msg-actions");
    assert.ok(actions, "expected .msg-actions on bot message");

    const thumbUp = actions.querySelector(".msg-thumb-up");
    const thumbDown = actions.querySelector(".msg-thumb-down");
    const feedbackNote = actions.querySelector(".msg-feedback-note");
    const announcer = doc.getElementById("route-announcer");

    assert.ok(
      thumbUp && thumbDown && feedbackNote,
      "expected thumb buttons and .msg-feedback-note inside .msg-actions",
    );
    // One announcement channel: the shared announcer, not a second live region (20261122-U5).
    assert.equal(feedbackNote.hasAttribute("role"), false);
    assert.equal(feedbackNote.hasAttribute("aria-live"), false);
    assert.equal(feedbackNote.hidden, true);
    assert.equal(thumbUp.getAttribute("aria-pressed"), "false");
    assert.equal(thumbDown.getAttribute("aria-pressed"), "false");

    const bodyChildrenBefore = doc.body.children.length;
    const fetchCountBefore = fetchCalls.length;

    thumbUp.click();
    assert.equal(thumbUp.getAttribute("aria-pressed"), "true");
    assert.equal(thumbDown.getAttribute("aria-pressed"), "false");
    assert.equal(feedbackNote.hidden, false);
    assert.equal(feedbackNote.textContent, "Feedback noted for this session.");
    assert.equal(announcer.textContent, "Feedback noted for this session.");

    thumbDown.click();
    assert.equal(thumbUp.getAttribute("aria-pressed"), "false");
    assert.equal(thumbDown.getAttribute("aria-pressed"), "true");
    assert.equal(feedbackNote.hidden, false);
    assert.equal(feedbackNote.textContent, "Feedback noted for this session.");

    thumbDown.click();
    assert.equal(thumbUp.getAttribute("aria-pressed"), "false");
    assert.equal(thumbDown.getAttribute("aria-pressed"), "false");
    assert.equal(feedbackNote.hidden, true);
    assert.equal(feedbackNote.textContent, "");
    assert.equal(announcer.textContent, "Feedback cleared.");

    assert.equal(
      doc.body.children.length,
      bodyChildrenBefore,
      "must never append feedback toast/nodes to document.body",
    );
    assert.equal(fetchCalls.length, fetchCountBefore, "thumbs feedback must make zero network requests");
  });

  it("keeps #widget-expand-ai-btn focus across async View Transitions and hides mobile hint behind chat (review fixes)", async () => {
    const { window, doc } = setupChatDom();
    await import("../js/app-logic.js");
    window.AppLogic = globalThis.AppLogic;
    doc.startViewTransition = (cb) => {
      const done = Promise.resolve().then(() => cb());
      return { finished: done, ready: done, updateCallbackDone: done };
    };
    const nav = await import("../js/navigation.js");
    nav.initNavigation();

    const { initChat } = await import("../js/chat.js");
    initChat();

    doc.getElementById("chat-toggle-btn").click();
    assert.equal(doc.body.classList.contains("chat-open"), true);

    doc.getElementById("widget-expand-ai-btn").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(doc.getElementById("ai").classList.contains("active"), true);
    assert.equal(doc.activeElement, doc.getElementById("ai-page-input"));

    assert.match(STYLES_CSS, /body\.chat-open\s+\.mobile-wayfinding-hint/);
    assert.match(STYLES_CSS, /body\.cmd-palette-open\s+\.mobile-bottom-nav/);
  });
});

describe("Phase 3b Customizer & High Contrast (R8, A11Y-6)", () => {
  const ADMIN_HTML = readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  const HUNTER_HTML = readFileSync(new URL("../hunter.html", import.meta.url), "utf8");
  const MANAGED_GLOBALS = [
    "window",
    "document",
    "HTMLElement",
    "Element",
    "Event",
    "KeyboardEvent",
    "MutationObserver",
    "localStorage",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ];
  const originalDescriptors = Object.fromEntries(
    MANAGED_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const openDoms = [];
  let phase3bId = 0;

  afterEach(() => {
    while (openDoms.length) {
      openDoms.pop().window.close();
    }
    for (const key of MANAGED_GLOBALS) {
      const desc = originalDescriptors[key];
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete globalThis[key];
      }
    }
  });

  function settle() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function createMatchMedia({ dark = false, highContrast = false } = {}) {
    return (query) => {
      const q = String(query || "");
      let matches = false;
      if (q.includes("prefers-contrast")) {
        matches = highContrast;
      } else if (q.includes("prefers-color-scheme: dark")) {
        matches = dark;
      }
      return {
        matches,
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      };
    };
  }

  function setupCustomizerEnv({ dark = false, highContrast = false, savedPalette = null, defaultPalette = null } = {}) {
    const dom = new JSDOM(INDEX_HTML, { url: "https://rjasti.com/" });
    openDoms.push(dom);
    const { window } = dom;
    if (dark) {
      window.document.body.classList.add("dark-theme");
    }
    if (savedPalette !== null) {
      window.localStorage.setItem("rj_theme_palette", JSON.stringify(savedPalette));
    }
    if (defaultPalette !== null) {
      window.localStorage.setItem("rj_theme_default", JSON.stringify(defaultPalette));
    }
    window.matchMedia = createMatchMedia({ dark, highContrast });
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);

    globalThis.window = window;
    globalThis.document = window.document;
    globalThis.HTMLElement = window.HTMLElement;
    globalThis.Element = window.Element;
    globalThis.Event = window.Event;
    globalThis.KeyboardEvent = window.KeyboardEvent;
    globalThis.MutationObserver = window.MutationObserver;
    globalThis.localStorage = window.localStorage;
    globalThis.getComputedStyle = window.getComputedStyle;
    globalThis.matchMedia = window.matchMedia;
    globalThis.requestAnimationFrame = window.requestAnimationFrame;
    globalThis.cancelAnimationFrame = window.cancelAnimationFrame;

    return { dom, window, doc: window.document };
  }

  it("keeps #theme-preview-badge, #color-contrast-status, and #theme-customizer-undo in parity across index, admin, and hunter headers", () => {
    const pages = [
      ["index.html", INDEX_HTML],
      ["admin.html", ADMIN_HTML],
      ["hunter.html", HUNTER_HTML],
    ];

    for (const [name, html] of pages) {
      const doc = new JSDOM(html).window.document;
      const headerText = doc.querySelector("#theme-customizer-menu .dropdown-panel-header-text");
      const subtitle = headerText?.querySelector(".customizer-description.dropdown-panel-subtitle");
      const badge = doc.getElementById("theme-preview-badge");
      assert.ok(headerText && subtitle && badge, `${name}: expected header text, subtitle, and preview badge`);
      assert.equal(subtitle.nextElementSibling, badge, `${name}: preview badge must immediately follow subtitle`);
      assert.equal(badge.getAttribute("role"), "status");
      assert.equal(badge.hidden, true);

      const popover = doc.getElementById("theme-color-popover");
      const contrast = doc.getElementById("color-contrast-status");
      const swatches = doc.getElementById("color-popover-swatches");
      assert.ok(popover && contrast && swatches, `${name}: expected popover contrast status before swatches`);
      assert.equal(contrast.nextElementSibling, swatches, `${name}: contrast status must precede swatches`);
      assert.equal(contrast.getAttribute("role"), "status");
      assert.equal(contrast.getAttribute("aria-live"), "polite");

      const undoBtn = doc.getElementById("theme-customizer-undo");
      const resetBtn = doc.getElementById("theme-customizer-reset");
      assert.ok(undoBtn && resetBtn, `${name}: expected undo button inside .customizer-actions`);
      assert.ok(undoBtn.closest(".customizer-actions"), `${name}: undo button must sit in .customizer-actions`);
      assert.equal(undoBtn.nextElementSibling, resetBtn, `${name}: undo button must precede reset`);
      assert.equal(undoBtn.disabled, true);
      assert.match(undoBtn.getAttribute("aria-label") || "", /^Undo\b/);
      assert.equal(undoBtn.querySelector("span")?.textContent.trim(), "Undo");
      const icon = undoBtn.querySelector("i.fas.fa-rotate-left");
      assert.ok(icon, `${name}: expected fa-rotate-left icon on undo button`);
      assert.equal(icon.getAttribute("aria-hidden"), "true");
    }

    assert.match(STYLES_CSS, /\.customizer-preview-badge\b/);
    assert.match(STYLES_CSS, /\.customizer-undo\b[\s\S]*min-width:\s*var\(--min-touch-target\)/);
    assert.match(STYLES_CSS, /\.customizer-undo\b[\s\S]*min-height:\s*var\(--min-touch-target\)/);
    assert.match(STYLES_CSS, /\.color-contrast-status\[data-contrast=['"]pass['"]\][\s\S]*var\(--color-success\)/);
    assert.match(STYLES_CSS, /\.color-contrast-status\[data-contrast=['"]warn['"]\][\s\S]*var\(--color-warning\)/);
  });

  it("shows #theme-preview-badge on unsaved edits, supports multi-step #theme-customizer-undo, and clears on Apply/Reset/Cancel", async () => {
    const { window, doc } = setupCustomizerEnv();
    const { initThemeCustomizer } = await import(`../js/theme-customizer.js?phase3b=${++phase3bId}`);
    initThemeCustomizer();

    const dropdown = doc.getElementById("theme-customizer-dropdown");
    const badge = doc.getElementById("theme-preview-badge");
    const undoBtn = doc.getElementById("theme-customizer-undo");
    const applyBtn = doc.getElementById("theme-customizer-apply");
    const resetBtn = doc.getElementById("theme-customizer-reset");
    const primaryChip = doc.getElementById("color-primary");
    const hexInput = doc.getElementById("color-popover-hex");
    const matrixBtn = doc.querySelector('[data-preset="matrix"]');

    assert.equal(badge.hidden, true);
    assert.equal(undoBtn.disabled, true);

    dropdown.classList.add("is-open");
    await settle();
    assert.equal(badge.hidden, true);
    assert.equal(undoBtn.disabled, true);
    const baselinePrimary = primaryChip.dataset.colorValue;

    // Step 1: apply Matrix preset (preview only)
    matrixBtn.click();
    const matrixPrimary = primaryChip.dataset.colorValue;
    assert.notEqual(matrixPrimary, baselinePrimary);
    assert.equal(badge.hidden, false);
    assert.equal(undoBtn.disabled, false);

    // Step 2: open popover and type a custom hex
    primaryChip.click();
    hexInput.value = "#1d4ed8";
    hexInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(primaryChip.dataset.colorValue, "#1D4ED8");
    assert.equal(badge.hidden, false);

    // Undo step 2 -> returns to Matrix colors
    undoBtn.click();
    assert.equal(primaryChip.dataset.colorValue, matrixPrimary);
    assert.equal(hexInput.value, matrixPrimary);
    assert.equal(badge.hidden, false);
    assert.equal(undoBtn.disabled, false);

    // Undo step 1 -> returns to baseline and hides badge / disables Undo
    undoBtn.click();
    assert.equal(primaryChip.dataset.colorValue, baselinePrimary);
    assert.equal(badge.hidden, true);
    assert.equal(undoBtn.disabled, true);

    // Edit again and Apply -> hides badge, disables Undo, persists palette
    matrixBtn.click();
    assert.equal(badge.hidden, false);
    applyBtn.click();
    await settle();
    assert.equal(badge.hidden, true);
    assert.equal(undoBtn.disabled, true);
    assert.ok(window.localStorage.getItem("rj_theme_palette"));

    // Reopen and Reset -> clears storage, hides badge, clears undo; reopening shows default colors
    dropdown.classList.add("is-open");
    await settle();
    resetBtn.click();
    await settle();
    assert.equal(badge.hidden, true);
    assert.equal(undoBtn.disabled, true);
    assert.equal(window.localStorage.getItem("rj_theme_palette"), null);

    // Reopen, verify default restored, edit, and Cancel / close without Apply -> rolls back preview and hides badge
    dropdown.classList.add("is-open");
    await settle();
    assert.equal(primaryChip.dataset.colorValue, baselinePrimary);
    matrixBtn.click();
    assert.equal(badge.hidden, false);
    assert.equal(undoBtn.disabled, false);
    dropdown.classList.remove("is-open");
    await settle();
    assert.equal(doc.body.style.getPropertyValue("--accent-fill"), "");
    assert.equal(badge.hidden, true);
    assert.equal(undoBtn.disabled, true);

    dropdown.classList.add("is-open");
    await settle();
    assert.equal(primaryChip.dataset.colorValue, baselinePrimary);
    assert.equal(badge.hidden, true);
    assert.equal(undoBtn.disabled, true);
  });

  it("updates #color-contrast-status live on popover input and light/dark mode switch", async () => {
    const { window, doc } = setupCustomizerEnv({ dark: false });
    const { initThemeCustomizer } = await import(`../js/theme-customizer.js?phase3b=${++phase3bId}`);
    initThemeCustomizer();

    const dropdown = doc.getElementById("theme-customizer-dropdown");
    const primaryChip = doc.getElementById("color-primary");
    const hexInput = doc.getElementById("color-popover-hex");
    const status = doc.getElementById("color-contrast-status");

    dropdown.classList.add("is-open");
    await settle();
    primaryChip.click();

    assert.equal(status.dataset.contrast, "pass");
    assert.match(status.textContent, /AA text/i);

    hexInput.value = "#f5f5f5";
    hexInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(status.dataset.contrast, "warn");
    assert.match(status.textContent, /Low contrast.*< 4\.5:1/i);

    hexInput.value = "#1d4ed8";
    hexInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(status.dataset.contrast, "pass");
    assert.match(status.textContent, /AA text.*Pass/i);

    // Switching to dark mode while #f5f5f5 is selected recalculates against dark background
    hexInput.value = "#f5f5f5";
    hexInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(status.dataset.contrast, "warn");

    doc.body.classList.add("dark-theme");
    await settle();
    assert.equal(status.dataset.contrast, "pass");
  });

  it("omits and removes inline --accent-text while keeping --accent-fill when prefers-contrast is high/more (A11Y-6)", async () => {
    setupCustomizerEnv({ highContrast: true });
    const paletteMod = await import("../js/theme-palette.js");
    const derivedPalette = paletteMod.getDerivedPalette("#1D4ED8", "#059669", "#7C3AED");

    // 1. theme-bootstrap.js with saved rj_theme_palette
    const savedEnv = setupCustomizerEnv({
      highContrast: true,
      savedPalette: derivedPalette,
    });
    savedEnv.doc.body.style.setProperty("--accent-text", "#123456");
    await import(`../js/theme-bootstrap.js?phase3b=${++phase3bId}`);
    assert.equal(savedEnv.doc.body.style.getPropertyValue("--accent-text"), "");
    assert.notEqual(savedEnv.doc.body.style.getPropertyValue("--accent-fill"), "");

    // 2. theme-bootstrap.js with rj_theme_default
    const defaultEnv = setupCustomizerEnv({
      highContrast: true,
      defaultPalette: {
        mode: "light",
        raw: { primary: "#1D4ED8", secondary: "#059669", accent: "#7C3AED" },
        palette: derivedPalette,
        updated_at: null,
      },
    });
    defaultEnv.doc.body.style.setProperty("--accent-text", "#654321");
    await import(`../js/theme-bootstrap.js?phase3b=${++phase3bId}`);
    assert.equal(defaultEnv.doc.body.style.getPropertyValue("--accent-text"), "");
    assert.notEqual(defaultEnv.doc.body.style.getPropertyValue("--accent-fill"), "");

    // 3. theme-customizer.js reapplyCustomTheme + preview/Apply under high contrast
    const customizerEnv = setupCustomizerEnv({
      highContrast: true,
      savedPalette: derivedPalette,
    });
    customizerEnv.doc.body.style.setProperty("--accent-text", "#123456");
    const mod = await import(`../js/theme-customizer.js?phase3b=${++phase3bId}`);
    mod.initThemeCustomizer();
    (await import("../js/theme-palette.js")).reapplyCustomTheme(false);
    assert.equal(customizerEnv.doc.body.style.getPropertyValue("--accent-text"), "");
    assert.notEqual(customizerEnv.doc.body.style.getPropertyValue("--accent-fill"), "");

    customizerEnv.doc.body.style.setProperty("--accent-text", "#123456");
    customizerEnv.doc.getElementById("theme-customizer-dropdown").classList.add("is-open");
    await settle();
    customizerEnv.doc.querySelector('[data-preset="matrix"]').click();
    assert.equal(customizerEnv.doc.body.style.getPropertyValue("--accent-text"), "");
    assert.notEqual(customizerEnv.doc.body.style.getPropertyValue("--accent-fill"), "");

    customizerEnv.doc.body.style.setProperty("--accent-text", "#123456");
    customizerEnv.doc.getElementById("theme-customizer-apply").click();
    await settle();
    assert.equal(customizerEnv.doc.body.style.getPropertyValue("--accent-text"), "");
    assert.notEqual(customizerEnv.doc.body.style.getPropertyValue("--accent-fill"), "");

    // 4. Control: without prefers-contrast, both theme-bootstrap.js and theme-customizer.js apply --accent-text inline
    const standardBootstrapEnv = setupCustomizerEnv({
      highContrast: false,
      savedPalette: derivedPalette,
    });
    await import(`../js/theme-bootstrap.js?phase3b=${++phase3bId}`);
    assert.notEqual(standardBootstrapEnv.doc.body.style.getPropertyValue("--accent-text"), "");

    const standardEnv = setupCustomizerEnv({
      highContrast: false,
      savedPalette: derivedPalette,
    });
    const modStandard = await import(`../js/theme-customizer.js?phase3b=${++phase3bId}`);
    modStandard.initThemeCustomizer();
    (await import("../js/theme-palette.js")).reapplyCustomTheme(false);
    assert.notEqual(standardEnv.doc.body.style.getPropertyValue("--accent-text"), "");
  });
});

describe("Phase 4b Staff & Hunter (R10)", () => {
  const ADMIN_HTML = readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  const HUNTER_HTML = readFileSync(new URL("../hunter.html", import.meta.url), "utf8");
  const MANAGED_GLOBALS = [
    "window",
    "document",
    "HTMLElement",
    "Element",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "AbortController",
    "localStorage",
    "sessionStorage",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "fetch",
  ];
  const originalDescriptors = Object.fromEntries(
    MANAGED_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const openDoms = [];
  let phase4bId = 0;

  afterEach(() => {
    while (openDoms.length) {
      openDoms.pop().window.close();
    }
    for (const key of MANAGED_GLOBALS) {
      const desc = originalDescriptors[key];
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete globalThis[key];
      }
    }
  });

  it('uses "Staff navigation" subtitle on both admin.html and hunter.html while keeping #header parity', () => {
    const adminDoc = new JSDOM(ADMIN_HTML).window.document;
    const hunterDoc = new JSDOM(HUNTER_HTML).window.document;
    assert.strictEqual(adminDoc.querySelector(".nav-menu-subtitle")?.textContent.trim(), "Staff navigation");
    assert.strictEqual(hunterDoc.querySelector(".nav-menu-subtitle")?.textContent.trim(), "Staff navigation");

    const squash = (node) =>
      node.outerHTML
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/ class="active"| aria-current="page"/g, "")
        // admin.html links the React Admin, /admin/; hunter.html, removed in its own PR, still says /admin.
        .replace(/ href="\/admin\/"/g, ' href="/admin"')
        .replace(/\s+/g, " ")
        .trim();
    assert.strictEqual(squash(hunterDoc.getElementById("header")), squash(adminDoc.getElementById("header")));
  });

  it("supports KPI quick-filter toggling, aria-pressed sync, and .hunter-kbd-hint on Hunter Home", async () => {
    const dom = new JSDOM(HUNTER_HTML, { url: "https://rjasti.com/hunter.html", pretendToBeVisual: true });
    openDoms.push(dom);
    const { window } = dom;
    const doc = window.document;

    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.scrollTo = () => {};
    window.localStorage.setItem("rj_access_token", "staff-token");

    for (const key of [
      "window",
      "document",
      "HTMLElement",
      "Element",
      "Event",
      "MouseEvent",
      "KeyboardEvent",
      "AbortController",
      "localStorage",
      "sessionStorage",
      "getComputedStyle",
      "matchMedia",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ]) {
      globalThis[key] = window[key]?.bind ? window[key].bind(window) : window[key];
    }
    globalThis.window = window;
    globalThis.document = doc;
    globalThis.AbortController = window.AbortController;
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      const payload =
        path === "/api/hunter/applications"
          ? {
              items: [
                {
                  id: "a1",
                  posting_id: "p1",
                  status: "queued",
                  block_reason: null,
                  target: "greenhouse",
                  title: "Queued Engineer",
                  company: "Acme",
                  apply_url: null,
                  fit_score: 80,
                  rewrite_level: 1,
                  apply_mode_at_decision: null,
                  submitted_at: null,
                  status_changed_at: "2026-10-01T12:00:00Z",
                  ghosted: false,
                  version: 1,
                  allowed_moves: [],
                },
                {
                  id: "a2",
                  posting_id: "p2",
                  status: "submitted",
                  block_reason: null,
                  target: "lever",
                  title: "Sent Engineer",
                  company: "Globex",
                  apply_url: null,
                  fit_score: 75,
                  rewrite_level: 1,
                  apply_mode_at_decision: null,
                  submitted_at: "2026-10-02T12:00:00Z",
                  status_changed_at: "2026-10-02T12:00:00Z",
                  ghosted: false,
                  version: 1,
                  allowed_moves: [],
                },
              ],
              counts: { queued: 1, submitted: 1 },
            }
          : path === "/api/hunter/suggestions" || path === "/api/hunter/follow-ups"
            ? { items: [] }
            : { complete: true };
      return { ok: true, status: 200, json: async () => payload };
    };

    const { createShare } = await import(`../js/hunter/hunter-share.js?phase4b=${++phase4bId}`);
    const { createPipeline } = await import(`../js/hunter/hunter-pipeline.js?phase4b=${phase4bId}`);

    const panel = doc.getElementById("hunter-panel-pipeline");
    const kpiBar = doc.getElementById("hunter-kpi-bar");
    let pipeline = null;
    const share = createShare({ openReview: (id) => pipeline.openReview(id), onLinked: () => pipeline.load() });
    await share.admit();
    pipeline = createPipeline(panel, { kpiSlot: kpiBar, share });

    const stored = { local: window.localStorage.length, session: window.sessionStorage.length };
    await pipeline.load();

    const activeBtn = kpiBar.querySelector('button.hunter-kpi-tile[data-metric="active"]');
    const attentionBtn = kpiBar.querySelector('button.hunter-kpi-tile[data-metric="attention"]');
    const employerBtn = kpiBar.querySelector('button.hunter-kpi-tile[data-metric="interviews"]');
    assert.ok(activeBtn && attentionBtn && employerBtn);
    assert.strictEqual(activeBtn.getAttribute("aria-pressed"), "false");

    const rowIds = () =>
      [...panel.querySelectorAll('#hunter-board [data-group="open"] tbody [data-application-id]')].map(
        (node) => node.dataset.applicationId,
      );

    assert.deepStrictEqual(rowIds(), ["a1", "a2"]);

    activeBtn.focus();
    activeBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.deepStrictEqual(rowIds(), ["a1"]);
    assert.strictEqual(activeBtn.getAttribute("aria-pressed"), "true");
    assert.strictEqual(activeBtn.classList.contains("is-active"), true);
    assert.strictEqual(panel.querySelector('#hunter-board select[name="status"]').value, "group:progress");
    assert.strictEqual(doc.activeElement, activeBtn);

    employerBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.deepStrictEqual(rowIds(), ["a2"]);
    assert.strictEqual(activeBtn.getAttribute("aria-pressed"), "false");
    assert.strictEqual(employerBtn.getAttribute("aria-pressed"), "true");
    assert.strictEqual(employerBtn.classList.contains("is-active"), true);

    attentionBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.deepStrictEqual(rowIds(), []);
    assert.strictEqual(attentionBtn.getAttribute("aria-pressed"), "true");

    const clearBtn = [...panel.querySelectorAll("#hunter-board .hunter-board-filtered button")].find((b) =>
      b.textContent.includes("Clear filters"),
    );
    clearBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.deepStrictEqual(rowIds(), ["a1", "a2"]);
    assert.strictEqual(employerBtn.getAttribute("aria-pressed"), "false");
    assert.strictEqual(attentionBtn.getAttribute("aria-pressed"), "false");

    const hint = panel.querySelector("#hunter-board .hunter-board-tools .hunter-kbd-hint");
    assert.ok(hint, "expected .hunter-kbd-hint inside .hunter-board-tools");
    assert.strictEqual(hint.textContent, "j / k: move · Enter: open");

    pipeline.clear();
    assert.strictEqual(activeBtn.getAttribute("aria-pressed"), "false");
    assert.deepStrictEqual({ local: window.localStorage.length, session: window.sessionStorage.length }, stored);
  });
});
