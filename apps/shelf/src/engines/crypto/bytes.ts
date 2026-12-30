/** Bytes, and the text forms they are written in. */

export const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // In parts: a call takes a limited number of arguments.
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export const toBase64Url = (bytes: Uint8Array): string =>
  toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** Either Base64 alphabet, with or without its padding. Throws a sentence that says what is wrong. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.replace(/\s+/g, "").replace(/=+$/, "");
  const stray = /[^A-Za-z0-9+/_-]/.exec(clean);
  if (stray) throw new Error(`“${stray[0]}” is not a Base64 character.`);
  if (clean.length % 4 === 1) throw new Error("One character too many, or some are missing.");
  const binary = atob(clean.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Hex pairs, with whatever people put between them: spaces, colons, commas, `0x` or `\x`. */
export function fromHex(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.replace(/(?:0x|\\x)(?=[0-9a-f]{2})/gi, "").replace(/[\s:,]+/g, "");
  const stray = /[^0-9a-f]/i.exec(clean);
  if (stray) throw new Error(`“${stray[0]}” is not a hex digit.`);
  if (clean.length % 2) throw new Error("Hex comes in pairs, and this has an odd number of digits.");
  return Uint8Array.from({ length: clean.length / 2 }, (_, i) => parseInt(clean.slice(i * 2, i * 2 + 2), 16));
}

export function fromBinary(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.replace(/\s+/g, "");
  const stray = /[^01]/.exec(clean);
  if (stray) throw new Error(`“${stray[0]}” is not a 0 or a 1.`);
  if (clean.length % 8) throw new Error("Bytes are eight bits long, and this does not divide into eights.");
  return Uint8Array.from({ length: clean.length / 8 }, (_, i) => parseInt(clean.slice(i * 8, i * 8 + 8), 2));
}

/** Bytes as text. Bytes that are not UTF-8 are a picture or a key, and showing marks for them would mislead. */
export function toText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      `It decodes to ${bytes.length === 1 ? "1 byte that is" : `${bytes.length} bytes that are`} not text.`,
    );
  }
}
