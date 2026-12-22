import { matches } from "@/lib/media";
import { animateSpring } from "@/lib/spring";

const LIFTED = "[data-spring-hover]";
const LIFT_PX = -3;
const LIFT_DAMPING = 30;

const TILTED = ".tilt-card";
const TILT_DEG = 8;
/** Only a slice of a taller card is ever in view, so it would look like warped text, not a leaning card. */
const TILT_MAX_VIEWPORTS = 1.5;

const RIPPLED = ".btn, .contact-copy-btn, .contact-prompt";
const RIPPLE_MS = 650;

/** Decoration that answers the pointer. All of it is on the document, because sections load and change later. */
export function startPointerEffects(): () => void {
  const stop = new AbortController();
  const { signal } = stop;
  document.addEventListener("pointerdown", ripple, { passive: true, signal });
  if (matches("hover") && !matches("reducedMotion")) {
    trackHover(LIFTED, lift, signal);
    trackHover(TILTED, tilt, signal);
  }
  return () => stop.abort();
}

/** Calls `onEnter` as the pointer moves onto a matching element, and what that returned as it moves off. */
function trackHover(selector: string, onEnter: (element: HTMLElement) => () => void, signal: AbortSignal): void {
  let hovered: HTMLElement | null = null;
  let onLeave: (() => void) | undefined;
  const moveTo = (element: HTMLElement | null) => {
    if (element === hovered) return;
    onLeave?.();
    hovered = element;
    onLeave = element ? onEnter(element) : undefined;
  };
  document.addEventListener(
    "mouseover",
    ({ target }) => moveTo(target instanceof Element ? target.closest<HTMLElement>(selector) : null),
    { passive: true, signal },
  );
  document.documentElement.addEventListener("mouseleave", () => moveTo(null), {
    signal,
  });
}

function lift(element: HTMLElement): () => void {
  const stopRising = animateSpring({
    from: 0,
    to: LIFT_PX,
    damping: LIFT_DAMPING,
    onUpdate: (y) => {
      element.style.transform = `translateY(${y}px) scale(${1 + Math.abs(y) * 0.01})`;
    },
  });
  return () => {
    stopRising();
    animateSpring({
      from: LIFT_PX,
      to: 0,
      damping: LIFT_DAMPING,
      onUpdate: (y) => {
        element.style.transform = `translateY(${y}px)`;
      },
      onDone: () => {
        element.style.transform = "";
      },
    });
  };
}

function tilt(card: HTMLElement): () => void {
  if (card.getBoundingClientRect().height > window.innerHeight * TILT_MAX_VIEWPORTS) return () => {};
  const stop = new AbortController();
  let pointer: { x: number; y: number } | null = null;
  let frame = 0;

  const lean = () => {
    frame = 0;
    if (!pointer) return;
    // Measured every time: scrolling moves the card under a pointer that stays still.
    const { left, top, width, height } = card.getBoundingClientRect();
    const fromCentre = (offset: number, size: number) => Math.min(0.5, Math.max(-0.5, offset / size - 0.5));
    const rotateY = fromCentre(pointer.x - left, width) * TILT_DEG;
    const rotateX = fromCentre(pointer.y - top, height) * -TILT_DEG;
    card.style.transform = `perspective(1000px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateY(-8px) scale3d(1.02, 1.02, 1.02)`;
    card.style.transition = "none";
  };
  const schedule = () => {
    frame ||= requestAnimationFrame(lean);
  };

  const listener = { passive: true, signal: stop.signal };
  card.addEventListener(
    "mousemove",
    ({ clientX, clientY }) => {
      pointer = { x: clientX, y: clientY };
      schedule();
    },
    listener,
  );
  window.addEventListener("scroll", schedule, listener);
  window.addEventListener("resize", schedule, listener);

  return () => {
    stop.abort();
    cancelAnimationFrame(frame);
    const settling = "transform var(--motion-medium) var(--ease-enter)";
    card.style.transition = settling;
    card.style.transform = "";
    card.addEventListener(
      "transitionend",
      () => {
        // The pointer may be back, and then the card has no transition to clear.
        if (card.style.transition === settling) card.style.transition = "";
      },
      { once: true },
    );
  };
}

function ripple({ target, button, pointerType, clientX, clientY }: PointerEvent): void {
  if (button !== 0 && pointerType === "mouse") return;
  const element = target instanceof Element && target.closest(RIPPLED);
  if (!element) return;
  const { left, top, width, height } = element.getBoundingClientRect();
  const radius = Math.hypot(width, height);
  const circle = document.createElement("span");
  circle.className = "ripple-effect";
  Object.assign(circle.style, {
    width: `${radius * 2}px`,
    height: `${radius * 2}px`,
    left: `${clientX - left - radius}px`,
    top: `${clientY - top - radius}px`,
  });
  element.append(circle);
  window.setTimeout(() => circle.remove(), RIPPLE_MS);
}
