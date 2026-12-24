/**
 * Email, as the old page worded and decided it (ported from `frontend/js/hunter/hunter-mail.js`): the
 * four states and their words, the ways to connect and which is Recommended, the return from
 * a sign-in, and the words of recent mail. No React: the page draws what these say.
 */
import type { MailMessage, MailStatus } from "@/api/types";
import { mailClassLabel, mailProviderLabel, mailStateLabel, mailStateTone, OAUTH_REASONS, type Tone } from "./labels";

export const GMAIL = "gmail_oauth";
export const MICROSOFT = "ms_graph_oauth";
export const IMAP = "imap_app_password";
export const FORWARD = "forward_inbound";
export type Provider = typeof GMAIL | typeof MICROSOFT | typeof IMAP | typeof FORWARD;

/** `providers_available` keys: the server sends google, imap, forward and ms_graph_oauth. */
const AVAILABLE_KEYS: Record<Provider, string[]> = {
  [GMAIL]: ["gmail_oauth", "google"],
  [MICROSOFT]: ["ms_graph_oauth", "microsoft"],
  [IMAP]: ["imap_app_password", "imap"],
  [FORWARD]: ["forward_inbound", "forward"],
};

export const IMAP_PORT = 993;

/** What the IMAP form's fields may hold. */
export const IMAP_RULES = {
  username: { maxLength: 255 },
  app_password: { type: "password", maxLength: 256 },
} as const;

export const isAvailable = (available: Record<string, boolean> | null | undefined, provider: Provider): boolean =>
  AVAILABLE_KEYS[provider].some((key) => available?.[key] === true);

// --- the four states -------------------------------------------------------------------------

export type MailView = "none" | "pending" | "active" | "error";

/** Which of the four states `status` is in. `error` wins over `connected`. */
export function mailView(status: Pick<MailStatus, "state" | "connected"> | null | undefined): MailView {
  if (status?.state === "error") return "error";
  if (status?.state === "pending") return "pending";
  if (status?.state === "active" || status?.connected) return "active";
  return "none";
}

/** Each state's own heading. */
export const STATE_TITLES: Record<MailView, string> = {
  none: "Connect your email",
  pending: "Setup not finished",
  active: "Email connected",
  error: "Needs reconnecting",
};

/** The state beside the heading, in words and a tone. */
export function stateBadge(view: MailView, status: Pick<MailStatus, "state">): { text: string; tone: Tone } {
  if (view === "none") return { text: "Not connected", tone: "muted" };
  return {
    text: mailStateLabel(status.state || "active"),
    tone: mailStateTone(status.state || (view === "active" ? "active" : null)),
  };
}

export const NOTICE_LEAD = "Privacy and access: ";

/** `last_error_code` from the sync job: two named codes, else a class name, which earns only the general line. */
const SYNC_ERRORS: Record<string, string> = {
  grant_revoked: "Access to the mailbox was withdrawn, so Hunter can no longer read it.",
  no_refresh_token: "Google did not grant lasting access.",
  token_refresh_failed: "Hunter could not renew its access to the mailbox.",
  token_revoked: "Microsoft stopped the connection: reconnect.",
  graph_link_refused:
    "Microsoft sent a link to somewhere other than Microsoft Graph, so Hunter stopped. Reconnect to start again.",
};
const SYNC_GENERIC = "Hunter could not reach this mailbox.";

export const syncErrorText = (code: string | null | undefined): string =>
  (code && Object.hasOwn(SYNC_ERRORS, code) ? SYNC_ERRORS[code] : null) || SYNC_GENERIC;

/** Setup not finished. */
export const pendingText = (provider: string | null): string =>
  `You started connecting ${mailProviderLabel(provider)} but did not finish. Continue where you left off, or cancel and choose another way.`;

/** One fact of a connected mailbox: words, or a date for the page to write ("Not yet" without one). */
export type Fact = { term: string; text: string } | { term: string; date: string | null };

/** The facts of a connected mailbox. Forwarding is never checked, so it has no dates. */
export function activeFacts(status: MailStatus): Fact[] {
  const rows: Fact[] = [{ term: "Connected through", text: mailProviderLabel(status.provider) }];
  if (status.address) rows.unshift({ term: "Mailbox", text: status.address });
  if (status.provider !== FORWARD) {
    rows.push(
      { term: "Last checked", date: status.last_sync_at },
      { term: "Last successful check", date: status.last_success_at },
    );
  }
  return rows;
}

/** A date that is not there yet. */
export const NOT_YET = "Not yet";

/** The last check went wrong, on a mailbox that is still connected. Null when it did not. */
export const lastCheckWarning = (status: Pick<MailStatus, "last_error_code">): string | null =>
  status.last_error_code
    ? `The last check did not finish. ${syncErrorText(status.last_error_code)} Hunter tries again on its own.`
    : null;

