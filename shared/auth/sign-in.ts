/**
 * What follows each answer while somebody signs in, for the apps that have a sign-in page of
 * their own. The apps draw the steps; when a step is over is decided once, here, because the
 * token between the password and the code is good for one try.
 */
import { apiReady } from "../api-client/base.ts";
import { ApiError, errorMessageFor } from "../api-client/errors.ts";
import type { SignInResult } from "../types/auth.ts";
import { isTwoFactorCode, loginUser, verify2FA } from "./account.ts";
import { announceAuthChange } from "./tokens.ts";

/**
 * Opens "Reset your password" on the main site (`frontend/js/auth-loader.js`). Nobody's email
 * goes with it: an address ends up in the history.
 */
export const FORGOT_PASSWORD_HREF = "/#forgot-password";

export type SignInAnswer =
  /** The session is stored, and the page has been told. */
  | { is: "in" }
  /** The password was right, and a code is asked for. The token goes with it. */
  | { is: "code"; token: string }
  /** `isOver`: the token is spent, so the next try starts at the password. */
  | { is: "refused"; message: string; isOver: boolean };

const FALLBACK = "Couldn't sign you in. Try again.";
const refused = (message: string, isOver = false): SignInAnswer => ({ is: "refused", message, isOver });

function next(result: SignInResult): SignInAnswer {
  if (result.requires_2fa && result.pre_auth_token) return { is: "code", token: result.pre_auth_token };
  // What `account.ts` would not have stored is not a session.
  if (result.requires_2fa || !result.access_token || !result.refresh_token) return refused(FALLBACK, true);
  announceAuthChange();
  return { is: "in" };
}

export async function signIn(name: string, password: string): Promise<SignInAnswer> {
  if (!name.trim() || !password) return refused("Enter your email or username and password.");
  try {
    await apiReady();
    return next(await loginUser(name, password));
  } catch (error) {
    return refused(errorMessageFor(error, FALLBACK));
  }
}

export async function confirmSignIn(token: string, code: string): Promise<SignInAnswer> {
  if (!isTwoFactorCode(code)) {
    return refused("Enter a 6-digit authenticator code or 10-character recovery code.");
  }
  try {
    return next(await verify2FA(token, code.trim()));
  } catch (error) {
    const message = errorMessageFor(error, FALLBACK);
    // A refusal has spent the token. Too many requests, a server in trouble or no answer has not.
    const isOver = error instanceof ApiError && error.status < 500 && error.status !== 429;
    if (!isOver) return refused(message);
    const saysWhatToDo = /\bagain\b/i.test(message);
    return refused(saysWhatToDo ? message : `${message.replace(/\.$/, "")}. Enter your password again.`, true);
  }
}
