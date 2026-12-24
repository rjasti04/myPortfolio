import { describe, expect, it } from "vitest";
import {
  activeFacts,
  canReconnect,
  disconnectedText,
  errorText,
  GMAIL,
  imapHost,
  imapMissing,
  keptGrantNotice,
  lastCheckWarning,
  mailReturn,
  MICROSOFT,
  mailView,
  messageRow,
  NO_IMAP_HOSTS,
  OAUTH_GENERIC,
  pendingText,
  providerChoices,
  signInTarget,
  STATE_TITLES,
  stateBadge,
  syncErrorText,
} from "@/domain/mail";
import { mailClassLabel, mailStateLabel, mailStateTone, OAUTH_REASONS } from "@/domain/labels";
import { MAIL, MAIL_MESSAGES, mailStatus } from "../stand-in";

/* Ported from the old page's cases (`frontend/tests/hunter-mail.test.js`), as words and choices. */
const SNAKE = /\b[a-z]+_[a-z_]+\b/;

describe("the four states (R39)", () => {
  it("gives each of the four states its own heading", () => {
    expect(mailView(MAIL.none)).toBe("none");
    expect(mailView(MAIL.pending)).toBe("pending");
    expect(mailView(MAIL.active)).toBe("active");
    expect(mailView(MAIL.error)).toBe("error");
    expect(mailView({ ...MAIL.error, connected: true })).toBe("error");
    expect(mailView({ state: null, connected: true })).toBe("active");
    expect(new Set(Object.values(STATE_TITLES)).size).toBe(4);
    expect(STATE_TITLES).toEqual({
      none: "Connect your email",
      pending: "Setup not finished",
      active: "Email connected",
      error: "Needs reconnecting",
    });
  });

  it("words each state beside its heading, never by colour alone", () => {
    expect(stateBadge("none", MAIL.none)).toEqual({ text: "Not connected", tone: "muted" });
    expect(stateBadge("pending", MAIL.pending)).toEqual({ text: "Setup not finished", tone: "warn" });
    expect(stateBadge("active", MAIL.active)).toEqual({ text: "Connected", tone: "ok" });
    expect(stateBadge("active", { state: null })).toEqual({ text: "Connected", tone: "ok" });
    expect(stateBadge("error", MAIL.error)).toEqual({ text: "Needs reconnecting", tone: "danger" });
    expect(mailStateLabel("revoked")).toBe("Disconnected");
    expect(mailStateTone("weird")).toBe("muted");
  });

  it("shows a connected mailbox with its provider label and dates, never a raw code", () => {
    expect(activeFacts(MAIL.active)).toEqual([
      { term: "Mailbox", text: "sam@example.com" },
      { term: "Connected through", text: "Gmail" },
      { term: "Last checked", date: "2026-12-23T08:00:00Z" },
      { term: "Last successful check", date: "2026-12-23T08:00:00Z" },
    ]);
    expect(activeFacts(MAIL.forwarding)).toEqual([{ term: "Connected through", text: "Forwarding address" }]);
    expect(lastCheckWarning(MAIL.active)).toBeNull();
    expect(lastCheckWarning({ last_error_code: "TimeoutError" })).toBe(
      "The last check did not finish. Hunter could not reach this mailbox. Hunter tries again on its own.",
    );
  });

  it("says what a setup not finished, and a lost mailbox, are", () => {
    expect(pendingText("gmail_oauth")).toBe(
      "You started connecting Gmail but did not finish. Continue where you left off, or cancel and choose another way.",
    );
    expect(errorText(MAIL.error)).toBe(
      "Hunter lost access to sam@example.com (Gmail). Access to the mailbox was withdrawn, so Hunter can no longer read it.",
    );
    expect(errorText({ ...MAIL.error, address: null })).toMatch(/^Hunter lost access to Gmail\. /);
    expect(canReconnect(MAIL.error)).toBe(true);
    expect(canReconnect({ provider: "fastmail_jmap" })).toBe(false);
  });

  it("words token_revoked and graph_link_refused, and an exception's class name only as the general line", () => {
    expect(syncErrorText("token_revoked")).toBe("Microsoft stopped the connection: reconnect.");
    expect(syncErrorText("graph_link_refused")).toMatch(
      /^Microsoft sent a link to somewhere other than Microsoft Graph/,
    );
    expect(syncErrorText("ConnectionResetError")).toBe("Hunter could not reach this mailbox.");
    expect(syncErrorText(null)).toBe("Hunter could not reach this mailbox.");
  });
});

