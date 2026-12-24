/**
 * The modes and the automation part of Profile, as the old page worded and decided them
 * (ported from `frontend/js/hunter/hunter-profile.js`, `hunter-automation.js` and `consentState` in
 * `hunter-portal.js`). No React: the page draws what these say.
 */
import type { AutomationStatus, DiscoveryStatus, Profile } from "@/api/types";
import { dayOf, momentOf } from "@/lib/dates";
import { APPLY_MODES, CONSENT_STATES, label, PAUSE_REASONS, VENDORS, WORKER_STATES } from "./labels";

/** Every mode, in the order shown: Phase 1 first. */
export const MODES = Object.keys(APPLY_MODES);
export const PHASE_2_MODES = new Set(MODES.filter((mode) => APPLY_MODES[mode]?.phase === 2));
export const AUTO_MODES = new Set(["auto_strong", "auto_all", "autonomous"]);

/** Submits on its own, so it needs the terms and the step-up. */
export const isAutomatic = (mode: string | null | undefined): boolean =>
  Boolean(mode) && (AUTO_MODES.has(mode as string) || PHASE_2_MODES.has(mode as string));

/**
 * Whether choosing `next` over the saved mode shows the terms. Moving to Autonomous from
 * another automatic mode asks again: it is the one that sends unconfirmed claims.
 */
export const needsTerms = (next: string | null | undefined, saved: string | null | undefined): boolean =>
  isAutomatic(next) && (!isAutomatic(saved) || (next === "autonomous" && saved !== "autonomous"));

export interface ModeChoice {
  mode: string;
  label: string;
  description: string;
  isDisabled: boolean;
  /** "Phase 2" or "Unavailable", beside the name. */
  mark: string | null;
}

/**
 * The mode picker. With the worker on, all of them are in one group. Without it the
 * automatic ones sit disabled under "Coming later (Phase 2)".
 */
export function modeChoices(
  available: string[] | null | undefined,
  isWorkerOn: boolean,
): { now: ModeChoice[]; later: ModeChoice[] } {
  const allowed = new Set(available ?? []);
  const choice = (mode: string): ModeChoice => {
    const isLater = PHASE_2_MODES.has(mode) && !isWorkerOn;
    const isAllowed = allowed.has(mode) || (isWorkerOn && PHASE_2_MODES.has(mode));
    return {
      mode,
      label: APPLY_MODES[mode]?.label ?? mode,
      description: APPLY_MODES[mode]?.description ?? "",
      isDisabled: isLater || !isAllowed,
      mark: isLater ? "Phase 2" : allowed.has(mode) ? null : "Unavailable",
    };
  };
  if (isWorkerOn) return { now: MODES.map(choice), later: [] };
  return {
    now: MODES.filter((mode) => !PHASE_2_MODES.has(mode)).map(choice),
    later: MODES.filter((mode) => PHASE_2_MODES.has(mode)).map(choice),
  };
}

export const LATER_TITLE = "Coming later (Phase 2)";

// --- the terms ------------------------------------------------------------------------

export const TERMS = [
  "Hunter submits applications for you on employers' sites, in your name, at the pace and within the limits you set here.",
  "It submits only what passes every check: resume changes verified against your own resume, every question answered from your saved answers, and, for Auto (strong fits), a fit score at or above your minimum. Anything else waits for you.",
  "Autonomous is the one exception: at or above your minimum fit score it also submits resumes with claims you have not confirmed, and logs every such claim on the application.",
  "The first submissions after you turn this on still wait for your approval (the warm-up).",
  "Your consent lasts 30 days. After that Hunter goes back to asking you each time until you confirm it again.",
  "Pause everything stops it at once. You remain responsible for what is sent in your name.",
];

export const TERMS_ACK = "I have read these terms and want Hunter to submit applications for me.";
export const TERMS_UNTICKED = "Tick the box to accept the terms of automatic submission.";
export const NOT_TURNED_ON = "Automatic submission was not turned on.";

/** The dialog's title and button: before an automatic mode, or before "Confirm again". */
export const termsTitle = (isAgain: boolean): string =>
  isAgain ? "Confirm automatic submission again" : "Turn on automatic submission?";
export const termsButton = (isAgain: boolean): string => (isAgain ? "Confirm" : "Continue");

/** "Auto (everything): Submits every match without asking." above the terms, or null. */
export function termsMode(mode: string | null | undefined): string | null {
  const info = mode && Object.hasOwn(APPLY_MODES, mode) ? APPLY_MODES[mode] : undefined;
  return info ? `${info.label}: ${info.description}` : null;
}

// --- the worker, the consent and a pause ------------------------------------------------

export type WorkerState = "online" | "offline" | "disabled";

/** Without a status that could be read, the worker counts as not there. */
export function workerState(status: AutomationStatus | null | undefined): WorkerState {
  if (!status?.worker_enabled) return "disabled";
  return status.worker_online ? "online" : "offline";
}

export const workerText = (state: WorkerState): string => label(WORKER_STATES, state);
export const workerTone = (state: WorkerState): string => WORKER_STATES[state]?.tone ?? "muted";

