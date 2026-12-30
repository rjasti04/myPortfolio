import { useCallback, useMemo } from "react";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/States";
import { computeMonthlyAnnualReturns, isFiniteNumber, type AlignedComparisonSeries } from "@/lib/analytics";
import { fmtAxis, fmtDay, fmtMoney, fmtNum, fmtPct, fmtSignedPct, humanize } from "@/lib/format";
import { ChartCard } from "./ChartCard";
import { buildTooltipNode, type ChartPalette } from "./echarts-core";

const YEAR_COLUMNS = [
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
  "Year",
] as const;

/** Each series has its own dash as well as its own colour. */
const DASHES: ReadonlyArray<"solid" | number[]> = ["solid", [7, 4], [2, 3], [9, 3, 2, 3]];

const FONT_SIZE = 13;

const day = (value: string) => fmtDay(value, { year: true });

const month = (value: string) => {
  const date = new Date(`${value.slice(0, 7)}-01T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", { month: "short", year: "numeric" });
};

/** Axis dates say no more than they need, and never the same month twice in a row. */
function axisDate(dates: readonly string[]): (value: string) => string {
  if (dates[0]?.slice(0, 4) === dates.at(-1)?.slice(0, 4)) return (value) => fmtDay(value);
  const months = new Set(dates.map((date) => date.slice(0, 7))).size;
  return months === dates.length || months > 24 ? month : day;
}

const lastOf = (values: ReadonlyArray<number | null>) => values.filter(isFiniteNumber).at(-1);

// --- Shared parts ---

function axisText(palette: ChartPalette) {
  return { color: palette.textSecondary, fontFamily: palette.font, fontSize: FONT_SIZE };
}

function tooltipBox(palette: ChartPalette) {
  return {
    backgroundColor: palette.plate,
    borderColor: palette.track,
    borderWidth: 2,
    borderRadius: 0,
    confine: true,
    textStyle: { color: palette.text, fontFamily: palette.font, fontSize: 14 },
  };
}

interface LineSeries {
  name: string;
  values: ReadonlyArray<number | null | undefined>;
  color?: string;
  area?: boolean;
  /** Draw it in its own panel under the first one, with its own axis. */
  panel?: "lower";
}

interface TimeOptions {
  dates: readonly string[];
  series: readonly LineSeries[];
  format: (value: number) => string;
  axis: "pct" | "num" | "money";
  formatDate?: (date: string) => string;
  /** Upper end of the axis, where the data has a natural one. */
  max?: number;
  /** Let the axis start away from zero. */
  scale?: boolean;
  zeroLine?: boolean;
}

/** One or more lines over time, with a zoom slider and one tooltip for every line. */
function timeOption(
  palette: ChartPalette,
  { dates, series, format, axis, formatDate = day, max, scale = false, zeroLine = false }: TimeOptions,
) {
  const lower = series.some((line) => line.panel === "lower");
  const legend = series.length > 1 && !lower;
  // Long names get a line each, so none is cut off on a phone.
  const stacked = legend && series.some((line) => line.name.length > 16);
  const top = stacked ? 20 + series.length * 22 : legend ? 44 : lower ? 28 : 12;
  const side = { left: axis === "money" ? 84 : 56, right: 16 };
  const grids = lower
    ? [
        { ...side, top, height: "46%" },
        { ...side, top: "68%", bottom: 64 },
      ]
    : [{ ...side, top, bottom: 64 }];
  const labelDate = axisDate(dates);
  const upperName = series.find((line) => line.panel !== "lower")?.name;
  const lowerName = series.find((line) => line.panel === "lower")?.name;

  return {
    animation: false,
    backgroundColor: "transparent",
    grid: grids,
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    tooltip: {
      trigger: "axis",
      ...tooltipBox(palette),
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : []) as Array<{
          axisValue?: string;
          seriesName?: string;
          value?: unknown;
          color?: string;
        }>;
        return buildTooltipNode(
          formatDate(String(list[0]?.axisValue ?? "")),
          list.map((item) => ({
            label: String(item.seriesName ?? ""),
            value: isFiniteNumber(item.value) ? format(item.value) : "—",
            color: typeof item.color === "string" ? item.color : undefined,
          })),
        );
      },
    },
    ...(legend
      ? {
          legend: {
            top: 0,
            left: 0,
            orient: stacked ? "vertical" : "horizontal",
            itemWidth: 34,
            // The dash alone says which series it is.
            itemStyle: { opacity: 0 },
            itemGap: stacked ? 8 : 20,
            textStyle: { color: palette.text, fontFamily: palette.font, fontSize: FONT_SIZE },
          },
        }
      : {}),
    dataZoom: [
      {
        type: "slider",
        xAxisIndex: grids.map((_, index) => index),
        height: 18,
        bottom: 6,
        showDetail: false,
        brushSelect: false,
        borderColor: palette.rule,
        fillerColor: "transparent",
        handleStyle: { color: palette.plate, borderColor: palette.track },
        moveHandleStyle: { color: palette.track },
        dataBackground: { lineStyle: { color: palette.rule }, areaStyle: { color: palette.rule } },
        selectedDataBackground: {
          lineStyle: { color: palette.textSecondary },
          areaStyle: { color: palette.textSecondary },
        },
      },
    ],
    xAxis: grids.map((_, index) => ({
      type: "category",
      gridIndex: index,
      data: [...dates],
      boundaryGap: false,
      axisTick: { show: false },
      axisLine: { onZero: false, lineStyle: { color: palette.track } },
      axisLabel: {
        ...axisText(palette),
        show: index === grids.length - 1,
        hideOverlap: true,
        formatter: labelDate,
      },
    })),
    yAxis: grids.map((_, index) => ({
      type: "value",
      gridIndex: index,
      scale,
      splitNumber: index === 1 ? 2 : 5,
      ...(max === undefined ? {} : { max }),
      ...(lower
        ? {
            name: index === 0 ? upperName : lowerName,
            nameLocation: "end",
            nameGap: 10,
            nameTextStyle: { ...axisText(palette), color: palette.text, fontWeight: 600, align: "left" },
          }
        : {}),
      splitLine: { lineStyle: { color: palette.rule } },
      axisLabel: { ...axisText(palette), formatter: (value: number) => fmtAxis(value, axis) },
    })),
    series: series.map((line, index) => {
      const color = line.color ?? palette.series[index % palette.series.length];
      const panel = line.panel === "lower" ? 1 : 0;
      return {
        name: line.name,
        type: "line",
        xAxisIndex: panel,
        yAxisIndex: panel,
        showSymbol: false,
        connectNulls: true,
        data: line.values.map((value) => (isFiniteNumber(value) ? value : null)),
        lineStyle: { width: 2, color, type: DASHES[index % DASHES.length] },
        itemStyle: { color },
        ...(line.area ? { areaStyle: { color, opacity: 0.18 } } : {}),
        ...(zeroLine
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                label: { show: false },
                lineStyle: { color: palette.track, type: "solid", width: 1 },
                data: [{ yAxis: 0 }],
              },
            }
          : {}),
      };
    }),
  };
}

function CheckBadge({ passed }: { passed: boolean }) {
  return <Badge tone={passed ? "positive" : "negative"}>{passed ? "Passed" : "Failed"}</Badge>;
}

// --- Growth ---

export function EquityCurveChart({
  dates = [],
  nav = [],
  frictionlessNav = [],
}: {
  dates?: string[];
  nav?: number[];
  frictionlessNav?: number[];
}) {
  const valid = dates.length >= 2 && nav.some(isFiniteNumber);
  const hasFree = frictionlessNav.some(isFiniteNumber);

  const buildOption = useCallback(
    (palette: ChartPalette) =>
      timeOption(palette, {
        dates,
        scale: true,
        axis: "num",
        format: (v) => fmtNum(v, 3),
        series: [
          { name: "After costs", values: nav },
          ...(hasFree ? [{ name: "Before costs", values: frictionlessNav }] : []),
        ],
      }),
    [dates, frictionlessNav, hasFree, nav],
  );

  const tableRows = useMemo(
    () => dates.map((d, i) => [day(d), fmtNum(nav[i], 3), ...(hasFree ? [fmtNum(frictionlessNav[i], 3)] : [])]),
    [dates, frictionlessNav, hasFree, nav],
  );

  if (!valid) {
    return <EmptyState title="No growth chart" description="This test did not record its weekly values." />;
  }

  const last = lastOf(nav);
  const lastFree = lastOf(frictionlessNav);
  const summary = `1 at the start grows to ${fmtNum(last, 2)} by ${day(dates[dates.length - 1]!)}${
    hasFree ? `, or ${fmtNum(lastFree, 2)} if trading cost nothing` : ""
  }.`;

  return (
    <ChartCard
      title="Growth"
      summary={summary}
      exportFilename="quant-equity-curve"
      buildOption={buildOption}
      tableColumns={[
        { label: "Week" },
        { label: "After costs", align: "end" },
        ...(hasFree ? [{ label: "Before costs", align: "end" as const }] : []),
      ]}
      tableRows={tableRows}
    />
  );
}

// --- Drawdown ---

export function DrawdownChart({ dates = [], drawdown = [] }: { dates?: string[]; drawdown?: number[] }) {
  // The server stores depth as a positive number. Below zero reads as a fall.
  const depth = useMemo(() => drawdown.map((v) => (isFiniteNumber(v) ? 0 - Math.abs(v) : null)), [drawdown]);
  const valid = dates.length >= 2 && depth.some(isFiniteNumber);

  const buildOption = useCallback(
    (palette: ChartPalette) =>
      timeOption(palette, {
        dates,
        axis: "pct",
        max: 0,
        format: (v) => fmtPct(v, 2),
        series: [{ name: "Below its last high", values: depth, color: palette.negative, area: true }],
      }),
    [dates, depth],
  );

  const tableRows = useMemo(() => dates.map((d, i) => [day(d), fmtPct(depth[i], 2)]), [dates, depth]);

  if (!valid) {
    return <EmptyState title="No drawdown chart" description="This test did not record its falls." />;
  }

  const deepest = Math.min(...depth.filter(isFiniteNumber));
  const when = dates[depth.indexOf(deepest)];
  return (
    <ChartCard
      title="Drawdown"
      summary={
        deepest === 0
          ? "It never closed a week below its last high."
          : `At its lowest it was ${fmtPct(Math.abs(deepest), 2)} below its last high${when ? `, on ${day(when)}` : ""}.`
      }
      heightClass="h-64"
      exportFilename="quant-drawdown"
      buildOption={buildOption}
      tableColumns={[{ label: "Date" }, { label: "Below its last high", align: "end" }]}
      tableRows={tableRows}
    />
  );
}

// --- Rolling Sharpe ---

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
  const values = points.map((p) => p.sharpe).filter(isFiniteNumber);

  const buildOption = useCallback(
    (palette: ChartPalette) =>
      timeOption(palette, {
        dates: points.map((p) => p.month),
        formatDate: month,
        axis: "num",
        zeroLine: true,
        format: (v) => fmtNum(v, 2),
        series: [{ name: "Sharpe over 3 years", values: points.map((p) => p.sharpe) }],
      }),
    [points],
  );

  const tableRows = useMemo(() => points.map((p) => [month(p.month), fmtNum(p.sharpe, 2)]), [points]);

  if (points.length < 2 || values.length === 0) {
    return <EmptyState title="No 3-year Sharpe chart" description="It needs at least 36 months of returns." />;
  }

  return (
    <ChartCard
      title="Sharpe over the 3 years before"
      summary={`Between ${fmtNum(Math.min(...values), 2)} and ${fmtNum(Math.max(...values), 2)}${
        isFiniteNumber(positiveShare) ? `, and above zero ${fmtPct(positiveShare, 0)} of the time` : ""
      }.`}
      heightClass="h-64"
      exportFilename="quant-rolling-sharpe"
      buildOption={buildOption}
      tableColumns={[{ label: "3 years to" }, { label: "Sharpe", align: "end" }]}
      tableRows={tableRows}
    />
  );
}

// --- Returns by month and year ---

export function MonthlyReturnsChart({ dates, nav }: { dates?: string[]; nav?: number[] }) {
  const rows = useMemo(() => computeMonthlyAnnualReturns(dates, nav), [dates, nav]);

  const buildOption = useCallback(
    (palette: ChartPalette) => {
      const years = rows.map((r) => String(r.year));
      const cells = rows.flatMap((row, y) =>
        [...row.months, row.annual].flatMap((value, x) => (value === null ? [] : [[x, y, value]])),
      );
      const monthly = rows.flatMap((row) => row.months).filter(isFiniteNumber);
      const bound = Math.max(0.05, ...monthly.map(Math.abs));
      return {
        animation: false,
        backgroundColor: "transparent",
        grid: { left: 48, right: 4, top: 28, bottom: 4 },
        tooltip: {
          position: "top",
          ...tooltipBox(palette),
          formatter: (param: unknown) => {
            const [x = 0, y = 0, value] = (param as { value?: [number, number, number] }).value ?? [];
            const column = YEAR_COLUMNS[x];
            return buildTooltipNode(column === "Year" ? `All of ${years[y]}` : `${column} ${years[y]}`, [
              { label: "Return", value: fmtSignedPct(value, 2) },
            ]);
          },
        },
        xAxis: {
          type: "category",
          position: "top",
          data: [...YEAR_COLUMNS],
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { ...axisText(palette), interval: 0 },
        },
        yAxis: {
          type: "category",
          data: years,
          inverse: true,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: axisText(palette),
        },
        visualMap: { show: false, min: -bound, max: bound, inRange: { color: palette.heat } },
        series: [
          {
            name: "Return",
            type: "heatmap",
            data: cells,
            label: {
              show: true,
              fontFamily: palette.font,
              fontSize: FONT_SIZE,
              color: palette.text,
              formatter: (p: { value?: [number, number, number] }) => fmtSignedPct(p.value?.[2], 1).replace("%", ""),
            },
            itemStyle: { borderColor: palette.surface, borderWidth: 2 },
          },
        ],
      };
    },
    [rows],
  );

  const tableRows = useMemo(
    () => rows.map((r) => [String(r.year), ...[...r.months, r.annual].map((v) => fmtSignedPct(v, 2))]),
    [rows],
  );

  if (rows.length === 0) {
    return <EmptyState title="No returns by month" description="The test is too short to split into months." />;
  }

  const years = rows.map((r) => r.annual).filter(isFiniteNumber);
  return (
    <ChartCard
      title="Return in each month and year"
      summary={`${years.filter((v) => v > 0).length} of ${years.length} years made money.`}
      description="Figures are percentages."
      heightClass={rows.length > 14 ? "h-[36rem]" : rows.length > 8 ? "h-96" : "h-64"}
      minWidthClass="min-w-[46rem]"
      exportFilename="quant-monthly-returns"
      buildOption={buildOption}
      tableColumns={[{ label: "Year" }, ...YEAR_COLUMNS.map((label) => ({ label, align: "end" as const }))]}
      tableRows={tableRows}
    />
  );
}

// --- One setting at a time ---

export interface TornadoRow {
  param: string;
  metric?: string;
  values?: unknown[];
  r: Array<number | null>;
  passed?: boolean;
}

export function SensitivityTornadoChart({ rows }: { rows: ReadonlyArray<TornadoRow> }) {
  const usable = useMemo(
    () =>
      rows.flatMap((row) => {
        const ratios = Array.isArray(row.r) ? row.r.filter(isFiniteNumber) : [];
        return ratios.length > 0 ? [{ ...row, low: Math.min(...ratios), high: Math.max(...ratios) }] : [];
      }),
    [rows],
  );

  const buildOption = useCallback(
    (palette: ChartPalette) => ({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 108, right: 20, top: 28, bottom: 32 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        ...tooltipBox(palette),
        formatter: (params: unknown) => {
          const first = (Array.isArray(params) ? params[0] : undefined) as { dataIndex?: number } | undefined;
          const row = usable[first?.dataIndex ?? 0];
          if (!row) return "";
          return buildTooltipNode(humanize(row.param), [
            { label: "Lowest", value: fmtPct(row.low, 0) },
            { label: "Highest", value: fmtPct(row.high, 0) },
            { label: "Measured on", value: humanize(row.metric ?? "sharpe") },
            { label: "Check", value: row.passed === true ? "Passed" : row.passed === false ? "Failed" : "—" },
          ]);
        },
      },
      xAxis: {
        type: "value",
        // Quarters, so the line at 100% falls on a tick.
        min: Math.floor(Math.min(0, ...usable.map((row) => row.low)) * 4) / 4,
        max: Math.ceil(Math.max(1.25, ...usable.map((row) => row.high)) * 4) / 4,
        interval: usable.some((row) => row.high > 2.5 || row.low < -1) ? 0.5 : 0.25,
        splitLine: { lineStyle: { color: palette.rule } },
        axisLabel: {
          ...axisText(palette),
          hideOverlap: true,
          formatter: (value: number) => fmtAxis(value, "pct"),
        },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: usable.map((row) => `${humanize(row.param)}${row.passed === false ? " (failed)" : ""}`),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: palette.track } },
        axisLabel: { ...axisText(palette), color: palette.text, width: 96, overflow: "break" },
      },
      series: [
        // An unseen bar carries the start of each range. Its own stack keeps low values below zero honest.
        {
          type: "bar",
          stack: "range",
          stackStrategy: "all",
          silent: true,
          itemStyle: { color: "transparent" },
          data: usable.map((row) => row.low),
        },
        {
          type: "bar",
          stack: "range",
          stackStrategy: "all",
          barMaxWidth: 18,
          data: usable.map((row) => ({
            value: Math.max(0.02, row.high - row.low),
            itemStyle: { color: row.passed === false ? palette.negative : palette.series[0] },
          })),
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: palette.track, type: "solid", width: 2 },
            // The setting names run downwards, so the start of this line is its top.
            label: { formatter: "Your settings", position: "start", ...axisText(palette), color: palette.text },
            data: [{ xAxis: 1 }],
          },
        },
      ],
    }),
    [usable],
  );

  const tableRows = useMemo(
    () =>
      usable.map((row) => [
        humanize(row.param),
        humanize(row.metric ?? "sharpe"),
        (row.values ?? []).map((v) => (isFiniteNumber(v) ? fmtNum(v, 3) : String(v))).join(", "),
        row.r.map((v) => fmtPct(v, 0)).join(", "),
        row.passed === true ? "Passed" : row.passed === false ? "Failed" : "—",
      ]),
    [usable],
  );

  if (usable.length === 0) {
    return <EmptyState title="No settings were moved one at a time" />;
  }

  const failed = usable.filter((row) => row.passed === false).length;
  return (
    <ChartCard
      title="One setting at a time"
      summary={
        failed === 0
          ? `All ${usable.length} settings hold up when they move by up to 20%.`
          : `${failed} of ${usable.length} settings do not hold up when they move by up to 20%.`
      }
      description="Each bar runs from the worst to the best result, as a share of the result with your settings."
      heightClass={usable.length > 8 ? "h-[30rem]" : usable.length > 4 ? "h-80" : "h-56"}
      exportFilename="quant-sensitivity-tornado"
      buildOption={buildOption}
      tableColumns={[
        { label: "Setting" },
        { label: "Measured on" },
        { label: "Values tried" },
        { label: "Share of your result" },
        { label: "Check" },
      ]}
      tableRows={tableRows}
    />
  );
}

// --- Two settings at a time ---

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

const settingValue = (value: unknown) => (isFiniteNumber(value) ? fmtAxis(value) : String(value));

export function SensitivityHeatmapChart({ data, threshold }: { data: SensitivityHeatmapData; threshold: number }) {
  const xs = useMemo(() => (Array.isArray(data.x_values) ? data.x_values : []), [data.x_values]);
  const ys = useMemo(() => (Array.isArray(data.y_values) ? data.y_values : []), [data.y_values]);
  const byX = Array.isArray(data.r) && data.r.length === xs.length;
  const xName = humanize(data.x);
  const yName = humanize(data.y);

  const cellAt = useCallback(
    (i: number, j: number): number | null => {
      const value = byX ? data.r?.[i]?.[j] : data.r?.[j]?.[i];
      return isFiniteNumber(value) ? value : null;
    },
    [byX, data.r],
  );

  const buildOption = useCallback(
    (palette: ChartPalette) => {
      const axis = (name: string, values: unknown[]) => ({
        type: "category",
        name,
        data: values.map(settingValue),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: axisText(palette),
        nameTextStyle: { ...axisText(palette), color: palette.text, fontWeight: 600 },
      });
      return {
        animation: false,
        backgroundColor: "transparent",
        grid: { left: 64, right: 8, top: 36, bottom: 56 },
        tooltip: {
          position: "top",
          ...tooltipBox(palette),
          formatter: (param: unknown) => {
            const [i = 0, j = 0, value = 0] = (param as { value?: [number, number, number] }).value ?? [];
            return buildTooltipNode(
              value < threshold ? `Below the ${fmtPct(threshold, 0)} mark` : `Above the ${fmtPct(threshold, 0)} mark`,
              [
                { label: xName, value: settingValue(xs[i]) },
                { label: yName, value: settingValue(ys[j]) },
                { label: "Share of your result", value: fmtPct(value, 0) },
              ],
            );
          },
        },
        xAxis: { ...axis(xName, xs), nameLocation: "middle", nameGap: 32 },
        yAxis: {
          ...axis(yName, ys),
          nameLocation: "end",
          nameTextStyle: { ...axisText(palette), color: palette.text, fontWeight: 600, align: "left" },
        },
        visualMap: { show: false, min: 0, max: 1.25, inRange: { color: palette.heat } },
        series: [
          {
            name: data.name,
            type: "heatmap",
            data: xs.flatMap((_, i) =>
              ys.flatMap((__, j) => {
                const value = cellAt(i, j);
                if (value === null) return [];
                const below = value < threshold;
                return [
                  {
                    value: [i, j, value],
                    itemStyle: {
                      borderColor: below ? palette.negative : palette.surface,
                      borderWidth: 2,
                      borderType: below ? "dashed" : "solid",
                    },
                  },
                ];
              }),
            ),
            label: {
              show: true,
              fontFamily: palette.font,
              fontSize: 14,
              fontWeight: 600,
              color: palette.text,
              formatter: (p: { value?: [number, number, number] }) => {
                const value = p.value?.[2] ?? 0;
                return `${fmtPct(value, 0)}${value < threshold ? " *" : ""}`;
              },
            },
          },
        ],
      };
    },
    [cellAt, data.name, threshold, xName, xs, yName, ys],
  );

  const tableRows = useMemo(
    () =>
      ys
        .map((yValue, j) => [
          `${yName} ${settingValue(yValue)}`,
          ...xs.map((_, i) => {
            const value = cellAt(i, j);
            return value === null ? "—" : `${fmtPct(value, 0)}${value < threshold ? " (below)" : ""}`;
          }),
        ])
        .reverse(),
    [cellAt, threshold, xs, yName, ys],
  );

  return (
    <ChartCard
      title={`${xName} and ${yName.toLowerCase()} together`}
      summary={
        isFiniteNumber(data.share)
          ? `${fmtPct(data.share, 0)} of the mixes keep at least ${fmtPct(threshold, 0)} of your result.`
          : `The mark is ${fmtPct(threshold, 0)} of your result.`
      }
      description="A dashed edge and a star mean a mix falls short."
      meta={data.passed !== undefined && <CheckBadge passed={data.passed} />}
      exportFilename={`quant-heatmap-${data.x}-${data.y}`}
      buildOption={buildOption}
      tableColumns={[
        { label: `${yName} \\ ${xName}` },
        ...xs.map((value) => ({ label: settingValue(value), align: "end" as const })),
      ]}
      tableRows={tableRows}
    />
  );
}

// --- Tests side by side ---

export function MultiRunOverlayChart({ aligned }: { aligned: AlignedComparisonSeries }) {
  const { dates, runs } = aligned;
  const valid = dates.length >= 2 && runs.some((r) => r.values.some(isFiniteNumber));

  const buildOption = useCallback(
    (palette: ChartPalette) =>
      timeOption(palette, {
        dates,
        scale: true,
        axis: "num",
        format: (v) => fmtNum(v, 1),
        series: runs.map((run) => ({ name: run.label, values: run.values })),
      }),
    [dates, runs],
  );

  const tableRows = useMemo(
    () => dates.map((d, i) => [day(d), ...runs.map((r) => fmtNum(r.values[i], 1))]),
    [dates, runs],
  );

  if (!valid) {
    return <EmptyState title="Nothing to draw" description="These tests did not record their weekly values." />;
  }

  return (
    <ChartCard
      title="Growth side by side"
      summary={`Each test starts at 100. By the end: ${runs
        .map((run) => `${run.label.replace(/ \([^)]*\)$/, "")} at ${fmtNum(lastOf(run.values), 0)}`)
        .join("; ")}.`}
      heightClass="h-96"
      exportFilename="quant-run-comparison"
      buildOption={buildOption}
      tableColumns={[{ label: "Week" }, ...runs.map((r) => ({ label: r.label, align: "end" as const }))]}
      tableRows={tableRows}
    />
  );
}

// --- Paper account ---

export function PaperEquityChart({
  title,
  description,
  seriesName = "Equity",
  dates,
  values,
  secondaryName,
  secondaryValues = [],
  exportFilename = "quant-paper-equity",
  emptyTitle = "No paper value yet",
  emptyDescription = "The first point comes after the first day of paper trading.",
}: {
  title: string;
  description?: string;
  seriesName?: string;
  dates: readonly string[];
  values: readonly number[];
  /** A second amount of money. It gets its own panel and axis, so neither flattens the other. */
  secondaryName?: string;
  secondaryValues?: readonly number[];
  exportFilename?: string;
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  const second = secondaryName && secondaryValues.length >= 2 ? secondaryName : null;

  const buildOption = useCallback(
    (palette: ChartPalette) =>
      timeOption(palette, {
        dates,
        scale: true,
        axis: "money",
        format: (v) => fmtMoney(v),
        series: [
          { name: seriesName, values },
          ...(second ? [{ name: second, values: secondaryValues, panel: "lower" as const }] : []),
        ],
      }),
    [dates, second, secondaryValues, seriesName, values],
  );

  const tableRows = useMemo(
    () => dates.map((d, i) => [day(d), fmtMoney(values[i]), ...(second ? [fmtMoney(secondaryValues[i])] : [])]),
    [dates, second, secondaryValues, values],
  );

  if (dates.length < 2 || values.length < 2) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  return (
    <ChartCard
      title={title}
      description={description}
      summary={`${seriesName} went from ${fmtMoney(values[0], 0)} on ${day(dates[0]!)} to ${fmtMoney(
        values[values.length - 1],
        0,
      )} on ${day(dates[dates.length - 1]!)}.`}
      heightClass={second ? "h-[26rem]" : "h-80"}
      exportFilename={exportFilename}
      buildOption={buildOption}
      tableColumns={[
        { label: "Day" },
        { label: seriesName, align: "end" },
        ...(second ? [{ label: second, align: "end" as const }] : []),
      ]}
      tableRows={tableRows}
    />
  );
}