describe("the ways to connect", () => {
  it("marks the first available provider Recommended and puts it first", () => {
    let choices = providerChoices(MAIL.none);
    expect(choices.map(({ provider }) => provider)).toEqual(["gmail_oauth", "imap_app_password", "forward_inbound"]);
    expect(choices.filter(({ isRecommended }) => isRecommended).map(({ provider }) => provider)).toEqual([
      "gmail_oauth",
    ]);
    choices = providerChoices(mailStatus({ providers_available: { google: false, imap: true, forward: true } }));
    expect(choices.map(({ provider }) => provider)).toEqual(["imap_app_password", "forward_inbound", "gmail_oauth"]);
    expect(choices[0]?.isRecommended).toBe(true);
    expect(choices[1]?.isRecommended).toBe(false);
    expect(choices[2]).toMatchObject({ isOn: false, why: "Gmail sign-in is not set up on this server." });
  });

  it("shows no Outlook unless providers_available lists it, and then right after Gmail", () => {
    expect(providerChoices(MAIL.none).some(({ provider }) => provider === "ms_graph_oauth")).toBe(false);
    const both = providerChoices(MAIL.outlook);
    expect(both.map(({ provider }) => provider)).toEqual([
      "gmail_oauth",
      "ms_graph_oauth",
      "imap_app_password",
      "forward_inbound",
    ]);
    const outlookFirst = providerChoices(mailStatus({ providers_available: { google: false, ms_graph_oauth: true } }));
    expect(outlookFirst[0]).toMatchObject({
      provider: "ms_graph_oauth",
      isRecommended: true,
      title: "Outlook or Microsoft 365",
    });
  });

  it("offers IMAP only with an allowed server, and says which is missing", () => {
    const noHosts = providerChoices(mailStatus({ imap_allowed_hosts: [] })).find(
      ({ provider }) => provider === "imap_app_password",
    );
    expect(noHosts).toMatchObject({ isOn: false, why: NO_IMAP_HOSTS });
    const off = providerChoices(mailStatus({ providers_available: { google: true, imap: false } })).find(
      ({ provider }) => provider === "imap_app_password",
    );
    expect(off).toMatchObject({ isOn: false, why: "IMAP is not set up on this server." });
    expect(imapHost(["imap.gmail.com", "outlook.office365.com"], "outlook.office365.com")).toBe(
      "outlook.office365.com",
    );
    expect(imapHost(["imap.gmail.com"], "elsewhere.example")).toBe("imap.gmail.com");
    expect(imapHost([])).toBe("");
  });

  it("asks for the username, then the app password, before anything is sent", () => {
    expect(imapMissing("imap.gmail.com", " ", "")).toBe("username");
    expect(imapMissing("imap.gmail.com", "sam@example.com", "")).toBe("password");
    expect(imapMissing("", "sam@example.com", "app-password")).toBe("password");
    expect(imapMissing("imap.gmail.com", "sam@example.com", "app-password")).toBeNull();
  });

  it("sends the browser only to the provider's own https sign-in host", () => {
    const google = "https://accounts.google.com/o/oauth2/v2/auth?x=1";
    const microsoft = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1";
    expect(signInTarget(GMAIL, google)).toBe(google);
    expect(signInTarget(MICROSOFT, microsoft)).toBe(microsoft);
    for (const provider of [GMAIL, MICROSOFT] as const) {
      const other = provider === GMAIL ? microsoft : google;
      const host = provider === GMAIL ? "accounts.google.com" : "login.microsoftonline.com";
      // The other provider's host, a lookalike, a host inside it, another scheme, a port, a user.
      expect(signInTarget(provider, other)).toBeNull();
      expect(signInTarget(provider, `https://${host}.evil.example/auth`)).toBeNull();
      expect(signInTarget(provider, `https://evil.${host}/auth`)).toBeNull();
      expect(signInTarget(provider, `https://evil.example/${host}/auth`)).toBeNull();
      expect(signInTarget(provider, `http://${host}/auth`)).toBeNull();
      expect(signInTarget(provider, `https://${host}:8443/auth`)).toBeNull();
      expect(signInTarget(provider, `https://me@${host}/auth`)).toBeNull();
      expect(signInTarget(provider, "javascript:alert(1)")).toBeNull();
      expect(signInTarget(provider, undefined)).toBeNull();
    }
  });

  it("says what is left to do after disconnecting a provider that keeps its grant, and nothing more for Gmail", () => {
    expect(keptGrantNotice(MAIL.outlook)).toBe("Remove Hunter in your Microsoft account under Apps and services.");
    expect(keptGrantNotice({ provider_revoked_on_disconnect: false, disconnect_notice: null })).toBe(
      "Also remove Hunter from your account's connected apps at your mail provider.",
    );
    expect(keptGrantNotice(MAIL.active)).toBeNull();
    expect(keptGrantNotice(MAIL.none)).toBeNull();
    expect(disconnectedText(keptGrantNotice(MAIL.outlook))).toBe(
      "Mailbox disconnected. Remove Hunter in your Microsoft account under Apps and services.",
    );
    expect(disconnectedText(null)).toBe("Mailbox disconnected.");
  });
});

