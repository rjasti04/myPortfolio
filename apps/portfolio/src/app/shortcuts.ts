import { SECTIONS } from "@/content/sections";
import { isTyping } from "@/lib/focus";
import { hasOpenLayer } from "@/lib/layers";
import { readStorage, writeStorage } from "@/lib/storage";
import { createStore } from "@/lib/store";
import { navigate } from "./route";

const STORAGE_KEY = "rj-shortcut-keys"; // "on" | "off"

/**
 * Whether 1-8 and ? do anything. A bare key can be pressed by accident with a
 * speech tool, so there has to be a way to turn them off (WCAG 2.1.4).
 */
const singleKeys = createStore(true);
const overlay = createStore(false);

export const useSingleKeys = singleKeys.useValue;
export const useShortcutsOpen = overlay.useValue;

export function setSingleKeys(on: boolean): void {
  singleKeys.set(on);
  // Hides the number hints in the navigation.
  document.body.classList.toggle("shortcut-keys-off", !on);
  writeStorage(STORAGE_KEY, on ? "on" : "off");
}

export const closeShortcuts = (): void => overlay.set(false);

/** Not over another dialog: two would compete for Escape. */
export function openShortcuts(): void {
  if (!hasOpenLayer()) overlay.set(true);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.metaKey || event.ctrlKey || event.altKey || isTyping(document.activeElement)) return;

  if (event.key === "?") {
    // Turned off, it no longer opens the overlay but still closes it.
    if (overlay.get()) closeShortcuts();
    else if (singleKeys.get() && !hasOpenLayer()) openShortcuts();
    else return;
    event.preventDefault();
    return;
  }

  if (!singleKeys.get() || hasOpenLayer() || !/^[1-9]$/.test(event.key)) return;
  const section = SECTIONS[Number(event.key) - 1];
  if (!section) return;
  event.preventDefault();
  navigate(section.id);
}

export function startShortcuts(): () => void {
  if (readStorage(STORAGE_KEY) === "off") setSingleKeys(false);
  document.addEventListener("keydown", onKeyDown);
  return () => document.removeEventListener("keydown", onKeyDown);
}
