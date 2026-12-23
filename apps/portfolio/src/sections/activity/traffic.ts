/** The events of a period as the columns of a chart. */
import { DAY_MS, dateLabel, dayOf, daysIn, isRange, type Period, timeOfDay, today } from "./period";

/** A day, or the days from one to another. */
export interface Column {
  from: number;
  to: number;
  count: number;
}

/** Over more days than this a column is a week. A year of days would be thinner than a pixel on a phone. */
const MAX_DAILY = 90;
export const isWeekly = (period: Period): boolean => daysIn(period) > MAX_DAILY;

/**
 * Oldest first, with a column for every day. The server leaves out those without events.
 * Weeks are counted back from the last day, so that a short one is the oldest: at the
 * other end it would look as if the visitors had stopped coming.
 */
export function columnsOf(daily: readonly { day: string; count: number }[], period: Period): Column[] {
  const counts = new Map(daily.map(({ day, count }) => [String(day).slice(0, 10), count]));
  let last = timeOfDay(isRange(period) ? period.end : today());
  let first = isRange(period) ? timeOfDay(period.start) : last - (period - 1) * DAY_MS;
  // "The last 30 days" begin in the middle of a day. And the server's clock may be past midnight already.
  if (counts.has(dayOf(first - DAY_MS))) first -= DAY_MS;
  if (counts.has(dayOf(last + DAY_MS))) last += DAY_MS;

  const step = isWeekly(period) ? 7 * DAY_MS : DAY_MS;
  const columns: Column[] = [];
  for (let to = last; to >= first; to -= step) {
    const from = Math.max(first, to - step + DAY_MS);
    let count = 0;
    for (let day = from; day <= to; day += DAY_MS) count += counts.get(dayOf(day)) ?? 0;
    columns.unshift({ from, to, count });
  }
  return columns;
}

export const columnLabel = ({ from, to }: Column, withYear = false): string =>
  from === to ? dateLabel(from, withYear) : `${dateLabel(from)} – ${dateLabel(to, withYear)}`;

/** The top of the axis: a round number that is no less than `value`. */
export function ceilingOf(value: number): number {
  if (value <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 4, 6, 8].find((step) => step * power >= value) ?? 10) * power;
}
