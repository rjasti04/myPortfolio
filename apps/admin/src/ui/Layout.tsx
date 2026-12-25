import { clsx } from "clsx";
import { type ReactNode, useId } from "react";

/** A tab's title, its one `h1`, and what acts on the whole tab. */
export function PageHead({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-2.5">
      <div className="min-w-0">
        {/* It takes the focus when a tab opens from the menu. */}
        <h1 tabIndex={-1} className="text-2xl font-semibold tracking-tight text-fg">
          {title}
        </h1>
        {description && <p className="mt-1 max-w-prose text-sm text-fg-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Twelve columns from 768 px, one below. */
export function Grid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("grid grid-cols-1 gap-4 md:grid-cols-12", className)}>{children}</div>;
}

const SPANS = {
  full: "md:col-span-12",
  "two-thirds": "md:col-span-8",
  half: "md:col-span-6",
  third: "md:col-span-4",
  quarter: "md:col-span-3",
} as const;

export type Span = keyof typeof SPANS;

interface PanelProps {
  title: string;
  /** Beside the title: a count, a unit, the window it covers. */
  meta?: ReactNode;
  actions?: ReactNode;
  /** Its width in a `Grid`. */
  span?: Span;
  /** No padding around the body, for a table that runs to the edges. */
  isFlush?: boolean;
  className?: string;
  children: ReactNode;
}

/** A named instrument bay: elevated matte surface, structured header band, crisp hairline. */
export function Panel({ title, meta, actions, span = "full", isFlush = false, className, children }: PanelProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={clsx(
        "min-w-0 overflow-hidden rounded-xl border border-line bg-surface shadow-panel",
        SPANS[span],
        className,
      )}
    >
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line bg-sunken/50 px-4 py-2">
        <h2
          id={titleId}
          tabIndex={-1}
          className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold tracking-tight text-fg"
        >
          {title}
          {meta !== undefined && (
            <span className="rounded-md bg-surface px-2 py-0.5 font-mono text-[11px] font-medium text-fg-soft ring-1 ring-line">
              {meta}
            </span>
          )}
        </h2>
        {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
      </div>
      <div className={isFlush ? undefined : "p-4"}>{children}</div>
    </section>
  );
}
