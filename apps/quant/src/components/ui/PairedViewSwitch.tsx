import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";

export interface PairedViewItem {
  to: string;
  label: string;
  icon?: ReactNode;
  active: boolean;
  badge?: string | number;
  badgeTone?: "default" | "warning" | "negative";
}

export function PairedViewSwitch({
  ariaLabel,
  items,
  className,
}: {
  ariaLabel: string;
  items: ReadonlyArray<PairedViewItem>;
  className?: string;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "inline-flex flex-wrap items-center gap-1 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-1",
        className,
      )}
    >
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          aria-current={item.active ? "page" : undefined}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-[var(--q-radius-sm)] px-3 py-1.5 text-xs font-medium transition-colors",
            item.active
              ? "border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
              : "border border-transparent text-[var(--q-text-secondary)] hover:bg-[var(--q-bg-subtle)] hover:text-[var(--q-text-primary)]",
          )}
        >
          {item.icon && (
            <span className="shrink-0" aria-hidden="true">
              {item.icon}
            </span>
          )}
          <span>{item.label}</span>
          {item.badge !== undefined && (
            <span
              className={cn(
                "q-num rounded-[var(--q-radius-xs)] px-1.5 py-0.5 text-[10px] font-semibold leading-none",
                item.badgeTone === "negative"
                  ? "bg-[var(--q-negative-fill)] text-[var(--q-on-negative)]"
                  : item.badgeTone === "warning"
                    ? "bg-[var(--q-warning-soft)] text-[var(--q-warning)]"
                    : "bg-[var(--q-bg-inset)] text-[var(--q-text-secondary)]",
              )}
            >
              {item.badge}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
