import { within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserEvent } from "@testing-library/user-event";
import { OAUTH_REASONS } from "@/domain/labels";
import { leaveFor } from "@/pages/email/leave";
import { MAIL, MAIL_MESSAGES, mailMessage, mailStatus } from "../stand-in";
import { address, heading, later, open, screen, settle, status, waitFor } from "./page";
import { inTurn } from "./profile-page";

/* R39: the Email page, ported from `frontend/js/hunter/hunter-mail.js` and
   `frontend/tests/hunter-mail.test.js`. The browser is never sent anywhere: `leaveFor` says
   where it would have gone. */

vi.mock("@/pages/email/leave", () => ({ leaveFor: vi.fn() }));
const went = () => vi.mocked(leaveFor).mock.calls.map(([url]) => url);

const STATUS = "GET /hunter/mail";
const MESSAGES = "GET /hunter/mail/messages";
const GOOGLE = "POST /hunter/mail/google/start";
const OUTLOOK = "POST /hunter/mail/microsoft/start";
const IMAP = "POST /hunter/mail/imap";
const FORWARD = "POST /hunter/mail/forward";
const DELETE = "DELETE /hunter/mail";
const GOOGLE_URL = "https://accounts.google.com/o/oauth2/v2/auth?x=1";
const OUTLOOK_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1";
// Plainly not a real password.
const SECRET = "example-app-password-0123";
const SNAKE = /\b[a-z]+_[a-z_]+\b/;
const WITH_OUTLOOK = { ...MAIL.none.providers_available, ms_graph_oauth: true };

beforeEach(() => vi.mocked(leaveFor).mockClear());

async function openEmail(mail: unknown = MAIL.none, answers: Parameters<typeof open>[1] = {}, path = "/email") {
  const page = await open(path, { [STATUS]: mail, [MESSAGES]: { items: [] }, ...answers });
  await heading("Email");
  await waitFor(() => expect(document.getElementById("mail-state-title")).toBeInTheDocument());
  return page;
}

/** The state's heading, and which of the four it is. */
const stateTitle = () => document.getElementById("mail-state-title") as HTMLElement;
const stateIs = () => (document.querySelector("#mail-state [data-state]") as HTMLElement).dataset.state;
const stateCard = () => within(document.getElementById("mail-state") as HTMLElement);
const choice = (provider: string) => document.querySelector(`[data-provider="${provider}"]`) as HTMLElement | null;
const inChoice = (provider: string) => within(choice(provider) as HTMLElement);
const choices = () => [...document.querySelectorAll<HTMLElement>("[data-provider]")];
const latest = () => screen.getByRole("status", { name: "Latest change" });
const imapForm = () => within(screen.getByRole("form", { name: "IMAP mailbox" }));
const passwordBox = () => imapForm().getByLabelText("App password") as HTMLInputElement;
const confirmDisconnect = async (user: UserEvent) => {
  const dialog = within(await screen.findByRole("alertdialog", { name: "Disconnect this mailbox?" }));
  await user.click(dialog.getByRole("button", { name: "Disconnect" }));
};

/** What the page asked fetch, with how. */
function watchFetch() {
  const calls: { url: string; init?: RequestInit }[] = [];
  const served = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    calls.push({ url: String(input), init });
    return served(input, init);
  };
  return calls;
}

