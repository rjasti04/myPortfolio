import { clsx } from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { formatDate, formatNumber, relativeTime, toDate } from "@/domain/format";
import { Button } from "./Button";

export interface Delta {
  text: string;
  trend: "up" | "down" | "flat";
}

/** The headline figures, side by side in one card, a line between them. */
export function Figures({ children }: { children: ReactNode }) {
  return (
    <div className="card overflow-clip">
      {/* The lines are the grid's own ground, showing between the cells. */}
      <div className="grid grid-cols-2 gap-px bg-line lg:grid-cols-4">{children}</div>
    </div>
  );
}

interface StatProps {
  label: string;
  /** Null for a measurement that is not there: it reads as a dash, never as zero. */
  value: string | null;
  hint?: string;
  /** The change against the window before. Its words carry the sign. */
  delta?: Delta | null;
  /** Makes the whole figure a button. `action` is what a screen reader hears it do. */
  onClick?: () => void;
  action?: string;
  /** Someone is here now: a dot in the colour of what is live. */
  isLive?: boolean;
}

/** One headline figure: what it is, how much, how that changed, and what it counts. */
export function Stat({ label, value, hint, delta, onClick, action, isLive = false }: StatProps) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-sm font-medium text-fg-soft">
        {isLive && <span aria-hidden className="size-2 shrink-0 rounded-full bg-accent" />}
        {label}
        {onClick && <ChevronRight aria-hidden size={15} className="ml-auto shrink-0" />}
      </span>
      <span className="mt-1 mb-0.5 block text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
        {value ?? "—"}
      </span>
      {delta?.text && (
        <span className={clsx("block text-sm", delta.trend === "flat" ? "text-fg-soft" : "font-medium text-fg")}>
          {delta.text}
        </span>
      )}
      {hint && <span className="block text-sm text-fg-soft">{hint}</span>}
    </>
  );
  const frame = "min-w-0 bg-surface px-4 py-3.5 text-left sm:px-5 sm:py-4";
  if (!onClick) return <div className={frame}>{body}</div>;
  return (
    <button
      type="button"
      className={clsx(
        frame,
        "flex flex-col transition-colors duration-150 hover:bg-hover focus-visible:-outline-offset-2",
      )}
      onClick={onClick}
    >
      {body}
      {action && <span className="sr-only">. {action}</span>}
    </button>
  );
}

/** A time from the API: how long ago, with the exact time on hover and for assistive tech. */
export function Time({ value, now }: { value: unknown; now?: number }) {
  const date = toDate(value);
  if (!date) return <span className="text-fg-soft">—</span>;
  return (
    <time dateTime={date.toISOString()} title={formatDate(value)} className="whitespace-nowrap">
      {relativeTime(value, now)}
    </time>
  );
}

interface PagerProps {
  offset: number;
  limit: number;
  total: number;
  /** What is paged, plural: "accounts", "visitors". */
  noun: string;
  onChange: (offset: number) => void;
  /** The in-panel form: the range, then two icon buttons. */
  isCompact?: boolean;
}

/** Previous, the range shown, Next: `admin-ui.js`'s `pager`, word for word. */
export function Pager({ offset, limit, total, noun, onChange, isCompact = false }: PagerProps) {
  const first = total ? offset + 1 : 0;
  const last = Math.min(offset + limit, total);
  const range = total ? `${formatNumber(first)}–${formatNumber(last)} of ${formatNumber(total)}` : `No ${noun}`;
  const previous = {
    disabled: offset <= 0,
    onClick: () => onChange(Math.max(0, offset - limit)),
  };
  const next = { disabled: offset + limit >= total, onClick: () => onChange(offset + limit) };
  return (
    <nav aria-label={`${noun} pages`} className="flex items-center justify-between gap-2">
      {isCompact ? (
        <>
          <span className="text-sm text-fg-soft">{range}</span>
          <span className="flex gap-1.5">
            <Button isIcon isSmall icon={ChevronLeft} aria-label={`Previous ${noun}`} {...previous} />
            <Button isIcon isSmall icon={ChevronRight} aria-label={`Next ${noun}`} {...next} />
          </span>
        </>
      ) : (
        <>
          <Button icon={ChevronLeft} {...previous}>
            Previous
          </Button>
          <span className="text-sm text-fg-soft">{range}</span>
          <Button {...next}>
            Next
            <ChevronRight aria-hidden size={15} />
          </Button>
        </>
      )}
    </nav>
  );
}
