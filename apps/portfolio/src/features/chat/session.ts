/** Who is chatting. Where storage is blocked nobody is signed in, and the chat still works. */
import { apiUrl } from "@shared/api-client/base.ts";
import { type AuthenticatedInit, authenticatedFetch } from "@shared/auth/session.ts";
import { ACCESS_TOKEN_KEY, AUTH_CHANGED, readTokenClaim } from "@shared/auth/tokens.ts";
import { useSyncExternalStore } from "react";
import { readStorage } from "@/lib/storage";

export const isSignedIn = (): boolean => Boolean(readStorage(ACCESS_TOKEN_KEY));

/** The account's id. It says whose a stored chat is, and authorises nothing. */
export const accountId = (): string | null => readTokenClaim(readStorage(ACCESS_TOKEN_KEY), "sub");

function onAuthChange(listener: () => void): () => void {
  window.addEventListener(AUTH_CHANGED, listener);
  return () => window.removeEventListener(AUTH_CHANGED, listener);
}

export const useIsSignedIn = (): boolean => useSyncExternalStore(onAuthChange, isSignedIn, () => false);

/** Asks the API, as the visitor's account if there is one. */
export const ask = (path: string, init?: AuthenticatedInit): Promise<Response> =>
  isSignedIn() ? authenticatedFetch(path, init) : fetch(apiUrl(path), init);
