import { ModalSwipeDismiss } from "./swipe-handler.js";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const modalFocusReturn = new WeakMap();
const modalSwipeHandlers = new WeakMap();
// Per-modal teardown, so a dialog with bookkeeping of its own still gets it run
// when the close comes from inside this module - Escape, the swipe dismiss, or
// a caller invoking closeModal directly rather than its own wrapper.
const modalOnClose = new WeakMap();

// Nested opens must not each stash their own scroll position, so the lock is
// reference counted and only the outermost close restores the page.
//
// Exported because the mobile nav needs the same thing: it used to write
// `document.body.style.overflow` directly, which neither preserves the scroll
// offset nor stops iOS scroll-chaining behind a full-height sheet - and it is
// the panel most likely to be opened on iOS.
let scrollLockDepth = 0;
let scrollLockOffset = 0;

export function lockBodyScroll() {
  if (scrollLockDepth++ > 0) return;
  scrollLockOffset = window.scrollY || window.pageYOffset || 0;
  document.body.style.top = `-${scrollLockOffset}px`;
  document.body.classList.add("modal-scroll-locked");
}

export function unlockBodyScroll() {
  if (scrollLockDepth === 0) return;
  if (--scrollLockDepth > 0) return;
  document.body.classList.remove("modal-scroll-locked");
  document.body.style.top = "";
  window.scrollTo(0, scrollLockOffset);
}

export function getFocusableElements(container) {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((element) => {
    const isVisible = element.offsetParent !== null || element.getClientRects().length > 0;
    return isVisible && element.getAttribute("aria-hidden") !== "true";
  });
}

export function handleFocusTrap(event, modal) {
  if (event.key !== "Tab") return;

  const focusable = getFocusableElements(modal);
  if (focusable.length === 0) {
    event.preventDefault();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/* ── The layer stack ──
   Every scrimmed surface that claims to be modal - the dialogs below, the chat
   widget, the keyboard-shortcut overlay - registers here while it is open, in
   the order it opened. Each used to own its own Escape listener, Tab trap and
   "outside" test, and none knew which was on top: one Escape in a confirm
   closed the auth modal under it too, and closing an outer dialog first
   un-inerted the page behind the inner one still open. Everything those
   handlers decided is now derived from one fact, the stack:
   - what is inert: everything outside the top layer;
   - who answers Escape and Tab: the top layer, and only it;
   - whether "a dialog is open": the stack is not empty. */
const layers = [];

/* Elements syncInert marked, so it can un-mark exactly those and never an
   element something else made inert - before any layer opened, or for its own
   reasons (the AI sidebar inerts itself while collapsed). */
const markedInert = new Set();

/**
 * Make everything outside the top layer inert, and nothing else.
 *
 * The Tab trap alone was not enough: it holds the Tab ring, but a screen
 * reader's browse cursor does not use Tab, so #main-content and the header
 * stayed readable behind every dialog - content a sighted user cannot see.
 * `aria-modal` is not a substitute; support for it is inconsistent and it
 * does nothing for the Tab ring in the browsers that ignore it.
 *
 * Recomputed from scratch on every push and remove rather than undone per
 * layer: a dialog stacked over another starts life inert (the confirm modal is
 * a permanent <body> child, so the dialog under it marked it), and close order
 * is the visitor's, not ours. One rule covers both. It walks one ancestor
 * chain, on open and close only.
 *
 * Walks the ancestor chain and inerts each level's siblings rather than just
 * body's children, so it is correct wherever the layer sits in the tree.
 * Live regions are left alone: a toast raised while a dialog is open still
 * has to reach assistive tech.
 */
function syncInert() {
  markedInert.forEach((el) => el.removeAttribute("inert"));
  markedInert.clear();

  const top = layers.at(-1);
  if (!top || typeof document === "undefined" || !document.body) return;

  for (let node = top.el; node && node !== document.body; node = node.parentElement) {
    const parent = node.parentElement;
    if (!parent) break;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === node) continue;
      if (sibling.hasAttribute("aria-live")) continue;
      if (sibling.hasAttribute("inert")) continue;
      sibling.setAttribute("inert", "");
      markedInert.add(sibling);
    }
  }
}

