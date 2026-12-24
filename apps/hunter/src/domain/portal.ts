/**
 * The portal pieces of Vault, as the old page worded and decided them
 * (ported from `frontend/js/hunter/hunter-portal.js`): one consent card per portal vendor, the switch
 * that lets Autonomous mode create employer accounts, and the two switches of a Workday
 * account. The consent's state is `portalConsentState` in `automation.ts`, shared with
 * Profile. No React: the page draws what these say.
 */
import type { AutomationStatus, PortalAccount, PortalVendorStatus } from "@/api/types";
import { momentOf } from "@/lib/dates";
import { portalConsentState } from "./automation";
import type { Tone } from "./labels";
import { vendorLabel } from "./labels";

/** One vendor's card, as the status offers it. Workday's comes from the status's own fields. */
export type PortalEntry = Omit<PortalVendorStatus, "autonomous_enabled" | "autonomous_consent_text"> & {
  autonomous_enabled?: boolean;
  autonomous_consent_text?: string;
};

/** Workday's card is offered while the operator has it on, or the user opted in (so they can always turn it off). */
export const showsConsentCard = (status: AutomationStatus | null | undefined): boolean =>
  Boolean(status && (status.portal_automation_offered || status.portal_automation_enabled));

/**
 * One entry per portal vendor whose card is offered, Workday first. Workday's comes from the
 * status's Phase 2 fields, and its Autonomous accounts from its `portal_vendors` entry. Every
 * other vendor's from its entry, while the operator offers it or the user opted in.
 */
