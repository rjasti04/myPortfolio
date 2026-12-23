import { apiReady } from "@shared/api-client/base.ts";
import { errorMessageFor } from "@shared/api-client/errors.ts";
import { verifyEmail, verifyMagicLink } from "@shared/auth/account.ts";
import { getAccessToken, readTokenClaim } from "@shared/auth/tokens.ts";
import { confirmAction } from "@/app/confirm";
import { showToast } from "@/app/toasts";
import { finishSignIn } from "./user";
import { isOnShow, showPanel, updatePanel } from "./view";

const KINDS = ["reset_token", "verify_token", "magic_token"] as const;
type Tokens = Partial<Record<(typeof KINDS)[number], string>>;

declare global {
  interface Window {
    /** Set by the inline script in index.html, which takes the token out of the address before anything can record it. */
    __rjAuthLink?: { kind: (typeof KINDS)[number]; token: string };
  }
}

/** The token of the mailed link this page was opened from, once. Older links carry it in the query string. */
function takeTokens(): Tokens {
  const tokens: Tokens = {};
  const link = window.__rjAuthLink;
  delete window.__rjAuthLink;
  if (link) tokens[link.kind] = link.token;

  const query = new URLSearchParams(window.location.search);
  if (KINDS.some((kind) => query.has(kind))) {
    for (const kind of KINDS) tokens[kind] ??= query.get(kind) ?? undefined;
    // It must not stay in the history, or go along when the address is shared.
    window.history.replaceState(null, "", window.location.pathname);
  }
  return tokens;
}

export function openMailedLink(): void {
  const { reset_token: reset, verify_token: verify, magic_token: magic } = takeTokens();
  if (reset) showPanel("reset-password", { token: reset });
  if (verify) void confirmAddress(verify);
  if (magic) void signInByLink(magic);
}

async function confirmAddress(token: string): Promise<void> {
  try {
    await apiReady();
    const { message } = await verifyEmail(token);
    showToast(message || "Email address confirmed.", "success");
    showPanel("login");
  } catch (error) {
    const fallback = "Couldn't confirm that email address. Request a new confirmation link.";
    showPanel("login", { error: errorMessageFor(error, fallback) });
  }
}

/**
 * Anyone can mail a link to their own account, or put one on a page. Opening it
 * must not sign this browser in there, in place of the visitor's own session, so
 * nothing is sent until the visitor agrees. The name in the question comes from
 * the token and is not verified: it is a label, and is shown as text.
 */
async function signInByLink(token: string): Promise<void> {
  const account = readTokenClaim(token, "hint") ?? "the account it was sent for";
  const replaces = getAccessToken() ? " You're already signed in here, and continuing replaces that session." : "";
  const agreed = await confirmAction({
    title: "Finish signing in?",
    body: `This link signs this browser in as ${account}.${replaces} If you didn't ask for it, choose Not now.`,
    confirmLabel: "Sign in",
    cancelLabel: "Not now",
    isDestructive: false,
  });
  if (!agreed) return;

  const visit = showPanel("login");
  try {
    await apiReady();
    const result = await verifyMagicLink(token);
    if (!result.requires_2fa) finishSignIn();
    else if (isOnShow(visit)) showPanel("2fa-verify", { token: result.pre_auth_token ?? "" });
  } catch (error) {
    updatePanel(visit, { error: errorMessageFor(error, "This sign-in link didn't work. Request a new one.") });
  }
}