/** "Last seen …" for a worker that has gone quiet. */
export function lastSeen(status: AutomationStatus | null | undefined): string | null {
  if (workerState(status) !== "offline" || !status?.last_ping_at) return null;
  return `Last seen ${momentOf(status.last_ping_at) ?? "—"}`;
}

export type ConsentState = "ok" | "expiring" | "expired";

/** A state the server sends that this page does not know reads as expired. */
export const consentOf = (status: Pick<AutomationStatus, "consent_state">): ConsentState =>
  Object.hasOwn(CONSENT_STATES, status.consent_state) ? status.consent_state : "expired";

export const consentText = (state: ConsentState): string => label(CONSENT_STATES, state);
export const consentTone = (state: ConsentState): string => CONSENT_STATES[state]?.tone ?? "danger";

/** "Expires …" or "Expired …", or null without a date. */
export function consentDate(status: Pick<AutomationStatus, "consent_state" | "consent_expires_at">): string | null {
  if (!status.consent_expires_at) return null;
  return `${consentOf(status) === "expired" ? "Expired" : "Expires"} ${momentOf(status.consent_expires_at) ?? "—"}`;
}

const EXPIRING_MS = 5 * 24 * 3_600_000;

/** A portal's consent, from when it lapses: five days before, it is expiring. */
export function portalConsentState(expiresAt: string | null | undefined, now = Date.now()): ConsentState {
  const time = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isNaN(time) || time <= now) return "expired";
  return time - now <= EXPIRING_MS ? "expiring" : "ok";
}

/** "Paused since 6 Oct 2026: several automatic submissions in a row went wrong." */
export function pausedText(pausedAt: string, reason: string | null | undefined): string {
  const why = reason ? label(PAUSE_REASONS, reason) : "you paused Hunter";
  return `Paused since ${dayOf(pausedAt) ?? "—"}: ${why}.`;
}

export interface Pause {
  text: string;
  /** Not when the account's lifecycle set it. */
  canResume: boolean;
}

/** The pause as the status has it, or as the profile has it when the status could not be read. */
export function pauseOf(status: AutomationStatus | null | undefined, profile: Profile): Pause | null {
  const at = status ? status.paused_at : profile.paused_at;
  const reason = status ? status.paused_reason : profile.paused_reason;
  if (!at) return null;
  return { text: pausedText(at, reason), canResume: reason !== "account_inactive" };
}

export interface AutomationParts {
  /** The consent's state is worth showing: an automatic mode, or one confirmed before. */
  showsConsent: boolean;
  /** "This server does not submit applications automatically yet…" */
  notice: string | null;
  warmup: string | null;
  canConfirmAgain: boolean;
  /** "Pause everything", outside Copilot and while not paused. */
  canPause: boolean;
}

export const NO_WORKER =
  "This server does not submit applications automatically yet. Hunter prepares them and you submit.";

/** What the automation section shows besides the pause and the waiting list. */
export function automationParts(status: AutomationStatus | null | undefined, profile: Profile): AutomationParts {
  const isOn = Boolean(status?.worker_enabled);
  const isAuto = AUTO_MODES.has(profile.apply_mode);
  const warmup = Number(status?.warmup_remaining ?? profile.warmup_remaining ?? 0);
  return {
    showsConsent: isOn && (isAuto || Boolean(profile.auto_mode_confirmed_at)),
    notice: isOn ? null : NO_WORKER,
    warmup:
      isOn && warmup > 0
        ? `Warm-up: the next ${warmup} automatic ${warmup === 1 ? "submission waits" : "submissions wait"} for your approval.`
        : null,
    canConfirmAgain: isOn && isAuto,
    canPause: profile.apply_mode !== "copilot" && !pauseOf(status, profile),
  };
}

/** What each change says once it is done. */
export const DONE = {
  pause: "Hunter is paused. Nothing is submitted until you resume.",
  resume: "Hunter resumed.",
  confirm: "Consent to automatic submission confirmed for another 30 days.",
} as const;

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * What Autonomous mode still leaves for the owner: the employer match's counts, and each
 * portal whose automation runs without its Autonomous accounts, or whose consent to them has
 * lapsed. Empty when nothing waits or neither status could be read.
 */
export function waitingList(
  status: AutomationStatus | null | undefined,
  discovery: DiscoveryStatus | null | undefined,
  now = Date.now(),
): string[] {
  const items: string[] = [];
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
    if (!entry.autonomous_enabled) {
      items.push(`${name}: Autonomous accounts are off, so its jobs wait for your approval.`);
    } else if (portalConsentState(entry.autonomous_expires_at, now) === "expired") {
      items.push(`${name}: your consent to Autonomous accounts has lapsed. Confirm it again in Vault.`);
    }
  }
  return items;
}

export const WAITING_TITLE = "Still waiting for you";

/** The next slot and today's count, from the saved settings. Empty without a status. */
export function pacePreview(status: AutomationStatus | null | undefined, profile: Pick<Profile, "pace_max_per_day">) {
  if (!status) return [];
  return [
    status.next_slot
      ? `Next submission slot: ${momentOf(status.next_slot) ?? "—"}.`
      : "No submission slot is open under these settings.",
    `Submitted automatically today: ${Number(status.clicks_today || 0)} of ${profile.pace_max_per_day}.`,
    "This preview uses your saved settings. Save to update it.",
  ];
}
