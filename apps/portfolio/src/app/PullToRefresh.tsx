import { type RefObject, useEffect, useRef } from "react";
import { reloadPage } from "./reload";

/** Letting go beyond this refreshes. */
const THRESHOLD_PX = 70;
/** The finger goes twice as far as the indicator, so that a flick at the top is not a pull. */
const RESISTANCE = 0.5;
const MAX_TRAVEL_PX = 96;

/**
 * The page's own pull to refresh. The browser's is off in the stylesheet: it
 * cannot reach the AI view, which scrolls inside a frame of fixed height, and an
 * installed app has none.
 *
 * Without a `scroller` it is the page's. With one it is that element's, and goes
 * next to it: inside, it would scroll away with the content.
 */
export function PullToRefresh({ scroller }: { scroller?: RefObject<HTMLElement | null> }) {
  const indicator = useRef<HTMLDivElement>(null);
  useEffect(() => (indicator.current ? followPulls(indicator.current, scroller?.current) : undefined), [scroller]);
  return (
    <div
      className={scroller ? "ptr-indicator js-only" : "ptr-indicator ptr-indicator--viewport js-only"}
      ref={indicator}
    >
      <span className="ptr-spinner" aria-hidden="true" />
      <span className="ptr-label sr-only" role="status" />
    </div>
  );
}

/** Writes to the indicator itself: it has to keep up with the finger. */
function followPulls(indicator: HTMLElement, own?: HTMLElement | null): () => void {
  const scroller = own ?? document.scrollingElement ?? document.documentElement;
  const target: EventTarget = own ?? document;
  if (own) own.dataset.ptrScroller = "";
  let pull: { finger: number; startY: number; distance: number } | null = null;
  let isRefreshing = false;

  const show = (travel: number, progress: number) => {
    indicator.style.setProperty("--ptr-travel", `${travel}px`);
    indicator.style.setProperty("--ptr-progress", String(progress));
  };

  function refresh(): void {
    isRefreshing = true;
    indicator.classList.add("is-refreshing");
    indicator.querySelector(".ptr-label")?.append("Refreshing");
    show(THRESHOLD_PX, 1);
    // The spinner has to be painted before the page goes.
    requestAnimationFrame(() => requestAnimationFrame(reloadPage));
  }

  function end(): void {
    pull = null;
    // Bound only during a pull: it makes scrolling wait for this code.
    target.removeEventListener("touchmove", onMove as EventListener);
    indicator.classList.add("is-settling");
  }

  function onStart({ touches, target: touched }: TouchEvent): void {
    const [touch] = touches;
    if (isRefreshing || !touch || touches.length > 1 || scroller.scrollTop > 0) return;
    // Another element does the scrolling here, or nothing does while something is open.
    if (!own && touched instanceof Element && touched.closest("[data-ptr-scroller]")) return;
    if (!own && getComputedStyle(document.body).overflowY === "hidden") return;
    pull = { finger: touch.identifier, startY: touch.clientY, distance: 0 };
    indicator.classList.remove("is-settling");
    target.addEventListener("touchmove", onMove as EventListener, { passive: false });
  }

  const isOurs = (touches: TouchList) => [...touches].some(({ identifier }) => identifier === pull?.finger);

  function onMove(event: TouchEvent): void {
    const [touch] = event.touches;
    if (!pull || !touch || !isOurs(event.touches)) return;
    const distance = touch.clientY - pull.startY;
    // A second finger is a pinch. Upwards, or away from the top, is a scroll.
    if (event.touches.length > 1 || distance <= 0 || scroller.scrollTop > 0) {
      end();
      show(0, 0);
      return;
    }
    if (event.cancelable) event.preventDefault();
    pull.distance = distance;
    show(Math.min(distance * RESISTANCE, MAX_TRAVEL_PX), Math.min(distance / THRESHOLD_PX, 1));
  }

  function onEnd({ changedTouches }: TouchEvent): void {
    if (!pull || !isOurs(changedTouches)) return;
    const isFarEnough = pull.distance >= THRESHOLD_PX;
    end();
    if (isFarEnough) refresh();
    else show(0, 0);
  }

  const listeners = { touchstart: onStart, touchend: onEnd, touchcancel: onEnd };
  for (const [type, listener] of Object.entries(listeners)) {
    target.addEventListener(type, listener as EventListener, { passive: true });
  }
  return () => {
    for (const [type, listener] of Object.entries(listeners)) {
      target.removeEventListener(type, listener as EventListener);
    }
    target.removeEventListener("touchmove", onMove as EventListener);
    if (own) delete own.dataset.ptrScroller;
  };
}
