import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

// Pages load on demand, which takes a moment the first time on a busy machine.
configure({
  asyncUtilTimeout: 4000,
  // What the page says, without its markup: enough to see what went wrong.
  getElementError: (message) => new Error(`${message?.split("\n")[0]}\nThe page reads: ${document.body.textContent}`),
});

const media = { isWide: true };
/** A phone, for the rest of the test. */
export const onPhone = () => void (media.isWide = false);

beforeEach(() => {
  // A test that lets the page ask for something has to stand in for the answer.
  globalThis.fetch = () => Promise.reject(new TypeError("Failed to fetch: unit tests have no network"));
  media.isWide = true;
  window.matchMedia = ((query: string) => ({
    media: query,
    matches: query.includes("min-width") && media.isWide,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  window.scrollTo = () => {};
  window.isSecureContext = true;
  // jsdom has the element and not its methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
    this.querySelector<HTMLElement>("button, input, a[href]")?.focus();
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  Element.prototype.scrollIntoView = () => {};
  URL.createObjectURL = () => "blob:file";
  URL.revokeObjectURL = () => {};
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/hunter/");
});
