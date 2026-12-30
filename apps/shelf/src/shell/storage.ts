/** What an app keeps in this browser. Storage can be blocked or full, and the page works without it. */

export function readStored(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** False when it could not be kept. The page keeps working; it only starts afresh next time. */
export function writeStored(key: string, value: Record<string, unknown>): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** A stored value when it is text, and nothing when it is anything else. */
export const textOr = <T extends string | undefined>(value: unknown, fallback: T): string | T =>
  typeof value === "string" ? value : fallback;

/** A text kept as it is, under a name of its own. */
export function readText(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/** Keeps a text, or with an empty one takes away what was kept. False when it could not be. */
export function writeText(key: string, text: string): boolean {
  try {
    if (text) window.localStorage.setItem(key, text);
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
