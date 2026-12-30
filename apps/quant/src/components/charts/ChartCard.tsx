import { useEffect, useId, useMemo, useRef, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { usePreferences } from "@/lib/theme";
import { echarts, readChartPalette, type ChartPalette } from "./echarts-core";

export interface ChartTableColumn {
  label: string;
  align?: "start" | "end";
}

export interface ChartCardProps {
  title: string;
  /** How to read the chart. */
  description?: string;
  /** What it shows, in one or two sentences with the numbers. */
  summary: string;
  meta?: ReactNode;
  heightClass?: string;
  exportFilename?: string;
  /** Smallest width at which the drawing stays readable. Narrower screens scroll it sideways. */
  minWidthClass?: string;
  buildOption: (palette: ChartPalette) => Record<string, unknown>;
  tableColumns: ReadonlyArray<ChartTableColumn>;
  tableRows: ReadonlyArray<ReadonlyArray<string>>;
}

function canUseCanvas(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const test = document.createElement("canvas");
    return Boolean(test.getContext?.("2d"));
  } catch {
    return false;
  }
}

export function ChartCard({
  title,
  description,
  summary,
  meta,
  heightClass = "h-80",
  minWidthClass,
  exportFilename,
  buildOption,
  tableColumns,
  tableRows,
}: ChartCardProps) {
  const { theme } = usePreferences();
  const captionId = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const canvasSupported = useMemo(() => canUseCanvas(), []);

  useEffect(() => {
    if (!canvasSupported || !hostRef.current) return;
    const el = hostRef.current;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    instanceRef.current = chart;
    chart.setOption(buildOption(readChartPalette()), true);

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      chart.dispose();
      instanceRef.current = null;
    };
  }, [buildOption, canvasSupported, theme]);

  const exportPng = () => {
    const chart = instanceRef.current;
    if (!chart) return;
    const dataUrl = chart.getDataURL({
      type: "png",
      pixelRatio: 2,
      backgroundColor: readChartPalette().surface,
    });
    const link = document.createElement("a");
    link.href = dataUrl;
    const safeName = (exportFilename || title)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    link.download = `${safeName || "quant-chart"}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <figure className="min-w-0 bg-[var(--q-bg-surface)] p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-48">
          <figcaption id={captionId} className="q-display text-lg font-semibold">
            {title}
          </figcaption>
          <p className="q-num max-w-prose text-[var(--q-text-secondary)]">
            {summary}
            {description && ` ${description}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {meta}
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Download className="h-4 w-4" />}
            aria-label={`Save "${title}" as a picture`}
            onClick={exportPng}
          >
            <span className="max-sm:sr-only">Save picture</span>
          </Button>
        </div>
      </div>

      <div className="mt-4 overflow-x-auto">
        <div
          ref={hostRef}
          role="img"
          aria-labelledby={captionId}
          aria-description={summary}
          className={cn("w-full", heightClass, minWidthClass)}
        />
      </div>

      <details className="mt-3">
        <summary className="min-h-6 cursor-pointer text-sm font-medium">
          Show as a table<span className="sr-only">: {title}</span>
        </summary>
        <div className="mt-2 max-h-80 overflow-auto">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">{title}</caption>
            <thead className="sticky top-0 bg-[var(--q-bg-surface)]">
              <tr className="border-b-2 border-[var(--q-track)]">
                {tableColumns.map((col) => (
                  <th
                    key={col.label}
                    scope="col"
                    className={cn(
                      "whitespace-nowrap px-3 py-1.5 text-xs font-semibold text-[var(--q-text-secondary)] first:pl-0",
                      col.align === "end" && "text-right",
                    )}
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--q-rule)]">
              {tableRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) =>
                    cIdx === 0 ? (
                      <th key={cIdx} scope="row" className="q-num whitespace-nowrap py-1 pr-3 font-medium">
                        {cell}
                      </th>
                    ) : (
                      <td
                        key={cIdx}
                        className={cn(
                          "whitespace-nowrap px-3 py-1",
                          tableColumns[cIdx]?.align === "end" && "q-num text-right",
                        )}
                      >
                        {cell}
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
