/**
 * The Theme tab's words, as `admin-theme.js` and `admin-theme-library.js` have them. Held to
 * them by `tests/backend/unit/test_admin_app_labels_contract.py` (R9): change one here only
 * with its live twin.
 */

/** `admin-theme.js`: `MODE_OPTIONS`. The empty value is System: each visitor's own setting. */
export const THEME_MODES: readonly (readonly [string, string])[] = [
  ["", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/** `admin-theme.js`: `COLORS`, the three colours a palette is made of. */
export const THEME_COLOURS: readonly (readonly ["primary" | "secondary" | "accent", string])[] = [
  ["primary", "Primary"],
  ["secondary", "Secondary"],
  ["accent", "Accent"],
];

/** `admin-theme-library.js`: `MODE_LABELS`, a saved theme's mode. */
export const PRESET_MODES: Record<string, string> = {
  "": "System",
  light: "Light",
  dark: "Dark",
};
