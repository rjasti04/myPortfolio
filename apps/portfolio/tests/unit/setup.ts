import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { installBrowser } from "./browser";

beforeEach(installBrowser);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  document.body.className = "";
  window.history.replaceState(null, "", "/");
});
