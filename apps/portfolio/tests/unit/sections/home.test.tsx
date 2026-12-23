import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import HeroName from "@/sections/home/HeroName";
import Portrait from "@/sections/home/Portrait";
import { setMedia } from "../browser";

describe("the portrait", () => {
  const button = () => screen.getByRole("button", { name: "Show a different photo of Rajeev Jasti" });
  const status = () => screen.getByRole("status");

  it("turns over and back, and says which photo is showing", async () => {
    const user = userEvent.setup();
    render(<Portrait />);
    expect(button()).toBeEnabled();
    expect(button()).toHaveAttribute("aria-pressed", "false");
    expect(status()).toBeEmptyDOMElement();
    await user.click(button());
    expect(button()).toHaveAttribute("aria-pressed", "true");
    expect(status()).toHaveTextContent("Showing the outdoor photo.");
    await user.click(button());
    expect(button()).toHaveAttribute("aria-pressed", "false");
    expect(status()).toHaveTextContent("Showing the studio photo.");
  });

  it("asks for the hidden photo sooner once the visitor reaches for it", () => {
    render(<Portrait />);
    const hidden = document.querySelector(".home-portrait-face--front img");
    expect(hidden).toHaveAttribute("fetchpriority", "low");
    fireEvent.pointerEnter(button());
    expect(hidden).toHaveAttribute("fetchpriority", "high");
  });
});

describe("the name", () => {
  const name = () => screen.getByRole("heading", { level: 1 });
  const letters = () => [...document.querySelectorAll<HTMLElement>(".hero-char")];
  const entering = () => letters().filter((letter) => letter.classList.contains("kinetic-entering")).length;
  const settled = () => letters().filter((letter) => letter.classList.contains("kinetic-settled")).length;
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  /** Takes over the prerendered heading, which the stylesheet keeps invisible until it is split. */
  function hydrate() {
    const style = document.createElement("style");
    style.textContent = ".home-name:not(.is-split) { opacity: 0 }";
    document.head.replaceChildren(style);
    const container = document.createElement("div");
    container.innerHTML = renderToString(<HeroName />);
    document.body.append(container);
    render(<HeroName />, { container, hydrate: true });
  }

  it("rolls in letter by letter, and is read as one name", async () => {
    vi.useFakeTimers();
    hydrate();
    expect(name()).toHaveClass("is-split");
    expect(name()).toHaveAccessibleName("Rajeev Jasti");
    expect(letters().map((letter) => letter.textContent)).toEqual([..."RajeevJasti"]);
    for (const letter of letters()) expect(letter).toHaveAttribute("aria-hidden", "true");
    expect(letters()[6]?.style.getPropertyValue("--stagger-delay")).toBe("252ms");
    expect(entering()).toBe(0);
    await wait(100);
    expect(entering()).toBe(11);
    await wait(780);
    expect(settled()).toBe(1);
    await wait(42 * 10);
    expect(settled()).toBe(11);
    expect(entering()).toBe(0);
  });

  it("does not wait long for a font", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready: new Promise(() => {}) } });
    hydrate();
    await wait(399);
    expect(entering()).toBe(0);
    await wait(1);
    expect(entering()).toBe(11);
  });

  it("does not roll in a name that is already showing", () => {
    document.head.replaceChildren();
    render(<HeroName />);
    expect(settled()).toBe(11);
  });

  it("stays plain text for a visitor who prefers less motion", () => {
    setMedia("reducedMotion", true);
    render(<HeroName />);
    expect(letters()).toHaveLength(0);
    expect(name()).toHaveTextContent("Rajeev Jasti");
    expect(name()).toHaveClass("is-split");
  });

  it("lets a letter lean towards the pointer and pull its neighbours along", async () => {
    vi.useFakeTimers();
    setMedia("hover", true);
    document.head.replaceChildren();
    render(<HeroName />);
    const [first, second, third, fourth] = letters() as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    second.getBoundingClientRect = () => new DOMRect(0, 0, 20, 40);
    fireEvent.pointerMove(second, { clientX: 20, clientY: 20 });
    await wait(20);
    expect(second).toHaveClass("is-hovered");
    expect(second.style.transform).toBe("perspective(600px) rotateX(0deg) rotateY(13deg) translateZ(14px) scale(1.12)");
    expect(first.style.transform).toContain("rotateY(5.2deg)");
    expect(third.style.transform).toContain("rotateY(5.2deg)");
    expect(fourth.style.transform).toBe("");

    fireEvent.pointerLeave(second);
    expect(second).toHaveClass("is-recovering");
    expect(second).not.toHaveClass("is-hovered");
    await wait(450);
    for (const letter of [first, second, third]) {
      expect(letter.style.transform).toBe("");
      expect(letter).not.toHaveClass("is-recovering");
    }
  });
});
