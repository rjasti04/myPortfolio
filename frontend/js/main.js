import { showToast } from "./utils.js";
import { reportClientError } from "./error-handler.js";

// Uncaught synchronous errors. Nothing listened for these at all, so a thrown
// exception during init - the kind that leaves half the page inert - was
// visible only to whoever had devtools open at the time.
window.addEventListener("error", (event) => {
  reportClientError(event.error ?? event.message, {
    source: "onerror",
    at: `${event.filename ?? ""}:${event.lineno ?? 0}`,
  });
});

// Global unhandled rejection handler.
//
// `preventDefault()` is what tells the browser the rejection was handled, so
// calling it unconditionally suppressed *every* unhandled rejection from the
// console and from window.onerror. Nothing reports errors to the server either,
// so production failures were invisible to everyone. Only suppress the case
// actually handled here - the one that shows the user a toast.
window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled promise rejection:", event.reason);
  reportClientError(event.reason, { source: "unhandledrejection" });

  const message = String(event.reason?.message ?? event.reason ?? "");
  if (/fetch|network/i.test(message)) {
    showToast("Can't reach the server. Check your connection and try again.", "error");
    event.preventDefault();
  }
});

import { initNavigation } from "./navigation.js";
import { initTheme } from "./theme.js";
import { initContactForm } from "./form.js";
import { initAnimations } from "./animations.js";
import { initHeroTitle } from "./hero-title.js";
import { initTilt } from "./tilt.js";
import { initResumePdf } from "./resume-pdf.js";
import { initTerminal } from "./terminal/index.js";
import { initAnalytics } from "./analytics.js";
import { initSkillsCarousel } from "./skills-carousel.js";
import { initAppsFilter } from "./apps-filter.js";
import { initExperienceGroups } from "./experience-groups.js";
import { initRipple } from "./ripple.js";
import { initScrollToTop } from "./scroll-to-top.js";
import { initHomeThemeShuffle, watchContrastPreference } from "./theme-palette.js";
import { loadSiteTheme } from "./site-theme.js";
import { initHomePortrait } from "./home-portrait.js";
import { PullToRefresh } from "./swipe-handler.js";
import { initAuthLoader } from "./auth-loader.js";
import { loadChatLibraries } from "./chat-libraries.js";
import { loadSectionStyles } from "./lazy-styles.js";

/* Fired when a lazily imported chunk cannot be fetched. Answered below with
   the update banner; activity.js fires it too, for the owner panel's chunk. */
const STALE_BUILD_EVENT = "rj:stale-build";

/**
 * Imports a lazily loaded chunk and runs its initialiser.
 *
 * A deploy deletes the previous build's hashed chunks (`rsync --delete`), and
 * these are not precached, so a tab still running the old build 404s on the
 * import. That used to surface only as a console.warn: the chat or the
 * dashboard simply never appeared. A failed import is now reported as a stale
 * build, which the update banner answers with a reload. An initialiser that
 * throws is a bug rather than a stale build, so it is only passed on.
 */
export function loadLazyModule(importer, init) {
  return importer()
    .catch((error) => {
      // Offline is not a new version, and a reload will not help it.
      if (navigator.onLine !== false) window.dispatchEvent(new Event(STALE_BUILD_EVENT));
      throw error;
    })
    .then((module) => {
      init(module);
      return module;
    });
}

// Lazy-load chat module on first interaction. The sanitizer and the markdown
// parser download alongside it, and all three are in before the chat starts.
let chatLoaded = false;
let chatReady = false;
let chatModulePromise = null;

function loadChatModule() {
  void loadSectionStyles("chat"); // again if it failed last time
  if (chatLoaded) return chatModulePromise;
  chatLoaded = true;
  chatModulePromise = loadLazyModule(
    // The last two are chat.js's own imports, which the browser would otherwise
    // ask for only once chat.js has arrived.
    () =>
      Promise.all([
        import("./chat.js"),
        loadSectionStyles("chat"),
        loadChatLibraries(),
        import("./auth.js"),
        import("./confirm-dialog.js"),
      ]).then(([module]) => module),
    (module) => {
      module.initChat();
      chatReady = true;
    },
  ).catch((err) => {
    chatLoaded = false;
    chatModulePromise = null;
    console.warn("Chat module failed to load:", err);
    return null;
  });
  return chatModulePromise;
}

/**
 * The chat toggle's own click handler is attached by initChat(), so the click
 * that triggers the lazy import lands before there is anything to open the
 * widget: the visitor used to have to click a second time. This listener runs
 * once, loads the module, then replays that first click. If the module was
 * already up (the AI page loads it), the real handler opens the chat and this
 * one stays out of the way.
 */
