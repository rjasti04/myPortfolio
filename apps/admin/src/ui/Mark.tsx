import { clsx } from "clsx";

/** Three columns, the tallest in the accent: the admin page's mark, drawn from tokens. */
export function Mark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={clsx("inline-flex h-4 items-end gap-0.5", className)}>
      <span className="h-2 w-1 rounded-[1px] bg-fg-faint" />
      <span className="h-3 w-1 rounded-[1px] bg-fg-faint" />
      <span className="h-4 w-1 rounded-[1px] bg-accent" />
    </span>
  );
}
