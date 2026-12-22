import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { installBrowser } from "./browser";

// Parts load on demand, which takes over a second the first time on a busy machine.
configure({ asyncUtilTimeout: 4000 });

beforeEach(installBrowser);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  document.body.className = "";
  window.history.replaceState(null, "", "/");
});
