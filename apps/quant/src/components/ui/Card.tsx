import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <section
      className={cn(
        "min-w-0 rounded-[var(--q-radius-lg)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] shadow-[var(--q-shadow-sm)]",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({
  title,
  description,
  icon,
  meta,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start justify-between gap-3 border-b border-[var(--q-border-subtle)] px-4 py-3",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {icon && (
            <span className="inline-flex shrink-0 text-[var(--q-accent)]" aria-hidden="true">
              {icon}
            </span>
          )}
          <h2 className="q-display text-sm font-semibold leading-snug text-[var(--q-text-primary)]">{title}</h2>
          {meta !== undefined && meta !== null && (
            <span className="q-num rounded-[var(--q-radius-xs)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-2 py-0.5 text-[11px] font-medium text-[var(--q-text-secondary)]">
              {meta}
            </span>
          )}
        </div>
        {description && <p className="mt-0.5 text-xs text-[var(--q-text-muted)]">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-4", className)} {...props} />;
}

export interface MetricCardProps {
  label: string;
  value: string;
  hint?: string;
  icon?: ReactNode;
  tone?: "default" | "positive" | "negative" | "warning";
  progressPct?: number | null;
  onClick?: () => void;
  actionLabel?: string;
}

const VALUE_TONE: Record<NonNullable<MetricCardProps["tone"]>, string> = {
  default: "text-[var(--q-text-primary)]",
  positive: "text-[var(--q-positive)]",
  negative: "text-[var(--q-negative)]",
  warning: "text-[var(--q-warning)]",
};

const PROGRESS_TONE: Record<NonNullable<MetricCardProps["tone"]>, string> = {
  default: "bg-[var(--q-accent-signal)]",
  positive: "bg-[var(--q-positive)]",
  negative: "bg-[var(--q-negative-signal)]",
  warning: "bg-[var(--q-warning)]",
};

export function MetricCard({
  label,
  value,
  hint,
  icon,
  tone = "default",
  progressPct,
  onClick,
  actionLabel,
}: MetricCardProps) {
  const clampedPct =
    typeof progressPct === "number" && Number.isFinite(progressPct) ? Math.max(0, Math.min(100, progressPct)) : null;

  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--q-text-muted)]">
          {label}
        </span>
        {icon && (
          <span className="text-[var(--q-text-muted)]" aria-hidden="true">
            {icon}
          </span>
        )}
      </div>
      <div className={cn("q-num mt-2 text-2xl font-semibold tracking-[-0.02em] leading-none", VALUE_TONE[tone])}>
        {value}
      </div>
      {clampedPct !== null && (
        <div aria-hidden="true" className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--q-bg-inset)]">
          <div
            className={cn("h-full rounded-full transition-all", PROGRESS_TONE[tone])}
            style={{ width: `${clampedPct}%` }}
          />
        </div>
      )}
      {hint && <p className="mt-2 text-xs text-[var(--q-text-secondary)]">{hint}</p>}
    </>
  );

  const baseClass =
    "w-full text-left rounded-[var(--q-radius-lg)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-4 py-3.5 shadow-[var(--q-shadow-sm)]";

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={actionLabel || label}
        className={cn(
          baseClass,
          "cursor-pointer transition-colors hover:border-[var(--q-accent-border)] hover:bg-[var(--q-bg-elevated)]",
        )}
      >
        {inner}
      </button>
    );
  }

  return <div className={baseClass}>{inner}</div>;
}
