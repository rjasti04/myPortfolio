import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Download, X } from "lucide-react";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BacktestOut } from "@/api/types";
import { MultiRunOverlayChart } from "@/components/charts/QuantCharts";
import { ResultsNav } from "@/components/quant/SectionNav";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  PageHeader,
  Switch,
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
import { buildCsv, fmtDate, fmtSignedNum, fmtSignedPct } from "@/lib/format";
import { RUN_KIND_LABELS, runKind } from "@/lib/run-words";

interface CompareMetricRow {
  id: string;
  group: "Main figures" | "More detail";
  label: string;
  format: MetricFormatKind;
  higherIsBetter?: boolean;
  read: (run: BacktestOut) => unknown;
}

const COMPARE_METRICS: ReadonlyArray<CompareMetricRow> = [
  {
    id: "sharpe",
    group: "Main figures",
    label: "Sharpe",
    format: "num2",
    higherIsBetter: true,
    read: (r) => r.metrics?.sharpe,
  },
  {
    id: "cagr",
    group: "Main figures",
    label: "CAGR",
    format: "signedPct",
    higherIsBetter: true,
    read: (r) => r.metrics?.cagr,
  },
  {
    id: "vol",
    group: "Main figures",
    label: "Volatility",
    format: "pct",
    higherIsBetter: false,
    read: (r) => r.metrics?.vol,
  },
  {
    id: "sortino",
    group: "Main figures",
    label: "Sortino",
    format: "num2",
    higherIsBetter: true,
    read: (r) => r.metrics?.sortino,
  },
  {
    id: "calmar",
    group: "Main figures",
    label: "Calmar",
    format: "num2",
    higherIsBetter: true,
    read: (r) => r.metrics?.calmar,
  },
  {
    id: "max_dd",
    group: "Main figures",
    label: "Max drawdown",
    format: "pct",
    higherIsBetter: false,
    read: (r) => r.metrics?.max_dd,
  },
  {
    id: "dsr",
    group: "Main figures",
    label: "Deflated Sharpe",
    format: "num3",
    higherIsBetter: true,
    read: (r) => r.metrics?.dsr,
  },
  {
    id: "psr_zero",
    group: "Main figures",
    label: "Chance Sharpe is above 0",
    format: "num3",
    higherIsBetter: true,
    read: (r) => r.metrics?.psr_zero,
  },
  {
    id: "turnover",
    group: "Main figures",
    label: "Turnover a year",
    format: "pct",
    higherIsBetter: false,
    read: (r) => r.metrics?.turnover_annual_one_way,
  },
  {
    id: "cost_drag",
    group: "Main figures",
    label: "Cost drag a year",
    format: "bp",
    higherIsBetter: false,
    read: (r) => r.metrics?.cost_drag_bp,
  },
  {
    id: "breakeven",
    group: "Main figures",
    label: "Break-even costs",
    format: "ratio",
    higherIsBetter: true,
    read: (r) => r.metrics?.break_even_cost_multiple,
  },
  {
    id: "sharpe_lo",
    group: "More detail",
    label: "Sharpe corrected for streaks",
    format: "num2",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "return_risk.sharpe_lo"),
  },
  {
    id: "ulcer",
    group: "More detail",
    label: "Ulcer index",
    format: "num3",
    higherIsBetter: false,
    read: (r) => getDiagValue(r.diagnostics, "drawdown.ulcer"),
  },
  {
    id: "cdar95",
    group: "More detail",
    label: "CDaR (95%)",
    format: "pct",
    higherIsBetter: false,
    read: (r) => getDiagValue(r.diagnostics, "drawdown.cdar95"),
  },
  {
    id: "cvar99",
    group: "More detail",
    label: "Daily CVaR (99%)",
    format: "pct",
    higherIsBetter: false,
    read: (r) => getDiagValue(r.diagnostics, "tail.cvar99_daily"),
  },
  {
    id: "spy_beta",
    group: "More detail",
    label: "SPY beta",
    format: "num2",
    read: (r) => getDiagValue(r.diagnostics, "benchmark.equity.beta"),
  },
  {
    id: "factor_alpha",
    group: "More detail",
    label: "Factor alpha a year",
    format: "signedPct",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "benchmark.factor.alpha"),
  },
  {
    id: "rolling36",
    group: "More detail",
    label: "3-year stretches with Sharpe above 0",
    format: "pct",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "stability.rolling36_positive_share"),
  },
  {
    id: "boot_sr5",
    group: "More detail",
    label: "Reshuffled Sharpe, unlucky 5%",
    format: "num2",
    higherIsBetter: true,
    read: (r) => getDiagValue(r.diagnostics, "bootstrap.sharpe_p5"),
  },
  {
    id: "boot_ploss",
    group: "More detail",
    label: "Reshuffled chance of a loss",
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
  if (Math.abs(diff) < 1e-9) return { text: "no difference", outcome: "neutral" };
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
  const [pickerOpen, setPickerOpen] = useState(() => (searchParams.get("runs") ?? "").split(",").length < 2);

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
      ...loadedRuns.map((r) => `${r.deployment_name} version ${r.version} (${r.id.slice(0, 6)})`),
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
    return <LoadingState message="Loading tests…" />;
  }
  if (runsQuery.isError) {
    return (
      <ErrorState
        message={runsQuery.error instanceof Error ? runsQuery.error.message : "Could not load the tests."}
        onRetry={() => void runsQuery.refetch()}
      />
    );
  }

  const missing = 2 - selectedIds.length;

  return (
    <div className="space-y-5">
      <ResultsNav />
      <PageHeader
        title="Compare"
        description="Put 2 to 4 finished tests side by side. The first one you choose is the one the others are measured against."
        actions={
          loadedRuns.length >= 2 && (
            <Button leftIcon={<Download className="h-4 w-4" />} onClick={exportComparisonCsv}>
              Download CSV
            </Button>
          )
        }
      />

      <Card>
        <CardHeader
          title="Tests to compare"
          meta={`${selectedIds.length} of 4`}
          actions={
            selectedIds.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
                Clear all
              </Button>
            )
          }
        />
        <CardContent className="space-y-4">
          {selectedIds.length > 0 && (
            <ol className="flex flex-wrap gap-2">
              {selectedIds.map((id, idx) => {
                const summary = succeededRuns.find((r) => r.id === id) ?? loadedRuns.find((r) => r.id === id);
                return (
                  <li key={id} className="flex items-center gap-2 bg-[var(--q-bg-hover)] pl-3">
                    <span className="q-display q-num font-semibold">{idx + 1}</span>
                    <span>{summary ? `${summary.deployment_name}, version ${summary.version}` : id.slice(0, 8)}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${summary ? `${summary.deployment_name} version ${summary.version}` : id}`}
                      onClick={() => toggleRun(id)}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ol>
          )}

          {succeededRuns.length === 0 ? (
            <EmptyState
              title="There are no finished tests yet"
              description="Finish at least two, then compare them here."
              action={
                <Button variant="primary" onClick={() => navigate("/backtests")}>
                  Go to Backtests
                </Button>
              }
            />
          ) : (
            <details open={pickerOpen} onToggle={(e) => setPickerOpen(e.currentTarget.open)}>
              <summary className="min-h-6 cursor-pointer font-medium">Choose from finished tests</summary>
              <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-3">
                <Field
                  label="Search finished tests"
                  type="search"
                  value={search}
                  onValueChange={setSearch}
                  className="w-full max-w-xs"
                />
                {baselineDeploymentId && (
                  <Switch
                    className="min-h-11"
                    checked={sameDeploymentOnly}
                    onCheckedChange={setSameDeploymentOnly}
                    label="Same strategy as the first"
                  />
                )}
              </div>
              {filteredRuns.length === 0 ? (
                <p className="mt-4 text-[var(--q-text-secondary)]">No finished test matches.</p>
              ) : (
                <ul className="mt-3 grid max-h-72 gap-x-8 overflow-y-auto lg:grid-cols-2">
                  {filteredRuns.map((run) => {
                    const checked = selectedIds.includes(run.id);
                    return (
                      <li key={run.id} className="border-b border-[var(--q-rule)]">
                        <label className="flex min-h-14 cursor-pointer items-center gap-3 py-1 has-disabled:cursor-not-allowed">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!checked && selectedIds.length >= 4}
                            onChange={() => toggleRun(run.id)}
                            className="size-5 shrink-0"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium">
                              {run.deployment_name}, version {run.version}
                            </span>
                            <span className="q-num text-xs text-[var(--q-text-secondary)]">
                              {RUN_KIND_LABELS[runKind(run)]}, {fmtDate(run.created_at)}
                            </span>
                          </span>
                          <VerdictBadge
                            verdict={run.verdict}
                            verdictState={run.verdict_state}
                            verdictNote={run.verdict_note}
                          />
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </details>
          )}
        </CardContent>
      </Card>

      {selectedIds.length < 2 ? (
        succeededRuns.length > 0 && (
          <InlineAlert tone="info">
            Choose {missing === 1 ? "one more test" : "two tests"} to see them side by side.
          </InlineAlert>
        )
      ) : anyDetailLoading ? (
        <LoadingState message="Loading the tests you chose…" />
      ) : anyDetailError ? (
        <ErrorState
          message={anyDetailError instanceof Error ? anyDetailError.message : "Could not load one of the tests."}
          onRetry={() => detailQueries.forEach((q) => q.isError && void q.refetch())}
        />
      ) : (
        <>
          <MultiRunOverlayChart aligned={aligned} />

          <Card>
            <CardHeader
              title="Figures side by side"
              description="Under each figure is how it differs from the first test."
            />
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <caption className="sr-only">Figures of the chosen tests, side by side</caption>
                  <thead>
                    <tr className="border-b-2 border-[var(--q-track)] align-bottom">
                      <th
                        scope="col"
                        className="sticky left-0 z-[1] bg-[var(--q-bg-surface)] py-2 pr-4 text-xs font-semibold text-[var(--q-text-secondary)]"
                      >
                        Figure
                      </th>
                      {loadedRuns.map((run, idx) => (
                        <th
                          key={run.id}
                          scope="col"
                          className="min-w-25 px-2 py-2 text-right font-normal sm:min-w-36 sm:px-3"
                        >
                          <Link
                            to={`/validation/${encodeURIComponent(run.id)}`}
                            className="q-display font-semibold underline underline-offset-4"
                          >
                            {idx + 1}. {run.deployment_name}
                          </Link>
                          <span className="q-num block text-xs text-[var(--q-text-secondary)]">
                            Version {run.version}, {fmtDate(run.created_at, { time: false })}
                          </span>
                          {run.hindsight_selected && <HindsightBadge />}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  {(["Main figures", "More detail"] as const).map((group) => (
                    <tbody key={group} className="divide-y divide-[var(--q-rule)]">
                      <tr>
                        <th
                          scope="rowgroup"
                          colSpan={loadedRuns.length + 1}
                          className="q-display pt-5 pb-1 text-base font-semibold"
                        >
                          {group}
                        </th>
                      </tr>
                      {COMPARE_METRICS.filter((metric) => metric.group === group).map((metric) => {
                        const baseVal = loadedRuns[0] ? metric.read(loadedRuns[0]) : null;
                        return (
                          <tr key={metric.id}>
                            <th
                              scope="row"
                              className="sticky left-0 z-[1] bg-[var(--q-bg-surface)] py-2 pr-2 align-top text-sm font-medium max-sm:min-w-24 max-sm:max-w-[42vw]"
                            >
                              {metric.label}
                            </th>
                            {loadedRuns.map((run, idx) => {
                              const val = metric.read(run);
                              const delta =
                                idx > 0 ? evaluateDelta(val, baseVal, metric.format, metric.higherIsBetter) : null;
                              return (
                                <td
                                  key={run.id}
                                  className="q-num whitespace-nowrap px-2 py-2 text-right align-top sm:px-3"
                                >
                                  <span className="block font-medium">{formatMetricValue(val, metric.format)}</span>
                                  {delta && (
                                    <span
                                      className={cn(
                                        "text-xs",
                                        delta.outcome === "better"
                                          ? "text-[var(--q-positive)]"
                                          : delta.outcome === "worse"
                                            ? "text-[var(--q-negative)]"
                                            : "text-[var(--q-text-secondary)]",
                                      )}
                                    >
                                      {delta.text}
                                      {delta.outcome !== "neutral" && `, ${delta.outcome}`}
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  ))}
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
