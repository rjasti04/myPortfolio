/** Reads a JSON Web Token, and checks its signature when given the key. */
import { fromBase64, toBase64Url, toText, utf8 } from "./bytes.ts";
import { importHmacKey } from "./digests.ts";
import { relativeTime } from "./time.ts";

export interface Claim {
  key: string;
  label: string | null;
  value: string;
  relative: string | null;
}

export interface Token {
  valid: true;
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  /** What the signature is over: the first two parts as they were written. */
  signed: string;
  signature: string;
  alg: string;
  claims: Claim[];
  /** Null when the token does not say. */
  isExpired: boolean | null;
  /** Null when the token does not say. */
  isTooEarly: boolean | null;
}

export type JwtReading = Token | { valid: false; error: string };

const REGISTERED: Record<string, string> = {
  iss: "Issuer",
  sub: "Subject",
  aud: "Audience",
  exp: "Expires at",
  nbf: "Not valid before",
  iat: "Issued at",
  jti: "JWT ID",
};

/** These three are seconds. Read as milliseconds they would all fall in 1970. */
const TIMES = ["exp", "nbf", "iat"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parsePart = (part: string): unknown => JSON.parse(toText(fromBase64(part)));

/** A token that was cut off on its way here is ordinary, so what is wrong with it comes back as a sentence. */
export function decodeJwt(input: string, now = Date.now()): JwtReading {
  // `Authorization: Bearer …` is how it is often copied.
  const raw = input.trim().replace(/^(?:authorization:\s*)?bearer\s+/i, "");
  const fail = (error: string): JwtReading => ({ valid: false, error });
  if (!raw) return fail("Paste a token to read it.");

  const parts = raw.split(".");
  if (parts.length !== 3) return fail(`A JWT has three dot-separated parts; this has ${parts.length}.`);
  const [head, body, signature] = parts as [string, string, string];

  let header: unknown;
  let payload: unknown;
  try {
    header = parsePart(head);
  } catch {
    return fail("The header is not valid Base64URL-encoded JSON.");
  }
  try {
    payload = parsePart(body);
  } catch {
    return fail("The payload is not valid Base64URL-encoded JSON.");
  }
  if (!isRecord(header)) return fail("The header decoded, but it is not a JSON object.");
  if (!isRecord(payload)) return fail("The payload decoded, but it is not a JSON object.");

  return {
    valid: true,
    header,
    payload,
    signed: `${head}.${body}`,
    signature,
    alg: typeof header.alg === "string" ? header.alg : "",
    claims: describeClaims(payload, now),
    isExpired: typeof payload.exp === "number" ? payload.exp * 1000 <= now : null,
    isTooEarly: typeof payload.nbf === "number" ? payload.nbf * 1000 > now : null,
  };
}

export function describeClaims(payload: Record<string, unknown>, now = Date.now()): Claim[] {
  return Object.entries(payload).map(([key, value]) => {
    const label = Object.hasOwn(REGISTERED, key) ? REGISTERED[key]! : null;
    const ms = TIMES.includes(key) && typeof value === "number" ? value * 1000 : NaN;
    // A number past the last date there is stays a number.
    if (!Number.isNaN(new Date(ms).getTime())) {
      return { key, label, value: new Date(ms).toISOString(), relative: relativeTime(ms, now) };
    }
    return { key, label, value: typeof value === "string" ? value : JSON.stringify(value), relative: null };
  });
}

const HS: Record<string, string> = { HS256: "SHA-256", HS384: "SHA-384", HS512: "SHA-512" };

export type SignatureCheck =
  | { state: "waiting" }
  | { state: "match" }
  | { state: "different" }
  | { state: "unreadable key"; reason: string }
  | { state: "unsigned" }
  | { state: "unsupported"; alg: string };

/**
 * Whether the key made the signature. Only the HS algorithms, which use one
 * shared key for both; the token names which, and nothing else is tried.
 */
export async function checkSignature(token: Token, key: string, keyForm: "text" | "base64"): Promise<SignatureCheck> {
  if (token.alg.toLowerCase() === "none") return { state: "unsigned" };
  const hash = Object.hasOwn(HS, token.alg) ? HS[token.alg]! : null;
  if (!hash) return { state: "unsupported", alg: token.alg };
  if (!key) return { state: "waiting" };
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = keyForm === "base64" ? fromBase64(key) : utf8(key);
  } catch (error) {
    return { state: "unreadable key", reason: (error as Error).message };
  }
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = fromBase64(token.signature);
  } catch {
    return { state: "different" };
  }
  // Written any other way than the standard's, a strict reader would refuse it.
  if (toBase64Url(signature) !== token.signature) return { state: "different" };
  const secret = await importHmacKey(bytes, hash, "verify");
  const isMatch = await crypto.subtle.verify("HMAC", secret, signature, utf8(token.signed));
  return { state: isMatch ? "match" : "different" };
}
