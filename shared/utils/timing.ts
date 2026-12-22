/** Runs `fn` once, `delay` ms after the last call. */
export function debounce<Args extends unknown[]>(fn: (...args: Args) => void, delay = 0): (...args: Args) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

/** Runs `fn` at most once every `interval` ms, on the leading edge. */
export function throttle<Args extends unknown[]>(fn: (...args: Args) => void, interval = 0): (...args: Args) => void {
  let last = -Infinity;
  return (...args) => {
    const now = Date.now();
    if (now - last < interval) return;
    last = now;
    fn(...args);
  };
}
