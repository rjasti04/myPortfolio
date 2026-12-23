import { createStore } from "@/lib/store";

/**
 * What the page's one live region says. A screen reader announces a change to a
 * region it knows, so everything goes through this one.
 */
export const announcement = createStore("");

/** Cleared first, so that the same words twice in a row are heard twice. */
export function announce(words: string): void {
  announcement.set("");
  requestAnimationFrame(() => announcement.set(words));
}
