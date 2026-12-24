/**
 * Numbers and times as the live page writes them, ported from `frontend/js/admin-ui.js`
 * (`formatNumber`, `formatPercent`, `formatDate`, the relative time of `timeCell`) and
 * `admin-overview.js` (`niceCeiling`).
 */

// Made once: a formatter is costly to build, and a table formats every cell. The reader's
// locale, as `toLocaleString()` would take it.
const NUMBER = new Intl.NumberFormat();
const SHORT_TIME = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const SHORT_DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export const formatNumber = (value: unknown): string => NUMBER.format(Number(value || 0));

export const formatPercent = (ratio: unknown, digits = 1): string => `${(Number(ratio || 0) * 100).toFixed(digits)}%`;

/** "1 session", "2 sessions". */
export const plural = (count: number, noun: string): string =>
  `${formatNumber(count)} ${noun}${count === 1 ? "" : "s"}`;

/**
 * A time from the API. Its SQLite dev backend answers naive UTC: that is said here, or the
 * browser reads it as local time and every figure shifts by the reader's offset.
 */
export function toDate(value: unknown): Date | null {
  if (!value) return null;
  const text = String(value);
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `short` drops the year: for a lock's end or a grant's start, days away at most. */
export function formatDate(value: unknown, { time = true, short = false } = {}): string {
  const date = toDate(value);
  if (!date) return "—";
  if (short) return (time ? SHORT_TIME : SHORT_DAY).format(date);
  return (time ? DATE_TIME : DATE).format(date);
}

/** "5 min ago", and the date itself past a month. */
export function relativeTime(value: unknown, now = Date.now()): string {
  const date = toDate(value);
  if (!date) return "—";
  const seconds = Math.round((now - date.getTime()) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return formatDate(value, { time: false });
}

/** "Updated 9:41 AM", beside Refresh. */
export const updatedText = (at: number): string => (at ? `Updated ${CLOCK.format(new Date(at))}` : "");

/** A clean axis ceiling: 1, 2, 4, 6, 8 or 10 times a power of ten. */
export function niceCeiling(value: number): number {
  if (value <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 4, 6, 8, 10].find((candidate) => candidate * power >= value) ?? 10;
  return step * power;
}
