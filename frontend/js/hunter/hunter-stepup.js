/**
 * Hunter's modal dialogs and the step-up they share.
 *
 * - `createModal()` is a native <dialog> (`showModal()`, so the page behind
 *   is inert), with Escape and Cancel closing it, Tab kept inside it, and
 *   focus returned to whatever opened it.
 * - `stepUp(user)` asks for the account password, plus the 6-digit code when
 *   /auth/me says 2FA is on, and posts it to `POST /hunter/step-up`. It
 *   resolves once a grant exists and rejects with `StepUpCancelled` when the
 *   user backs out. One step-up is open at a time: a second call, or
 *   `dismissStepUp()` on sign-out, cancels the first.
 * - `withStepUp(user, request)` is the conditional pattern every caller uses:
 *   try the action; on 403 `step_up_required` ask, then retry once. The grant
 *   is single-use and the retried action spends it. Resolves null on cancel.
 *
 * Nothing typed here outlives the dialog: the fields are blanked on close.
 */

import { API_BASE } from "../analytics.js";
import { el } from "../admin-ui.js";
import { busy, button, field, input, send, showMessage } from "./hunter-api.js";

export class StepUpCancelled extends Error {
  constructor() {
    super("step_up_cancelled");
    this.name = "StepUpCancelled";
  }
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function openDialog(dialog) {
  if (typeof dialog.showModal === "function") {
    try {
      dialog.showModal();
      return;
    } catch {
      // Already open, or not connected; fall through to the attribute.
    }
  }
  dialog.setAttribute("open", "");
}

export function closeDialog(dialog) {
  if (typeof dialog.close === "function" && dialog.open) dialog.close();
  else dialog.removeAttribute("open");
}

/** Keeps Tab and Shift+Tab inside `dialog`, for a browser (or jsdom) whose
 *  <dialog> does not make the rest of the page inert. */
function trapTab(event, dialog) {
  const nodes = [...dialog.querySelectorAll(FOCUSABLE)].filter((node) => !node.closest("[hidden]"));
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const active = dialog.ownerDocument.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * A modal titled `title`, appended to <body> by `show()`. `onClose` runs once,
 * however it closes; `canClose()` may refuse a close the user asked for (Cancel, Escape). Returns { dialog, body, show, close, isOpen }.
 */
export function createModal({ id, title, onClose = null, className = "", canClose = () => true }) {
  const opener = document.activeElement;
  const dialog = el("dialog", `hunter-dialog${className ? ` ${className}` : ""}`);
  dialog.id = id;
  const heading = el("h2", "hunter-dialog-title", title);
  heading.id = `${id}-title`;
  dialog.setAttribute("aria-labelledby", heading.id);
  const body = el("div", "hunter-dialog-body");
  dialog.append(heading, body);
  let closed = false;

  /** `force` overrides `canClose` (sign-out, a newer dialog replacing this one). */
  function close(force = false) {
    if (closed || (!force && !canClose())) return;
    closed = true;
    closeDialog(dialog);
    dialog.remove();
    if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === "function") opener.focus();
    onClose?.();
  }

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      trapTab(event, dialog);
    }
  });

  return {
    dialog,
    body,
    show() {
      document.body.appendChild(dialog);
      openDialog(dialog);
    },
    close,
    isOpen: () => !closed,
  };
}

/* The step-up that is open now: { cancel } */
let pending = null;

/** Cancels an open step-up (its promise rejects). Sign-out calls it. */
export function dismissStepUp() {
  pending?.cancel();
}

/** Asks for the password (and code); resolves once `POST /hunter/step-up`
 *  grants, rejects `StepUpCancelled` on Cancel, Escape or a newer step-up. */
export function stepUp(user) {
  dismissStepUp();
  return new Promise((resolve, reject) => {
    let granted = false;
    // While the confirmation is on its way the dialog stays: a grant minted after a Cancel would sit
    // unspent for its 5 minutes and let the next sensitive action through without asking.
    let verifying = false;
    const needsCode = Boolean(user?.is_totp_enabled);
    const form = el("form", "hunter-form");
    form.noValidate = true;
    const password = input("password", {
      name: "password",
      required: true,
      autocomplete: "current-password",
      maxlength: 256,
    });
    password.id = "hunter-stepup-password";
    let code = null;
    const modal = createModal({
      id: "hunter-stepup",
      title: "Confirm it is you",
      canClose: () => !verifying,
      onClose: () => {
        password.value = "";
        if (code) code.value = "";
        if (pending === mine) pending = null;
        if (granted) resolve();
        else reject(new StepUpCancelled());
      },
    });
    const mine = { cancel: () => modal.close(true) };
    pending = mine;

    form.append(
      el(
        "p",
        "hunter-hint",
        needsCode
          ? "Enter your account password and the 6-digit code from your authenticator app."
          : "Enter your account password to continue.",
      ),
      field("Password", password),
    );
    if (needsCode) {
      code = input("text", {
        name: "code",
        required: true,
        inputmode: "numeric",
        pattern: "\\d{6}",
        maxlength: 6,
        autocomplete: "one-time-code",
      });
      code.id = "hunter-stepup-code";
      form.appendChild(field("6-digit code", code));
    }
    const error = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const cancel = button("Cancel", { iconName: "times" });
    const confirm = button("Confirm", { variant: "primary", iconName: "lock", type: "submit" });
    actions.append(cancel, confirm);
    form.append(error, actions);
    modal.body.appendChild(form);

    cancel.addEventListener("click", () => modal.close());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!password.value) {
        showMessage(error, "Enter your password.", "error");
        password.focus();
        return;
      }
      if (code && !/^\d{6}$/.test(code.value.trim())) {
        showMessage(error, "Enter the 6-digit code.", "error");
        code.focus();
        return;
      }
      const body = { password: password.value };
      if (code) body.code = code.value.trim();
      verifying = true;
      cancel.setAttribute("aria-disabled", "true");
      let result;
      try {
        result = await busy(confirm, () => send(`${API_BASE}/hunter/step-up`, { method: "POST", json: body, form }));
      } finally {
        verifying = false;
        cancel.removeAttribute("aria-disabled");
      }
      if (!modal.isOpen()) return;
      if (result.ok) {
        granted = true;
        modal.close();
        return;
      }
      password.value = "";
      showMessage(
        error,
        // The server answers a wrong password or code with 400 - deliberately not
        // 401, which authenticatedFetch would treat as a dead session.
        result.detail === "totp_required_for_step_up"
          ? "Two-factor authentication (2FA) is required. Please enable 2FA in Account Settings."
          : [400, 401, 403].includes(result.status)
            ? "That password or code was not accepted."
            : result.message,
        "error",
      );
      password.focus();
    });
    modal.show();
    password.focus();
  });
}

/** Runs `request`; on a step-up refusal asks once and retries once.
 *  Resolves null if the user cancels the step-up, or if `current()` says the
 *  caller was cleared meanwhile (then nothing is retried). */
export async function withStepUp(user, request, { current = () => true } = {}) {
  let result = await request();
  if (result.status === 403 && result.code === "step_up_required") {
    try {
      await stepUp(user);
    } catch (error) {
      if (error instanceof StepUpCancelled) return null;
      throw error;
    }
    if (!current()) return null;
    result = await request();
  }
  return result;
}
