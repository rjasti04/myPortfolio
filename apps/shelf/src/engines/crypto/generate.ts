/** Ids, tokens and passwords. Everything random comes from `crypto.getRandomValues`. */
import { toBase64Url, toHex } from "./bytes.ts";

export type Kind = "uuidv7" | "uuidv4" | "hex" | "base64url" | "password";

export const KINDS: readonly { id: Kind; label: string; note: string }[] = [
  { id: "uuidv7", label: "UUID v7", note: "Starts with the time, so a list of them sorts by when each was made." },
  { id: "uuidv4", label: "UUID v4", note: "Random, with nothing in it about when it was made." },
  { id: "hex", label: "Hex token", note: "Each character carries 4 bits." },
  { id: "base64url", label: "Base64URL token", note: "Each character carries 6 bits. Safe in an address." },
  { id: "password", label: "Password", note: "At least one character from each set you keep." },
];

export const BATCHES = [1, 5, 10, 25] as const;
export const LENGTH = { min: 6, max: 128, start: 32 } as const;

export type CharSet = "upper" | "lower" | "digits" | "symbols";

export const CHAR_SETS: Record<CharSet, { label: string; characters: string }> = {
  upper: { label: "A–Z", characters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
  lower: { label: "a–z", characters: "abcdefghijklmnopqrstuvwxyz" },
  digits: { label: "0–9", characters: "0123456789" },
  symbols: { label: "!@#$", characters: "!@#$%^&*()-_=+[]{}|;:,.<>?" },
};

const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));

/** An index below `size`, each as likely: a draw from the uneven end is thrown away. */
function randomIndex(size: number): number {
  const limit = Math.floor(0x1_0000_0000 / size) * size;
  const draw = new Uint32Array(1);
  do crypto.getRandomValues(draw);
  while (draw[0]! >= limit);
  return draw[0]! % size;
}

const pick = (characters: string) => characters[randomIndex(characters.length)]!;

/** The version and the variant go where RFC 9562 puts them. */
function asUuid(bytes: Uint8Array, version: number): string {
  bytes[6] = (bytes[6]! & 0x0f) | (version << 4);
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = toHex(bytes);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export const uuidV4 = (): string => asUuid(randomBytes(16), 4);

export function uuidV7(now = Date.now()): string {
  const bytes = randomBytes(16);
  for (let i = 0; i < 6; i += 1) bytes[i] = Math.floor(now / 256 ** (5 - i)) & 0xff;
  return asUuid(bytes, 7);
}

/** The time in a UUID v7, or null for any other text. */
export function timeOfUuidV7(uuid: string): number | null {
  const parts = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(uuid);
  return parts ? parseInt(parts[1]! + parts[2]!, 16) : null;
}

/** With no set kept, it falls back to lower case and digits rather than to nothing. */
export function password(length: number, sets: readonly CharSet[]): string {
  const pools = (sets.length ? sets : (["lower", "digits"] as const)).map((set) => CHAR_SETS[set].characters);
  const all = pools.join("");
  const characters = [
    ...pools.map(pick),
    ...Array.from({ length: Math.max(0, length - pools.length) }, () => pick(all)),
  ];
  // Shuffled, or the first characters would always come from the sets in order.
  for (let i = characters.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    [characters[i], characters[j]] = [characters[j]!, characters[i]!];
  }
  return characters.slice(0, length).join("");
}

export interface GenerateOptions {
  kind: Kind;
  count: number;
  length: number;
  sets: readonly CharSet[];
}

export function generate({ kind, count, length, sets }: GenerateOptions): string[] {
  const one: Record<Kind, () => string> = {
    uuidv7: () => uuidV7(),
    uuidv4: uuidV4,
    hex: () => toHex(randomBytes(Math.ceil(length / 2))).slice(0, length),
    base64url: () => toBase64Url(randomBytes(Math.ceil((length * 3) / 4))).slice(0, length),
    password: () => password(length, sets),
  };
  const values = Array.from({ length: count }, one[kind]);
  // Several made in one millisecond differ only in their random part, so they are put in order.
  return kind === "uuidv7" ? values.sort() : values;
}

/** How many bits of chance are in one value. */
export function entropyBits({ kind, length, sets }: Omit<GenerateOptions, "count">): number {
  if (kind === "uuidv7") return 74;
  if (kind === "uuidv4") return 122;
  if (kind === "hex") return length * 4;
  if (kind === "base64url") return length * 6;
  const size = (sets.length ? sets : (["lower", "digits"] as const)).reduce(
    (sum, set) => sum + CHAR_SETS[set].characters.length,
    0,
  );
  return Math.floor(length * Math.log2(size));
}
