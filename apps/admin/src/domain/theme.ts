/**
 * Theme's rules without React, ported from `frontend/js/admin-theme.js`,
 * `admin-theme-library.js` and the parts of `theme-palette.js` and `site-theme.js` they use:
 * the site default palette and mode, which every visitor wears until they choose their own
 * (ADR-033), and the admin's saved themes.
 *
 * Admin only: the server asks the same (`require_admin` on `PUT` and `DELETE /admin/theme` and
 * on every `/admin/theme/presets` route) and checks every colour against `^#[0-9a-fA-F]{6}$`.
 * The same check runs here, while typing, and a colour reaches the page only after it passed:
 * an answer whose colours fail it is refused whole, and so is a saved theme.
 */
import { BUILT_IN_COLOURS } from "@/styles/site-palette";

export type ThemeMode = "light" | "dark";
export type ColourKey = "primary" | "secondary" | "accent";
export type Colours = Record<ColourKey, string>;

export const COLOUR_KEYS: readonly ColourKey[] = ["primary", "secondary", "accent"];

/** `SiteThemeOut` (`server/schemas/theme.py`), or `NoSiteTheme` when nothing is saved. */
export type SiteThemeAnswer =
  | { mode: ThemeMode | null; primary: string; secondary: string; accent: string; updated_at: string }
  | { theme: null };

/** The published default, read and checked. */
export interface SiteTheme {
  mode: ThemeMode | null;
  colours: Colours;
  updated_at: string | null;
}

/** `PresetOut`: a saved theme, read and checked. */
export interface Preset extends Colours {
  id: string;
  name: string;
  mode: ThemeMode | null;
}

/** `PresetList`. */
export interface PresetList {
  items: Preset[];
  limit: number;
}

/** `SiteThemeIn`: what Save sends. */
export interface SiteThemeBody extends Colours {
  mode: ThemeMode | null;
}

/** `PresetIn`: what "Save as theme" sends. */
export interface PresetBody extends SiteThemeBody {
  name: string;
}

/** The live limits: `PRESET_LIMIT` and `PRESET_NAME_MAX` (`server/models/site_theme.py`). */
export const PRESET_LIMIT = 24;
export const NAME_MAX = 40;

const HEX = /^#[0-9a-fA-F]{6}$/;

/** `theme-palette.js`'s `isHexColor`: exactly `#rrggbb`, the server's own pattern. */
export const isHexColor = (value: unknown): value is string => typeof value === "string" && HEX.test(value);

const isMode = (value: unknown): value is ThemeMode | null => value === null || value === "light" || value === "dark";

/**
 * `site-theme.js`'s `parseSiteTheme`: the record, `null` for `{"theme": null}` (nothing is
 * saved), or `undefined` when the answer is malformed and must not be shown.
 */
export function parseSiteTheme(body: unknown): SiteTheme | null | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const fields = body as Record<string, unknown>;
  if ("theme" in fields && fields.theme === null) return null;
  const { mode, primary, secondary, accent } = fields;
  if (!isMode(mode)) return undefined;
  if (![primary, secondary, accent].every(isHexColor)) return undefined;
  return {
    mode,
    colours: { primary, secondary, accent } as Colours,
    updated_at: typeof fields.updated_at === "string" ? fields.updated_at : null,
  };
}

/** Ported from `admin-theme-library.js`'s `parsePreset`: a saved theme, or null when any field is unusable. */
export function parsePreset(item: unknown): Preset | null {
  if (!item || typeof item !== "object") return null;
  const { id, name, mode = null, primary, secondary, accent } = item as Record<string, unknown>;
  if (typeof id !== "string" || !id || typeof name !== "string" || !name) return null;
  if (!isMode(mode)) return null;
  if (![primary, secondary, accent].every(isHexColor)) return null;
  return { id, name, mode, primary, secondary, accent } as Preset;
}

/** The list the presets route answers, the unusable ones left out, or undefined when it is no list. */
export function parsePresetList(body: unknown): PresetList | undefined {
  const { items, limit } = (body ?? {}) as { items?: unknown; limit?: unknown };
  if (!Array.isArray(items)) return undefined;
  return {
    items: items.map(parsePreset).filter((preset): preset is Preset => preset !== null),
    limit: Number.isInteger(limit) && (limit as number) > 0 ? (limit as number) : PRESET_LIMIT,
  };
}

/** What visitors are shown now: the saved default, or the built-in one in the system's mode. */
export const publishedOf = (saved: SiteTheme | null): SiteThemeBody =>
  saved ? { mode: saved.mode, ...saved.colours } : { mode: null, ...BUILT_IN_COLOURS };

