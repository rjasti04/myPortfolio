/**
 * Pure analytical helpers and structured B2 diagnostic definitions for PR 3
 * Validation Tearsheet (R19), ECharts Visualizations (R17), and Multi-Run Comparison (R20).
 *
 * Every dotted key mirrors `server/quant_worker/engine/metrics.py:B2_KEYS`.
 */

import type { BacktestOut } from "@/api/types";
import type { SensitivityHeatmapData, TornadoRow } from "@/components/charts/QuantCharts";
import { fmtBps, fmtNum, fmtPct, fmtSignedPct } from "./format";

export type MetricFormatKind = "pct" | "signedPct" | "num2" | "num3" | "int" | "bp" | "ratio" | "years" | "text";

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function isBacktestUnsettled(
  run: Pick<BacktestOut, "status" | "sensitivity_status"> | null | undefined,
): boolean {
  if (!run) return false;
  if (run.status === "running") return true;
  return (
    run.status === "succeeded" && (run.sensitivity_status === "pending" || run.sensitivity_status === "in_progress")
  );
}

export function getValidationPollInterval(
  status: string,
  error: unknown,
  run: Pick<BacktestOut, "status" | "sensitivity_status"> | null | undefined,
): number | false {
  if (status === "error" || error) return false;
  return isBacktestUnsettled(run) ? 3000 : false;
}

export function formatMetricValue(value: unknown, kind: MetricFormatKind): string {
  if (value === null || value === undefined) return "—";
  if (kind === "text") return String(value);
  if (!isFiniteNumber(value)) return String(value);
  switch (kind) {
    case "pct":
      return fmtPct(value, 2);
    case "signedPct":
      return fmtSignedPct(value, 2);
    case "num2":
      return fmtNum(value, 2);
    case "num3":
      return fmtNum(value, 3);
    case "int":
      return fmtNum(value, 0);
    case "bp":
      return fmtBps(value, 1);
    case "ratio":
      return `${fmtNum(value, 2)}×`;
    case "years":
      return `${fmtNum(value, 1)}y`;
  }
}

