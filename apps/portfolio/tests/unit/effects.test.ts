import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPointerEffects } from "@/app/pointer-effects";
import { startReveals } from "@/app/reveals";
import { scrollTo, setMedia } from "./browser";

let stop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  stop();
  document.body.replaceChildren();
});

function build(markup: string): HTMLElement[] {
  document.body.append(document.createRange().createContextualFragment(markup));
  return [...document.querySelectorAll<HTMLElement>("[data-test]")];
}

const place = (element: HTMLElement | undefined, top: number, height: number) => {
  if (element) element.getBoundingClientRect = () => new DOMRect(0, top, 100, height);
};
const isArmed = () => document.documentElement.classList.contains("reveals-armed");

describe("reveals", () => {
  const PAGE = `
    <section><div class="reveal" data-test></div></section>
    <section><div class="stats-grid"><p class="reveal" data-test></p><p class="reveal" data-test></p></div></section>`;

  it("shows each element as it is scrolled to, one after another within a grid", () => {
    const [seen, first, second] = build(PAGE);
    place(seen, 100, 200);
    stop = startReveals();
    expect(isArmed()).toBe(true);
    // Already on screen: hiding it first would be a flash.
    expect(seen).toHaveClass("active");
    expect(first).not.toHaveClass("active");
    expect(second?.style.getPropertyValue("--reveal-delay")).toBe("80ms");
    scrollTo(first as HTMLElement);
    expect(first).toHaveClass("active");
    expect(second).not.toHaveClass("active");
  });

  it("watches what a view gets later", async () => {
    build(PAGE);
    stop = startReveals();
    const late = document.createElement("div");
    late.className = "reveal";
    document.querySelector("section")?.append(late);
    await vi.advanceTimersByTimeAsync(0);
    scrollTo(late);
    expect(late).toHaveClass("active");
  });

  it("hides nothing for a visitor who prefers less motion", () => {
    setMedia("reducedMotion", true);
    const elements = build(PAGE);
    stop = startReveals();
    expect(isArmed()).toBe(false);
    for (const element of elements) expect(element).toHaveClass("active");
  });
});

describe("pointer effects", () => {
  it("lifts a marked control and puts it back", () => {
    setMedia("hover", true);
    const [button, other] = build("<button data-spring-hover data-test>Go <i></i></button><p data-test></p>");
    stop = startPointerEffects();
    fireEvent.mouseOver(button?.firstElementChild as Element);
    vi.advanceTimersByTime(1500);
    expect(button?.style.transform).toBe("translateY(-3px) scale(1.03)");
    fireEvent.mouseOver(other as Element);
    vi.advanceTimersByTime(1500);
    expect(button?.style.transform).toBe("");
  });

  it("leans a card towards the pointer, within its limit, and lets it go", () => {
    setMedia("hover", true);
    const [card] = build('<article class="tilt-card" data-test></article>');
    place(card, 0, 100);
    stop = startPointerEffects();
    fireEvent.mouseOver(card as Element);
    fireEvent.mouseMove(card as Element, { clientX: 1000, clientY: 50 });
    vi.advanceTimersByTime(20);
    expect(card?.style.transform).toContain("rotateY(4deg)");
    // Scrolling moves the card under a pointer that stays where it is.
    place(card, -50, 100);
    fireEvent.scroll(window);
    vi.advanceTimersByTime(20);
    expect(card?.style.transform).toContain("rotateX(-4deg)");
    fireEvent.mouseLeave(document.documentElement);
    expect(card?.style.transform).toBe("");
    fireEvent.transitionEnd(card as Element);
    expect(card?.style.transition).toBe("");
  });

  it("leaves a card alone that is much taller than the screen", () => {
    setMedia("hover", true);
    const [card] = build('<article class="tilt-card" data-test></article>');
    place(card, 0, window.innerHeight * 2);
    stop = startPointerEffects();
    fireEvent.mouseOver(card as Element);
    fireEvent.mouseMove(card as Element, { clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(20);
    expect(card?.style.transform).toBe("");
  });

  it.each([
    ["on a touch screen", { hover: false, reducedMotion: false }],
    ["for a visitor who prefers less motion", { hover: true, reducedMotion: true }],
  ])("does neither %s", (_when, { hover, reducedMotion }) => {
    setMedia("hover", hover);
    setMedia("reducedMotion", reducedMotion);
    const [button] = build('<button class="tilt-card" data-spring-hover data-test></button>');
    place(button, 0, 100);
    stop = startPointerEffects();
    fireEvent.mouseOver(button as Element);
    fireEvent.mouseMove(button as Element, { clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(500);
    expect(button?.style.transform).toBe("");
  });

  it("spreads a ripple from the press, then removes it", () => {
    const [button, plain] = build('<a class="btn" data-test><i></i></a><button data-test></button>');
    place(button, 0, 100);
    stop = startPointerEffects();
    fireEvent.pointerDown(button?.firstElementChild as Element, { clientX: 30, clientY: 40 });
    fireEvent.pointerDown(plain as Element);
    const ripples = document.querySelectorAll<HTMLElement>(".ripple-effect");
    expect(ripples).toHaveLength(1);
    expect(ripples[0]?.parentElement).toBe(button);
    vi.advanceTimersByTime(650);
    expect(document.querySelector(".ripple-effect")).toBeNull();
  });
});
