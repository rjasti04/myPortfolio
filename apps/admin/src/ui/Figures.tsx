import { clsx } from "clsx";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { formatDate, formatNumber, relativeTime, toDate } from "@/domain/format";
import { Button } from "./Button";

export interface Delta {
  text: string;
  trend: "up" | "down" | "flat";
}

const TRENDS: Record<Delta["trend"], string> = {
  up: "bg-good-tint text-good-fg",
  down: "bg-bad-tint text-bad-fg",
  flat: "bg-sunken text-fg-soft",
};

interface StatProps {
  label: string;
  /** Null for a measurement that is not there: it reads as a dash, never as zero. */
  value: string | null;
  hint?: string;
  icon?: LucideIcon;
  /** The change against the window before. Its words carry the sign, so colour is never the only signal. */
  delta?: Delta | null;
  /** Makes the whole figure a button. `action` is what a screen reader hears it do. */
  onClick?: () => void;
  action?: string;
  /** Someone is here now: the indicator lights in the good tone with a calm pulse. */
  isLive?: boolean;
  /** Recessed surface style for nested metric cards inside a panel (e.g. AI usage). */
  isInset?: boolean;
}

/** A telemetry-bezel KPI tile: 2 px top signal bar, crisp tabular figure, pill delta chip. */
export function Stat({
  label,
  value,
  hint,
  icon: Icon,
  delta,
  onClick,
  action,
  isLive = false,
  isInset = false,
}: StatProps) {
  const body = (
    <>
      <span className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-fg-soft uppercase">
        {isLive ? (
          <span aria-hidden className="relative flex size-2.5 shrink-0 items-center justify-center">
            <span className="absolute inline-flex size-full rounded-full bg-good opacity-55 motion-safe:animate-ping" />
            <span className="relative inline-flex size-2 rounded-full bg-good" />
          </span>
        ) : (
          Icon && <Icon aria-hidden size={14} className="shrink-0 text-fg-faint" />
        )}
        {label}
        {onClick && <ChevronRight aria-hidden size={14} className="ml-auto shrink-0 text-accent-fg" />}
      </span>
      <span className="mt-2 block text-2xl font-semibold tracking-tight text-fg tabular-nums sm:text-3xl">
        {value ?? "—"}
      </span>
      {hint && <span className="mt-1 block text-xs text-fg-faint">{hint}</span>}
      {delta?.text && (
        <span
          className={clsx(
            "mt-2 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums",
            TRENDS[delta.trend],
          )}
        >
          {delta.text}
        </span>
      )}
    </>
  );
  const frame = isInset
    ? "min-w-0 rounded-lg border border-line bg-sunken/50 px-3.5 py-3 text-left"
    : clsx(
        "min-w-0 rounded-xl border border-line border-t-2 bg-surface px-4 py-3.5 text-left shadow-card transition-[box-shadow,border-color,background-color] duration-150",
        isLive ? "border-t-good" : "border-t-accent",
      );
  if (!onClick) return <div className={frame}>{body}</div>;
  return (
    <button
      type="button"
      className={clsx(frame, "w-full hover:border-edge hover:bg-hover hover:shadow-card-hover")}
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
  if (!date) return <span className="text-fg-faint">—</span>;
  return (
    <time dateTime={date.toISOString()} title={formatDate(value)}>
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
    <nav aria-label={`${noun} pages`} className="flex items-center justify-between gap-2 pt-2.5">
      {isCompact ? (
        <>
          <span className="font-mono text-xs text-fg-soft">{range}</span>
          <span className="flex gap-1">
            <Button isIcon look="quiet" icon={ChevronLeft} aria-label={`Previous ${noun}`} {...previous} />
            <Button isIcon look="quiet" icon={ChevronRight} aria-label={`Next ${noun}`} {...next} />
          </span>
        </>
      ) : (
        <>
          <Button icon={ChevronLeft} {...previous}>
            Previous
          </Button>
          <span className="font-mono text-xs text-fg-soft">{range}</span>
          <Button {...next}>
            Next
            <ChevronRight aria-hidden size={15} />
          </Button>
        </>
      )}
    </nav>
  );
}
