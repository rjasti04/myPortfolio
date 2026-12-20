import { useCallback, useMemo } from "react";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/States";
import {
  computeMonthlyAnnualReturns,
  isFiniteNumber,
  type AlignedComparisonSeries,
} from "@/lib/analytics";
import { fmtMoney, fmtNum, fmtPct, fmtSignedPct, humanize } from "@/lib/format";
import { ChartCard } from "./ChartCard";
import { buildTooltipNode, type ChartPalette } from "./echarts-core";

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
  "Annual",
] as const;

const SERIES_DASHES: ReadonlyArray<"solid" | "dashed" | "dotted" | number[]> = [
  "solid",
  "dashed",
  "dotted",
  [8, 3, 2, 3],
];

function tooltipContainerStyle(palette: ChartPalette) {
  return {
    backgroundColor: palette.bgElevated,
    borderColor: palette.borderDefault,
    borderWidth: 1,
    textStyle: { color: palette.textPrimary, fontFamily: palette.fontSans, fontSize: 12 },
  };
}

// --- 1. Equity & Frictionless NAV Curve ---

export function EquityCurveChart({
  dates,
  nav,
  frictionlessNav,
}: {
  dates?: string[];
  nav?: number[];
  frictionlessNav?: number[];
}) {
  const valid = Boolean(dates && nav && dates.length >= 2 && nav.some(isFiniteNumber));

  const buildOption = useCallback(
    (palette: ChartPalette) => ({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 56, right: 20, top: 36, bottom: 52 },
      tooltip: {
        trigger: "axis",
        ...tooltipContainerStyle(palette),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const first = list[0] as { axisValueLabel?: string } | undefined;
          return buildTooltipNode(
            String(first?.axisValueLabel ?? ""),
            list.map((item) => {
              const p = item as { seriesName?: string; value?: unknown; color?: string };
              return {
                label: String(p.seriesName ?? ""),
                value: isFiniteNumber(p.value) ? fmtNum(p.value, 3) : "—",
                color: typeof p.color === "string" ? p.color : undefined,
              };
            })
          );
        },
      },
      legend: {
        top: 4,
        left: 0,
        textStyle: { color: palette.textSecondary, fontFamily: palette.fontSans, fontSize: 12 },
      },
      dataZoom: [
        { type: "inside", xAxisIndex: 0 },
        {
          type: "slider",
          xAxisIndex: 0,
          height: 18,
          bottom: 6,
          borderColor: palette.borderSubtle,
          textStyle: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 10 },
        },
      ],
      xAxis: {
        type: "category",
        data: dates ?? [],
        axisLine: { lineStyle: { color: palette.borderDefault } },
        axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: palette.borderSubtle } },
        axisLabel: {
          color: palette.textMuted,
          fontFamily: palette.fontMono,
          fontSize: 11,
          formatter: (v: number) => fmtNum(v, 2),
        },
      },
      series: [
        {
          name: "Net NAV",
          type: "line",
          showSymbol: false,
          data: nav ?? [],
          lineStyle: { width: 2, color: palette.series[0], type: "solid" },
          itemStyle: { color: palette.series[0] },
        },
        ...(frictionlessNav && frictionlessNav.some(isFiniteNumber)
          ? [
              {
                name: "Frictionless NAV",
                type: "line",
                showSymbol: false,
                data: frictionlessNav,
                lineStyle: { width: 1.75, color: palette.series[1], type: "dashed" },
                itemStyle: { color: palette.series[1] },
              },
            ]
          : []),
      ],
    }),
    [dates, frictionlessNav, nav]
  );

  const tableRows = useMemo(() => {
    if (!dates || !nav) return [];
    const hasFrict = Boolean(frictionlessNav && frictionlessNav.some(isFiniteNumber));
    return dates.map((d, i) =>
      hasFrict
        ? [d, fmtNum(nav[i], 3), fmtNum(frictionlessNav?.[i], 3)]
        : [d, fmtNum(nav[i], 3)]
    );
  }, [dates, frictionlessNav, nav]);

  if (!valid) {
    return <EmptyState title="No weekly equity curve" description="Weekly NAV series was not recorded for this run." />;
  }

  const hasFrict = Boolean(frictionlessNav && frictionlessNav.some(isFiniteNumber));
  const lastNet = [...(nav ?? [])].reverse().find(isFiniteNumber);
  const lastFrict = hasFrict ? [...(frictionlessNav ?? [])].reverse().find(isFiniteNumber) : null;
  const summary = `${dates![0]} to ${dates![dates!.length - 1]} (${dates!.length} weekly points). Net NAV ends at ${fmtNum(lastNet, 3)}${lastFrict !== null ? `; Frictionless NAV ends at ${fmtNum(lastFrict, 3)}` : ""}.`;

  return (
    <ChartCard
      title="Equity Curve (Net vs Frictionless NAV)"
      description="Solid line = net of costs; dashed line = frictionless pre-cost NAV."
      summary={summary}
      exportFilename="quant-equity-curve"
      buildOption={buildOption}
      tableColumns={
        hasFrict
          ? [
              { label: "Date" },
              { label: "Net NAV", align: "end" },
              { label: "Frictionless NAV", align: "end" },
            ]
          : [{ label: "Date" }, { label: "Net NAV", align: "end" }]
      }
      tableRows={tableRows}
    />
  );
}

