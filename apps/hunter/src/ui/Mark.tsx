import { clsx } from "clsx";

/** The name, behind two blazes: the painted sign for "the trail turns here". */
export function Mark({ className }: { className?: string }) {
  return (
    <span className={clsx("inline-flex items-center gap-2.5 font-sign font-extrabold tracking-tight", className)}>
      <svg aria-hidden viewBox="0 0 14 22" className="h-[1.1em] w-auto">
        <rect x="0" y="6" width="5.5" height="14" rx="1" className="fill-blaze" />
        <rect x="8.5" y="1" width="5.5" height="14" rx="1" className="fill-blaze" />
      </svg>
      Hunter
    </span>
  );
}
