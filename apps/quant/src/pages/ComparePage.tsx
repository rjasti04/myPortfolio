import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, Download, FlaskConical, GitCompare, Search, X } from "lucide-react";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BacktestOut } from "@/api/types";
import { MultiRunOverlayChart } from "@/components/charts/QuantCharts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorState,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  PairedViewSwitch,
  VerdictBadge,
} from "@/components/ui";
import {
  formatMetricValue,
  getDiagValue,
  isFiniteNumber,
  normalizeRunsForComparison,
  type MetricFormatKind,
} from "@/lib/analytics";
import { cn } from "@/lib/cn";
import { buildCsv, fmtDate, fmtSignedNum, fmtSignedPct, humanize } from "@/lib/format";

interface CompareMetricRow {
  id: string;
  group: "Headline" | "Diagnostics";
  label: string;
  format: MetricFormatKind;
  higherIsBetter?: boolean;
  read: (run: BacktestOut) => unknown;
}

const COMPARE_METRICS: ReadonlyArray<CompareMetricRow> = [
  {
    id: "sharpe",
    group: "Headline",
    label: "Sharpe",
    format: "num2",
    higherIsBetter: true,
    read: (r) => r.metrics?.sharpe,
  },
  {
    id: "cagr",
    group: "Headline",
    label: "CAGR",
    format: "signedPct",
    higherIsBetter: true,
    read: (r) => r.metrics?.cagr,
  },
  {
    id: "vol",
    group: "Headline",
    label: "Annualised volatility",
    format: "pct",
    higherIsBetter: false,
    read: (r) => r.metrics?.vol,
  },
  {
    id: "sortino",
    group: "Headline",
    label: "Sortino",
    format: "num2",
    higherIsBetter: true,
    read: (r) => r.metrics?.sortino,
  },
  {
    id: "calmar",
    group: "Headline",
    label: "Calmar",
    format: "num2",
    higherIsBetter: true,
    read: (r) => r.metrics?.calmar,
  },
  {
    id: "max_dd",
    group: "Headline",
    label: "Max drawdown",
    format: "pct",
    higherIsBetter: false,
    read: (r) => r.metrics?.max_dd,
  },
  {
    id: "dsr",
    group: "Headline",
    label: "Deflated Sharpe (DSR)",
    format: "num3",
    higherIsBetter: true,
    read: (r) => r.metrics?.dsr,
  },
  {
    id: "psr_zero",
    group: "Headline",
    label: "PSR (Sharpe > 0)",
    format: "num3",
    higherIsBetter: true,
    read: (r) => r.metrics?.psr_zero,
  },
  {
    id: "turnover",
    group: "Headline",
    label: "Annual 1-way turnover",
    format: "pct",
    higherIsBetter: false,
    read: (r) => r.metrics?.turnover_annual_one_way,
  },
  {
    id: "cost_drag",
    group: "Headline",
    label: "Cost drag / yr",
    format: "bp",
    higherIsBetter: false,
    read: (r) => r.metrics?.cost_drag_bp,
  },
  {
    id: "breakeven",
    group: "Headline",
    label: "Break-even cost multiple",
    format: "ratio",
    higherIsBetter: true,
    read: (r) => r.metrics?.break_even_cost_multiple,
  },
  {
    id: "sharpe_lo",
    group: "Diagnostics",
    label: "Lo (2002) Sharpe",
    format: "num2",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "return_risk.sharpe_lo"),
  },
  {
    id: "ulcer",
    group: "Diagnostics",
    label: "Ulcer index",
    format: "num3",
    higherIsBetter: false,
    read: (r) => getDiagValue(r.diagnostics, "drawdown.ulcer"),
  },
  {
    id: "cdar95",
    group: "Diagnostics",
    label: "CDaR (95%)",
    format: "pct",
    higherIsBetter: false,
    read: (r) => getDiagValue(r.diagnostics, "drawdown.cdar95"),
  },
  {
    id: "cvar99",
    group: "Diagnostics",
    label: "Daily CVaR (99%)",
    format: "pct",
    higherIsBetter: false,
    read: (r) => getDiagValue(r.diagnostics, "tail.cvar99_daily"),
  },
  {
    id: "spy_beta",
    group: "Diagnostics",
    label: "SPY beta",
    format: "num2",
    read: (r) => getDiagValue(r.diagnostics, "benchmark.equity.beta"),
  },
  {
    id: "factor_alpha",
    group: "Diagnostics",
    label: "Factor alpha (ann.)",
    format: "signedPct",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "benchmark.factor.alpha"),
  },
  {
    id: "rolling36",
    group: "Diagnostics",
    label: "Rolling 36m Sharpe > 0",
    format: "pct",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "stability.rolling36_positive_share"),
  },
  {
    id: "boot_sr5",
    group: "Diagnostics",
    label: "Bootstrap Sharpe P5",
    format: "num2",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "bootstrap.sharpe_p5"),
  },
  {
    id: "boot_ploss",
    group: "Diagnostics",
    label: "Bootstrap P(loss)",
    format: "pct",
    higherIsBetter: false,
    read: (r) => getDiagValue(r.diagnostics, "bootstrap.p_loss"),
  },
];

