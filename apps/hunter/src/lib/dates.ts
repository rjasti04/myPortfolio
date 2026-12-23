/** "3 Dec 2026", in the reader's own way of writing it, or null. */
export function dayOf(iso: string | null): string | null {
  const time = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(time)) return null;
  return new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
