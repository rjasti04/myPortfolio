import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, XCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

export function LoadingState({ message = "Loading…" }: { message?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 bg-[var(--q-bg-surface)] px-5 py-10">
      <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="py-6">
      <p className="q-display text-base font-semibold">{title}</p>
      {description && <p className="mt-1 max-w-prose text-[var(--q-text-secondary)]">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export type InlineAlertTone = "info" | "positive" | "warning" | "negative";

const ALERTS: Record<InlineAlertTone, { panel: string; ink: string; Icon: typeof Info }> = {
  info: { panel: "bg-[var(--q-accent-soft)]", ink: "text-[var(--q-accent)]", Icon: Info },
  positive: { panel: "bg-[var(--q-positive-soft)]", ink: "text-[var(--q-positive)]", Icon: CheckCircle2 },
  warning: { panel: "bg-[var(--q-warning-soft)]", ink: "text-[var(--q-warning)]", Icon: AlertTriangle },
  negative: { panel: "bg-[var(--q-negative-soft)]", ink: "text-[var(--q-negative)]", Icon: XCircle },
};

export function InlineAlert({
  tone = "info",
  title,
  children,
  className,
}: {
  tone?: InlineAlertTone;
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  const { panel, ink, Icon } = ALERTS[tone];
  return (
    <div role={tone === "negative" ? "alert" : "status"} className={cn("flex gap-3 px-4 py-3", panel, className)}>
      <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", ink)} aria-hidden="true" />
      <div className="min-w-0 max-w-prose flex-1">
        {title && <p className="q-display text-base font-semibold">{title}</p>}
        <div>{children}</div>
      </div>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 bg-[var(--q-negative-soft)] pr-4 max-sm:pb-4 max-sm:pl-4">
      <InlineAlert tone="negative" className="max-sm:px-0">
        {message}
      </InlineAlert>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}