// --- 2. Underwater Drawdown ---

export function DrawdownChart({
  dates,
  drawdown,
}: {
  dates?: string[];
  drawdown?: number[];
}) {
  // Backend stores drawdowns as non-negative magnitudes (or negative in older fixtures).
  // Display underwater strictly <= 0 so peak-to-trough depth reads intuitively downward.
  const underwater = useMemo(
    () =>
      (drawdown ?? []).map((v) =>
        isFiniteNumber(v) ? (v > 0 ? -v : v) : null
      ),
    [drawdown]
  );

  const valid = Boolean(dates && dates.length >= 2 && underwater.some(isFiniteNumber));

  const buildOption = useCallback(
    (palette: ChartPalette) => ({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 56, right: 20, top: 20, bottom: 52 },
      tooltip: {
        trigger: "axis",
        ...tooltipContainerStyle(palette),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const p = list[0] as { axisValueLabel?: string; value?: unknown } | undefined;
          return buildTooltipNode(String(p?.axisValueLabel ?? ""), [
            {
              label: "Drawdown",
              value: isFiniteNumber(p?.value) ? fmtPct(p.value, 2) : "—",
              color: palette.negative,
            },
          ]);
        },
      },
      dataZoom: [
        { type: "inside", xAxisIndex: 0 },
        {
          type: "slider",
          xAxisIndex: 0,
          height: 18,
          bottom: 6,
          borderColor: palette.borderSubtle,
          textStyle: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 10 },
        },
      ],
      xAxis: {
        type: "category",
        data: dates ?? [],
        axisLine: { lineStyle: { color: palette.borderDefault } },
        axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        max: 0,
        splitLine: { lineStyle: { color: palette.borderSubtle } },
        axisLabel: {
          color: palette.textMuted,
          fontFamily: palette.fontMono,
          fontSize: 11,
          formatter: (v: number) => fmtPct(v, 0),
        },
      },
      series: [
        {
          name: "Underwater Drawdown",
          type: "line",
          showSymbol: false,
          data: underwater,
          lineStyle: { width: 1.75, color: palette.negative },
          itemStyle: { color: palette.negative },
          areaStyle: { color: palette.negative, opacity: 0.16 },
        },
      ],
    }),
    [dates, underwater]
  );

  const tableRows = useMemo(
    () => (dates ?? []).map((d, i) => [d, fmtPct(underwater[i], 2)]),
    [dates, underwater]
  );

  if (!valid) {
    return <EmptyState title="No drawdown series" description="Underwater drawdown points were not recorded." />;
  }

  const deepest = Math.min(...underwater.filter(isFiniteNumber));
  const summary = `Deepest weekly underwater drawdown: ${fmtPct(deepest, 2)} across ${dates!.length} observations.`;

  return (
    <ChartCard
      title="Underwater Drawdown"
      description="Peak-to-trough decline from running high-water mark."
      summary={summary}
      heightClass="h-60"
      exportFilename="quant-drawdown"
      buildOption={buildOption}
      tableColumns={[
        { label: "Date" },
        { label: "Drawdown", align: "end" },
      ]}
      tableRows={tableRows}
    />
  );
}

// --- 3. Rolling 36-Month Sharpe ---

export interface RollingSharpePoint {
  month: string;
  sharpe: number | null;
}

