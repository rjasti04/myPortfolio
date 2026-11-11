import { trackEvent } from "./analytics.js";
import { readSiteDefault, reapplyCustomTheme, syncThemeColorMeta } from "./theme-customizer.js";

let themeBtn, themeIcon;

/**
 * The two states the header control toggles between.
 * Default theme is "light".
 */
export const THEME_MODES = ["light", "dark"];

/**
 * The mode in effect: the visitor's saved mode, then the admin's site default
 * mode (site-theme.js), then the system preference (or "light").
 */
export function readThemeMode() {
  try {
    const stored = localStorage.getItem("theme");
    if (THEME_MODES.includes(stored)) return stored;
  } catch {
    // Storage blocked - fall back to system preference below.
  }
  const siteMode = readSiteDefault()?.mode;
  if (siteMode) return siteMode;
  return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function writeThemeMode(mode) {
  try {
    localStorage.setItem("theme", mode);
  } catch {
    // Storage unavailable - the theme still applies for this view.
  }
}

/** Does `mode` resolve to a dark page right now? */
function modeIsDark(mode) {
  return mode === "dark";
}

/* Every glyph here must exist in the vendored Font Awesome subset.
   Each glyph names the mode IN EFFECT. */
const MODE_ICON = {
  light: "fas fa-sun",
  dark: "fas fa-moon",
};

const MODE_NAME = { light: "light", dark: "dark" };

/** The mode the next press moves to. Toggles between light and dark. */
function nextThemeMode(mode) {
  return mode === "dark" ? "light" : "dark";
}

/** Point the button's icon and accessible name at the mode now in effect. */
function syncThemeButton(mode) {
  const next = nextThemeMode(mode);
  const label = `Theme: ${MODE_NAME[mode]}. Switch to ${next}.`;
  if (themeIcon) themeIcon.className = MODE_ICON[mode];
  if (themeBtn) {
    themeBtn.setAttribute("aria-label", label);
    themeBtn.setAttribute("title", label);
  }
}

/**
 * Advance to `nextThemeMode()` and apply the result.
 *
 * @returns {string} the mode now in effect.
 */
export function cycleTheme() {
  const next = nextThemeMode(readThemeMode());
  trackEvent("theme_change", { theme: next });
  writeThemeMode(next);
  applyTheme(modeIsDark(next));
  syncThemeButton(next);
  return next;
}

export function applyTheme(isDark) {
  document.body.classList.toggle("dark-theme", isDark);
  // The class lives on <body>, but the browser resolves the palette for the
  // viewport scrollbars and the canvas from the ROOT element, so body alone
  // leaves a white scrollbar on a dark page. Mirrors the inline bootstrap in
  // index.html, which sets the same property before first paint.
  const scheme = isDark ? "dark" : "light";
  document.documentElement.style.colorScheme = scheme;
  const csMeta = document.querySelector('meta[name="color-scheme"]');
  if (csMeta) csMeta.content = scheme;

  if (typeof reapplyCustomTheme === "function") {
    reapplyCustomTheme(isDark);
  }

  // Still needed after `reapplyCustomTheme`, which syncs the meta tag itself
  // but returns early when there is no custom palette at all - the plain
  // light/dark flip on the shipped colours has to move the browser bar too.
  syncThemeColorMeta(isDark);
}

/**
 * Flip the theme, persisting and tracking it exactly as the header button
 * does. Exported so callers (the command prompt) don't have to synthesise a
 * click on `#theme-toggle` to change the theme.
 *
 * @returns {boolean} true when the resulting theme is dark.
 */
export function toggleTheme() {
  const nextValue = !document.body.classList.contains("dark-theme");
  const next = nextValue ? "dark" : "light";
  trackEvent("theme_change", { theme: next });
  writeThemeMode(next);
  applyTheme(nextValue);
  syncThemeButton(next);
  return nextValue;
}

/**
 * The saved theme, then the site default mode, then the system preference.
 * Must match the inline bootstrap in index.html, plus theme-bootstrap.js's
 * site-default step, to prevent a flash at DOMContentLoaded.
 */
function readStoredTheme() {
  try {
    // Only a real mode counts as saved, as in readThemeMode: an empty or stale
    // value falls through to the site default and the OS, so a dark-OS visitor
    // keeps the dark first paint the inline bootstrap gave them.
    const saved = localStorage.getItem("theme");
    if (THEME_MODES.includes(saved)) return saved === "dark";
  } catch {
    // Storage blocked - fall back to system preference below.
  }
  const siteMode = readSiteDefault()?.mode;
  if (siteMode) return siteMode === "dark";
  return typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
}

export function initTheme() {
  themeBtn = document.getElementById("theme-toggle");
  themeIcon = document.getElementById("theme-icon");

  const isDark = readStoredTheme();
  applyTheme(isDark);
  syncThemeButton(isDark ? "dark" : "light");

  themeBtn?.addEventListener("click", () => {
    cycleTheme();
  });
}

/**
 * Re-resolve the mode and palette from storage and paint them. site-theme.js
 * calls this when a fetched site default changes the cache, so a visitor with
 * no choices of their own picks the new default up without a reload; their
 * own `theme` and palette, when saved, still win inside the two readers.
 */
export function reapplyStoredTheme() {
  const isDark = readStoredTheme();
  applyTheme(isDark);
  syncThemeButton(isDark ? "dark" : "light");
}
