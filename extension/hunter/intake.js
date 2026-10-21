/**
 * The address the extension opens: Hunter's own share target (R101-R103).
 *
 * The extension holds no credential and calls no API (ADR-029). A click opens
 * `{origin}/hunter.html?url=...&title=...&source=extension` in a new tab, and
 * the page - under the user's own session, after its role gate - does the
 * intake exactly as for a pasted link. Nothing here reads a page: the URL and
 * title come from the tab the user clicked on (the `activeTab` grant) or from
 * the link they right-clicked. On LinkedIn and Indeed that is all Hunter ever
 * gets; the user pastes the job text in Hunter, as for any shared link there.
 *
 * Pure: no `chrome` reference, so the tests import it as is.
 */

export const DEFAULT_ORIGIN = "https://rjasti.com";
// The `chrome.storage.sync` key the options page writes.
export const ORIGIN_KEY = "hunterOrigin";
export const MAX_TITLE = 300;
// Under the request-line limits of common servers (8 KiB), with room to spare.
export const MAX_URL = 4000;

// http:// is accepted only for a local development server.
const DEV_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** `https://host[:port]` (or a local `http://` one) as an origin, else null. */
export function normaliseOrigin(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") return parsed.origin;
  if (parsed.protocol === "http:" && DEV_HOSTS.has(parsed.hostname)) return parsed.origin;
  return null;
}

/** The page's own `http(s)` address without its fragment, else null:
 *  `chrome:`, `file:`, `data:`, `about:` and the like are never sent. */
export function pageUrl(value) {
  if (typeof value !== "string" || !value) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  parsed.hash = "";
  return parsed.href;
}

function intakeUrl(origin, page, title) {
  const params = new URLSearchParams();
  params.set("url", page);
  if (title) params.set("title", title);
  params.set("source", "extension");
  return `${origin}/hunter.html?${params}`;
}

/**
 * The share-target address for `{url, title}`, or null when the origin or
 * the page is not one to send. An over-long address loses its title first,
 * and is null if it is still too long.
 */
export function buildIntakeUrl(origin, { url, title } = {}) {
  const base = normaliseOrigin(origin);
  const page = pageUrl(url);
  if (!base || !page) return null;
  const name = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE) : "";
  const withTitle = intakeUrl(base, page, name);
  if (withTitle.length <= MAX_URL) return withTitle;
  const bare = intakeUrl(base, page, "");
  return bare.length <= MAX_URL ? bare : null;
}
