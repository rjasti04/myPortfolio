import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { setMedia } from "../browser";
import {
  announced,
  answers,
  askedFor,
  askOnPage,
  byId,
  changeAccount,
  chat,
  headersTo,
  inRail,
  keep,
  kept,
  open,
  pageInput,
  questions,
  refuse,
  says,
  sendButton,
  sentTo,
  setAccount,
  shows,
  silence,
  stream,
  transcript,
} from "./page";

const STREAM = "POST /chat/stream";
const bubble = () => document.querySelector("#ai-page-messages .chat-message.bot.streaming");
const tryAgain = () => screen.findByRole("button", { name: "Try again" });

describe("a question", () => {
  it("is sent with the chat so far, and its reply shows as it arrives", async () => {
    const reply = stream();
    keep(chat("one"));
    answers[STREAM] = reply.answer;
    const { user } = await open();
    await askOnPage(user, "  What is Kafka?  ");
    expect(pageInput()).toHaveValue("");
    expect(pageInput()).toHaveAttribute("readonly");
    expect(pageInput()).toHaveFocus();
    expect(screen.getByRole("status", { name: "Assistant is responding" })).toHaveTextContent("Thinking…");
    expect(byId("ai-page-messages")).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(bubble()).not.toBeNull());

    // Frames do not end where the network's pieces do.
    await reply.write('data: {"text":"A **distri');
    await reply.write('buted** "}\n\n: a comment\n\ndata: not json\n\ndata: {"text":"log"}');
    await waitFor(() => expect(bubble()).toHaveTextContent("A distributed"));
    expect(bubble()?.querySelector("strong")).toHaveTextContent("distributed");
    expect(screen.queryByRole("status", { name: "Assistant is responding" })).toBeNull();
    const growing = bubble();
    await reply.end();

    await shows("one?", "one!", "What is Kafka?", "A distributed log");
    expect(growing).toBeInTheDocument();
    expect(growing).not.toHaveClass("streaming");
    await waitFor(() => expect(announced()).toBe("Response received"));
    expect(byId("ai-page-messages")).not.toHaveAttribute("aria-busy");
    expect(pageInput()).not.toHaveAttribute("readonly");
    expect(pageInput()).toHaveFocus();
    expect(sentTo(STREAM)).toEqual([
      {
        messages: [
          { role: "user", content: "one?" },
          { role: "assistant", content: "one!" },
          { role: "user", content: "What is Kafka?" },
        ],
        stream: true,
        conversation_id: "id-of-one",
      },
    ]);
    const headers = headersTo(STREAM)[0];
    expect(headers?.get("X-Session-ID")).toBe("visit");
    expect(headers?.get("X-Session-Token")).toBe("visit-token");
    expect(headers?.has("Authorization")).toBe(false);
    expect(kept()[0]?.messages.at(-1)).toEqual({ text: "A **distributed** log", sender: "bot" });
  });

  it("names a new chat and moves it to today", async () => {
    keep(chat("empty", { title: "New chat", messages: [], createdAt: 1000, updatedAt: 1000 }));
    answers[STREAM] = says("Hello.");
    const { user } = await open();
    expect(screen.getByText("Older")).toBeInTheDocument();
    await askOnPage(user, "What does Rajeev do as a Principal Data Engineer?");
    expect(byId("ai-thread-title")).toHaveTextContent("What does Rajeev do as a Princ...");
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(kept()[0]).not.toHaveProperty("ownerId", "ann");
  });

  it("makes the chat the account's when somebody is signed in", async () => {
    setAccount("ann");
    answers[STREAM] = silence;
    const { user } = await open();
    await askOnPage(user, "Hi");
    await waitFor(() => expect(headersTo(STREAM)[0]?.get("Authorization")).toMatch(/^Bearer /));
    expect(kept()[0]).toMatchObject({ ownerId: "ann", title: "Hi" });
  });

  it("makes a chat begun without an account the account's when it goes on after signing in", async () => {
    answers[STREAM] = refuse(401);
    const { user } = await open();
    await askOnPage(user, "Hi");
    await screen.findByRole("button", { name: "Try again" });
    await changeAccount("ann");
    answers[STREAM] = says("Hello.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await shows("Hi", "Hello.");
    expect(kept()[0]).toMatchObject({ ownerId: "ann" });
    await changeAccount(null);
    expect(kept()[0]?.messages).toEqual([]);
  });

  it("does so for another reply too, and when somebody signs in while it is being sent", async () => {
    keep(chat("one"));
    let begin = () => {};
    answers["POST /sessions"] = () =>
      new Promise((resolve) => {
        begin = () => resolve(new Response(JSON.stringify({ session_id: "visit", session_token: "token" })));
      });
    answers[STREAM] = says("Better.");
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Regenerate response" }));
    await changeAccount("ann");
    begin();
    await shows("one?", "Better.");
    expect(headersTo(STREAM)[0]?.get("Authorization")).toMatch(/^Bearer /);
    expect(kept()[0]).toMatchObject({ ownerId: "ann" });
  });

  it("is sent once when it is sent twice at once", async () => {
    answers[STREAM] = silence;
    const { user } = await open();
    await user.type(pageInput(), "Hi");
    act(() => {
      fireEvent.submit(byId("ai-page-form"));
      fireEvent.submit(byId("ai-page-form"));
    });
    await waitFor(() => expect(sentTo(STREAM)).toHaveLength(1));
    expect(sentTo("POST /sessions")).toHaveLength(1);
    expect(kept()[0]?.messages).toHaveLength(1);
  });

  it("can be one of the suggestions, which clears what was typed", async () => {
    answers[STREAM] = says("A lot.");
    const { user } = await open();
    await user.type(pageInput(), "half a thought");
    await user.click(screen.getByRole("button", { name: "How do large language models work?" }));
    expect(pageInput()).toHaveValue("");
    const question = "How do large language models actually work, from tokens through to a generated answer?";
    await shows(question, "A lot.");
    expect(byId("ai-page-container")).not.toHaveClass("empty-state");
  });

  it("can come from the terminal, and waits in the field while a reply comes in", async () => {
    const reply = stream();
    answers[STREAM] = reply.answer;
    const { askFromTerminal } = await open();
    await askFromTerminal("first");
    await askFromTerminal("second");
    expect(transcript()).toEqual(["first", "Thinking…", ""]);
    expect(pageInput()).toHaveValue("second");
    await reply.send({ text: "ok" });
    await reply.end();
    await shows("first", "ok");
    expect(pageInput()).toHaveValue("second");
  });

  it("waits with words that stand still where motion is not wanted", async () => {
    setMedia("reducedMotion", true);
    answers[STREAM] = silence;
    const { user } = await open();
    await askOnPage(user, "Hi");
    expect(transcript()).toEqual(["Hi", "Replying…"]);
  });
});

