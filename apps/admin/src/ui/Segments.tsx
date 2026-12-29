import { clsx } from "clsx";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";

/** A few choices of which one is picked, side by side: the reporting window, Logs' filters. */
export function Segments({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className={clsx("flex gap-0.5", className)}>
      {children}
    </div>
  );
}

const PICKED = {
  filled: "aria-pressed:bg-accent aria-pressed:text-on-accent",
  tinted:
    "aria-pressed:bg-accent-tint aria-pressed:text-accent-fg aria-pressed:inset-ring aria-pressed:inset-ring-accent",
};

/**
 * One choice. The picked one is heavier, and filled; or tinted, as a filter is, where several
 * rows of choices would be too much orange. `aria-pressed` says it.
 */
export function Segment({
  isPicked,
  look = "filled",
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  isPicked: boolean;
  look?: keyof typeof PICKED;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      aria-pressed={isPicked}
      className={clsx(
        "inline-flex min-h-7.5 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap text-fg transition-colors duration-150 pointer-coarse:min-h-11",
        "hover:bg-hover aria-pressed:font-semibold",
        PICKED[look],
        className,
      )}
      {...rest}
    />
  );
}
