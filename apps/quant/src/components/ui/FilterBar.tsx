import { cn } from "@/lib/cn";

export interface FilterOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

/** One choice out of a few, shown side by side. The chosen one is filled and marked pressed. */
export function FilterBar<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<FilterOption<T>>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((option) => {
        const chosen = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={chosen}
            onClick={() => onChange(option.value)}
            className={cn(
              "q-display inline-flex min-h-10 cursor-pointer items-center gap-2 px-3 text-sm font-medium",
              chosen
                ? "bg-[var(--q-track)] font-semibold text-[var(--q-bg-surface)]"
                : "text-[var(--q-text-secondary)] hover:bg-[var(--q-bg-hover)] hover:text-[var(--q-text-primary)]",
            )}
          >
            {option.label} {option.count !== undefined && <span className="q-num text-xs">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
