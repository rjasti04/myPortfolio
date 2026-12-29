import { clsx } from "clsx";
import { CircleAlert, CircleCheck, Info, type LucideIcon, RotateCw, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { PANEL_FAILED } from "@/api/messages";
import { Button } from "./Button";

/** Subtle lines in the shape of what is on its way. Read out once, as "Loading…". */
export function Loading({ rows = 3, label = "Loading…" }: { rows?: number; label?: string }) {
  return (
    <div role="status" className="space-y-3 py-1.5">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          aria-hidden
          className="h-3.5 animate-pulse rounded-sm bg-sunken"
          style={{ width: `${[72, 54, 86, 61][row % 4]}%` }}
        />
      ))}
    </div>
  );
}

/**
 * A panel that did not load says so, and offers to ask again. Painting zeroes instead would
 * report a measurement nobody took.
 */
export function Failure({
  title = PANEL_FAILED,
  detail,
  onRetry,
}: {
  title?: string;
  /** Why, when it is known. */
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="flex gap-2.5 rounded-lg bg-bad-tint px-3.5 py-3">
      <CircleAlert aria-hidden size={17} className="mt-px shrink-0 text-bad-fg" />
      <div className="min-w-0">
        <p className="font-semibold text-bad-fg">{title}</p>
        {detail && <p className="mt-0.5 text-fg">{detail}</p>}
        {onRetry && (
          <Button icon={RotateCw} className="mt-2.5" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}

/** Nothing to show, in a sentence. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-1 text-fg-soft">
      <span>{children}</span>
      {action}
    </div>
  );
}

const TONES: Record<"bad" | "warn" | "good" | "neutral", [LucideIcon, string, string]> = {
  bad: [CircleAlert, "bg-bad-tint", "text-bad-fg"],
  warn: [TriangleAlert, "bg-warn-tint", "text-warn"],
  good: [CircleCheck, "bg-sunken", "text-good"],
  neutral: [Info, "bg-sunken", "text-fg-soft"],
};

/** A line beside what it is about: a caveat, a result. An error is read out at once. */
export function Message({
  tone = "neutral",
  children,
  id,
  className,
}: {
  tone?: keyof typeof TONES;
  children: ReactNode;
  id?: string;
  className?: string;
}) {
  const [Icon, ground, ink] = TONES[tone];
  return (
    <p
      id={id}
      role={tone === "bad" ? "alert" : "status"}
      className={clsx("flex gap-2.5 rounded-lg px-3.5 py-2.5 text-fg", ground, className)}
    >
      <Icon aria-hidden size={17} className={clsx("mt-px shrink-0", ink)} />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/**
 * What a region's loading came to, in a few words, for a screen reader: "Overview updated",
 * "12 addresses". Said when `isBusy` ends or `text` changes, so a refresh reads out one short
 * line and not every figure it replaced. A failure says itself (`Failure` is an alert).
 */
export function Arrived({ isBusy, text }: { isBusy: boolean; text: string }) {
  const [seen, setSeen] = useState({ isBusy, text });
  const [said, setSaid] = useState("");
  if (seen.isBusy !== isBusy || seen.text !== text) {
    setSeen({ isBusy, text });
    setSaid(isBusy ? "" : text);
  }
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}
