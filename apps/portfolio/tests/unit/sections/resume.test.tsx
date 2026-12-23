import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ResumeDialog from "@/app/ResumeDialog";
import { closeResume } from "@/app/resume";
import { RESUME_PDF } from "@/content/profile";
import ExperienceSection from "@/sections/experience/ExperienceSection";
import { setMedia } from "../browser";

afterEach(() => {
  act(closeResume);
  Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
  Object.defineProperty(navigator, "platform", { value: "", configurable: true });
});

function openPage({ canHover = true } = {}) {
  setMedia("hover", canHover);
  render(
    <>
      <ResumeDialog />
      <ExperienceSection />
    </>,
  );
}

const dialog = () => document.getElementById("resume-pdf-modal") as HTMLElement;
const frame = () => dialog().querySelector("iframe");
const view = () => screen.getByText("View resume");
/** False when the page took the click over. */
function clickView(): boolean {
  let wasLeftAlone = true;
  // After React's own listener, and before jsdom tries to follow the link.
  const watch = (event: Event) => {
    wasLeftAlone = !event.defaultPrevented;
    event.preventDefault();
  };
  window.addEventListener("click", watch, { once: true });
  fireEvent.click(view());
  return wasLeftAlone;
}

describe("the résumé preview", () => {
  it("loads the file only once it is asked for, and puts focus on the way out", () => {
    openPage();
    expect(frame()).toBeNull();
    expect(clickView()).toBe(false);
    expect(dialog()).toHaveClass("active");
    expect(dialog()).toHaveAttribute("aria-hidden", "false");
    expect(frame()).toHaveAttribute("src", RESUME_PDF);
    expect(screen.getByRole("button", { name: "Close resume preview" })).toHaveFocus();
  });

  it.each([
    ["its button", () => fireEvent.click(screen.getByRole("button", { name: "Close resume preview" }))],
    ["Escape", () => fireEvent.keyDown(document, { key: "Escape" })],
    [
      "a click on the backdrop",
      () => {
        fireEvent.pointerDown(dialog());
        fireEvent.click(dialog());
      },
    ],
  ])("closes on %s, and leaves no viewer running", (_what, close) => {
    openPage();
    clickView();
    close();
    expect(dialog()).not.toHaveClass("active");
    expect(dialog()).toHaveAttribute("aria-hidden", "true");
    expect(frame()).toBeNull();
  });

  it("stays open for a drag that starts in the panel and ends on the backdrop", () => {
    openPage();
    clickView();
    fireEvent.pointerDown(dialog().querySelector(".pdf-modal-panel") as HTMLElement);
    fireEvent.click(dialog());
    expect(dialog()).toHaveClass("active");
  });

  it("explains a slow file, and shows it if it still comes", () => {
    vi.useFakeTimers();
    openPage();
    clickView();
    const status = () => dialog().querySelector(".pdf-modal-status");
    expect(status()).toHaveTextContent("Loading resume…");
    expect(status()?.querySelector("a")).toBeNull();
    act(() => vi.advanceTimersByTime(8000));
    expect(status()).toHaveAttribute("data-state", "slow");
    expect(status()?.querySelector("a")).toHaveAttribute("href", RESUME_PDF);
    fireEvent.load(frame() as HTMLElement);
    expect(status()).toBeNull();
  });

  it("says so when the file cannot be loaded, and offers the browser's own viewer", () => {
    openPage();
    clickView();
    fireEvent.error(frame() as HTMLElement);
    const status = dialog().querySelector(".pdf-modal-status");
    expect(status).toHaveAttribute("data-state", "error");
    expect(status).toHaveTextContent("The resume preview could not be loaded.");
    expect(status?.querySelector("i")).toHaveClass("fa-triangle-exclamation");
    expect(status?.querySelector("a")).toHaveAttribute("href", RESUME_PDF);
    fireEvent.load(frame() as HTMLElement);
    expect(status).toBeInTheDocument();
  });

  it("keeps the plain link on a touch screen", () => {
    openPage({ canHover: false });
    expect(clickView()).toBe(true);
    expect(dialog()).not.toHaveClass("active");
  });

  it("keeps the plain link on an iPad with a trackpad, which shows only a PDF's first page", () => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
    openPage();
    expect(clickView()).toBe(true);
    expect(dialog()).not.toHaveClass("active");
  });
});
