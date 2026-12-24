/**
 * Vault, as the old page worded and decided it (ported from `frontend/js/hunter/hunter-vault.js`): the
 * accounts in words, the add and rotate forms and what they need, the reveal's countdown and
 * the export's warning. No React, and no password: those stay in the page that shows them.
 */
import type { NewPortalAccount, PortalAccount } from "@/api/types";
import { dayOf } from "@/lib/dates";
import { label, PORTAL_STATES, type Tone, vendorLabel } from "./labels";

/** How long a revealed password stays on the page. */
export const REMASK_MS = 30_000;
export const TICK_MS = 1_000;

export const countdownText = (seconds: number): string => `Hides in ${seconds} s`;

/**
 * The countdown `elapsed` milliseconds after the reveal: 30 at first, 1 in its last second,
 * null once the password has to be gone. Every step is timed from the reveal, so none drifts.
 */
export function countdownAt(elapsed: number): string | null {
  if (elapsed >= REMASK_MS) return null;
  return countdownText(Math.round(REMASK_MS / TICK_MS) - Math.floor(Math.max(0, elapsed) / TICK_MS));
}

export const NOTICE_LEAD = "Who can see these: ";

export const PURPOSE =
  "Keep the logins you create on employer job portals in one place. Passwords are encrypted, " +
  "and showing or exporting one asks for your password and authenticator code.";

/** The vendors `PortalAccountIn.vendor` accepts, in words, in the old page's order. */
export const PORTAL_VENDORS: [vendor: string, name: string][] = [
  "workday",
  "greenhouse",
  "lever",
  "ashby",
  "icims",
  "taleo",
  "smartrecruiters",
  "successfactors",
  "oracle",
  "mygreenhouse",
  "other",
].map((key) => [key, vendorLabel(key)]);

/** Portals that sign in with an emailed code: an import may leave the password empty. */
const EMAIL_CODE_VENDORS = new Set(["oracle", "mygreenhouse"]);
export const signsInByEmail = (vendor: string): boolean => EMAIL_CODE_VENDORS.has(vendor);

export const passwordLabel = (vendor: string): string => (signsInByEmail(vendor) ? "Password (optional)" : "Password");

/** Why the password may be empty, or null where it may not. */
export const codeNote = (vendor: string): string | null =>
  signsInByEmail(vendor)
    ? `${vendorLabel(vendor)} signs you in with a code sent to your email, so you can leave the password empty.`
    : null;

/** Only accounts that are still there are listed. */
export const liveAccounts = (items: PortalAccount[]): PortalAccount[] => items.filter((account) => !account.purged_at);

// --- an account in the list ------------------------------------------------------------------

export const ACCOUNTS_TITLE = "Portal accounts";
export const NO_ACCOUNTS = "No portal accounts saved.";
export const ADD_TITLE = "Add a portal account";

/** The row's title: the company, else the portal's host, else the vendor. */
export const accountTitle = (account: Pick<PortalAccount, "company_name" | "tenant_host" | "vendor">): string =>
  account.company_name || account.tenant_host || vendorLabel(account.vendor);

/** What the row's buttons are named by: the company, else the sign-in email. */
export const accountName = (account: Pick<PortalAccount, "company_name" | "login_email">): string =>
  account.company_name || account.login_email;

/** The marks beside the title, in words. */
export function accountBadges(
  account: Pick<PortalAccount, "vendor" | "state" | "rotation_recommended">,
): { text: string; tone: Tone }[] {
  const badges: { text: string; tone: Tone }[] = [{ text: vendorLabel(account.vendor), tone: "info" }];
  if (account.state) {
    const state = Object.hasOwn(PORTAL_STATES, account.state) ? PORTAL_STATES[account.state] : undefined;
    badges.push({ text: label(PORTAL_STATES, account.state), tone: state?.tone ?? "muted" });
  }
  if (account.rotation_recommended) badges.push({ text: "Rotate recommended", tone: "warn" });
  return badges;
}

/** The lines under the title: the host, the sign-in, the last login. */
export function accountMeta(
  account: Pick<PortalAccount, "tenant_host" | "login_email" | "username" | "last_login_at">,
): string[] {
  const lines: string[] = [];
  if (account.tenant_host) lines.push(account.tenant_host);
  lines.push(account.username ? `${account.login_email} · ${account.username}` : account.login_email);
  lines.push(account.last_login_at ? `Last login ${dayOf(account.last_login_at) ?? "—"}` : "No login recorded");
  return lines;
}

export const MASKED = "••••••";
export const NO_PASSWORD = "No password stored";

export const ACTION_LABELS = {
  reveal: (name: string) => `Reveal the password for ${name}`,
  rotate: (name: string) => `Rotate the password for ${name}`,
  forget: (name: string) => `Forget ${name}`,
  copy: "Copy the password",
  hide: "Hide the password",
};

