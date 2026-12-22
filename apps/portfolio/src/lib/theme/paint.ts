import { matches } from "@/lib/media";
import { readStorage } from "@/lib/storage";
import { paintPalette, readSiteDefault, type ThemeMode } from "./palette";

export const MODE_KEY = "theme";

/** The visitor's choice, then the owner's default for the site, then the system's setting. */
export function readMode(): ThemeMode {
  const saved = readStorage(MODE_KEY);
  if (saved === "light" || saved === "dark") return saved;
  return readSiteDefault()?.mode ?? (matches("darkScheme") ? "dark" : "light");
}

export function paintMode(mode: ThemeMode): void {
  document.body.classList.toggle("dark-theme", mode === "dark");
  // The browser takes the scrollbars' and the canvas's colours from the root element.
  document.documentElement.style.colorScheme = mode;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", mode);
  paintPalette();
}
