/**
 * Tree-shaken Apache ECharts entry (ADR-038, R17).
 *
 * Only imported by lazy-loaded PR 3/4 chart components so the `charts-echarts`
 * async chunk never enters the initial JS entry bundle (`check:budget`).
 * Uses the Canvas renderer exclusively to keep strict `style-src 'self'` intact.
 */

import * as echarts from "echarts/core";
import { BarChart, HeatmapChart, LineChart } from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { QuantTheme } from "@/lib/theme";

echarts.use([
  LineChart,
  BarChart,
  HeatmapChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  VisualMapComponent,
  MarkLineComponent,
  MarkAreaComponent,
  CanvasRenderer,
]);

export { echarts };
export type EChartsOption = echarts.ComposeOption<Record<string, unknown>>;

export interface ChartPalette {
  bgSurface: string;
  bgElevated: string;
  borderSubtle: string;
  borderDefault: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  positive: string;
  negative: string;
  warning: string;
  series: [string, string, string, string, string, string];
  fontSans: string;
  fontMono: string;
}

function readToken(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const value = style?.getPropertyValue(name)?.trim();
  return value || fallback;
}

/** Reads live `--q-*` tokens from `:root` so charts adapt automatically to dark/light mode. */
export function readChartPalette(theme: QuantTheme): ChartPalette {
  const style =
    typeof window !== "undefined" && typeof getComputedStyle === "function"
      ? getComputedStyle(document.documentElement)
      : null;
  const isLight = theme === "light";

  return {
    bgSurface: readToken(style, "--q-bg-surface", isLight ? "#FFFFFF" : "#0F1624"),
    bgElevated: readToken(style, "--q-bg-elevated", isLight ? "#F1F5F9" : "#161F32"),
    borderSubtle: readToken(style, "--q-border-subtle", isLight ? "#E2E8F0" : "#1E293B"),
    borderDefault: readToken(style, "--q-border-default", isLight ? "#CBD5E1" : "#2B3952"),
    textPrimary: readToken(style, "--q-text-primary", isLight ? "#0F172A" : "#E8EEF8"),
    textSecondary: readToken(style, "--q-text-secondary", isLight ? "#475569" : "#94A3B8"),
    textMuted: readToken(style, "--q-text-muted", isLight ? "#64748B" : "#6B7B93"),
    positive: readToken(style, "--q-positive", isLight ? "#047857" : "#10B981"),
    negative: readToken(style, "--q-negative", isLight ? "#B91C1C" : "#EF4444"),
    warning: readToken(style, "--q-warning", isLight ? "#B45309" : "#F59E0B"),
    series: [
      readToken(style, "--q-chart-1", isLight ? "#0284C7" : "#38BDF8"),
      readToken(style, "--q-chart-2", isLight ? "#7C3AED" : "#A78BFA"),
      readToken(style, "--q-chart-3", isLight ? "#059669" : "#34D399"),
      readToken(style, "--q-chart-4", isLight ? "#D97706" : "#FBBF24"),
      readToken(style, "--q-chart-5", isLight ? "#DC2626" : "#F87171"),
      readToken(style, "--q-chart-6", isLight ? "#0D9488" : "#2DD4BF"),
    ],
    fontSans: readToken(style, "--q-font-sans", "Inter Variable, system-ui, sans-serif"),
    fontMono: readToken(style, "--q-font-mono", "JetBrains Mono Variable, monospace"),
  };
}

/**
 * XSS-safe tooltip DOM builder using strictly `createElement` + `textContent`.
 * Never builds an HTML string from server/user-controlled labels.
 */
export function buildTooltipNode(
  title: string,
  rows: ReadonlyArray<{ label: string; value: string; color?: string }>,
): HTMLElement {
  const root = document.createElement("div");
  root.className = "space-y-1 text-xs";

  const heading = document.createElement("div");
  heading.className = "q-num font-semibold";
  heading.textContent = title;
  root.appendChild(heading);

  for (const row of rows) {
    const line = document.createElement("div");
    line.className = "flex items-center justify-between gap-4";

    const left = document.createElement("span");
    left.className = "inline-flex items-center gap-1.5";

    if (row.color) {
      const swatch = document.createElement("span");
      swatch.style.display = "inline-block";
      swatch.style.width = "8px";
      swatch.style.height = "8px";
      swatch.style.borderRadius = "9999px";
      swatch.style.backgroundColor = row.color;
      left.appendChild(swatch);
    }

    const labelEl = document.createElement("span");
    labelEl.textContent = row.label;
    left.appendChild(labelEl);

    const valEl = document.createElement("span");
    valEl.className = "q-num font-medium";
    valEl.textContent = row.value;

    line.appendChild(left);
    line.appendChild(valEl);
    root.appendChild(line);
  }

  return root;
}