export function wireLazyChatToggle(toggle, loadChat, isReady) {
  toggle?.addEventListener(
    "click",
    () => {
      if (isReady()) return;
      void loadChat().then((module) => {
        if (module && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
      });
    },
    { once: true },
  );
}

// Lazy-load activity dashboard when the user opens it
let activityLoaded = false;
let activityModulePromise = null;

function loadActivityModule() {
  void loadSectionStyles("activity"); // again if it failed last time
  if (activityLoaded) return activityModulePromise;
  activityLoaded = true;
  activityModulePromise = loadLazyModule(
    () => Promise.all([import("./activity.js"), loadSectionStyles("activity")]).then(([module]) => module),
    (module) => module.initActivity(),
  ).catch((err) => {
    activityLoaded = false;
    activityModulePromise = null;
    console.warn("Activity module failed to load:", err);
    return null;
  });
  return activityModulePromise;
}

// Lazy-load the header palette panel. Only the import is memoised here, so a
// hover or focus can prefetch it without starting it; the first click is what
// initialises it (see the #palette-toggle wiring below). The palette engine it
// sits on - theme-palette.js - stays eager, because first paint needs it.
let themeCustomizerLoaded = false;
let themeCustomizerPromise = null;

function loadThemeCustomizer() {
  if (themeCustomizerLoaded) return themeCustomizerPromise;
  themeCustomizerLoaded = true;
  themeCustomizerPromise = loadLazyModule(
    () => import("./theme-customizer.js"),
    () => {},
  ).catch((err) => {
    themeCustomizerLoaded = false;
    themeCustomizerPromise = null;
    console.warn("Theme customizer failed to load:", err);
    return null;
  });
  return themeCustomizerPromise;
}

/**
 * Runs one initialiser, reporting rather than propagating a failure.
 *
 * These fifteen are independent features, but they used to share a fate: a
 * bare sequence inside one handler means the first throw skips every call
 * after it. `initTheme` reading blocked storage was enough to take out
 * `initAnimations` four calls later, which is what leaves every `.reveal`
 * element - the contact form, both Apps tiles, the About cards - at opacity 0
 * with no error state on screen. A module that cannot start should cost its
 * own feature and nothing else.
 */
function boot(name, init) {
  try {
    init();
  } catch (error) {
    reportClientError(error, { source: "init", at: name });
  }
}

// Before DOMContentLoaded, unlike the rest: it takes a mailed link's token out
// of the address bar, and a signed-in visitor's header should not wait.
boot("account", () => initAuthLoader({ loadLazyModule }));

document.addEventListener("DOMContentLoaded", () => {
  boot("theme", initTheme);
  boot("navigation", initNavigation);
  boot("contactForm", initContactForm);
  boot("heroTitle", initHeroTitle);
  boot("animations", initAnimations);
  boot("tilt", initTilt);
  boot("resumePdf", initResumePdf);
  boot("terminal", () => initTerminal({ loadChat: loadChatModule }));
  boot("analytics", initAnalytics);
  boot("skillsCarousel", initSkillsCarousel);
  boot("appsFilter", initAppsFilter);
  boot("experienceGroups", initExperienceGroups);
  boot("ripple", initRipple);
  boot("scrollToTop", initScrollToTop);
  // The palette panel loads on first use. navigation.js opens the dropdown on
  // the click itself, synchronously; `openNow` then fills it once the module
  // has landed. Initialised at most once - a prefetch only imports.
  const paletteToggle = document.getElementById("palette-toggle");
  if (paletteToggle) {
    const prefetchThemeCustomizer = () => {
      void loadThemeCustomizer();
    };
    paletteToggle.addEventListener("pointerenter", prefetchThemeCustomizer, { once: true });
    paletteToggle.addEventListener("focus", prefetchThemeCustomizer, { once: true });

    let themeCustomizerStarted = false;
    paletteToggle.addEventListener("click", () => {
      if (themeCustomizerStarted) return;
      themeCustomizerStarted = true;
      // navigation.js has already opened the panel. If it cannot be wired up,
      // close it rather than leave controls on screen that do nothing.
      const closeUnwiredPanel = () => {
        themeCustomizerStarted = false;
        document.getElementById("theme-customizer-dropdown")?.classList.remove("is-open");
        paletteToggle.setAttribute("aria-expanded", "false");
      };
      void loadThemeCustomizer().then((module) => {
        // A failed load clears the latch, so the next click retries it.
        if (!module) {
          closeUnwiredPanel();
          return;
        }
        boot("themeCustomizer", () => {
          try {
            module.initThemeCustomizer({ openNow: true });
          } catch (error) {
            closeUnwiredPanel();
            throw error;
          }
        });
      });
    });
  }
  // The admin's site default theme: fetched after paint, never awaited.
  boot("siteTheme", loadSiteTheme);
  boot("homeThemeShuffle", initHomeThemeShuffle);
  // Eager, unlike the panel: a saved palette must follow a contrast change
  // made mid-visit even if the panel is never opened.
  boot("contrastWatch", watchContrastPreference);
  boot("homePortrait", initHomePortrait);

  // Pull-to-refresh, one implementation for the whole site.
  //
  // The AI panel is a height-locked shell, so the browser's own gesture never
  // reaches it - see PullToRefresh for why - and it used to be the only page
  // with this indicator. Every other section scrolled the document and got
  // Chrome's native version instead: a different spinner, a different
  // threshold, and nothing at all in an installed PWA. Two instances of the
  // same class now cover both, so the pull reads identically wherever it
  // starts, and styles.css turns the native one off for `.js-enabled` so the
  // two can never both fire.
  //
  // Order matters. The AI scroller marks itself `[data-ptr-scroller]` in its
  // constructor and the document instance skips any touch that starts inside
  // one, so the nested scroller has to exist first.
  //
  // Wired here rather than in chat.js because that module is lazy: a visitor
  // landing on /#ai can pull before their first click has loaded it.
  const aiScroller = document.querySelector("#ai .ai-content-area");
  if (aiScroller) {
    new PullToRefresh(aiScroller, () => window.location.reload());
  }

  // scrollingElement is <html> in every browser that has shipped this decade;
  // the fallback is for anything that has not, jsdom included.
  const pageScroller = document.scrollingElement || document.documentElement;
  new PullToRefresh(pageScroller, () => window.location.reload());

  // Pointing at a way into Activity or a chat fetches its stylesheet, so that
  // the section is usually styled by the time it opens.
  const headStart = ({ target }) => {
    if (!(target instanceof Element)) return;
    if (target.closest('[data-target="activity"], a[href="#activity"]')) void loadSectionStyles("activity");
    if (target.closest('[data-target="ai"], a[href="#ai"], #chat-toggle-btn')) void loadSectionStyles("chat");
  };
  for (const type of ["pointerover", "focusin"]) document.addEventListener(type, headStart, { passive: true });

  // Lazy-load chat on first interaction with chat widget or AI section
  const chatToggle = document.getElementById("chat-toggle-btn");
  const aiSection = document.getElementById("ai");

  // BUG FIX ROOT CAUSE: Lazy-loading click listeners on document run on every click event in the viewport forever.
  // We wrap them with AbortController signals to abort them once the respective module has loaded successfully.
  const chatClickController = new AbortController();
  const loadChat = () =>
    loadChatModule().then((module) => {
      if (module) {
        try {
          chatClickController.abort();
        } catch (e) {}
      }
      return module;
    });

  wireLazyChatToggle(chatToggle, loadChat, () => chatReady);

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-target="ai"], a[href="#ai"]')) {
        void loadChat();
      }
    },
    { capture: true, signal: chatClickController.signal },
  );

  const ensureChatForActiveAiSection = () => {
    if (aiSection?.classList.contains("active") || window.location.hash === "#ai") {
      void loadChat();
    }
  };

  if (aiSection) {
    new MutationObserver(ensureChatForActiveAiSection).observe(aiSection, {
      attributes: true,
      attributeFilter: ["class"],
    });
    ensureChatForActiveAiSection();
  }

  const activitySection = document.getElementById("activity");
  const activityClickController = new AbortController();
  const loadActivity = () => {
    void loadActivityModule().then((module) => {
      if (module) {
        try {
          activityClickController.abort();
        } catch (e) {}
      }
    });
  };

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-target="activity"], a[href="#activity"]')) {
        loadActivity();
      }
    },
    { capture: true, signal: activityClickController.signal },
  );

  const ensureActivityForActiveSection = () => {
    if (activitySection?.classList.contains("active") || window.location.hash === "#activity") {
      loadActivity();
    }
  };

  if (activitySection) {
    new MutationObserver(ensureActivityForActiveSection).observe(activitySection, {
      attributes: true,
      attributeFilter: ["class"],
    });
    window.addEventListener("hashchange", ensureActivityForActiveSection, { passive: true });
    ensureActivityForActiveSection();
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").then(watchServiceWorkerUpdates).catch(console.error);
    });
  }
});

