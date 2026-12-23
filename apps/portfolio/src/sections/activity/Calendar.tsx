import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/Icon";
import { useDialog } from "@/lib/dialog";
import { useFocusKept } from "./focus";
import { dateLabel, dayOf, daysIn, MAX_DAYS, type Range, rangeLabel, timeOfDay, today } from "./period";

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

interface CalendarProps {
  /** The button that opened it. It stands beside that. */
  anchor: RefObject<HTMLElement | null>;
  range: Range | null;
  onApply: (range: Range) => void;
  onReset: () => void;
  onClose: () => void;
}

/** Two dates to choose a period by: the first press is its start, the second its end. */
export default function Calendar({ anchor, range, onApply, onReset, onClose }: CalendarProps) {
  const now = today();
  const [start, setStart] = useState(range?.start ?? null);
  const [end, setEnd] = useState(range?.end ?? null);
  const [month, setMonth] = useState(() => monthOf(range?.start ?? now));
  const dialog = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const chosen = start !== null && end !== null ? { start, end } : null;

  useDialog(dialog, true, {
    onClose,
    initialFocus: () => dialog.current?.querySelector(`[data-date="${range?.start ?? now}"]`) ?? null,
  });
  // The month after this one cannot be reached, so its button goes dead on the way.
  useFocusKept(dialog, ".admin-calendar-nav--prev");
  useLayoutEffect(() => {
    const place = () => popover.current && anchor.current && placeBeside(anchor.current, popover.current);
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  function choose(day: string) {
    if (start === null || end !== null || day < start) {
      setStart(day);
      setEnd(null);
    } else {
      setEnd(day);
    }
  }

  return createPortal(
    <div ref={dialog}>
      <div className="admin-calendar-backdrop" onClick={onClose} />
      <div
        className="admin-calendar-popover"
        role="dialog"
        aria-label="Custom date range picker"
        aria-modal="true"
        ref={popover}
      >
        <div className="admin-calendar-header">
          <button
            type="button"
            className="admin-calendar-nav admin-calendar-nav--prev"
            aria-label="Previous month"
            onClick={() => setMonth(monthAfter(month, -1))}
          >
            <Icon name="chevron-left" />
          </button>
          <h4 className="admin-calendar-title" aria-live="polite">
            {new Date(timeOfDay(month)).toLocaleDateString("en", { month: "long", year: "numeric", timeZone: "UTC" })}
          </h4>
          <button
            type="button"
            className="admin-calendar-nav admin-calendar-nav--next"
            aria-label="Next month"
            disabled={month >= monthOf(now)}
            onClick={() => setMonth(monthAfter(month, 1))}
          >
            <Icon name="chevron-right" />
          </button>
        </div>
        <div className="admin-calendar-weekdays" aria-hidden="true">
          {WEEKDAYS.map((weekday) => (
            <span key={weekday} className="admin-calendar-weekday">
              {weekday}
            </span>
          ))}
        </div>
        <Month month={month} now={now} start={start} end={end} onChoose={choose} />
        <div className="admin-calendar-summary">{summaryOf(start, end)}</div>
        <div className="admin-calendar-actions">
          <button
            type="button"
            className="admin-calendar-btn admin-calendar-btn--reset"
            onClick={() => {
              onReset();
              onClose();
            }}
          >
            Reset
          </button>
          <button type="button" className="admin-calendar-btn admin-calendar-btn--cancel" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="admin-calendar-btn admin-calendar-btn--apply"
            disabled={!chosen}
            onClick={() => {
              if (chosen) onApply(chosen);
              onClose();
            }}
          >
            Apply
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** A month is written as its first day. */
const monthOf = (day: string): string => `${day.slice(0, 7)}-01`;

function monthAfter(month: string, count: number): string {
  const date = new Date(timeOfDay(month));
  return dayOf(date.setUTCMonth(date.getUTCMonth() + count));
}

function summaryOf(start: string | null, end: string | null): string {
  if (start === null) return "Select start date";
  if (end === null) return `From ${dateLabel(timeOfDay(start))} · Select end date`;
  const days = daysIn({ start, end });
  return `${rangeLabel({ start, end })} (${days} day${days === 1 ? "" : "s"})`;
}

interface MonthProps {
  month: string;
  now: string;
  start: string | null;
  end: string | null;
  onChoose: (day: string) => void;
}

function Month({ month, now, start, end, onChoose }: MonthProps) {
  /** Shows what the second press would choose. */
  const [hovered, setHovered] = useState<string | null>(null);
  const firstDay = new Date(timeOfDay(month));
  const days = Array.from(
    { length: daysIn({ start: month, end: monthAfter(month, 1) }) - 1 },
    (_, index) => `${month.slice(0, 8)}${String(index + 1).padStart(2, "0")}`,
  );
  const last = end ?? hovered;
  return (
    <div className="admin-calendar-grid" role="group" aria-label="Month days" onPointerLeave={() => setHovered(null)}>
      {Array.from({ length: firstDay.getUTCDay() }, (_, index) => (
        <span key={index} className="admin-calendar-spacer" aria-hidden="true" />
      ))}
      {days.map((day, index) => {
        const isTooLong = start !== null && end === null && day > start && daysIn({ start, end: day }) > MAX_DAYS;
        const isDisabled = day > now || isTooLong;
        const classes = {
          "is-disabled": isDisabled,
          "is-today": day === now,
          "is-selected-start": day === start,
          "is-selected-end": day === end,
          "is-in-range": start !== null && last !== null && day > start && day < last,
        };
        return (
          <button
            key={day}
            type="button"
            className={["admin-calendar-day", ...namesOf(classes)].join(" ")}
            data-date={day}
            aria-label={new Date(timeOfDay(day)).toLocaleDateString(undefined, { dateStyle: "full", timeZone: "UTC" })}
            aria-current={day === now ? "date" : undefined}
            aria-pressed={day === start || day === end}
            disabled={isDisabled}
            onClick={() => onChoose(day)}
            onPointerEnter={() => setHovered(day)}
          >
            {index + 1}
          </button>
        );
      })}
    </div>
  );
}

const namesOf = (classes: Record<string, boolean>): string[] => Object.keys(classes).filter((name) => classes[name]);

const WIDTH = 320;
const MIN_WIDTH = 280;
/** Between it and the edges of the window. */
const MARGIN = 12;
/** Between it and the button. */
const GAP = 8;

/** Below the button, above it where there is no room below, and always all of it in the window. */
function placeBeside(anchor: HTMLElement, popover: HTMLElement): void {
  const button = anchor.getBoundingClientRect();
  const width = Math.min(WIDTH, Math.max(MIN_WIDTH, window.innerWidth - 2 * MARGIN));
  const height = popover.offsetHeight;
  const lowest = window.innerHeight - height - MARGIN;
  const below = button.bottom + GAP;
  const above = button.top - height - GAP;
  const top = below > lowest && above >= MARGIN ? above : Math.min(below, lowest);
  const left = Math.min(button.right, window.innerWidth - MARGIN) - width;
  Object.assign(popover.style, {
    top: `${Math.max(MARGIN, top)}px`,
    left: `${Math.max(MARGIN, left)}px`,
    width: `${width}px`,
    maxHeight: `calc(100dvh - ${2 * MARGIN}px)`,
    overflowY: "auto",
  });
}