describe("Stop", () => {
  it("takes the place of Send, and keeps what has arrived", async () => {
    const reply = stream();
    answers[STREAM] = reply.answer;
    const { user } = await open();
    await askOnPage(user, "Hi");
    expect(sendButton()).toHaveAccessibleName("Stop generating");
    await reply.send({ text: "Half a" });
    await user.click(sendButton());
    expect(reply.isAborted.current).toBe(true);
    await shows("Hi", "Half a\n(Generation stopped)");
    expect(sendButton()).toHaveAccessibleName("Send message");
    expect(pageInput()).toHaveFocus();
    expect(kept()[0]?.messages.at(-1)?.text).toBe("Half a\n\n*(Generation stopped)*");
  });

  it.each([
    ["before the server answers", () => silence],
    ["before the first word", () => stream().answer],
  ])("%s leaves the question alone, without an error", async (_, answer) => {
    answers[STREAM] = answer();
    const { user } = await open();
    await askOnPage(user, "Hi");
    await waitFor(() => expect(sentTo(STREAM)).toHaveLength(1));
    await user.click(sendButton());
    expect(transcript()).toEqual(["Hi"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(transcript()).toEqual(["Hi"]);
    expect(byId("ai-topbar-status")).toHaveTextContent("Online");
  });

  it("before the visit has begun sends nothing", async () => {
    let begin = (_: Response) => {};
    answers["POST /sessions"] = () => new Promise<Response>((resolve) => (begin = resolve));
    const { user } = await open();
    await askOnPage(user, "Hi");
    await waitFor(() => expect(sentTo("POST /sessions")).toHaveLength(1));
    await user.click(sendButton());
    await act(async () =>
      begin(new Response(JSON.stringify({ session_id: "v", session_token: "t" }), { status: 201 })),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sentTo(STREAM)).toHaveLength(0);
  });

  it("does not end the next turn along with this one", async () => {
    const first = stream();
    const second = stream();
    answers[STREAM] = first.answer;
    const { user } = await open();
    await askOnPage(user, "one");
    await first.send({ text: "1" });
    answers[STREAM] = second.answer;
    await user.click(sendButton());
    await askOnPage(user, "two");
    await second.send({ text: "2" });
    await second.end();
    await shows("one", "1\n(Generation stopped)", "two", "2");
  });
});

describe("a long chat", () => {
  const long = chat("long", {
    messages: [
      { text: "old question", sender: "user" },
      { text: "word ".repeat(5000), sender: "bot" },
      { text: "  ", sender: "bot" },
    ],
  });

  it("is summed up for the assistant, and the summary replaces it once the reply is there", async () => {
    const reply = stream();
    keep(long);
    answers["POST /chat/summarize"] = { summary: "We spoke of words." };
    answers[STREAM] = reply.answer;
    const { user } = await open();
    await askOnPage(user, "And now?");
    await waitFor(() => expect(sentTo(STREAM)).toHaveLength(1));
    const [{ messages }] = sentTo("POST /chat/summarize") as [{ messages: { role: string; content: string }[] }];
    expect(messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(askedFor()).toEqual([["Summarize our conversation so far.", "We spoke of words.", "And now?"]]);
    expect(kept()[0]?.messages).toHaveLength(4);
    await reply.send({ text: "This." });
    await reply.end();
    await shows("Summarize our conversation so far.", "We spoke of words.", "And now?", "This.");
    expect(kept()[0]?.messages).toHaveLength(4);
  });

  it("stays as it is when the reply fails", async () => {
    keep(long);
    answers["POST /chat/summarize"] = { summary: "We spoke of words." };
    answers[STREAM] = refuse(500);
    const { user } = await open();
    await askOnPage(user, "And now?");
    await tryAgain();
    expect(kept()[0]?.messages.map(({ text }) => text.slice(0, 12))).toEqual([
      "old question",
      "word word wo",
      "  ",
      "And now?",
    ]);
  });

  it("goes as a whole when it could not be summed up", async () => {
    keep(long);
    answers["POST /chat/summarize"] = refuse(500);
    answers[STREAM] = says("This.");
    const { user } = await open();
    await askOnPage(user, "And now?");
    await waitFor(() => expect(askedFor()).toHaveLength(1));
    expect(askedFor()[0]).toHaveLength(3);
  });

  it("can be stopped while it is summed up", async () => {
    keep(long);
    answers["POST /chat/summarize"] = silence;
    const { user } = await open();
    await askOnPage(user, "And now?");
    await waitFor(() => expect(sentTo("POST /chat/summarize")).toHaveLength(1));
    await user.click(sendButton());
    expect(sendButton()).toHaveAccessibleName("Send message");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sentTo(STREAM)).toHaveLength(0);
    expect(kept()[0]?.messages).toHaveLength(4);
  });
});

describe("a turn that fails", () => {
  it.each([
    [429, "The assistant is handling too many requests right now. Try again in a moment."],
    [422, "That message could not be sent. It may be too long - try shortening it."],
    [403, "Sign in to continue this chat."],
    [503, "The assistant is temporarily unavailable. Try again in a moment."],
    [409, "That message didn't send. Try again."],
  ])("with %i says what can be done", async (status, text) => {
    answers[STREAM] = refuse(status);
    const { user } = await open();
    await askOnPage(user, "Hi");
    await shows("Hi", text);
  });

  it("is tried again with the same question, which is there once", async () => {
    answers[STREAM] = refuse(500);
    const { user } = await open();
    await askOnPage(user, 'say "<b>" & more');
    answers[STREAM] = says("Done.");
    await user.click(await tryAgain());
    await shows('say "<b>" & more', "Done.");
    expect(askedFor()).toEqual([['say "<b>" & more'], ['say "<b>" & more']]);
    expect(kept()[0]?.messages).toHaveLength(2);
  });

  it("is tried again after another question, at the end of the chat", async () => {
    answers[STREAM] = refuse(500);
    const { user } = await open();
    await askOnPage(user, "one");
    const button = await tryAgain();
    answers[STREAM] = says("2");
    await askOnPage(user, "two");
    await shows("one", "The assistant is temporarily unavailable. Try again in a moment.", "two", "2");
    answers[STREAM] = says("1");
    await user.click(button);
    await shows("one", "two", "2", "one", "1");
  });

  it("without a word from the server says so", async () => {
    answers[STREAM] = () => new Response("");
    const { user } = await open();
    await askOnPage(user, "Hi");
    await shows("Hi", "No reply came back.");
    expect(await tryAgain()).toBeVisible();
  });

  it("without an answer calls the assistant unavailable, until there is one or the browser is back online", async () => {
    const isOnline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const status = byId;
    answers[STREAM] = () => Promise.reject(new TypeError("Failed to fetch"));
    const { user } = await open();
    await askOnPage(user, "Hi");
    await shows("Hi", "Could not reach the assistant. Check your connection and try again.");
    expect(status("ai-topbar-status")).toHaveTextContent("Unavailable");
    expect(status("chat-status")).toHaveAttribute("data-state", "unavailable");

    answers[STREAM] = refuse(500);
    await user.click(await tryAgain());
    await waitFor(() => expect(status("ai-topbar-status")).toHaveTextContent("Online"));

    answers[STREAM] = () => Promise.reject(new TypeError("Failed to fetch"));
    await user.click(await tryAgain());
    await waitFor(() => expect(status("ai-topbar-status")).toHaveTextContent("Unavailable"));
    isOnline.mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    expect(status("ai-topbar-status")).toHaveTextContent("Offline");
    isOnline.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("online")));
    expect(status("ai-topbar-status")).toHaveTextContent("Online");
  });

  it("halfway keeps the half, and says why it ends", async () => {
    const dropped = stream();
    answers[STREAM] = dropped.answer;
    const { user } = await open();
    await askOnPage(user, "one");
    await dropped.send({ text: "Half" });
    await dropped.drop();
    await shows("one", "Half\n(Reply cut short - the connection dropped.)");

    const refused = stream();
    answers[STREAM] = refused.answer;
    await askOnPage(user, "two");
    await refused.send({ text: "Part" }, { error: "overloaded", request_id: "r" }, { text: " more" });
    await waitFor(() => expect(transcript().at(-1)).toBe("Part\n(The assistant stopped early. Try again.)"));
    expect(sendButton()).toHaveAccessibleName("Send message");
  });
});

