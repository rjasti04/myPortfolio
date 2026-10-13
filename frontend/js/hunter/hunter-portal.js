/**
 * The Vault tab's Workday automation pieces (R69, R72, R74, R87), drawn by
 * hunter-vault.js:
 *
 * - `consentCard()`: the portal-automation consent. The server's
 *   `portal_consent_text` is shown as plain text; Enable needs the unchecked
 *   "I have read this and accept it" box ticked and, when the server asks, a
 *   step-up (`PUT /hunter/portal-automation`). Disable needs neither. "Confirm
 *   again" appears once the consent is 5 days or less from lapsing, or has.
 * - `accountControls()`: on a Workday account, "Let Hunter sign in"
 *   (`bot_access_enabled`; turning it on goes through the step-up) and
 *   "Check application status daily" (`status_checks_enabled`) with the last
 *   and next check.
 *
 * Every write uses the conditional step-up pattern of hunter-stepup.js: try,
 * on 403 `step_up_required` confirm it is you, retry once.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, formatDate } from "../admin-ui.js";
import { announce, busy, button, isDenied, message, send, showMessage } from "./hunter-api.js";
import { withStepUp } from "./hunter-stepup.js";

const EXPIRING_MS = 5 * 24 * 3_600_000;

/** "ok" | "expiring" | "expired" for a consent expiry (null: no consent to
 *  the current wording, which reads as expired). */
export function consentState(expiresAt, now = Date.now()) {
  const time = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isNaN(time) || time <= now) return "expired";
  return time - now <= EXPIRING_MS ? "expiring" : "ok";
}

/** Whether the tab should offer the card: the operator has Workday automation
 *  switched on (`portal_automation_offered`), or the user already opted in (so
 *  they can always turn it off). */
export function showsConsentCard(status) {
  return Boolean(status && (status.portal_automation_offered || status.portal_automation_enabled));
}

/**
 * `ctx`: { user, onDenied, current() -> bool, reload() -> Promise, root } - `root` is the tab's element, where
 * focus is put back after a redraw.
 * Returns { consentCard(status), accountControls(account, onUpdated) }.
 */
