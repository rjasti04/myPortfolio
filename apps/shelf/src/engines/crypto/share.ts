/**
 * The settings that travel in a `/crypto` link: `?format=&gen=&batch=&len=#tab`.
 *
 * Nothing typed is ever among them, neither the text nor a key nor a token. A link
 * is pasted into chats and tickets. Every value here is one of a closed set, and
 * one that the page does not offer is dropped.
 */
import { FORMATS, type FormatId } from "./formats.ts";
import { BATCHES, KINDS, LENGTH, type Kind } from "./generate.ts";

export interface ShareSettings {
  format: FormatId;
  kind: Kind;
  count: number;
  length: number;
}

export const SHARE_DEFAULTS: ShareSettings = { format: "base64", kind: "uuidv7", count: 1, length: LENGTH.start };

export function readShare(search: string): Partial<ShareSettings> {
  const params = new URLSearchParams(search);
  const count = Number(params.get("batch"));
  const length = Number(params.get("len"));
  const format = FORMATS.find(({ id }) => id === params.get("format"))?.id;
  const kind = KINDS.find(({ id }) => id === params.get("gen"))?.id;
  return {
    ...(format && { format }),
    ...(kind && { kind }),
    ...((BATCHES as readonly number[]).includes(count) && { count }),
    ...(Number.isInteger(length) && length >= LENGTH.min && length <= LENGTH.max && { length }),
  };
}

/** The first format is left out: a link that names one has its row pointed out. */
export function shareSearch({ format, kind, count, length }: ShareSettings): string {
  const params = new URLSearchParams({
    ...(format !== SHARE_DEFAULTS.format && { format }),
    gen: kind,
    batch: String(count),
    len: String(length),
  });
  return `?${params}`;
}
