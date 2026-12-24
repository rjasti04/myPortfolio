import { clsx } from "clsx";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { formatDate, formatNumber, relativeTime, toDate } from "@/domain/format";
import { Button } from "./Button";

export interface Delta {
  text: string;
  trend: "up" | "down" | "flat";
}

const TRENDS: Record<Delta["trend"], string> = {
  up: "text-good-fg",
  down: "text-bad-fg",
  flat: "text-fg-faint",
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
  /** Someone is here now: the icon fills in the good tone. The figure itself says how many. */
  isLive?: boolean;
}

/** A headline figure. */
export function Stat({ label, value, hint, icon: Icon, delta, onClick, action, isLive = false }: StatProps) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-xs font-medium text-fg-soft">
        {Icon && <Icon aria-hidden size={14} className={isLive ? "fill-current text-good" : "text-fg-faint"} />}
        {label}
        {onClick && <ChevronRight aria-hidden size={14} className="ml-auto text-fg-faint" />}
      </span>
      <span className="mt-1 block text-2xl font-semibold">{value ?? "—"}</span>
      {hint && <span className="block text-xs text-fg-faint">{hint}</span>}
      {delta?.text && (
        <span className={clsx("mt-0.5 block text-xs font-medium", TRENDS[delta.trend])}>{delta.text}</span>
      )}
    </>
  );
  const frame = "min-w-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-left";
  if (!onClick) return <div className={frame}>{body}</div>;
  return (
    <button type="button" className={clsx(frame, "w-full hover:border-edge hover:bg-hover")} onClick={onClick}>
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
    <nav aria-label={`${noun} pages`} className="flex items-center justify-between gap-2 pt-2">
      {isCompact ? (
        <>
          <span className="text-xs text-fg-soft">{range}</span>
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
