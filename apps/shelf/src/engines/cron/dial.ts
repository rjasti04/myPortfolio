/** The geometry of the 24-hour dial. Midnight is at the top and the hours run clockwise, 15 degrees each. */
import type { CronFields } from "./cron.ts";

export const RING = { inner: 134, outer: 196 };

export const point = (radius: number, degrees: number): [number, number] => {
  const angle = (degrees * Math.PI) / 180;
  return [Number((radius * Math.sin(angle)).toFixed(1)), Number((-radius * Math.cos(angle)).toFixed(1))];
};

/** A ring segment between two angles. A whole turn has to be drawn as two halves. */
export function segment(inner: number, outer: number, from: number, to: number): string {
  if (to - from >= 360) return `${segment(inner, outer, 0, 180)} ${segment(inner, outer, 180, 359.99)}`;
  const large = to - from > 180 ? 1 : 0;
  const [a, b] = [point(outer, from).join(" "), point(outer, to).join(" ")];
  const [c, d] = [point(inner, to).join(" "), point(inner, from).join(" ")];
  return `M${a} A${outer} ${outer} 0 ${large} 1 ${b} L${c} A${inner} ${inner} 0 ${large} 0 ${d} Z`;
}

/** Hours in the order they are lit, joined into spans. 22, 23, 0 and 1 are one span over midnight. */
export function hourSpans(hours: readonly number[]): [number, number][] {
  const on = new Set(hours);
  if (on.size === 24) return [[0, 24]];
  return [...on]
    .filter((hour) => !on.has((hour + 23) % 24))
    .sort((a, b) => a - b)
    .map((start) => {
      let length = 1;
      while (on.has((start + length) % 24)) length += 1;
      return [start, start + length];
    });
}

/**
 * One tick for each run in the ring, as two paths: the first run of an hour is
 * longer. Past twelve an hour they would touch, and the ring alone says it.
 */
export function ticks({ hours, minutes }: Pick<CronFields, "hours" | "minutes">): { first: string; rest: string } {
  const at = (hour: number, minute: number, length: number) =>
    `M${point(RING.inner + 6, (hour + minute / 60) * 15 + 0.9).join(" ")}L${point(RING.inner + 6 + length, (hour + minute / 60) * 15 + 0.9).join(" ")}`;
  const isDense = minutes.length > 12;
  return {
    first: hours.map((hour) => at(hour, minutes[0] ?? 0, 50)).join(""),
    rest: isDense ? "" : hours.flatMap((hour) => minutes.slice(1).map((minute) => at(hour, minute, 36))).join(""),
  };
}

/** The hour under a point given from the dial's centre, y down. */
export function hourAt(x: number, y: number): number {
  const degrees = (Math.atan2(x, -y) * 180) / Math.PI;
  return Math.floor(((degrees + 360) % 360) / 15);
}

/**
 * The hours a drag covers. `turn` is how many hours it moved, signed, so a drag
 * from 22 forward to 2 is five hours over midnight and one back to 18 is five too.
 */
export function dragHours(start: number, turn: number): number[] {
  const length = Math.min(Math.abs(turn), 23) + 1;
  const first = turn < 0 ? start - length + 1 : start;
  return Array.from({ length }, (_, i) => (first + i + 48) % 24);
}

/** The shorter way round between two hours, signed: what one move of the pointer adds to a drag. */
export const hourStep = (from: number, to: number): number => ((to - from + 36) % 24) - 12;
