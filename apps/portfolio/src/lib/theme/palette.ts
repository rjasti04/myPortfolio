/**
 * The page's colours: three that someone picked, and the custom properties
 * derived from them for the light and the dark theme.
 *
 * In order of precedence: a palette being tried out (gone on reload), the
 * visitor's saved one, the owner's default for the site (ADR-033), and the
 * stylesheet's own.
 */
import { matches } from "@/lib/media";
import { readStorage, writeStorage } from "@/lib/storage";
import { contrast, hexToHsl, hslToHex, isHexColor, normalizeHex } from "./color";

export const COLOR_NAMES = ["primary", "secondary", "accent"] as const;
export type ColorName = (typeof COLOR_NAMES)[number];
export type Colors = Record<ColorName, string>;
export type ThemeMode = "light" | "dark";

type Properties = Record<string, string>;

export interface Palette {
  version: 1;
  raw: Colors;
  light: Properties;
  dark: Properties;
}

/** What the stylesheet paints: its --accent-fill, --secondary-fill and --data-fill. */
export const SHIPPED_COLORS: Colors = { primary: "#D88D31", secondary: "#36C987", accent: "#9442D7" };

const SAVED_KEY = "rj_theme_palette";
/** The live admin page writes this one too. */
export const SITE_DEFAULT_KEY = "rj_theme_default";

export const sameColors = (one: Colors, other: Colors): boolean =>
  COLOR_NAMES.every((name) => one[name].toUpperCase() === other[name].toUpperCase());

export function readColors(value: unknown): Colors | null {
  const colors = value as Colors | null | undefined;
  return colors && COLOR_NAMES.every((name) => isHexColor(colors[name])) ? colors : null;
}

const strongerInk = (hex: string): string =>
  contrast(hex, "#ffffff") > contrast(hex, "#000000") ? "#ffffff" : "#000000";

function variants(hex: string, mode: ThemeMode) {
  const [h, s, l] = hexToHsl(hex);
  // Text has to stand off the background, and more so off the light one.
  const textL = mode === "dark" ? Math.min(l + 5, 80) : Math.max(l - 15, 10);
  const hoverL = Math.max(l - 10, 10);
  return {
    fill: `hsl(${h}, ${s}%, ${l}%)`,
    text: `hsl(${h}, ${s}%, ${textL}%)`,
    textHex: hslToHex(h, s, textL),
    hover: `hsl(${h}, ${s}%, ${hoverL}%)`,
    soft: `hsla(${h}, ${s}%, ${l}%, 0.15)`,
    mild: `hsla(${h}, ${s}%, ${l}%, 0.58)`,
    ink: strongerInk(hex),
    hoverInk: strongerInk(hslToHex(h, s, hoverL)),
  };
}

function properties(raw: Colors, mode: ThemeMode): Properties {
  const primary = variants(raw.primary, mode);
  const secondary = variants(raw.secondary, mode);
  const accent = variants(raw.accent, mode);
  const [ph, ps] = hexToHsl(raw.primary);
  const [sh, ss] = hexToHsl(raw.secondary);
  const isDark = mode === "dark";
  return {
    "--accent-fill": primary.fill,
    "--accent-text": primary.text,
    "--accent-hover": primary.hover,
    "--accent-soft": primary.soft,
    "--accent-mild": primary.mild,
    "--on-accent": primary.ink,
    "--on-accent-hover": primary.hoverInk,
    "--secondary-fill": secondary.fill,
    "--secondary-text": secondary.text,
    "--data-fill": accent.fill,
    "--data-text": accent.text,
    "--bg-gradient": isDark
      ? `radial-gradient(ellipse at 20% 40%, hsl(${ph}, 25%, 7%) 0%, #0a0e14 50%, hsl(${sh}, 25%, 8%) 100%)`
      : `radial-gradient(ellipse at top left, #ffffff, hsl(${ph}, ${Math.min(ps, 55)}%, 95%) 35%, hsl(${sh}, ${Math.min(ss, 50)}%, 96%) 70%, #fdfdfd)`,
    "--skill-bg": isDark ? `hsl(${ph}, 20%, 14%, 0.72)` : `hsl(${ph}, 40%, 97%, 0.85)`,
  };
}

export const derivePalette = (raw: Colors): Palette => ({
  version: 1,
  raw,
  light: properties(raw, "light"),
  dark: properties(raw, "dark"),
});

const PROPERTIES = Object.keys(properties(SHIPPED_COLORS, "light"));

/**
 * Only what `properties` writes: hex, numbers and hsl(), hsla() or
 * radial-gradient(). A stored palette that was edited can then not fetch
 * anything with url(), or read past the palette with var().
 */
const isSafeValue = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[#a-zA-Z0-9%(),.\s-]+$/.test(value) &&
  !value.replace(/\b(?:hsla?|radial-gradient)\(/g, "").includes("(");

function parse(key: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readStorage(key) ?? "null");
    return typeof value === "object" ? (value as Record<string, unknown> | null) : null;
  } catch {
    return null;
  }
}

/** The owner's default, derived again from its three colours instead of trusted as stored. */
export function readSiteDefault(): { mode: ThemeMode | null; palette: Palette } | null {
  const stored = parse(SITE_DEFAULT_KEY);
  const raw = readColors(stored?.raw);
  if (!stored || !raw) return null;
  const { mode } = stored;
  return { mode: mode === "light" || mode === "dark" ? mode : null, palette: derivePalette(raw) };
}

/** The palette on trial. It outlives a change between light and dark, but not a reload. */
let trial: Colors | null = null;

export const trialColors = (): Colors | null => trial;

/** The three colours on screen. */
export function currentColors(): Colors {
  const saved = parse(SAVED_KEY);
  return trial ?? readColors(saved ? saved.raw : readSiteDefault()?.palette.raw) ?? SHIPPED_COLORS;
}

export function paintPalette(): void {
  const { body } = document;
  const mode = body.classList.contains("dark-theme") ? "dark" : "light";
  const palette = trial ? derivePalette(trial) : (parse(SAVED_KEY) ?? readSiteDefault()?.palette);
  const values = palette?.[mode] as Record<string, unknown> | undefined;
  for (const name of PROPERTIES) {
    const value = values?.[name];
    // For a visitor who asks for more contrast the stylesheet has a stronger ink.
    const isPainted = isSafeValue(value) && !(name === "--accent-text" && matches("highContrast"));
    if (isPainted) body.style.setProperty(name, value);
    else body.style.removeProperty(name);
  }
  // The browser's own bar. It is on <body> because that is where the dark theme is.
  const accent = getComputedStyle(body).getPropertyValue("--accent-fill").trim();
  const color = accent || (mode === "dark" ? "#0a0a0b" : SHIPPED_COLORS.primary);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
}

/** Shows colours without keeping them. `null` goes back to the saved ones. */
export function tryColors(colors: Colors | null): void {
  trial = colors;
  paintPalette();
}

export function saveColors(colors: Colors): void {
  // Where nothing can be stored they still last until the page is closed.
  trial = writeStorage(SAVED_KEY, JSON.stringify(derivePalette(colors))) ? null : colors;
  paintPalette();
}

export function resetColors(): void {
  writeStorage(SAVED_KEY, null);
  tryColors(null);
}

/** How well text in this colour reads on the page's background. */
export function textContrast(hex: string, mode: ThemeMode): number {
  const background = normalizeHex(getComputedStyle(document.body).getPropertyValue("--bg"));
  return contrast(variants(hex, mode).textHex, background ?? (mode === "dark" ? "#0A0E14" : "#F8FAFB"));
}
