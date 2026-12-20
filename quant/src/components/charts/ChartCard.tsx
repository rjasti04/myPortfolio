import { useEffect, useId, useMemo, useRef, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { usePreferences, type QuantTheme } from "@/lib/theme";
import { echarts, readChartPalette, type ChartPalette } from "./echarts-core";

export interface ChartTableColumn {
  label: string;
  align?: "start" | "end";
}

export interface ChartCardProps {
  title: string;
  description?: string;
  summary: string;
  meta?: ReactNode;
  heightClass?: string;
  exportFilename?: string;
  buildOption: (palette: ChartPalette, theme: QuantTheme) => Record<string, unknown>;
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
  heightClass = "h-72",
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
    const palette = readChartPalette(theme);
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    instanceRef.current = chart;
    chart.setOption(buildOption(palette, theme), true);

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
    const palette = readChartPalette(theme);
    const dataUrl = chart.getDataURL({
      type: "png",
      pixelRatio: 2,
      backgroundColor: palette.bgSurface,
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
    <figure className="rounded-[var(--q-radius-lg)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] shadow-[var(--q-shadow-sm)]">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--q-border-subtle)] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <figcaption
              id={captionId}
              className="text-sm font-semibold tracking-[-0.01em] text-[var(--q-text-primary)]"
            >
              {title}
            </figcaption>
            {meta}
          </div>
          {description && (
            <p className="mt-0.5 text-xs text-[var(--q-text-muted)]">{description}</p>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          leftIcon={<Download className="h-3.5 w-3.5" />}
          aria-label={`Export ${title} as PNG`}
          onClick={exportPng}
        >
          PNG
        </Button>
      </div>

      <div className="p-4 space-y-3">
        <div
          ref={hostRef}
          role="img"
          aria-labelledby={captionId}
          aria-description={summary}
          className={cn("w-full", heightClass)}
        />

        <p className="text-xs text-[var(--q-text-secondary)]">{summary}</p>

        <details className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]">
            Data table: {title} ({tableRows.length} rows)
          </summary>
          <div className="mt-2 max-h-64 overflow-auto">
            <table className="w-full border-collapse text-left">
              <caption className="sr-only">{title} data table</caption>
              <thead>
                <tr className="border-b border-[var(--q-border-default)]">
                  {tableColumns.map((col) => (
                    <th
                      key={col.label}
                      scope="col"
                      className={cn(
                        "whitespace-nowrap px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--q-text-muted)]",
                        col.align === "end" && "text-right"
                      )}
                    >
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--q-border-subtle)]">
                {tableRows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => {
                      const alignEnd = tableColumns[cIdx]?.align === "end";
                      return cIdx === 0 ? (
                        <th
                          key={cIdx}
                          scope="row"
                          className="q-num whitespace-nowrap px-2.5 py-1 font-medium text-[var(--q-text-primary)]"
                        >
                          {cell}
                        </th>
                      ) : (
                        <td
                          key={cIdx}
                          className={cn(
                            "whitespace-nowrap px-2.5 py-1 text-[var(--q-text-secondary)]",
                            alignEnd && "q-num text-right"
                          )}
                        >
                          {cell}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </figure>
  );
}