// The page's registration once it resolves, so a stale-build report can offer
// the waiting worker rather than a plain reload.
let swRegistration = null;
window.addEventListener(STALE_BUILD_EVENT, () => showUpdateNotification(swRegistration));

/** Offers each new service worker as it installs - and one already waiting. */
export function watchServiceWorkerUpdates(registration) {
  swRegistration = registration;

  // Check for updates on a long timer, and whenever the tab comes
  // back to the foreground.
  //
  // This used to be a flat 60s interval that ran regardless of
  // visibility and was never cleared, so a tab left open for an hour
  // made 60 requests re-fetching and re-validating /sw.js - most of
  // them while hidden, none of them of any use to a visitor who is
  // not looking. On a phone that is pure battery and data.
  //
  // A foreground check is what actually matters: a returning visitor
  // gets the new version immediately, and the slow timer is only
  // there for a tab that stays open and focused for a long stretch.
  const UPDATE_INTERVAL_MS = 30 * 60 * 1000;
  let lastUpdateCheck = Date.now();
  const checkForUpdate = () => {
    lastUpdateCheck = Date.now();
    registration.update();
  };

  setInterval(() => {
    if (document.hidden) return;
    checkForUpdate();
  }, UPDATE_INTERVAL_MS);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    // Debounced by the same interval, so flicking between tabs does
    // not turn into a request per switch.
    if (Date.now() - lastUpdateCheck < UPDATE_INTERVAL_MS) return;
    checkForUpdate();
  });

  // Listen for updates
  registration.addEventListener("updatefound", () => {
    const newWorker = registration.installing;

    newWorker.addEventListener("statechange", () => {
      if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
        // New service worker available
        showUpdateNotification(registration);
      }
    });
  });

  // `updatefound` fires only for an install during this page's life.
  // A worker that finished installing before the page loaded - the
  // usual case for a visitor returning after a deploy - was already
  // waiting, never fired it, and was never offered.
  if (registration.waiting && navigator.serviceWorker.controller) {
    showUpdateNotification(registration);
  }
}

