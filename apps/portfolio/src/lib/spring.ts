interface Spring {
  from: number;
  to: number;
  damping: number;
  onUpdate: (value: number) => void;
  onDone?: () => void;
}

const STIFFNESS = 400;
const AT_REST = 0.01;
/** A longer step, after a dropped frame, would make the spring overshoot without end. */
const MAX_STEP_S = 0.032;

/** Moves a value as a spring would, one frame at a time. Returns a function that stops it. */
export function animateSpring({ from, to, damping, onUpdate, onDone }: Spring): () => void {
  let value = from;
  let velocity = 0;
  let last = performance.now();
  let frame = requestAnimationFrame(tick);

  function tick(now: number): void {
    const step = Math.min((now - last) / 1000, MAX_STEP_S);
    last = now;
    velocity += (STIFFNESS * (to - value) - damping * velocity) * step;
    value += velocity * step;
    const isDone = Math.abs(velocity) < AT_REST && Math.abs(value - to) < AT_REST;
    onUpdate(isDone ? to : value);
    if (isDone) onDone?.();
    else frame = requestAnimationFrame(tick);
  }

  return () => cancelAnimationFrame(frame);
}
