import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { vi } from "vitest";

/** Opens a page at an address, and gives what was copied from it. */
export function open(page: ReactNode, address: string) {
  window.history.replaceState(null, "", address);
  const user = userEvent.setup();
  const copied: string[] = [];
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
    copied.push(text);
    return Promise.resolve();
  });
  render(page);
  return { user, copied };
}

export const address = () => window.location.search + window.location.hash;

/** Everything this browser was given to keep. */
export const kept = () => JSON.stringify({ ...localStorage, ...sessionStorage, address: window.location.href });
