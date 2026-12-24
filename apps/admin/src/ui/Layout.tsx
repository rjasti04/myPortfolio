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
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div className="min-w-0">
        {/* It takes the focus when a tab opens from the menu. */}
        <h1 tabIndex={-1} className="text-xl font-semibold">
          {title}
        </h1>
        {description && <p className="mt-0.5 max-w-prose text-sm text-fg-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Twelve columns from 768 px, one below. */
export function Grid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("grid grid-cols-1 gap-3 md:grid-cols-12", className)}>{children}</div>;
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

/** A named part of a tab: one raised level on the page, a hairline round it. */
export function Panel({ title, meta, actions, span = "full", isFlush = false, className, children }: PanelProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={clsx("min-w-0 rounded-lg border border-line bg-surface", SPANS[span], className)}
    >
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-3 py-1.5">
        <h2 id={titleId} tabIndex={-1} className="text-sm font-semibold">
          {title}
          {meta !== undefined && <span className="ml-2 font-normal text-fg-faint">{meta}</span>}
        </h2>
        {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
      </div>
      <div className={isFlush ? undefined : "p-3"}>{children}</div>
    </section>
  );
}
