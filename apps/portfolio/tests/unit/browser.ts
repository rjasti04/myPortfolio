import { act } from "@testing-library/react";
import { vi } from "vitest";
import { type MediaName, QUERIES } from "@/lib/media";

/** Stand-ins for what jsdom leaves out: media queries, layout, scrolling and the observers. */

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

const observers = new Set<FakeObserver>();

class FakeObserver {
  readonly targets = new Set<Element>();
  constructor(readonly notify: (entries: unknown[], observer: unknown) => void) {
    observers.add(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    observers.delete(this);
  }
}

/** Two classes, so that a test can tell which kind watches an element. */
class FakeIntersectionObserver extends FakeObserver {}
class FakeResizeObserver extends FakeObserver {}

function notify(kind: typeof FakeObserver, target: Element, entry: object): void {
  act(() => {
    for (const observer of [...observers]) {
      if (observer instanceof kind && observer.targets.has(target)) observer.notify([{ target, ...entry }], observer);
    }
  });
}

/** Brings an element onto the screen, or takes it off, for whatever watches it. */
export const scrollTo = (target: Element, isIntersecting = true): void =>
  notify(FakeIntersectionObserver, target, { isIntersecting });
export const resize = (target: Element): void => notify(FakeResizeObserver, target, {});

export function installBrowser(): void {
  lists.clear();
  observers.clear();
  window.matchMedia = listFor;
  Object.assign(window, { IntersectionObserver: FakeIntersectionObserver, ResizeObserver: FakeResizeObserver });
  Object.defineProperty(document, "fonts", { configurable: true, value: { ready: Promise.resolve() } });
  window.scrollTo = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  // Chrome answers with a promise, which an effect must not hand to React as its clean-up.
  Element.prototype.scrollIntoView = vi.fn(() => Promise.resolve() as unknown as undefined);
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
