/**
 * Inbox (R17), ported from `frontend/tests/admin-inbox.test.js`: the contact messages, 50 a
 * page, their statuses and previews, Show archived, Archive and Unarchive, Delete asked first,
 * the reply link, and every visitor-typed field as text.
 */
import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ContactMessage } from "@/domain/inbox";
import { replyHref } from "@/domain/inbox";
import { tokenFor, user } from "../stand-in";
import { fromAnotherTab, heading, later, open, type Sent, screen, settle, status, waitFor } from "./page";

const LIST = "GET /admin/contact";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";
const PAYLOAD = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';

const message = (patch: Partial<ContactMessage> = {}): ContactMessage => ({
  id: "msg-1",
  name: "Ada Visitor",
  email: "ada+jobs@example.com",
  message: "Hello there,\nI would like to talk about a role.",
  status: "sent",
  created_at: "2026-11-18T10:00:00Z",
  delivered_at: "2026-11-18T10:00:02Z",
  archived_at: null,
  ...patch,
});

const startingMessages = () => [
  message(),
  message({ id: "msg-2", name: "", email: "quiet@example.com", status: "failed", delivered_at: null }),
  message({ id: "msg-3", name: "Pending Pat", email: "pat@example.com", status: "pending", delivered_at: null }),
  message({ id: "msg-old", name: "Archived Al", email: "al@example.com", archived_at: "2026-11-01T00:00:00Z" }),
];

/** The contact routes over a list of messages that archives and deletes as the server does. */
function inboxServer(initial = startingMessages()) {
  const box = { messages: initial };
  const answers: Record<string, unknown> = {
    [LIST]: ({ query }: Sent) => {
      const isArchivedShown = query.get("include_archived") === "true";
      const items = box.messages.filter((item) => isArchivedShown || !item.archived_at);
      const offset = Number(query.get("offset"));
      return { total: items.length, items: items.slice(offset, offset + Number(query.get("limit"))) };
    },
  };
  for (const { id } of initial) {
    answers[`PATCH /admin/contact/${id}`] = ({ json }: Sent) => {
      const target = box.messages.find((item) => item.id === id);
      if (!target) return status(404, "Message not found.");
      target.archived_at = (json as { archived: boolean }).archived ? "2026-11-19T00:00:00Z" : null;
      return target;
    };
    answers[`DELETE /admin/contact/${id}`] = () => {
      box.messages = box.messages.filter((item) => item.id !== id);
      return new Response(null, { status: 204 });
    };
  }
  return { box, answers };
}

async function inbox(answers: Record<string, unknown> = inboxServer().answers) {
  const view = await open("/inbox", answers);
  await heading("Inbox");
  return view;
}

const items = () =>
  within(screen.getByRole("list", { name: "Contact messages, newest first" })).getAllByRole("listitem");
const itemOf = (name: string) => {
  const item = items().find((candidate) => within(candidate).queryByRole("heading", { level: 3, name }));
  if (!item) throw new Error(`No message from ${name}`);
  return item;
};
const writes = (sent: Sent[]) => sent.filter(({ route }) => /^(PATCH|DELETE) /.test(route));
const panelHeading = () => screen.getByRole("heading", { level: 2, name: /^Contact messages/ });

