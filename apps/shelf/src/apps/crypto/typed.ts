import type { Hash } from "@/engines/crypto/digests.ts";
import type { CharSet } from "@/engines/crypto/generate.ts";

export interface OpenFile {
  name: string;
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/**
 * What is typed or opened on the page. It is held here, so that it is still there
 * after a look at another view, and only here: keys, tokens and texts are never
 * stored and never go into a link (R11).
 */
export interface Typed {
  text: string;
  file: OpenFile | null;
  mode: "encode" | "decode";
  hmacKey: string;
  hmacHash: Hash;
  digest: string;
  token: string;
  tokenKey: string;
  tokenKeyForm: "text" | "base64";
  time: string;
  sets: CharSet[];
}

export const SAMPLE = "hello world";

export const NOTHING_TYPED: Typed = {
  text: SAMPLE,
  file: null,
  mode: "encode",
  hmacKey: "",
  hmacHash: "SHA-256",
  digest: "",
  token: "",
  tokenKey: "",
  tokenKeyForm: "text",
  time: "",
  sets: ["upper", "lower", "digits", "symbols"],
};

/** Changes what is typed: the new values, or a function of the old ones. */
export type SetTyped = (next: Partial<Typed>) => void;