/* One listener for every layer, so only the top one can act. Bubble phase on
   purpose: an inner control that wants Escape for itself (a listbox, a field)
   handles it first and calls preventDefault(), and the stack leaves it alone.
   A capture listener would pre-empt every one of them. */
function onLayerKeydown(event) {
  const top = layers.at(-1);
  if (!top) return;
  if (event.key === "Escape") {
    if (event.defaultPrevented) return;
    event.preventDefault();
    top.onEscape?.();
    return;
  }
  if (event.key === "Tab") handleFocusTrap(event, top.trap);
}

/* The document the listener is on. Installed by the first push and moved if
   `document` has since been replaced - which only the tests' jsdom swaps do,
   but a listener left on a discarded document would leave every layer in the
   new one without Escape or a Tab trap. */
let keydownDocument = null;

function ensureKeydownListener() {
  if (typeof document === "undefined" || keydownDocument === document) return;
  keydownDocument?.removeEventListener("keydown", onLayerKeydown);
  document.addEventListener("keydown", onLayerKeydown);
  keydownDocument = document;
}

/**
 * Register an open surface as the top layer.
 *
 * `el` is what stays reachable - everything outside it goes inert. `trap` is
 * what Tab cycles inside, when that is narrower than `el` (the chat keeps its
 * toggle button reachable but traps Tab in the dialog). `onEscape` closes the
 * surface; `onNavigate` is called on a route change, for a surface that does
 * not belong to the route it was opened on.
 *
 * Pushing a layer that is already registered does nothing: it is not moved to
 * the top, so a duplicate open cannot reorder the stack under a dialog that
 * opened after it.
 */
export function pushLayer(el, { trap = el, onEscape = null, onNavigate = null } = {}) {
  if (!el || layers.some((layer) => layer.el === el)) return;
  layers.push({ el, trap, onEscape, onNavigate });
  ensureKeydownListener();
  syncInert();
}

/** Unregister `el` wherever it sits in the stack - close order is free. */
export function removeLayer(el) {
  const index = layers.findIndex((layer) => layer.el === el);
  if (index === -1) return;
  layers.splice(index, 1);
  syncInert();
}

/** True while any layer is open. */
export function hasOpenLayer() {
  return layers.length > 0;
}

/** True when `el` is the layer Escape and Tab currently belong to. */
export function isTopLayer(el) {
  return Boolean(el) && layers.at(-1)?.el === el;
}

/**
 * Called by the router on every route change. Each layer registered with an
 * `onNavigate` is dismissed, top first; the rest are left open. Iterates a
 * copy because each `onNavigate` removes its own layer.
 */
export function dismissLayersOnNavigate() {
  for (const layer of layers.slice().reverse()) layer.onNavigate?.();
}

/**
 * Return focus to `opener` if it can still take it: connected to the document
 * and not inside an inert subtree (held down by another layer still on the
 * stack, or inside a region that inerts itself such as the collapsed AI
 * sidebar). Browsers ignore `.focus()` on an inert node, dropping focus to
 * `<body>`; jsdom does not, which hid the bug in tests. When `opener` cannot
 * take focus and a layer is still open, keep focus inside that top layer's
 * trap instead.
 */
export function restoreFocus(opener) {
  if (
    opener &&
    opener.isConnected !== false &&
    typeof opener.focus === "function" &&
    !(typeof opener.closest === "function" && opener.closest("[inert]"))
  ) {
    opener.focus();
    return;
  }
  const top = layers.at(-1);
  if (!top || top.el.contains(document.activeElement)) return;
  const target = getFocusableElements(top.trap)[0] || top.trap;
  if (target && typeof target.focus === "function") {
    target.focus();
  }
}

