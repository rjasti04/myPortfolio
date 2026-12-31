/** A value with the ones before it, for undo and redo. */
export interface History<T> {
  past: readonly T[];
  now: T;
  next: readonly T[];
}

const LIMIT = 100;

export const begin = <T>(now: T): History<T> => ({ past: [], now, next: [] });

export const change = <T>(history: History<T>, now: T): History<T> =>
  Object.is(now, history.now) ? history : { past: [...history.past, history.now].slice(-LIMIT), now, next: [] };

export const undo = <T>(history: History<T>): History<T> =>
  history.past.length
    ? { past: history.past.slice(0, -1), now: history.past.at(-1)!, next: [history.now, ...history.next] }
    : history;

export const redo = <T>(history: History<T>): History<T> =>
  history.next.length
    ? { past: [...history.past, history.now], now: history.next[0]!, next: history.next.slice(1) }
    : history;
