import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A flat panel. Panels sit on the canvas, never inside another panel. */
export function Card({ className, ...props }: ComponentProps<"section">) {
  return <section className={cn("min-w-0 bg-[var(--q-bg-surface)]", className)} {...props} />;
}

export function CardHeader({
  title,
  description,
  meta,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 pt-5", className)}>
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-lg">{title}</h2>
          {meta !== undefined && meta !== null && (
            <span className="q-num text-xs text-[var(--q-text-secondary)]">{meta}</span>
          )}
        </div>
        {description && <p className="mt-1 max-w-prose text-[var(--q-text-secondary)]">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-5", className)} {...props} />;
}

export type FigureTone = "default" | "positive" | "negative" | "warning";

export interface MetricCardProps {
  label: ReactNode;
  value: string;
  hint?: ReactNode;
  tone?: FigureTone;
  progressPct?: number | null;
  onClick?: () => void;
  actionLabel?: string;
  className?: string;
}

const VALUE_TONE: Record<FigureTone, string> = {
  default: "",
  positive: "text-[var(--q-positive)]",
  negative: "text-[var(--q-negative)]",
  warning: "text-[var(--q-warning)]",
};

/** One figure: what it is, the number, and what to compare it with. */
export function MetricCard({
  label,
  value,
  hint,
  tone = "default",
  progressPct,
  onClick,
  actionLabel,
  className,
}: MetricCardProps) {
  const used =
    typeof progressPct === "number" && Number.isFinite(progressPct) ? Math.max(0, Math.min(100, progressPct)) : null;

  const inner = (
    <>
      <span className="flex min-h-6 items-center gap-1 font-sans text-xs text-[var(--q-text-secondary)]">{label}</span>
      <span className={cn("q-display q-num block text-xl font-semibold", VALUE_TONE[tone])}>{value}</span>
      {used !== null && (
        <span aria-hidden="true" className="mt-1.5 mb-1 block h-[5px] bg-[var(--q-rule)]">
          <span className="block h-full bg-[var(--q-track)]" style={{ width: `${used}%` }} />
        </span>
      )}
      {hint && <span className="block font-sans text-xs text-[var(--q-text-secondary)]">{hint}</span>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={actionLabel}
        className={cn(
          "block w-full cursor-pointer text-left font-normal underline-offset-4 hover:[&>span:first-child]:underline",
          className,
        )}
      >
        {inner}
      </button>
    );
  }

  return <div className={cn("min-w-0", className)}>{inner}</div>;
}

/** A row of figures on one panel, so they read as a set. */
export function Figures({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-x-8 gap-y-5 bg-[var(--q-bg-surface)] p-5 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none",
        className,
      )}
      {...props}
    />
  );
}
