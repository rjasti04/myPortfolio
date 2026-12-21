import type { ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Inbox,
  Info,
  Loader2,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

export function LoadingState({ message = "Loading…" }: { message?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-2.5 rounded-[var(--q-radius-lg)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] px-6 py-12 text-center"
    >
      <Loader2 className="h-5 w-5 animate-spin text-[var(--q-accent)]" aria-hidden="true" />
      <p className="text-sm text-[var(--q-text-secondary)]">{message}</p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  icon,
  action,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-[var(--q-radius-md)] border border-dashed border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-6 py-10 text-center">
      <span className="text-[var(--q-text-muted)]" aria-hidden="true">
        {icon || <Inbox className="h-5 w-5" />}
      </span>
      <p className="text-sm font-medium text-[var(--q-text-primary)]">{title}</p>
      {description && (
        <p className="max-w-md text-xs text-[var(--q-text-secondary)]">{description}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start justify-between gap-3 rounded-[var(--q-radius-md)] border border-[var(--q-negative-border)] bg-[var(--q-negative-soft)] px-4 py-3.5 sm:flex-row sm:items-center"
    >
      <div className="flex items-start gap-2.5">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--q-negative)]" aria-hidden="true" />
        <p className="text-sm text-[var(--q-text-primary)]">{message}</p>
      </div>
      {onRetry && (
        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={onRetry}
        >
          Retry
        </Button>
      )}
    </div>
  );
}

export type InlineAlertTone = "info" | "positive" | "warning" | "negative";

const ALERT_CLASSES: Record<InlineAlertTone, string> = {
  info: "border-[var(--q-info-border)] bg-[var(--q-info-soft)] text-[var(--q-text-primary)]",
  positive: "border-[var(--q-positive-border)] bg-[var(--q-positive-soft)] text-[var(--q-text-primary)]",
  warning: "border-[var(--q-warning-border)] bg-[var(--q-warning-soft)] text-[var(--q-text-primary)]",
  negative: "border-[var(--q-negative-border)] bg-[var(--q-negative-soft)] text-[var(--q-text-primary)]",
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
  const Icon =
    tone === "positive"
      ? CheckCircle2
      : tone === "warning"
        ? AlertTriangle
        : tone === "negative"
          ? XCircle
          : Info;

  const iconColor =
    tone === "positive"
      ? "text-[var(--q-positive)]"
      : tone === "warning"
        ? "text-[var(--q-warning)]"
        : tone === "negative"
          ? "text-[var(--q-negative)]"
          : "text-[var(--q-info)]";

  return (
    <div
      role={tone === "negative" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 rounded-[var(--q-radius-md)] border px-3.5 py-2.5 text-xs",
        ALERT_CLASSES[tone],
        className
      )}
    >
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", iconColor)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold text-[var(--q-text-primary)]">{title}</p>}
        <div className="text-[var(--q-text-secondary)]">{children}</div>
      </div>
    </div>
  );
}

export interface ReadinessActionItem {
  key: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function ReadinessList({
  id,
  label,
  blockers,
  items,
}: {
  id?: string;
  label: string;
  blockers: string[];
  items?: ReadinessActionItem[];
}) {
  const resolvedItems: ReadinessActionItem[] =
    items ??
    blockers.map((sentence) => ({
      key: sentence,
      message: sentence,
    }));

  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-[var(--q-text-secondary)]">{label}</p>
      {resolvedItems.length === 0 ? (
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--q-positive)]">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Ready</span>
        </div>
      ) : (
        <ul id={id} className="space-y-1.5 text-xs text-[var(--q-text-secondary)]">
          {resolvedItems.map((item) => (
            <li key={item.key} className="flex flex-wrap items-start justify-between gap-2">
              <span className="flex min-w-0 flex-1 items-start gap-1.5">
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--q-warning)]"
                  aria-hidden="true"
                />
                <span>{item.message}</span>
              </span>
              {item.onAction && (
                <button
                  type="button"
                  onClick={item.onAction}
                  className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[var(--q-accent)] hover:underline cursor-pointer"
                >
                  <span>{item.actionLabel || "Resolve"}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
