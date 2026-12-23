/** The time that a report covers. Days are UTC days, as the server counts them. */

/** From one day to another, both included, as "2026-01-31". */
export interface Range {
  start: string;
  end: string;
}

/** The last so many days, or two dates. */
export type Period = number | Range;

export const DAY_MS = 86_400_000;
/** The server refuses more. */
export const MAX_DAYS = 365;

export const timeOfDay = (day: string): number => Date.parse(`${day}T00:00:00Z`);
export const dayOf = (time: number): string => new Date(time).toISOString().slice(0, 10);
export const today = (): string => dayOf(Date.now());

export const isRange = (period: Period): period is Range => typeof period !== "number";

export const daysIn = (period: Period): number =>
  isRange(period) ? (timeOfDay(period.end) - timeOfDay(period.start)) / DAY_MS + 1 : period;

export const isSamePeriod = (one: Period | null, other: Period | null): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

export const dateLabel = (time: number, withYear = false): string =>
  new Date(time).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: withYear ? "numeric" : undefined,
    timeZone: "UTC",
  });

/** The years stand there only where they say something. */
export function rangeLabel({ start, end }: Range): string {
  const [from, to] = [timeOfDay(start), timeOfDay(end)];
  if (start === end) return dateLabel(from);
  const isOneYear = start.slice(0, 4) === end.slice(0, 4);
  const isThisYear = isOneYear && end.slice(0, 4) === today().slice(0, 4);
  return `${dateLabel(from, !isOneYear)} – ${dateLabel(to, !isThisYear)}`;
}
