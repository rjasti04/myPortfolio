import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  agree,
  answers,
  askedFor,
  askOnPage,
  byId,
  changeAccount,
  chat,
  chooseInMenu,
  current,
  headersTo,
  inRail,
  keep,
  keepElsewhere,
  kept,
  listed,
  LIST_KEY,
  open,
  pageInput,
  refuse,
  row,
  says,
  sendButton,
  sentTo,
  setAccount,
  shows,
  silence,
  stream,
  toggle,
  transcript,
  uuid,
  widgetInput,
} from "./page";

/** A chat as the server lists it. */
const saved = (index: number, title: string, own: object = {}) => ({
  id: uuid(index),
  title,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  message_count: 2,
  ...own,
});
const onServer = (...chats: object[]) => {
  answers["GET /chat/history"] = { conversations: chats };
};
const stub = (index: number, title: string, own: object = {}) =>
  chat(title, {
    id: `remote-${uuid(index)}`,
    conversationId: uuid(index),
    messages: [],
    remote: true,
    ownerId: "ann",
    ...own,
  });

describe("the chats of this browser", () => {
  it("begin with an empty one", async () => {
    await open();
    expect(listed()).toEqual(["New chat"]);
    expect(kept()).toHaveLength(1);
    expect(byId("ai-page-container")).toHaveClass("empty-state");
    expect(sentTo("GET /chat/history")).toEqual([]);
  });

  it("come back with the one that was open", async () => {
    keep(chat("one"), chat("two"));
    await open("ai", "two");
    expect(listed()).toEqual(["one", "two"]);
    expect(current()).toBe("two");
    expect(transcript()).toEqual(["two?", "two!"]);
    expect(byId("ai-thread-title")).toHaveTextContent("two");
    expect(byId("ai-page-container")).not.toHaveClass("empty-state");
  });

  it("get what older pages did not store", async () => {
    keep({ id: "1700000000000", title: "old", messages: [] });
    await open();
    expect(kept()[0]?.conversationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("work where the browser keeps nothing", async () => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    const { getItem, setItem } = Storage.prototype;
    Object.assign(Storage.prototype, { getItem: blocked, setItem: blocked });
    try {
      answers["POST /chat/stream"] = says("Hello.");
      const { user } = await open();
      await askOnPage(user, "Hi");
      await shows("Hi", "Hello.");
      await user.click(byId("sidebar-open-btn"));
      await user.click(inRail("New chat"));
      expect(listed()).toEqual(["New chat", "Hi"]);
    } finally {
      Object.assign(Storage.prototype, { getItem, setItem });
    }
  });
});

describe("another tab", () => {
  it("adds, renames and deletes chats, and this one follows without writing back", async () => {
    keep(chat("one"), chat("two"));
    await open("ai", "one");
    const before = kept();
    await keepElsewhere(chat("three", { updatedAt: Date.now() }), { ...before[0], title: "renamed" });
    expect(listed()).toEqual(["three", "renamed"]);
    expect(kept().map(({ title }) => title)).toEqual(["three", "renamed"]);
    expect(current()).toBe("renamed");
  });

  it("goes on with the chat that is open here", async () => {
    keep(chat("one"));
    await open();
    const [one] = kept();
    await keepElsewhere({ ...one, messages: [...(one?.messages ?? []), { text: "more?", sender: "user" }] });
    expect(transcript()).toEqual(["one?", "one!", "more?"]);
  });

  it("does not lose a chat when this one saves", async () => {
    keep(chat("one"));
    answers["POST /chat/stream"] = says("Hello.");
    const { user } = await open();
    keep(chat("theirs"), ...kept());
    await askOnPage(user, "Hi");
    await shows("one?", "one!", "Hi", "Hello.");
    expect(listed().sort()).toEqual(["one", "theirs"]);
    expect(kept()).toHaveLength(2);
  });

  it("deletes the chat that is open here, and a reply in it is given up", async () => {
    const reply = stream();
    keep(chat("one"), chat("two"));
    answers["POST /chat/stream"] = reply.answer;
    const { user } = await open("ai", "two");
    await askOnPage(user, "Hi");
    await reply.send({ text: "Hel" });
    await keepElsewhere(chat("one"));
    expect(current()).toBe("one");
    expect(transcript()).toEqual(["one?", "one!"]);
    expect(reply.isAborted.current).toBe(true);
    expect(pageInput()).not.toHaveAttribute("readonly");
  });

  it("cannot bring in an account's chats after somebody signed out here", async () => {
    keep(chat("one"));
    await open();
    await keepElsewhere(...kept(), chat("hers", { ownerId: "ann" }), stub(0, "listed"));
    expect(listed()).toEqual(["one"]);
    expect(kept()).toHaveLength(1);
  });
});

describe("the chats an account has on the server", () => {
  it("join the list, with their messages fetched when one is opened", async () => {
    setAccount("ann");
    keep(chat("here", { conversationId: uuid(0) }), chat("local"));
    onServer(saved(0, "its server title"), saved(1, "Kafka"), saved(2, ""));
    answers[`GET /chat/history/${uuid(1)}`] = {
      messages: [
        { role: "user", content: "Kafka?" },
        { role: "assistant", content: "A log." },
        { role: "assistant", content: null },
      ],
    };
    const { user } = await open("ai", "here");
    await waitFor(() => expect(listed()).toEqual(["here", "local", "Kafka", "Conversation"]));
    expect(sentTo(`GET /chat/history/${uuid(1)}`)).toHaveLength(0);
    expect(headersTo("GET /chat/history")[0]?.get("Authorization")).toMatch(/^Bearer /);

    await user.click(row("Kafka"));
    await shows("Kafka?", "A log.", "");
    await user.click(row("here"));
    await user.click(row("Kafka"));
    expect(sentTo(`GET /chat/history/${uuid(1)}`)).toHaveLength(1);
    expect(kept().find(({ title }) => title === "Kafka")).toMatchObject({
      remote: false,
      hydrated: true,
      ownerId: "ann",
    });
    expect(kept().find(({ title }) => title === "here")).toMatchObject({ ownerId: "ann" });
    expect(kept().find(({ title }) => title === "local")).not.toHaveProperty("ownerId");
  });

  it("are looked for again when somebody signs in", async () => {
    await open();
    onServer(saved(1, "Kafka"));
    await changeAccount("ann");
    await waitFor(() => expect(listed()).toEqual(["New chat", "Kafka"]));
  });

  it("do not matter when the server cannot be reached", async () => {
    setAccount("ann");
    keep(chat("one"));
    answers["GET /chat/history"] = () => Promise.reject(new TypeError("Failed to fetch"));
    await open();
    expect(transcript()).toEqual(["one?", "one!"]);
  });

  it("are not given to somebody else who signed in meanwhile", async () => {
    setAccount("ann");
    let send = (_: Response) => {};
    answers["GET /chat/history"] = () => new Promise<Response>((resolve) => (send = resolve));
    await open();
    await waitFor(() => expect(sentTo("GET /chat/history")).toHaveLength(1));
    const hers = send;
    onServer();
    await changeAccount("bob");
    hers(new Response(JSON.stringify({ conversations: [saved(1, "hers")] })));
    await waitFor(() => expect(sentTo("GET /chat/history")).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(listed()).toEqual(["New chat"]);
  });

  it("are not given to them either when only the end of the list is late", async () => {
    setAccount("ann");
    let finish = (_: object) => {};
    const late = Object.assign(new Response(), { json: () => new Promise((resolve) => (finish = resolve)) });
    const read = vi.spyOn(late, "json");
    answers["GET /chat/history"] = () => late;
    await open();
    await waitFor(() => expect(read).toHaveBeenCalled());
    await changeAccount(null);
    finish({ conversations: [saved(1, "hers")] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(listed()).toEqual(["New chat"]);
  });

  it("say while one is loading, and that it could not be loaded", async () => {
    setAccount("ann");
    keep(chat("one"), stub(0, "Kafka"));
    answers[`GET /chat/history/${uuid(0)}`] = refuse(500);
    const { user } = await open("ai", "one");
    await user.click(row("Kafka"));
    await shows("This chat couldn't be loaded. Try again.");
    expect(byId("ai-page-container")).not.toHaveClass("empty-state");

    answers[`GET /chat/history/${uuid(0)}`] = silence;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await shows("Loading this chat…");
    // The state of this moment, which another day should not begin with.
    expect(localStorage.getItem(LIST_KEY)).not.toMatch(/loadError|hydrating/);
  });

  // The server keeps what it is sent in place of what it has, so a question alone would wipe the rest.
  it("take no question before their messages are here", async () => {
    setAccount("ann");
    keep(chat("one"), stub(0, "Kafka"));
    let send = (_: Response) => {};
    answers[`GET /chat/history/${uuid(0)}`] = () => new Promise<Response>((resolve) => (send = resolve));
    answers["POST /chat/stream"] = says("Yes.");
    const { user, askFromTerminal } = await open("ai", "one");
    await user.click(row("Kafka"));
    await shows("Loading this chat…");
    await askOnPage(user, "And Flink?");
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAttribute("title", "This chat has not loaded yet");
    await askFromTerminal("And Flink?");
    await user.click(toggle());
    await user.type(widgetInput(), "Hello?");
    // Dictation does not go through the button, which is off.
    fireEvent.submit(byId("chat-form"));
    expect(sentTo("POST /chat/stream")).toEqual([]);
    expect(pageInput()).toHaveValue("And Flink?");
    expect(widgetInput()).toHaveValue("Hello?");

    await act(async () => send(new Response(JSON.stringify({ messages: [{ role: "user", content: "Kafka?" }] }))));
    await shows("Kafka?");
    expect(sendButton()).toBeEnabled();
    await user.click(sendButton());
    await shows("Kafka?", "And Flink?", "Yes.");
    expect(askedFor()).toEqual([["Kafka?", "And Flink?"]]);
  });

  it.each([
    ["was refused", refuse(500)],
    ["came without them", {}],
  ])("take none either when the answer with their messages %s", async (_, answer) => {
    setAccount("ann");
    keep(chat("one"), stub(0, "Kafka"));
    answers[`GET /chat/history/${uuid(0)}`] = answer;
    const { user } = await open("ai", "one");
    await user.click(row("Kafka"));
    await shows("This chat couldn't be loaded. Try again.");
    await askOnPage(user, "And Flink?");
    expect(sentTo("POST /chat/stream")).toEqual([]);
    expect(pageInput()).toHaveValue("And Flink?");
    // The others are not held up by it.
    answers["POST /chat/stream"] = says("Yes.");
    await user.click(row("one"));
    await user.click(sendButton());
    await shows("one?", "one!", "And Flink?", "Yes.");
  });

  // As an older page listed it: without an owner.
  const unowned = () => stub(1, "hers", { ownerId: undefined });
  const messages = { messages: [{ role: "user", content: "Private" }] };

  it("become the account's when their messages are here", async () => {
    setAccount("ann");
    keep(unowned());
    answers[`GET /chat/history/${uuid(1)}`] = messages;
    await open();
    await shows("Private");
    expect(kept()[0]).toMatchObject({ ownerId: "ann" });
    await changeAccount(null);
    expect(JSON.stringify(kept())).not.toContain("Private");
  });

  it("are not filled in for somebody who signed in meanwhile", async () => {
    setAccount("ann");
    keep(unowned());
    let send = (_: Response) => {};
    answers[`GET /chat/history/${uuid(1)}`] = () => new Promise<Response>((resolve) => (send = resolve));
    await open();
    await waitFor(() => expect(sentTo(`GET /chat/history/${uuid(1)}`)).toHaveLength(1));
    await changeAccount("bob");
    answers[`GET /chat/history/${uuid(1)}`] = refuse(404);
    send(new Response(JSON.stringify(messages)));
    await waitFor(() => expect(listed()).toEqual(["New chat"]));
    expect(JSON.stringify(kept())).not.toContain("Private");
  });

  it("load by themselves when one was open the last time", async () => {
    setAccount("ann");
    keep(stub(0, "Kafka", { hydrating: true, loadError: "old" }));
    answers[`GET /chat/history/${uuid(0)}`] = { messages: [{ role: "user", content: "Kafka?" }] };
    await open("ai", `remote-${uuid(0)}`);
    await shows("Kafka?");
  });

  it("lose one that another device deleted, and the next one loads", async () => {
    setAccount("ann");
    keep(chat("one"), stub(0, "gone"), stub(1, "Kafka"));
    answers[`GET /chat/history/${uuid(1)}`] = { messages: [{ role: "user", content: "Kafka?" }] };
    const { user } = await open("ai", "one");
    await user.click(row("gone"));
    await waitFor(() => expect(listed()).toEqual(["one", "Kafka"]));
    await user.click(row("Kafka"));
    await shows("Kafka?");
  });

  it("load by themselves too when the chat before them is deleted", async () => {
    setAccount("ann");
    keep(chat("one"), stub(0, "gone"), stub(1, "Kafka"));
    answers["DELETE /chat/history/id-of-one"] = {};
    answers[`GET /chat/history/${uuid(1)}`] = { messages: [{ role: "user", content: "Kafka?" }] };
    const { user } = await open("ai", "one");
    await chooseInMenu(user, "one", "Delete");
    await agree(user, "Delete");
    // The first of them is not on the server any more, so it is the second that opens.
    await shows("Kafka?");
    expect(listed()).toEqual(["Kafka"]);
  });

  it("need somebody who is signed in", async () => {
    setAccount("ann");
    keep(chat("one"), stub(0, "Kafka"));
    const { user } = await open("ai", "one");
    // Signed out in another tab, which this one is not told.
    setAccount(null);
    await user.click(row("Kafka"));
    await shows("Sign in to load this chat.");
    expect(sentTo(`GET /chat/history/${uuid(0)}`)).toHaveLength(0);
  });
});

describe("whose chats they are", () => {
  it("those of an account go when somebody signs out, and the others stay", async () => {
    setAccount("ann");
    keep(
      chat("hers", { ownerId: "ann" }),
      stub(0, "listed"),
      stub(1, "from before", { ownerId: undefined }),
      chat("anybody's"),
    );
    await open("ai", "hers");
    expect(listed()).toHaveLength(4);
    await changeAccount(null);
    expect(listed()).toEqual(["anybody's"]);
    expect(kept().map(({ title }) => title)).toEqual(["anybody's"]);
    expect(transcript()).toEqual(["anybody's?", "anybody's!"]);
  });

  it("and when somebody else signs in", async () => {
    setAccount("ann");
    keep(chat("hers", { ownerId: "ann" }));
    await open();
    await changeAccount("bob");
    expect(listed()).toEqual(["New chat"]);
  });

  it("they are gone at the next visit too, if the browser was signed out elsewhere", async () => {
    keep(chat("hers", { ownerId: "ann" }), chat("anybody's"));
    await open("ai", "hers");
    expect(listed()).toEqual(["anybody's"]);
  });

  it("an account that cannot be read takes nothing away", async () => {
    localStorage.setItem("rj_access_token", "not-a-token");
    keep(chat("hers", { ownerId: "ann" }));
    await open();
    expect(listed()).toEqual(["hers"]);
  });

  it("the newest of the rest opens, and a reply for the old account is given up", async () => {
    const reply = stream();
    setAccount("ann");
    keep(chat("hers", { ownerId: "ann" }), chat("older", { updatedAt: 1000 }), chat("newer", { updatedAt: 2000 }));
    answers["POST /chat/stream"] = reply.answer;
    const { user } = await open("ai", "hers");
    await askOnPage(user, "Hi");
    await reply.send({ text: "Hel" });
    await changeAccount(null);
    expect(current()).toBe("newer");
    expect(reply.isAborted.current).toBe(true);
    expect(listed()).toEqual(["newer", "older"]);
  });
});

describe("deleting", () => {
  it("one chat takes it from the server as well", async () => {
    setAccount("ann");
    keep(chat("one"), chat("two"));
    answers["DELETE /chat/history/id-of-one"] = {};
    const { user } = await open("ai", "one");
    await chooseInMenu(user, "one", "Delete");
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      '"one" and its messages will be removed from this browser. This cannot be undone.',
    );
    await agree(user, "Cancel");
    expect(listed()).toEqual(["one", "two"]);
    expect(inRail("Options for one")).toHaveFocus();

    await chooseInMenu(user, "one", "Delete");
    await agree(user, "Delete");
    await waitFor(() => expect(sentTo("DELETE /chat/history/id-of-one")).toHaveLength(1));
    expect(listed()).toEqual(["two"]);
    expect(transcript()).toEqual(["two?", "two!"]);
  });

  it.each([
    [404, false],
    [500, true],
  ])("answered with %i leaves a notice: %s", async (status, hasNotice) => {
    setAccount("ann");
    keep(chat("one"), chat("two"));
    answers["DELETE /chat/history/id-of-one"] = refuse(status);
    const { user } = await open("ai", "two");
    await chooseInMenu(user, "one", "Delete");
    await agree(user, "Delete");
    await waitFor(() => expect(sentTo("DELETE /chat/history/id-of-one")).toHaveLength(1));
    const notice =
      "Deleted on this device. The saved copy couldn't be removed from your account and may reappear. Try again in a moment.";
    await shows("two?", "two!", ...(hasNotice ? [notice] : []));
  });

  it("all of them asks the server once, for those it did not list as well", async () => {
    setAccount("ann");
    keep(chat("one"), chat("two"));
    answers["DELETE /chat/history"] = {};
    const { user } = await open();
    await user.click(inRail("Delete all chats"));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "All 2 chats will be removed from this browser and from your account on every device. This cannot be undone.",
    );
    await agree(user, "Delete all chats");
    await waitFor(() => expect(sentTo("DELETE /chat/history")).toHaveLength(1));
    expect(listed()).toEqual(["New chat"]);
    expect(kept()).toHaveLength(1);
  });

  it("all of them says when the server still has them", async () => {
    setAccount("ann");
    keep(chat("one"));
    answers["DELETE /chat/history"] = () => Promise.reject(new TypeError("Failed to fetch"));
    const { user } = await open();
    await user.click(inRail("Delete all chats"));
    await agree(user, "Delete all chats");
    await shows(
      "Cleared on this device. Your saved chats couldn't be deleted from the server and may reappear. Try again in a moment.",
    );
    // The page for an empty chat would hide it.
    expect(byId("ai-page-container")).not.toHaveClass("empty-state");
  });

  it("without an account is a matter of this browser", async () => {
    keep(chat("one"));
    const { user } = await open();
    await user.click(inRail("Delete all chats"));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "All 1 chat will be removed from this browser. This cannot be undone.",
    );
    await agree(user, "Delete all chats");
    expect(listed()).toEqual(["New chat"]);
    expect(sentTo("DELETE /chat/history")).toHaveLength(0);
  });
});