/**
 * Dismiss on a click on the backdrop itself - and only one that started there.
 *
 * Each dialog used to test `event.target === backdrop` on `click` alone. A
 * press inside the panel that is released over the scrim - selecting text in a
 * field and overshooting, dragging the résumé viewer's scrollbar - fires its
 * `click` on the common ancestor, the backdrop, and closed the dialog. So the
 * `pointerdown` target is remembered and both have to be the backdrop.
 *
 * `shouldDismiss` lets a dialog veto the backdrop path alone (the auth modal
 * does while a form holds typed input); Escape and close buttons are not
 * routed through here. Returns a function that removes both listeners.
 */
export function bindBackdropDismiss(backdrop, onDismiss, { shouldDismiss } = {}) {
  if (!backdrop || typeof onDismiss !== "function") return () => {};
  let downTarget = null;
  const onPointerDown = (event) => {
    downTarget = event.target;
  };
  const onClick = (event) => {
    const startedOnBackdrop = downTarget === backdrop;
    // Reset per click: a stale target must not license the next one, e.g. a
    // keyboard-activated click that has no pointerdown of its own.
    downTarget = null;
    if (!startedOnBackdrop || event.target !== backdrop) return;
    if (shouldDismiss?.() === false) return;
    onDismiss(event);
  };
  backdrop.addEventListener("pointerdown", onPointerDown);
  backdrop.addEventListener("click", onClick);
  return () => {
    backdrop.removeEventListener("pointerdown", onPointerDown);
    backdrop.removeEventListener("click", onClick);
  };
}

// A dialog that must not be dismissed without asking (the 2FA recovery codes,
// weekly audit 20261122-C2) passes `requestClose`: Escape and swipe-dismiss
// call it instead of closing outright, and it decides whether to closeModal.
// Kept per modal so the swipe handler, built once, reads the current one.
const modalRequestClose = new WeakMap();

function requestDismiss(modal) {
  const requestClose = modalRequestClose.get(modal);
  if (requestClose) requestClose();
  else closeModal(modal);
}

export function openModal(modal, { initialFocus = null, onClose = null, requestClose = null } = {}) {
  if (!modal) return;
  // Idempotent: the scroll lock is reference counted, so opening the same modal
  // twice used to take two locks and one close could never release it. Two
  // listeners firing for one click is enough to trigger that, which is exactly
  // what the login button did.
  if (modal.classList.contains("active")) {
    if (initialFocus && typeof initialFocus.focus === "function") initialFocus.focus();
    return;
  }
  if (onClose) modalOnClose.set(modal, onClose);
  if (requestClose) modalRequestClose.set(modal, requestClose);
  else modalRequestClose.delete(modal);
  const activeEl = typeof document !== "undefined" ? document.activeElement : null;
  const isElement =
    typeof HTMLElement !== "undefined"
      ? activeEl instanceof HTMLElement
      : Boolean(activeEl && typeof activeEl.focus === "function");
  modalFocusReturn.set(modal, isElement ? activeEl : null);
  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
  lockBodyScroll();
  pushLayer(modal, { onEscape: () => requestDismiss(modal) });

  if (!modalSwipeHandlers.has(modal)) {
    const swipeDismiss = new ModalSwipeDismiss(modal, () => requestDismiss(modal));
    modalSwipeHandlers.set(modal, swipeDismiss);
  }

  const focusable = getFocusableElements(modal);
  const target = initialFocus || focusable[0] || modal;
  if (target && typeof target.focus === "function") {
    target.focus();
  }
}

export function closeModal(modal, { restoreFocus: shouldRestoreFocus = true } = {}) {
  if (!modal || !modal.classList.contains("active")) return;
  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");
  unlockBodyScroll();
  // Before the focus restore below: the trigger has to be reachable again
  // for .focus() to land on it.
  removeLayer(modal);

  const onClose = modalOnClose.get(modal);
  if (typeof onClose === "function") onClose();

  if (shouldRestoreFocus) {
    restoreFocus(modalFocusReturn.get(modal));
  }
}
