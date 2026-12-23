/** The visit cut into equal slices of time, one bar each. */
import { FAMILY_IDS, familyOf, type Family, timeOf, type VisitEvent } from "./events";

export const BAR_COUNT = 48;
/** A visit that has only just begun would otherwise be one bar, a long time ago. */
const MIN_SPAN_MS = 5 * 60_000;
/** What a full bar stands for at the least, so that a few events look like a few. */
const MIN_PEAK = 3;

export interface Span {
  from: number;
  to: number;
}

export type Bar = Record<Family, number> & { total: number };

/** From the first event to now. The summary counts events that are not in the list. */
export function spanOf(events: readonly VisitEvent[], firstEventAt: string | null | undefined, now: number): Span {
  const oldest = events.at(-1);
  const times = [firstEventAt ? Date.parse(firstEventAt) : NaN, oldest ? timeOf(oldest) : NaN].filter(Number.isFinite);
  return { from: Math.min(...times, now - MIN_SPAN_MS), to: now };
}

const widthOf = ({ from, to }: Span): number => (to - from) / BAR_COUNT;

export const isWithin = (time: number, { from, to }: Span): boolean => time >= from && time <= to;

/** The last instant belongs to the last bar, not to one after it. */
export const barAt = (time: number, span: Span): number =>
  Math.min(BAR_COUNT - 1, Math.max(0, Math.floor((time - span.from) / widthOf(span))));

/** The time that one bar covers. */
export function sliceOf(bar: number, span: Span): Span {
  const from = span.from + bar * widthOf(span);
  return { from, to: from + widthOf(span) };
}

export function barsOf(events: readonly VisitEvent[], span: Span): Bar[] {
  const bars = Array.from({ length: BAR_COUNT }, (): Bar => ({ nav: 0, tap: 0, pref: 0, reach: 0, sys: 0, total: 0 }));
  for (const event of events) {
    const bar = isWithin(timeOf(event), span) && bars[barAt(timeOf(event), span)];
    if (!bar) continue;
    bar[familyOf(event)] += 1;
    bar.total += 1;
  }
  return bars;
}

/** The coloured parts of each bar from the bottom up, and their share of the height in percent. */
export function heightsOf(bars: readonly Bar[]): { family: Family; percent: number }[][] {
  const peak = Math.max(MIN_PEAK, ...bars.map(({ total }) => total));
  return bars.map((bar) =>
    FAMILY_IDS.filter((family) => bar[family]).map((family) => ({ family, percent: (bar[family] / peak) * 100 })),
  );
}
