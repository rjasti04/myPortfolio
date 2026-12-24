/**
 * Charts drawn as the page itself, as the live Overview draws them: a few positioned elements
 * coloured from tokens, so both themes carry through, and each with its figures as text for
 * assistive tech. No canvas and no chart library.
 */
import { clsx } from "clsx";
import { useId, useRef, useState } from "react";
import { formatNumber, formatPercent, niceCeiling } from "@/domain/format";
import { Empty } from "./States";

/** The data colours, in order. The first is the accent. */
export type Series = 1 | 2 | 3 | 4;
const FILLS: Record<Series, string> = { 1: "bg-series-1", 2: "bg-series-2", 3: "bg-series-3", 4: "bg-series-4" };

const width = (amount: number, peak: number) => `${amount > 0 ? Math.max(1, (amount / peak) * 100) : 0}%`;

interface BarsProps<Row> {
  rows: readonly Row[];
  label: (row: Row) => string;
  value: (row: Row) => number;
  /** A line under the row's name. */
  detail?: (row: Row) => string | null;
  /** The row's full name on hover, where `label` shortened it. */
  title?: (row: Row) => string | undefined;
  /** The scale's top, so that every page of a paged list shares one. The largest row else. */
  peak?: number;
  /** Event names, paths and commands in the code face. */
  isMono?: boolean;
  /** How a value is written: a count unless said. */
  format?: (value: number) => string;
  emptyText: string;
}

/** A ranked list: a name and its figure on one line, a bar under them. The list is its own text. */
export function Bars<Row>({
  rows,
  label,
  value,
  detail,
  title,
  peak,
  isMono = false,
  format = formatNumber,
  emptyText,
}: BarsProps<Row>) {
  if (!rows.length) return <Empty>{emptyText}</Empty>;
  const top = Math.max(peak ?? Math.max(...rows.map((row) => Number(value(row)) || 0), 1), 1);
  return (
    <ul className="space-y-2">
      {rows.map((row, index) => {
        const amount = Number(value(row)) || 0;
        const extra = detail?.(row);
        return (
          <li key={`${label(row)}-${index}`} className="min-w-0">
            <span className="flex items-baseline justify-between gap-3 text-sm">
              <span title={title?.(row)} className={clsx("min-w-0 truncate", isMono && "font-mono text-xs")}>
                {label(row) || "unknown"}
              </span>
              <span className="shrink-0 font-medium">{format(amount)}</span>
            </span>
            {extra && <span className="block text-xs text-fg-faint">{extra}</span>}
            <span aria-hidden className="mt-1 block h-1.5 rounded-sm bg-sunken">
              <span className="block h-full rounded-sm bg-series-1" style={{ width: width(amount, top) }} />
            </span>
          </li>
        );
      })}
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
 * Columns over time. One keyboard stop for the whole plot: the arrow keys, Home and End move a
 * cursor across it and a live region reads each column out (the live trend's 20261001-U1).
 * It is a group, not an image, so that the readout stays reachable.
 */
export function Columns({ points, summary, unit, valueText, ticks }: ColumnsProps) {
  const [active, setActive] = useState(-1);
  const [spoken, setSpoken] = useState("");
  const tipId = useId();
  // Where the plot is, from the pointer's entry: a pointer move reads no layout.
  const box = useRef<DOMRect | null>(null);
  if (!points.length) return null;
  const top = niceCeiling(Math.max(...points.map((point) => point.value)));
  const gridlines = [top, top / 2, 0].filter((tick) => Number.isInteger(tick));
  const show = (index: number, isSpoken = false) => {
    const at = Math.max(0, Math.min(points.length - 1, index));
    if (at !== active) setActive(at);
    const point = points[at] as Point;
    if (isSpoken) setSpoken(`${point.label}: ${valueText(point)}`);
  };
  const current = active >= 0 ? points[active] : undefined;
  const centre = Math.min(90, Math.max(10, ((active + 0.5) / points.length) * 100));
  return (
    <figure className="m-0">
      <div className="grid grid-cols-[auto_1fr] gap-x-2">
        <div aria-hidden className="flex h-40 flex-col justify-between text-right text-xs text-fg-faint">
          {gridlines.map((tick) => (
            <span key={tick} className="-my-2 leading-4">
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
          className="@container relative h-40 rounded-sm"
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
              className="absolute inset-x-0 border-t border-line"
              style={{ bottom: `${(tick / top) * 100}%` }}
            />
          ))}
          <div
            aria-hidden
            data-active={current ? "" : undefined}
            // One rule dims every column but the cursor's, and one colours that one.
            className={clsx(
              "absolute inset-0 flex items-end [&[data-active]>:not([data-on])]:opacity-60 [&>[data-on]>span]:bg-accent-strong",
              points.length > 45 ? "gap-px" : "gap-0.5",
            )}
          >
            {points.map((point, index) => (
              <span
                key={index}
                data-on={index === active ? "" : undefined}
                className="flex h-full min-w-0 flex-1 items-end"
              >
                <span
                  className="block w-full rounded-t-sm bg-series-1"
                  style={{ height: point.value ? `${Math.max(1.5, (point.value / top) * 100)}%` : 0 }}
                />
              </span>
            ))}
          </div>
          {current && (
            <div
              id={tipId}
              className="pointer-events-none absolute -top-1 left-0 z-10 rounded-md border border-line bg-surface px-2 py-1 text-xs whitespace-nowrap shadow-raise"
              // A transform, not `left`: following the pointer lays nothing out again.
              style={{ transform: `translate(calc(${centre}cqw - 50%), -100%)` }}
            >
              <strong className="font-semibold">{valueText(current)}</strong>{" "}
              <span className="text-fg-soft">{current.label}</span>
            </div>
          )}
        </div>
        {ticks && (
          <div aria-hidden className="col-start-2 mt-1 flex justify-between text-xs text-fg-faint">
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
 * Part of a whole as one stacked bar. The legend under it carries every figure and share, so
 * colour is never the only way to tell the parts apart; the bar itself is hidden from AT.
 */
export function Split({ parts, emptyText }: { parts: readonly Part[]; emptyText: string }) {
  const shown = parts.filter((part) => part.value > 0);
  const total = shown.reduce((sum, part) => sum + part.value, 0);
  if (!total) return <Empty>{emptyText}</Empty>;
  return (
    <div>
      <div aria-hidden className="flex h-3 gap-px overflow-hidden rounded-sm">
        {shown.map((part) => (
          <span key={part.label} className={FILLS[part.series]} style={{ flexGrow: part.value }} />
        ))}
      </div>
      <ul className="mt-3 space-y-1.5">
        {shown.map((part) => (
          <li key={part.label} className="flex items-center gap-2 text-sm">
            <span aria-hidden className={clsx("size-2.5 shrink-0 rounded-sm", FILLS[part.series])} />
            <span className="min-w-0 flex-1 truncate">{part.label}</span>
            <span className="font-medium">{formatNumber(part.value)}</span>
            <span className="w-10 text-right text-fg-faint">{formatPercent(part.value / total, 0)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