export function createPortal(ctx) {
  /** Runs a write; null on cancel, else the result. Denial hands over. */
  async function write(request, slot) {
    const result = await withStepUp(ctx.user, request, { current: ctx.current });
    if (result === null) {
      showMessage(slot, "Nothing changed: the confirmation was cancelled.", "info");
      return null;
    }
    if (isDenied(result)) {
      ctx.onDenied?.();
      return null;
    }
    if (!result.ok) {
      showMessage(slot, result.message, "error");
      return null;
    }
    return result;
  }

  /** The card is redrawn from the server's answer, which removes the button that had focus: put it on the
      control that now answers the same question, else on the card itself (WCAG 2.4.3). */
  function keepFocus(id) {
    const scope = ctx.root || document;
    const target = scope.querySelector(`#${id}`) || scope.querySelector("#hunter-portal-consent");
    if (!target) return;
    if (!target.matches("button, input, a")) target.tabIndex = -1;
    target.focus();
  }

  function consentCard(status) {
    const { node, body } = card({ title: "Workday automation", iconName: "robot" });
    node.id = "hunter-portal-consent";
    const enabled = Boolean(status.portal_automation_enabled);
    const available = Boolean(status.portal_automation_available);
    // The operator's switch: with it off no consent can help, whatever its age.
    const offered = status.portal_automation_offered !== false;
    const state = consentState(status.portal_consent_expires_at);
    const head = el("div", "hunter-auto-chips");
    if (enabled && available) head.appendChild(badge("On", "ok", "circle-check"));
    else if (enabled) head.appendChild(badge("On, but not running", "warn", "triangle-exclamation"));
    else head.appendChild(badge("Off", "muted"));
    if (status.portal_consent_expires_at) {
      head.appendChild(
        el(
          "span",
          "hunter-hint",
          `${state === "expired" ? "Consent expired" : "Consent valid until"} ${formatDate(status.portal_consent_expires_at)}`
        )
      );
    }
    body.appendChild(head);
    body.appendChild(
      el(
        "p",
        "hunter-hint",
        "With this on, Hunter can create Workday accounts in your name and apply through them, using the passwords kept below."
      )
    );
    if (enabled && !available) {
      body.appendChild(
        message(
          offered && state === "expired"
            ? "Your consent has lapsed or its wording changed, so Hunter does not use Workday. Read it again and confirm below."
            : "Workday automation is switched off on this server, so Hunter does not use it. Your choice is kept for when it is back.",
          "warn"
        )
      );
    }

    const text = el("div", "hunter-consent-text", status.portal_consent_text || "");
    text.id = "hunter-portal-consent-text";
    text.tabIndex = 0;
    text.setAttribute("role", "region");
    text.setAttribute("aria-label", "Workday automation terms");
    body.appendChild(text);

    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const needsConsent = offered && (!enabled || state !== "ok");
    let box = null;
    if (needsConsent) {
      const row = el("label", "hunter-check");
      box = el("input");
      box.type = "checkbox";
      box.name = "portal_consent";
      box.id = "hunter-portal-consent-ack";
      box.setAttribute("aria-describedby", text.id);
      row.append(box, el("span", "hunter-check-label", "I have read this and accept it"));
      body.appendChild(row);
      box.addEventListener("change", () => {
        if (box.checked) {
          box.removeAttribute("aria-invalid");
          showMessage(slot, "");
        }
      });
      const go = button(enabled ? "Confirm again" : "Enable", { variant: "primary", iconName: "shield-halved" });
      go.id = enabled ? "hunter-portal-confirm" : "hunter-portal-enable";
      go.addEventListener("click", () =>
        busy(go, async () => {
          if (!box.checked) {
            box.setAttribute("aria-invalid", "true");
            showMessage(slot, "Tick the box to accept the Workday terms first.", "error");
            box.focus();
            return;
          }
          const result = await write(
            () =>
              send(`${API_BASE}/hunter/portal-automation`, {
                method: "PUT",
                json: { vendor: "workday", enabled: true, consent_version: status.portal_consent_version },
              }),
            slot
          );
          if (!result) return;
          await ctx.reload();
          announce(enabled ? "Workday consent confirmed for another 30 days." : "Workday automation is on.", "ok");
          keepFocus("hunter-portal-disable");
        })
      );
      actions.appendChild(go);
    }
    if (enabled) {
      const off = button("Disable", { iconName: "pause" });
      off.id = "hunter-portal-disable";
      off.addEventListener("click", () =>
        busy(off, async () => {
          const result = await write(
            () => send(`${API_BASE}/hunter/portal-automation`, { method: "PUT", json: { vendor: "workday", enabled: false } }),
            slot
          );
          if (!result) return;
          await ctx.reload();
          announce("Workday automation is off.", "ok");
          keepFocus("hunter-portal-enable");
        })
      );
      actions.appendChild(off);
    }
    body.append(actions, slot);
    return node;
  }

  /** A labelled switch row: checkbox, label, hint. */
  function toggleRow(name, id, text, hint, checked) {
    const row = el("div", "hunter-check hunter-check--hinted");
    const box = el("input");
    box.type = "checkbox";
    box.name = name;
    box.id = id;
    box.checked = Boolean(checked);
    const labelNode = el("label", "hunter-check-label", text);
    labelNode.htmlFor = id;
    const note = el("span", "hunter-hint", hint);
    note.id = `${id}-hint`;
    box.setAttribute("aria-describedby", note.id);
    row.append(box, labelNode, note);
    return { row, box };
  }

  /** The two Workday switches for `account`. Errors go to `slot`;
   *  `onUpdated(account, focusName)` redraws the row from the server's answer. */
  function accountControls(account, slot, onUpdated) {
    const wrap = el("div", "hunter-account-auto");
    const bot = toggleRow(
      "bot_access",
      `hunter-bot-${account.id}`,
      "Let Hunter sign in",
      "Hunter signs in once per attempt, never retries a failed sign-in, and stops at any code or CAPTCHA.",
      account.bot_access_enabled
    );
    const checks = [];
    checks.push(account.last_status_check_at ? `Last checked ${formatDate(account.last_status_check_at)}` : "Not checked yet");
    if (account.status_checks_enabled && account.next_status_check_at) {
      checks.push(`next check ${formatDate(account.next_status_check_at)}`);
    }
    const status = toggleRow(
      "status_checks",
      `hunter-status-checks-${account.id}`,
      "Check application status daily",
      `${checks.join(", ")}.`,
      account.status_checks_enabled
    );
    const flip = (box, request, done) => {
      box.addEventListener("change", () =>
        busy(box, async () => {
          const wanted = box.checked;
          showMessage(slot, "");
          const result = await write(() => request(wanted), slot);
          if (!result) {
            box.checked = !wanted;
            return;
          }
          announce(done(wanted), "ok");
          onUpdated(result.data || { ...account }, box.name);
        })
      );
    };
    flip(
      bot.box,
      (enabled) => send(`${API_BASE}/hunter/vault/accounts/${account.id}/bot-access`, { method: "POST", json: { enabled } }),
      (enabled) => (enabled ? "Hunter may sign in to this account." : "Hunter will not sign in to this account.")
    );
    flip(
      status.box,
      (enabled) =>
        send(`${API_BASE}/hunter/vault/accounts/${account.id}/status-checks`, { method: "PATCH", json: { enabled } }),
      (enabled) => (enabled ? "Daily status checks are on." : "Daily status checks are off.")
    );
    wrap.append(bot.row, status.row);
    return wrap;
  }

  return { consentCard, accountControls };
}
