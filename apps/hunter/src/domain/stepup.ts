/**
 * The step-up's words, as the old page had them (ported from `frontend/js/hunter/hunter-stepup.js` and
 * the callers of its `withStepUp()`).
 */

export const TITLE = "Confirm it is you";

export const intro = (needsCode: boolean): string =>
  needsCode
    ? "Enter your account password and the 6-digit code from your authenticator app."
    : "Enter your account password to continue.";

export const PASSWORD_MAX = 256;
export const CODE_PATTERN = /^\d{6}$/;

/** What is missing before anything is sent, or null. */
export function missing(password: string, code: string | null): "password" | "code" | null {
  if (!password) return "password";
  if (code !== null && !CODE_PATTERN.test(code.trim())) return "code";
  return null;
}

export const MISSING = { password: "Enter your password.", code: "Enter the 6-digit code." } as const;

export const SESSION_ENDED = "Your session has ended. Log in again, then try once more.";

/**
 * Why the server did not confirm it. A wrong password, a wrong code and a lock all come
 * back as 400, never 401, which would read as a dead session. The old page said the same
 * of each, so that the form gives nothing away.
 */
export function refusal(status: number, code: string | null, message: string): string {
  if (code === "totp_required_for_step_up") {
    return "Two-factor authentication (2FA) is required. Please enable 2FA in Account Settings.";
  }
  // The session the grant would go on is gone or expired: no password helps.
  if (code === "step_up_required") return SESSION_ENDED;
  if (status === 400 || status === 401 || status === 403) return "That password or code was not accepted.";
  return message;
}

/** What a caller says when the confirmation was cancelled, so nothing was done. */
export const NOT_SAVED = "Nothing was saved: the confirmation was cancelled.";
export const NOT_CHANGED = "Nothing changed: the confirmation was cancelled.";
