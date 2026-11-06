import { ModalSwipeDismiss } from "./swipe-handler.js";

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const modalFocusReturn = new WeakMap();
const modalKeydown = new WeakMap();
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

/* Elements this module marked inert for a given modal, so close un-marks
   exactly what open marked - never something that was already inert, and
   never something a second, nested modal still needs held down. */
const modalInerted = new WeakMap();

/* A dialog stacked over another one starts life inert: the confirm modal is a
   permanent child of <body>, so the auth modal's open marks it, and the inert
   sibling check below would then leave it unclickable when it opens on top.
   Open lifts inert off the dialog and its ancestors and remembers what it
   lifted; close puts it back only where a dialog still open is holding it. */
const modalLifted = new WeakMap();
const openModals = new Set();

function heldByOpenModal(el) {
  for (const open of openModals) {
    if (modalInerted.get(open)?.includes(el)) return true;
  }
  return false;
}

/**
 * Make everything outside `modal` inert while it is open.
 *
 * The Tab trap alone was not enough: it holds the Tab ring, but a screen
 * reader's browse cursor does not use Tab, so #main-content and the header
 * stayed readable behind every dialog - content a sighted user cannot see.
 * `aria-modal` is not a substitute; support for it is inconsistent and it
 * does nothing for the Tab ring in the browsers that ignore it.
 *
 * Walks the ancestor chain and inerts each level's siblings rather than just
 * body's children, so it is correct wherever the dialog sits in the tree.
 * Live regions are left alone: a toast raised while a dialog is open still
 * has to reach assistive tech.
 */
function setOutsideInert(modal, inert) {
  if (typeof document === "undefined" || !document.body) return;

  if (inert) {
    const lifted = [];
    for (let node = modal; node && node !== document.body; node = node.parentElement) {
      if (!node.hasAttribute("inert")) continue;
      node.removeAttribute("inert");
      lifted.push(node);
    }
    modalLifted.set(modal, lifted);

    const marked = [];
    for (let node = modal; node && node !== document.body; node = node.parentElement) {
      const parent = node.parentElement;
      if (!parent) break;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === node) continue;
        if (sibling.hasAttribute("aria-live")) continue;
        if (sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        marked.push(sibling);
      }
    }
    modalInerted.set(modal, marked);
    openModals.add(modal);
    return;
  }

  const marked = modalInerted.get(modal);
  if (!marked) return;
  marked.forEach((el) => el.removeAttribute("inert"));
  modalInerted.delete(modal);
  openModals.delete(modal);

  (modalLifted.get(modal) || []).forEach((el) => {
    if (heldByOpenModal(el)) el.setAttribute("inert", "");
  });
  modalLifted.delete(modal);
}

export function openModal(modal, { initialFocus = null, onClose = null } = {}) {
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
  const activeEl = typeof document !== "undefined" ? document.activeElement : null;
  const isElement = typeof HTMLElement !== "undefined"
    ? activeEl instanceof HTMLElement
    : Boolean(activeEl && typeof activeEl.focus === "function");
  modalFocusReturn.set(modal, isElement ? activeEl : null);
  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
  lockBodyScroll();
  setOutsideInert(modal, true);

  if (!modalSwipeHandlers.has(modal)) {
    const swipeDismiss = new ModalSwipeDismiss(modal, () => closeModal(modal));
    modalSwipeHandlers.set(modal, swipeDismiss);
  }

  const onKeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeModal(modal);
      return;
    }
    handleFocusTrap(event, modal);
  };

  modalKeydown.set(modal, onKeydown);
  document.addEventListener("keydown", onKeydown);

  const focusable = getFocusableElements(modal);
  const target = initialFocus || focusable[0] || modal;
  if (target && typeof target.focus === "function") {
    target.focus();
  }
}

export function closeModal(modal, { restoreFocus = true } = {}) {
  if (!modal || !modal.classList.contains("active")) return;
  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");
  unlockBodyScroll();
  // Before the focus restore below: the trigger has to be reachable again
  // for .focus() to land on it.
  setOutsideInert(modal, false);

  const handler = modalKeydown.get(modal);
  if (handler) {
    document.removeEventListener("keydown", handler);
    modalKeydown.delete(modal);
  }

  const onClose = modalOnClose.get(modal);
  if (typeof onClose === "function") onClose();

  if (restoreFocus) {
    const focusReturn = modalFocusReturn.get(modal);
    if (focusReturn && typeof focusReturn.focus === "function") {
      focusReturn.focus();
    }
  }
}
