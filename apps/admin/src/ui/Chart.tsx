/**
 * Charts drawn as the page itself, as the live Overview draws them: positioned DOM elements
 * coloured from tokens, so both themes carry through, and each with its figures as text for
 * assistive tech. No canvas and no chart library.
 */
import { clsx } from "clsx";
import { useId, useRef, useState } from "react";
import { formatNumber, formatPercent, niceCeiling } from "@/domain/format";
import { Empty } from "./States";

/** The parts of a whole, from the strongest to the faintest. */
export type Series = 1 | 2 | 3 | 4;
const FILLS: Record<Series, string> = { 1: "bg-series-1", 2: "bg-series-2", 3: "bg-series-3", 4: "bg-series-4" };

const width = (amount: number, peak: number) => `${amount > 0 ? Math.max(1.5, (amount / peak) * 100) : 0}%`;

interface BarsProps<Row> {
  rows: readonly Row[];
  label: (row: Row) => string;
  value: (row: Row) => number;
  /** A line under the row's name. With one, the bar takes a line of its own. */
  detail?: (row: Row) => string | null;
  /** The row's full name on hover, where `label` shortened it. */
  title?: (row: Row) => string | undefined;
  /** The scale's top, so that every page of a paged list shares one. The largest row else. */
  peak?: number;
  emptyText: string;
}

