/**
 * Touch and pointer helpers for the canvas. Each returns the function that takes
 * its listeners away: a listener left by a run that was thrown away keeps
 * driving a dead game. The keyboard is the cabinet's.
 */

/** Distance in CSS pixels before a drag counts as a swipe rather than a tap. */
const SWIPE_THRESHOLD = 28;

export type Direction = "up" | "down" | "left" | "right";
type Blocks = (event: PointerEvent) => boolean;

/** The dominant axis wins outright: a diagonal drag has to be one direction, or a 2048 board moves twice. */
export function swipeOf(dx: number, dy: number): Direction | null {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (Math.max(absX, absY) < SWIPE_THRESHOLD) return null;
  if (absX > absY) return dx > 0 ? "right" : "left";
  return dy > 0 ? "down" : "up";
}

/**
 * Swipe and tap. Pointer events cover mouse, touch and pen in one path, and the
 * stylesheet's `touch-action: none` stops the browser taking the gesture for a scroll.
 */
export function bindSwipe(
  element: HTMLElement,
  isBlocked: Blocks,
  { onSwipe, onTap }: { onSwipe?: (direction: Direction) => void; onTap?: () => void },
): () => void {
  let startX = 0;
  let startY = 0;
  let pointerId: number | null = null;

  const onDown = (event: PointerEvent) => {
    if (pointerId !== null || isBlocked(event)) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    element.setPointerCapture?.(event.pointerId);
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    if (isBlocked(event)) return;
    const direction = swipeOf(event.clientX - startX, event.clientY - startY);
    if (direction) onSwipe?.(direction);
    else onTap?.();
  };
  const onCancel = () => {
    pointerId = null;
  };

  element.addEventListener("pointerdown", onDown);
  element.addEventListener("pointerup", onUp);
  element.addEventListener("pointercancel", onCancel);
  return () => {
    element.removeEventListener("pointerdown", onDown);
    element.removeEventListener("pointerup", onUp);
    element.removeEventListener("pointercancel", onCancel);
  };
}

/**
 * Where the pointer is over an element, as a fraction of its box, while it moves:
 * a paddle has to follow it before the gesture is over, and a mouse before any
 * button is pressed. `pointerdown` too, since a tap reports no move.
 */
export function bindPointerTrack(
  element: HTMLElement,
  isBlocked: Blocks,
  onMove: (across: number, down: number) => void,
): () => void {
  const handle = (event: PointerEvent) => {
    if (isBlocked(event)) return;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    onMove((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  };
  element.addEventListener("pointermove", handle);
  element.addEventListener("pointerdown", handle);
  return () => {
    element.removeEventListener("pointermove", handle);
    element.removeEventListener("pointerdown", handle);
  };
}