// One banner for the life of the page. `registration.update()` runs every
// minute, so every further `updatefound` used to append ANOTHER banner - each
// carrying the same id="update-refresh-btn", so the getElementById below bound
// to the first one and the newest banner's Refresh button did nothing.
let updateBanner = null;

function showUpdateNotification(registration) {
  // Already offering the update. Refresh looks the waiting worker up when it
  // is pressed, so a later worker - or a registration that resolved after the
  // banner went up - needs nothing re-pointed here.
  if (updateBanner) return;

  updateBanner = document.createElement("div");
  updateBanner.className = "update-banner";
  updateBanner.setAttribute("role", "alert");

  const text = document.createElement("span");
  text.innerHTML = '<i class="fas fa-info-circle" aria-hidden="true"></i> A new version is available!';

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "update-refresh-btn";
  refreshBtn.innerHTML = '<i class="fas fa-sync-alt" aria-hidden="true"></i> Refresh';

  // The banner sits over the chat toggle at the bottom-right corner and used
  // to have no way out short of reloading - which is precisely the thing the
  // visitor was declining to do.
  const dismissBtn = document.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.className = "update-dismiss-btn";
  dismissBtn.setAttribute("aria-label", "Dismiss update notice");
  dismissBtn.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';

  updateBanner.append(text, refreshBtn, dismissBtn);
  document.body.appendChild(updateBanner);

  // Bound to the element, not re-looked-up by id.
  refreshBtn.addEventListener("click", () => {
    // Tell the waiting worker to take over, then reload once it has. The worker
    // used to call skipWaiting() during install, so it activated before this
    // banner was ever shown and a plain reload could still land on the old
    // asset set.
    //
    // Read now, not when the banner was built: a stale chunk can raise it
    // before the load-time register() resolves, with no registration yet, and
    // the handler then held null for good - Refresh reloaded under the old
    // worker and the new one stayed waiting (20261001-C2).
    const waiting = swRegistration?.waiting ?? registration?.waiting;
    if (waiting) {
      navigator.serviceWorker.addEventListener("controllerchange", () => window.location.reload(), { once: true });
      waiting.postMessage({ type: "SKIP_WAITING" });
    } else {
      window.location.reload();
    }
  });

  dismissBtn.addEventListener("click", () => {
    updateBanner?.remove();
    updateBanner = null;
  });
}
