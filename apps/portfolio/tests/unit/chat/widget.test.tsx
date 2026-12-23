import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  answers,
  byId,
  chat,
  isWidgetOpen,
  keep,
  kept,
  open,
  pageInput,
  refuse,
  says,
  silence,
  stream,
  toggle,
  transcript,
  widgetInput,
} from "./page";

const STREAM = "POST /chat/stream";
const inWidget = (name: string) => within(byId("chat-dialog")).getByRole("button", { name });
const said = () => transcript("chat-messages");
const GREETING = "Ask about Rajeev's work, or anything else.";

async function openWidget() {
  const page = await open("home");
  await page.user.click(toggle());
  return page;
}

describe("the chat in the corner", () => {
  it("opens over the page, which can then not be reached", async () => {
    const { user } = await open("home");
    expect(byId("chat-dialog")).toHaveAttribute("aria-hidden", "true");
    await user.click(toggle());
    expect(isWidgetOpen()).toBe(true);
    expect(byId("chat-dialog")).toHaveAttribute("aria-modal", "true");
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(widgetInput()).toHaveFocus();
    expect(document.body).toHaveClass("chat-open");
    expect(document.querySelector("main")).toHaveAttribute("inert");
    // Tab goes round in the dialog.
    act(() => inWidget("Open full AI workspace").focus());
    await user.tab({ shift: true });
    expect(inWidget("Send message")).toHaveFocus();
    await user.tab();
    expect(inWidget("Open full AI workspace")).toHaveFocus();
  });

  it("closes with its buttons, Escape, a click beside it and by going elsewhere", async () => {
    const { user, goTo } = await open("home");
    for (const [close, focused] of [
      [() => user.click(toggle()), toggle],
      [() => user.click(inWidget("Close chat")), toggle],
      [() => user.keyboard("{Escape}"), toggle],
      [() => act(async () => document.body.click()), null],
      [() => goTo("home"), () => byId("home")],
    ] as const) {
      await user.click(toggle());
      expect(isWidgetOpen()).toBe(true);
      await close();
      expect(isWidgetOpen()).toBe(false);
      expect(document.body).not.toHaveClass("chat-open");
      expect(document.querySelector("main")).not.toHaveAttribute("inert");
      if (focused) expect(focused()).toHaveFocus();
    }
  });

  it("greets in a new chat and offers questions", async () => {
    answers[STREAM] = says("A lot.");
    const { user } = await openWidget();
    expect(said()).toEqual([GREETING]);
    expect(byId("chat-widget-starters").hidden).toBe(false);
    await user.type(widgetInput(), "half a thought");
    await user.click(inWidget("Technical skills"));
    await waitFor(() => expect(said()).toHaveLength(3));
    expect(said()[0]).toBe(GREETING);
    expect(said()[2]).toBe("A lot.");
    expect(byId("chat-widget-starters").hidden).toBe(true);
    expect(widgetInput()).toHaveValue("");
    expect(kept()[0]?.messages).toHaveLength(2);
    // There is no room for them here.
    expect(byId("chat-messages").querySelector(".msg-actions")).toBeNull();
    await user.click(inWidget("New chat"));
    expect(said()).toEqual([GREETING]);
  });

  it("shows the chat of the AI page, and goes there", async () => {
    keep(chat("one"));
    const { user } = await openWidget();
    expect(said()).toEqual(["one?", "one!"]);
    await user.click(inWidget("Open full AI workspace"));
    expect(window.location.hash).toBe("#ai");
    expect(isWidgetOpen()).toBe(false);
    expect(pageInput()).toHaveFocus();
    expect(transcript()).toEqual(["one?", "one!"]);
  });

  it("answers, and stops when asked to", async () => {
    const reply = stream();
    answers[STREAM] = reply.answer;
    const { user } = await openWidget();
    await user.type(widgetInput(), "Hi{Enter}");
    await waitFor(() => expect(said()).toEqual([GREETING, "Hi", "Thinking…", ""]));
    expect(byId("chat-messages")).toHaveAttribute("aria-busy", "true");
    expect(widgetInput()).toHaveAttribute("readonly");
    await user.click(inWidget("New chat"));
    expect(kept()).toHaveLength(1);
    await reply.send({ text: "Half" });
    await user.click(inWidget("Stop generating"));
    expect(said()).toEqual([GREETING, "Hi", "Half\n(Generation stopped)"]);
    expect(widgetInput()).toHaveFocus();
  });

  it("opens by itself for a failure, but not over the AI page, which shows it", async () => {
    let fail = (_: Response) => {};
    answers[STREAM] = () => new Promise<Response>((resolve) => (fail = resolve));
    const { user, goTo } = await openWidget();
    await user.type(widgetInput(), "Hi{Enter}");
    await user.click(toggle());
    await act(async () => fail(refuse(500)()));
    await waitFor(() => expect(isWidgetOpen()).toBe(true));
    expect(said().at(-1)).toBe("The assistant is temporarily unavailable. Try again in a moment.");

    await user.click(inWidget("Try again"));
    await goTo("ai");
    await act(async () => fail(refuse(500)()));
    await waitFor(() => expect(transcript()).toHaveLength(2));
    expect(isWidgetOpen()).toBe(false);
  });

  it("stays closed when the visitor has to sign in first", async () => {
    let refuseIt = () => {};
    answers[STREAM] = () => new Promise<Response>((resolve) => (refuseIt = () => resolve(refuse(401)())));
    const { user, accountDialog } = await openWidget();
    await user.type(widgetInput(), "Hi{Enter}");
    await user.click(toggle());
    await act(async () => refuseIt());
    await waitFor(() => expect(accountDialog()).toBe("login"));
    expect(isWidgetOpen()).toBe(false);
    expect(kept()[0]?.messages).toHaveLength(1);
  });

  it("stays open under a question or the account dialog, which take Escape first", async () => {
    const { user } = await openWidget();
    const { confirmAction } = await import("@/app/confirm");
    await act(async () => void confirmAction({ title: "Sure?", body: "Really.", confirmLabel: "Yes" }));
    const question = await screen.findByRole("alertdialog", { name: "Sure?" });
    await user.keyboard("{Escape}");
    expect(isWidgetOpen()).toBe(true);
    await act(async () => void confirmAction({ title: "Sure?", body: "Really.", confirmLabel: "Yes" }));
    await user.click(within(question).getByRole("button", { name: "Yes" }));
    expect(isWidgetOpen()).toBe(true);
    await user.keyboard("{Escape}");
    expect(isWidgetOpen()).toBe(false);
  });

  it("can be moved by its button, which does not open it", async () => {
    answers[STREAM] = silence;
    await open("home");
    const widget = document.querySelector(".chat-widget") as HTMLElement;
    const drag = (dx: number, dy: number) => {
      fireEvent.pointerDown(toggle(), { clientX: 100, clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(toggle(), { clientX: 100 + dx, clientY: 100 + dy, pointerId: 1 });
      fireEvent.pointerUp(toggle(), { pointerId: 1 });
      fireEvent.click(toggle());
    };
    drag(-50, -20);
    expect(widget.style.transform).toBe("translate(-50px, -20px)");
    expect(isWidgetOpen()).toBe(false);
    drag(10, 0);
    expect(widget.style.transform).toBe("translate(-40px, -20px)");
    // A hand that shakes a little still clicks.
    drag(5, 5);
    expect(widget.style.transform).toBe("translate(-40px, -20px)");
    expect(isWidgetOpen()).toBe(true);
  });
});
