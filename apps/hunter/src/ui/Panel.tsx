import { clsx } from "clsx";
import { type ReactNode, useId } from "react";

interface PanelProps {
  title: string;
  /** Shown after the title. */
  count?: number;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** A named part of a page. */
export function Panel({ title, count, actions, className, children }: PanelProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={clsx("rounded-lg bg-panel", className)}>
      <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 sm:px-5">
        {/* It takes the focus when what had it is gone from the panel. */}
        <h2 id={id} tabIndex={-1} className="text-lg font-bold">
          {title}
          {count !== undefined && <span className="ml-2 font-medium text-faint">{count}</span>}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}