export function RollingSharpeChart({
  points,
  positiveShare,
}: {
  points: ReadonlyArray<RollingSharpePoint>;
  positiveShare?: number | null;
}) {
  const valid = points.length >= 2 && points.some((p) => isFiniteNumber(p.sharpe));

  const buildOption = useCallback(
    (palette: ChartPalette) => ({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 52, right: 20, top: 24, bottom: 52 },
      tooltip: {
        trigger: "axis",
        ...tooltipContainerStyle(palette),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const p = list[0] as { axisValueLabel?: string; value?: unknown } | undefined;
          return buildTooltipNode(String(p?.axisValueLabel ?? ""), [
            {
              label: "36m Rolling Sharpe",
              value: isFiniteNumber(p?.value) ? fmtNum(p.value, 2) : "—",
              color: palette.series[0],
            },
          ]);
        },
      },
      dataZoom: [
        { type: "inside", xAxisIndex: 0 },
        {
          type: "slider",
          xAxisIndex: 0,
          height: 18,
          bottom: 6,
          borderColor: palette.borderSubtle,
          textStyle: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 10 },
        },
      ],
      xAxis: {
        type: "category",
        data: points.map((p) => p.month),
        axisLine: { lineStyle: { color: palette.borderDefault } },
        axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: palette.borderSubtle } },
        axisLabel: {
          color: palette.textMuted,
          fontFamily: palette.fontMono,
          fontSize: 11,
          formatter: (v: number) => fmtNum(v, 1),
        },
      },
      series: [
        {
          name: "Rolling 36m Sharpe",
          type: "line",
          showSymbol: false,
          data: points.map((p) => p.sharpe),
          lineStyle: { width: 2, color: palette.series[0] },
          itemStyle: { color: palette.series[0] },
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: palette.textMuted, type: "dashed", width: 1 },
            data: [{ yAxis: 0, name: "Zero" }],
          },
        },
      ],
    }),
    [points]
  );

  const tableRows = useMemo(
    () => points.map((p) => [p.month, fmtNum(p.sharpe, 2)]),
    [points]
  );

  if (!valid) {
    return (
      <EmptyState
        title="No 36-month rolling Sharpe series"
        description="Requires at least 36 monthly return observations."
      />
    );
  }

  const vals = points.map((p) => p.sharpe).filter(isFiniteNumber);
  const summary = `Rolling 36-month Sharpe spans ${points[0]!.month} to ${points[points.length - 1]!.month}: min ${fmtNum(Math.min(...vals), 2)}, max ${fmtNum(Math.max(...vals), 2)}${isFiniteNumber(positiveShare) ? `, positive in ${fmtPct(positiveShare, 0)} of windows` : ""}.`;

  return (
    <ChartCard
      title="Rolling 36-Month Sharpe"
      description="Trailing 3-year annualised excess Sharpe with zero reference line."
      summary={summary}
      meta={
        isFiniteNumber(positiveShare) ? (
          <Badge tone={positiveShare >= 0.7 ? "positive" : "warning"}>
            {fmtPct(positiveShare, 0)} positive windows
          </Badge>
        ) : undefined
      }
      heightClass="h-64"
      exportFilename="quant-rolling-sharpe"
      buildOption={buildOption}
      tableColumns={[
        { label: "Month" },
        { label: "Rolling 36m Sharpe", align: "end" },
      ]}
      tableRows={tableRows}
    />
  );
}

// --- 4. Monthly & Annual Returns Grid ---

