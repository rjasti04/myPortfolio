/**
 * The Quant page's dialogs and the step-up they share (contract A7).
 *
 * - `createDialog()` is a native <dialog> (`showModal()`, so the page behind
 *   is inert), labelled by its heading, with Escape closing it, Tab kept
 *   inside it and focus returned to whatever opened it.
 * - `stepUp(user)` asks for the account password and the 6-digit code and
 *   posts them to `POST /quant/step-up`. It resolves once a grant exists and
 *   rejects with `StepUpCancelled` when the owner backs out.
 * - `withStepUp(user, request)`: try the action; on 403 `step_up_required`
 *   ask, then retry once. The grant is single-use and the retry spends it.
 *   Resolves null on cancel, and nothing else changes.
 *
 * Nothing typed here outlives the dialog: the fields are blanked on close.
 */

import { MESSAGES, send } from "./api.js";
import { busy, button, el, field, input, showMessage } from "./dom.js";

export class StepUpCancelled extends Error {
  constructor() {
    super("step_up_cancelled");
    this.name = "StepUpCancelled";
  }
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function trapTab(event, dialog) {
  const nodes = [...dialog.querySelectorAll(FOCUSABLE)].filter((node) => !node.closest("[hidden]"));
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const active = dialog.ownerDocument.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

/** A modal titled `title`. `canClose()` may refuse a close the owner asked for.
 *  Returns { dialog, body, show, close, isOpen }. */
export function createDialog({ id, title, description = null, onClose = null, canClose = () => true }) {
  const opener = document.activeElement;
  const dialog = el("dialog", "quant-dialog");
  dialog.id = id;
  const heading = el("h2", "quant-dialog-title", title);
  heading.id = `${id}-title`;
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.appendChild(heading);
  if (description) {
    const lede = el("p", "quant-hint", description);
    lede.id = `${id}-desc`;
    dialog.setAttribute("aria-describedby", lede.id);
    dialog.appendChild(lede);
  }
  const body = el("div", "quant-dialog-body");
  dialog.appendChild(body);
  let closed = false;

  function close(force = false) {
    if (closed || (!force && !canClose())) return;
    closed = true;
    if (typeof dialog.close === "function" && dialog.open) dialog.close();
    else dialog.removeAttribute("open");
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
      if (typeof dialog.showModal === "function") {
        try {
          dialog.showModal();
          return;
        } catch {
          // Not supported (jsdom) or already open: fall through.
        }
      }
      dialog.setAttribute("open", "");
    },
    close,
    isOpen: () => !closed,
  };
}

let pending = null;

/** Cancels an open step-up (its promise rejects). Sign-out calls it. */
export function dismissStepUp() {
  pending?.cancel();
}

/** Asks for the password and code; resolves once `POST /quant/step-up` grants. */
export function stepUp(user) {
  dismissStepUp();
  return new Promise((resolve, reject) => {
    let granted = false;
    // While the confirmation is in flight the dialog stays: a grant minted
    // after a Cancel would sit unspent and let the next risky action through.
    let verifying = false;
    const form = el("form", "quant-form");
    form.noValidate = true;
    const password = input("password", { name: "password", required: true, autocomplete: "current-password", maxLength: 256 });
    password.id = "quant-stepup-password";
    const code = input("text", {
      name: "code",
      inputMode: "numeric",
      pattern: "\\d{6}",
      maxLength: 6,
      autocomplete: "one-time-code",
    });
    code.id = "quant-stepup-code";
    const modal = createDialog({
      id: "quant-stepup",
      title: "Confirm it is you",
      description: "This action raises risk, so it needs your password and the 6-digit code from your authenticator app.",
      canClose: () => !verifying,
      onClose: () => {
        password.value = "";
        code.value = "";
        if (pending === mine) pending = null;
        if (granted) resolve();
        else reject(new StepUpCancelled());
      },
    });
    const mine = { cancel: () => modal.close(true) };
    pending = mine;

    const needsCode = user?.is_totp_enabled !== false;
    form.append(field("Password", password));
    if (needsCode) form.appendChild(field("6-digit code", code));
    const error = el("div", "quant-msg-slot");
    const actions = el("div", "quant-actions");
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
      if (needsCode && !/^\d{6}$/.test(code.value.trim())) {
        showMessage(error, "Enter the 6-digit code.", "error");
        code.focus();
        return;
      }
      const body = { password: password.value };
      if (needsCode) body.code = code.value.trim();
      verifying = true;
      cancel.disabled = true;
      let result;
      try {
        result = await busy(confirm, () => send("/step-up", { method: "POST", json: body }));
      } finally {
        verifying = false;
        cancel.disabled = false;
      }
      if (!modal.isOpen()) return;
      if (result?.ok) {
        granted = true;
        modal.close();
        return;
      }
      password.value = "";
      code.value = "";
      // A wrong password or code is a 400, deliberately not a 401: a 401 means the
      // session itself has ended, and no password typed here will bring it back (R89).
      const text =
        result?.code && MESSAGES[result.code]
          ? MESSAGES[result.code]
          : result?.status === 401
            ? "Your session has ended. Sign in again on the portfolio, then come back."
            : [400, 403].includes(result?.status)
              ? "That password or code was not accepted."
              : result?.message || "Something went wrong. Try again.";
      showMessage(error, text, "error");
      password.focus();
    });
    modal.show();
    password.focus();
  });
}

/** Runs `request`; on a step-up refusal asks once and retries once. Resolves
 *  null when the owner cancels, or when `current()` says the page was cleared. */
export async function withStepUp(user, request, { current = () => true } = {}) {
  let result = await request();
  // Step-up is the admin's (ADR-037): research access never sees the dialog,
  // and the refusal is returned as it came.
  if (result.status === 403 && result.code === "step_up_required" && user?.role === "admin") {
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
