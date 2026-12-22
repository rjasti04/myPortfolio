/**
 * The Vault tab's Workday automation pieces (R69, R72, R74, R87), drawn by
 * hunter-vault.js:
 *
 * - `consentCards()`: one portal-automation consent card per vendor (R94,
 *   R125): Workday's from the Phase-2 fields, each other one from
 *   `portal_vendors`, marked "Experimental" when it is. MyGreenhouse
 *   (`applies: false`) only reads statuses. Each consent text is shown as plain text; Enable needs the unchecked
 *   "I have read this and accept it" box ticked and, when the server asks, a
 *   step-up (`PUT /hunter/portal-automation`). Disable needs neither. "Confirm
 *   again" appears once the consent is 5 days or less from lapsing, or has.
 *   Under each applying vendor's switch, "Let Autonomous mode create employer
 *   accounts" (spec 2026-10-28, R21) with its own consent text and expiry
 *   (`PUT /hunter/portal-automation/autonomous`; on needs the step-up).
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
import { vendorLabel } from "./hunter-labels.js";
import { withStepUp } from "./hunter-stepup.js";

const EXPIRING_MS = 5 * 24 * 3_600_000;

/** "ok" | "expiring" | "expired" for a consent expiry (null: no consent to
 *  the current wording, which reads as expired). */
export function consentState(expiresAt, now = Date.now()) {
  const time = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isNaN(time) || time <= now) return "expired";
  return time - now <= EXPIRING_MS ? "expiring" : "ok";
}

/** Whether the tab should offer Workday's card: the operator has portal
 *  automation switched on (`portal_automation_offered`), or the user already
 *  opted in (so they can always turn it off). */
export function showsConsentCard(status) {
  return Boolean(status && (status.portal_automation_offered || status.portal_automation_enabled));
}

/**
 * One entry per portal vendor (R94), Workday first. Workday's comes from the
 * Phase-2 fields, exactly as before `portal_vendors` existed; every other
 * vendor from its `portal_vendors` entry. Only the entries whose card is
 * offered: the operator's switch is on, or the user opted in.
 */
export function portalEntries(status) {
  if (!status) return [];
  const listed = Array.isArray(status.portal_vendors) ? status.portal_vendors.filter((entry) => entry?.vendor) : [];
  const workday = listed.find((entry) => entry.vendor === "workday");
  const entries = [];
  if (showsConsentCard(status)) {
    entries.push({
      vendor: "workday",
      label: "Workday",
      applies: true,
      experimental: Boolean(workday?.experimental),
      enabled: Boolean(status.portal_automation_enabled),
      available: Boolean(status.portal_automation_available),
      consent_text: status.portal_consent_text || "",
      consent_version: status.portal_consent_version,
      consent_expires_at: status.portal_consent_expires_at || null,
    });
  }
  if (entries.length && workday) {
    // Autonomous account creation (spec 2026-10-28, R19) is only on the vendor list.
    Object.assign(entries[0], {
      autonomous_enabled: Boolean(workday.autonomous_enabled),
      autonomous_consent_text: workday.autonomous_consent_text || "",
      autonomous_consent_version: workday.autonomous_consent_version ?? null,
      autonomous_expires_at: workday.autonomous_expires_at || null,
    });
  }
  for (const entry of listed) {
    if (entry.vendor === "workday") continue;
    if (status.portal_automation_offered || entry.enabled) {
      entries.push({ ...entry, label: entry.label || vendorLabel(entry.vendor) });
    }
  }
  return entries;
}

/**
 * `ctx`: { user, onDenied, current() -> bool, reload() -> Promise, root } - `root` is the tab's element, where
 * focus is put back after a redraw.
 * Returns { consentCards(status), consentCard(status, entry), accountControls(account, onUpdated) }.
 */
