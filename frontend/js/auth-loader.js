/**
 * Fetches the account code when somebody needs it.
 *
 * auth-ui.js, the auth.js behind it and auth-modal.css are a third of what the
 * page used to load, and most visitors never sign in. This decides when they
 * are fetched, and starts them:
 *
 *  - at once, when a session is stored or a mailed link opened the page, or
 *    was opened in a tab that already had it;
 *  - on a click on Sign in, or when the chat asks for a sign-in;
 *  - when an app's "Forgot your password?" leads here (#forgot-password);
 *  - hovering or focusing Sign in only downloads them, as a head start.
 *
 * It must never import auth.js or auth-ui.js statically: that alone would put
 * them back in every first load.
 */

import { enableStylesheet } from "./lazy-styles.js";
import { MAILED_LINK_HASH, recordableHash, showToast } from "./utils.js";

/* auth.js's AUTH_TOKEN_KEY and REFRESH_TOKEN_KEY, repeated because of the rule
   above. auth-loader.test.js holds the two files to the same names. */
export const SESSION_KEYS = ["rj_access_token", "rj_refresh_token"];

/* Where the apps' sign-in pages lead for a new password. It names no account and
   carries no secret (shared/auth/sign-in.ts has the same address). */
const FORGOT_HASH = "#forgot-password";
const OPEN_LOGIN = "request-login-modal";
const OPEN_FORGOT = "request-forgot-password-modal";

const LINK_KINDS = ["reset_token", "verify_token", "magic_token"];

// Longer than a section's stylesheet gets: the dialog must not open without it.
const STYLES_TIMEOUT_MS = 20000;

/* auth-ui.js's own imports, asked for beside it: the browser would otherwise
   learn of them only once that file has arrived, one round trip later. */
const importAccountCode = () =>
  Promise.all([import("./auth-ui.js"), import("./auth.js"), import("./confirm-dialog.js")]).then(([module]) => module);

const IDLE_ICON = "fa-right-to-bracket";
const BUSY_ICONS = ["fa-spinner", "fa-spin"];

function hasStoredSession() {
  try {
    return SESSION_KEYS.some((key) => localStorage.getItem(key));
  } catch {
    // Storage is blocked, so nothing can be stored in it.
    return false;
  }
}

/**
 * Takes a mailed link's token out of the query string, for links mailed before
 * tokens moved to the fragment. The inline pre-boot script does the same for
 * the fragment, and both leave it in `window.__rjAuthLink` for auth-ui.js.
 *
 * Here rather than in auth-ui.js because the token is a credential, and that
 * module may arrive late, or not at all.
 */
