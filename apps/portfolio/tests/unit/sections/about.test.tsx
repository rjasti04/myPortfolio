import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Skills } from "@/sections/about/Skills";
import { Stats } from "@/sections/about/Stats";
import { resize, scrollTo, setMedia } from "../browser";

beforeEach(() => {
  vi.useFakeTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("the statistics", () => {
  const uptime = () => screen.getByText("Uptime").previousElementSibling as HTMLElement;
  const years = () => screen.getByText("Years of experience").previousElementSibling as HTMLElement;

  it("counts up once each is scrolled to, and ends on the real figure", () => {
    render(<Stats />);
    expect(years()).toHaveTextContent("8+");
    scrollTo(uptime());
    wait(300);
    expect(uptime().textContent).toMatch(/^\d{1,2}\.\d%$/);
    expect(Number.parseFloat(uptime().textContent ?? "")).toBeLessThan(99.9);
    expect(years()).toHaveTextContent("8+");
    wait(700);
    expect(uptime()).toHaveTextContent("99.9%");
    // It pops, then settles without a style of its own.
    wait(2000);
    expect(uptime().style.transform).toBe("");
  });

  it("counts in whole numbers where the figure is one", () => {
    render(<Stats />);
    scrollTo(years());
    const seen = new Set<string>();
    for (let step = 0; step < 60; step++) {
      wait(16);
      seen.add(years().textContent ?? "");
    }
    expect([...seen].every((text) => /^\d\+$/.test(text))).toBe(true);
    expect(seen.size).toBeGreaterThan(4);
  });

  it("stands still for a visitor who prefers less motion", () => {
    setMedia("reducedMotion", true);
    render(<Stats />);
    scrollTo(uptime());
    wait(100);
    expect(uptime()).toHaveTextContent("99.9%");
  });
});

describe("the skills", () => {
  const carousel = () => document.querySelector("[data-skills-carousel]") as HTMLElement;
  const cards = () => [...document.querySelectorAll<HTMLElement>(".skill-group")];
  const dots = () => screen.queryAllByRole("tab");
  const active = () => cards().findIndex((card) => card.classList.contains("is-active"));
  const pause = () => document.getElementById("skills-carousel-pause") as HTMLElement;
  const track = () => document.querySelector(".skills-grid") as HTMLElement;

  function openCarousel() {
    setMedia("narrow", true);
    render(<Skills />);
    scrollTo(carousel());
  }

  it("is a plain grid on a wide screen", () => {
    render(<Skills />);
    scrollTo(carousel());
    wait(10_000);
    expect(carousel()).not.toHaveClass("carousel-initialized");
    expect(pause()).not.toBeVisible();
    for (const card of cards()) expect(card).not.toHaveAttribute("aria-hidden");
  });

  it("shows one card at a time on a narrow one, and names its neighbours for the slide", () => {
    openCarousel();
    expect(carousel()).toHaveClass("carousel-initialized");
    expect(cards()[0]).toHaveClass("is-active", "active");
    expect(cards()[0]).toHaveAttribute("aria-hidden", "false");
    expect(cards()[1]).toHaveClass("is-next");
    expect(cards()[2]).toHaveAttribute("aria-hidden", "true");
    expect(cards().at(-1)).toHaveClass("is-prev");
    expect(dots()).toHaveLength(cards().length);
  });

  it("moves on by itself, around the end", () => {
    openCarousel();
    wait(4500);
    expect(active()).toBe(1);
    for (let card = 1; card < cards().length; card++) wait(4500);
    expect(active()).toBe(0);
  });

  it.each<[string, () => void, (() => void) | undefined]>([
    ["off screen", () => scrollTo(carousel(), false), () => scrollTo(carousel())],
    ["under the pointer", () => fireEvent.mouseEnter(carousel()), () => fireEvent.mouseLeave(carousel())],
    ["while it has focus", () => act(() => dots()[0]?.focus()), () => act(() => dots()[0]?.blur())],
    ["for a visitor who prefers less motion", () => setMedia("reducedMotion", true), undefined],
  ])("waits %s", (_when, hold, release) => {
    openCarousel();
    hold();
    wait(20_000);
    expect(active()).toBe(0);
    if (!release) return;
    release();
    wait(4500);
    expect(active()).toBe(1);
  });

  it("can be paused, which its name does not change with", () => {
    openCarousel();
    const name = pause().textContent;
    fireEvent.click(pause());
    expect(pause()).toHaveAttribute("aria-pressed", "true");
    expect(pause()).toHaveTextContent(name ?? "");
    wait(20_000);
    expect(active()).toBe(0);
    fireEvent.click(pause());
    expect(pause()).toHaveAttribute("aria-pressed", "false");
    wait(4500);
    expect(active()).toBe(1);
  });

  it("gives a card chosen by its dot the full time", () => {
    openCarousel();
    wait(4000);
    fireEvent.click(dots()[3] as HTMLElement);
    expect(active()).toBe(3);
    wait(4000);
    expect(active()).toBe(3);
    wait(500);
    expect(active()).toBe(4);
  });

  it("is one Tab stop, with the arrow keys, Home and End inside it", () => {
    openCarousel();
    const last = cards().length - 1;
    act(() => dots()[0]?.focus());
    for (const [key, card] of [
      ["ArrowRight", 1],
      ["ArrowLeft", 0],
      ["ArrowLeft", last],
      ["ArrowRight", 0],
      ["End", last],
      ["Home", 0],
      ["ArrowDown", 0],
    ] as const) {
      fireEvent.keyDown(document.activeElement as Element, { key });
      expect(active()).toBe(card);
      expect(dots()[card]).toHaveFocus();
      expect(dots().map((dot) => dot.tabIndex)).toEqual(cards().map((_, index) => (index === card ? 0 : -1)));
      expect(dots()[card]).toHaveAttribute("aria-selected", "true");
    }
  });

  it("follows a sideways swipe, not a scroll or a tap", () => {
    openCarousel();
    const drag = (x: number, y = 0) => {
      fireEvent.touchStart(track(), { touches: [{ clientX: 200, clientY: 200 }] });
      fireEvent.touchEnd(track(), { changedTouches: [{ clientX: 200 + x, clientY: 200 + y }] });
    };
    drag(-80);
    expect(active()).toBe(1);
    drag(80);
    expect(active()).toBe(0);
    drag(-20);
    drag(-60, 200);
    expect(active()).toBe(0);
  });

  it("is as tall as its tallest card, also when its view is shown later", () => {
    openCarousel();
    const title = screen.getByRole("heading", { name: "Technical skills" });
    // Hidden, it has no size, and the stylesheet's minimum holds.
    resize(title);
    expect(track().style.height).toBe("");
    // A card is as tall as its text, or as the track if that is taller.
    cards().forEach((card, index) => {
      const get = () => Math.max(300 + index * 10, Number.parseFloat(track().style.height) || 0);
      Object.defineProperty(card, "scrollHeight", { get });
    });
    for (let time = 0; time < 3; time++) {
      resize(title);
      expect(track().style.height).toBe("380px");
    }
  });

  it("shows every card again when the screen widens", () => {
    openCarousel();
    setMedia("narrow", false);
    expect(carousel()).not.toHaveClass("carousel-initialized");
    expect(track().style.height).toBe("");
    // Without this class the reveal styles would leave them invisible.
    for (const card of cards()) expect(card).toHaveClass("active");
  });
});