describe("coming back from a sign-in", () => {
  it("says how it went and takes mail and reason off the address", () => {
    expect(mailReturn("?mail=error&reason=denied&x=1")).toEqual({
      said: { text: `Your mailbox was not connected. ${OAUTH_REASONS.denied}`, tone: "error" },
      rest: "?x=1",
    });
    expect(mailReturn("?mail=connected")).toEqual({ said: { text: "Mailbox connected.", tone: "ok" }, rest: "" });
    expect(mailReturn("?x=1")).toEqual({ said: null, rest: "?x=1" });
    expect(mailReturn("")).toEqual({ said: null, rest: "" });
  });

  it("words each of the 8 OAuth reasons, and falls back for an unknown one", () => {
    const reasons = [
      "missing_state",
      "invalid_state",
      "denied",
      "not_permitted",
      "token_exchange_failed",
      "email_mismatch",
      "scope_mismatch",
      "no_refresh_token",
    ];
    expect(Object.keys(OAUTH_REASONS).sort()).toEqual([...reasons].sort());
    for (const reason of reasons) {
      const { said } = mailReturn(`?mail=error&reason=${reason}`);
      expect(said?.text, reason).toContain(OAUTH_REASONS[reason]);
      expect(said?.text).not.toMatch(SNAKE);
    }
    const unknown = mailReturn("?mail=error&reason=weird_new_code").said?.text;
    expect(unknown).toBe(`Your mailbox was not connected. ${OAUTH_GENERIC}`);
    expect(unknown).not.toMatch(/weird/);
    expect(mailReturn("?mail=error").said?.text).toMatch(/Something went wrong at sign-in/);
    expect(mailReturn("?mail=error&reason=constructor").said?.text).toMatch(/Something went wrong at sign-in/);
  });
});

describe("recent mail", () => {
  it("lists recent mail with its class, sender and date, and the job it belongs to", () => {
    const [first, second] = MAIL_MESSAGES.items.map(messageRow);
    expect(first).toMatchObject({
      subject: "Your application to Acme Analytics",
      kind: "Interview invitation",
      warning: null,
      sender: "acme.example",
      openLabel: 'View job for "Your application to Acme Analytics"',
    });
    expect(first?.jobId).toBeTruthy();
    expect(second).toMatchObject({
      subject: "(no subject)",
      kind: "Job alert",
      warning: "Sender not verified",
      sender: "Unknown sender",
      excerpt: null,
      jobId: null,
    });
    expect(mailClassLabel("brand_new_class")).toBe("Brand new class");
  });
});
