// The palette engine: colour maths, the active/saved/site-default palette,
// painting it onto <body>, and the visitor's saved-theme library. Everything
// here runs on first paint (theme.js re-applies the palette, site-theme.js
// derives the admin default, the landing view's shuffle rolls one), so it is
// eager. The customiser panel's UI is theme-customizer.js, which main.js loads
// only when the palette toggle is first used.

function hexToHsl(hex) {
  hex = hex.replace(/^#/, "");
  if (hex.length === 3)
    hex = hex
      .split("")
      .map((x) => x + x)
      .join("");
  let r = parseInt(hex.substring(0, 2), 16) / 255;
  let g = parseInt(hex.substring(2, 4), 16) / 255;
  let b = parseInt(hex.substring(4, 6), 16) / 255;

  let max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  let h,
    s,
    l = (max + min) / 2;

  if (max === min) {
    h = s = 0; // achromatic
  } else {
    let d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

function getLuminance(r, g, b) {
  let [rL, gL, bL] = [r, g, b].map((c) => {
    c = c / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rL + 0.7152 * gL + 0.0722 * bL;
}

function hexToRgb(hex) {
  hex = hex.replace(/^#/, "");
  if (hex.length === 3)
    hex = hex
      .split("")
      .map((x) => x + x)
      .join("");
  return [parseInt(hex.substring(0, 2), 16), parseInt(hex.substring(2, 4), 16), parseInt(hex.substring(4, 6), 16)];
}

export function getContrast(hex1, hex2) {
  let rgb1 = hexToRgb(hex1);
  let rgb2 = hexToRgb(hex2);
  let l1 = getLuminance(rgb1[0], rgb1[1], rgb1[2]);
  let l2 = getLuminance(rgb2[0], rgb2[1], rgb2[2]);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function hslToHex(h, s, l) {
  const sat = s / 100;
  const lig = l / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const channel = (n) => {
    const k = (n + h / 30) % 12;
    const value = lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

// The palette the site ships with. Mirrors the --accent-fill / --secondary-fill
// / --data-fill tokens in styles.css, which are what the page paints when no
// custom palette is stored; the picker reports these, so the two have to agree.
export const DEFAULT_COLORS = {
  primary: "#FF4F00",
  secondary: "#111214",
  accent: "#8B9098",
};

// ── Randomiser ──
// Three hues this far apart on the wheel read as having been chosen together.
// Three INDEPENDENTLY random hues do not - that is the whole difference
// between a shuffle worth pressing twice and one that mostly produces noise.
// Each entry is a set of offsets in degrees from one random base hue.
const SHUFFLE_HARMONIES = [
  [0, 28, -28], // analogous - three neighbours, the calmest result
  [0, 120, 240], // triad - evenly spaced, the most energetic
  [0, 150, 210], // split complementary - a base against two near-opposites
  [0, 35, 180], // accented analogous - a close pair plus one opposite
];

// Saturation and lightness are deliberately NOT random across their full
// range, because the picked colour is not what ships: `generateVariants`
// derives a text, hover, soft and mild variant from it for BOTH themes, and
// the source has to survive all of that. Above ~60% lightness the light
// theme's text variant (l - 15) stops clearing its background; below ~40% the
// dark theme's fills go to mud. The site's own defaults sit at l 30-50, so
// this band is a slightly conservative version of the same territory.
// Saturation starts high enough to read as a deliberate accent rather than a
// grey that went slightly wrong.
const SHUFFLE_SATURATION = [58, 88];
const SHUFFLE_LIGHTNESS = [42, 58];

// Minimum and maximum hue rotation from the palette already on screen. The
// floor is the point: a shuffle that lands 10 degrees from where it started
// looks like a button that does nothing, and the fix is to make "somewhere
// else on the wheel" a guarantee rather than a probability.
const SHUFFLE_MIN_ROTATION = 40;
const SHUFFLE_MAX_ROTATION = 320;

function randomInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * A fresh primary/secondary/highlight triple, related by one of the harmonies
 * above and constrained to the bands the variant generator can work with.
 *
 * @param {string} [currentPrimaryHex] the primary currently in the picker, so
 *   the new base hue can be guaranteed to land somewhere visibly different.
 * @returns {{primary: string, secondary: string, accent: string}} uppercase
 *   six-digit hex, one per control.
 */
export function randomPalette(currentPrimaryHex) {
  const currentHue = currentPrimaryHex ? hexToHsl(currentPrimaryHex)[0] : null;
  const rotation = randomInt(SHUFFLE_MIN_ROTATION, SHUFFLE_MAX_ROTATION);
  const base = currentHue === null ? randomInt(0, 359) : (currentHue + rotation) % 360;

  const harmony = SHUFFLE_HARMONIES[randomInt(0, SHUFFLE_HARMONIES.length - 1)];
  const [primary, secondary, accent] = harmony.map((offset) =>
    hslToHex(
      (base + offset + 360) % 360,
      randomInt(SHUFFLE_SATURATION[0], SHUFFLE_SATURATION[1]),
      randomInt(SHUFFLE_LIGHTNESS[0], SHUFFLE_LIGHTNESS[1]),
    ),
  );

  return { primary, secondary, accent };
}

// The grounds text has least contrast against, per theme: the page's grey in the
// light one, the raised chips' in the dark one (--bg and --skill-bg in
// styles.css), plain and under the colour's own --*-soft wash, which is what a
// chosen filter sits on. Text that reads here reads everywhere.
const LIGHT_PAGE = "#DFE1E4";
const DARK_CHIP = "#2A2C30";
const DARK_CARD = "#1F2124";
const TEXT_CONTRAST = 4.5;
const SOFT = 0.15;

/** The colour the --*-soft wash of `hex` leaves on `ground`. */
function washed(hex, ground) {
  const under = hexToRgb(ground);
  const mixed = hexToRgb(hex).map((c, i) => Math.round(c * SOFT + under[i] * (1 - SOFT)));
  return `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * A near-grey secondary or highlight - black ink, say - cannot be seen on a dark
 * card, so there it takes the mirrored lightness. A real colour stays as picked.
 */
function visibleOn(hex, isDark) {
  const [h, s, l] = hexToHsl(hex);
  return isDark && s <= 15 && getContrast(hex, DARK_CARD) < 3 ? hslToHex(h, s, 97 - l) : hex;
}

export function generateVariants(primaryHex, isDark) {
  const [h, s, l] = hexToHsl(primaryHex);

  // Decide best text color against this fill
  const contrastWithWhite = getContrast(primaryHex, "#ffffff");
  const contrastWithBlack = getContrast(primaryHex, "#000000");
  const onColor = contrastWithWhite > contrastWithBlack ? "#ffffff" : "#000000";

  let fillL = l;
  // Use a gentler lightness boost in dark mode to retain color vibrancy and avoid making text/button backgrounds pale.
  let textL = isDark ? Math.min(l + 5, 80) : Math.max(l - 15, 10);
  let hoverL = isDark ? Math.max(l - 10, 10) : Math.max(l - 10, 10);

  // The hover is darker than the fill, so its best ink can be the other one -
  // judged against the hover itself, the way onColor is against the fill.
  const hoverHex = hslToHex(h, s, hoverL);
  const onHoverColor = getContrast(hoverHex, "#ffffff") > getContrast(hoverHex, "#000000") ? "#ffffff" : "#000000";
  // The wash of the rounded colour the page paints, not of the hex picked.
  const plain = isDark ? DARK_CHIP : LIGHT_PAGE;
  const grounds = [plain, washed(hslToHex(h, s, fillL), plain)];
  while (grounds.some((ground) => getContrast(hslToHex(h, s, textL), ground) < TEXT_CONTRAST)) textL += isDark ? 1 : -1;
  const textHex = hslToHex(h, s, textL);

  return {
    fill: `hsl(${h}, ${s}%, ${fillL}%)`,
    text: `hsl(${h}, ${s}%, ${textL}%)`,
    textHex,
    hover: `hsl(${h}, ${s}%, ${hoverL}%)`,
    soft: `hsla(${h}, ${s}%, ${fillL}%, ${SOFT})`,
    mild: `hsla(${h}, ${s}%, ${fillL}%, 0.58)`,
    on: onColor,
    onHover: onHoverColor,
  };
}

// Bumped when the derivation changes: readSavedPalette derives an older saved
// palette again. 2: text is held to 4.5:1, and grounds are no longer derived.
const PALETTE_VERSION = 2;

/**
 * The full CSS-custom-property set for one primary/secondary/highlight triple,
 * derived for both themes. Module scope rather than inside the panel's
 * initialiser because the home page's shuffle needs it too and it closes over
 * nothing but the helpers above.
 *
 * Exported for the site default theme (site-theme.js; the old admin page's
 * Theme tab used it too, before the React Admin replaced it), which derives
 * the admin's three raw colours exactly as a visitor's are derived.
 *
 * @returns {{version: number, raw: object, light: object, dark: object}}
 */
export function getDerivedPalette(rawPrimary, rawSecondary, rawAccent) {
  const buildMode = (isDark) => {
    const primary = generateVariants(rawPrimary, isDark);
    const secondary = generateVariants(visibleOn(rawSecondary, isDark), isDark);
    const accent = generateVariants(visibleOn(rawAccent, isDark), isDark);

    return {
      "--accent-fill": primary.fill,
      "--accent-text": primary.text,
      "--accent-hover": primary.hover,
      "--accent-soft": primary.soft,
      "--accent-mild": primary.mild,
      "--on-accent": primary.on,
      "--on-accent-hover": primary.onHover,
      "--secondary-fill": secondary.fill,
      "--secondary-text": secondary.text,
      "--data-fill": accent.fill,
      "--data-text": accent.text,
    };
  };

  return {
    version: PALETTE_VERSION,
    raw: { primary: rawPrimary, secondary: rawSecondary, accent: rawAccent },
    light: buildMode(false),
    dark: buildMode(true),
  };
}

// ── The palette that is showing but is not saved ──
// A roll from the home page's shuffle, or from the panel's, is a PREVIEW: it
// paints immediately and it is gone on reload. Holding it here rather than in
// localStorage is what makes that true, and it is module state rather than
// closure state because three things have to agree about it - the home button
// that sets it, the panel that has to open showing it (otherwise Apply would
// save colours the visitor never saw), and `reapplyCustomTheme`, which would
// otherwise wipe the roll the moment someone flipped light/dark.
//
// The panel narrows what "gone" means: cancelling it rolls this back to what
// it held when the panel opened, not to the saved palette, so a roll survives
// being looked at. See `paletteOnOpen` in `initThemeCustomizer`.
let unsavedRawPalette = null;

// theme-customizer.js previews, cancels, applies and resets this too, and an
// imported binding is read-only, so the panel reaches it through these two.
export function getUnsavedRawPalette() {
  return unsavedRawPalette;
}

export function setUnsavedRawPalette(raw) {
  unsavedRawPalette = raw;
}

export function readSavedPalette() {
  // The read is INSIDE the try. It used to sit outside it, guarding only the
  // parse - but `getItem` itself throws where storage is blocked (Safari with
  // "Block All Cookies", strict privacy extensions), and this is reached from
  // applyTheme via reapplyCustomTheme on the very first init. That throw took
  // out the whole DOMContentLoaded sequence. readThemeLibrary below already
  // had it the right way round.
  try {
    const saved = localStorage.getItem("rj_theme_palette");
    if (!saved) return null;
    const palette = JSON.parse(saved);
    const raw = palette?.raw;
    if (!raw || palette.version === PALETTE_VERSION) return palette;
    if (![raw.primary, raw.secondary, raw.accent].every(isHexColor)) return palette;
    const derived = getDerivedPalette(raw.primary, raw.secondary, raw.accent);
    try {
      localStorage.setItem("rj_theme_palette", JSON.stringify(derived));
    } catch (e) {
      // Storage that reads but refuses writes: derived again on the next load.
    }
    return derived;
  } catch (e) {
    return null;
  }
}

// ── The site default theme ──
// The admin's default palette and light/dark mode, cached by site-theme.js
// after `GET /api/theme`. It sits under the visitor's own choices and over the
// shipped colours: a visitor's `theme` and `rj_theme_palette` always win.
export const SITE_THEME_KEY = "rj_theme_default";
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** The one colour shape the site default accepts, on the server and here. */
export function isHexColor(value) {
  return typeof value === "string" && HEX_COLOR.test(value);
}

/**
 * The cached site default, or null. The palette is RE-DERIVED from the three
 * raw colours rather than read back from storage, so nothing reaches
 * `style.setProperty` that did not pass the hex check first.
 *
 * @returns {{mode: 'light'|'dark'|null, raw: object, palette: object}|null}
 */
export function readSiteDefault() {
  try {
    const cached = JSON.parse(localStorage.getItem(SITE_THEME_KEY) || "null");
    const raw = cached?.raw;
    if (!raw || ![raw.primary, raw.secondary, raw.accent].every(isHexColor)) return null;
    const mode = cached.mode === "light" || cached.mode === "dark" ? cached.mode : null;
    return { mode, raw, palette: getDerivedPalette(raw.primary, raw.secondary, raw.accent) };
  } catch (e) {
    return null;
  }
}

/** What the page should wear: the visitor's own palette, else the site default. */
export function readActivePalette() {
  return readSavedPalette() || readSiteDefault()?.palette || null;
}

/**
 * Copy the live accent into the `theme-color` meta tag - what the mobile
 * browser paints its toolbar with, and what tints the top bar of the installed
 * PWA.
 *
 * This is called from the two functions that paint the palette rather than
 * from their call sites because every one of those paths has to move the bar:
 * a roll from the home page, a preview inside the panel, the rollback when the
 * panel is cancelled, Apply, Reset, and a light/dark flip. The tag is a plain
 * DOM attribute that nothing re-derives from the custom properties, so
 * whatever was written last simply stays there - which is why a randomised
 * palette used to leave the bar on the previous colour until Apply.
 *
 * The manifest `theme_color` is not a fallback for this. It is one static
 * value read at install time, and it only reaches the surfaces JS cannot touch
 * anyway (the launch splash, the task switcher).
 */
export function syncThemeColorMeta(isDark = document.body.classList.contains("dark-theme")) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  // Read off <body>, not the root element: the dark variants are declared on
  // `body.dark-theme` and the customizer sets its inline properties there too,
  // so the root still resolves to the LIGHT accent on a dark page.
  const accentColor = getComputedStyle(document.body).getPropertyValue("--accent-fill").trim();
  meta.setAttribute("content", accentColor || (isDark ? "#141517" : DEFAULT_COLORS.primary));
}

let activeContrastUpdater = null;

/** The open panel's contrast readout, re-run by `reapplyCustomTheme`. */
export function setActiveContrastUpdater(update) {
  activeContrastUpdater = update;
}

function prefersHighContrast() {
  try {
    return Boolean(
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-contrast: more), (prefers-contrast: high)")?.matches,
    );
  } catch (e) {
    return false;
  }
}

function cssColorToHex(value, fallback) {
  const raw = String(value || "").trim();
  if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(raw)) {
    const clean = raw.slice(1);
    const expanded =
      clean.length === 3
        ? clean
            .split("")
            .map((c) => c + c)
            .join("")
        : clean;
    return `#${expanded.toUpperCase()}`;
  }
  const rgbMatch = raw.match(/^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/i);
  if (rgbMatch) {
    const toHex = (n) =>
      Math.max(0, Math.min(255, Number(n)))
        .toString(16)
        .padStart(2, "0");
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`.toUpperCase();
  }
  return fallback;
}

export function resolveBackgroundHex(isDark) {
  const fallback = isDark ? "#141517" : "#dfe1e4";
  try {
    const bgValue =
      typeof getComputedStyle === "function" ? getComputedStyle(document.body).getPropertyValue("--bg") : "";
    return cssColorToHex(bgValue, fallback);
  } catch (e) {
    return fallback;
  }
}

const ALLOWED_PALETTE_KEYS = new Set([
  "--accent-fill",
  "--accent-text",
  "--accent-hover",
  "--accent-mild",
  "--accent-soft",
  "--data-fill",
  "--data-text",
  "--on-accent",
  "--on-accent-hover",
  "--secondary-fill",
  "--secondary-text",
]);
const SAFE_PALETTE_VALUE = /^[#a-zA-Z0-9%(),.\s-]+$/;

function isSafePaletteValue(value) {
  if (typeof value !== "string" || !SAFE_PALETTE_VALUE.test(value)) return false;
  return !value.replace(/\bhsla?\(/g, "").includes("(");
}

export function applyPaletteVariables(palette, isDark) {
  if (!palette) return;
  const modeColors = isDark ? palette.dark : palette.light;
  if (!modeColors) return;

  const highContrast = prefersHighContrast();
  document.body.style.removeProperty("--text");
  if (highContrast) {
    document.body.style.removeProperty("--accent-text");
  }
  for (const [key, value] of Object.entries(modeColors)) {
    if (!ALLOWED_PALETTE_KEYS.has(key) || !isSafePaletteValue(value)) continue;
    if (highContrast && key === "--accent-text") continue;
    document.body.style.setProperty(key, value);
  }

  syncThemeColorMeta(isDark);
}

export function clearCustomPalette() {
  const vars = [
    "--accent-fill",
    "--accent-text",
    "--accent-hover",
    "--accent-soft",
    "--accent-mild",
    "--on-accent",
    "--on-accent-hover",
    "--secondary-fill",
    "--secondary-text",
    "--data-fill",
    "--data-text",
    "--text",
  ];
  vars.forEach((v) => document.body.style.removeProperty(v));
  syncThemeColorMeta();
}

// Function to trigger on theme switch (dark/light)
export function reapplyCustomTheme(isDark) {
  // An unsaved roll outranks the saved palette here. The two variant sets are
  // derived per theme, so flipping light/dark has to re-derive SOMETHING - and
  // if that something were always the saved palette, every roll from the home
  // page would be destroyed by the theme toggle rather than by a reload.
  if (unsavedRawPalette) {
    const { primary, secondary, accent } = unsavedRawPalette;
    applyPaletteVariables(getDerivedPalette(primary, secondary, accent), isDark);
    if (activeContrastUpdater) activeContrastUpdater(isDark);
    return;
  }

  // No palette of either kind clears what is painted, so a site default the
  // admin has just removed (site-theme.js re-applies live) goes with it.
  const palette = readActivePalette();
  if (palette) applyPaletteVariables(palette, isDark);
  else clearCustomPalette();
  if (activeContrastUpdater) activeContrastUpdater(isDark);
}

/**
 * Roll a new palette and paint it, WITHOUT persisting it.
 *
 * This is what the landing view's shuffle does, and not persisting is the
 * whole design: a visitor who presses it out of curiosity gets their colours
 * back by reloading, rather than having to find Reset inside a header
 * dropdown. Keeping a roll is a deliberate second act - open the panel, where
 * the controls are already filled with what is on screen, and press Apply.
 * Opening that panel and closing it again is not an answer either way: the
 * roll is still there afterwards, exactly as it was.
 *
 * @returns {{primary: string, secondary: string, accent: string}} the roll.
 */
export function applyRandomTheme() {
  const current = unsavedRawPalette?.primary || readActivePalette()?.raw?.primary || DEFAULT_COLORS.primary;

  const rolled = randomPalette(current);
  unsavedRawPalette = rolled;
  applyPaletteVariables(
    getDerivedPalette(rolled.primary, rolled.secondary, rolled.accent),
    document.body.classList.contains("dark-theme"),
  );
  return rolled;
}

// ── Saved themes ──
// A visitor's own named palettes, in localStorage beside the active one. No
// account and no server: the site's auth exists for the owner's dashboard, so
// gating this behind a login would hide it from everyone who actually uses the
// page. The cost is honest and worth stating - these live in ONE browser, and
// clearing site data takes them with it.
const THEME_LIBRARY_KEY = "rj_theme_library";

// Twelve is a row of chips that still wraps to something readable inside a
// 276px panel, not a storage limit; localStorage would hold thousands.
export const THEME_LIBRARY_LIMIT = 12;
export const THEME_NAME_MAX = 24;

/**
 * Every saved theme, oldest first. Never throws: a corrupt or hand-edited
 * value reads as an empty library rather than taking the panel down with it,
 * and entries that do not carry three usable hexes are dropped.
 */
export function readThemeLibrary() {
  let parsed;
  try {
    parsed = JSON.parse(localStorage.getItem(THEME_LIBRARY_KEY) || "[]");
  } catch (e) {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter(
      (entry) =>
        entry &&
        typeof entry.name === "string" &&
        entry.raw &&
        ["primary", "secondary", "accent"].every((k) => /^#[0-9a-fA-F]{6}$/.test(entry.raw[k] || "")),
    )
    .slice(0, THEME_LIBRARY_LIMIT);
}

function writeThemeLibrary(entries) {
  try {
    localStorage.setItem(THEME_LIBRARY_KEY, JSON.stringify(entries.slice(0, THEME_LIBRARY_LIMIT)));
    return true;
  } catch (e) {
    // A full or blocked quota (private browsing, storage disabled). The panel
    // reports this rather than pretending the save worked.
    return false;
  }
}

/**
 * Save a named palette, or replace the one already under that name.
 *
 * Overwrite rather than duplicate: two chips reading "Sunset" tell the visitor
 * nothing about which is which, and re-saving under a name you already used is
 * far more likely to mean "update it" than "make a second one".
 *
 * The id comes back because the caller has to keep pointing at the theme it
 * just wrote - the panel marks it as the one being edited, and on an overwrite
 * that is the ORIGINAL id, not the one minted here.
 *
 * @returns {{ok: true, entries: object[], replaced: boolean, id: string}
 *   | {ok: false, reason: string}}
 */
let themeIdSequence = 0;

export function saveTheme(name, raw) {
  const trimmed = String(name || "")
    .trim()
    .slice(0, THEME_NAME_MAX);
  if (!trimmed) return { ok: false, reason: "empty" };

  const entries = readThemeLibrary();
  const at = entries.findIndex((entry) => entry.name.toLowerCase() === trimmed.toLowerCase());
  if (at === -1 && entries.length >= THEME_LIBRARY_LIMIT) return { ok: false, reason: "full" };

  const entry = {
    id: `t${Date.now().toString(36)}${(++themeIdSequence).toString(36)}`,
    name: trimmed,
    raw: { ...raw },
  };
  if (at === -1) entries.push(entry);
  else entries[at] = { ...entry, id: entries[at].id };
  const stored = at === -1 ? entry : entries[at];

  if (!writeThemeLibrary(entries)) return { ok: false, reason: "storage" };
  return { ok: true, entries, replaced: at !== -1, id: stored.id };
}

/** Remove one saved theme by id. Returns the library that remains. */
export function deleteTheme(id) {
  const entries = readThemeLibrary().filter((entry) => entry.id !== id);
  writeThemeLibrary(entries);
  return entries;
}

/**
 * The landing view's shuffle. Separate from `initThemeCustomizer` because the
 * header panel and this button are independent DOM - the panel's initialiser
 * bails early when its dropdown is absent, and that must not take this with it.
 */
let watchingContrast = false;

/**
 * Rebuilds a saved custom palette when the OS contrast preference changes, so
 * a visitor who turns on high contrast mid-visit gets the darker accent ink
 * without reopening the panel. Lives here rather than in the panel because the
 * panel loads only on first use; idempotent so every page may call it.
 */
export function watchContrastPreference() {
  if (watchingContrast) return;
  try {
    const contrastQuery =
      typeof window !== "undefined" ? window.matchMedia?.("(prefers-contrast: more), (prefers-contrast: high)") : null;
    if (!contrastQuery?.addEventListener) return;
    contrastQuery.addEventListener("change", () => {
      reapplyCustomTheme(document.body.classList.contains("dark-theme"));
    });
    watchingContrast = true;
  } catch {
    /* matchMedia unavailable */
  }
}

export function initHomeThemeShuffle() {
  const button = document.getElementById("home-theme-shuffle");
  const status = document.getElementById("home-theme-status");
  if (!button) return;

  button.addEventListener("click", () => {
    const rolled = applyRandomTheme();
    if (status) {
      status.textContent =
        `Theme randomized. Primary ${rolled.primary}, secondary ${rolled.secondary}, ` +
        `highlight ${rolled.accent}. Open the palette panel and press Apply to keep it, ` +
        "or reload the page to restore the saved theme.";
    }
  });
}
