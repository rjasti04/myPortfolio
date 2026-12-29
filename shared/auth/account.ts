/** The account endpoints, `/auth/*`. Every failure throws with readable text. */
import { apiUrl } from "../api-client/base.ts";
import { ApiError, getErrorMessage, readJson } from "../api-client/errors.ts";
import type {
  Message,
  RecoveryCodes,
  SignInResult,
  TwoFactorSetup,
  User,
  UsernameAvailability,
  UserSession,
} from "../types/auth.ts";
import { authenticatedFetch, endSession } from "./session.ts";
import { announceAuthChange, clearTokens, getAccessToken, getRefreshToken, setTokens } from "./tokens.ts";

type Method = "POST" | "PATCH";

function jsonBody(method: Method, body: unknown) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

/** Anonymous routes: no bearer, so a 401 is never mistaken for an old session. */
function post(path: string, body: unknown): Promise<Response> {
  return fetch(apiUrl(path), jsonBody("POST", body));
}

function send(path: string, method: Method, body: unknown): Promise<Response> {
  return authenticatedFetch(path, jsonBody(method, body));
}

function storePair(result: SignInResult): SignInResult {
  if (!result.requires_2fa && result.access_token && result.refresh_token) {
    setTokens(result.access_token, result.refresh_token);
  }
  return result;
}

// --- Signing in ---------------------------------------------------------------

export async function loginUser(identifier: string, password: string): Promise<SignInResult> {
  const name = identifier.trim();
  const response = await post("/auth/login", {
    identifier: name,
    password,
    ...(name.includes("@") ? { email: name } : {}),
  });
  try {
    return storePair(await readJson<SignInResult>(response, "Couldn't sign you in. Try again."));
  } catch (error) {
    // Tagged so the form can offer a resend without matching on wording.
    if (error instanceof ApiError && error.status === 403) error.needsEmailVerification = true;
    throw error;
  }
}

export async function verify2FA(preAuthToken: string, code: string): Promise<SignInResult> {
  const response = await post("/auth/2fa/verify", { pre_auth_token: preAuthToken, code });
  return storePair(await readJson<SignInResult>(response, "Invalid 2FA code"));
}

export async function requestMagicLink(email: string): Promise<Message> {
  const response = await post("/auth/magic-link/request", { email: email.trim() });
  return readJson(response, "Couldn't send the sign-in link. Try again.");
}

export async function verifyMagicLink(token: string): Promise<SignInResult> {
  const response = await post("/auth/magic-link/verify", { token });
  return storePair(await readJson<SignInResult>(response, "This sign-in link didn't work. Request a new one."));
}

/**
 * Ends this device's session. The refresh token is the credential being ended,
 * so it is what gets sent; an access token may have expired long ago. The device
 * is signed out before the request, so a slow or missing answer cannot delay it.
 */
export async function logoutUser(): Promise<void> {
  const refreshToken = getRefreshToken();
  const accessToken = getAccessToken();
  clearTokens();
  announceAuthChange();
  try {
    if (refreshToken) {
      await endSession(refreshToken);
    } else if (accessToken) {
      await fetch(apiUrl("/auth/logout"), {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        keepalive: true,
      });
    }
  } catch {
    // The server's copy lives until it expires; nothing here can use it.
  }
}

// --- Registering ----------------------------------------------------------------

/**
 * The answer is the same whether or not the address already has an account, so
 * a caller must not promise a new one. No session is created: the address has
 * to be confirmed first.
 */
export async function registerUser(email: string, password: string, username: string): Promise<Message> {
  const response = await post("/auth/register", {
    email: email.trim(),
    password,
    username: username.trim().toLowerCase(),
  });
  return readJson(response, "Couldn't create your account. Try again.");
}

export async function checkUsernameAvailable(username: string): Promise<UsernameAvailability> {
  const name = encodeURIComponent(username.trim().toLowerCase());
  try {
    const response = await fetch(apiUrl(`/auth/username-available?u=${name}`));
    if (response.ok) return (await response.json()) as UsernameAvailability;
    const body: unknown = await response.json().catch(() => ({}));
    return { available: false, reason: getErrorMessage(body, "Unable to check username.") };
  } catch (error) {
    console.error("Username check error:", error);
    return { available: false, reason: "Network error checking username." };
  }
}