describe("the page", () => {
  it("puts the operator's access notice before every way to connect", async () => {
    await openEmail();
    const notice = screen.getByRole("note");
    expect(notice).toHaveTextContent("Privacy and access: The operator can technically read connected mail.");
    expect(notice.compareDocumentPosition(choices()[0] as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(stateTitle()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ["nothing connected", MAIL.none, "none", "Connect your email", "Not connected"],
    ["a mailbox disconnected", mailStatus({ state: "revoked" }), "none", "Connect your email", "Not connected"],
    ["a setup not finished", MAIL.pending, "pending", "Setup not finished", "Setup not finished"],
    ["a connected mailbox", MAIL.active, "active", "Email connected", "Connected"],
    ["a lost mailbox", MAIL.error, "error", "Needs reconnecting", "Needs reconnecting"],
    ["a lost mailbox still marked connected", { ...MAIL.error, connected: true }, "error", "Needs reconnecting", ""],
  ])("gives %s its own heading, and says the state in words", async (_, mail, view, title, words) => {
    await openEmail(mail);
    expect(stateIs()).toBe(view);
    expect(stateTitle()).toHaveTextContent(title);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    if (words) expect(stateCard().getByText(words, { selector: "span" })).toBeInTheDocument();
  });

  it("says when the mailbox could not be loaded, and asks again", async () => {
    const page = await open("/email", { [STATUS]: inTurn(status(500), MAIL.none), [MESSAGES]: { items: [] } });
    await screen.findByText("Your mailbox could not be loaded.");
    await page.user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(stateTitle()).toHaveTextContent("Connect your email"));
  });
});

describe("not connected", () => {
  it("marks the first way that works Recommended and puts it first, and disables one the server does not offer", async () => {
    await openEmail();
    expect(choices().map(({ dataset }) => dataset.provider)).toEqual([
      "gmail_oauth",
      "imap_app_password",
      "forward_inbound",
    ]);
    expect(inChoice("gmail_oauth").getByText("Recommended")).toBeInTheDocument();
    expect(screen.getAllByText("Recommended")).toHaveLength(1);
    expect(inChoice("forward_inbound").getByRole("button", { name: "Get a forwarding address" })).toBeDisabled();
    expect(choice("forward_inbound")).toHaveTextContent("Forwarding is not set up on this server.");
  });

  it("puts the ways that work first when Gmail is off", async () => {
    await openEmail(mailStatus({ providers_available: { google: false, imap: true, forward: true } }));
    const cards = choices();
    expect(cards.map(({ dataset }) => dataset.provider)).toEqual([
      "imap_app_password",
      "forward_inbound",
      "gmail_oauth",
    ]);
    expect(cards[0]).toHaveTextContent("Recommended");
    expect(cards[1]).not.toHaveTextContent("Recommended");
    expect(inChoice("gmail_oauth").getByRole("button", { name: "Connect Gmail" })).toBeDisabled();
    expect(cards[2]).toHaveTextContent("Gmail sign-in is not set up on this server.");
  });

  it("offers IMAP only with a server to connect to", async () => {
    await openEmail(mailStatus({ imap_allowed_hosts: [] }));
    expect(choice("imap_app_password")).toHaveTextContent("No mail servers are allowed on this server yet.");
    expect(imapForm().getByRole("button", { name: "Connect IMAP" })).toBeDisabled();
    expect(passwordBox()).toBeDisabled();
  });

  it("starts Gmail with the transaction cookie, and goes only to the https link it answers", async () => {
    const page = await openEmail(MAIL.none, { [GOOGLE]: { auth_url: GOOGLE_URL } });
    const calls = watchFetch();
    await page.user.click(screen.getByRole("button", { name: "Connect Gmail" }));
    await waitFor(() => expect(went()).toEqual([GOOGLE_URL]));
    expect(page.to(GOOGLE)).toHaveLength(1);
    expect(calls.find(({ url }) => url.endsWith("/mail/google/start"))?.init?.credentials).toBe("include");
  });

  it("shows no Outlook unless the server offers it", async () => {
    await openEmail(mailStatus({ providers_available: { ...MAIL.none.providers_available, ms_graph_oauth: false } }));
    expect(choice("ms_graph_oauth")).toBeNull();
  });

  it("starts Outlook through Microsoft's start, right after Gmail", async () => {
    const page = await openEmail(mailStatus({ providers_available: WITH_OUTLOOK }), {
      [OUTLOOK]: { auth_url: OUTLOOK_URL },
    });
    expect(choices().map(({ dataset }) => dataset.provider)[1]).toBe("ms_graph_oauth");
    expect(choice("ms_graph_oauth")).toHaveTextContent("Outlook or Microsoft 365");
    const calls = watchFetch();
    await page.user.click(screen.getByRole("button", { name: "Connect Outlook" }));
    await waitFor(() => expect(went()).toEqual([OUTLOOK_URL]));
    expect(calls.find(({ url }) => url.endsWith("/mail/microsoft/start"))?.init?.credentials).toBe("include");
  });

  it.each([
    ["Outlook", "javascript:alert(1)"],
    ["Outlook", "http://login.microsoftonline.com/common/oauth2/v2.0/authorize"],
    ["Outlook", GOOGLE_URL],
    ["Gmail", OUTLOOK_URL],
    ["Gmail", "https://accounts.google.com.evil.example/o/oauth2/v2/auth"],
  ])("refuses %s a sign-in link off its own https host (%s), and says so on its card", async (name, link) => {
    const [provider, route] = name === "Gmail" ? ["gmail_oauth", GOOGLE] : ["ms_graph_oauth", OUTLOOK];
    const page = await openEmail(mailStatus({ providers_available: WITH_OUTLOOK }), { [route]: { auth_url: link } });
    await page.user.click(screen.getByRole("button", { name: `Connect ${name}` }));
    expect(await inChoice(provider).findByRole("alert")).toHaveTextContent(
      "The server did not return a usable sign-in link. Try again.",
    );
    expect(page.to(route)).toHaveLength(1);
    expect(went()).toEqual([]);
  });

  it("issues a forwarding address, then shows it with Copy and the steps", async () => {
    const page = await openEmail(inTurn(mailStatus({ providers_available: { forward: true } }), MAIL.forwarding), {
      [FORWARD]: { inbound_address: "jobs-1a2b3c@in.example.com" },
    });
    expect(inChoice("forward_inbound").getByText("Recommended")).toBeInTheDocument();
    await page.user.click(screen.getByRole("button", { name: "Get a forwarding address" }));
    await waitFor(() => expect(stateIs()).toBe("active"));
    expect(page.to(FORWARD)).toHaveLength(1);
    expect(page.to(STATUS)).toHaveLength(2);
    expect(stateCard().getByText("jobs-1a2b3c@in.example.com", { selector: "code" })).toBeInTheDocument();
    expect(stateCard().getByRole("button", { name: "Copy forwarding address" })).toBeInTheDocument();
    expect(
      stateCard()
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "In your mail settings, forward job mail to this address.",
      "Hunter reads what arrives and matches it to your applications.",
    ]);
    expect(latest()).toHaveTextContent("Forwarding address ready.");
    await waitFor(() => expect(stateTitle()).toHaveFocus());
  });
});

describe("the IMAP app password", () => {
  const imapAnswers = (answer: (sent: unknown) => unknown) => ({ [IMAP]: answer });

  it("is sent with the mailbox, and gone from its field and the page before the request leaves", async () => {
    let inField: string | null = null;
    const answer = later<unknown>();
    const page = await openEmail(inTurn(MAIL.none, MAIL.active), {
      ...imapAnswers(() => {
        inField = passwordBox().value;
        return answer.answer;
      }),
    });
    await page.user.selectOptions(imapForm().getByLabelText("Mail server"), "outlook.office365.com");
    await page.user.type(imapForm().getByLabelText("Username"), " me@example.com ");
    await page.user.type(passwordBox(), SECRET);
    await page.user.click(imapForm().getByRole("button", { name: "Connect IMAP" }));

    await waitFor(() => expect(page.to(IMAP)).toHaveLength(1));
    expect(page.to(IMAP)[0]?.json).toEqual({
      host: "outlook.office365.com",
      port: 993,
      username: "me@example.com",
      app_password: SECRET,
    });
    // Not answered yet, and already gone.
    expect(inField).toBe("");
    expect(passwordBox()).toHaveValue("");
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(window.location.href).not.toContain(SECRET);

    answer.give(MAIL.active);
    await waitFor(() => expect(stateIs()).toBe("active"));
    expect(latest()).toHaveTextContent("Mailbox connected.");
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(SECRET);
  });

  it("stays gone when the server refuses it, and the reason shows in the form", async () => {
    const page = await openEmail(
      MAIL.none,
      imapAnswers(() => status(400, "IMAP login failed")),
    );
    await page.user.type(imapForm().getByLabelText("Username"), "me@example.com");
    await page.user.type(passwordBox(), SECRET);
    await page.user.click(imapForm().getByRole("button", { name: "Connect IMAP" }));
    expect(await imapForm().findByRole("alert")).toBeInTheDocument();
    expect(passwordBox()).toHaveValue("");
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(stateIs()).toBe("none");
  });

  it("is asked for, after the username, before anything is sent", async () => {
    const page = await openEmail(
      MAIL.none,
      imapAnswers(() => MAIL.active),
    );
    const connect = imapForm().getByRole("button", { name: "Connect IMAP" });
    await page.user.click(connect);
    expect(imapForm().getByRole("alert")).toHaveTextContent("Choose a server and enter the username and app password.");
    expect(imapForm().getByLabelText("Username")).toHaveFocus();
    await page.user.type(imapForm().getByLabelText("Username"), "me@example.com");
    await page.user.click(connect);
    expect(passwordBox()).toHaveFocus();
    expect(page.to(IMAP)).toHaveLength(0);
  });
});

describe("setup not finished", () => {
  it("continues the same sign-in", async () => {
    const page = await openEmail(MAIL.pending, { [GOOGLE]: { auth_url: GOOGLE_URL } });
    expect(stateCard().getByText(/You started connecting Gmail but did not finish/)).toBeInTheDocument();
    await page.user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(went()).toEqual([GOOGLE_URL]));
  });

  it("cancels without asking, once the mailbox is still not finished", async () => {
    // The first load, the check Cancel makes before it deletes, then the reload.
    const page = await openEmail(inTurn(MAIL.pending, MAIL.pending, MAIL.none), { [DELETE]: {} });
    await page.user.click(screen.getByRole("button", { name: "Cancel setup" }));
    await waitFor(() => expect(stateIs()).toBe("none"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(page.to(DELETE)).toHaveLength(1);
    expect(latest()).toHaveTextContent("Setup cancelled.");
  });

  it("never cancels a setup that finished meanwhile: it checks again and deletes nothing", async () => {
    const page = await openEmail(inTurn(MAIL.pending, MAIL.active), { [DELETE]: {} });
    await page.user.click(screen.getByRole("button", { name: "Cancel setup" }));
    await waitFor(() => expect(stateIs()).toBe("active"));
    expect(page.to(DELETE)).toHaveLength(0);
    expect(latest()).toHaveTextContent("This mailbox finished connecting meanwhile, so nothing was cancelled.");
  });
});

describe("connected", () => {
  it("shows the mailbox, its provider in words and its dates, never a code", async () => {
    await openEmail(MAIL.active);
    const facts = document.querySelector("#mail-state dl") as HTMLElement;
    expect(facts).toHaveTextContent("sam@example.com");
    expect(facts).toHaveTextContent("Gmail");
    expect(facts.querySelectorAll("time")).toHaveLength(2);
    expect(document.getElementById("mail-state")?.textContent).not.toMatch(SNAKE);
  });

  it("says when the last check did not finish", async () => {
    await openEmail({ ...MAIL.outlook, last_error_code: "graph_link_refused" });
    expect(stateCard().getByText(/link to somewhere other than Microsoft Graph/)).toBeInTheDocument();
    expect(document.getElementById("mail-state")?.textContent).not.toMatch(/graph_link_refused/);
  });

  it("asks before Disconnect, and sends nothing when the answer is Cancel", async () => {
    const page = await openEmail(MAIL.active, { [DELETE]: {} });
    await page.user.click(screen.getByRole("button", { name: "Disconnect" }));
    const dialog = within(await screen.findByRole("alertdialog", { name: "Disconnect this mailbox?" }));
    expect(dialog.getByText("Hunter stops reading this mailbox. Mail it already matched stays.")).toBeInTheDocument();
    await page.user.click(dialog.getByRole("button", { name: "Cancel" }));
    await settle();
    expect(page.to(DELETE)).toHaveLength(0);
    expect(stateIs()).toBe("active");
  });

  it("disconnects once asked, and says nothing more for Gmail, whose grant is revoked", async () => {
    const page = await openEmail(inTurn(MAIL.active, MAIL.none), { [DELETE]: {} });
    await page.user.click(screen.getByRole("button", { name: "Disconnect" }));
    await confirmDisconnect(page.user);
    await waitFor(() => expect(stateIs()).toBe("none"));
    expect(page.to(DELETE)).toHaveLength(1);
    expect(latest()).toHaveTextContent(/^Mailbox disconnected\.$/);
    expect(screen.queryByText(/connected apps/)).toBeNull();
  });

  it("says what is left to do at Microsoft, which keeps its grant", async () => {
    const page = await openEmail(inTurn(MAIL.outlook, mailStatus({ providers_available: WITH_OUTLOOK })), {
      [DELETE]: {},
    });
    await page.user.click(screen.getByRole("button", { name: "Disconnect" }));
    await confirmDisconnect(page.user);
    await waitFor(() => expect(stateIs()).toBe("none"));
    const notice = MAIL.outlook.disconnect_notice as string;
    expect(latest()).toHaveTextContent(`Mailbox disconnected. ${notice}`);
    // On the page as well, and not read out a second time.
    const line = screen.getByText(notice);
    expect(line.closest("[role]")).toBeNull();
  });
});

describe("the forwarding address", () => {
  it("is copied, and selected for the reader to copy when the clipboard refuses", async () => {
    const page = await openEmail(MAIL.forwarding);
    await page.user.click(screen.getByRole("button", { name: "Copy forwarding address" }));
    expect(await navigator.clipboard.readText()).toBe("jobs-1a2b3c@in.example.com");
    expect(latest()).toHaveTextContent("Forwarding address copied.");

    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await page.user.click(screen.getByRole("button", { name: "Copy forwarding address" }));
    expect(await stateCard().findByText("Press Ctrl+C to copy.")).toBeInTheDocument();
    expect(latest()).toHaveTextContent("Address selected. Press Ctrl+C to copy.");
    expect(window.getSelection()?.toString()).toBe("jobs-1a2b3c@in.example.com");
    expect(screen.getByRole("button", { name: "Copy forwarding address" })).not.toHaveAttribute("aria-busy");
  });
});

describe("needs reconnecting", () => {
  it("reconnects Gmail through Google's sign-in, never through a disconnect", async () => {
    const page = await openEmail(MAIL.error, { [GOOGLE]: { auth_url: GOOGLE_URL }, [DELETE]: {} });
    expect(stateCard().getByText(/Hunter lost access to sam@example\.com \(Gmail\)/)).toBeInTheDocument();
    expect(stateCard().getByText(/withdrawn/)).toBeInTheDocument();
    expect(document.getElementById("mail-state")?.textContent).not.toMatch(SNAKE);
    await page.user.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(went()).toEqual([GOOGLE_URL]));
    expect(page.to(GOOGLE)).toHaveLength(1);
    expect(page.to(DELETE)).toHaveLength(0);
  });

  it("reconnects Outlook through Microsoft's, and words token_revoked", async () => {
    const page = await openEmail(
      { ...MAIL.outlook, connected: false, state: "error", last_error_code: "token_revoked" },
      { [OUTLOOK]: { auth_url: OUTLOOK_URL }, [DELETE]: {} },
    );
    expect(stateCard().getByText(/Microsoft stopped the connection: reconnect\./)).toBeInTheDocument();
    await page.user.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(went()).toEqual([OUTLOOK_URL]));
    expect(page.to(DELETE)).toHaveLength(0);
  });

  it("reconnects IMAP through its form, on the mailbox's username, at the app password", async () => {
    const page = await openEmail(
      { ...MAIL.error, provider: "imap_app_password", address: "me@outlook.com", last_error_code: "error" },
      { [DELETE]: {} },
    );
    expect(stateCard().getByText(/Hunter could not reach this mailbox\./)).toBeInTheDocument();
    await page.user.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(imapForm().getByLabelText("Username")).toHaveValue("me@outlook.com");
    expect(imapForm().getByLabelText("Mail server")).toHaveValue("imap.gmail.com");
    expect(passwordBox()).toHaveFocus();
    expect(page.to(DELETE)).toHaveLength(0);
  });

  it("offers only Disconnect for a provider the page does not know", async () => {
    await openEmail({ ...MAIL.error, provider: "fastmail_jmap" });
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    expect(stateCard().getByText("Disconnect it, then connect again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });
});

describe("back from a sign-in", () => {
  it("says the mailbox is connected, and takes mail off the address without a new entry in history", async () => {
    const before = window.history.length;
    await openEmail(MAIL.active, {}, "/?mail=connected");
    await waitFor(() => expect(address()).toBe("/hunter/email"));
    expect(window.history.length).toBe(before);
    expect(latest()).toHaveTextContent("Mailbox connected.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the rest of the address", async () => {
    await openEmail(MAIL.none, {}, "/email?from=today&mail=error&reason=denied");
    await waitFor(() => expect(address()).toBe("/hunter/email?from=today"));
  });

  it.each(Object.keys(OAUTH_REASONS))("words %s as the old page did, on the page, once", async (reason) => {
    const page = await openEmail(MAIL.none, {}, `/?mail=error&reason=${reason}`);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`Your mailbox was not connected. ${OAUTH_REASONS[reason]}`);
    expect(alert.textContent).not.toMatch(SNAKE);
    await waitFor(() => expect(address()).toBe("/hunter/email"));
    expect(alert.compareDocumentPosition(screen.getByRole("note")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    // Away and back: it is not said again.
    await page.user.click(screen.getAllByRole("link", { name: "Jobs" })[0] as HTMLElement);
    await heading("Jobs");
    await page.user.click(screen.getAllByRole("link", { name: "Email" })[0] as HTMLElement);
    await heading("Email");
    await waitFor(() => expect(stateTitle()).toBeInTheDocument());
    expect(screen.queryByText(/Your mailbox was not connected/)).toBeNull();
  });

  it("falls back to the general line for a reason it does not know, and never shows the code", async () => {
    await openEmail(MAIL.none, {}, "/?mail=error&reason=weird_new_code");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your mailbox was not connected. Something went wrong at sign-in. Try again.");
    expect(document.body.textContent).not.toMatch(/weird/);
  });
});

describe("recent mail", () => {
  it("lists each message with its class, sender and date, and links to its job", async () => {
    await openEmail(MAIL.active, { [MESSAGES]: MAIL_MESSAGES });
    await waitFor(() => expect(document.querySelectorAll("[data-message-id]")).toHaveLength(2));
    const [first, second] = [...document.querySelectorAll<HTMLElement>("[data-message-id]")] as HTMLElement[];
    expect(first).toHaveTextContent("Your application to Acme Analytics");
    expect(first).toHaveTextContent("Interview invitation");
    expect(first).toHaveTextContent("acme.example");
    expect(first).toHaveTextContent("We would like to set up a call next week.");
    expect(first?.querySelector("time")).toBeInTheDocument();
    expect(first).not.toHaveTextContent(/interview_invite|Sender not verified/);
    expect(
      within(first as HTMLElement).getByRole("link", { name: 'View job for "Your application to Acme Analytics"' }),
    ).toHaveAttribute("href", `/hunter/jobs/${MAIL_MESSAGES.items[0]?.application_id}`);
    expect(second).toHaveTextContent("(no subject)");
    expect(second).toHaveTextContent("Unknown sender");
    expect(second).toHaveTextContent("Sender not verified");
    expect(within(second as HTMLElement).queryByRole("link")).toBeNull();
  });

  it("says when there is none yet", async () => {
    await openEmail(MAIL.active);
    expect(await screen.findByText("No mail from employers yet.")).toBeInTheDocument();
  });

  it("offers Retry when it could not be loaded, and asks again", async () => {
    const message = mailMessage({ application_id: null, dkim_aligned: false, message_class: "application_received" });
    const page = await openEmail(MAIL.active, { [MESSAGES]: inTurn(status(500), { items: [message] }) });
    const panel = within(screen.getByRole("region", { name: "Recent mail" }));
    expect(await panel.findByText("Could not load recent mail.")).toBeInTheDocument();
    await page.user.click(panel.getByRole("button", { name: "Retry" }));
    expect(await panel.findByText("Application received")).toBeInTheDocument();
    expect(panel.getByText("Sender not verified")).toBeInTheDocument();
    expect(page.to(MESSAGES)).toHaveLength(2);
    expect(latest()).toHaveTextContent("Recent mail loaded.");
  });
});
