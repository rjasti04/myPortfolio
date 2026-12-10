/**
 * The site default theme: the admin's palette and light/dark mode, which every
 * visitor wears until they choose their own (ADR-033).
 *
 * `GET /api/theme` is anonymous, and it is fetched AFTER first paint, never
 * before it: a blocking request would cost first paint, which
 * outranks this feature. The answer is cached in `localStorage`
 * (`rj_theme_default`), and theme-bootstrap.js paints that cache before first
 * paint on the next visit. Precedence lives in the readers - theme.js for the
 * mode, theme-palette.js for the palette: the visitor's own `theme` and
 * `rj_theme_palette` win, then this default, then the OS preference and the
 * shipped colours.
 *
 * Every field is validated before it is stored, and colours reach CSS only
 * after passing the hex check. A failure of any kind is silent and leaves the
 * cache as it was - a missing default is not worth a visitor-facing error.
 */

import { API_BASE, isApiConfigured } from "./analytics.js";
import { SITE_THEME_KEY, getDerivedPalette, isHexColor } from "./theme-palette.js";
import { reapplyStoredTheme } from "./theme.js";

const MODES = new Set(["light", "dark"]);

/**
 * Validate a `GET /api/theme` (or `PUT /api/admin/theme`) body.
 *
 * @returns {{mode: string|null, raw: object, updated_at: string|null}|null|undefined}
 *   the record; `null` for `{"theme": null}` (no default is set); `undefined`
 *   when the body is malformed and must not be stored.
 */
export function parseSiteTheme(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  if ("theme" in body && body.theme === null) return null;
  const { mode, primary, secondary, accent } = body;
  if (mode !== null && !MODES.has(mode)) return undefined;
  if (![primary, secondary, accent].every(isHexColor)) return undefined;
  return {
    mode,
    raw: { primary, secondary, accent },
    updated_at: typeof body.updated_at === "string" ? body.updated_at : null,
  };
}

function readCache() {
  try {
    return localStorage.getItem(SITE_THEME_KEY);
  } catch {
    return null;
  }
}

/**
 * Store (or, for `{"theme": null}`, clear) a site theme body and, when that
 * changed the cache, repaint without a reload. The repaint goes through the
 * same readers as first load, so a visitor's own choices still win.
 *
 * @returns {boolean} false when the body was malformed and nothing changed.
 */
export function applySiteTheme(body) {
  const record = parseSiteTheme(body);
  if (record === undefined) return false;
  const next = record
    ? JSON.stringify({
        mode: record.mode,
        raw: record.raw,
        palette: getDerivedPalette(record.raw.primary, record.raw.secondary, record.raw.accent),
        updated_at: record.updated_at,
      })
    : null;
  const before = readCache();
  try {
    if (next === null) localStorage.removeItem(SITE_THEME_KEY);
    else localStorage.setItem(SITE_THEME_KEY, next);
  } catch {
    // Storage blocked: there is no cache to change, and nothing to repaint from.
    return true;
  }
  if (before !== next) reapplyStoredTheme();
  return true;
}

/** One fetch of the default. Resolves to true when a valid answer was applied. */
export async function syncSiteTheme() {
  if (!isApiConfigured()) return false;
  try {
    // `no-cache`: revalidate rather than reuse the browser's copy. The answer is
    // `max-age=300`, and a copy from before the admin's Save would otherwise
    // overwrite the fresh `rj_theme_default` that Save just stored.
    const response = await fetch(`${API_BASE}/theme`, { cache: "no-cache" });
    if (!response.ok) return false;
    return applySiteTheme(await response.json());
  } catch {
    return false;
  }
}

let watchingOtherTabs = false;

/**
 * Repaint when another tab changes the cached default - the admin's Save or
 * Reset, or another page's fetch - so open tabs follow without a reload.
 * `key === null` is `localStorage.clear()`.
 */
function watchOtherTabs() {
  if (watchingOtherTabs || typeof window === "undefined") return;
  watchingOtherTabs = true;
  window.addEventListener("storage", (event) => {
    if (event.key === SITE_THEME_KEY || event.key === null) reapplyStoredTheme();
  });
}

/**
 * Fetch the default once the document has loaded, without blocking anything,
 * and follow changes other tabs make to it. Never rejects.
 */
export function loadSiteTheme() {
  watchOtherTabs();
  if (typeof document !== "undefined" && document.readyState === "loading") {
    return new Promise((resolve) => {
      document.addEventListener("DOMContentLoaded", () => resolve(syncSiteTheme()), { once: true });
    });
  }
  return syncSiteTheme();
}
