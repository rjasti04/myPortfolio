import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";

export interface Drag {
  /** Which place the team was taken from, and which one it is over. */
  from: number;
  to: number;
}

/** How near the edge the pointer has to be for the list to scroll on. */
const EDGE = 60;
const SPEED = 11;

/** The click that ends a drag is not one on what was dragged. */
function swallowClick(): void {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
}

/** The nearest place to the pointer among the ones marked `data-place`. */
function placeAt(list: HTMLElement, x: number, y: number, within: readonly [number, number]): number {
  let nearest = within[0];
  let least = Infinity;
  for (const element of list.querySelectorAll<HTMLElement>("[data-place]")) {
    const place = Number(element.dataset.place);
    if (place < within[0] || place > within[1]) continue;
    const { left, top, width, height } = element.getBoundingClientRect();
    const distance = Math.hypot(x - left - width / 2, y - top - height / 2);
    if (distance < least) [nearest, least] = [place, distance];
  }
  return nearest;
}

/** The arrow keys of a row, which move its team by a place and keep it in sight. A field in it keeps its own. */
export const arrowsOf = (moveBy: (places: number) => void) => (event: ReactKeyboardEvent<HTMLElement>) => {
  const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
  if (!by || event.target instanceof HTMLInputElement) return;
  event.preventDefault();
  const row = event.currentTarget;
  flushSync(() => moveBy(by));
  row.scrollIntoView({ block: "nearest" });
};

/**
 * Drags a team to another place of its list, which is marked `data-places`. Nothing is changed until it is let go, so
 * passing over other places costs no pick, and Escape puts it back.
 */
export function useReorder(onDrop: (drag: Drag) => void) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const drop = useRef(onDrop);
  const stop = useRef<() => void>(undefined);
  useEffect(() => {
    drop.current = onDrop;
  });
  useEffect(() => () => stop.current?.(), []);

  /** For the handle at a place. It stays between the first and the last place of its group. */
  const grip = (from: number, within: readonly [number, number]) => (event: ReactPointerEvent) => {
    const element = event.currentTarget.closest<HTMLElement>("[data-places]");
    if (event.button !== 0 || !element) return;
    const start = { x: event.clientX, y: event.clientY };
    let pointer = start;
    let now: Drag | null = null;
    let frame = 0;

    const follow = () => {
      const to = placeAt(element, pointer.x, pointer.y, within);
      if (now?.to === to) return;
      now = { from, to };
      setDrag(now);
    };
    const scroll = () => {
      frame = window.requestAnimationFrame(scroll);
      if (!now) return;
      const isOwn = element.scrollHeight > element.clientHeight + 1;
      const { top, bottom } = isOwn ? element.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
      const by = pointer.y < top + EDGE ? -SPEED : pointer.y > bottom - EDGE ? SPEED : 0;
      if (!by) return;
      (isOwn ? element : window).scrollBy(0, by);
      follow();
    };
    const move = (event: PointerEvent) => {
      // It was let go where the page could not see it.
      if (!event.buttons) return cancel();
      pointer = { x: event.clientX, y: event.clientY };
      if (now || Math.hypot(pointer.x - start.x, pointer.y - start.y) > 5) follow();
    };
    const end = () => {
      stop.current?.();
      if (!now) return;
      swallowClick();
      if (now.from !== now.to) drop.current(now);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") stop.current?.();
    };
    stop.current?.();
    stop.current = () => {
      stop.current = undefined;
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", onKey);
      setDrag(null);
    };
    const cancel = () => stop.current?.();
    // On the window, because the row, and its handle with it, moves in the page meanwhile.
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", onKey);
    frame = window.requestAnimationFrame(scroll);
  };

  return { drag, grip };
}