describe("the free messages", () => {
  const quota = () => (byId("ai-quota").hidden ? null : byId("ai-quota").textContent);

  it("are counted down from three, and an account ends the count", async () => {
    keep(chat("one", { messages: questions(3) }));
    answers[STREAM] = says("ok");
    const { user } = await open();
    expect(quota()).toBe("3 free messages left in this chat. Sign in for more.");
    await askOnPage(user, "4");
    await askOnPage(user, "5");
    expect(quota()).toBe("1 free message left in this chat. Sign in for more.");
    await waitFor(() => expect(sendButton()).toHaveAccessibleName("Send message"));
    await askOnPage(user, "6");
    expect(quota()).toBe("Free messages used up in this chat. Sign in to keep going.");
    await changeAccount("ann");
    expect(quota()).toBeNull();
  });

  it("do not show in a chat that has most of them left", async () => {
    keep(chat("one", { messages: questions(2) }));
    await open();
    expect(quota()).toBeNull();
  });

  it("are used up after six, and the next one asks to sign in", async () => {
    keep(chat("one", { messages: questions(6) }));
    const { user, accountDialog } = await open();
    await askOnPage(user, "7");
    expect(accountDialog()).toBe("login");
    expect(transcript().at(-1)).toBe("You've used your free messages. Sign in to keep chatting.");
    expect(sentTo(STREAM)).toHaveLength(0);
    expect(pageInput()).not.toHaveAttribute("readonly");
  });

  it("can be used up in the server's count alone", async () => {
    answers[STREAM] = refuse(401);
    const { user, accountDialog } = await open();
    await askOnPage(user, "Hi");
    await shows("Hi", "You have used the free messages for this browser. Sign in to keep chatting.");
    expect(accountDialog()).toBe("login");
  });
});

