import { useMemo, useRef, type PointerEvent } from "react";
import { formatTime12, type CronFields } from "@/engines/cron/cron.ts";
import { dragHours, hourAt, hourSpans, hourStep, point, RING, segment, ticks } from "@/engines/cron/dial.ts";
import styles from "./schedule.module.css";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/** The names on the face. The quarters sit inside the ring, where there is room for a word. */
const NAMES = [
  { hour: 0, name: "Midnight", radius: 100 },
  { hour: 3, name: "3", radius: 209 },
  { hour: 6, name: "6 AM", radius: 92 },
  { hour: 9, name: "9", radius: 209 },
  { hour: 12, name: "Noon", radius: 100 },
  { hour: 15, name: "3", radius: 209 },
  { hour: 18, name: "6 PM", radius: 92 },
  { hour: 21, name: "9", radius: 209 },
];

function describe({ hours, minutes }: CronFields): string {
  const spans = hourSpans(hours).map(([from, to]) => {
    if (to - from === 24) return "all day";
    const hour = (value: number) => formatTime12(value % 24).replace(":00", "");
    return to - from === 1 ? `at ${hour(from)}` : `from ${hour(from)} to ${hour(to - 1)}`;
  });
  const often = minutes.length === 1 ? "once" : `${minutes.length} times`;
  return `A 24-hour dial. It runs ${spans.join(", ")}, ${often} in each hour.`;
}

interface DialProps {
  /** Null while the expression is not a schedule. */
  fields: CronFields | null;
  /** Hours since midnight on the schedule's clock, or null before the page knows the time. */
  hand: number | null;
  onHours: (hours: number[]) => void;
}

/** The day as a clock with one turn. Dragging around the ring sets the hours; the hour field does the same by keyboard. */
export function Dial({ fields, hand, onHours }: DialProps) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ start: number; last: number; turn: number; hasMoved: boolean } | null>(null);

  const drawing = useMemo(
    () =>
      fields && {
        ring: hourSpans(fields.hours)
          .map(([from, to]) => segment(RING.inner, RING.outer, from * 15, to * 15))
          .join(" "),
        ticks: ticks(fields),
      },
    [fields],
  );

  /** The hour under the pointer. The ring is measured each time, since the page can scroll under a drag. */
  const hourUnder = (event: PointerEvent) => {
    const box = svg.current!.getBoundingClientRect();
    return hourAt(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
  };

  const onDown = (event: PointerEvent<SVGPathElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const hour = hourUnder(event);
    drag.current = { start: hour, last: hour, turn: 0, hasMoved: false };
  };

  const onMove = (event: PointerEvent) => {
    const { current } = drag;
    if (!current) return;
    const hour = hourUnder(event);
    if (hour === current.last) return;
    current.turn += hourStep(current.last, hour);
    current.last = hour;
    current.hasMoved = true;
    onHours(dragHours(current.start, current.turn));
  };

  const onUp = () => {
    const { current } = drag;
    drag.current = null;
    if (!current || current.hasMoved) return;
    const on = new Set(fields?.hours ?? []);
    // With the whole day on, one hour pressed means that hour alone.
    if (on.size === 24) return onHours([current.start]);
    if (!on.delete(current.start)) on.add(current.start);
    if (on.size) onHours([...on]);
  };

  return (
    <svg
      ref={svg}
      className={styles.dial}
      viewBox="-250 -250 500 500"
      role="img"
      aria-label={fields ? describe(fields) : "A 24-hour dial with nothing on it yet."}
    >
      <circle className={styles.rim} r="246" />
      <circle className={styles.face} r="234" />
      <path className={styles.track} d={segment(RING.inner, RING.outer, 0, 360)} />
      {drawing && (
        <>
          <path className={styles.ring} d={drawing.ring} />
          <path className={styles.tickFirst} d={drawing.ticks.first} />
          <path className={styles.tick} d={drawing.ticks.rest} />
        </>
      )}
      {HOURS.map((hour) => {
        const isQuarter = hour % 6 === 0;
        return (
          <path
            key={hour}
            className={isQuarter ? styles.quarterMark : styles.hourMark}
            d={`M${point(isQuarter ? 214 : 224, hour * 15).join(" ")}L${point(234, hour * 15).join(" ")}`}
          />
        );
      })}
      {hand !== null && <path className={styles.hand} d="M0 0V-150" transform={`rotate(${(hand * 15).toFixed(2)})`} />}
      {/* After the hand, which passes behind the names. */}
      {NAMES.map(({ hour, name, radius }) => {
        const [x, y] = point(radius, hour * 15);
        return (
          <text key={hour} className={hour % 6 ? styles.numeral : styles.word} x={x} y={y + 6} textAnchor="middle">
            {name}
          </text>
        );
      })}
      <circle className={styles.hub} r="13" />
      <circle className={styles.hubDot} r="5" />
      <path
        className={styles.grip}
        d={segment(RING.inner - 8, RING.outer + 8, 0, 360)}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => void (drag.current = null)}
      />
    </svg>
  );
}