/** True when a saved theme is what visitors are shown: its mode and all three colours. */
export function samePalette(preset: SiteThemeBody, published: SiteThemeBody): boolean {
  if ((preset.mode || null) !== (published.mode || null)) return false;
  return COLOUR_KEYS.every((key) => String(preset[key]).toLowerCase() === String(published[key]).toLowerCase());
}

/** Tells the editor a record from another one: a refetch of the same answer leaves the draft. */
export const recordKey = (saved: SiteTheme | null): string =>
  saved ? [saved.mode, ...COLOUR_KEYS.map((key) => saved.colours[key].toLowerCase()), saved.updated_at].join("|") : "";

// --- The editor's draft -------------------------------------------------------------------

/**
 * What the editor holds: the mode, each colour as typed, and the last value of each that
 * passed the check. The picker and the preview show only those.
 */
export interface Draft {
  mode: "" | ThemeMode;
  typed: Colours;
  good: Colours;
}

const each = (pick: (key: ColourKey) => string): Colours => ({
  primary: pick("primary"),
  secondary: pick("secondary"),
  accent: pick("accent"),
});

/** The editor for a record: its values, or the built-in colours and System. */
export function draftOf(saved: SiteTheme | null): Draft {
  const colours: Colours = saved ? saved.colours : BUILT_IN_COLOURS;
  return {
    mode: saved?.mode ?? "",
    typed: each((key) => colours[key].toUpperCase()),
    good: each((key) => colours[key].toLowerCase()),
  };
}

/** A colour typed into its hex field. The picker follows only once it passes. */
export function withTyped(draft: Draft, key: ColourKey, value: string): Draft {
  const trimmed = value.trim();
  return {
    ...draft,
    typed: { ...draft.typed, [key]: value },
    good: isHexColor(trimmed) ? { ...draft.good, [key]: trimmed.toLowerCase() } : draft.good,
  };
}

/** Colours that passed (a picker's, Randomize's, a saved theme's) into their fields. */
export function withColours(draft: Draft, colours: Partial<Colours>): Draft {
  const next = { ...draft, typed: { ...draft.typed }, good: { ...draft.good } };
  for (const key of COLOUR_KEYS) {
    const value = colours[key];
    if (!isHexColor(value)) continue;
    next.typed[key] = value.toUpperCase();
    next.good[key] = value.toLowerCase();
  }
  return next;
}

/** A saved theme into the editor. Nothing is sent: Save publishes it. */
export const withPreset = (draft: Draft, preset: Preset): Draft => ({
  ...withColours(draft, preset),
  mode: preset.mode ?? "",
});

/** Whether a colour as typed passes the check. */
export const isColourValid = (draft: Draft, key: ColourKey): boolean => isHexColor(draft.typed[key].trim());

/** The colours that fail the check, in the editor's order. */
export const invalidColours = (draft: Draft): ColourKey[] => COLOUR_KEYS.filter((key) => !isColourValid(draft, key));

/** The editor's values for a write, the colours lower-cased, or null when one fails the check. */
export function bodyOf(draft: Draft): SiteThemeBody | null {
  if (invalidColours(draft).length) return null;
  return { mode: draft.mode || null, ...each((key) => draft.typed[key].trim().toLowerCase()) };
}

/** A record for what was sent, when the answer to a Save could not be read. */
export const recordOf = (body: SiteThemeBody, at: string): SiteTheme => ({
  mode: body.mode,
  colours: each((key) => body[key]),
  updated_at: at,
});

// --- Colour maths, ported from `theme-palette.js` ---------------------------------------------

function channels(hex: string): [number, number, number] {
  const digits = hex.replace(/^#/, "");
  return [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16)) as [number, number, number];
}