describe("below a reply", () => {
  it("another one can be asked for", async () => {
    keep(chat("one"));
    answers[STREAM] = says("Better.");
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Regenerate response" }));
    await shows("one?", "Better.");
    expect(askedFor()).toEqual([["one?"]]);
    expect(kept()[0]?.messages).toHaveLength(2);
  });

  it("the visitor can say what they think of it, and take it back", async () => {
    keep(chat("one"));
    const { user } = await open();
    const [good, bad] = ["Good response", "Bad response"].map((name) => screen.getByRole("button", { name }));
    await user.click(good as HTMLElement);
    expect(good).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector(".msg-feedback-note")).toHaveTextContent("Feedback noted for this session.");
    await waitFor(() => expect(announced()).toBe("Feedback noted for this session."));
    await user.click(bad as HTMLElement);
    expect(good).toHaveAttribute("aria-pressed", "false");
    expect(bad?.querySelector("i")).toHaveClass("fas", "fa-thumbs-down");
    await user.click(bad as HTMLElement);
    expect(bad).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector(".msg-feedback-note")).toBeNull();
    await waitFor(() => expect(announced()).toBe("Feedback cleared."));
  });

  it("its text can be copied as the assistant wrote it", async () => {
    keep(chat("one", { messages: [{ text: "**bold**", sender: "bot" }] }));
    const { user } = await open();
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    const copy = screen.getByRole("button", { name: "Copy text" });
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe("**bold**");
    expect(copy).toHaveClass("copied");
    expect(copy.querySelector(".copy-tooltip")).toHaveClass("show");
    await waitFor(() => expect(copy).not.toHaveClass("copied"), { timeout: 2500 });
    expect(copy.querySelector(".copy-tooltip")).not.toHaveClass("show");
  });
});

