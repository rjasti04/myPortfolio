import { apiReady, apiUrl } from "@shared/api-client/base.ts";
import { readStorage, writeStorage } from "@/lib/storage";
import { derivePalette, readColors, SITE_DEFAULT_KEY } from "./palette";

/** What to store for an answer of `GET /theme`. `undefined` when it is not one. */
function record(body: unknown): string | null | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  if ("theme" in body && body.theme === null) return null;
  const { mode, updated_at } = body as { mode?: unknown; updated_at?: unknown };
  const raw = readColors(body);
  if (!raw || (mode !== null && mode !== "light" && mode !== "dark")) return undefined;
  const { primary, secondary, accent } = raw;
  return JSON.stringify({
    mode,
    raw: { primary, secondary, accent },
    // The live admin and Hunter pages paint from this.
    palette: derivePalette({ primary, secondary, accent }),
    updated_at: typeof updated_at === "string" ? updated_at : null,
  });
}

/**
 * Asks for the owner's default theme and keeps it for the next visit, where it
 * is there before the first paint (ADR-033). True when it changed. A failure is
 * silent: the page then keeps the last one it knew.
 */
export async function loadSiteDefault(): Promise<boolean> {
  try {
    await apiReady();
    // The answer may be cached for five minutes, and be older than the owner's last change.
    const response = await fetch(apiUrl("/theme"), { cache: "no-cache" });
    const next = response.ok ? record(await response.json()) : undefined;
    if (next === undefined || next === readStorage(SITE_DEFAULT_KEY)) return false;
    return writeStorage(SITE_DEFAULT_KEY, next);
  } catch {
    return false;
  }
}
