import { type RefObject, useLayoutEffect } from "react";

/** A control that is disabled while it has the focus loses it, and the keyboard its place. This hands the focus on. */
export function useFocusKept(container: RefObject<HTMLElement | null>, next: string): void {
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (!focused?.matches(":disabled") || !container.current?.contains(focused)) return;
    container.current.querySelector<HTMLElement>(next)?.focus({ preventScroll: true });
  });
}
