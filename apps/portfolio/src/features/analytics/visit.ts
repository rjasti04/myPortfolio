/**
 * This visit, as the server knows it: an id, and the token that proves it is
 * ours. sessionStorage keeps them, so a reload continues the visit and another
 * tab is another one. The live pages use the same keys.
 */
import { apiUrl } from "@shared/api-client/base.ts";
import { readStorage, writeStorage } from "@/lib/storage";

const ID_KEY = "rj_session_id";
const TOKEN_KEY = "rj_session_token";
const STARTED_KEY = "rj_session_started_at";

export interface Visit {
  id: string;
  token: string;
  /** By this browser's clock. Null for a visit that an older page began. */
  startedAt: number | null;
}

let visit: Visit | null = null;

export function currentVisit(): Visit | null {
  if (visit) return visit;
  const id = readStorage(ID_KEY, "session");
  const token = readStorage(TOKEN_KEY, "session");
  // One without its token is refused everywhere, so a new visit begins instead.
  if (id && token) visit = { id, token, startedAt: Number(readStorage(STARTED_KEY, "session")) || null };
  return visit;
}

export function keepVisit(next: Visit | null): void {
  visit = next;
  writeStorage(ID_KEY, next && next.id, "session");
  writeStorage(TOKEN_KEY, next && next.token, "session");
  writeStorage(STARTED_KEY, next && String(next.startedAt), "session");
}

/** Sends JSON to an API path as this visit. */
export function visitFetch(path: string, init: RequestInit): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = currentVisit()?.token;
  if (token) headers["X-Session-Token"] = token;
  return fetch(apiUrl(path), { ...init, headers });
}

/** Names the visit to an API path that takes requests from anywhere. */
export function visitHeaders(): Record<string, string> {
  const current = currentVisit();
  return current ? { "X-Session-ID": current.id, "X-Session-Token": current.token } : {};
}
