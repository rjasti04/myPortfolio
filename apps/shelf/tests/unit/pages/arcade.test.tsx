import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ArcadePage } from "@/apps/arcade/ArcadePage.tsx";
import { address, kept, open } from "./open.tsx";

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const cartridge = (name: string) => button(new RegExp(`^${name},`));
const heading = () => screen.getByRole("heading", { level: 2, name: /^(2048|Tetris|Flapper|Stack|Snake|Breaker)$/ });

beforeEach(() => {
  // jsdom draws nothing: the games and pictures skip drawing without a context.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(Math, "random").mockReturnValue(0);
});

describe("the console", () => {
  it("opens on Breaker, with the cartridge pressed and its buttons only", () => {
    open(<ArcadePage />, "/arcade");
    expect(heading()).toHaveTextContent("Breaker");
    expect(address()).toBe("#breaker");
    expect(cartridge("Breaker")).toHaveAttribute("aria-pressed", "true");
    expect(cartridge("Snake")).toHaveAttribute("aria-pressed", "false");
    expect(button("Move left")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Slide/ })).toBeNull();
    expect(screen.getByRole("application", { name: "Breaker screen" })).toBeVisible();
  });

  it("opens the game the address names, and a cartridge changes it", async () => {
    const { user } = open(<ArcadePage />, "/arcade#snake");
    expect(heading()).toHaveTextContent("Snake");
    expect(button("Turn up")).toBeVisible();
    expect(document.title).toBe("Snake · Arcade | Rajeev Jasti");
    await user.click(cartridge("2048"));
    expect(heading()).toHaveTextContent("2048");
    expect(address()).toBe("#2048");
    expect(cartridge("2048")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("application", { name: "2048 screen" })).toHaveFocus();
  });

  it("starts, pauses and resumes from the one button, and a pad press starts a run", async () => {
    const { user } = open(<ArcadePage />, "/arcade#2048");
    fireEvent.pointerDown(button("Slide right"), { pointerId: 1 });
    expect(screen.getByText("Score").parentElement).toHaveTextContent("4");
    fireEvent.pointerDown(button("Pause"));
    expect(screen.getByRole("group", { name: "Paused" })).toBeVisible();
    await user.click(within(screen.getByRole("group", { name: "Paused" })).getByRole("button", { name: "Resume" }));
    expect(button("Pause")).toBeVisible();
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(screen.getAllByRole("button", { name: "Resume" })).toHaveLength(2);
  });

  it("names a cartridge's best for a screen reader", () => {
    localStorage.setItem("rj-arcade:best:snake", "1234");
    open(<ArcadePage />, "/arcade");
    expect(cartridge("Snake")).toHaveAccessibleName("Snake, best score 1,234");
    expect(cartridge("Tetris")).toHaveAccessibleName("Tetris, not played yet");
  });
});

describe("the toolbar", () => {
  it("keeps the sound setting under the old key", async () => {
    const { user } = open(<ArcadePage />, "/arcade");
    expect(button("Sound on")).toBeVisible();
    await user.click(button("Sound on"));
    expect(button("Sound off")).toBeVisible();
    expect(localStorage.getItem("rj-arcade:muted")).toBe("1");
  });

  it("clears the scores with an Undo that brings them back", async () => {
    localStorage.setItem("rj-arcade:best:tetris", "224");
    localStorage.setItem("rj-arcade:best:stack", "1");
    localStorage.setItem("rj-arcade:best:2048", "240");
    const { user } = open(<ArcadePage />, "/arcade");
    await user.click(button("Clear my scores"));
    expect(screen.getByRole("status")).toHaveTextContent("Cleared 3 saved scores.");
    expect(cartridge("Tetris")).toHaveAccessibleName("Tetris, not played yet");
    await user.click(button("Undo"));
    expect(cartridge("Tetris")).toHaveAccessibleName("Tetris, best score 224");
    expect(localStorage.getItem("rj-arcade:best:2048")).toBe("240");
    await user.click(button("Clear my scores"));
    await user.click(button("Clear my scores"));
    expect(screen.getByRole("status")).toHaveTextContent("There were no scores to clear.");
  });
});

describe("the page", () => {
  it("opens How it works from the address", () => {
    open(<ArcadePage />, "/arcade#about");
    expect(screen.getByRole("dialog", { name: "How it works" })).toBeVisible();
  });

  it("keeps nothing but scores and sound", async () => {
    const { user } = open(<ArcadePage />, "/arcade#2048");
    fireEvent.pointerDown(button("Slide right"), { pointerId: 1 });
    await user.click(cartridge("Stack"));
    expect(Object.keys(localStorage).sort()).toEqual(["rj-arcade:best:2048"]);
    expect(kept()).not.toContain("rj-theme");
  });
});
