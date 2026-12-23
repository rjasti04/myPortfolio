/**
 * Where the API is, decided at runtime from the page's own address (ADR-008).
 *
 * There is no build-time setting: the same build runs on localhost, staging and
 * production.
 */

export const PRODUCTION_API = "https://rjasti.com/api";
const LOCAL_API = "http://localhost:8000";

type Address = Pick<Location, "hostname" | "origin">;

export function resolveApiBase(location?: Address): string {
  if (!location) return PRODUCTION_API;
  const { hostname, origin } = location;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") return LOCAL_API;
  if (hostname.includes("staging")) return "https://staging-api.rjasti.com/api";
  // Match the page's own origin, so the session cookie stays same-origin.
  if (origin.includes("www.")) return "https://www.rjasti.com/api";
  return PRODUCTION_API;
}

let current: string | null = null;
let ready: Promise<void> | null = null;

/** The API address to use now. Read it at call time: `apiReady` can change it. */
export function apiBase(): string {
  current ??= resolveApiBase(globalThis.window?.location);
  return current;
}

/**
 * The full URL of an API path. It is resolved the way the browser would, then
 * checked, so neither another host nor `/../` can take a token out of the API.
 */
export function apiUrl(path: string): string {
  const base = `${apiBase()}/`;
  const { href } = new URL(`.${path}`, base);
  if (!path.startsWith("/") || !href.startsWith(base)) throw new Error("Not an API path.");
  return href;
}

/**
 * Settles once the address is final. Only a local page has anything to wait
 * for: with no backend running on this machine it falls back to production, so
 * the site can be worked on without one.
 */
export function apiReady(): Promise<void> {
  ready ??= apiBase() === LOCAL_API ? checkLocalApi() : Promise.resolve();
  return ready;
}

async function checkLocalApi(): Promise<void> {
  try {
    const response = await fetch(`${LOCAL_API}/health`);
    if (!response.ok) throw new Error(`Health check answered ${response.status}`);
  } catch (error) {
    console.warn("Local API health check failed, falling back to production API.", error);
    current = PRODUCTION_API;
  }
}

/** For tests: forget the resolved address. */
export function resetApiBase(): void {
  current = null;
  ready = null;
}
