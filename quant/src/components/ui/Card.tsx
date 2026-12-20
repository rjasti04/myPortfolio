import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <section
      className={cn(
        "rounded-[var(--q-radius-lg)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] shadow-[var(--q-shadow-sm)]",
        className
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
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {icon && (
            <span className="inline-flex text-[var(--q-text-muted)] shrink-0" aria-hidden="true">
              {icon}
            </span>
          )}
          <h2 className="text-sm font-semibold text-[var(--q-text-primary)] tracking-[-0.01em] truncate">
            {title}
          </h2>
          {meta !== undefined && meta !== null && (
            <span className="q-num rounded-[var(--q-radius-full)] bg-[var(--q-bg-subtle)] px-2 py-0.5 text-xs text-[var(--q-text-secondary)]">
              {meta}
            </span>
          )}
        </div>
        {description && (
          <p className="mt-0.5 text-xs text-[var(--q-text-muted)]">{description}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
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
  onClick?: () => void;
  actionLabel?: string;
}

const VALUE_TONE: Record<NonNullable<MetricCardProps["tone"]>, string> = {
  default: "text-[var(--q-text-primary)]",
  positive: "text-[var(--q-positive)]",
  negative: "text-[var(--q-negative)]",
  warning: "text-[var(--q-warning)]",
};

export function MetricCard({
  label,
  value,
  hint,
  icon,
  tone = "default",
  onClick,
  actionLabel,
}: MetricCardProps) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
          {label}
        </span>
        {icon && (
          <span className="text-[var(--q-text-muted)]" aria-hidden="true">
            {icon}
          </span>
        )}
      </div>
      <div className={cn("q-num mt-2 text-xl font-semibold tracking-[-0.02em]", VALUE_TONE[tone])}>
        {value}
      </div>
      {hint && <p className="mt-1 text-xs text-[var(--q-text-secondary)]">{hint}</p>}
    </>
  );

  const baseClass =
    "w-full text-left rounded-[var(--q-radius-lg)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] px-4 py-3.5 shadow-[var(--q-shadow-sm)]";

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={actionLabel || label}
        className={cn(
          baseClass,
          "cursor-pointer transition-colors hover:border-[var(--q-border-strong)] hover:bg-[var(--q-bg-elevated)]"
        )}
      >
        {inner}
      </button>
    );
  }

  return <div className={baseClass}>{inner}</div>;
}
