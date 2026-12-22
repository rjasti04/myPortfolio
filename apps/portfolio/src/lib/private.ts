/**
 * What the owner's statistics may hold of an address. A query string or the
 * fragment of a mailed link can carry a token that signs its reader in.
 */

/** The page's hash, unless it is a mailed link's. Every other hash names a section. */
export function pageHash(): string {
  const { hash } = window.location;
  return /^#\w+_token=/.test(hash) ? "" : hash;
}

export const pagePath = (): string => window.location.pathname + pageHash();

/** Cuts every address in a text off at its query string or fragment. */
export const withoutQueries = (text: string): string => text.replace(/(https?:\/\/[^\s?#)]*)[?#][^\s)]*/g, "$1");