export function MonthlyReturnsChart({
  dates,
  nav,
}: {
  dates?: string[];
  nav?: number[];
}) {
  const rows = useMemo(() => computeMonthlyAnnualReturns(dates, nav), [dates, nav]);

  const buildOption = useCallback(
    (palette: ChartPalette) => {
      const years = rows.map((r) => String(r.year));
      const cells: Array<[number, number, number | "-"]> = [];
      let maxAbs = 0.05;

      rows.forEach((row, yIdx) => {
        row.months.forEach((val, mIdx) => {
          if (val !== null) {
            maxAbs = Math.max(maxAbs, Math.abs(val));
            cells.push([mIdx, yIdx, Number((val * 100).toFixed(2))]);
          }
        });
        if (row.annual !== null) {
          cells.push([12, yIdx, Number((row.annual * 100).toFixed(2))]);
        }
      });

      const bound = Math.min(25, Math.ceil(maxAbs * 100));

      return {
        animation: false,
        backgroundColor: "transparent",
        grid: { left: 52, right: 16, top: 16, bottom: 48 },
        tooltip: {
          position: "top",
          ...tooltipContainerStyle(palette),
          formatter: (param: unknown) => {
            const p = param as { value?: [number, number, number] };
            const [colIdx, rowIdx, pct] = p.value ?? [0, 0, 0];
            const yr = years[rowIdx] ?? "";
            const col = MONTH_LABELS[colIdx] ?? "";
            return buildTooltipNode(`${yr} · ${col}`, [
              {
                label: "Return",
                value: `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`,
                color: pct >= 0 ? palette.positive : palette.negative,
              },
            ]);
          },
        },
        xAxis: {
          type: "category",
          data: [...MONTH_LABELS],
          splitArea: { show: false },
          axisLine: { lineStyle: { color: palette.borderDefault } },
          axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
        },
        yAxis: {
          type: "category",
          data: years,
          inverse: true,
          axisLine: { lineStyle: { color: palette.borderDefault } },
          axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
        },
        visualMap: {
          min: -bound,
          max: bound,
          calculable: false,
          orient: "horizontal",
          left: "center",
          bottom: 4,
          itemHeight: 140,
          itemWidth: 10,
          textStyle: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 10 },
          inRange: {
            color: [palette.negative, palette.bgElevated, palette.positive],
          },
          formatter: (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}%`,
        },
        series: [
          {
            name: "Monthly Return",
            type: "heatmap",
            data: cells,
            label: {
              show: true,
              fontFamily: palette.fontMono,
              fontSize: 10,
              color: palette.textPrimary,
              formatter: (p: { value?: [number, number, number] }) => {
                const v = p.value?.[2];
                return typeof v === "number" ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}` : "";
              },
            },
            itemStyle: {
              borderColor: palette.bgSurface,
              borderWidth: 2,
              borderRadius: 3,
            },
          },
        ],
      };
    },
    [rows]
  );

  const tableRows = useMemo(
    () =>
      rows.map((r) => [
        String(r.year),
        ...r.months.map((v) => fmtSignedPct(v, 2)),
        fmtSignedPct(r.annual, 2),
      ]),
    [rows]
  );

  if (rows.length === 0) {
    return (
      <EmptyState
        title="No monthly returns grid"
        description="Insufficient weekly NAV observations to derive calendar monthly returns."
      />
    );
  }

  const annuals = rows.map((r) => r.annual).filter(isFiniteNumber);
  const posYears = annuals.filter((v) => v > 0).length;
  const summary = `Calendar returns across ${rows.length} years (${rows[0]!.year}–${rows[rows.length - 1]!.year}); ${posYears} of ${annuals.length} years positive.`;

  return (
    <ChartCard
      title="Monthly & Annual Returns (%)"
      description="Derived from month-end weekly NAV points. Every cell prints its signed percentage."
      summary={summary}
      heightClass={rows.length > 8 ? "h-96" : "h-72"}
      exportFilename="quant-monthly-returns"
      buildOption={buildOption}
      tableColumns={[
        { label: "Year" },
        ...MONTH_LABELS.map((m) => ({ label: m, align: "end" as const })),
      ]}
      tableRows={tableRows}
    />
  );
}

// --- 5. Sensitivity Tornado Bars ---

export interface TornadoRow {
  param: string;
  metric?: string;
  values?: unknown[];
  r: Array<number | null>;
  passed?: boolean;
}

