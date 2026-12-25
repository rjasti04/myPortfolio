import { clsx } from "clsx";

/** Three signal-meter columns, the tallest lit in the signal accent: Admin's instrument mark. */
export function Mark({ isOnRail = false, className }: { isOnRail?: boolean; className?: string }) {
  return (
    <span aria-hidden className={clsx("inline-flex h-4 items-end gap-[2.5px]", className)}>
      <span className={clsx("h-2 w-1 rounded-[1px]", isOnRail ? "bg-rail-soft" : "bg-fg-faint")} />
      <span className={clsx("h-3 w-1 rounded-[1px]", isOnRail ? "bg-rail-soft" : "bg-fg-faint")} />
      <span className={clsx("h-4 w-1 rounded-[1px]", isOnRail ? "bg-rail-accent" : "bg-accent")} />
    </span>
  );
}
