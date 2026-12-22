/**
 * The automation pieces of the Profile tab (R84), drawn by hunter-profile.js:
 *
 * - `termsDialog()`: the terms of automatic submission and the
 *   `automation_terms_ack` checkbox, shown before turning an auto mode on and
 *   before "Confirm again". It resolves true only with the box ticked; the
 *   step-up (hunter-stepup.js) follows when the server asks for it.
 * - `automationPanel()`: the worker chip, the consent chip with its expiry and
 *   "Confirm again", the warm-up count, the paused banner with its reason in
 *   words and "Resume", and "Pause everything" whenever the mode is not
 *   copilot. Every chip says its state in text, not colour alone.
 *   In Autonomous mode it also lists what still waits for the owner
 *   (`waitingList()`, spec 2026-10-28 R21).
 * - `pacePreview()`: the next slot and today's count, for "Pace & budget".
 *
 * `status` is `GET /hunter/automation/status`, or null when it could not be
 * read: then the auto modes stay unavailable and only the profile's own pause
 * is shown.
 */

import { el, badge, formatDate } from "../admin-ui.js";
import { button, message, showMessage } from "./hunter-api.js";
import { createModal } from "./hunter-stepup.js";
import { APPLY_MODES, CONSENT_STATES, PAUSE_REASONS, VENDORS, WORKER_STATES, label } from "./hunter-labels.js";
import { consentState } from "./hunter-portal.js";

export const AUTO_MODES = new Set(["auto_strong", "auto_all", "autonomous"]);

export const isAutoMode = (mode) => AUTO_MODES.has(mode);

const TERMS = [
  "Hunter submits applications for you on employers' sites, in your name, at the pace and within the limits you set here.",
  "It submits only what passes every check: resume changes verified against your own resume, every question answered from your saved answers, and, for Auto (strong fits), a fit score at or above your minimum. Anything else waits for you.",
  "Autonomous is the one exception: at or above your minimum fit score it also submits resumes with claims you have not confirmed, and logs every such claim on the application.",
  "The first submissions after you turn this on still wait for your approval (the warm-up).",
  "Your consent lasts 30 days. After that Hunter goes back to asking you each time until you confirm it again.",
  "Pause everything stops it at once. You remain responsible for what is sent in your name.",
];

/** The terms with their checkbox. Resolves true when the box is ticked and
 *  Continue pressed; false on Cancel or Escape. */
export function termsDialog({ mode = null, again = false } = {}) {
  return new Promise((resolve) => {
    let accepted = false;
    const title = again ? "Confirm automatic submission again" : "Turn on automatic submission?";
    const modal = createModal({ id: "hunter-auto-terms", title, onClose: () => resolve(accepted) });
    const form = el("form", "hunter-form");
    form.noValidate = true;
    if (mode && APPLY_MODES[mode]) {
      form.appendChild(el("p", "hunter-hint", `${APPLY_MODES[mode].label}: ${APPLY_MODES[mode].description}`));
    }
    const terms = el("ul", "hunter-terms");
    for (const line of TERMS) terms.appendChild(el("li", "", line));
    const row = el("label", "hunter-check");
    const box = el("input");
    box.type = "checkbox";
    box.name = "automation_terms_ack";
    box.id = "hunter-auto-terms-ack";
    row.append(
      box,
      el("span", "hunter-check-label", "I have read these terms and want Hunter to submit applications for me."),
    );
    const error = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const cancel = button("Cancel", { iconName: "times" });
    const go = button(again ? "Confirm" : "Continue", { variant: "primary", iconName: "check", type: "submit" });
    actions.append(cancel, go);
    form.append(terms, row, error, actions);
    modal.body.appendChild(form);

    cancel.addEventListener("click", () => modal.close());
    box.addEventListener("change", () => {
      if (box.checked) {
        box.removeAttribute("aria-invalid");
        showMessage(error, "");
      }
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!box.checked) {
        box.setAttribute("aria-invalid", "true");
        showMessage(error, "Tick the box to accept the terms of automatic submission.", "error");
        box.focus();
        return;
      }
      accepted = true;
      modal.close();
    });
    modal.show();
    box.focus();
  });
}

/** "online" | "offline" | "disabled" */
export function workerState(status) {
  if (!status?.worker_enabled) return "disabled";
  return status.worker_online ? "online" : "offline";
}

function workerChip(status) {
  const state = workerState(status);
  const node = el("span", "hunter-auto-chip");
  node.dataset.worker = state;
  node.appendChild(badge(label(WORKER_STATES, state), WORKER_STATES[state].tone, state === "online" ? "robot" : null));
  if (state === "offline" && status.last_ping_at) {
    node.appendChild(el("span", "hunter-hint", `Last seen ${formatDate(status.last_ping_at)}`));
  }
  return node;
}

function consentChip(status) {
  const state = Object.hasOwn(CONSENT_STATES, status.consent_state) ? status.consent_state : "expired";
  const node = el("span", "hunter-auto-chip");
  node.dataset.consent = state;
  node.appendChild(
    badge(label(CONSENT_STATES, state), CONSENT_STATES[state].tone, state === "ok" ? "circle-check" : null),
  );
  if (status.consent_expires_at) {
    const verb = state === "expired" ? "Expired" : "Expires";
    node.appendChild(el("span", "hunter-hint", `${verb} ${formatDate(status.consent_expires_at)}`));
  }
  return node;
}

/** Why Hunter is paused, in words. */
export function pausedText(pausedAt, reason) {
  const why = reason ? label(PAUSE_REASONS, reason) : "you paused Hunter";
  return `Paused since ${formatDate(pausedAt, { time: false })}: ${why}.`;
}

