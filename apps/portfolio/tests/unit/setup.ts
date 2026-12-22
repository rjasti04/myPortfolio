import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { installBrowser } from "./browser";

// Parts load on demand, which takes over a second the first time on a busy machine.
configure({ asyncUtilTimeout: 4000 });

// The page asks production for its data where no local API answers. A test that
// lets it ask for something has to stand in for the answer.
globalThis.fetch = () => Promise.reject(new TypeError("Failed to fetch: unit tests have no network"));

beforeEach(installBrowser);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  document.body.className = "";
  window.history.replaceState(null, "", "/");
});
