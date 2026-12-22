/** The session's two tokens, under keys every page on the origin shares. */

export const ACCESS_TOKEN_KEY = "rj_access_token";
export const REFRESH_TOKEN_KEY = "rj_refresh_token";

/** Fired on `window` in this tab when someone signs in or out. */
export const AUTH_CHANGED = "auth-changed";

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setTokens(access: string | null | undefined, refresh: string | null | undefined): void {
  if (access) localStorage.setItem(ACCESS_TOKEN_KEY, access);
  if (refresh) localStorage.setItem(REFRESH_TOKEN_KEY, refresh);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

export function announceAuthChange(): void {
  window.dispatchEvent(new Event(AUTH_CHANGED));
}

/**
 * One non-empty string claim from a JWT's payload, or null. The signature is
 * NOT verified - only the server can do that - so this is for display and
 * bookkeeping and must never decide what anyone may do.
 */
export function readTokenClaim(token: unknown, name: string): string | null {
  try {
    const payload = typeof token === "string" ? token.split(".")[1] : "";
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const claims = JSON.parse(atob(padded)) as Record<string, unknown> | null;
    const value = claims?.[name];
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

/** The stored token's account id. It labels local data; it authorises nothing. */
export function getTokenSubject(): string | null {
  return readTokenClaim(getAccessToken(), "sub");
}
