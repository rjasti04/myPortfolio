import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface FactItem {
  label: string;
  value: ReactNode;
  key?: string;
  /** Sits beside the label, such as a glossary button. */
  aside?: ReactNode;
}

/** Named values in a grid: a small label over each value. */
export function Facts({ items, className }: { items: readonly FactItem[]; className?: string }) {
  return (
    // Labels in one row share a height, so a label of two lines does not push its value out of line.
    <dl className={cn("grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4", className)}>
      {items.map((item) => (
        <div key={item.key ?? item.label} className="row-span-2 grid min-w-0 grid-rows-subgrid gap-y-0">
          <dt className="flex min-h-6 items-center gap-1 self-end text-xs text-[var(--q-text-secondary)]">
            {item.label}
            {item.aside}
          </dt>
          <dd className="q-num break-words font-medium">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
