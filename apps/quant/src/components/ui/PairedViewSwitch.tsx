import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";

export interface PairedViewItem {
  to: string;
  label: string;
  active: boolean;
  badge?: string | number;
}

/** Second level of navigation: the pages that share one masthead item. */
export function PairedViewSwitch({ ariaLabel, items }: { ariaLabel: string; items: ReadonlyArray<PairedViewItem> }) {
  return (
    <nav aria-label={ariaLabel} className="flex gap-3 overflow-x-auto border-b border-[var(--q-rule)]">
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          aria-current={item.active ? "page" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center gap-2 whitespace-nowrap border-b-[3px] px-1.5 text-base font-medium",
            item.active
              ? "border-[var(--q-track)] font-semibold"
              : "border-transparent text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]",
          )}
        >
          {item.label}
          {item.badge !== undefined && (
            <span className="q-num bg-[var(--q-bg-hover)] px-1.5 text-xs font-semibold text-[var(--q-text-primary)]">
              {item.badge}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
