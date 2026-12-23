import type { UseQueryResult } from "@tanstack/react-query";
import { clsx } from "clsx";
import { RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { messageOf } from "@/api/client";
import { Button } from "./Button";

/** Grey rows in the shape of what is on its way. */
export function Loading({ rows = 4, label = "Loading…" }: { rows?: number; label?: string }) {
  return (
    <div role="status" className="px-4 pb-4 sm:px-5">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} aria-hidden className="flex animate-pulse items-center gap-4 border-t border-line py-3.5">
          <div className="h-5 w-12 rounded bg-line" />
          <div className="h-3.5 rounded bg-line" style={{ width: `${[52, 38, 61, 44][row % 4]}%` }} />
        </div>
      ))}
    </div>
  );
}

/** Why something is not here, with a way to ask again. */
export function Failure({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="border-t border-line px-4 py-5 sm:px-5">
      <p className="font-semibold">{what}</p>
      <p className="mt-0.5 text-soft">{messageOf(error)}</p>
      <Button icon={RotateCw} className="mt-3" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="border-t border-line px-4 py-8 sm:px-5">
      <p className="font-sign text-lg font-bold">{title}</p>
      {children && <p className="mt-1 max-w-prose text-soft">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

const TONES = {
  error: "bg-bad-tint text-ink",
  warn: "bg-blaze-tint text-ink",
  ok: "bg-brand-tint text-ink",
};

/** A line next to what it is about. An error is read out at once. */
export function Message({ tone, children, id }: { tone: keyof typeof TONES; children: ReactNode; id?: string }) {
  return (
    <p
      id={id}
      role={tone === "error" ? "alert" : "status"}
      className={clsx("rounded-md px-3 py-2 text-sm", TONES[tone])}
    >
      {children}
    </p>
  );
}

/** What is shown stays, and says so when it could not be refreshed. */
export function OutOfDate({ queries }: { queries: Pick<UseQueryResult, "data" | "error" | "refetch">[] }) {
  const old = queries.filter(({ data, error }) => data !== undefined && error);
  const [first] = old;
  if (!first) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-blaze-tint px-4 py-2" role="status">
      <p className="text-sm">This may be out of date. {messageOf(first.error)}</p>
      <Button look="quiet" icon={RotateCw} onClick={() => old.forEach(({ refetch }) => void refetch())}>
        Try again
      </Button>
    </div>
  );
}
