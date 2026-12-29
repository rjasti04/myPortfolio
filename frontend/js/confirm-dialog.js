import { bindBackdropDismiss, closeModal, openModal } from "./modal.js";

/**
 * The site's one confirmation dialog.
 *
 * Destructive actions used to disagree about what confirmation means. Clearing
 * every conversation called the browser's `confirm()` - the only blocking,
 * unthemed, unstyleable dialog in a codebase that owns js/modal.js - while
 * deleting a single conversation, the far more frequently used control, asked
 * nothing at all. Revoking a session logged a device out on one click.
 *
 * One implementation, built on modal.js so it inherits the focus trap, the
 * reference-counted scroll lock, Escape and focus restore that every other
 * dialog on the site already has.
 */

let dialog = null;
let titleEl = null;
let bodyEl = null;
let confirmBtn = null;
let cancelBtn = null;
let settle = null;
// Until then a click on Confirm was aimed at the question that was there before,
// or is the second half of a double click on it.
let confirmFrom = 0;
// False for a question replaced in the same task that asked it: nobody saw it.
let onScreen = false;
const GRACE_MS = 700;

function build() {
  dialog = document.createElement("div");
  dialog.className = "confirm-modal";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "confirm-modal-title");
  dialog.setAttribute("aria-describedby", "confirm-modal-body");
  dialog.setAttribute("aria-hidden", "true");

  const panel = document.createElement("div");
  panel.className = "confirm-modal-panel";

  titleEl = document.createElement("h2");
  titleEl.className = "confirm-modal-title";
  titleEl.id = "confirm-modal-title";

  bodyEl = document.createElement("p");
  bodyEl.className = "confirm-modal-body";
  bodyEl.id = "confirm-modal-body";

  const actions = document.createElement("div");
  actions.className = "confirm-modal-actions";

  cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn btn-outline confirm-modal-cancel";

  confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "btn confirm-modal-confirm";

  actions.append(cancelBtn, confirmBtn);
  panel.append(titleEl, bodyEl, actions);
  dialog.append(panel);
  document.body.appendChild(dialog);

  confirmBtn.addEventListener("click", () => {
    if (Date.now() >= confirmFrom) finish(true);
  });
  cancelBtn.addEventListener("click", () => finish(false));
  // The backdrop is a dismissal, same as Escape.
  bindBackdropDismiss(dialog, () => finish(false));
}

function finish(confirmed, dismissed = false) {
  const resolve = settle;
  settle = null;
  leaveScreen();
  if (!dismissed) guardOnlyWhatFollowsAtOnce();
  // closeModal fires onClose, which settles anything still pending - Escape
  // and the swipe-dismiss both arrive that way rather than through a button.
  closeModal(dialog);
  if (resolve) resolve(confirmed);
}

/** Answers an open question with no, for something that cannot wait under it. */
export function dismissConfirm() {
  if (settle) finish(false, true);
}

export const isConfirmOpen = () => Boolean(settle);

function leaveScreen() {
  if (onScreen) confirmFrom = Date.now() + GRACE_MS;
  onScreen = false;
}

/* The visitor answered. A question they open themselves after that takes their
   click at once; one that the answer itself brought up does not. */
function guardOnlyWhatFollowsAtOnce() {
  setTimeout(() => {
    if (!settle) confirmFrom = 0;
  });
}

/**
 * One question at a time. A second one, such as a mailed sign-in link whose code
 * arrived while "Delete this chat?" was open, answers the first with no.
 *
 * @param {object} options
 * @param {string} options.title       Short question, e.g. "Delete this chat?"
 * @param {string} options.body        What the visitor is agreeing to.
 * @param {string} [options.confirmLabel]
 * @param {string} [options.cancelLabel]
 * @param {boolean} [options.destructive] Paints the confirm button as danger.
 * @returns {Promise<boolean>} true when confirmed.
 */
export function confirmAction({
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = true,
} = {}) {
  if (!dialog) build();
  const replaced = settle;
  settle = null;
  leaveScreen();
  if (replaced) replaced(false);

  titleEl.textContent = title;
  bodyEl.textContent = body;
  confirmBtn.textContent = confirmLabel;
  cancelBtn.textContent = cancelLabel;
  confirmBtn.classList.toggle("is-destructive", Boolean(destructive));

  return new Promise((resolve) => {
    settle = resolve;
    setTimeout(() => {
      if (settle === resolve) onScreen = true;
    });
    openModal(dialog, {
      // Cancel takes focus, not Confirm: the safe option should be the one a
      // stray Enter or Space lands on.
      initialFocus: cancelBtn,
      onClose: () => {
        const pending = settle;
        settle = null;
        if (!pending) return;
        leaveScreen();
        guardOnlyWhatFollowsAtOnce();
        pending(false);
      },
    });
  });
}
