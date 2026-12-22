import { act } from "@testing-library/react";
import { vi } from "vitest";
import { type MediaName, QUERIES } from "@/lib/media";

/** Stand-ins for what jsdom leaves out: media queries, layout and scrolling. */

const lists = new Map<string, MediaQueryList & { matches: boolean }>();

function listFor(query: string) {
  let list = lists.get(query);
  if (!list) {
    list = Object.assign(new EventTarget(), { media: query, matches: false }) as MediaQueryList & { matches: boolean };
    lists.set(query, list);
  }
  return list;
}

/** Turns a media query on or off for the rest of the test. */
export function setMedia(name: MediaName, matches: boolean): void {
  const list = listFor(QUERIES[name]);
  act(() => {
    list.matches = matches;
    list.dispatchEvent(new Event("change"));
  });
}

export function installBrowser(): void {
  lists.clear();
  window.matchMedia = listFor;
  window.scrollTo = vi.fn();
  Element.prototype.getClientRects = function getClientRects() {
    const isHidden = this.closest("[hidden]") !== null;
    return (isHidden ? [] : [this.getBoundingClientRect()]) as unknown as DOMRectList;
  };
}

/** Changes the address the way a link, the back button or typing does. */
export function goToHash(hash: string): void {
  act(() => {
    window.history.pushState(null, "", `/${hash}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}
