/** What a pasted text looks like. Only a suggestion is ever made of it: nothing switches by itself. */
import { fromBase64, fromHex, toText } from "./bytes.ts";
import { normalizeDigest } from "./digests.ts";
import { decodeJwt } from "./jwt.ts";
import { momentOf } from "./time.ts";

export type Recognised = "jwt" | "time" | "digest" | "hex" | "base64" | "url";

const readsAsText = (read: () => Uint8Array): boolean => {
  try {
    // Control characters mean it only happened to decode.
    // eslint-disable-next-line no-control-regex
    return !/[\u0000-\u0008\u000e-\u001f]/.test(toText(read()));
  } catch {
    return false;
  }
};

export function recognise(input: string, now = Date.now()): Recognised | null {
  const text = input.trim();
  if (text.length < 8 || text.length > 100_000) return null;
  if (/^(bearer\s+)?ey[\w-]+\.[\w-]+\./i.test(text) && decodeJwt(text, now).valid) return "jwt";
  if (/^\d{10}$|^\d{13}$/.test(text)) {
    // A Unix time from this century, not any long number.
    const { seconds } = momentOf(text.length === 13 ? Number(text) : Number(text) * 1000, now);
    if (seconds > 946_684_800) return "time";
  }
  if (/^(?:sha-?\d+[=:-])?[0-9a-f]+$/i.test(text) && normalizeDigest(text)) return "digest";
  if (/^(?:(?:0x|\\x)?[0-9a-f]{2}[\s:,]*)+$/i.test(text) && readsAsText(() => fromHex(text))) return "hex";
  if (/%[0-9a-f]{2}/i.test(text) && !/\s/.test(text)) return "url";
  const isBase64 = /^(?:data:[^,]*;base64,)?[A-Za-z0-9+/_-]{8,}={0,2}$/.test(text);
  // A plain word is Base64 by its letters. Its length, or an odd character in it, has to agree.
  if (
    isBase64 &&
    (text.length % 4 === 0 || /[=_-]/.test(text)) &&
    readsAsText(() => fromBase64(text.replace(/^data:[^,]*,/, "")))
  ) {
    return "base64";
  }
  return null;
}
