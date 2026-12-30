/** SHA digests and HMAC, from the browser's own implementation. */
import { fromBase64, toHex, toBase64, utf8 } from "./bytes.ts";

export type Hash = "SHA-256" | "SHA-512" | "SHA-1";

/** SHA-1 is here because real systems still emit it. */
export const HASHES: readonly Hash[] = ["SHA-256", "SHA-512", "SHA-1"];

export interface Digest {
  hash: Hash;
  hex: string;
  base64: string;
}

const asDigest = (hash: Hash, buffer: ArrayBuffer): Digest => {
  const bytes = new Uint8Array(buffer);
  return { hash, hex: toHex(bytes), base64: toBase64(bytes) };
};

/** A text, as UTF-8, or a file's own bytes. */
export type Source = string | Uint8Array<ArrayBuffer>;

const bytesOf = (source: Source) => (typeof source === "string" ? utf8(source) : source);

export async function digest(source: Source, hash: Hash): Promise<Digest> {
  return asDigest(hash, await crypto.subtle.digest(hash, bytesOf(source)));
}

export const digestAll = (source: Source): Promise<Digest[]> => Promise.all(HASHES.map((hash) => digest(source, hash)));

/** A keyed digest. The key is read as UTF-8 text, which is what webhook secrets are. */
export async function hmac(source: Source, key: string, hash: Hash): Promise<Digest> {
  const secret = await importHmacKey(utf8(key), hash, "sign");
  return asDigest(hash, await crypto.subtle.sign("HMAC", secret, bytesOf(source)));
}

export const importHmacKey = (key: Uint8Array<ArrayBuffer>, hash: string, use: "sign" | "verify") =>
  // Some browsers refuse a key of no bytes. HMAC pads a short key with zeroes, so one zero is the same key.
  crypto.subtle.importKey("raw", key.length ? key : new Uint8Array(1), { name: "HMAC", hash }, false, [use]);

/** A pasted digest as plain hex, or null when it is not one: hex or Base64, `sha256=` in front or not. */
export function normalizeDigest(pasted: string): string | null {
  const text = pasted.trim().replace(/^sha-?(?:1|256|512)\s*[=:-]\s*/i, "");
  const hex = text.replace(/[\s:]+/g, "").toLowerCase();
  if (/^[0-9a-f]+$/.test(hex) && [40, 64, 128].includes(hex.length)) return hex;
  try {
    const bytes = fromBase64(text);
    return [20, 32, 64].includes(bytes.length) ? toHex(bytes) : null;
  } catch {
    return null;
  }
}

export type DigestMatch =
  | { state: "empty" }
  | { state: "waiting" }
  | { state: "unreadable" }
  | { state: "match"; name: string }
  | { state: "different"; names: string[] };

/** Which of the digests on the page a pasted one is. */
export function matchDigest(pasted: string, digests: readonly Digest[], keyed: Digest | null): DigestMatch {
  if (!pasted.trim()) return { state: "empty" };
  const hex = normalizeDigest(pasted);
  if (!hex) return { state: "unreadable" };
  if (!digests.length) return { state: "waiting" };
  const named = [
    ...digests.map((entry) => ({ name: entry.hash as string, hex: entry.hex })),
    ...(keyed ? [{ name: `HMAC with ${keyed.hash}`, hex: keyed.hex }] : []),
  ];
  const match = named.find((entry) => entry.hex === hex);
  if (match) return { state: "match", name: match.name };
  // Only the digests of this length could have been meant.
  return {
    state: "different",
    names: named.filter((entry) => entry.hex.length === hex.length).map(({ name }) => name),
  };
}