export async function verifyEmail(token: string): Promise<Message> {
  const response = await post("/auth/verify-email", { token });
  return readJson(response, "Couldn't confirm that email address. Request a new confirmation link.");
}

export async function resendVerification(email: string): Promise<Message> {
  const response = await post("/auth/resend-verification", { email: email.trim() });
  return readJson(response, "Couldn't send a new confirmation link. Try again.");
}

// --- Passwords ------------------------------------------------------------------

export async function requestPasswordReset(email: string): Promise<Message> {
  const response = await post("/auth/forgot-password", { email: email.trim() });
  return readJson(response, "Couldn't send the reset link. Try again.");
}

export async function resetPassword(token: string, newPassword: string): Promise<Message> {
  const response = await post("/auth/reset-password", { token, new_password: newPassword });
  return readJson(response, "Your password wasn't changed. Try again, or request a new reset link.");
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<Message> {
  const response = await send("/auth/change-password", "POST", {
    current_password: currentPassword,
    new_password: newPassword,
  });
  return readJson(response, "Your password wasn't changed. Try again.");
}

// --- The account ----------------------------------------------------------------

export async function changeUsername(username: string): Promise<User> {
  const response = await send("/auth/username", "PATCH", { username: username.trim().toLowerCase() });
  return readJson(response, "Couldn't update username. Try again.");
}

export async function deleteAccount(currentPassword: string, confirmationPhrase: string): Promise<Message> {
  const response = await send("/auth/delete-account", "POST", {
    current_password: currentPassword,
    confirmation_phrase: confirmationPhrase,
  });
  return readJson(response, "Your account wasn't deleted. Try again.");
}

// --- Two-factor -----------------------------------------------------------------

/**
 * The server's rule for a sign-in or disable code: six digits, or a recovery
 * code of ten Crockford base32 characters once spaces and dashes are dropped
 * and o, i and l are read as 0 and 1.
 */
export function isTwoFactorCode(value: string): boolean {
  const raw = value.trim();
  if (/^\d{6}$/.test(raw)) return true;
  const code = raw.replace(/[\s-]/g, "").toLowerCase().replace(/o/g, "0").replace(/[il]/g, "1");
  return raw.length <= 16 && /^[0-9a-hjkmnp-tv-z]{10}$/.test(code);
}

export async function setup2FA(): Promise<TwoFactorSetup> {
  const response = await authenticatedFetch("/auth/2fa/setup", { method: "POST" });
  return readJson(response, "Couldn't start 2FA setup. Try again.");
}

/** The answer carries the recovery codes: the one time they are ever sent. */
export async function enable2FA(currentPassword: string, code: string): Promise<Message & RecoveryCodes> {
  const response = await send("/auth/2fa/enable", "POST", { current_password: currentPassword, code });
  return readJson(response, "Couldn't turn on 2FA. Try again.");
}

export async function disable2FA(currentPassword: string, code: string): Promise<Message> {
  const response = await send("/auth/2fa/disable", "POST", { current_password: currentPassword, code });
  return readJson(response, "Couldn't turn off 2FA. Try again.");
}

/** The old set stops working. Takes an authenticator code, never a recovery code. */
export async function regenerateRecoveryCodes(currentPassword: string, code: string): Promise<RecoveryCodes> {
  const response = await send("/auth/2fa/recovery-codes", "POST", { current_password: currentPassword, code });
  return readJson(response, "Couldn't make new recovery codes. Try again.");
}

// --- Devices --------------------------------------------------------------------

export async function fetchActiveSessions(): Promise<UserSession[]> {
  const response = await authenticatedFetch("/auth/sessions");
  return readJson(response, "Couldn't load your devices. Try again.");
}

export async function revokeOtherSessions(): Promise<Message> {
  const response = await authenticatedFetch("/auth/sessions/revoke-others", { method: "POST" });
  return readJson(response, "Couldn't sign out your other devices. Try again.");
}

export async function revokeSession(sessionId: string): Promise<Message> {
  const response = await authenticatedFetch(`/auth/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  return readJson(response, "Couldn't sign out that device. Try again.");
}