function hexToHsl(hex: string): [number, number, number] {
  const [r, g, b] = channels(hex).map((value) => value / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const lig = l / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const value = lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

// Three hues this far apart on the wheel read as having been chosen together.
const SHUFFLE_HARMONIES = [
  [0, 28, -28],
  [0, 120, 240],
  [0, 150, 210],
  [0, 35, 180],
] as const;
// The band the site's variant generator can work with, in both themes.
const SHUFFLE_SATURATION = [58, 88] as const;
const SHUFFLE_LIGHTNESS = [42, 58] as const;
// A shuffle that lands 10 degrees from where it started looks like a button that does nothing.
const SHUFFLE_MIN_ROTATION = 40;
const SHUFFLE_MAX_ROTATION = 320;

const randomInt = (min: number, max: number, random: () => number) => min + Math.floor(random() * (max - min + 1));

/**
 * `theme-palette.js`'s `randomPalette`: three related colours, upper-case `#RRGGBB`, the base
 * hue at least 40 degrees round the wheel from `currentPrimary`'s.
 */
export function randomPalette(currentPrimary?: string, random: () => number = Math.random): Colours {
  const currentHue = currentPrimary ? hexToHsl(currentPrimary)[0] : null;
  const rotation = randomInt(SHUFFLE_MIN_ROTATION, SHUFFLE_MAX_ROTATION, random);
  const base = currentHue === null ? randomInt(0, 359, random) : (currentHue + rotation) % 360;
  const harmony = SHUFFLE_HARMONIES[randomInt(0, SHUFFLE_HARMONIES.length - 1, random)] ?? SHUFFLE_HARMONIES[0];
  const [primary, secondary, accent] = harmony.map((offset) =>
    hslToHex(
      (base + offset + 360) % 360,
      randomInt(SHUFFLE_SATURATION[0], SHUFFLE_SATURATION[1], random),
      randomInt(SHUFFLE_LIGHTNESS[0], SHUFFLE_LIGHTNESS[1], random),
    ),
  ) as [string, string, string];
  return { primary, secondary, accent };
}

/** The hue of a colour, for a test of how far Randomize moved it. */
export const hueOf = (hex: string): number => hexToHsl(hex)[0];

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The ink for text on a colour, as `generateVariants` picks its `on` colour: "pale" (black)
 * when black has the better contrast, else "deep" (white). One of the two is always at least
 * 4.58:1.
 */
export function inkFor(hex: string): "pale" | "deep" {
  const l = luminance(hex);
  const onBlack = (l + 0.05) / 0.05;
  const onWhite = 1.05 / (l + 0.05);
  return onWhite > onBlack ? "deep" : "pale";
}

// --- The tab's sentences ----------------------------------------------------------------------

/** The old `admin-theme.js`'s sentences, word for word. */
export const THEME_WORDS = {
  title: "Site default theme",
  intro:
    "Visitors who have not chosen their own colours or light/dark mode see these. A visitor's own choice always wins.",
  builtIn: "Built-in theme",
  // The old sentence's example is the built-in primary, which is a colour, so it is read from
  // `src/styles/` rather than written here (R24).
  hexError: `Enter # and six hex digits, for example ${BUILT_IN_COLOURS.primary}.`,
  fixColour: "Fix the highlighted colour before saving.",
  saved: "Site theme saved.",
  saveFailed: "Could not save the theme. Try again.",
  resetTitle: "Reset the site theme to built-in?",
  resetBody:
    "Visitors without their own theme go back to the shipped colours and their system's light or dark setting. Visitors who saved their own colours keep them.",
  resetConfirm: "Reset to built-in",
  reset: "Site theme reset to built-in.",
  resetFailed: "Could not reset the theme. Try again.",
} as const;

/** The old `admin-theme-library.js`'s sentences, word for word. */
export const LIBRARY_WORDS = {
  title: "Saved themes",
  empty: "No saved themes yet.",
  nameLabel: "Theme name",
  nameMissing: "Enter a name for this theme.",
  saveAs: "Save as theme",
  replaceBody:
    "A saved theme already has this name. Replacing it keeps the name and takes the editor's mode and colours. The published site theme does not change.",
  replaceConfirm: "Replace",
  gone: "That saved theme no longer exists. Try saving again.",
  saveFailed: "Could not save the theme. Try again.",
  replaceFailed: "Could not replace the theme. Try again.",
  deleteBody: "The saved theme is removed. The published site theme does not change.",
  deleteConfirm: "Delete",
  deleteFailed: "Could not delete the theme. Try again.",
  live: "Live",
} as const;

/** The old page's sentences built round a name, a date or the colours. */
export const savedLabel = (saved: SiteTheme | null, when: string): string =>
  saved ? `Saved ${saved.updated_at ? when : ""}`.trim() : THEME_WORDS.builtIn;
export const randomised = (next: Colours): string =>
  `Randomised colours: primary ${next.primary}, secondary ${next.secondary}, accent ${next.accent}.`;
export const loadedText = (name: string): string => `Loaded "${name}" — Save to publish it.`;
export const countText = (count: number, limit: number): string => `${count} of ${limit}`;
export const replaceTitle = (name: string): string => `Replace "${name}"?`;
export const deleteTitle = (name: string): string => `Delete "${name}"?`;
export const savedAsText = (name: string, isReplaced: boolean): string =>
  isReplaced ? `Replaced "${name}".` : `Saved "${name}".`;
export const deletedText = (name: string): string => `Deleted "${name}".`;
export const presetSummary = (preset: Colours): string =>
  `Primary ${preset.primary}, secondary ${preset.secondary}, accent ${preset.accent}.`;
