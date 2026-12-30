/**
 * Tree-shaken Apache ECharts entry (ADR-038).
 *
 * Only the lazy-loaded chart components import this, so the `charts-echarts` chunk never
 * enters the initial bundle (`check:budget`). It draws on a canvas, which keeps the strict
 * `style-src 'self'` intact.
 */

import * as echarts from "echarts/core";
import { BarChart, HeatmapChart, LineChart } from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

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
  CanvasRenderer,
]);

export { echarts };

/** What a chart needs from the design tokens. Canvas cannot read CSS variables itself. */
export interface ChartPalette {
  surface: string;
  plate: string;
  rule: string;
  track: string;
  text: string;
  textSecondary: string;
  negative: string;
  heat: string[];
  /** Told apart by dash pattern as well as colour. */
  series: string[];
  font: string;
}

/** Reads the live `--q-*` tokens from `:root`, so a chart follows the theme. */
export function readChartPalette(): ChartPalette {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(`--q-${name}`).trim();
  return {
    surface: token("bg-surface"),
    plate: token("bg-plate"),
    rule: token("rule"),
    track: token("track"),
    text: token("text-primary"),
    textSecondary: token("text-secondary"),
    negative: token("negative"),
    heat: [0, 1, 2, 3, 4].map((step) => token(`heat-${step}`)),
    series: [1, 2, 3, 4].map((slot) => token(`chart-${slot}`)),
    font: token("font-sans"),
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
  root.className = "space-y-1 text-sm";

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
