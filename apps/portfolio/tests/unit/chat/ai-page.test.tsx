import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { setMedia } from "../browser";
import {
  agree,
  announced,
  answers,
  askedFor,
  askOnPage,
  byId,
  chat,
  chooseInMenu,
  current,
  inRail,
  keep,
  kept,
  listed,
  open,
  pageInput,
  RAIL_KEY,
  row,
  says,
  sendButton,
  sentTo,
  shows,
  silence,
  stream,
  transcript,
} from "./page";

const STREAM = "POST /chat/stream";
const rail = () => byId("ai-sidebar");
const type = (text: string) => fireEvent.change(pageInput(), { target: { value: text } });

describe("the question field", () => {
  it("counts tokens, warns near the limit and does not send what is over it", async () => {
    const { user } = await open();
    const counter = byId("ai-token-counter");
    expect(counter.hidden).toBe(true);
    type("hello world");
    expect(counter).toHaveTextContent("4 / 2000 tokens");
    expect(counter).not.toHaveClass("is-warn");
    type("a".repeat(6000));
    expect(counter).toHaveClass("is-warn");
    type("a".repeat(7900));
    expect(counter).toHaveClass("is-over");
    expect(counter).not.toHaveClass("is-warn");
    expect(sendButton()).toBeEnabled();

    type("a".repeat(8000));
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAttribute("title", "Message too long (2001/2000 tokens)");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This message is over the 2000-token limit. Shorten it to send.",
    );
    expect(pageInput()).toBeInvalid();
    expect(pageInput()).toHaveAccessibleDescription(/over the 2000-token limit/);
    act(() => pageInput().focus());
    await user.keyboard("{Enter}");
    expect(transcript()).toEqual([]);

    type("short");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(pageInput()).not.toHaveAttribute("aria-invalid");
    expect(sendButton()).toBeEnabled();
  });

  it("sends with Enter, but not with Shift, nor while an input method is at work, nor when it is blank", async () => {
    answers[STREAM] = silence;
    const { user } = await open();
    await user.type(pageInput(), "one{Shift>}{Enter}{/Shift}two");
    expect(pageInput()).toHaveValue("one\ntwo");
    fireEvent.keyDown(pageInput(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(pageInput(), { key: "Enter", keyCode: 229 });
    expect(transcript()).toEqual([]);
    await user.keyboard("{Enter}");
    expect(kept()[0]?.messages).toEqual([{ text: "one\ntwo", sender: "user" }]);

    await user.click(sendButton());
    await user.type(pageInput(), "   {Enter}");
    expect(kept()[0]?.messages).toHaveLength(1);
  });

  it("does not take the focus back once the visitor has left the page", async () => {
    const reply = stream();
    answers[STREAM] = reply.answer;
    const { user, goTo } = await open();
    await askOnPage(user, "Hi");
    await goTo("home");
    await reply.send({ text: "ok" });
    await reply.end();
    await waitFor(() => expect(announced()).toBe("Response received"));
    expect(byId("home")).toHaveFocus();
  });
});

describe("speaking a question", () => {
  /** The browser's speech recognition, which a test speaks for. */
  let voice: FakeRecognition;
  const listening = (recognition: FakeRecognition) => {
    voice = recognition;
  };
  class FakeRecognition {
    onresult: ((event: object) => void) | null = null;
    onerror: (() => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn(() => act(() => this.onend?.()));
    abort = vi.fn(() => act(() => this.onend?.()));
    constructor() {
      listening(this);
    }
    hear(...words: string[]) {
      this.onresult?.({ results: words.map((transcript) => [{ transcript }]) });
    }
  }
  const mic = () => byId("ai-page-mic-btn");
  const bar = () => byId("ai-page-voice-bar");
  const inBar = (name: string) => within(bar()).getByRole("button", { name });
  const start = async () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    const page = await open();
    await page.user.click(mic());
    return page;
  };

  it("is not offered where the browser cannot listen", async () => {
    await open();
    expect(mic()).toBeNull();
    expect(byId("chat-mic-btn")).toBeNull();
  });

  it("shows that it listens, and puts the words in the field", async () => {
    const { user } = await start();
    expect(bar().hidden).toBe(false);
    expect(byId("ai-page-form")).toHaveClass("is-recording");
    expect(bar().querySelectorAll(".voice-wave span")).toHaveLength(12);
    expect(inBar("Stop recording")).toHaveFocus();
    await waitFor(() => expect(announced()).toBe("Listening. Speak your message."));
    voice.hear("What is", " Kafka? ");
    await user.click(inBar("Stop recording"));
    expect(bar().hidden).toBe(true);
    expect(pageInput()).toHaveValue("What is  Kafka?");
    expect(pageInput()).toHaveFocus();
    expect(transcript()).toEqual([]);
  });

  it("sends them at once when asked to", async () => {
    answers[STREAM] = says("A log.");
    const { user } = await start();
    voice.hear("What is Kafka?");
    await user.click(inBar("Stop recording and send"));
    await shows("What is Kafka?", "A log.");
  });

  it("forgets them on Cancel, on Escape and when the microphone is refused", async () => {
    const { user } = await start();
    for (const cancel of [
      () => user.click(inBar("Cancel voice input")),
      () => user.keyboard("{Escape}"),
      () =>
        act(async () => {
          voice.onerror?.();
          voice.onend?.();
        }),
    ]) {
      voice.hear("a secret");
      await cancel();
      expect(bar().hidden).toBe(true);
      expect(pageInput()).toHaveValue("");
      expect(mic()).toHaveFocus();
      await waitFor(() => expect(announced()).toBe("Voice input cancelled."));
      await user.click(mic());
    }
    await user.click(inBar("Stop recording"));
    await waitFor(() => expect(announced()).toBe("No speech detected."));
  });
});

describe("following a reply", () => {
  const scroller = () => document.querySelector(".ai-content-area") as HTMLElement;
  const scrolls = () => vi.mocked(scroller().scrollTo).mock.calls.length;
  /** jsdom has no layout, so this says how far the reader is from the end. */
  const readAt = (distance: number) => {
    Object.defineProperties(scroller(), {
      scrollHeight: { value: 5000, configurable: true },
      clientHeight: { value: 500, configurable: true },
      scrollTop: { value: 4500 - distance, configurable: true },
    });
    fireEvent.scroll(scroller());
  };

  it("goes along with somebody at the end, and leaves somebody further up alone", async () => {
    const reply = stream();
    answers[STREAM] = reply.answer;
    const { user } = await open();
    await askOnPage(user, "Hi");
    readAt(149);
    const before = scrolls();
    await reply.send({ text: "one " });
    await waitFor(() => expect(scrolls()).toBe(before + 1));
    readAt(150);
    await reply.send({ text: "two" });
    await waitFor(() => expect(transcript().at(-1)).toBe("one two"));
    await reply.end();
    expect(scrolls()).toBe(before + 1);
  });

  it("offers a way back to the end from further up", async () => {
    keep(chat("one"));
    const { user } = await open();
    const jump = byId("ai-jump-btn");
    readAt(259);
    expect(jump.hidden).toBe(true);
    readAt(260);
    expect(jump.hidden).toBe(false);
    await user.click(jump);
    expect(scroller().scrollTo).toHaveBeenLastCalledWith({ top: 5000, behavior: "smooth" });
    expect(pageInput()).toHaveFocus();
    setMedia("reducedMotion", true);
    readAt(300);
    await user.click(jump);
    expect(scroller().scrollTo).toHaveBeenLastCalledWith({ top: 5000, behavior: "auto" });
  });

  it("begins at the end of a chat, and at the top of an empty page", async () => {
    keep(chat("one"));
    const { goTo } = await open("home");
    readAt(3000);
    vi.mocked(scroller().scrollTo).mockClear();
    await goTo("ai");
    expect(scroller().scrollTo).toHaveBeenCalledWith({ top: 5000, behavior: "instant" });
    await goTo("home");
    keep();
    localStorage.clear();
    vi.mocked(scroller().scrollTo).mockClear();
  });

  it("does not scroll an empty page", async () => {
    await open();
    expect(scroller().scrollTo).not.toHaveBeenCalled();
  });
});

describe("the list of chats", () => {
  it("is closed until it is opened, and stays as it was left", async () => {
    localStorage.setItem(RAIL_KEY, "true");
    const { user } = await open();
    expect(rail()).toHaveAttribute("inert");
    expect(rail()).toHaveAttribute("aria-hidden", "true");
    expect(byId("ai-layout")).toHaveClass("sidebar-hidden");
    const openButton = screen.getByRole("button", { name: "Open chat history" });
    expect(openButton).toHaveAttribute("aria-expanded", "false");
    await user.click(openButton);
    expect(rail()).not.toHaveAttribute("inert");
    expect(byId("sidebar-close-btn")).toHaveFocus();
    expect(localStorage.getItem(RAIL_KEY)).toBe("false");
    await user.click(byId("sidebar-close-btn"));
    expect(openButton).toHaveFocus();
    expect(localStorage.getItem(RAIL_KEY)).toBe("true");
  });

  it("lies over the chat on a small screen, and gets out of the way", async () => {
    keep(chat("one"), chat("two"));
    setMedia("tablet", true);
    const { user } = await open("ai", "one");
    const reopen = () => user.click(byId("sidebar-open-btn"));
    for (const [leave, focused] of [
      [() => user.click(byId("ai-sidebar-scrim")), true],
      [() => user.keyboard("{Escape}"), true],
      [() => user.click(row("two")), false],
      [() => user.click(inRail("New chat")), false],
    ] as const) {
      await leave();
      expect(rail()).toHaveAttribute("inert");
      expect(document.activeElement === byId("sidebar-open-btn")).toBe(focused);
      // Only the visitor's own choice is kept.
      expect(localStorage.getItem(RAIL_KEY)).toBe("false");
      await reopen();
    }
    // Escape is the menu's own first, then the question's.
    await user.click(inRail("Options for two"));
    await user.keyboard("{Escape}");
    expect(rail()).not.toHaveAttribute("inert");
    await chooseInMenu(user, "two", "Delete");
    await user.keyboard("{Escape}");
    expect(rail()).not.toHaveAttribute("inert");
  });

  it("stays open next to the chat on a wide screen", async () => {
    keep(chat("one"), chat("two"));
    const { user } = await open("ai", "one");
    await user.click(row("two"));
    await user.keyboard("{Escape}");
    expect(rail()).not.toHaveAttribute("inert");
    expect(current()).toBe("two");
    expect(row("two")).toHaveAttribute("aria-current", "true");
    expect(row("one")).not.toHaveAttribute("aria-current");
  });

  it("can be searched once there are four", async () => {
    keep(chat("Kafka"), chat("Spark"), chat("Quantum"));
    const { user } = await open();
    const search = byId("ai-sidebar-search-container");
    expect(search).toHaveClass("hidden");
    await user.click(inRail("New chat"));
    expect(search).not.toHaveClass("hidden");
    const field = within(rail()).getByRole("searchbox", { name: "Search chats" });
    await user.type(field, " KA");
    expect(listed()).toEqual(["Kafka"]);
    await user.type(field, "x");
    expect(listed()).toEqual([]);
    expect(byId("ai-sidebar-history")).toHaveTextContent("No chats match that search.");
  });

  it("starts a new chat next to the others", async () => {
    keep(chat("one"));
    const { user } = await open();
    await user.click(inRail("New chat"));
    expect(listed()).toEqual(["New chat", "one"]);
    expect(current()).toBe("New chat");
    expect(byId("ai-page-container")).toHaveClass("empty-state");
    await user.click(row("one"));
    expect(transcript()).toEqual(["one?", "one!"]);
  });

  it("does not move while a reply comes in", async () => {
    keep(chat("one"), chat("two"));
    answers[STREAM] = silence;
    const { user } = await open("ai", "one");
    await askOnPage(user, "Hi");
    await user.click(row("two"));
    expect(current()).toBe("one");
    expect(inRail("New chat")).toBeDisabled();
    await user.click(inRail("Delete all chats"));
    await chooseInMenu(user, "two", "Delete");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("a chat's menu", () => {
  const menuButton = () => inRail("Options for one");

  it("opens with the keyboard on its first entry, and is walked with the arrows", async () => {
    keep(chat("one"), chat("two"));
    const { user } = await open();
    await user.click(menuButton());
    expect(menuButton()).toHaveAttribute("aria-expanded", "true");
    const [rename, remove] = screen.getAllByRole("menuitem");
    expect(rename).toHaveFocus();
    for (const [key, item] of [
      ["ArrowDown", remove],
      ["ArrowDown", rename],
      ["ArrowUp", remove],
      ["Home", rename],
      ["End", remove],
    ] as const) {
      await user.keyboard(`{${key}}`);
      expect(item).toHaveFocus();
    }
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(menuButton()).toHaveFocus();
  });

  it("closes with its button, a click elsewhere and another chat's menu", async () => {
    keep(chat("one"), chat("two"));
    const { user } = await open();
    for (const target of [menuButton(), byId("ai-thread-title"), inRail("Options for two")]) {
      await user.click(menuButton());
      await user.click(target);
      expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    }
    expect(screen.getAllByRole("menu")).toHaveLength(1);
  });

  it("opens upwards at the end of the list", async () => {
    keep(chat("one"));
    const { user } = await open();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return { bottom: this.matches('[role="menu"]') ? 101 : 100 } as DOMRect;
    });
    await user.click(menuButton());
    expect(screen.getByRole("menu")).toHaveClass("drop-up");
  });

  it("renames the chat: Enter and leaving the field keep the name, Escape does not", async () => {
    keep(chat("one"), chat("two"));
    const { user } = await open();
    await chooseInMenu(user, "one", "Rename");
    const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Rename chat" });
    expect(field()).toHaveFocus();
    expect(field().selectionEnd).toBe(3);
    await user.keyboard("first{Enter}");
    expect(listed()).toEqual(["first", "two"]);
    expect(row("first")).toHaveFocus();
    expect(byId("ai-thread-title")).toHaveTextContent("first");

    await chooseInMenu(user, "two", "Rename");
    await user.keyboard("other{Escape}");
    expect(listed()).toEqual(["first", "two"]);
    expect(row("two")).toHaveFocus();

    await chooseInMenu(user, "two", "Rename");
    await user.keyboard("second");
    await user.click(pageInput());
    expect(listed()).toEqual(["first", "second"]);
    expect(pageInput()).toHaveFocus();

    await chooseInMenu(user, "second", "Rename");
    await user.clear(field());
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    expect(field()).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(kept().map(({ title }) => title)).toEqual(["first", "second"]);
  });

  it("deletes the chat after a question", async () => {
    keep(chat("one"));
    const { user } = await open();
    await chooseInMenu(user, "one", "Delete");
    await agree(user, "Delete");
    expect(listed()).toEqual(["New chat"]);
    await waitFor(() => expect(byId("new-chat-btn")).toHaveFocus());
    expect(sentTo("DELETE /chat/history/id-of-one")).toHaveLength(0);
    expect(askedFor()).toEqual([]);
  });
});
