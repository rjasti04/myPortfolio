/** Browser storage throws where a visitor has blocked site data. These treat it as empty instead. */

type Area = "local" | "session";

const storage = (area: Area) => (area === "local" ? window.localStorage : window.sessionStorage);

export function readStorage(key: string, area: Area = "local"): string | null {
  try {
    return storage(area).getItem(key);
  } catch {
    return null;
  }
}

/** Null removes the key. False when nothing was stored. */
export function writeStorage(key: string, value: string | null, area: Area = "local"): boolean {
  try {
    if (value === null) storage(area).removeItem(key);
    else storage(area).setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
