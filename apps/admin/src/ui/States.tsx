import { clsx } from "clsx";
import { Info, RotateCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { messageOf } from "@/api/client";
import { PANEL_FAILED } from "@/api/messages";
import { Button } from "./Button";

/** Grey lines in the shape of what is on its way. Read out once, as "Loading…". */
export function Loading({ rows = 3, label = "Loading…" }: { rows?: number; label?: string }) {
  return (
    <div role="status" className="space-y-2.5 py-1">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          aria-hidden
          className="h-3 animate-pulse rounded-sm bg-sunken"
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
  error,
  onRetry,
}: {
  title?: string;
  error?: unknown;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="rounded-md border border-transparent bg-bad-tint px-3 py-2.5">
      <p className="text-sm font-medium text-bad-fg">{title}</p>
      {error !== undefined && <p className="mt-0.5 text-sm text-fg-soft">{messageOf(error)}</p>}
      {onRetry && (
        <Button icon={RotateCw} className="mt-2" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

/** Nothing to show, in a sentence. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-4 text-sm text-fg-soft">
      <Info aria-hidden size={16} className="shrink-0 text-fg-faint" />
      <span>{children}</span>
      {action}
    </div>
  );
}

const TONES = {
  bad: "bg-bad-tint text-fg",
  warn: "bg-warn-tint text-fg",
  good: "bg-good-tint text-fg",
  neutral: "bg-sunken text-fg",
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
  return (
    <p
      id={id}
      role={tone === "bad" ? "alert" : "status"}
      className={clsx("rounded-md px-3 py-2 text-sm", TONES[tone], className)}
    >
      {children}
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
