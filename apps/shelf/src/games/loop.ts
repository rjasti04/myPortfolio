/**
 * Fixed-timestep loop. `update` runs a whole number of times per frame at a
 * constant step, and `render` once, so Flapper's jump and Tetris's gravity are
 * the same at 60 Hz and at 144 Hz, and a long frame cannot tunnel through a pipe.
 *
 * Elapsed time is clamped to MAX_FRAME: a tab coming back from the background
 * would otherwise hand over one enormous delta, and the run would fast-forward
 * through its own game over.
 */
const MAX_FRAME = 0.25;

export interface Loop {
  start(): void;
  /** Cancels the frame it asked for. */
  stop(): void;
  readonly isRunning: boolean;
}

export function createLoop(update: (dt: number) => void, render: () => void, step = 1 / 60): Loop {
  let frameId = 0;
  let last = 0;
  let accumulator = 0;
  let isRunning = false;

  function frame(now: number) {
    if (!isRunning) return;
    frameId = window.requestAnimationFrame(frame);
    accumulator += Math.min((now - last) / 1000, MAX_FRAME);
    last = now;
    while (accumulator >= step) {
      update(step);
      accumulator -= step;
    }
    render();
  }

  return {
    start() {
      if (isRunning) return;
      isRunning = true;
      last = window.performance.now();
      accumulator = 0;
      frameId = window.requestAnimationFrame(frame);
    },
    stop() {
      isRunning = false;
      window.cancelAnimationFrame(frameId);
    },
    get isRunning() {
      return isRunning;
    },
  };
}