describe("Inbox", () => {
  it("lists the messages with name, address, date and status, archived ones left out", async () => {
    const { sent, container } = await inbox();
    await screen.findByRole("list", { name: "Contact messages, newest first" });

    const [request] = sent.filter(({ route }) => route === LIST);
    expect(request?.query.get("include_archived")).toBe("false");
    expect(request?.query.get("limit")).toBe("50");
    expect(request?.query.get("offset")).toBe("0");
    expect(items()).toHaveLength(3);

    const ada = itemOf("Ada Visitor");
    expect(ada).toHaveTextContent("ada+jobs@example.com");
    expect(ada.querySelector("time")).not.toBeNull();
    expect(ada).toHaveTextContent("Emailed");
    expect(itemOf("No name given")).toHaveTextContent("Email failed");
    expect(itemOf("Pending Pat")).toHaveTextContent("Sending");
    expect(panelHeading()).toHaveTextContent("Contact messages3 messages");

    // The message is behind a <details>, its whole text in a paragraph that keeps its lines.
    const details = ada.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("p")?.textContent).toBe("Hello there,\nI would like to talk about a role.");
    expect(container.querySelector("[data-archived]")).toBeNull();
  });

  it("shows a 90-character preview, and the whole message when opened", async () => {
    const long = `${"word ".repeat(17)}and then the rest of what was said`;
    const { user } = await inbox(inboxServer([message({ message: long })]).answers);
    const ada = await screen.findByRole("heading", { level: 3, name: "Ada Visitor" });
    const details = ada.closest("li")?.querySelector("details") as HTMLDetailsElement;
    const summary = details.querySelector("summary") as HTMLElement;
    expect(summary).toHaveTextContent(`Message${long.slice(0, 90).trimEnd()}…`);
    await user.click(summary);
    expect(details.open).toBe(true);
    expect(details.querySelector("p")).toHaveTextContent(long);
  });

  it("keeps markup a visitor typed as text", async () => {
    const { container } = await inbox(
      inboxServer([message({ name: PAYLOAD, email: "x@example.com", message: PAYLOAD })]).answers,
    );
    expect(await screen.findByRole("heading", { level: 3, name: PAYLOAD })).toBeVisible();
    await settle();
    expect(container.querySelector("li img, li script")).toBeNull();
    expect(container.querySelector("li details p")?.textContent).toBe(PAYLOAD);
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("builds the reply link from a fixed mailto: scheme and the encoded address", async () => {
    await inbox();
    const reply = await screen.findByRole("link", { name: "Reply to Ada Visitor by email" });
    const href = reply.getAttribute("href") ?? "";
    expect(href).toBe(replyHref("ada+jobs@example.com"));
    expect(href.startsWith(`mailto:${encodeURIComponent("ada+jobs@example.com")}?subject=`)).toBe(true);
  });

  it("archives with PATCH {archived: true}, repaints without the row and says so", async () => {
    const { sent, user } = await inbox();
    await user.click(await screen.findByRole("button", { name: "Archive the message from Ada Visitor" }));

    await waitFor(() => expect(items()).toHaveLength(2));
    const [patch] = writes(sent);
    expect(patch?.route).toBe("PATCH /admin/contact/msg-1");
    expect(patch?.json).toEqual({ archived: true });
    expect(patch?.headers.get("Content-Type")).toBe("application/json");
    expect(screen.queryByRole("heading", { level: 3, name: "Ada Visitor" })).toBeNull();
    expect(await screen.findByText("Message archived.")).toBeVisible();
    // The row has gone, so the focus lands on the panel.
    await waitFor(() => expect(panelHeading()).toHaveFocus());
  });

  it("shows archived messages on request, and moves one back with {archived: false}", async () => {
    const { sent, user, container } = await inbox();
    const toggle = await screen.findByRole("button", { name: "Show archived" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);

    await waitFor(() => expect(items()).toHaveLength(4));
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    const last = sent.filter(({ route }) => route === LIST).at(-1);
    expect(last?.query.get("include_archived")).toBe("true");
    expect(last?.query.get("offset")).toBe("0");
    expect(panelHeading()).toHaveTextContent(/^Contact messages, with archived/);
    const al = itemOf("Archived Al");
    expect(al).toHaveAttribute("data-archived");
    expect(within(al).getByText("Archived")).toBeVisible();
    expect(container.querySelectorAll("[data-archived]")).toHaveLength(1);

    const unarchive = within(al).getByRole("button", { name: "Move the message from Archived Al back to the inbox" });
    expect(unarchive).toHaveTextContent("Unarchive");
    await user.click(unarchive);
    await waitFor(() => expect(writes(sent)).toHaveLength(1));
    expect(writes(sent)[0]?.json).toEqual({ archived: false });
    expect(await screen.findByText("Message moved back to the inbox.")).toBeVisible();
    // The row is still there, now with Archive: the focus stays on the row it acted on.
    const archive = await screen.findByRole("button", { name: "Archive the message from Archived Al" });
    await waitFor(() => expect(archive).toHaveFocus());
  });

  it("deletes only after the question, and sends nothing on Cancel", async () => {
    const { sent, user } = await inbox();
    const remove = await screen.findByRole("button", { name: "Delete the message from Ada Visitor" });
    await user.click(remove);

    const question = await screen.findByRole("alertdialog", { name: "Delete this message?" });
    expect(question).toHaveTextContent(
      "The message from Ada Visitor (ada+jobs@example.com) will be deleted for good. This can't be undone.",
    );
    expect(writes(sent)).toHaveLength(0);
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes(sent)).toHaveLength(0);
    expect(items()).toHaveLength(3);
    expect(remove).toHaveFocus();

    await user.click(remove);
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete message" }));
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(writes(sent).map(({ route }) => route)).toEqual(["DELETE /admin/contact/msg-1"]);
    expect(screen.queryByRole("heading", { level: 3, name: "Ada Visitor" })).toBeNull();
    expect(await screen.findByText("Message deleted.")).toBeVisible();
  });

  it("says a failed archive, restore or delete in the old page's sentences, and keeps the row", async () => {
    const { answers } = inboxServer();
    answers["PATCH /admin/contact/msg-1"] = status(500);
    answers["PATCH /admin/contact/msg-old"] = status(500);
    answers["DELETE /admin/contact/msg-3"] = status(500);
    const { user } = await inbox(answers);

    const archive = await screen.findByRole("button", { name: "Archive the message from Ada Visitor" });
    await user.click(archive);
    expect(await screen.findByText("Could not archive the message. Try again.")).toBeVisible();
    expect(items()).toHaveLength(3);
    expect(archive).toHaveFocus();
    expect(archive).not.toHaveAttribute("aria-busy");

    await user.click(screen.getByRole("button", { name: "Delete the message from Pending Pat" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete message" }));
    expect(await screen.findByText("Could not delete the message. Try again.")).toBeVisible();
    expect(itemOf("Pending Pat")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Show archived" }));
    await user.click(
      await screen.findByRole("button", { name: "Move the message from Archived Al back to the inbox" }),
    );
    expect(await screen.findByText("Could not restore the message. Try again.")).toBeVisible();
  });

  it("repaints without complaint when the message was already gone", async () => {
    const { answers } = inboxServer();
    answers["DELETE /admin/contact/msg-1"] = status(404, "Message not found.");
    const { user, to } = await inbox(answers);
    await user.click(await screen.findByRole("button", { name: "Delete the message from Ada Visitor" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete message" }));
    await waitFor(() => expect(to(LIST)).toHaveLength(2));
    await settle();
    expect(screen.queryByText("Could not delete the message. Try again.")).toBeNull();
    expect(screen.queryByText("Message deleted.")).toBeNull();
  });

  it("keeps an open message open across the repaint after an archive or a delete of another", async () => {
    let isFailing = false;
    const { answers } = inboxServer();
    const list = answers[LIST] as (sent: Sent) => unknown;
    answers[LIST] = (sent: Sent) => (isFailing ? status(500) : list(sent));
    const { user } = await inbox(answers);
    const pat = await screen.findByRole("heading", { level: 3, name: "Pending Pat" });
    await user.click(pat.closest("li")?.querySelector("summary") as HTMLElement);
    const isPatOpen = () => (itemOf("Pending Pat").querySelector("details") as HTMLDetailsElement).open;
    expect(isPatOpen()).toBe(true);

    await user.click(screen.getByRole("button", { name: "Archive the message from Ada Visitor" }));
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(isPatOpen()).toBe(true);

    await user.click(screen.getByRole("button", { name: "Delete the message from No name given" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete message" }));
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(isPatOpen()).toBe(true);

    // Painted again from nothing, after a failure, it is still open.
    isFailing = true;
    await user.click(screen.getByRole("button", { name: /^Refresh/ }));
    expect(await screen.findByText("Could not load this panel.")).toBeVisible();
    isFailing = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { level: 3, name: "Pending Pat" });
    expect(isPatOpen()).toBe(true);
  });

  it("pages when there are more messages than one page", async () => {
    const many = Array.from({ length: 120 }, (_, i) => message({ id: `m-${i}`, name: `Sender ${i}` }));
    const { user, to } = await inbox(inboxServer(many).answers);
    await screen.findByRole("heading", { level: 3, name: "Sender 0" });
    expect(items()).toHaveLength(50);
    expect(screen.getByText("1–50 of 120")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Next messages" }));
    await screen.findByRole("heading", { level: 3, name: "Sender 50" });
    expect(to(LIST).at(-1)?.query.get("offset")).toBe("50");
  });

  it("steps back a page when the last message of a later page goes", async () => {
    const many = Array.from({ length: 51 }, (_, i) => message({ id: `m-${i}`, name: `Sender ${i}` }));
    const { user, to } = await inbox(inboxServer(many).answers);
    await user.click(await screen.findByRole("button", { name: "Next messages" }));
    await user.click(await screen.findByRole("button", { name: "Archive the message from Sender 50" }));

    await screen.findByRole("heading", { level: 3, name: "Sender 0" });
    expect(to(LIST).map(({ query }) => query.get("offset"))).toEqual(["0", "50", "50", "0"]);
    expect(screen.queryByRole("navigation", { name: "messages pages" })).toBeNull();
  });

  it("shows the empty state, and a failure that asks again", async () => {
    let isFailing = false;
    const { answers } = inboxServer([]);
    const empty = answers[LIST] as (sent: Sent) => unknown;
    answers[LIST] = (sent: Sent) => (isFailing ? status(500) : empty(sent));
    const { user } = await inbox(answers);
    expect(await screen.findByText("No messages in the inbox.")).toBeVisible();

    isFailing = true;
    await user.click(screen.getByRole("button", { name: "Show archived" }));
    expect(await screen.findByText("Could not load this panel.")).toBeVisible();
    isFailing = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No contact messages yet.")).toBeVisible();
  });

  it("hands a refused list back to the gate", async () => {
    await open("/inbox", { [LIST]: status(403) });
    expect(await heading("No access")).toBeVisible();
    expect(screen.queryByText("Contact messages")).toBeNull();
  });

  it("hands a refused archive back to the gate, and paints nothing of the inbox after", async () => {
    const { answers } = inboxServer();
    // 403, not 401: a 401 would send the session off to renew the token first.
    answers["PATCH /admin/contact/msg-1"] = status(403);
    const { user } = await inbox(answers);
    await user.click(await screen.findByRole("button", { name: "Archive the message from Ada Visitor" }));
    expect(await heading("No access")).toBeVisible();
    await settle();
    expect(screen.queryByText("Ada Visitor")).toBeNull();
    expect(screen.queryByText("Could not archive the message. Try again.")).toBeNull();
  });

  it("never paints an answer that arrives after the session changed", async () => {
    const late = later<unknown>();
    let calls = 0;
    const other = user({ id: OTHER_ID, username: "other" });
    await open("/inbox", {
      [LIST]: () =>
        ++calls === 1 ? late.answer : { total: 1, items: [message({ id: "msg-9", name: "Second Sender" })] },
      "GET /auth/me": ({ token }: Sent) => (token?.includes(btoa(JSON.stringify({ sub: OTHER_ID }))) ? other : user()),
    });
    await heading("Inbox");
    localStorage.setItem("rj_access_token", tokenFor(OTHER_ID));
    fromAnotherTab("rj_access_token");
    expect(await screen.findByRole("button", { name: "Account menu for other" })).toBeVisible();
    expect(await screen.findByRole("heading", { level: 3, name: "Second Sender" })).toBeVisible();

    late.give({ total: 1, items: [message({ name: "First Account's Visitor" })] });
    await settle();
    expect(screen.queryByText("First Account's Visitor")).toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: "Second Sender" })).toBeVisible();
  });
});