export function SensitivityTornadoChart({ rows }: { rows: ReadonlyArray<TornadoRow> }) {
  const usable = useMemo(
    () => rows.filter((row) => Array.isArray(row.r) && row.r.some(isFiniteNumber)),
    [rows]
  );

  const buildOption = useCallback(
    (palette: ChartPalette) => {
      const labels = usable.map(
        (row) => `${humanize(row.param)}${row.passed === false ? " (FAILED)" : ""}`
      );
      const mins = usable.map((row) => Math.min(...row.r.filter(isFiniteNumber)));
      const spans = usable.map((row, i) => {
        const hi = Math.max(...row.r.filter(isFiniteNumber));
        return Math.max(0.02, hi - mins[i]!);
      });
      const allVals = usable.flatMap((row) => row.r.filter(isFiniteNumber));
      const xMin = Math.min(0, ...allVals, 1);
      const xMax = Math.max(1.5, ...allVals);

      return {
        animation: false,
        backgroundColor: "transparent",
        grid: { left: 160, right: 24, top: 20, bottom: 36 },
        tooltip: {
          trigger: "axis",
          axisPointer: { type: "shadow" },
          ...tooltipContainerStyle(palette),
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : [];
            const first = list[0] as { dataIndex?: number } | undefined;
            const idx = first?.dataIndex ?? 0;
            const row = usable[idx];
            if (!row) return "";
            const vals = row.r.filter(isFiniteNumber);
            return buildTooltipNode(humanize(row.param), [
              { label: "Judged on", value: humanize(row.metric ?? "sharpe") },
              { label: "Min ratio", value: fmtNum(Math.min(...vals), 2) },
              { label: "Max ratio", value: fmtNum(Math.max(...vals), 2) },
              {
                label: "Plateau",
                value: row.passed === true ? "Passed" : row.passed === false ? "Failed" : "—",
                color: row.passed === false ? palette.negative : palette.positive,
              },
            ]);
          },
        },
        xAxis: {
          type: "value",
          min: Number(xMin.toFixed(2)),
          max: Number((xMax + 0.1).toFixed(2)),
          splitLine: { lineStyle: { color: palette.borderSubtle } },
          axisLabel: {
            color: palette.textMuted,
            fontFamily: palette.fontMono,
            fontSize: 11,
            formatter: (v: number) => `${fmtNum(v, 2)}×`,
          },
        },
        yAxis: {
          type: "category",
          inverse: true,
          data: labels,
          axisLine: { lineStyle: { color: palette.borderDefault } },
          axisLabel: { color: palette.textPrimary, fontFamily: palette.fontSans, fontSize: 12 },
        },
        series: [
          {
            name: "Base",
            type: "bar",
            stack: "swing",
            silent: true,
            itemStyle: { color: "transparent" },
            data: mins,
          },
          {
            name: "Ratio Swing",
            type: "bar",
            stack: "swing",
            barMaxWidth: 22,
            data: spans.map((span, i) => ({
              value: span,
              itemStyle: {
                color: usable[i]?.passed === false ? palette.negative : palette.series[0],
                borderRadius: 4,
              },
            })),
            markLine: {
              silent: true,
              symbol: "none",
              lineStyle: { color: palette.warning, type: "dashed", width: 1.5 },
              label: {
                formatter: "1.00 = default",
                color: palette.textSecondary,
                fontFamily: palette.fontMono,
                fontSize: 10,
              },
              data: [{ xAxis: 1 }],
            },
          },
        ],
      };
    },
    [usable]
  );

  const tableRows = useMemo(
    () =>
      usable.map((row) => [
        humanize(row.param),
        humanize(row.metric ?? "sharpe"),
        (row.values ?? []).map((v) => (isFiniteNumber(v) ? fmtNum(v, 3) : String(v))).join(", "),
        row.r.map((v) => (isFiniteNumber(v) ? v.toFixed(2) : "—")).join(", "),
        row.passed === true ? "Passed" : row.passed === false ? "Failed" : "—",
      ]),
    [usable]
  );

  if (usable.length === 0) {
    return <EmptyState title="No one-at-a-time tornado results" />;
  }

  const failedCount = usable.filter((r) => r.passed === false).length;
  const summary = `${usable.length} parameters swept one at a time around 1.00 default; ${failedCount} failed the plateau check.`;

  return (
    <ChartCard
      title="Sensitivity Tornado (Ratio to Default)"
      description="Each bar spans the parameter's lowest to highest metric ratio across ±20% sweeps. Failed rows are explicitly labelled."
      summary={summary}
      meta={
        <Badge tone={failedCount === 0 ? "positive" : "negative"}>
          {failedCount === 0 ? "All sweeps passed" : `${failedCount} failed`}
        </Badge>
      }
      heightClass={usable.length > 5 ? "h-80" : "h-64"}
      exportFilename="quant-sensitivity-tornado"
      buildOption={buildOption}
      tableColumns={[
        { label: "Parameter" },
        { label: "Metric" },
        { label: "Values" },
        { label: "Ratios to default" },
        { label: "Result" },
      ]}
      tableRows={tableRows}
    />
  );
}

// --- 6. 2D Sensitivity Heatmap ---

export interface SensitivityHeatmapData {
  name: string;
  x: string;
  y: string;
  x_values: unknown[];
  y_values: unknown[];
  r: Array<Array<number | null>>;
  share?: number | null;
  passed?: boolean;
}

