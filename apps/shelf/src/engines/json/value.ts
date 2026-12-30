/** What a JSON document can hold, and a safe way to build one. */

export type Json = null | boolean | number | string | Json[] | JsonObject;
export interface JsonObject {
  [key: string]: Json;
}

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasOwn(target: object, key: string | number): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/**
 * Give an object a member, whatever its name. `out["__proto__"] = value` would change the
 * object's prototype and lose the member, and a document may well hold that name.
 */
export function setOwn(out: JsonObject, key: string, value: Json): void {
  if (key === "__proto__") {
    Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true });
  } else {
    out[key] = value;
  }
}

/** The same value with every object's keys in order. An array's order means something, so it stays. */
export function sortKeys(value: Json): Json {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isObject(value)) return value;
  const out: JsonObject = {};
  for (const key of Object.keys(value).sort()) setOwn(out, key, sortKeys(value[key]!));
  return out;
}

/** Whether a value takes at most so many characters to write. A value can hold another one many times over. */
export function fitsIn(value: Json, limit: number): boolean {
  let left = limit;
  const goThrough = (value: Json): boolean => {
    if (typeof value === "string") left -= value.length + 3;
    else if (Array.isArray(value)) return (left -= 3) >= 0 && value.every(goThrough);
    else if (isObject(value)) {
      left -= 3;
      return Object.keys(value).every((key) => (left -= key.length + 3) >= 0 && goThrough(value[key]!));
    } else left -= String(value).length + 1;
    return left >= 0;
  };
  return goThrough(value);
}
