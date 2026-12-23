import type { MouseEvent } from "react";
import { matches } from "@/lib/media";
import { createStore } from "@/lib/store";

const isOpen = createStore(false);

export const useResumeOpen = isOpen.useValue;
export const closeResume = (): void => isOpen.set(false);

/**
 * iOS shows only the first page of a PDF inside a page. An iPad says it is a Mac,
 * and with a trackpad it has a hovering pointer, so its touch points tell.
 */
function isIos(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/** For a link to the PDF: previews it here where the browser can, and otherwise lets the link open it. */
export function previewResume(event: MouseEvent): void {
  if (!matches("hover") || isIos()) return;
  event.preventDefault();
  isOpen.set(true);
}