export function SensitivityHeatmapChart({
  data,
  threshold,
}: {
  data: SensitivityHeatmapData;
  threshold: number;
}) {
  const xs = useMemo(() => (Array.isArray(data.x_values) ? data.x_values : []), [data.x_values]);
  const ys = useMemo(() => (Array.isArray(data.y_values) ? data.y_values : []), [data.y_values]);
  const byX = Array.isArray(data.r) && data.r.length === xs.length;

  const cellAt = useCallback(
    (i: number, j: number): number | null => {
      const val = byX ? data.r?.[i]?.[j] : data.r?.[j]?.[i];
      return isFiniteNumber(val) ? val : null;
    },
    [byX, data.r]
  );

  const buildOption = useCallback(
    (palette: ChartPalette) => {
      const points: Array<{
        value: [number, number, number];
        itemStyle?: Record<string, unknown>;
      }> = [];

      for (let i = 0; i < xs.length; i += 1) {
        for (let j = 0; j < ys.length; j += 1) {
          const val = cellAt(i, j);
          if (val === null) continue;
          const below = val < threshold;
          points.push({
            value: [i, j, Number(val.toFixed(2))],
            itemStyle: below
              ? {
                  borderColor: palette.negative,
                  borderWidth: 2,
                  borderType: "dashed",
                }
              : {
                  borderColor: palette.bgSurface,
                  borderWidth: 2,
                },
          });
        }
      }

      return {
        animation: false,
        backgroundColor: "transparent",
        grid: { left: 76, right: 20, top: 18, bottom: 64 },
        tooltip: {
          position: "top",
          ...tooltipContainerStyle(palette),
          formatter: (param: unknown) => {
            const p = param as { value?: [number, number, number] };
            const [i, j, val] = p.value ?? [0, 0, 0];
            return buildTooltipNode(`${humanize(data.x)} × ${humanize(data.y)}`, [
              { label: humanize(data.x), value: String(xs[i] ?? "") },
              { label: humanize(data.y), value: String(ys[j] ?? "") },
              {
                label: "Ratio to ref",
                value: `${val.toFixed(2)}× (${val < threshold ? `below ${threshold}` : `≥ ${threshold}`})`,
                color: val < threshold ? palette.negative : palette.positive,
              },
            ]);
          },
        },
        xAxis: {
          type: "category",
          name: humanize(data.x),
          nameLocation: "middle",
          nameGap: 26,
          nameTextStyle: { color: palette.textSecondary, fontFamily: palette.fontSans, fontSize: 11 },
          data: xs.map((v) => (isFiniteNumber(v) ? fmtNum(v, 3) : String(v))),
          axisLine: { lineStyle: { color: palette.borderDefault } },
          axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
        },
        yAxis: {
          type: "category",
          name: humanize(data.y),
          nameTextStyle: { color: palette.textSecondary, fontFamily: palette.fontSans, fontSize: 11 },
          data: ys.map((v) => (isFiniteNumber(v) ? fmtNum(v, 3) : String(v))),
          axisLine: { lineStyle: { color: palette.borderDefault } },
          axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
        },
        visualMap: {
          min: 0,
          max: 1.25,
          orient: "horizontal",
          left: "center",
          bottom: 4,
          itemHeight: 140,
          itemWidth: 10,
          textStyle: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 10 },
          inRange: {
            color: [palette.negative, palette.warning, palette.series[0], palette.positive],
          },
        },
        series: [
          {
            name: data.name,
            type: "heatmap",
            data: points,
            label: {
              show: true,
              fontFamily: palette.fontMono,
              fontSize: 11,
              fontWeight: 600,
              color: palette.textPrimary,
              formatter: (p: { value?: [number, number, number] }) => {
                const v = p.value?.[2];
                return typeof v === "number" ? `${v.toFixed(2)}${v < threshold ? "*" : ""}` : "";
              },
            },
          },
        ],
      };
    },
    [cellAt, data.name, data.x, data.y, threshold, xs, ys]
  );

  const tableRows = useMemo(() => {
    const out: string[][] = [];
    for (let j = ys.length - 1; j >= 0; j -= 1) {
      const yVal = ys[j];
      out.push([
        `${humanize(data.y)} ${isFiniteNumber(yVal) ? fmtNum(yVal, 3) : String(yVal)}`,
        ...xs.map((_, i) => {
          const val = cellAt(i, j);
          if (val === null) return "—";
          return val < threshold ? `${val.toFixed(2)} (below)` : val.toFixed(2);
        }),
      ]);
    }
    return out;
  }, [cellAt, data.y, threshold, xs, ys]);

  const summary = `${xs.length}×${ys.length} grid of ${humanize(data.x)} vs ${humanize(data.y)}.${isFiniteNumber(data.share) ? ` ${fmtPct(data.share, 0)} of valid cells ≥ ${threshold} threshold.` : ""} Cells below ${threshold} carry a dashed outline and asterisk (*).`;

  return (
    <ChartCard
      title={`Heatmap: ${humanize(data.x)} × ${humanize(data.y)}`}
      description={`Metric ratio to reference cell. Dashed border & '*' mark cells below ${threshold}.`}
      summary={summary}
      meta={
        <div className="flex items-center gap-1.5">
          {isFiniteNumber(data.share) && (
            <Badge tone="neutral">{fmtPct(data.share, 0)} ≥ {threshold}</Badge>
          )}
          {data.passed !== undefined && (
            <Badge tone={data.passed ? "positive" : "negative"}>
              {data.passed ? "Passed" : "Failed"}
            </Badge>
          )}
        </div>
      }
      heightClass="h-80"
      exportFilename={`quant-heatmap-${data.x}-${data.y}`}
      buildOption={buildOption}
      tableColumns={[
        { label: `${humanize(data.y)} \\ ${humanize(data.x)}` },
        ...xs.map((v) => ({
          label: isFiniteNumber(v) ? fmtNum(v, 3) : String(v),
          align: "end" as const,
        })),
      ]}
      tableRows={tableRows}
    />
  );
}

