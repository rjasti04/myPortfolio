import { apiReady } from "@shared/api-client/base.ts";
import { authenticatedFetch, isRejectedResponse } from "@shared/auth/session.ts";
import { announceAuthChange, AUTH_CHANGED, clearTokens, getAccessToken, getTokenSubject } from "@shared/auth/tokens.ts";
import type { User } from "@shared/types/auth.ts";
import { showToast } from "@/app/toasts";
import { readStorage, writeStorage } from "@/lib/storage";
import { createStore } from "@/lib/store";
import { accountView, closeDialog, emptyForms, type PanelName, showPanel } from "./view";

const user = createStore<User | null>(null);

export const useUser = user.useValue;

let latest = 0;

/** Asks the server who is signed in. Until it answers, the page keeps what it knew. */
async function loadUser(): Promise<void> {
  const request = ++latest;
  let found: User | null = null;
  try {
    if (getAccessToken()) {
      const account = getTokenSubject();
      await apiReady();
      const response = await authenticatedFetch("/auth/me");
      if (response.ok) found = (await response.json()) as User;
      if (request !== latest) return;
      // Another tab signed out, or somebody else in: the answer is not about who is here now.
      if (getTokenSubject() !== account) return loadUser();
      // Only a refusal ends the session. A busy server or a lost connection says
      // nothing about it, so the tokens stay for the next load of the page.
      if (isRejectedResponse(response)) clearTokens();
    }
  } catch (error) {
    console.error("Failed to fetch user profile", error);
  }
  if (request !== latest) return;
  const wasSignedIn = user.get() !== null;
  user.set(found);
  if (wasSignedIn && !getAccessToken()) leaveAccount();
  if (found && !found.username) suggestUsername();
}

const ACCOUNT_PANELS: readonly PanelName[] = [
  "change-password",
  "2fa-setup",
  "2fa-manage",
  "sessions",
  "delete-account",
  "username",
];

/** The session is over: signed out here, or refused by the server while a panel was open. */
function leaveAccount(): void {
  emptyForms();
  const { isOpen, panel, state } = accountView();
  // Recovery codes still work, and are shown only once.
  if (!isOpen || state.recoveryCodes || !ACCOUNT_PANELS.includes(panel)) return;
  showPanel("login", { error: "Your session has ended. Sign in again." });
}

const SUGGESTED_KEY = "username_nudge_shown";

function suggestUsername(): void {
  if (readStorage(SUGGESTED_KEY, "session")) return;
  writeStorage(SUGGESTED_KEY, "1", "session");
  showToast("Add a username in your account menu to sign in faster.");
}

export function watchUser(): () => void {
  void loadUser();
  window.addEventListener(AUTH_CHANGED, loadUser);
  return () => window.removeEventListener(AUTH_CHANGED, loadUser);
}

/** What follows a sign-in, however it was done. */
export function finishSignIn(): void {
  emptyForms();
  closeDialog();
  announceAuthChange();
}
