import { clsx } from "clsx";
import { type ReactNode, useId } from "react";

interface PanelProps {
  title: string;
  /** Beside the title: a count, a unit, what the figures cover. */
  meta?: ReactNode;
  /** What the panel is, in a sentence: beside the title too, but no part of its name. */
  description?: string;
  /** At the other end of the title's line: filters, a switch, a figure of the whole. */
  actions?: ReactNode;
  /** The body runs to the card's edges, under a line: a table, or rows with lines of their own. */
  isFlush?: boolean;
  className?: string;
  children: ReactNode;
}

/** A named card: its title, count and controls on one line, then its body. It holds no other card. */
export function Panel({ title, meta, description, actions, isFlush = false, className, children }: PanelProps) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={clsx("card flex flex-col", isFlush && "overflow-clip", className)}>
      <div
        className={clsx(
          "flex flex-wrap items-center gap-x-6 gap-y-3 px-4 pt-3.5 sm:px-5 sm:pt-4",
          isFlush && "border-b border-line pb-3.5",
        )}
      >
        <div className="mr-auto flex flex-wrap items-baseline gap-x-2">
          <h2
            id={titleId}
            tabIndex={-1}
            className="flex flex-wrap items-baseline gap-x-2 text-lg font-semibold text-fg"
          >
            {title}
            {meta !== undefined && <span className="text-sm font-normal text-fg-soft">{meta}</span>}
          </h2>
          {description && <p className="text-sm text-fg-soft">{description}</p>}
        </div>
        {actions}
      </div>
      <div className={clsx("flex flex-1 flex-col", !isFlush && "px-4 pt-3 pb-4 sm:px-5 sm:pb-5")}>{children}</div>
    </section>
  );
}