export function getDiagValue(diag: Record<string, unknown> | null | undefined, dottedPath: string): unknown {
  if (!diag || typeof diag !== "object") return undefined;
  let cur: unknown = diag;
  for (const part of dottedPath.split(".")) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export interface HeadlineMetricDef {
  key: string;
  label: string;
  format: MetricFormatKind;
  higherIsBetter?: boolean;
}

export const HEADLINE_METRICS: ReadonlyArray<HeadlineMetricDef> = [
  { key: "sharpe", label: "Sharpe", format: "num2", higherIsBetter: true },
  { key: "cagr", label: "CAGR", format: "signedPct", higherIsBetter: true },
  { key: "vol", label: "Volatility", format: "pct", higherIsBetter: false },
  { key: "sortino", label: "Sortino", format: "num2", higherIsBetter: true },
  { key: "calmar", label: "Calmar", format: "num2", higherIsBetter: true },
  { key: "max_dd", label: "Max drawdown", format: "pct", higherIsBetter: false },
  { key: "dsr", label: "Deflated Sharpe", format: "num3", higherIsBetter: true },
  { key: "psr_zero", label: "Chance Sharpe is above 0", format: "num3", higherIsBetter: true },
  { key: "n_trials", label: "Trials counted", format: "int" },
  { key: "turnover_annual_one_way", label: "Turnover a year", format: "pct", higherIsBetter: false },
  { key: "cost_drag_bp", label: "Cost drag a year", format: "bp", higherIsBetter: false },
  { key: "break_even_cost_multiple", label: "Break-even costs", format: "ratio", higherIsBetter: true },
  { key: "total_return", label: "Total return", format: "signedPct", higherIsBetter: true },
  { key: "final_nav", label: "Growth of 1", format: "num3", higherIsBetter: true },
  { key: "n_sessions", label: "Trading days", format: "int" },
];

export interface B2ScalarField {
  path: string;
  label: string;
  format: MetricFormatKind;
  higherIsBetter?: boolean;
}

export interface B2SectionSpec {
  id: string;
  title: string;
  description: string;
  fields: ReadonlyArray<B2ScalarField>;
}

/** Structured B2 scalar sections covering every scalar key in `metrics.py:B2_KEYS`. */
export const B2_SECTIONS: ReadonlyArray<B2SectionSpec> = [
  {
    id: "return_risk",
    title: "Return and risk",
    description: "What it earned above cash, and how bumpy the ride was.",
    fields: [
      { path: "return_risk.cagr", label: "CAGR", format: "signedPct", higherIsBetter: true },
      { path: "return_risk.vol", label: "Volatility", format: "pct", higherIsBetter: false },
      { path: "return_risk.sharpe", label: "Sharpe", format: "num2", higherIsBetter: true },
      { path: "return_risk.sharpe_lo", label: "Lo (2002) Sharpe", format: "num2", higherIsBetter: true },
      { path: "return_risk.sharpe_se_lo", label: "Lo Sharpe std. error", format: "num3", higherIsBetter: false },
      { path: "return_risk.sortino", label: "Sortino", format: "num2", higherIsBetter: true },
      { path: "return_risk.calmar", label: "Calmar", format: "num2", higherIsBetter: true },
    ],
  },
  {
    id: "drawdown",
    title: "Falls and recoveries",
    description: "How deep it fell from a high point, and how long it took to come back.",
    fields: [
      { path: "drawdown.max_dd", label: "Max drawdown", format: "pct", higherIsBetter: false },
      { path: "drawdown.avg_dd", label: "Average drawdown", format: "pct", higherIsBetter: false },
      {
        path: "drawdown.longest_underwater_sessions",
        label: "Longest time below a high (days)",
        format: "int",
        higherIsBetter: false,
      },
      { path: "drawdown.ulcer", label: "Ulcer index", format: "num3", higherIsBetter: false },
      { path: "drawdown.cdar95", label: "CDaR (95%)", format: "pct", higherIsBetter: false },
    ],
  },
  {
    id: "tail",
    title: "Bad days and months",
    description: "The losses at the bad end of its history. VaR is the edge of the worst days, CVaR their average.",
    fields: [
      { path: "tail.var95_daily", label: "Daily VaR (95%)", format: "pct", higherIsBetter: false },
      { path: "tail.cvar95_daily", label: "Daily CVaR (95%)", format: "pct", higherIsBetter: false },
      { path: "tail.var99_daily", label: "Daily VaR (99%)", format: "pct", higherIsBetter: false },
      { path: "tail.cvar99_daily", label: "Daily CVaR (99%)", format: "pct", higherIsBetter: false },
      { path: "tail.var95_monthly", label: "Monthly VaR (95%)", format: "pct", higherIsBetter: false },
      { path: "tail.cvar95_monthly", label: "Monthly CVaR (95%)", format: "pct", higherIsBetter: false },
      { path: "tail.var99_monthly", label: "Monthly VaR (99%)", format: "pct", higherIsBetter: false },
      { path: "tail.cvar99_monthly", label: "Monthly CVaR (99%)", format: "pct", higherIsBetter: false },
      { path: "tail.skew", label: "Skewness", format: "num3", higherIsBetter: true },
      { path: "tail.excess_kurtosis", label: "Excess kurtosis", format: "num3", higherIsBetter: false },
      { path: "tail.worst_day", label: "Worst single day", format: "signedPct", higherIsBetter: true },
      { path: "tail.worst_month", label: "Worst single month", format: "signedPct", higherIsBetter: true },
      { path: "tail.tail_ratio", label: "Tail ratio (95/5)", format: "num2", higherIsBetter: true },
      { path: "tail.monthly_vol", label: "Monthly volatility", format: "pct", higherIsBetter: false },
      { path: "tail.es99_monthly_over_sigma", label: "Monthly ES99 / σ", format: "ratio", higherIsBetter: false },
    ],
  },
  {
    id: "benchmark",
    title: "Compared with the market",
    description: "How much of the result comes from the market or from known factors, and how much is its own.",
    fields: [
      { path: "benchmark.equity.beta", label: "SPY beta", format: "num2" },
      { path: "benchmark.equity.correlation", label: "SPY correlation", format: "num2" },
      { path: "benchmark.equity.up_capture", label: "SPY up capture", format: "ratio", higherIsBetter: true },
      { path: "benchmark.equity.down_capture", label: "SPY down capture", format: "ratio", higherIsBetter: false },
      { path: "benchmark.sixty_forty.beta", label: "60/40 beta", format: "num2" },
      { path: "benchmark.sixty_forty.correlation", label: "60/40 correlation", format: "num2" },
      { path: "benchmark.sixty_forty.up_capture", label: "60/40 up capture", format: "ratio", higherIsBetter: true },
      {
        path: "benchmark.sixty_forty.down_capture",
        label: "60/40 down capture",
        format: "ratio",
        higherIsBetter: false,
      },
      {
        path: "benchmark.template.information_ratio",
        label: "Information ratio",
        format: "num2",
        higherIsBetter: true,
      },
      { path: "benchmark.template.tracking_error", label: "Tracking error", format: "pct" },
      { path: "benchmark.factor.alpha", label: "Factor alpha a year", format: "signedPct", higherIsBetter: true },
      { path: "benchmark.factor.alpha_t", label: "Factor alpha t-statistic", format: "num2", higherIsBetter: true },
    ],
  },
  {
    id: "implementation",
    title: "Trading and costs",
    description: "How much it trades, what that costs, and how many holdings it really spreads over.",
    fields: [
      {
        path: "implementation.turnover_annual_one_way",
        label: "Turnover a year",
        format: "pct",
        higherIsBetter: false,
      },
      { path: "implementation.cost_drag_bp", label: "Cost drag a year", format: "bp", higherIsBetter: false },
      {
        path: "implementation.break_even_cost_multiple",
        label: "Break-even costs",
        format: "ratio",
        higherIsBetter: true,
      },
      {
        path: "implementation.effective_n_mean",
        label: "Effective holdings, average",
        format: "num2",
        higherIsBetter: true,
      },
      { path: "implementation.effective_n_last", label: "Effective holdings, latest", format: "num2" },
      { path: "implementation.holding_period.mean", label: "Holding time, average (days)", format: "num2" },
      { path: "implementation.holding_period.median", label: "Holding time, median (days)", format: "num2" },
      { path: "implementation.holding_period.p90", label: "Holding time, longest 10% (days)", format: "num2" },
    ],
  },
  {
    id: "signal",
    title: "Quality of the signal",
    description: "How well the ranking of tickers lined up with what they did next. IC is that match, from -1 to 1.",
    fields: [
      { path: "signal.ic_mean", label: "Rank IC, 1 month", format: "num3", higherIsBetter: true },
      { path: "signal.ic_ir", label: "IC consistency", format: "num2", higherIsBetter: true },
      { path: "signal.ic_t_nw", label: "IC t-statistic", format: "num2", higherIsBetter: true },
      { path: "signal.quintile_monotonicity", label: "Order of the five groups", format: "num2", higherIsBetter: true },
      {
        path: "signal.quintile_spread",
        label: "Top group less bottom group",
        format: "signedPct",
        higherIsBetter: true,
      },
      { path: "signal.long_contribution", label: "From long positions", format: "signedPct", higherIsBetter: true },
      {
        path: "signal.short_contribution",
        label: "From short positions",
        format: "signedPct",
        higherIsBetter: true,
      },
      {
        path: "signal.worst_equity_months_return",
        label: "Return in SPY's worst 10% of months",
        format: "signedPct",
        higherIsBetter: true,
      },
    ],
  },
  {
    id: "concentration_stability",
    title: "Does it hold up over time?",
    description: "Whether a few good months made the result, and whether every 3-year stretch worked.",
    fields: [
      {
        path: "concentration.top5pct_months_pnl_share",
        label: "Profit from the best 5% of months",
        format: "pct",
        higherIsBetter: false,
      },
      {
        path: "concentration.ex_top10_months_sharpe",
        label: "Sharpe without the best 10 months",
        format: "num2",
        higherIsBetter: true,
      },
      {
        path: "stability.rolling36_positive_share",
        label: "3-year stretches with Sharpe above 0",
        format: "pct",
        higherIsBetter: true,
      },
    ],
  },
  {
    id: "significance",
    title: "Luck or skill",
    description: "How likely the Sharpe is real, given how many versions were tried and how long the record is.",
    fields: [
      { path: "significance.psr_zero", label: "Chance Sharpe is above 0", format: "num3", higherIsBetter: true },
      {
        path: "significance.psr_haircut",
        label: "Chance Sharpe beats half the published one",
        format: "num3",
        higherIsBetter: true,
      },
      { path: "significance.dsr", label: "Deflated Sharpe", format: "num3", higherIsBetter: true },
      { path: "significance.n_trials", label: "Trials counted", format: "int" },
      { path: "significance.trial_sharpe_variance", label: "Trial Sharpe variance", format: "num3" },
      { path: "significance.skew", label: "Skewness of returns", format: "num3", higherIsBetter: true },
      { path: "significance.kurtosis", label: "Kurtosis of returns", format: "num3", higherIsBetter: false },
      { path: "significance.expected_max_sharpe", label: "Best Sharpe expected from luck", format: "num2" },
      { path: "significance.n_obs", label: "Days observed", format: "int" },
      { path: "significance.min_trl_obs", label: "Record needed (days)", format: "int", higherIsBetter: false },
      { path: "significance.min_trl_years", label: "Record needed (years)", format: "years", higherIsBetter: false },
    ],
  },
  {
    id: "bootstrap",
    title: "Replayed with its days reshuffled",
    description: "The same history cut into blocks and shuffled many times, to show how much was order and luck.",
    fields: [
      { path: "bootstrap.sharpe_p5", label: "Sharpe, unlucky 5%", format: "num2", higherIsBetter: true },
      { path: "bootstrap.sharpe_p50", label: "Sharpe, middle", format: "num2", higherIsBetter: true },
      { path: "bootstrap.sharpe_p95", label: "Sharpe, lucky 5%", format: "num2", higherIsBetter: true },
      { path: "bootstrap.max_dd_p5", label: "Max drawdown, lucky 5%", format: "pct", higherIsBetter: false },
      { path: "bootstrap.max_dd_p50", label: "Max drawdown, middle", format: "pct", higherIsBetter: false },
      { path: "bootstrap.max_dd_p95", label: "Max drawdown, unlucky 5%", format: "pct", higherIsBetter: false },
      { path: "bootstrap.p_loss", label: "Chance of a loss", format: "pct", higherIsBetter: false },
    ],
  },
];

export interface MonthlyReturnRow {
  year: number;
  months: Array<number | null>; // 12 entries: Jan (0) .. Dec (11)
  annual: number | null;
}

/**
 * Computes calendar monthly and annual returns from weekly NAV points by taking
 * the final finite NAV observation in each YYYY-MM period.
 */
export function computeMonthlyAnnualReturns(
  dates: readonly string[] | undefined,
  nav: readonly number[] | undefined,
): MonthlyReturnRow[] {
  if (!Array.isArray(dates) || !Array.isArray(nav) || dates.length < 2) {
    return [];
  }

  // Last finite NAV per YYYY-MM
  const monthEndNav = new Map<string, number>();
  const orderedMonths: string[] = [];

  const n = Math.min(dates.length, nav.length);
  for (let i = 0; i < n; i += 1) {
    const d = dates[i];
    const v = nav[i];
    if (typeof d !== "string" || d.length < 7 || !isFiniteNumber(v) || v <= 0) continue;
    const ym = d.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) continue;
    if (!monthEndNav.has(ym)) orderedMonths.push(ym);
    monthEndNav.set(ym, v);
  }

  if (orderedMonths.length < 2) return [];
  orderedMonths.sort();

  const firstNav = nav.find((v) => isFiniteNumber(v) && v > 0) ?? null;
  const byYear = new Map<number, Array<number | null>>();
  const ensureYear = (year: number) => {
    let arr = byYear.get(year);
    if (!arr) {
      arr = Array<number | null>(12).fill(null);
      byYear.set(year, arr);
    }
    return arr;
  };

  let prevNav: number | null = firstNav;
  for (let i = 0; i < orderedMonths.length; i += 1) {
    const ym = orderedMonths[i]!;
    const curNav = monthEndNav.get(ym)!;
    const year = Number(ym.slice(0, 4));
    const monthIdx = Number(ym.slice(5, 7)) - 1;
    if (monthIdx >= 0 && monthIdx < 12 && prevNav !== null && prevNav > 0) {
      // Skip initial point if identical to firstNav and only 1 observation in first month
      if (i > 0 || Math.abs(curNav - prevNav) > 1e-12) {
        ensureYear(year)[monthIdx] = curNav / prevNav - 1;
      }
    }
    prevNav = curNav;
  }

  return [...byYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, months]) => {
      const present = months.filter((m): m is number => m !== null);
      const annual = present.length > 0 ? present.reduce((acc, r) => acc * (1 + r), 1) - 1 : null;
      return { year, months, annual };
    });
}

