import { type RefObject, useEffect, useRef } from "react";
import { focusableIn } from "./focus";
import { lockScroll, pushLayer, removeLayer, restoreFocus, unlockScroll } from "./layers";

const SWIPE_CLOSE_PX = 70;
const SWIPE_MAX_PX = 200;
const SWIPE_OUT_MS = 200;

interface DialogOptions {
  onClose: () => void;
  /** The first control when left out. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** The part a swipe down drags away. Left out, a swipe does nothing. */
  swipePanel?: RefObject<HTMLElement | null>;
}

/**
 * What every dialog on the page does while it is open: hold focus and the scroll
 * position, make the page behind it inert, and close on Escape or on a click on
 * the backdrop, which is the dialog element itself.
 */
export function useDialog(
  dialog: RefObject<HTMLElement | null>,
  isOpen: boolean,
  { onClose, initialFocus, swipePanel }: DialogOptions,
): void {
  const latestOnClose = useRef(onClose);
  useEffect(() => {
    latestOnClose.current = onClose;
  });

  useEffect(() => {
    const element = dialog.current;
    if (!isOpen || !element) return;
    const close = () => latestOnClose.current();
    const opener = document.activeElement;

    lockScroll();
    pushLayer(element, close);
    const unbindBackdrop = closeOnBackdrop(element, close);
    const unbindSwipe = swipePanel?.current && closeOnSwipeDown(element, swipePanel.current, close);
    (initialFocus?.current ?? focusableIn(element)[0] ?? element).focus();

    return () => {
      unbindSwipe?.();
      unbindBackdrop();
      unlockScroll();
      // First, or the opener is still inert and cannot take focus.
      removeLayer(element);
      restoreFocus(opener);
    };
  }, [dialog, initialFocus, isOpen, swipePanel]);
}

/** A click counts only if it also began on the backdrop: a drag that overshoots the panel ends there too. */
function closeOnBackdrop(backdrop: HTMLElement, close: () => void): () => void {
  let pressed: EventTarget | null = null;
  const onPointerDown = (event: PointerEvent) => {
    pressed = event.target;
  };
  const onClick = (event: MouseEvent) => {
    const isBackdrop = pressed === backdrop && event.target === backdrop;
    pressed = null;
    if (isBackdrop) close();
  };
  backdrop.addEventListener("pointerdown", onPointerDown);
  backdrop.addEventListener("click", onClick);
  return () => {
    backdrop.removeEventListener("pointerdown", onPointerDown);
    backdrop.removeEventListener("click", onClick);
  };
}

function closeOnSwipeDown(dialog: HTMLElement, panel: HTMLElement, close: () => void): () => void {
  let startY: number | null = null;
  let distance = 0;
  let timer = 0;

  const onTouchStart = (event: TouchEvent) => {
    // Scrolled content is being scrolled, not dismissed.
    startY = panel.scrollTop > 0 ? null : (event.touches[0]?.pageY ?? null);
    distance = 0;
  };
  const onTouchMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (startY === null || !touch) return;
    distance = touch.pageY - startY;
    if (distance <= 0) return;
    panel.style.transform = `translateY(${Math.min(distance, SWIPE_MAX_PX)}px)`;
    panel.style.transition = "none";
  };
  const onTouchEnd = () => {
    if (startY === null) return;
    startY = null;
    panel.style.transition = "transform var(--motion-medium) var(--ease-standard)";
    if (distance <= SWIPE_CLOSE_PX) {
      panel.style.transform = "";
      return;
    }
    panel.style.transform = "translateY(100%)";
    timer = window.setTimeout(() => {
      panel.style.transform = "";
      close();
    }, SWIPE_OUT_MS);
  };

  dialog.addEventListener("touchstart", onTouchStart, { passive: true });
  dialog.addEventListener("touchmove", onTouchMove, { passive: true });
  dialog.addEventListener("touchend", onTouchEnd, { passive: true });
  return () => {
    window.clearTimeout(timer);
    panel.style.transform = "";
    dialog.removeEventListener("touchstart", onTouchStart);
    dialog.removeEventListener("touchmove", onTouchMove);
    dialog.removeEventListener("touchend", onTouchEnd);
  };
}
