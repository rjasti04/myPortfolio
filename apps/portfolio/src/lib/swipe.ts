const MIN_DISTANCE_PX = 75;
const MAX_DRIFT_PX = 100;
const MAX_DURATION_MS = 500;

/** A sideways drag on these is a tap, a text selection or a scroll of their own. */
const NOT_A_SWIPE = "input, textarea, select, button, a, .no-swipe, pre, table";

/** Calls back with +1 for a swipe towards the next page and -1 for one towards the previous. */
export function onHorizontalSwipe(callback: (step: 1 | -1) => void): () => void {
  let start: { x: number; y: number; time: number } | null = null;

  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    const ignored = event.target instanceof Element && event.target.closest(NOT_A_SWIPE);
    start = touch && !ignored ? { x: touch.pageX, y: touch.pageY, time: Date.now() } : null;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const { x, y, time } = start;
    start = null;
    const distance = touch.pageX - x;
    if (Date.now() - time > MAX_DURATION_MS) return;
    if (Math.abs(distance) < MIN_DISTANCE_PX || Math.abs(touch.pageY - y) > MAX_DRIFT_PX) return;
    callback(distance < 0 ? 1 : -1);
  };

  document.addEventListener("touchstart", onTouchStart, { passive: true });
  document.addEventListener("touchend", onTouchEnd, { passive: true });
  return () => {
    document.removeEventListener("touchstart", onTouchStart);
    document.removeEventListener("touchend", onTouchEnd);
  };
}
