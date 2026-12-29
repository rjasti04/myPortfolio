/**
 * Requests that carry the access token, and the refresh behind them.
 *
 * The server rotates refresh tokens: it revokes the one presented and issues a
 * new pair. So a token must be spent once, by one caller, in one tab - every
 * other caller waits for that pair or adopts it from storage.
 */
import { apiUrl } from "../api-client/base.ts";
import type { TokenPair } from "../types/auth.ts";
import {
  announceAuthChange,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  readTokenClaim,
  setTokens,
} from "./tokens.ts";

/** Shared with `frontend/` and `apps/quant/`; a different name is no lock at all. */
export const REFRESH_LOCK = "rj-auth-refresh";

interface RefreshOutcome {
  /** The access token to retry with, or null. */
  token: string | null;
  /** The server refused the refresh token itself: the one reason to sign out. */
  rejected: boolean;
}

// One refresh per tab. The lock below and the re-reads of storage cover the
// other tabs.
let inFlight: Promise<RefreshOutcome> | null = null;

/** Without a lock manager the re-read after a 401 is the fallback. */
async function withRefreshLock(run: () => Promise<RefreshOutcome>): Promise<RefreshOutcome> {
  const locks = globalThis.navigator?.locks;
  return typeof locks?.request === "function" ? await locks.request(REFRESH_LOCK, run) : run();
}

/**
 * Whether a status means the credential was refused, rather than the request
 * not being answered. A 429, a 5xx or a dropped connection says nothing about a
 * refresh token that is good for thirty days.
 */
export function isCredentialRejection(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * The refresh token is the credential being ended. `keepalive` lets the request
 * outlive the page, because nothing on screen waits for it.
 */
export function endSession(refreshToken: string): Promise<Response> {
  return fetch(apiUrl("/auth/logout"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
    keepalive: true,
  });
}

async function refresh(sentRefreshToken: string | null): Promise<RefreshOutcome> {
  const refreshToken = getRefreshToken();
  // A refusal clears the pair here, in the same step as the check that it is
  // still the refused one: a caller resumes later, and by then another tab can
  // have signed in.
  if (!refreshToken) {
    clearTokens();
    return { token: null, rejected: true };
  }

  // Rotated while the request was in flight or while waiting for the lock.
  // Spending the new pair again would revoke it under the tab that holds it.
  if (sentRefreshToken && refreshToken !== sentRefreshToken) {
    return { token: getAccessToken(), rejected: false };
  }

  try {
    const response = await fetch(apiUrl("/auth/refresh"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!response.ok) {
      if (!isCredentialRejection(response.status)) return { token: null, rejected: false };
      // Another tab can win the race where there is no lock. If its pair is
      // stored by now, this refusal is about the token it already replaced.
      const stored = getRefreshToken();
      if (stored && stored !== refreshToken) return { token: getAccessToken(), rejected: false };
      clearTokens();
      return { token: null, rejected: true };
    }
    const pair = (await response.json()) as TokenPair;
    // Somebody signed out, or in, while this was on its way. Keeping the pair
    // would undo that, and the request belonged to the session that is gone.
    // Signing out ended the token before this one, so this one is ended here.
    if (getRefreshToken() !== refreshToken) {
      endSession(pair.refresh_token).catch(() => {});
      return { token: null, rejected: false };
    }
    setTokens(pair.access_token, pair.refresh_token);
    return { token: pair.access_token, rejected: false };
  } catch (error) {
    console.error("Failed to refresh token", error);
    return { token: null, rejected: false };
  }
}

function refreshOnce(sentRefreshToken: string | null): Promise<RefreshOutcome> {
  inFlight ??= withRefreshLock(() => refresh(sentRefreshToken)).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

// 401s whose refresh failed for a reason unrelated to the credential.
const unresolved = new WeakSet<Response>();

/**
 * Whether a response from `authenticatedFetch` means the server refused the
 * credential. Use this, not the status: a 401 behind a rate-limited refresh is
 * not a refusal.
 */
export function isRejectedResponse(response: Response): boolean {
  return isCredentialRejection(response.status) && !unresolved.has(response);
}

export interface AuthenticatedInit extends Omit<RequestInit, "headers"> {
  headers?: Record<string, string>;
}

/** Requests an API path with the bearer. A 401 is refreshed and retried once. */
export async function authenticatedFetch(path: string, options: AuthenticatedInit = {}): Promise<Response> {
  const url = apiUrl(path);
  const token = getAccessToken();
  const sentRefreshToken = getRefreshToken();
  const send = (bearer: string | null) =>
    fetch(url, {
      ...options,
      headers: { ...options.headers, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    });

  const response = await send(token);
  if (response.status !== 401 || !token) return response;

  const { token: renewed, rejected } = await refreshOnce(sentRefreshToken);
  // The pair can have changed because somebody else signed in. This request was
  // the first account's, so it is not repeated as the second one.
  if (renewed && readTokenClaim(renewed, "sub") === readTokenClaim(token, "sub")) return send(renewed);
  if (rejected) {
    announceAuthChange();
  } else {
    unresolved.add(response);
  }
  return response;
}
