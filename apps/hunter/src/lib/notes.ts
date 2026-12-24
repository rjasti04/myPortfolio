import { useState } from "react";

/**
 * The names of the notes that were hidden. It is the one thing Hunter keeps in the
 * browser's storage: a list of names, never data. The old page's key, ported from
 * `frontend/js/hunter/hunter-ui.js`.
 */
export const NOTES_KEY = "hunter.notes.dismissed";

/** Hidden in this tab, so that a note stays hidden when storage refused to keep it. */
const hiddenHere = new Set<string>();

function readHidden(): string[] {
  try {
    const raw = window.localStorage.getItem(NOTES_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export const isNoteHidden = (name: string): boolean => hiddenHere.has(name) || readHidden().includes(name);

/** Remembers that `name` was hidden. Storage that is blocked or full only loses the memory of it. */
export function hideNote(name: string): void {
  hiddenHere.add(name);
  try {
    const list = readHidden();
    if (!list.includes(name)) list.push(name);
    window.localStorage.setItem(NOTES_KEY, JSON.stringify(list));
  } catch {
    // Hidden for this visit only.
  }
}

/** Whether a note shows, and a way to hide it for good. */
export function useNote(name: string): [isShown: boolean, hide: () => void] {
  const [isShown, setIsShown] = useState(() => !isNoteHidden(name));
  return [
    isShown,
    () => {
      hideNote(name);
      setIsShown(false);
    },
  ];
}

/** For tests: forgets what this tab hid. */
export const forgetHiddenNotes = (): void => hiddenHere.clear();