export const forgetQuestion = (name: string) => ({
  title: `Forget ${name}?`,
  body: "Hunter deletes this portal account and its stored password. The account on the employer's site is not touched.",
  confirm: "Forget account",
  isDestructive: true,
});

/** What the live region hears, and what each change says once it is done. */
export const SAID = {
  shown: "Password shown for 30 seconds.",
  hidden: "Password hidden again.",
  copied: "Copied.",
  noCopy: "Copy is not available here; select the text instead.",
  forgotten: "Account forgotten.",
  rotated: "Password rotated.",
  saved: "Portal account saved.",
} as const;

// --- adding an account, and rotating a password ------------------------------------------------

export const ADD_MODES: [mode: NewPortalAccount["mode"], text: string][] = [
  ["import", "I have a password"],
  ["generate", "Generate one for me"],
];

export const ADD_FIELDS = {
  mode: "How",
  vendor: "Portal",
  login_url: "Sign-in address",
  loginUrlHint: "Must be https.",
  loginUrlPlaceholder: "Portal sign-in address",
  login_email: "Sign-in email",
  username: "Username (if different)",
  company_name: "Company",
  save: "Save account",
} as const;

/** What each field may hold. The password's length is the server's. */
export const ADD_RULES = {
  login_url: { type: "url", isRequired: true },
  login_email: { type: "email", isRequired: true },
  username: { maxLength: 255 },
  company_name: { maxLength: 200 },
  password: { type: "password", maxLength: 256 },
} as const;

/** The add form, as typed. The password is not here: it stays in its field. */
export interface AccountDraft {
  mode: NewPortalAccount["mode"];
  vendor: string;
  login_url: string;
  login_email: string;
  username: string;
  company_name: string;
}

export const accountDraft = (): AccountDraft => ({
  mode: "import",
  vendor: "workday",
  login_url: "",
  login_email: "",
  username: "",
  company_name: "",
});

export type AccountField = "login_url" | "login_email" | "password";

export const ADD_PROBLEMS = {
  login_url: "The sign-in address must be a full https link.",
  login_email: "Enter the sign-in email.",
  password: "Enter the portal password, or choose to generate one.",
} as const;

/**
 * What to send, besides the password, or the first field that is wrong. `hasPassword`: one
 * was typed. An import needs it, unless the portal signs in by an emailed code.
 */
export function readAccount(
  draft: AccountDraft,
  hasPassword: boolean,
): { problem: { field: AccountField; text: string } } | { problem: null; account: NewPortalAccount } {
  let url: URL | null = null;
  try {
    url = new URL(draft.login_url.trim());
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:") return { problem: { field: "login_url", text: ADD_PROBLEMS.login_url } };
  if (!draft.login_email.trim()) return { problem: { field: "login_email", text: ADD_PROBLEMS.login_email } };
  if (draft.mode === "import" && !hasPassword && !signsInByEmail(draft.vendor)) {
    return { problem: { field: "password", text: ADD_PROBLEMS.password } };
  }
  const account: NewPortalAccount = {
    mode: draft.mode,
    vendor: draft.vendor,
    login_url: url.href,
    login_email: draft.login_email.trim(),
  };
  if (draft.username.trim()) account.username = draft.username.trim();
  if (draft.company_name.trim()) account.company_name = draft.company_name.trim();
  return { problem: null, account };
}

/** A typed password goes only with an import. */
export const sendsPassword = (mode: NewPortalAccount["mode"], password: string): boolean =>
  mode === "import" && password !== "";

export const ROTATE_MODES: [mode: "generate" | "import", text: string][] = [
  ["generate", "Generate a new password"],
  ["import", "I changed it myself"],
];

export const ROTATE_FIELDS = {
  mode: "Rotate",
  password: "New password",
  save: "Rotate",
  cancel: "Cancel",
} as const;

export const ROTATE_MISSING = "Enter the new password.";

// --- a generated password, shown once ------------------------------------------------------------

export const ONCE = {
  added: "Generated password",
  rotated: "New password",
  hint: "Set this on the portal now. It is shown once; after that it is only revealed through step-up.",
  field: "Generated password",
  show: "Show",
  hide: "Hide",
  showLabel: "Show the generated password",
  copyLabel: "Copy the generated password",
  done: "I have saved it",
} as const;

// --- the export --------------------------------------------------------------------------------

export const EXPORT_FILE = "hunter-portal-accounts.csv";
export const EXPORT_BUTTON = "Export CSV";

export const EXPORT_QUESTION = {
  title: "Export your portal passwords?",
  body:
    "The file holds every saved portal password in plain text. Anyone who opens it can sign in " +
    "to those portals. Keep it somewhere safe and delete it when you are done.",
  confirm: "Export passwords",
  isDestructive: true,
};

/** Said, as a warning, once the file is downloaded. */
export const EXPORTED = "Export downloaded. It holds passwords in plain text: delete it when done.";
