import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { focusableIn } from "./focus";
import { lockScroll, pushLayer, removeLayer, restoreFocus, unlockScroll } from "./layers";

const SWIPE_CLOSE_PX = 70;
const SWIPE_MAX_PX = 200;
const SWIPE_OUT_MS = 200;

interface DialogOptions {
  onClose: () => void;
  /** The first control when left out, or when it finds nothing. */
  initialFocus?: () => HTMLElement | null;
  /** The part a swipe down drags away. Left out, a swipe does nothing. */
  swipePanel?: RefObject<HTMLElement | null>;
  /** True while a stray click on the backdrop would lose something. Escape and the close button still work. */
  ignoresBackdrop?: () => boolean;
}

/**
 * What every dialog on the page does while it is open: hold focus and the scroll
 * position, make the page behind it inert, and close on Escape or on a click on
 * the backdrop, which is the dialog element itself.
 */
export function useDialog(dialog: RefObject<HTMLElement | null>, isOpen: boolean, options: DialogOptions): void {
  const { swipePanel } = options;
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  // The dialogs fade in, and a browser does not focus what `visibility` still hides. So
  // only the opacity fades on the way in. On the way out both do.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!isOpen || !element) return;
    element.style.transitionProperty = "opacity";
    return () => {
      // A dialog that was swiped away has a transition of its own by now, and must not fade out where it was.
      if (element.style.transitionProperty === "opacity") element.style.transitionProperty = "";
    };
  }, [dialog, isOpen]);

  useEffect(() => {
    const element = dialog.current;
    if (!isOpen || !element) return;
    const close = () => latest.current.onClose();
    const opener = document.activeElement;

    lockScroll();
    pushLayer(element, close);
    const unbindBackdrop = closeOnBackdrop(element, () => {
      if (!latest.current.ignoresBackdrop?.()) close();
    });
    const unbindSwipe = swipePanel?.current && closeOnSwipeDown(element, swipePanel.current, close);
    (latest.current.initialFocus?.() ?? focusableIn(element)[0] ?? element).focus();

    return () => {
      unbindSwipe?.();
      unbindBackdrop();
      unlockScroll();
      // First, or the opener is still inert and cannot take focus.
      removeLayer(element);
      restoreFocus(opener);
    };
  }, [dialog, isOpen, swipePanel]);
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
