/** The ways one text can be written, and read back. */
import { fromBase64, fromBinary, fromHex, toBase64, toBase64Url, toHex, toText, utf8 } from "./bytes.ts";

export type FormatId = "base64" | "base64url" | "hex" | "url" | "html" | "binary";

export interface Format {
  id: FormatId;
  label: string;
  encode: (text: string, options?: EncodeOptions) => string;
  /** Throws a sentence that says why the text cannot be read this way. */
  decode: (text: string) => string;
}

export interface EncodeOptions {
  /** A space between bytes, where the format has bytes to space out. */
  isSpaced?: boolean;
  isUppercase?: boolean;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&nbsp;": " ",
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);

function unescapeHtml(text: string): string {
  return text.replace(/&(?:[a-z]+|#\d+|#x[a-f0-9]+);/gi, (entity) => {
    const named = ENTITIES[entity];
    if (named) return named;
    if (entity[1] !== "#") return entity;
    const isHex = entity[2]?.toLowerCase() === "x";
    const code = parseInt(entity.slice(isHex ? 3 : 2, -1), isHex ? 16 : 10);
    // Past the last character Unicode has, it is not a character reference.
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function unescapeUrl(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    throw new Error("A % is not followed by two hex digits, or the bytes are not text.");
  }
}

function escapeUrl(text: string): string {
  try {
    return encodeURIComponent(text);
  } catch {
    // Half of an emoji, which a cut-off paste can leave.
    return encodeURIComponent(new TextDecoder().decode(utf8(text)));
  }
}

/** A `data:` address carries its Base64 after the comma. */
const withoutDataPrefix = (text: string) => text.trim().replace(/^data:[^,]*;base64,/i, "");

export function writeHex(bytes: Uint8Array, { isSpaced, isUppercase }: EncodeOptions = {}): string {
  const digits = isUppercase ? toHex(bytes).toUpperCase() : toHex(bytes);
  return isSpaced ? digits.replace(/..(?=.)/g, "$& ") : digits;
}

export const FORMATS: readonly Format[] = [
  {
    id: "base64",
    label: "Base64",
    encode: (text) => toBase64(utf8(text)),
    decode: (text) => toText(fromBase64(withoutDataPrefix(text))),
  },
  {
    id: "base64url",
    label: "Base64URL",
    encode: (text) => toBase64Url(utf8(text)),
    decode: (text) => toText(fromBase64(withoutDataPrefix(text))),
  },
  {
    id: "hex",
    label: "Hex",
    encode: (text, options) => writeHex(utf8(text), options),
    decode: (text) => toText(fromHex(text)),
  },
  { id: "url", label: "URL", encode: escapeUrl, decode: unescapeUrl },
  { id: "html", label: "HTML", encode: escapeHtml, decode: unescapeHtml },
  {
    id: "binary",
    label: "Binary",
    encode: (text) => Array.from(utf8(text), (byte) => byte.toString(2).padStart(8, "0")).join(" "),
    decode: (text) => toText(fromBinary(text)),
  },
];

export interface Reading {
  id: FormatId;
  label: string;
  /** The text it reads as, or null with the reason there is none. */
  text: string | null;
  reason: string;
}

/** The text read every way at once. Base64 and Base64URL are read alike, so they are one row. */
export function readAll(text: string): Reading[] {
  return FORMATS.filter(({ id }) => id !== "base64url").map(({ id, label, decode }) => {
    const name = id === "base64" ? "Base64 or Base64URL" : label;
    try {
      const read = decode(text);
      const isSame = read === text;
      const nothing = id === "url" ? "No % codes in it." : "No character references in it.";
      return { id, label: name, text: isSame ? null : read, reason: isSame ? nothing : "" };
    } catch (error) {
      return { id, label: name, text: null, reason: (error as Error).message };
    }
  });
}

export interface TextStats {
  characters: number;
  bytes: number;
  lines: number;
}

export const statsOf = (text: string): TextStats => ({
  characters: Array.from(text).length,
  bytes: utf8(text).length,
  lines: text ? text.split("\n").length : 0,
});
