import { onMediaChange } from "@/lib/media";
import { writeStorage } from "@/lib/storage";
import { createStore } from "@/lib/store";
import { trackEvent } from "@/lib/track";
import { MODE_KEY, paintMode, readMode } from "./paint";
import { paintPalette, SITE_DEFAULT_KEY, type ThemeMode } from "./palette";
import { loadSiteDefault } from "./site-default";

const mode = createStore<ThemeMode>("light");

export const useThemeMode = mode.useValue;

function show(next: ThemeMode): void {
  paintMode(next);
  mode.set(next);
}

export function toggleTheme(): ThemeMode {
  const next = mode.get() === "dark" ? "light" : "dark";
  trackEvent("theme_change", { theme: next });
  writeStorage(MODE_KEY, next);
  show(next);
  return next;
}

/** Takes over from the pre-paint script, and follows what changes while the page is open. */
export function startTheme(): () => void {
  const repaint = () => show(readMode());
  // Another tab, or the owner's admin page, changed the site's default. No key means all were cleared.
  const onStorage = ({ key }: StorageEvent) => {
    if (key === SITE_DEFAULT_KEY || key === null) repaint();
  };
  repaint();
  window.addEventListener("storage", onStorage);
  const stopWatching = onMediaChange("highContrast", paintPalette);
  void loadSiteDefault().then((isChanged) => isChanged && repaint());
  return () => {
    window.removeEventListener("storage", onStorage);
    stopWatching();
  };
}
