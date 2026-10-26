import { trackEvent } from "./analytics.js";
import { reapplyCustomTheme, syncThemeColorMeta } from "./theme-customizer.js";

let themeBtn, themeIcon;

/**
 * The two states the header control toggles between.
 * Default theme is "light".
 */
export const THEME_MODES = ["light", "dark"];

/** The stored mode, defaulting to system preference (or "light") when nothing is stored. */
export function readThemeMode() {
  try {
    const stored = localStorage.getItem("theme");
    if (THEME_MODES.includes(stored)) return stored;
  } catch {
    // Storage blocked - fall back to system preference below.
  }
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
  document.documentElement.style.colorScheme = isDark ? "dark" : "light";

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
 * The saved theme, or fallback to system preference when nothing is stored or storage fails.
 * Must match the inline bootstrap in index.html to prevent flash at DOMContentLoaded.
 */
function readStoredTheme() {
  try {
    const saved = localStorage.getItem("theme");
    if (saved !== null) return saved === "dark";
  } catch {
    // Storage blocked - fall back to system preference below.
  }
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