/** Needs reconnecting: what was lost, and why. */
export function errorText(status: Pick<MailStatus, "address" | "provider" | "last_error_code">): string {
  const which = status.address
    ? `${status.address} (${mailProviderLabel(status.provider)})`
    : mailProviderLabel(status.provider);
  return `Hunter lost access to ${which}. ${syncErrorText(status.last_error_code)}`;
}

/** Reconnect restarts the provider's own way in. One this page does not know can only be disconnected. */
export const canReconnect = (status: Pick<MailStatus, "provider">): boolean =>
  [GMAIL, MICROSOFT, IMAP, FORWARD].includes(status.provider ?? "");
export const RECONNECT_HINT = "Reconnect to pick up where it stopped. Mail already matched stays.";
export const DISCONNECT_FIRST = "Disconnect it, then connect again.";

export const BUTTONS = {
  continue: "Continue",
  cancel: "Cancel setup",
  reconnect: "Reconnect",
  disconnect: "Disconnect",
} as const;

/** What to tell the user after a disconnect when the provider keeps its grant (Microsoft), else null. */
export function keptGrantNotice(
  status: Pick<MailStatus, "provider_revoked_on_disconnect" | "disconnect_notice"> | null | undefined,
): string | null {
  if (status?.provider_revoked_on_disconnect !== false) return null;
  return status.disconnect_notice || "Also remove Hunter from your account's connected apps at your mail provider.";
}

export const DISCONNECT_QUESTION = {
  title: "Disconnect this mailbox?",
  body: "Hunter stops reading this mailbox. Mail it already matched stays.",
  confirm: "Disconnect",
  isDestructive: true,
};

/** What each change says once it is done. */
export const DONE = {
  connected: "Mailbox connected.",
  forwarding: "Forwarding address ready.",
  disconnected: "Mailbox disconnected.",
  cancelled: "Setup cancelled.",
  /** A Cancel offered for a setup that has finished since, in another tab say. */
  finishedMeanwhile: "This mailbox finished connecting meanwhile, so nothing was cancelled.",
} as const;

/** "Mailbox disconnected." and, for a provider that keeps its grant, what is left to do there. */
export const disconnectedText = (notice: string | null, text: string = DONE.disconnected): string =>
  notice ? `${text} ${notice}` : text;

// --- the ways to connect ------------------------------------------------------------------------

export interface ProviderChoice {
  provider: Provider;
  title: string;
  hint: string;
  /** Can be used on this server. */
  isOn: boolean;
  isRecommended: boolean;
  /** Why it cannot, when it is not on. */
  why: string;
}

const CARDS: Record<Provider, { title: string; hint: string; off: string }> = {
  [GMAIL]: {
    title: "Gmail or Google Workspace",
    hint: "Sign in with Google and allow read-only access. Hunter reads replies from employers and never sends mail.",
    off: "Gmail sign-in is not set up on this server.",
  },
  [MICROSOFT]: {
    title: "Outlook or Microsoft 365",
    hint: "Sign in with Microsoft and allow read-only mail access. Hunter reads replies from employers and never sends mail.",
    off: "",
  },
  [IMAP]: {
    title: "IMAP mailbox",
    hint: "Any mailbox on a listed server, with an app password.",
    off: "IMAP is not set up on this server.",
  },
  [FORWARD]: {
    title: "Forwarding only",
    hint: "Hunter gives you an address; you forward job mail to it. Nothing reads your inbox.",
    off: "Forwarding is not set up on this server.",
  },
};

export const NO_IMAP_HOSTS = "No mail servers are allowed on this server yet.";

export const CONNECT_INTRO =
  "Hunter reads replies from employers so it can suggest status changes. Choose one way to connect.";

/** Each way's button. */
export const CONNECT_BUTTONS: Record<Provider, string> = {
  [GMAIL]: "Connect Gmail",
  [MICROSOFT]: "Connect Outlook",
  [IMAP]: "Connect IMAP",
  [FORWARD]: "Get a forwarding address",
};

/**
 * The ways to connect, those that work first, the first of them Recommended. Outlook is
 * listed only when the server offers it; the others always are, one that does not work
 * disabled with its reason. IMAP works only with a server to connect to.
 */
export function providerChoices(
  status: Pick<MailStatus, "providers_available" | "imap_allowed_hosts">,
): ProviderChoice[] {
  const available = status.providers_available || {};
  const hosts = status.imap_allowed_hosts || [];
  const on: Record<Provider, boolean> = {
    [GMAIL]: isAvailable(available, GMAIL),
    [MICROSOFT]: isAvailable(available, MICROSOFT),
    [IMAP]: isAvailable(available, IMAP) && hosts.length > 0,
    [FORWARD]: isAvailable(available, FORWARD),
  };
  const order: Provider[] = [GMAIL, ...(on[MICROSOFT] ? [MICROSOFT as Provider] : []), IMAP, FORWARD];
  const recommended = order.find((key) => on[key]) ?? null;
  const ranked = [...order.filter((key) => on[key]), ...order.filter((key) => !on[key])];
  return ranked.map((provider) => ({
    provider,
    title: CARDS[provider].title,
    hint: CARDS[provider].hint,
    isOn: on[provider],
    isRecommended: provider === recommended,
    why: provider === IMAP && isAvailable(available, IMAP) ? NO_IMAP_HOSTS : CARDS[provider].off,
  }));
}

