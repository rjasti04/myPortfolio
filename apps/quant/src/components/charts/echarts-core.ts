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
  heat: [string, string, string, string, string];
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
    bgSurface: readToken(style, "--q-bg-surface", isLight ? "#FFFFFF" : "#162033"),
    bgElevated: readToken(style, "--q-bg-elevated", isLight ? "#FFFFFF" : "#1C2940"),
    borderSubtle: readToken(style, "--q-border-subtle", isLight ? "#D6E0EC" : "#1E2D45"),
    borderDefault: readToken(style, "--q-border-default", isLight ? "#BCCAD9" : "#25344E"),
    textPrimary: readToken(style, "--q-text-primary", isLight ? "#0C1424" : "#F8FAFC"),
    textSecondary: readToken(style, "--q-text-secondary", isLight ? "#25344E" : "#B6C4D6"),
    textMuted: readToken(style, "--q-text-muted", isLight ? "#4A5C78" : "#99A9BD"),
    positive: readToken(style, "--q-positive", isLight ? "#066644" : "#22D38E"),
    negative: readToken(style, "--q-negative", isLight ? "#AD3200" : "#FF6D2E"),
    warning: readToken(style, "--q-warning", isLight ? "#784F00" : "#F5C542"),
    heat: [
      readToken(style, "--q-heat-0", isLight ? "#FDD9C6" : "#5B210B"),
      readToken(style, "--q-heat-1", isLight ? "#F9ECC5" : "#4A3A10"),
      readToken(style, "--q-heat-2", isLight ? "#D4E5FA" : "#1A3359"),
      readToken(style, "--q-heat-3", isLight ? "#CCEEDF" : "#124234"),
      readToken(style, "--q-heat-4", isLight ? "#A7E3C7" : "#0D5A43"),
    ],
    series: [
      readToken(style, "--q-chart-1", isLight ? "#0B54B3" : "#1D8CF8"),
      readToken(style, "--q-chart-2", isLight ? "#784F00" : "#F5C542"),
      readToken(style, "--q-chart-3", isLight ? "#066644" : "#22D38E"),
      readToken(style, "--q-chart-4", isLight ? "#AD3200" : "#FF6D2E"),
      readToken(style, "--q-chart-5", isLight ? "#5B2EC2" : "#B69BFF"),
      readToken(style, "--q-chart-6", isLight ? "#0E7490" : "#38BDF8"),
    ],
    fontSans: readToken(style, "--q-font-sans", "IBM Plex Sans Variable, system-ui, sans-serif"),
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