export function createPortal(ctx) {
  /** Runs a write; null on cancel, else the result. Denial hands over. `name` words the two portal refusals
      for a vendor other than Workday, whose MESSAGES name Workday. */
  async function write(request, slot, name = "Workday") {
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
      let text = result.message;
      if (name !== "Workday" && result.code === "portal_automation_disabled") {
        text = `${name} automation is switched off on this server.`;
      } else if (name !== "Workday" && result.code === "portal_consent_required") {
        text = `Read and accept the ${name} terms below before turning this on.`;
      }
      showMessage(slot, text, "error");
      return null;
    }
    return result;
  }

  /** The card is redrawn from the server's answer, which removes the button that had focus: put it on the
      control that now answers the same question, else on the card itself (WCAG 2.4.3). */
  function keepFocus(id, cardId = "hunter-portal-consent") {
    const scope = ctx.root || document;
    const target = scope.querySelector(`#${id}`) || scope.querySelector(`#${cardId}`);
    if (!target) return;
    if (!target.matches("button, input, a")) target.tabIndex = -1;
    target.focus();
  }

  /** What the switch lets Hunter do, in words. */
  function purpose(entry) {
    if (entry.vendor === "workday") {
      return "With this on, Hunter can create Workday accounts in your name and apply through them, using the passwords kept below.";
    }
    if (entry.applies === false) {
      return `With this on, Hunter signs in to ${entry.label} only to read your application statuses. It never applies through it.`;
    }
    return `With this on, Hunter can sign in to ${entry.label} in your name and apply through it, using the accounts kept below.`;
  }

  /** One vendor's consent card. Workday keeps its Phase-2 ids; another vendor's ids carry its name. */
  function consentCard(status, entry = portalEntries({ ...status, portal_vendors: [] })[0]) {
    if (!entry) return null;
    const name = entry.label;
    const suffix = entry.vendor === "workday" ? "" : `-${entry.vendor}`;
    const cardId = `hunter-portal-consent${suffix}`;
    const ids = {
      text: `hunter-portal-consent${suffix}-text`,
      ack: `hunter-portal-consent${suffix}-ack`,
      enable: `hunter-portal-enable${suffix}`,
      confirm: `hunter-portal-confirm${suffix}`,
      disable: `hunter-portal-disable${suffix}`,
    };
    const { node, body } = card({ title: `${name} automation`, iconName: "robot", className: "hunter-portal-card" });
    node.id = cardId;
    node.dataset.vendor = entry.vendor;
    const enabled = Boolean(entry.enabled);
    const available = Boolean(entry.available);
    // The operator's switch: with it off no consent can help, whatever its age.
    const offered = status.portal_automation_offered !== false;
    const state = consentState(entry.consent_expires_at);
    const head = el("div", "hunter-auto-chips");
    if (enabled && available) head.appendChild(badge("On", "ok", "circle-check"));
    else if (enabled) head.appendChild(badge("On, but not running", "warn", "triangle-exclamation"));
    else head.appendChild(badge("Off", "muted"));
    if (entry.experimental) head.appendChild(badge("Experimental", "warn"));
    if (entry.consent_expires_at) {
      head.appendChild(
        el(
          "span",
          "hunter-hint",
          `${state === "expired" ? "Consent expired" : "Consent valid until"} ${formatDate(entry.consent_expires_at)}`,
        ),
      );
    }
    body.appendChild(head);
    body.appendChild(el("p", "hunter-hint", purpose(entry)));
    if (entry.experimental) {
      body.appendChild(
        el(
          "p",
          "hunter-hint",
          `Experimental: Hunter's ${name} steps follow its public documentation and have not been tried on every employer's site. Check each application it sends.`,
        ),
      );
    }
    if (enabled && !available) {
      body.appendChild(
        message(
          offered && state === "expired"
            ? `Your consent has lapsed or its wording changed, so Hunter does not use ${name}. Read it again and confirm below.`
            : `${name} automation is switched off on this server, so Hunter does not use it. Your choice is kept for when it is back.`,
          "warn",
        ),
      );
    }

    const text = el("div", "hunter-consent-text", entry.consent_text || "");
    text.id = ids.text;
    text.tabIndex = 0;
    text.setAttribute("role", "region");
    text.setAttribute("aria-label", `${name} automation terms`);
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
      box.id = ids.ack;
      box.setAttribute("aria-describedby", text.id);
      row.append(box, el("span", "hunter-check-label", "I have read this and accept it"));
      body.appendChild(row);
      box.addEventListener("change", () => {
        if (box.checked) {
          box.removeAttribute("aria-invalid");
          showMessage(slot, "");
        }
      });
      const go = button(enabled ? "Confirm again" : "Enable", {
        variant: "primary",
        iconName: "shield-halved",
        label: entry.vendor === "workday" ? null : `${enabled ? "Confirm again" : "Enable"}: ${name} automation`,
      });
      go.id = enabled ? ids.confirm : ids.enable;
      go.addEventListener("click", () =>
        busy(go, async () => {
          if (!box.checked) {
            box.setAttribute("aria-invalid", "true");
            showMessage(slot, `Tick the box to accept the ${name} terms first.`, "error");
            box.focus();
            return;
          }
          const result = await write(
            () =>
              send(`${API_BASE}/hunter/portal-automation`, {
                method: "PUT",
                json: { vendor: entry.vendor, enabled: true, consent_version: entry.consent_version },
              }),
            slot,
            name,
          );
          if (!result) return;
          await ctx.reload();
          announce(enabled ? `${name} consent confirmed for another 30 days.` : `${name} automation is on.`, "ok");
          keepFocus(ids.disable, cardId);
        }),
      );
      actions.appendChild(go);
    }
    if (enabled) {
      const off = button("Disable", {
        iconName: "pause",
        label: entry.vendor === "workday" ? null : `Disable ${name} automation`,
      });
      off.id = ids.disable;
      off.addEventListener("click", () =>
        busy(off, async () => {
          const result = await write(
            () =>
              send(`${API_BASE}/hunter/portal-automation`, {
                method: "PUT",
                json: { vendor: entry.vendor, enabled: false },
              }),
            slot,
            name,
          );
          if (!result) return;
          await ctx.reload();
          announce(`${name} automation is off.`, "ok");
          keepFocus(ids.enable, cardId);
        }),
      );
      actions.appendChild(off);
    }
    body.append(actions, slot);
    const autonomous = autonomousSwitch(entry, cardId);
    if (autonomous) body.appendChild(autonomous);
    return node;
  }

  /**
   * Spec 2026-10-28, R21: "Let Autonomous mode create employer accounts", under
   * the vendor's own switch, with its own consent text and expiry. On goes
   * through the step-up (`PUT /portal-automation/autonomous` with the version
   * the server served); off needs nothing. It stays disabled while the vendor's
   * own automation is not running, unless it is on, so it can always be turned off.
   */
  function autonomousSwitch(entry, cardId) {
    if (!entry.autonomous_consent_text || entry.applies === false) return null;
    const name = entry.label;
    const suffix = entry.vendor === "workday" ? "" : `-${entry.vendor}`;
    const id = `hunter-portal-autonomous${suffix}`;
    const state = consentState(entry.autonomous_expires_at);
    const on = Boolean(entry.autonomous_enabled) && state !== "expired";
    const running = Boolean(entry.enabled && entry.available);
    const wrap = el("div", "hunter-portal-autonomous");
    wrap.dataset.vendor = entry.vendor;
    wrap.appendChild(el("h4", "hunter-subtitle", "Autonomous accounts"));
    const text = el("div", "hunter-consent-text", entry.autonomous_consent_text);
    text.id = `${id}-text`;
    text.tabIndex = 0;
    text.setAttribute("role", "region");
    text.setAttribute("aria-label", `${name} Autonomous account terms`);
    wrap.appendChild(text);

    let hint;
    if (!running && !on) hint = `Turn on ${name} automation above first.`;
    else if (entry.autonomous_enabled && entry.autonomous_expires_at) {
      hint = `${state === "expired" ? "Consent expired" : "Consent valid until"} ${formatDate(entry.autonomous_expires_at)}.`;
    } else if (entry.autonomous_enabled) hint = "Its wording changed: turn it on again to accept it.";
    else hint = "Off: Autonomous mode leaves these applications for you to approve.";
    const { row, box } = toggleRow("portal_autonomous", id, "Let Autonomous mode create employer accounts", hint, on);
    box.setAttribute("aria-describedby", `${text.id} ${id}-hint`);
    box.disabled = !running && !on;
    wrap.appendChild(row);
    const slot = el("div", "hunter-msg-slot");
    wrap.appendChild(slot);

    box.addEventListener("change", () =>
      busy(box, async () => {
        const wanted = box.checked;
        showMessage(slot, "");
        const result = await write(
          () =>
            send(`${API_BASE}/hunter/portal-automation/autonomous`, {
              method: "PUT",
              json: wanted
                ? { vendor: entry.vendor, enabled: true, consent_version: entry.autonomous_consent_version }
                : { vendor: entry.vendor, enabled: false },
            }),
          slot,
          name,
        );
        if (!result) {
          box.checked = !wanted;
          return;
        }
        await ctx.reload();
        announce(
          wanted
            ? `Autonomous mode may now create ${name} accounts for 30 days.`
            : `Autonomous mode will not create ${name} accounts.`,
          "ok",
        );
        keepFocus(id, cardId);
      }),
    );
    return wrap;
  }

  /** Every offered vendor's card, Workday first. */
  function consentCards(status) {
    return portalEntries(status).map((entry) => consentCard(status, entry));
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
      account.bot_access_enabled,
    );
    const checks = [];
    checks.push(
      account.last_status_check_at ? `Last checked ${formatDate(account.last_status_check_at)}` : "Not checked yet",
    );
    if (account.status_checks_enabled && account.next_status_check_at) {
      checks.push(`next check ${formatDate(account.next_status_check_at)}`);
    }
    const status = toggleRow(
      "status_checks",
      `hunter-status-checks-${account.id}`,
      "Check application status daily",
      `${checks.join(", ")}.`,
      account.status_checks_enabled,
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
        }),
      );
    };
    flip(
      bot.box,
      (enabled) =>
        send(`${API_BASE}/hunter/vault/accounts/${account.id}/bot-access`, { method: "POST", json: { enabled } }),
      (enabled) => (enabled ? "Hunter may sign in to this account." : "Hunter will not sign in to this account."),
    );
    flip(
      status.box,
      (enabled) =>
        send(`${API_BASE}/hunter/vault/accounts/${account.id}/status-checks`, { method: "PATCH", json: { enabled } }),
      (enabled) => (enabled ? "Daily status checks are on." : "Daily status checks are off."),
    );
    wrap.append(bot.row, status.row);
    return wrap;
  }

  return { consentCard, consentCards, accountControls };
}
