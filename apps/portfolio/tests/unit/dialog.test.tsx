import { act, fireEvent, render, screen } from "@testing-library/react";
import type { MouseEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "@/app/ConfirmDialog";
import { answer, confirmAction } from "@/app/confirm";
import ResumeDialog from "@/app/ResumeDialog";
import { closeResume, previewResume } from "@/app/resume";
import { setMedia } from "./browser";

const QUESTION = { title: "Delete this chat?", body: "It cannot be restored.", confirmLabel: "Delete" };

/** A finger on the panel that moves down by `distance` pixels. */
function swipe(panel: Element, distance: number): void {
  const at = (pageY: number) => ({ touches: [{ pageY }] as unknown as Touch[] });
  fireEvent.touchStart(panel, at(100));
  fireEvent.touchMove(panel, at(100 + distance));
  fireEvent.touchEnd(panel, { touches: [] });
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => {
    answer(false);
    closeResume();
  });
  vi.useRealTimers();
});

describe("the question before something final", () => {
  const dialog = () => screen.getByRole("alertdialog", { name: QUESTION.title });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  /** Asks, and keeps the answer once there is one. */
  function ask() {
    const answers: boolean[] = [];
    act(() => void confirmAction(QUESTION).then((agreed) => answers.push(agreed)));
    return answers;
  }

  beforeEach(() => {
    render(
      <>
        <button type="button">Opener</button>
        <ConfirmDialog />
      </>,
    );
    screen.getByRole("button", { name: "Opener" }).focus();
  });

  it("starts on the safe answer, and hands the focus back before it answers", async () => {
    const answers = ask();
    expect(dialog()).toHaveAccessibleDescription("It cannot be restored.");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    press("Delete");
    expect(document.activeElement).toHaveTextContent("Opener");
    await wait(0);
    expect(answers).toEqual([true]);
  });

  it.each([
    ["Cancel", () => press("Cancel")],
    ["Escape", () => fireEvent.keyDown(document.body, { key: "Escape" })],
    [
      "a click beside it",
      () => {
        fireEvent.pointerDown(dialog());
        fireEvent.click(dialog());
      },
    ],
    ["another question", () => void ask()],
  ])("takes %s for a no", async (_, refuse) => {
    const answers = ask();
    refuse();
    await wait(0);
    expect(answers).toEqual([false]);
  });

  it("takes a swipe for a no, once it has left the screen", async () => {
    const answers = ask();
    swipe(dialog(), 100);
    await wait(199);
    expect(answers).toEqual([]);
    await wait(1);
    expect(answers).toEqual([false]);
    expect(document.querySelector(".confirm-modal")).not.toHaveClass("active");
  });
});

describe("the résumé preview", () => {
  const panel = () => document.querySelector(".pdf-modal-panel") as HTMLElement;
  const isOpen = () => document.querySelector("#resume-pdf-modal")?.classList.contains("active");

  beforeEach(() => {
    setMedia("hover", true);
    render(<ResumeDialog />);
    act(() => previewResume({ preventDefault() {} } as MouseEvent));
    expect(isOpen()).toBe(true);
  });

  it("follows a finger that goes down, and springs back from a short way", async () => {
    fireEvent.touchStart(panel(), { touches: [{ pageY: 100 }] });
    fireEvent.touchMove(panel(), { touches: [{ pageY: 80 }] });
    expect(panel().style.transform).toBe("");
    fireEvent.touchMove(panel(), { touches: [{ pageY: 170 }] });
    expect(panel().style.transform).toBe("translateY(70px)");
    fireEvent.touchEnd(panel(), { touches: [] });
    await wait(1000);
    expect(panel().style.transform).toBe("");
    expect(isOpen()).toBe(true);
  });

  it("closes after a longer way", async () => {
    swipe(panel(), 71);
    await wait(200);
    expect(isOpen()).toBe(false);
    expect(panel().style.transform).toBe("");
  });

  it("scrolls instead while its content is scrolled", async () => {
    panel().scrollTop = 10;
    swipe(panel(), 150);
    await wait(1000);
    expect(isOpen()).toBe(true);
  });
});
