/**
 * Self-contained auth & token-refresh plumbing for Quant (ADR-008, ADR-038).
 *
 * Uses the same localStorage keys (`rj_access_token`, `rj_refresh_token`) and
 * Web Lock (`rj-auth-refresh`) as Portfolio/Admin/Hunter so same-origin tabs
 * share SSO cleanly and never race refresh-token rotation — without importing
 * any code from `frontend/`.
 */

import type { AuthUser, LoginResponse, PermissionKey } from "./types";

export const AUTH_TOKEN_KEY = "rj_access_token";
export const REFRESH_TOKEN_KEY = "rj_refresh_token";
export const REFRESH_LOCK_NAME = "rj-auth-refresh";
export const QUANT_AUTH_CHANGED_EVENT = "quant-auth-changed";

export const ADMIN_PAGE_PERMISSIONS: readonly PermissionKey[] = ["owner_analytics", "client_errors", "visitor_ips"];

/** Runtime API base resolution (ADR-008): no build-time URL bake-in. */
export function getApiBaseUrl(): string {
  if (typeof window === "undefined" || !window.location) {
    return "https://rjasti.com/api";
  }
  const { hostname, origin } = window.location;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") {
    return `${origin}/api`;
  }
  if (hostname.includes("staging")) {
    return "https://staging-api.rjasti.com/api";
  }
  if (hostname === "www.rjasti.com") {
    return "https://www.rjasti.com/api";
  }
  return "https://rjasti.com/api";
}