export function portalEntries(status: AutomationStatus | null | undefined): PortalEntry[] {
  if (!status) return [];
  const listed = Array.isArray(status.portal_vendors) ? status.portal_vendors.filter((entry) => entry?.vendor) : [];
  const workday = listed.find((entry) => entry.vendor === "workday");
  const entries: PortalEntry[] = [];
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
      autonomous_consent_version: null,
      autonomous_expires_at: null,
    });
  }
  const first = entries[0];
  if (first && workday) {
    Object.assign(first, {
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

/** What the switch lets Hunter do, in words. */
export function purposeOf(entry: Pick<PortalEntry, "vendor" | "applies" | "label">): string {
  if (entry.vendor === "workday") {
    return "With this on, Hunter can create Workday accounts in your name and apply through them, using the passwords kept below.";
  }
  if (entry.applies === false) {
    return `With this on, Hunter signs in to ${entry.label} only to read your application statuses. It never applies through it.`;
  }
  return `With this on, Hunter can sign in to ${entry.label} in your name and apply through it, using the accounts kept below.`;
}

/** Element ids: Workday keeps the old page's; another vendor's carry its name. */
export function consentIds(vendor: string) {
  const suffix = vendor === "workday" ? "" : `-${vendor}`;
  return {
    card: `hunter-portal-consent${suffix}`,
    text: `hunter-portal-consent${suffix}-text`,
    ack: `hunter-portal-consent${suffix}-ack`,
    enable: `hunter-portal-enable${suffix}`,
    confirm: `hunter-portal-confirm${suffix}`,
    disable: `hunter-portal-disable${suffix}`,
    autonomous: `hunter-portal-autonomous${suffix}`,
  };
}

export const ACCEPT = "I have read this and accept it";

export interface ConsentCard {
  title: string;
  /** On, on but not running, or off. */
  badge: { text: string; tone: Tone };
  isExperimental: boolean;
  /** "Consent valid until …" or "Consent expired …", or null without a date. */
  expiry: string | null;
  purpose: string;
  experimentalNote: string | null;
  /** Why an enabled vendor is not running, or null. */
  warning: string | null;
  termsLabel: string;
  /**
   * The box and Enable or "Confirm again": off, or on with the consent lapsing within 5 days
   * or lapsed. With the operator's switch off no consent can help, so neither is offered.
   */
  asksConsent: boolean;
  /** "Enable" or "Confirm again". */
  consentAction: string;
  /** Its name for a screen reader, where a page has several; null for Workday's. */
  consentActionLabel: string | null;
  canDisable: boolean;
  disableLabel: string | null;
}

/** One vendor's card, in words. */
export function consentCard(
  status: Pick<AutomationStatus, "portal_automation_offered">,
  entry: PortalEntry,
  now = Date.now(),
): ConsentCard {
  const name = entry.label;
  const isWorkday = entry.vendor === "workday";
  const enabled = Boolean(entry.enabled);
  const available = Boolean(entry.available);
  const offered = status.portal_automation_offered !== false;
  const state = portalConsentState(entry.consent_expires_at, now);
  let badge: { text: string; tone: Tone } = { text: "Off", tone: "muted" };
  if (enabled && available) badge = { text: "On", tone: "ok" };
  else if (enabled) badge = { text: "On, but not running", tone: "warn" };
  let warning: string | null = null;
  if (enabled && !available) {
    warning =
      offered && state === "expired"
        ? `Your consent has lapsed or its wording changed, so Hunter does not use ${name}. Read it again and confirm below.`
        : `${name} automation is switched off on this server, so Hunter does not use it. Your choice is kept for when it is back.`;
  }
  const consentAction = enabled ? "Confirm again" : "Enable";
  return {
    title: `${name} automation`,
    badge,
    isExperimental: Boolean(entry.experimental),
    expiry: entry.consent_expires_at
      ? `${state === "expired" ? "Consent expired" : "Consent valid until"} ${momentOf(entry.consent_expires_at) ?? "—"}`
      : null,
    purpose: purposeOf(entry),
    experimentalNote: entry.experimental
      ? `Experimental: Hunter's ${name} steps follow its public documentation and have not been tried on every employer's site. Check each application it sends.`
      : null,
    warning,
    termsLabel: `${name} automation terms`,
    asksConsent: offered && (!enabled || state !== "ok"),
    consentAction,
    consentActionLabel: isWorkday ? null : `${consentAction}: ${name} automation`,
    canDisable: enabled,
    disableLabel: isWorkday ? null : `Disable ${name} automation`,
  };
}

export const EXPERIMENTAL = "Experimental";

/** Enable with the box not ticked. */
export const tickFirst = (name: string): string => `Tick the box to accept the ${name} terms first.`;

export interface AutonomousSwitch {
  id: string;
  heading: string;
  text: string;
  termsLabel: string;
  label: string;
  hint: string;
  isOn: boolean;
  /** While the vendor's own automation is not running, unless it is on: it can always be turned off. */
  isDisabled: boolean;
}

export const AUTONOMOUS_LABEL = "Let Autonomous mode create employer accounts";

/**
 * "Let Autonomous mode create employer accounts", under a vendor that applies and has its own
 * consent for it. Null for one that has not. On needs a step-up, with the version served.
 */
export function autonomousSwitch(entry: PortalEntry, now = Date.now()): AutonomousSwitch | null {
  if (!entry.autonomous_consent_text || entry.applies === false) return null;
  const name = entry.label;
  const state = portalConsentState(entry.autonomous_expires_at, now);
  const isOn = Boolean(entry.autonomous_enabled) && state !== "expired";
  const running = Boolean(entry.enabled && entry.available);
  let hint: string;
  if (!running && !isOn) hint = `Turn on ${name} automation above first.`;
  else if (entry.autonomous_enabled && entry.autonomous_expires_at) {
    hint = `${state === "expired" ? "Consent expired" : "Consent valid until"} ${momentOf(entry.autonomous_expires_at) ?? "—"}.`;
  } else if (entry.autonomous_enabled) hint = "Its wording changed: turn it on again to accept it.";
  else hint = "Off: Autonomous mode leaves these applications for you to approve.";
  return {
    id: consentIds(entry.vendor).autonomous,
    heading: "Autonomous accounts",
    text: entry.autonomous_consent_text,
    termsLabel: `${name} Autonomous account terms`,
    label: AUTONOMOUS_LABEL,
    hint,
    isOn,
    isDisabled: !running && !isOn,
  };
}

/** `PUT /portal-automation` and `/portal-automation/autonomous`: the version goes only with an "on". */
export const switchBody = (vendor: string, enabled: boolean, version: string | null | undefined) =>
  enabled ? { vendor, enabled: true, consent_version: version } : { vendor, enabled: false };

/**
 * What a refusal says. The two portal sentences name Workday, so another vendor's are worded
 * for it.
 */
export function portalRefusal(code: string | null, message: string, name: string): string {
  if (name !== "Workday" && code === "portal_automation_disabled")
    return `${name} automation is switched off on this server.`;
  if (name !== "Workday" && code === "portal_consent_required") {
    return `Read and accept the ${name} terms below before turning this on.`;
  }
  return message;
}

/** What each change says once it is done. */
export const DONE = {
  enabled: (name: string) => `${name} automation is on.`,
  confirmed: (name: string) => `${name} consent confirmed for another 30 days.`,
  disabled: (name: string) => `${name} automation is off.`,
  autonomous: (name: string, isOn: boolean) =>
    isOn
      ? `Autonomous mode may now create ${name} accounts for 30 days.`
      : `Autonomous mode will not create ${name} accounts.`,
  botAccess: (isOn: boolean) =>
    isOn ? "Hunter may sign in to this account." : "Hunter will not sign in to this account.",
  statusChecks: (isOn: boolean) => (isOn ? "Daily status checks are on." : "Daily status checks are off."),
};

/** Only a Workday account has its two switches. */
export const hasAccountSwitches = (account: Pick<PortalAccount, "vendor">): boolean => account.vendor === "workday";

export interface AccountSwitch {
  name: "bot_access" | "status_checks";
  id: string;
  label: string;
  hint: string;
  isOn: boolean;
}

/** "Let Hunter sign in" (on needs a step-up) and "Check application status daily", with the last and next check. */
export function accountSwitches(
  account: Pick<
    PortalAccount,
    "id" | "bot_access_enabled" | "status_checks_enabled" | "last_status_check_at" | "next_status_check_at"
  >,
): [AccountSwitch, AccountSwitch] {
  const checks = [
    account.last_status_check_at ? `Last checked ${momentOf(account.last_status_check_at) ?? "—"}` : "Not checked yet",
  ];
  if (account.status_checks_enabled && account.next_status_check_at) {
    checks.push(`next check ${momentOf(account.next_status_check_at) ?? "—"}`);
  }
  return [
    {
      name: "bot_access",
      id: `hunter-bot-${account.id}`,
      label: "Let Hunter sign in",
      hint: "Hunter signs in once per attempt, never retries a failed sign-in, and stops at any code or CAPTCHA.",
      isOn: Boolean(account.bot_access_enabled),
    },
    {
      name: "status_checks",
      id: `hunter-status-checks-${account.id}`,
      label: "Check application status daily",
      hint: `${checks.join(", ")}.`,
      isOn: Boolean(account.status_checks_enabled),
    },
  ];
}