export interface AlignedComparisonSeries {
  dates: string[];
  runs: Array<{
    id: string;
    label: string;
    values: Array<number | null>;
  }>;
}

/**
 * Aligns 2–4 BacktestOut runs onto the union of their weekly dates and normalizes
 * each run's NAV to 100 at its first finite observation for direct visual comparison.
 */
export function normalizeRunsForComparison(runs: readonly BacktestOut[]): AlignedComparisonSeries {
  const dateSet = new Set<string>();
  for (const run of runs) {
    for (const d of run.weekly_series?.dates ?? []) {
      dateSet.add(d);
    }
  }
  const dates = [...dateSet].sort();

  const aligned = runs.map((run) => {
    const srcDates = run.weekly_series?.dates ?? [];
    const srcNav = run.weekly_series?.nav ?? [];
    const map = new Map<string, number>();
    let base: number | null = null;
    for (let i = 0; i < Math.min(srcDates.length, srcNav.length); i += 1) {
      const d = srcDates[i];
      const v = srcNav[i];
      if (typeof d === "string" && isFiniteNumber(v) && v > 0) {
        if (base === null) base = v;
        map.set(d, (v / base) * 100);
      }
    }
    return {
      id: run.id,
      label: `${run.deployment_name}, version ${run.version} (${run.id.slice(0, 6)})`,
      values: dates.map((d) => map.get(d) ?? null),
    };
  });

  return { dates, runs: aligned };
}