/**
 * The automation section. `handlers`: { onPause(btn, slot), onResume(btn,
 * slot), onConfirm(btn, slot) }. Returns the node; its `.hunter-msg-slot`
 * takes any error the three actions hit. `discovery` is
 * `GET /hunter/discovery/status`, or null when it could not be read.
 */
export function automationPanel(status, profile, handlers, discovery = null) {
  const section = el("section", "hunter-automation");
  section.id = "hunter-automation";
  const heading = el("h3", "hunter-subtitle", "Automatic submission");
  heading.id = "hunter-automation-title";
  section.setAttribute("aria-labelledby", heading.id);
  section.appendChild(heading);
  const slot = el("div", "hunter-msg-slot");

  const pausedAt = status ? status.paused_at : profile.paused_at;
  const reason = status ? status.paused_reason : profile.paused_reason;
  if (pausedAt) {
    const banner = el("div", "hunter-paused");
    banner.appendChild(message(pausedText(pausedAt, reason), "warn"));
    if (reason !== "account_inactive") {
      const resume = button("Resume", { variant: "primary", iconName: "play" });
      resume.id = "hunter-auto-resume";
      resume.addEventListener("click", () => handlers.onResume(resume, slot));
      banner.appendChild(resume);
    }
    section.appendChild(banner);
  }

  const chips = el("div", "hunter-auto-chips");
  chips.appendChild(workerChip(status));
  const auto = isAutoMode(profile.apply_mode);
  if (status?.worker_enabled && (auto || profile.auto_mode_confirmed_at)) chips.appendChild(consentChip(status));
  section.appendChild(chips);

  if (!status?.worker_enabled) {
    section.appendChild(
      el(
        "p",
        "hunter-hint",
        "This server does not submit applications automatically yet. Hunter prepares them and you submit.",
      ),
    );
  }
  const warmup = Number(status?.warmup_remaining ?? profile.warmup_remaining ?? 0);
  if (status?.worker_enabled && warmup > 0) {
    section.appendChild(
      el(
        "p",
        "hunter-hint",
        `Warm-up: the next ${warmup} automatic ${warmup === 1 ? "submission waits" : "submissions wait"} for your approval.`,
      ),
    );
  }

  const actions = el("div", "hunter-action-row");
  if (status?.worker_enabled && auto) {
    const again = button("Confirm again", { iconName: "shield-halved" });
    again.id = "hunter-auto-confirm";
    again.addEventListener("click", () => handlers.onConfirm(again, slot));
    actions.appendChild(again);
  }
  if (profile.apply_mode !== "copilot" && !pausedAt) {
    const pause = button("Pause everything", { iconName: "pause" });
    pause.id = "hunter-auto-pause";
    pause.addEventListener("click", () => handlers.onPause(pause, slot));
    actions.appendChild(pause);
  }
  if (actions.childNodes.length) section.appendChild(actions);
  if (profile.apply_mode === "autonomous") {
    const waits = waitingList(status, discovery);
    if (waits) section.appendChild(waits);
  }
  section.appendChild(slot);
  return section;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Spec 2026-10-28, R21: what Autonomous mode still leaves for the owner. The
 * employer match's counts come from `GET /hunter/discovery/status`
 * (`employer_match`), the portal opt-ins from `GET /hunter/automation/status`:
 * a vendor whose automation runs but whose Autonomous accounts switch is off,
 * or whose consent to it has lapsed. Null when nothing waits or neither could
 * be read.
 */
export function waitingList(status, discovery) {
  const items = [];
  const match = discovery?.employer_match;
  if (match?.enabled) {
    const unmatched = Number(match.unmatched || 0);
    const late = Number(match.late || 0);
    const matched = Number(match.matched_7d || 0);
    if (unmatched) {
      items.push(
        `${plural(unmatched, "LinkedIn/Indeed job", "LinkedIn/Indeed jobs")} Hunter could not find on an employer site.`,
      );
    }
    if (late) items.push(`${late} found on the employer site but already tailored for LinkedIn.`);
    if (matched) items.push(`${matched} matched this week.`);
  }
  const vendors = Array.isArray(status?.portal_vendors) ? status.portal_vendors : [];
  for (const entry of vendors) {
    if (!entry?.vendor || entry.applies === false || !entry.enabled || !entry.available) continue;
    if (!entry.autonomous_consent_text) continue;
    const name = entry.label || label(VENDORS, entry.vendor);
    if (!entry.autonomous_enabled)
      items.push(`${name}: Autonomous accounts are off, so its jobs wait for your approval.`);
    else if (consentState(entry.autonomous_expires_at) === "expired") {
      items.push(`${name}: your consent to Autonomous accounts has lapsed. Confirm it again in Vault.`);
    }
  }
  if (!items.length) return null;
  const wrap = el("div", "hunter-auto-waits");
  wrap.id = "hunter-auto-waits";
  const heading = el("h4", "hunter-subtitle", "Still waiting for you");
  heading.id = "hunter-auto-waits-title";
  const list = el("ul", "hunter-terms");
  list.setAttribute("aria-labelledby", heading.id);
  for (const text of items) list.appendChild(el("li", "", text));
  wrap.append(heading, list);
  return wrap;
}

/** The next slot and today's count, from the saved settings. */
export function pacePreview(status, profile) {
  const node = el("div", "hunter-pace-preview");
  node.id = "hunter-pace-preview";
  if (!status) return node;
  const next = status.next_slot
    ? `Next submission slot: ${formatDate(status.next_slot)}.`
    : "No submission slot is open under these settings.";
  node.append(
    el("p", "hunter-hint", next),
    el(
      "p",
      "hunter-hint",
      `Submitted automatically today: ${Number(status.clicks_today || 0)} of ${profile.pace_max_per_day}.`,
    ),
    el("p", "hunter-hint", "This preview uses your saved settings. Save to update it."),
  );
  return node;
}