// --- 7. Multi-Run Normalized Overlay Chart ---

export function MultiRunOverlayChart({ aligned }: { aligned: AlignedComparisonSeries }) {
  const valid =
    aligned.dates.length >= 2 && aligned.runs.some((r) => r.values.some(isFiniteNumber));

  const buildOption = useCallback(
    (palette: ChartPalette) => ({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 56, right: 20, top: 44, bottom: 52 },
      tooltip: {
        trigger: "axis",
        ...tooltipContainerStyle(palette),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const first = list[0] as { axisValueLabel?: string } | undefined;
          return buildTooltipNode(
            String(first?.axisValueLabel ?? ""),
            list.map((item) => {
              const p = item as { seriesName?: string; value?: unknown; color?: string };
              return {
                label: String(p.seriesName ?? ""),
                value: isFiniteNumber(p.value) ? fmtNum(p.value, 2) : "—",
                color: typeof p.color === "string" ? p.color : undefined,
              };
            })
          );
        },
      },
      legend: {
        top: 4,
        left: 0,
        textStyle: { color: palette.textSecondary, fontFamily: palette.fontSans, fontSize: 11 },
      },
      dataZoom: [
        { type: "inside", xAxisIndex: 0 },
        {
          type: "slider",
          xAxisIndex: 0,
          height: 18,
          bottom: 6,
          borderColor: palette.borderSubtle,
          textStyle: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 10 },
        },
      ],
      xAxis: {
        type: "category",
        data: aligned.dates,
        axisLine: { lineStyle: { color: palette.borderDefault } },
        axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: palette.borderSubtle } },
        axisLabel: {
          color: palette.textMuted,
          fontFamily: palette.fontMono,
          fontSize: 11,
          formatter: (v: number) => fmtNum(v, 0),
        },
      },
      series: aligned.runs.map((run, idx) => ({
        name: run.label,
        type: "line",
        showSymbol: false,
        connectNulls: true,
        data: run.values,
        lineStyle: {
          width: 2,
          color: palette.series[idx % palette.series.length],
          type: SERIES_DASHES[idx % SERIES_DASHES.length],
        },
        itemStyle: { color: palette.series[idx % palette.series.length] },
      })),
    }),
    [aligned]
  );

  const tableRows = useMemo(
    () =>
      aligned.dates.map((d, i) => [
        d,
        ...aligned.runs.map((r) => fmtNum(r.values[i], 2)),
      ]),
    [aligned]
  );

  if (!valid) {
    return (
      <EmptyState
        title="No overlapping equity curves to overlay"
        description="Select at least 2 succeeded runs with weekly series."
      />
    );
  }

  const summary = `Normalized NAV (base = 100) across ${aligned.runs.length} runs from ${aligned.dates[0]} to ${aligned.dates[aligned.dates.length - 1]}. Series use distinct colors and stroke dash patterns.`;

  return (
    <ChartCard
      title="Normalized Equity Comparison (Base = 100)"
      description="Each run starts at 100 on its first observation. Click legend items to toggle series."
      summary={summary}
      heightClass="h-80"
      exportFilename="quant-run-comparison"
      buildOption={buildOption}
      tableColumns={[
        { label: "Date" },
        ...aligned.runs.map((r) => ({ label: r.label, align: "end" as const })),
      ]}
      tableRows={tableRows}
    />
  );
}

