import { clsx } from "clsx";

export interface Bar {
  key: string;
  name: string;
  value: number;
  /** A line under it, such as how many answered. */
  detail?: string;
}

/**
 * Counts as bars. Each has its number written beside it, so that none is read by its length
 * alone: the bar only shows how it compares.
 */
export function Bars({ bars, label, tone = "brand" }: { bars: Bar[]; label: string; tone?: "brand" | "lake" }) {
  const most = Math.max(1, ...bars.map(({ value }) => value));
  return (
    <ul aria-label={label} className="space-y-3 px-4 pb-4 sm:px-5">
      {bars.map(({ key, name, value, detail }) => (
        <li key={key} className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{name}</span>
            <span className="font-sign font-bold tabular-nums">{value.toLocaleString()}</span>
          </div>
          {detail && <p className="text-xs text-soft">{detail}</p>}
          <span aria-hidden className="mt-1 block h-2 overflow-hidden rounded-full bg-line">
            <span
              className={clsx("block h-full rounded-full", tone === "brand" ? "bg-brand" : "bg-lake")}
              style={{ width: `${value > 0 ? Math.max(1, (value / most) * 100) : 0}%` }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}
