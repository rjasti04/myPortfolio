import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const STOP = "[data-keep]";
const SCOPE = "[data-keep-scope]";

interface Place {
  node: Element;
  kind: string | null;
  scope: Element | null;
  at: number;
}

const kindOf = (stop: Element) => stop.getAttribute("data-keep");
const stopsIn = (part: Element, kind: string | null) =>
  [...part.querySelectorAll<HTMLElement>(STOP)].filter((stop) => kindOf(stop) === kind);

/**
 * Keeps the focus in a list whose rows go away when they are dealt with. When the control
 * that had it is removed, the one now in its place gets it, else the list's heading, else the page's.
 *
 * Controls take part with `data-keep`. Where a row has several, its value tells them apart,
 * and the same one in the next row is meant. `data-keep-scope` bounds a part of the list,
 * such as a column.
 */
export function useKeepFocus(list: RefObject<HTMLElement | null>): void {
  const last = useRef<Place | null>(null);

  useEffect(() => {
    const node = list.current;
    if (!node) return;
    const onFocus = ({ target }: FocusEvent) => {
      const stop = target instanceof Element ? target.closest(STOP) : null;
      if (!stop) return void (last.current = null);
      const kind = kindOf(stop);
      const scope = stop.closest(SCOPE);
      last.current = { node: stop, kind, scope, at: stopsIn(scope ?? node, kind).indexOf(stop as HTMLElement) };
    };
    // Somebody moved on. A control that was removed is gone by the time this runs.
    const onBlur = () =>
      setTimeout(() => {
        if (last.current?.node.isConnected && last.current.node !== document.activeElement) last.current = null;
      });
    node.addEventListener("focusin", onFocus);
    node.addEventListener("focusout", onBlur);
    return () => {
      node.removeEventListener("focusin", onFocus);
      node.removeEventListener("focusout", onBlur);
    };
  });

  // After every render: any of them may have removed it.
  useLayoutEffect(() => {
    const place = last.current;
    if (!place || place.node.isConnected) return;
    last.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const scope = place.scope ?? list.current;
    const stops = scope?.isConnected ? stopsIn(scope, place.kind) : [];
    const next =
      stops[Math.min(place.at, stops.length - 1)] ??
      list.current?.querySelector<HTMLElement>("h2") ??
      // The list went with its last row.
      document.querySelector<HTMLElement>("h1");
    next?.focus();
  });
}