/** A ranked list: each row's name, its bar and its figure, the names and figures in columns. */
export function Bars<Row>({ rows, label, value, detail, title, peak, emptyText }: BarsProps<Row>) {
  if (!rows.length) return <Empty>{emptyText}</Empty>;
  const top = Math.max(peak ?? Math.max(...rows.map((row) => Number(value(row)) || 0), 1), 1);
  const name = (row: Row) => (
    <span title={title?.(row)} className="min-w-0 truncate font-medium">
      {label(row) || "unknown"}
    </span>
  );
  const figure = (row: Row) => <span className="font-semibold">{formatNumber(Number(value(row)) || 0)}</span>;
  const bar = (row: Row, className: string) => (
    <span aria-hidden className={clsx("block overflow-hidden rounded-sm bg-sunken", className)}>
      <span className="block h-full rounded-sm bg-series-1" style={{ width: width(Number(value(row)) || 0, top) }} />
    </span>
  );
  if (!detail) {
    return (
      <ul className="grid grid-cols-[fit-content(60%)_minmax(3rem,1fr)_auto] gap-x-4">
        {rows.map((row, index) => (
          <li key={`${label(row)}-${index}`} className="col-span-full grid grid-cols-subgrid">
            <span className="col-span-full grid min-h-8 grid-cols-subgrid items-center">
              {name(row)}
              {bar(row, "h-2")}
              <span className="text-right">{figure(row)}</span>
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className="space-y-3">
      {rows.map((row, index) => (
        <li key={`${label(row)}-${index}`} className="min-w-0">
          <span className="flex items-baseline justify-between gap-3">
            {name(row)}
            {figure(row)}
          </span>
          {bar(row, "my-1 h-1")}
          {detail(row) && <span className="block text-sm text-fg-soft">{detail(row)}</span>}
        </li>
      ))}
    </ul>
  );
}

export interface Point {
  /** What the column is, as read out: "Dec 3", "Nov 30 – Dec 6". */
  label: string;
  value: number;
}

interface ColumnsProps {
  points: readonly Point[];
  /** The whole chart in a sentence: the span, the total, the busiest point. */
  summary: string;
  /** What one column is: "day", "week". */
  unit: string;
  /** A column's figure as read out: "12 events". */
  valueText: (point: Point) => string;
  /** Under the plot: the first, middle and last dates. */
  ticks?: readonly [string, string, string];
}

/**
 * Columns over time, the highest in the colour of what matters. One keyboard stop for the whole
 * plot: arrow keys, Home and End move a cursor across it and a live region reads each column out.
 */
export function Columns({ points, summary, unit, valueText, ticks }: ColumnsProps) {
  const [active, setActive] = useState(-1);
  const [spoken, setSpoken] = useState("");
  const tipId = useId();
  // Where the plot is, from the pointer's entry: a pointer move reads no layout.
  const box = useRef<DOMRect | null>(null);
  if (!points.length) return null;
  const highest = Math.max(...points.map((point) => point.value));
  const peakAt = points.findIndex((point) => point.value === highest);
  const top = niceCeiling(highest);
  const gridlines = [top, top / 2, 0].filter((tick) => Number.isInteger(tick));
  const show = (index: number, isSpoken = false) => {
    const at = Math.max(0, Math.min(points.length - 1, index));
    if (at !== active) setActive(at);
    const point = points[at] as Point;
    if (isSpoken) setSpoken(`${point.label}: ${valueText(point)}`);
  };
  const current = active >= 0 ? points[active] : undefined;
  const centre = Math.min(88, Math.max(12, ((active + 0.5) / points.length) * 100));
  return (
    <figure className="m-0">
      <div className="grid grid-cols-[auto_1fr] gap-x-2.5">
        <div aria-hidden className="flex h-32 flex-col justify-between text-right text-xs text-fg-soft sm:h-48">
          {gridlines.map((tick) => (
            <span key={tick} className="-my-2">
              {formatNumber(tick)}
            </span>
          ))}
        </div>
        <div
          tabIndex={0}
          role="group"
          aria-roledescription="chart"
          aria-label={`${summary} Use the arrow keys to read each ${unit}.`}
          aria-describedby={current ? tipId : undefined}
          // A size container, so that the tooltip moves by a share of its width (`cqw`).
          className="@container relative h-32 rounded-sm sm:h-48"
          onFocus={() => show(active < 0 ? points.length - 1 : active, true)}
          onBlur={() => setActive(-1)}
          onPointerEnter={(event) => void (box.current = event.currentTarget.getBoundingClientRect())}
          onPointerLeave={(event) => {
            box.current = null;
            if (document.activeElement !== event.currentTarget) setActive(-1);
          }}
          onPointerMove={(event) => {
            const plot = (box.current ??= event.currentTarget.getBoundingClientRect());
            if (plot.width) show(Math.floor(((event.clientX - plot.left) / plot.width) * points.length));
          }}
          onKeyDown={(event) => {
            const moves: Record<string, number> = {
              ArrowLeft: active - 1,
              ArrowRight: active + 1,
              Home: 0,
              End: points.length - 1,
            };
            const to = moves[event.key];
            if (to === undefined) return;
            event.preventDefault();
            show(to, true);
          }}
        >
          {gridlines.map((tick) => (
            <span
              key={tick}
              aria-hidden
              className={clsx("absolute inset-x-0 border-t", tick === 0 ? "border-edge" : "border-line")}
              style={{ bottom: `${(tick / top) * 100}%` }}
            />
          ))}
          <div
            aria-hidden
            className={clsx("absolute inset-0 flex items-end", points.length > 45 ? "gap-px" : "gap-[3px] sm:gap-1.5")}
          >
            {points.map((point, index) => (
              <span
                key={index}
                className={clsx(
                  "min-w-0 flex-1 rounded-t-sm",
                  index === active ? "bg-fg" : index === peakAt ? "bg-accent" : "bg-bar",
                )}
                style={{ height: point.value ? `${Math.max(1.5, (point.value / top) * 100)}%` : 0 }}
              />
            ))}
          </div>
          {current && (
            <div
              id={tipId}
              className="pointer-events-none absolute -top-2 left-0 z-10 rounded-md border border-edge bg-surface px-2.5 py-1 text-sm whitespace-nowrap text-fg-soft"
              // A transform, not `left`: following the pointer lays nothing out again.
              style={{ transform: `translate(calc(${centre}cqw - 50%), -100%)` }}
            >
              <strong className="font-semibold text-fg">{valueText(current)}</strong> {current.label}
            </div>
          )}
        </div>
        {ticks && (
          <div aria-hidden className="col-start-2 mt-2 flex justify-between text-xs text-fg-soft">
            {ticks.map((tick, index) => (
              <span key={index}>{tick}</span>
            ))}
          </div>
        )}
      </div>
      <p aria-live="polite" className="sr-only">
        {spoken}
      </p>
    </figure>
  );
}

export interface Part {
  label: string;
  value: number;
  series: Series;
}

/**
 * Part of a whole as one bar. The legend under it carries every figure and share, so colour is
 * never the only way to tell the parts apart; the bar itself is hidden from AT.
 */
export function Split({ parts, emptyText }: { parts: readonly Part[]; emptyText: string }) {
  const shown = parts.filter((part) => part.value > 0);
  const total = shown.reduce((sum, part) => sum + part.value, 0);
  if (!total) return <Empty>{emptyText}</Empty>;
  return (
    <>
      <div aria-hidden className="flex h-3.5 gap-0.5">
        {shown.map((part) => (
          <span
            key={part.label}
            className={clsx("min-w-1 rounded-sm", FILLS[part.series])}
            style={{ flexGrow: part.value, flexBasis: 0 }}
          />
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap justify-between gap-x-6 gap-y-2">
        {shown.map((part) => (
          <li key={part.label} className="min-w-0">
            <span className="flex items-center gap-1.5 text-sm text-fg-soft">
              <span aria-hidden className={clsx("size-2.5 shrink-0 rounded-sm", FILLS[part.series])} />
              <span className="truncate capitalize">{part.label}</span>
            </span>
            <span className="flex items-baseline gap-1.5">
              <span className="font-semibold">{formatNumber(part.value)}</span>
              <span className="text-fg-soft">{formatPercent(part.value / total, 0)}</span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