export function getAuthToken(): string | null {
  try {
    return window.localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getRefreshToken(): string | null {
  try {
    return window.localStorage.getItem(REFRESH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setTokens(access?: string | null, refresh?: string | null): void {
  try {
    if (access) window.localStorage.setItem(AUTH_TOKEN_KEY, access);
    if (refresh) window.localStorage.setItem(REFRESH_TOKEN_KEY, refresh);
  } catch {
    // Ignore storage failures.
  }
}

export function clearTokens(): void {
  try {
    window.localStorage.removeItem(AUTH_TOKEN_KEY);
    window.localStorage.removeItem(REFRESH_TOKEN_KEY);
  } catch {
    // Ignore storage failures.
  }
}

/** Display/bookkeeping subject claim only — never used for authorization. */
export function getTokenSubject(token: string | null = getAuthToken()): string | null {
  try {
    const payload = typeof token === "string" ? token.split(".")[1] : "";
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const parsed = JSON.parse(atob(padded)) as { sub?: unknown };
    return typeof parsed?.sub === "string" && parsed.sub ? parsed.sub : null;
  } catch {
    return null;
  }
}

export function holdsPermission(user: AuthUser | null | undefined, perm: PermissionKey): boolean {
  if (!user) return false;
  if (user.role === "admin") return true;
  return Array.isArray(user.permissions) && user.permissions.includes(perm);
}

export function holdsAnyPermission(user: AuthUser | null | undefined, perms: readonly PermissionKey[]): boolean {
  return perms.some((p) => holdsPermission(user, p));
}

/** Matches server rule: 6-digit TOTP or 10-char Crockford base32 recovery code. */
export function isTwoFactorCode(value: string): boolean {
  const raw = value.trim();
  if (/^\d{6}$/.test(raw)) return true;
  const norm = raw.replace(/[\s-]/g, "").toLowerCase().replace(/o/g, "0").replace(/[il]/g, "1");
  return raw.length <= 16 && /^[0-9a-hjkmnp-tv-z]{10}$/.test(norm);
}

interface RefreshOutcome {
  token: string | null;
  rejected: boolean;
}

let refreshInFlight: Promise<RefreshOutcome> | null = null;
const unresolvedAuthFailures = new WeakSet<Response>();

function isCredentialRejection(status: number): boolean {
  return status === 401;
}

function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request(REFRESH_LOCK_NAME, () => fn()) as Promise<T>;
  }
  return fn();
}

/** Ends a session nobody holds, so its failure is nobody's to handle. */
function endSession(refreshToken: string): void {
  fetch(`${getApiBaseUrl()}/auth/logout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
    keepalive: true,
  }).catch(() => {});
}

function refreshAccessTokenOnce(sentRefreshToken: string | null): Promise<RefreshOutcome> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = withRefreshLock(async () => {
    const refreshToken = getRefreshToken();
    // A refusal clears the pair here, in the same step as the check that it is still the
    // refused one: a caller resumes later, and by then another tab can have signed in.
    if (!refreshToken) {
      clearTokens();
      return { token: null, rejected: true };
    }

    if (sentRefreshToken && refreshToken !== sentRefreshToken) {
      return { token: getAuthToken(), rejected: false };
    }

    try {
      const response = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });

      if (!response.ok) {
        if (!isCredentialRejection(response.status)) {
          return { token: null, rejected: false };
        }
        const stored = getRefreshToken();
        if (stored && stored !== refreshToken) {
          return { token: getAuthToken(), rejected: false };
        }
        clearTokens();
        return { token: null, rejected: true };
      }

      const data = (await response.json()) as { access_token?: string; refresh_token?: string };
      if (!data.access_token) return { token: null, rejected: false };
      // Somebody signed out, or in, on some page of the site while this was on its way.
      // Keeping the pair would undo that. Signing out ended the token before this one.
      if (getRefreshToken() !== refreshToken) {
        if (data.refresh_token) endSession(data.refresh_token);
        return { token: null, rejected: false };
      }
      setTokens(data.access_token, data.refresh_token);
      return { token: data.access_token, rejected: false };
    } catch {
      return { token: null, rejected: false };
    }
  });

  refreshInFlight = refreshInFlight.finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

export function isRejectedResponse(response: Response): boolean {
  return isCredentialRejection(response.status) && !unresolvedAuthFailures.has(response);
}

/**
 * Authenticated fetch with single-retry Web-Lock refresh rotation.
 * Transient refresh failures keep existing tokens intact.
 */
export async function authenticatedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const accessToken = getAuthToken();
  const initialRefresh = getRefreshToken();

  const withBearer = (token: string | null): RequestInit => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return { ...init, headers };
  };

  let response = await fetch(url, withBearer(accessToken));
  if (response.status !== 401 || !accessToken) return response;

  const refreshed = await refreshAccessTokenOnce(initialRefresh);
  // The pair can have changed because somebody else signed in. This request was the
  // first account's, so it is not repeated as the second one.
  if (refreshed.token && getTokenSubject(refreshed.token) === getTokenSubject(accessToken)) {
    response = await fetch(url, withBearer(refreshed.token));
    return response;
  }

  if (refreshed.rejected) {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(QUANT_AUTH_CHANGED_EVENT));
    }
  } else {
    unresolvedAuthFailures.add(response);
  }
  return response;
}

function extractAuthError(data: unknown, fallback: string): string {
  if (!data || typeof data !== "object") return fallback;
  const detail = (data as { detail?: unknown }).detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    return detail
      .map((item) =>
        typeof item === "string"
          ? item
          : typeof (item as { msg?: unknown })?.msg === "string"
            ? (item as { msg: string }).msg
            : fallback,
      )
      .join(", ");
  }
  return fallback;
}

export class AuthRequestError extends Error {
  readonly status: number;
  readonly isNetworkError: boolean;

  constructor(message: string, status: number, isNetworkError: boolean) {
    super(message);
    this.name = "AuthRequestError";
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

export async function loginWithPassword(identifier: string, password: string): Promise<LoginResponse> {
  const clean = identifier.trim();
  const payload: Record<string, string> = { identifier: clean, password };
  if (clean.includes("@")) payload.email = clean;

  let response: Response;
  try {
    response = await fetch(`${getApiBaseUrl()}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new AuthRequestError("Could not reach the server. Check your connection and try again.", 0, true);
  }

  const data = (await response.json().catch(() => null)) as LoginResponse | null;
  if (!response.ok) {
    throw new AuthRequestError(
      extractAuthError(data, "Invalid credentials. Check your details and try again."),
      response.status,
      false,
    );
  }

  if (data && !data.requires_2fa && data.access_token) {
    setTokens(data.access_token, data.refresh_token);
  }
  return data ?? {};
}

export async function verifyTwoFactor(preAuthToken: string, code: string): Promise<LoginResponse> {
  let response: Response;
  try {
    response = await fetch(`${getApiBaseUrl()}/auth/2fa/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pre_auth_token: preAuthToken, code: code.trim() }),
    });
  } catch {
    throw new AuthRequestError("Could not reach the server. Check your connection and try again.", 0, true);
  }

  const data = (await response.json().catch(() => null)) as LoginResponse | null;
  if (!response.ok) {
    throw new AuthRequestError(
      extractAuthError(data, "That verification code was not accepted."),
      response.status,
      false,
    );
  }
  if (data?.access_token) {
    setTokens(data.access_token, data.refresh_token);
  }
  return data ?? {};
}

export async function fetchCurrentUser(): Promise<{
  ok: boolean;
  status: number;
  rejected: boolean;
  user: AuthUser | null;
}> {
  let response: Response;
  try {
    response = await authenticatedFetch(`${getApiBaseUrl()}/auth/me`);
  } catch {
    return { ok: false, status: 0, rejected: false, user: null };
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      rejected: isRejectedResponse(response),
      user: null,
    };
  }
  const user = (await response.json().catch(() => null)) as AuthUser | null;
  return { ok: Boolean(user), status: response.status, rejected: false, user };
}

export async function logoutSession(): Promise<void> {
  const accessToken = getAuthToken();
  const refreshToken = getRefreshToken();
  clearTokens();

  if (!refreshToken && !accessToken) return;
  try {
    const headers: Record<string, string> = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const init: RequestInit = { method: "POST", headers };
    if (refreshToken) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify({ refresh_token: refreshToken });
    }
    await fetch(`${getApiBaseUrl()}/auth/logout`, init);
  } catch {
    // Local tokens are already cleared.
  }
}