export interface SensitivityPlateauPayload {
  plateau?: boolean;
  plateau_oat?: boolean;
  plateau_heatmaps?: boolean;
  plateau_joint?: boolean;
  joint_positive_share?: number | null;
  joint_median_r?: number | null;
  tornado?: TornadoRow[];
  heatmaps?: SensitivityHeatmapData[];
}

/**
 * Extracts the B3 plateau evaluation payload from real worker backtest responses.
 *
 * `server/quant_worker/engine/validation/protocol.py:finish_sensitivity` writes
 * `{ status: "complete", ..., plateau: { plateau, plateau_oat, ..., tornado, heatmaps } }`
 * into `run.sensitivity` and also copies the inner plateau dict to `run.diagnostics.sensitivity`.
 * Falls back to a flat plateau payload for backwards compatibility.
 */
export function extractSensitivityPlateau(
  sensitivity: Record<string, unknown> | null | undefined,
  diagnostics?: Record<string, unknown> | null,
): SensitivityPlateauPayload | null {
  if (sensitivity && typeof sensitivity === "object" && !Array.isArray(sensitivity)) {
    const nested = sensitivity.plateau;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      return nested as SensitivityPlateauPayload;
    }
    if (
      typeof sensitivity.plateau === "boolean" ||
      Array.isArray(sensitivity.tornado) ||
      Array.isArray(sensitivity.heatmaps)
    ) {
      return sensitivity as SensitivityPlateauPayload;
    }
  }
  const diagSens = diagnostics?.sensitivity;
  if (diagSens && typeof diagSens === "object" && !Array.isArray(diagSens)) {
    return diagSens as SensitivityPlateauPayload;
  }
  return null;
}

/**
 * Unwraps headline summary metrics from real worker holdout rows.
 *
 * `server/quant_worker/engine/research.py:compute_holdout` nests headline scalars
 * under `holdout.metrics.summary` alongside nested dicts (`weekly_series`,
 * `significance`, `drawdown`, `benchmarks`, `walkforward`, `trials`).
 * Falls back to flat `metrics` when already flat.
 */
export function extractHoldoutSummaryMetrics(
  metrics: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) {
    return null;
  }
  const summary = metrics.summary;
  if (summary && typeof summary === "object" && !Array.isArray(summary)) {
    return summary as Record<string, unknown>;
  }
  return metrics;
}