function evaluateDelta(
  value: unknown,
  baseline: unknown,
  format: MetricFormatKind,
  higherIsBetter?: boolean,
): { text: string; outcome: "better" | "worse" | "neutral" } | null {
  if (!isFiniteNumber(value) || !isFiniteNumber(baseline)) return null;
  const diff = value - baseline;
  if (Math.abs(diff) < 1e-9) return { text: "0", outcome: "neutral" };
  let text: string;
  if (format === "pct" || format === "signedPct") text = fmtSignedPct(diff, 2);
  else if (format === "bp") text = `${fmtSignedNum(diff, 1)} bp`;
  else if (format === "ratio") text = `${fmtSignedNum(diff, 2)}×`;
  else if (format === "num3") text = fmtSignedNum(diff, 3);
  else text = fmtSignedNum(diff, 2);

  if (higherIsBetter === undefined) return { text, outcome: "neutral" };
  const improved = higherIsBetter ? diff > 0 : diff < 0;
  return { text, outcome: improved ? "better" : "worse" };
}

export function ComparePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [sameDeploymentOnly, setSameDeploymentOnly] = useState(false);

  const selectedIds = useMemo(() => {
    const raw = searchParams.get("runs") ?? "";
    const parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return [...new Set(parts)].slice(0, 4);
  }, [searchParams]);

  const setSelectedIds = (next: string[]) => {
    const deduped = [...new Set(next)].slice(0, 4);
    if (deduped.length === 0) {
      setSearchParams({}, { replace: true });
    } else {
      setSearchParams({ runs: deduped.join(",") }, { replace: true });
    }
  };

  const runsQuery = useQuery({
    queryKey: quantKeys.backtests(50),
    queryFn: () => quantQueries.backtests(50),
  });

  const detailQueries = useQueries({
    queries: selectedIds.map((id) => ({
      queryKey: quantKeys.backtest(id),
      queryFn: () => quantQueries.backtest(id),
      enabled: Boolean(id),
    })),
  });

  const succeededRuns = useMemo(
    () => (runsQuery.data?.runs ?? []).filter((r) => r.status === "succeeded"),
    [runsQuery.data?.runs],
  );

  const loadedRuns = useMemo(
    () => detailQueries.map((q) => q.data).filter((d): d is BacktestOut => Boolean(d)),
    [detailQueries],
  );

  const baselineDeploymentId = useMemo(() => {
    const firstId = selectedIds[0];
    if (!firstId) return null;
    const found = succeededRuns.find((r) => r.id === firstId) ?? loadedRuns.find((r) => r.id === firstId);
    return found?.deployment_id ?? null;
  }, [loadedRuns, selectedIds, succeededRuns]);

  const filteredRuns = useMemo(() => {
    const q = search.trim().toLowerCase();
    return succeededRuns.filter((r) => {
      if (sameDeploymentOnly && baselineDeploymentId && r.deployment_id !== baselineDeploymentId) {
        return false;
      }
      if (!q) return true;
      return (
        r.deployment_name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        (r.verdict ?? "").toLowerCase().includes(q) ||
        (r.mode ?? "").toLowerCase().includes(q)
      );
    });
  }, [baselineDeploymentId, sameDeploymentOnly, search, succeededRuns]);

  const anyDetailLoading = detailQueries.some((q) => q.isLoading);
  const anyDetailError = detailQueries.find((q) => q.isError)?.error;

  const aligned = useMemo(() => normalizeRunsForComparison(loadedRuns), [loadedRuns]);

  const toggleRun = (id: string) => {
    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((item) => item !== id));
    } else if (selectedIds.length < 4) {
      setSelectedIds([...selectedIds, id]);
    }
  };

  const exportComparisonCsv = () => {
    if (loadedRuns.length < 2) return;
    const headers = [
      "Group",
      "Metric",
      ...loadedRuns.map((r) => `${r.deployment_name} v${r.version} (${r.id.slice(0, 6)})`),
    ];
    const rows = COMPARE_METRICS.map((m) => [
      m.group,
      m.label,
      ...loadedRuns.map((r) => formatMetricValue(m.read(r), m.format)),
    ]);
    const csv = buildCsv(headers, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "quant-run-comparison.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  if (runsQuery.isLoading) {
    return <LoadingState message="Loading backtest runs for comparison…" />;
  }
  if (runsQuery.isError) {
    return (
      <ErrorState
        message={runsQuery.error instanceof Error ? runsQuery.error.message : "Could not load runs."}
        onRetry={() => void runsQuery.refetch()}
      />
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <PairedViewSwitch
            ariaLabel="Backtest views"
            items={[
              {
                to: "/backtests",
                label: "Runs & Queue",
                icon: <FlaskConical className="h-3.5 w-3.5" />,
                active: false,
              },
              {
                to: "/compare",
                label: "Compare Runs",
                icon: <GitCompare className="h-3.5 w-3.5" />,
                active: true,
                badge: selectedIds.length > 0 ? `${selectedIds.length}/4` : undefined,
              },
            ]}
          />
          <div>
            <h1 className="q-display text-2xl font-bold text-[var(--q-text-primary)]">Compare Runs</h1>
            <p className="text-xs text-[var(--q-text-secondary)]">
              Overlay normalized equity curves and diff headline metrics &amp; diagnostics across 2 to 4 succeeded
              backtests.
            </p>
          </div>
        </div>
        {loadedRuns.length >= 2 && (
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Download className="h-3.5 w-3.5" />}
            onClick={exportComparisonCsv}
          >
            Export diff CSV
          </Button>
        )}
      </div>

      {/* Run Picker */}
      <Card>
        <CardHeader
          title="Select runs to compare (2–4)"
          description="Run #1 acts as the baseline for directional deltas in the comparison matrix."
          meta={`${selectedIds.length} / 4`}
          icon={<GitCompare className="h-4 w-4" />}
          actions={
            selectedIds.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
                Clear selection
              </Button>
            )
          }
        />
        <CardContent className="space-y-3">
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {selectedIds.map((id, idx) => {
                const summary = succeededRuns.find((r) => r.id === id) ?? loadedRuns.find((r) => r.id === id);
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1.5 rounded-[var(--q-radius-full)] border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] px-2.5 py-1 text-xs text-[var(--q-text-primary)]"
                  >
                    <span className="q-num font-semibold text-[var(--q-accent)]">#{idx + 1}</span>
                    <span className="max-w-[180px] truncate">
                      {summary ? `${summary.deployment_name} v${summary.version}` : id.slice(0, 8)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${summary?.deployment_name ?? id} from comparison`}
                      onClick={() => toggleRun(id)}
                      className="rounded p-0.5 text-[var(--q-text-muted)] hover:text-[var(--q-text-primary)] cursor-pointer"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          {succeededRuns.length === 0 ? (
            <EmptyState
              title="No succeeded backtest runs available"
              description="Run at least two backtests to compare their performance and diagnostics."
              action={
                <Button variant="primary" size="sm" onClick={() => navigate("/backtests")}>
                  Go to Backtests
                </Button>
              }
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] max-w-xs flex-1">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--q-text-muted)]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter succeeded runs…"
                    aria-label="Filter succeeded runs"
                    className="h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] pl-8 pr-3 text-xs text-[var(--q-text-primary)]"
                  />
                </div>
                {baselineDeploymentId && (
                  <button
                    type="button"
                    aria-pressed={sameDeploymentOnly}
                    onClick={() => setSameDeploymentOnly((v) => !v)}
                    className={cn(
                      "rounded-[var(--q-radius-sm)] border px-3 py-1 text-xs font-medium transition-colors cursor-pointer",
                      sameDeploymentOnly
                        ? "border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                        : "border-[var(--q-border-default)] bg-[var(--q-bg-inset)] text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]",
                    )}
                  >
                    Same deployment as #1
                  </button>
                )}
              </div>

              <div className="grid max-h-56 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                {filteredRuns.map((run) => {
                  const checked = selectedIds.includes(run.id);
                  const disabled = !checked && selectedIds.length >= 4;
                  return (
                    <label
                      key={run.id}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-[var(--q-radius-sm)] border px-3 py-2 text-xs transition-colors",
                        checked
                          ? "border-[var(--q-accent-border)] bg-[var(--q-accent-soft)]"
                          : "border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] hover:border-[var(--q-border-strong)]",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={() => toggleRun(run.id)}
                          className="accent-[var(--q-accent-fill)]"
                        />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-[var(--q-text-primary)]">
                            {run.deployment_name} v{run.version}
                          </span>
                          <span className="q-num text-[11px] text-[var(--q-text-muted)]">
                            {run.id.slice(0, 8)} · {fmtDate(run.created_at, { time: false })}
                            {run.mode ? ` · ${humanize(run.mode)}` : ""}
                          </span>
                        </span>
                      </span>
                      <VerdictBadge
                        verdict={run.verdict}
                        verdictState={run.verdict_state}
                        verdictNote={run.verdict_note}
                      />
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {selectedIds.length < 2 ? (
        <InlineAlert tone="info" title="Choose at least two runs">
          Select {2 - selectedIds.length} more succeeded run
          {2 - selectedIds.length === 1 ? "" : "s"} above to overlay normalized equity curves and inspect metric diffs.
        </InlineAlert>
      ) : anyDetailLoading ? (
        <LoadingState message="Loading selected backtest tearsheets…" />
      ) : anyDetailError ? (
        <ErrorState
          message={
            anyDetailError instanceof Error ? anyDetailError.message : "Could not load one or more selected runs."
          }
        />
      ) : (
        <>
          <MultiRunOverlayChart aligned={aligned} />

          <Card>
            <CardHeader
              title="Metrics &amp; diagnostics comparison"
              description="Deltas shown relative to Run #1 baseline (↑ better / ↓ worse per metric direction)."
              meta={`${loadedRuns.length} runs`}
            />
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <caption className="sr-only">Side-by-side metrics and diagnostics diff</caption>
                  <thead>
                    <tr className="border-b border-[var(--q-border-default)] text-[11px] uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                      <th scope="col" className="px-3 py-2">
                        Metric
                      </th>
                      {loadedRuns.map((run, idx) => (
                        <th key={run.id} scope="col" className="px-3 py-2 text-right">
                          <div className="inline-flex flex-col items-end gap-0.5">
                            <Link
                              to={`/validation/${encodeURIComponent(run.id)}`}
                              className="font-semibold text-[var(--q-accent)] hover:underline"
                            >
                              #{idx + 1} {run.deployment_name} v{run.version}
                            </Link>
                            <span className="inline-flex items-center gap-1 normal-case">
                              <Badge tone="neutral">{run.id.slice(0, 6)}</Badge>
                              {run.hindsight_selected && <HindsightBadge />}
                            </span>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--q-border-subtle)]">
                    {COMPARE_METRICS.map((metric) => {
                      const baseVal = loadedRuns[0] ? metric.read(loadedRuns[0]) : null;
                      return (
                        <tr key={metric.id}>
                          <th
                            scope="row"
                            className="whitespace-nowrap px-3 py-2 font-medium text-[var(--q-text-primary)]"
                          >
                            <span>{metric.label}</span>
                            <span className="ml-1.5 text-[10px] font-normal text-[var(--q-text-muted)]">
                              {metric.group}
                            </span>
                          </th>
                          {loadedRuns.map((run, idx) => {
                            const val = metric.read(run);
                            const delta =
                              idx > 0 ? evaluateDelta(val, baseVal, metric.format, metric.higherIsBetter) : null;
                            return (
                              <td
                                key={run.id}
                                className="q-num whitespace-nowrap px-3 py-2 text-right text-[var(--q-text-primary)]"
                              >
                                <span className="font-medium">{formatMetricValue(val, metric.format)}</span>
                                {delta !== null && (
                                  <span
                                    title={
                                      delta.outcome === "better"
                                        ? "Improved vs Run #1"
                                        : delta.outcome === "worse"
                                          ? "Worse vs Run #1"
                                          : "Relative to Run #1"
                                    }
                                    className={cn(
                                      "ml-1.5 inline-flex items-center gap-0.5 text-[11px]",
                                      delta.outcome === "better"
                                        ? "font-medium text-[var(--q-positive)]"
                                        : delta.outcome === "worse"
                                          ? "font-medium text-[var(--q-negative)]"
                                          : "text-[var(--q-text-muted)]",
                                    )}
                                  >
                                    {delta.outcome === "better" && (
                                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    {delta.outcome === "worse" && (
                                      <ArrowDownRight className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>({delta.text})</span>
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