// --- 8. Paper Account & Per-Deployment USD Equity Curve ---

export function PaperEquityChart({
  title,
  description,
  seriesName = "Equity",
  dates,
  values,
  secondaryName,
  secondaryValues,
  exportFilename = "quant-paper-equity",
  emptyTitle = "No paper NAV yet",
  emptyDescription = "It is recorded once the daily paper trading cycle runs.",
}: {
  title: string;
  description?: string;
  seriesName?: string;
  dates: readonly string[];
  values: readonly number[];
  secondaryName?: string;
  secondaryValues?: readonly number[];
  exportFilename?: string;
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  const valid = dates.length >= 2 && values.length >= 2;
  const hasSecondary = Boolean(secondaryName && secondaryValues && secondaryValues.length >= 2);

  const buildOption = useCallback(
    (palette: ChartPalette) => ({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 72, right: 20, top: hasSecondary ? 40 : 22, bottom: 52 },
      tooltip: {
        trigger: "axis",
        ...tooltipContainerStyle(palette),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const first = list[0] as { axisValueLabel?: string } | undefined;
          return buildTooltipNode(
            String(first?.axisValueLabel ?? ""),
            list.map((item) => {
              const p = item as { seriesName?: string; value?: unknown; color?: string };
              return {
                label: String(p.seriesName ?? ""),
                value: isFiniteNumber(p.value) ? fmtMoney(p.value) : "—",
                color: typeof p.color === "string" ? p.color : undefined,
              };
            })
          );
        },
      },
      ...(hasSecondary
        ? {
            legend: {
              top: 4,
              left: 0,
              textStyle: { color: palette.textSecondary, fontFamily: palette.fontSans, fontSize: 11 },
            },
          }
        : {}),
      dataZoom: [
        { type: "inside", xAxisIndex: 0 },
        {
          type: "slider",
          xAxisIndex: 0,
          height: 18,
          bottom: 6,
          borderColor: palette.borderSubtle,
          textStyle: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 10 },
        },
      ],
      xAxis: {
        type: "category",
        data: [...dates],
        axisLine: { lineStyle: { color: palette.borderDefault } },
        axisLabel: { color: palette.textMuted, fontFamily: palette.fontMono, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: palette.borderSubtle } },
        axisLabel: {
          color: palette.textMuted,
          fontFamily: palette.fontMono,
          fontSize: 11,
          formatter: (v: number) => fmtMoney(v, 0),
        },
      },
      series: [
        {
          name: seriesName,
          type: "line",
          showSymbol: false,
          data: [...values],
          lineStyle: { width: 2, color: palette.series[0] },
          itemStyle: { color: palette.series[0] },
        },
        ...(hasSecondary
          ? [
              {
                name: secondaryName,
                type: "line",
                showSymbol: false,
                data: [...(secondaryValues ?? [])],
                lineStyle: { width: 1.5, type: "dashed", color: palette.series[1] },
                itemStyle: { color: palette.series[1] },
              },
            ]
          : []),
      ],
    }),
    [dates, hasSecondary, secondaryName, secondaryValues, seriesName, values]
  );

  const tableRows = useMemo(
    () =>
      dates.map((d, i) =>
        hasSecondary
          ? [d, fmtMoney(values[i]), fmtMoney(secondaryValues?.[i])]
          : [d, fmtMoney(values[i])]
      ),
    [dates, hasSecondary, secondaryValues, values]
  );

  if (!valid) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  const startVal = values[0];
  const endVal = values[values.length - 1];
  const summary = `${seriesName} from ${dates[0]} (${fmtMoney(startVal)}) to ${dates[dates.length - 1]} (${fmtMoney(endVal)}).`;

  return (
    <ChartCard
      title={title}
      description={description}
      summary={summary}
      heightClass="h-72"
      exportFilename={exportFilename}
      buildOption={buildOption}
      tableColumns={
        hasSecondary
          ? [
              { label: "Session" },
              { label: seriesName, align: "end" },
              { label: secondaryName ?? "Secondary", align: "end" },
            ]
          : [
              { label: "Session" },
              { label: seriesName, align: "end" },
            ]
      }
      tableRows={tableRows}
    />
  );
}
