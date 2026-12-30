/** What an app keeps in this browser. Storage can be blocked or full, and the page works without it. */

export function readStored(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function writeStored(key: string, value: Record<string, unknown>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The page keeps working; it only starts afresh next time.
  }
}

/** A stored value when it is text, and nothing when it is anything else. */
export const textOr = <T extends string | undefined>(value: unknown, fallback: T): string | T =>
  typeof value === "string" ? value : fallback;
