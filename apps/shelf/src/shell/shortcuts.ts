/** Whether single keys do something on the page. Speech input can press them unasked, so they can be turned off. */
import { useSyncExternalStore } from "react";
import { readStored, writeStored } from "./storage.ts";

/** One choice for every app on the shelf. */
const KEY = "rj-shelf:shortcuts";

let areOn: boolean | null = null;
const listeners = new Set<() => void>();

export const areShortcutsOn = () => (areOn ??= readStored(KEY).areOff !== true);

export function setShortcuts(next: boolean): void {
  areOn = next;
  writeStored(KEY, { areOff: !next });
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useShortcuts = () => useSyncExternalStore(subscribe, areShortcutsOn, () => true);
