/**
 * For a test carried over from the page this app replaced. Those were plain JavaScript and
 * read a result without asking first whether it is there; the assertion would fail if not.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = (...args: any[]) => any;
export const loose = (engine: Loose): Loose => engine;