describe("the top bar", () => {
  it("adds up what the chat has cost, and names the model", async () => {
    keep(chat("one"), chat("two"));
    const model = "us.anthropic.claude-3-5-sonnet-20241022-v2:0";
    answers[STREAM] = says("ok", { model_id: model, input_tokens: 1200, output_tokens: 30, latency_ms: 800 });
    const { user } = await open("ai", "one");
    expect(byId("ai-usage").hidden).toBe(true);
    await askOnPage(user, "Hi");
    await waitFor(() => expect(byId("ai-usage-tokens")).toHaveTextContent("1,200 / 30"));
    expect(byId("ai-topbar-model")).toHaveTextContent("Claude 3.5 Sonnet");
    expect(byId("ai-usage").hidden).toBe(false);
    answers[STREAM] = says("ok", { input_tokens: 5, output_tokens: 5, latency_ms: 401 });
    await askOnPage(user, "Hi");
    await waitFor(() => expect(byId("ai-usage-tokens")).toHaveTextContent("1,205 / 35"));
    expect(byId("ai-usage-latency")).toHaveTextContent("601 ms");
    answers[STREAM] = says("not measured");
    await askOnPage(user, "Hi");
    await waitFor(() => expect(transcript().at(-1)).toBe("not measured"));
    expect(byId("ai-usage-latency")).toHaveTextContent("601 ms");
    await user.click(inRail("two"));
    expect(byId("ai-usage").hidden).toBe(true);
  });
});
