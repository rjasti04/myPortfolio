import type { ReactNode } from "react";

/** One title, one line of help, one row of actions. */
export function PageHeader({
  title,
  description,
  crumb,
  meta,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  crumb?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div className="min-w-0 max-w-3xl">
        {crumb && <div className="mb-1 text-xs text-[var(--q-text-secondary)]">{crumb}</div>}
        <h1 className="text-xl break-words sm:text-2xl">{title}</h1>
        {description && <p className="mt-2 text-[var(--q-text-secondary)]">{description}</p>}
        {meta && <div className="mt-3 flex flex-wrap items-center gap-2">{meta}</div>}
      </div>
      {actions && (
        // On a phone a borderless first button starts where the text does.
        <div className="flex flex-wrap items-center gap-2 max-sm:[&>.border-transparent:first-child]:-ml-4.5">
          {actions}
        </div>
      )}
    </div>
  );
}
