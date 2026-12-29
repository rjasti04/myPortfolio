import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { Card, count, Nothing, plural } from "./Cards";
import { dateLabel, type Period, timeOfDay, today } from "./period";
import { type Overview, usePerReport } from "./report";
import { ceilingOf, type Column, columnLabel, columnsOf, isWeekly } from "./traffic";

/** Closer together than this, the columns stand without gaps. */
const DENSE = 45;

export function TrafficCard({ daily, period }: { daily: Overview["daily_events"]; period: Period }) {
  const weekly = isWeekly(period);
  const unit = weekly ? "week" : "day";
  const columns = columnsOf(daily, period);
  const total = columns.reduce((sum, column) => sum + column.count, 0);
  const busiest = columns.reduce((top, column) => (column.count > top.count ? column : top));
  const stats = [
    ["Total", count(total)],
    [`Average per ${unit}`, count(Math.round(total / columns.length))],
    [`Busiest ${unit}`, `${count(busiest.count)} · ${columnLabel(busiest)}`],
  ];
  return (
    <Card title="Traffic" icon="chart-line" className="admin-card--traffic" meta={`Events per ${unit}`}>
      {total ? (
        <>
          <dl className="admin-trend-stats">
            {stats.map(([term, value]) => (
              <div key={term} className="admin-trend-stat">
                <dt>{term}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <Chart columns={columns} total={total} busiest={busiest} weekly={weekly} />
        </>
      ) : (
        <Nothing>No events in this window.</Nothing>
      )}
    </Card>
  );
}

interface ChartProps {
  columns: Column[];
  total: number;
  busiest: Column;
  weekly: boolean;
}

/** One stop for the Tab key. The arrow keys or a pointer go from column to column. */
function Chart({ columns, total, busiest, weekly }: ChartProps) {
  const unit = weekly ? "week" : "day";
  const last = columns.length - 1;
  const area = useRef<HTMLDivElement>(null);
  const [active, setActive] = usePerReport<number | null>(null);
  /** What the keyboard chose, for a screen reader. It would not follow a pointer. */
  const [spoken, setSpoken] = usePerReport("");

  const label = (column: Column) => columnLabel(column, weekly);
  const ceiling = ceilingOf(busiest.count);
  const ticks = [ceiling, ceiling / 2, 0].filter(Number.isInteger);

  function speak(index: number) {
    const column = columns[index] as Column;
    setActive(index);
    setSpoken(`${label(column)}: ${plural(column.count, "event")}`);
  }

  function onKeyDown(event: KeyboardEvent) {
    const at = active ?? last;
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    speak(Math.max(0, Math.min(last, next)));
  }

  function onPointerMove({ clientX }: PointerEvent) {
    const { left, width } = (area.current as HTMLElement).getBoundingClientRect();
    if (width) setActive(Math.max(0, Math.min(last, Math.floor(((clientX - left) / width) * columns.length))));
  }

  const summary = `Events per ${unit}, ${label(columns[0] as Column)} to ${label(columns[last] as Column)}: ${count(total)} in total, busiest ${label(busiest)} with ${count(busiest.count)}.`;
  return (
    <figure className="admin-trend">
      <div className="admin-trend-frame">
        <div className="admin-trend-y" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick}>{count(tick)}</span>
          ))}
        </div>
        <div
          className="admin-trend-plot"
          tabIndex={0}
          // Not an image: that would hide what is read out from the keys that ask for it.
          role="group"
          aria-roledescription="chart"
          aria-label={`${summary} Use the arrow keys to read each ${unit}.`}
          onKeyDown={onKeyDown}
          onFocus={() => speak(active ?? last)}
          onBlur={() => setActive(null)}
          onPointerMove={onPointerMove}
          onPointerLeave={({ currentTarget }) => {
            if (document.activeElement !== currentTarget) setActive(null);
          }}
        >
          {ticks.map((tick) => (
            <span key={tick} className="admin-trend-line" style={{ bottom: `${(tick / ceiling) * 100}%` }} />
          ))}
          <div
            className={active === null ? "admin-trend-cols" : "admin-trend-cols has-active"}
            data-dense={columns.length > DENSE}
            ref={area}
          >
            {columns.map((column, index) => (
              <span key={column.to} className={index === active ? "admin-trend-col is-active" : "admin-trend-col"}>
                <span
                  className="admin-trend-bar"
                  style={{ height: `${column.count ? Math.max(1.5, (column.count / ceiling) * 100) : 0}%` }}
                />
              </span>
            ))}
          </div>
          {active !== null && (
            <Readout
              value={plural((columns[active] as Column).count, "event")}
              label={label(columns[active] as Column)}
              centre={((active + 0.5) / columns.length) * 100}
            />
          )}
        </div>
        {/* Fills the corner below the axis, so that the dates stand under the columns. */}
        <span />
        <Dates columns={columns} weekly={weekly} />
      </div>
      <p className="sr-only" aria-live="polite">
        {spoken}
      </p>
    </figure>
  );
}

function Readout({ value, label, centre }: { value: string; label: string; centre: number }) {
  const edge = centre < 15 ? "start" : centre > 85 ? "end" : "";
  return (
    <div className="admin-trend-tip" style={{ left: `${centre}%` }} data-edge={edge}>
      <strong className="admin-trend-tip-value">{value}</strong>
      <span className="admin-trend-tip-label">{label}</span>
    </div>
  );
}

/** The first, the middle and the last. */
function Dates({ columns, weekly }: { columns: Column[]; weekly: boolean }) {
  const [first, middle, last] = [0, Math.floor((columns.length - 1) / 2), columns.length - 1].map(
    (index) => columns[index] as Column,
  ) as [Column, Column, Column];
  const label = (time: number) =>
    weekly
      ? // With the year: the two ends can be in the same month.
        new Date(time).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" })
      : dateLabel(time);
  return (
    <div className="admin-trend-x" aria-hidden="true">
      <span>{label(first.from)}</span>
      <span>{label(middle.from)}</span>
      <span>{last.to === timeOfDay(today()) ? "Today" : label(last.to)}</span>
    </div>
  );
}