export const RECOMMENDED = "Recommended";

/** The IMAP form. */
export const IMAP_FORM = {
  host: "Mail server",
  username: "Username",
  usernameHint: "Usually your full email address.",
  password: "App password",
  passwordHint: "An app-specific password, not your main account password.",
  missing: "Choose a server and enter the username and app password.",
} as const;

/** The server to start the form on: the one given when it is allowed, else the first. */
export const imapHost = (hosts: string[], host: string | null = null): string =>
  host && hosts.includes(host) ? host : hosts[0] || "";

/** Which field to go to when the form is not complete, or null when it is. */
export function imapMissing(host: string, username: string, password: string): "username" | "password" | null {
  if (host && username.trim() && password) return null;
  return username.trim() ? "password" : "username";
}

// --- signing in at Google or Microsoft, and coming back ----------------------------------------

export const BAD_SIGN_IN_LINK = "The server did not return a usable sign-in link. Try again.";

/**
 * Where each provider's sign-in is: the hosts of the server's `GOOGLE_AUTH_URL` and
 * `MICROSOFT_LOGIN` (`server/services/hunter/mail_connect.py`).
 */
export const SIGN_IN_HOSTS: Record<typeof GMAIL | typeof MICROSOFT, string> = {
  [GMAIL]: "accounts.google.com",
  [MICROSOFT]: "login.microsoftonline.com",
};

/**
 * Where to send the browser: the server's link, only when it is https on the provider's own
 * sign-in host, with no port and no user in it. A tampered or misconfigured answer goes nowhere.
 */
export function signInTarget(provider: typeof GMAIL | typeof MICROSOFT, authUrl: unknown): string | null {
  try {
    const target = new URL(String(authUrl));
    const isProviders =
      target.protocol === "https:" &&
      target.hostname === SIGN_IN_HOSTS[provider] &&
      target.port === "" &&
      target.username === "" &&
      target.password === "";
    return isProviders ? target.href : null;
  } catch {
    return null;
  }
}

export const OAUTH_GENERIC = "Something went wrong at sign-in. Try again.";

/**
 * What a sign-in came back with (`?mail=connected`, or `?mail=error&reason=`), and the query
 * without those two. Null `said` when the address has no `mail`. An error is also shown on
 * the page, until it is next loaded.
 */
export function mailReturn(search: string): { said: { text: string; tone: "ok" | "error" } | null; rest: string } {
  const params = new URLSearchParams(search);
  const outcome = params.get("mail");
  if (!outcome) return { said: null, rest: search };
  const reason = params.get("reason");
  params.delete("mail");
  params.delete("reason");
  const query = params.toString();
  const rest = query ? `?${query}` : "";
  if (outcome === "connected") return { said: { text: DONE.connected, tone: "ok" }, rest };
  const why = reason && Object.hasOwn(OAUTH_REASONS, reason) ? OAUTH_REASONS[reason] : OAUTH_GENERIC;
  return { said: { text: `Your mailbox was not connected. ${why}`, tone: "error" }, rest };
}

// --- forwarding ------------------------------------------------------------------------------

export const FORWARD_BOX = {
  lead: "Forwarding address: ",
  copy: "Copy",
  copyLabel: "Copy forwarding address",
  copied: "Forwarding address copied.",
  /** The clipboard refused: the address is selected instead. */
  pressKeys: "Press Ctrl+C to copy.",
  selected: "Address selected. Press Ctrl+C to copy.",
  steps: [
    "In your mail settings, forward job mail to this address.",
    "Hunter reads what arrives and matches it to your applications.",
  ],
} as const;

// --- recent mail -------------------------------------------------------------------------------

export const MESSAGES_TITLE = "Recent mail";
export const NO_MESSAGES = "No mail from employers yet.";
export const MESSAGES_FAILED = "Could not load recent mail.";
export const MESSAGES_LOADED = "Recent mail loaded.";
export const RETRY = "Retry";

export interface MessageRow {
  subject: string;
  kind: string;
  /** "Sender not verified" when the sender's DKIM did not align. */
  warning: string | null;
  sender: string;
  received: string | null;
  excerpt: string | null;
  /** The job it was matched to. */
  jobId: string | null;
  openLabel: string;
}

export const OPEN_JOB = "View job";

/** One message, in words. The server redacted the subject and the excerpt; they go on the page as text. */
export function messageRow(item: MailMessage): MessageRow {
  const subject = item.subject_redacted || "(no subject)";
  return {
    subject,
    kind: mailClassLabel(item.message_class),
    warning: item.dkim_aligned ? null : "Sender not verified",
    sender: item.from_domain || "Unknown sender",
    received: item.received_at,
    excerpt: item.excerpt_redacted || null,
    jobId: item.application_id,
    openLabel: `View job for "${subject}"`,
  };
}
