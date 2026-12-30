/** Unix time and dates, both ways. */

export interface Moment {
  ms: number;
  seconds: number;
  iso: string;
  utc: string;
  local: string;
  relative: string;
}

export type TimeReading =
  | ({ valid: true; readAs: "seconds" | "milliseconds" | "date" } & Moment)
  | { valid: false; error: string };

export function momentOf(ms: number, now = Date.now()): Moment {
  const date = new Date(ms);
  return {
    ms,
    seconds: Math.floor(ms / 1000),
    iso: date.toISOString(),
    utc: date.toUTCString(),
    local: date.toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" }),
    relative: relativeTime(ms, now),
  };
}

/** A number is a Unix time; anything else is a date. */
export function readTime(input: string, now = Date.now()): TimeReading {
  const text = input.trim();
  if (!text) return { valid: false, error: "Type a Unix time or a date." };
  if (/^[+-]?\d+(\.\d+)?$/.test(text)) {
    const number = Number(text);
    // Below this it is seconds: read as milliseconds it would be before March 1973.
    const isSeconds = Math.abs(number) < 1e11;
    const ms = Math.round(isSeconds ? number * 1000 : number);
    if (Number.isNaN(new Date(ms).getTime())) return { valid: false, error: "That is past the last date there is." };
    return { valid: true, readAs: isSeconds ? "seconds" : "milliseconds", ...momentOf(ms, now) };
  }
  const ms = new Date(text).getTime();
  if (Number.isNaN(ms)) return { valid: false, error: "Not a date this browser can read. Try 2026-09-10T12:00:00Z." };
  return { valid: true, readAs: "date", ...momentOf(ms, now) };
}

const UNITS: readonly [string, number][] = [
  ["year", 31536000],
  ["month", 2592000],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

export function relativeTime(ms: number, now = Date.now()): string {
  const seconds = Math.round((ms - now) / 1000);
  const distance = Math.abs(seconds);
  if (distance < 5) return "just now";
  const [name, size] = UNITS.find(([, unit]) => distance >= unit)!;
  const count = Math.floor(distance / size);
  const amount = `${count} ${name}${count === 1 ? "" : "s"}`;
  return seconds < 0 ? `${amount} ago` : `in ${amount}`;
}
