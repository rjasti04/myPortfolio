/**
 * The Theme tab's words, ported word for word from the old `admin-theme.js` and
 * `admin-theme-library.js`, and held by `tests/backend/unit/test_admin_app_labels_contract.py`
 * (R9).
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