export function takeLinkTokenFromQuery() {
  const url = new URL(window.location.href);
  const kinds = LINK_KINDS.filter((kind) => url.searchParams.has(kind));
  if (kinds.length === 0) return;

  const kind = kinds.find((name) => url.searchParams.get(name));
  if (kind && !window.__rjAuthLink) window.__rjAuthLink = { kind, token: url.searchParams.get(kind) };
  for (const name of kinds) url.searchParams.delete(name);
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function setBusy(busy) {
  const button = document.getElementById("nav-login-btn");
  if (!button) return;
  if (busy) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
  const icon = button.querySelector("i");
  icon?.classList.toggle(IDLE_ICON, !busy);
  for (const name of BUSY_ICONS) icon?.classList.toggle(name, busy);
}

/* The same for a link opened in a tab that already has the page: only the
   fragment changes, so the page does not load again and the pre-boot script
   does not run. */
function takeLinkTokenFromHash() {
  const link = MAILED_LINK_HASH.exec(window.location.hash);
  if (!link) return false;
  window.__rjAuthLink = { kind: link[1], token: link[2] };
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  return true;
}

/* A request, not a place: gone from the address once read, so that a reload or
   Back does not open the dialog again. `back` is the section it came from. */
function takeForgotHash(back = "") {
  if (window.location.hash !== FORGOT_HASH) return false;
  window.history.replaceState(null, "", window.location.pathname + window.location.search + back);
  return true;
}

/* Browsers announce a new fragment twice, `popstate` and then `hashchange`. The
   token goes at the first. Neither event reaches the router, analytics or
   anyone else: the visitor stays where they were, and the address says so. */
function onAddressChange(event) {
  const taken = takeLinkTokenFromHash();
  if (event.type === "popstate") {
    if (taken || window.location.hash === FORGOT_HASH) event.stopImmediatePropagation();
    return;
  }
  const back = recordableHash(new URL(event.oldURL).hash);
  if (takeForgotHash(back)) {
    event.stopImmediatePropagation();
    window.dispatchEvent(new Event(OPEN_FORGOT));
    return;
  }
  if (!MAILED_LINK_HASH.test(new URL(event.newURL).hash)) return;
  event.stopImmediatePropagation();
  const { pathname, search } = window.location;
  window.history.replaceState(null, "", pathname + search + back);
  window.dispatchEvent(new Event("request-mailed-link"));
}

/**
 * `loadLazyModule` is main.js's, so that a file a deploy has removed raises the
 * update banner here as it does for the other lazy modules.
 */
export function initAuthLoader({ loadLazyModule, importModule = importAccountCode }) {
  takeLinkTokenFromQuery();
  takeLinkTokenFromHash();
  // Capture, to come before every other listener, whenever that was added.
  window.addEventListener("popstate", onAddressChange, true);
  window.addEventListener("hashchange", onAddressChange, true);

  let starting = null;
  // The event that opens what somebody asked for and is waiting for.
  let wanted = null;
  let styled = false;

  /* One download, shared by everyone who asks, until it fails. */
  const shared = (fetcher) => {
    let download = null;
    return () => {
      download ??= loadLazyModule(fetcher, () => {}).catch((error) => {
        download = null;
        throw error;
      });
      return download;
    };
  };
  const fetchModule = shared(importModule);
  const fetchStyles = shared(async () => {
    const link = document.getElementById("auth-modal-css");
    styled = await enableStylesheet(link, { timeoutMs: STYLES_TIMEOUT_MS });
    if (!styled) throw new Error("auth-modal.css did not load");
  });

  const sayFailed = () => showToast("Couldn't open sign-in. Check your connection and try again.", "error");

  // The dialog last asked for while the stylesheet is on its way. Three clicks on
  // "Set up 2FA" are one request, not three.
  let queued = null;
  const whenStyled = (open) => {
    if (styled) {
      open();
      return;
    }
    const waiting = queued !== null;
    queued = open;
    if (waiting) return;
    void fetchStyles()
      .then(() => queued(), sayFailed)
      .finally(() => {
        queued = null;
      });
  };

  const start = async () => {
    let module;
    try {
      const styles = fetchStyles();
      // Handled below, or by whenStyled if nothing is waiting for a dialog.
      styles.catch(() => {});
      module = await fetchModule();
      // A stored session only needs its header, which has its rules already.
      if (wanted || window.__rjAuthLink) await styles;
    } catch (error) {
      starting = null;
      console.warn("Account code failed to load:", error);
      if (wanted || window.__rjAuthLink) sayFailed();
      wanted = null;
      setBusy(false);
      return;
    }

    // auth-ui.js listens for all of this itself from here on. If it throws, that
    // is a bug and not a failed download, so it is left to the error reporter.
    listeners.abort();
    setBusy(false);
    // A mailed link opens its own panel, which the login form must not replace.
    // initAuthUI takes the token, so this is read first.
    const linkWaiting = Boolean(window.__rjAuthLink);
    module.initAuthUI({ whenStyled });
    if (wanted && !linkWaiting) window.dispatchEvent(new Event(wanted));
  };

  const startOnce = () => {
    starting ??= start();
  };

  const request = (name) => {
    wanted = name;
    setBusy(true);
    startOnce();
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  document.addEventListener(
    "click",
    (event) => {
      if (event.target instanceof Element && event.target.closest("#nav-login-btn")) request(OPEN_LOGIN);
    },
    { signal },
  );
  for (const name of [OPEN_LOGIN, OPEN_FORGOT]) window.addEventListener(name, () => request(name), { signal });
  window.addEventListener("request-mailed-link", startOnce, { signal });

  // Only a download: starting would run code nobody has asked for yet. The
  // click that follows a failed one tries again.
  const loginButton = document.getElementById("nav-login-btn");
  const headStart = () => {
    Promise.all([fetchModule(), fetchStyles()]).catch(() => {});
  };
  loginButton?.addEventListener("pointerenter", headStart, { once: true, signal });
  loginButton?.addEventListener("focus", headStart, { once: true, signal });

  if (takeForgotHash()) request(OPEN_FORGOT);
  else if (hasStoredSession() || window.__rjAuthLink) startOnce();
}
