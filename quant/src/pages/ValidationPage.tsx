import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  CheckCircle2,
  FileText,
  FlaskConical,
  GitCompare,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  Sliders,
  XCircle,
} from "lucide-react";
import { quantSend } from "@/api/client";
import { useJobTracker } from "@/api/JobTrackerContext";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BacktestOut, JobOut } from "@/api/types";
import {
  DrawdownChart,
  EquityCurveChart,
  MonthlyReturnsChart,
  RollingSharpeChart,
  SensitivityHeatmapChart,
  SensitivityTornadoChart,
  type RollingSharpePoint,
} from "@/components/charts/QuantCharts";
import { B2DiagnosticsView } from "@/components/quant/B2DiagnosticsView";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  MetricCard,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  VerdictBadge,
  useToast,
} from "@/components/ui";
import {
  extractHoldoutSummaryMetrics,
  extractSensitivityPlateau,
  formatMetricValue,
  getDiagValue,
  HEADLINE_METRICS,
  isFiniteNumber,
} from "@/lib/analytics";
import { fmtDate, fmtNum, fmtPct, humanize } from "@/lib/format";

export function getValidationPollInterval(
  status: string,
  error: unknown,
  run: BacktestOut | undefined
): number | false {
  if (status === "error" || error) return false;
  return isUnsettledRun(run) ? 3000 : false;
}

function isUnsettledRun(run: BacktestOut | undefined): boolean {
  if (!run) return false;
  if (run.status === "running") return true;
  return (
    run.status === "succeeded" &&
    (run.sensitivity_status === "pending" || run.sensitivity_status === "in_progress")
  );
}

function GateResultBadge({
  passed,
  applicable,
}: {
  passed?: boolean | null;
  applicable?: boolean;
}) {
  if (applicable === false) {
    return <Badge tone="neutral">Not applicable</Badge>;
  }
  if (passed === true) {
    return (
      <Badge tone="positive" icon={<CheckCircle2 className="h-3 w-3" />}>
        Passed
      </Badge>
    );
  }
  if (passed === false) {
    return (
      <Badge tone="negative" icon={<XCircle className="h-3 w-3" />}>
        Failed
      </Badge>
    );
  }
  return <Badge tone="neutral">Pending</Badge>;
}

function formatGateCell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return fmtNum(value, 3);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function ValidationPage() {
  const { runId: routeRunId } = useParams<{ runId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { trackJob } = useJobTracker();
  const { notify } = useToast();

  const [holdoutConfirmOpen, setHoldoutConfirmOpen] = useState(false);
  const [holdoutBusy, setHoldoutBusy] = useState(false);
  const [holdoutError, setHoldoutError] = useState<string | null>(null);

  const runsQuery = useQuery({
    queryKey: quantKeys.backtests(50),
    queryFn: () => quantQueries.backtests(50),
  });

  const catalogQuery = useQuery({
    queryKey: quantKeys.catalog(),
    queryFn: quantQueries.catalog,
    staleTime: 5 * 60_000,
  });

  const recentRuns = useMemo(() => runsQuery.data?.runs ?? [], [runsQuery.data?.runs]);
  const activeRunId = routeRunId || recentRuns[0]?.id || "";

  const detailQuery = useQuery({
    queryKey: quantKeys.backtest(activeRunId),
    queryFn: () => quantQueries.backtest(activeRunId),
    enabled: Boolean(activeRunId),
    refetchInterval: (query) =>
      getValidationPollInterval(query.state.status, query.state.error, query.state.data),
  });

  // Invalidate list & deployment queries once the currently viewed polled run settles.
  const unsettledRunIdRef = useRef<string | null>(null);
  useEffect(() => {
    const currentlyUnsettled = isUnsettledRun(detailQuery.data);
    if (
      activeRunId &&
      unsettledRunIdRef.current === activeRunId &&
      !currentlyUnsettled &&
      detailQuery.data
    ) {
      void queryClient.invalidateQueries({ queryKey: quantKeys.backtests(50) });
      void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
      void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
    }
    unsettledRunIdRef.current = currentlyUnsettled && activeRunId ? activeRunId : null;
  }, [activeRunId, detailQuery.data, queryClient]);

  useEffect(() => {
    setHoldoutError(null);
    setHoldoutConfirmOpen(false);
  }, [activeRunId]);

  const pickerOptions = useMemo(() => {
    const opts = recentRuns.map((run) => ({
      value: run.id,
      label: `${run.deployment_name} v${run.version} · ${fmtDate(run.created_at, { time: false })} · ${
        run.verdict ? humanize(run.verdict) : humanize(run.status)
      }${run.mode && run.mode !== "single" ? ` · ${humanize(run.mode)}` : ""}`,
    }));
    // Prepend deep-linked run if older than the newest 50 runs (R88)
    if (
      activeRunId &&
      detailQuery.data &&
      !recentRuns.some((r) => r.id === activeRunId)
    ) {
      const r = detailQuery.data;
      opts.unshift({
        value: r.id,
        label: `${r.deployment_name} v${r.version} · ${fmtDate(r.created_at, { time: false })} · ${
          r.verdict ? humanize(r.verdict) : humanize(r.status)
        }`,
      });
    }
    return opts;
  }, [activeRunId, detailQuery.data, recentRuns]);

  if (runsQuery.isLoading && !routeRunId) {
    return <LoadingState message="Loading backtest runs…" />;
  }
  if (runsQuery.isError && !routeRunId) {
    return (
      <ErrorState
        message={runsQuery.error instanceof Error ? runsQuery.error.message : "Could not load runs."}
        onRetry={() => void runsQuery.refetch()}
      />
    );
  }
  if (!activeRunId) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
          Validation &amp; Analytics
        </h1>
        <EmptyState
          title="No backtest runs yet"
          description="Queue a backtest from the Backtests screen or any pre-registered Deployment Workspace."
          action={
            <Button variant="primary" size="sm" onClick={() => navigate("/backtests")}>
              Go to Backtests
            </Button>
          }
        />
      </div>
    );
  }

  if (detailQuery.isLoading) {
    return <LoadingState message="Loading validation tearsheet…" />;
  }
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <ErrorState
        message={
          detailQuery.error instanceof Error
            ? detailQuery.error.message
            : "Could not load validation report."
        }
        onRetry={() => void detailQuery.refetch()}
      />
    );
  }

  const run = detailQuery.data;
  const unjudged =
    run.status === "succeeded" && run.sensitivity_status === "none" && !run.verdict;
  const preregGates =
    run.preregistration &&
    typeof run.preregistration.gates === "object" &&
    run.preregistration.gates !== null
      ? (run.preregistration.gates as Record<string, number>)
      : {};
  const heatmapThreshold =
    preregGates.heatmap_cell_r_min ??
    catalogQuery.data?.preregistration.gate_defaults.heatmap_cell_r_min ??
    0.5;

  const sensProgress = run.sensitivity as {
    done?: number;
    total?: number;
  } | null;
  const sens = extractSensitivityPlateau(run.sensitivity, run.diagnostics);
  const holdoutSummary = extractHoldoutSummaryMetrics(run.holdout?.metrics);
  const holdoutPassRule =
    run.holdout?.metrics && typeof run.holdout.metrics.pass_rule === "string"
      ? run.holdout.metrics.pass_rule
      : null;

  const rollingPoints = (getDiagValue(run.diagnostics, "stability.rolling36_sharpe") ??
    []) as RollingSharpePoint[];
  const rollingPosShare = getDiagValue(run.diagnostics, "stability.rolling36_positive_share") as
    | number
    | null
    | undefined;

  const canRunHoldout =
    run.status === "succeeded" && run.matches_version && !run.holdout;

  const runHoldout = async () => {
    setHoldoutBusy(true);
    setHoldoutError(null);
    const res = await quantSend<JobOut>(
      `/backtests/${encodeURIComponent(run.id)}/holdout`,
      { method: "POST" }
    );
    setHoldoutBusy(false);
    setHoldoutConfirmOpen(false);
    if (!res.ok || !res.data) {
      setHoldoutError(res.message || "Could not queue holdout.");
      return;
    }
    trackJob({
      id: res.data.id,
      status: res.data.status,
      progress: res.data.progress,
      label: `Holdout · ${run.deployment_name}`,
    });
    notify({
      title: "One-time holdout queued",
      description: "Tracking progress in the topbar Jobs monitor.",
      tone: "info",
    });
  };

  return (
    <div className="space-y-5">
      {/* Header & Run Picker */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
              {run.deployment_name} · v{run.version}
            </h1>
            {unjudged ? (
              <Badge tone="neutral">Verdict: not judged</Badge>
            ) : (
              <VerdictBadge verdict={run.verdict} prefix="Verdict" />
            )}
            {run.hindsight_selected && <HindsightBadge />}
            {(run.mode === "combined" || !run.matches_version) && (
              <Badge tone="neutral">Combined run</Badge>
            )}
            {run.mode === "walk_forward" && <Badge tone="neutral">Walk-forward</Badge>}
          </div>
          <p className="q-num text-xs text-[var(--q-text-secondary)]">
            Run {run.id.slice(0, 8)} · Status: {humanize(run.status)} · Window:{" "}
            {run.start_date ? `${run.start_date} → ${run.end_date}` : "—"} · Snapshot:{" "}
            {run.snapshot_session_date ?? "—"} · Finished: {fmtDate(run.finished_at)}
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          {pickerOptions.length > 0 && (
            <Select
              label="Select run"
              value={activeRunId}
              onValueChange={(nextId) =>
                navigate(`/validation/${encodeURIComponent(nextId)}`)
              }
              options={pickerOptions}
              className="min-w-[260px]"
            />
          )}
          <Button
            variant="outline"
            size="sm"
            leftIcon={<GitCompare className="h-3.5 w-3.5" />}
            onClick={() => navigate(`/compare?runs=${encodeURIComponent(run.id)}`)}
          >
            Compare
          </Button>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            loading={detailQuery.isFetching}
            onClick={() => void detailQuery.refetch()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Live status notices */}
      {run.status === "failed" && (
        <InlineAlert tone="negative" title="Backtest failed">
          {run.error || "The backtest did not complete."}
        </InlineAlert>
      )}
      {run.status === "running" && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2.5 rounded-[var(--q-radius-md)] border border-[var(--q-info-border)] bg-[var(--q-info-soft)] px-4 py-3 text-xs text-[var(--q-text-primary)]"
        >
          <Loader2 className="h-4 w-4 animate-spin text-[var(--q-info)]" aria-hidden="true" />
          <span>Backtest is running. Polling automatically for completion…</span>
        </div>
      )}
      {run.status === "succeeded" &&
        (run.sensitivity_status === "pending" || run.sensitivity_status === "in_progress") && (
          <div
            role="status"
            aria-live="polite"
            className="space-y-2 rounded-[var(--q-radius-md)] border border-[var(--q-info-border)] bg-[var(--q-info-soft)] px-4 py-3 text-xs text-[var(--q-text-primary)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--q-info)]" aria-hidden="true" />
                {run.sensitivity_status === "pending"
                  ? "Sensitivity grid queued — final verdict waits for grid completion."
                  : isFiniteNumber(sensProgress?.done) && isFiniteNumber(sensProgress?.total)
                    ? `Sensitivity grid running: ${sensProgress.done} of ${sensProgress.total} configurations complete.`
                    : "Sensitivity grid running — polling automatically…"}
              </span>
            </div>
            {isFiniteNumber(sensProgress?.done) &&
              isFiniteNumber(sensProgress?.total) &&
              sensProgress.total > 0 && (
              <progress
                aria-label="Sensitivity grid progress"
                value={sensProgress.done}
                max={sensProgress.total}
                className="h-1.5 w-full overflow-hidden rounded-full accent-[var(--q-accent-fill)]"
              />
            )}
          </div>
        )}

      {/* 5-Tab Institutional Tearsheet */}
      {run.status === "succeeded" && (
        <Tabs defaultValue="summary">
          <TabsList aria-label="Validation tearsheet sections">
            <TabsTrigger value="summary">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Summary &amp; Gates
            </TabsTrigger>
            <TabsTrigger value="curves">
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              Performance &amp; Curves
            </TabsTrigger>
            <TabsTrigger value="sensitivity">
              <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
              Sensitivity (B3)
            </TabsTrigger>
            <TabsTrigger value="diagnostics">
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              B2 Diagnostics
            </TabsTrigger>
            <TabsTrigger value="prereg">
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              Pre-Reg &amp; Holdout
            </TabsTrigger>
          </TabsList>

          {/* Tab 1: Summary & Gates */}
          <TabsContent value="summary" className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                label="Sharpe ratio"
                value={formatMetricValue(run.metrics?.sharpe, "num2")}
                hint={`DSR ${formatMetricValue(run.metrics?.dsr, "num3")}`}
              />
              <MetricCard
                label="CAGR"
                value={formatMetricValue(run.metrics?.cagr, "signedPct")}
                hint={`Vol ${formatMetricValue(run.metrics?.vol, "pct")}`}
              />
              <MetricCard
                label="Max drawdown"
                value={formatMetricValue(run.metrics?.max_dd, "pct")}
                hint={`Calmar ${formatMetricValue(run.metrics?.calmar, "num2")}`}
              />
              <MetricCard
                label="Break-even cost mult."
                value={formatMetricValue(run.metrics?.break_even_cost_multiple, "ratio")}
                hint={`Cost drag ${formatMetricValue(run.metrics?.cost_drag_bp, "bp")}`}
              />
            </div>

            <Card>
              <CardHeader title="Headline metrics" icon={<FlaskConical className="h-4 w-4" />} />
              <CardContent>
                {run.metrics ? (
                  <dl className="grid gap-2.5 text-xs sm:grid-cols-3 lg:grid-cols-5">
                    {HEADLINE_METRICS.map((m) => (
                      <div
                        key={m.key}
                        className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2"
                      >
                        <dt className="text-[11px] text-[var(--q-text-muted)]">{m.label}</dt>
                        <dd className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                          {formatMetricValue(run.metrics?.[m.key], m.format)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <EmptyState title="No headline metrics recorded" />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader
                title="Validation gates"
                meta={run.gate_results?.length ?? 0}
                icon={<CheckCircle2 className="h-4 w-4" />}
              />
              <CardContent>
                {Array.isArray(run.gate_results) && run.gate_results.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <caption className="sr-only">Validation gate results</caption>
                      <thead>
                        <tr className="border-b border-[var(--q-border-default)] text-[11px] uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                          <th scope="col" className="px-3 py-2">Gate</th>
                          <th scope="col" className="px-3 py-2 text-right">Value</th>
                          <th scope="col" className="px-3 py-2 text-right">Threshold</th>
                          <th scope="col" className="px-3 py-2">Result</th>
                          <th scope="col" className="px-3 py-2">Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--q-border-subtle)]">
                        {run.gate_results.map((gate, idx) => (
                          <tr key={`${gate.name ?? "gate"}-${idx}`}>
                            <th scope="row" className="px-3 py-2 font-medium text-[var(--q-text-primary)]">
                              {humanize(gate.name)}
                            </th>
                            <td className="q-num px-3 py-2 text-right text-[var(--q-text-primary)]">
                              {formatGateCell(gate.value)}
                            </td>
                            <td className="q-num px-3 py-2 text-right text-[var(--q-text-secondary)]">
                              {formatGateCell(gate.threshold)}
                            </td>
                            <td className="px-3 py-2">
                              <GateResultBadge passed={gate.passed} applicable={gate.applicable} />
                            </td>
                            <td className="px-3 py-2 text-[var(--q-text-secondary)]">
                              {gate.note ? String(gate.note) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState title="No gate results yet" />
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Tab 2: Performance & Curves */}
          <TabsContent value="curves" className="space-y-4">
            <EquityCurveChart
              dates={run.weekly_series?.dates}
              nav={run.weekly_series?.nav}
              frictionlessNav={run.weekly_series?.frictionless_nav}
            />
            <DrawdownChart
              dates={run.weekly_series?.dates}
              drawdown={run.weekly_series?.drawdown}
            />
            <MonthlyReturnsChart
              dates={run.weekly_series?.dates}
              nav={run.weekly_series?.nav}
            />
            <RollingSharpeChart
              points={rollingPoints}
              positiveShare={rollingPosShare}
            />
          </TabsContent>

          {/* Tab 3: Sensitivity (B3) */}
          <TabsContent value="sensitivity" className="space-y-4">
            {run.sensitivity_status === "none" ? (
              <EmptyState
                title="No sensitivity grid for this run"
                description={
                  run.mode === "walk_forward"
                    ? "Walk-forward runs are stability checks and do not enqueue a B3 sensitivity grid."
                    : run.mode === "combined" || !run.matches_version
                      ? "Combined runs net multiple strategies into one book; each deployment's single backtest runs its own grid."
                      : "No sensitivity grid follows this run."
                }
              />
            ) : run.sensitivity_status !== "done" ? (
              <EmptyState
                title="Sensitivity grid in progress"
                description="Live progress is shown above. Tornado bars and 2D heatmaps render automatically once complete."
              />
            ) : !sens ? (
              <EmptyState title="Sensitivity grid finished without payload" />
            ) : (
              <>
                <Card>
                  <CardHeader
                    title="Plateau summary (B3)"
                    description="Verifies strategy robustness across ±20% OAT sweeps, 2D interaction heatmaps, and 200 Latin-hypercube joint draws."
                    icon={<Sliders className="h-4 w-4" />}
                  />
                  <CardContent>
                    <dl className="grid gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
                      <div>
                        <dt className="text-[var(--q-text-muted)]">Overall plateau</dt>
                        <dd className="mt-1"><GateResultBadge passed={sens.plateau} /></dd>
                      </div>
                      <div>
                        <dt className="text-[var(--q-text-muted)]">One-at-a-time</dt>
                        <dd className="mt-1"><GateResultBadge passed={sens.plateau_oat} /></dd>
                      </div>
                      <div>
                        <dt className="text-[var(--q-text-muted)]">2D Heatmaps</dt>
                        <dd className="mt-1"><GateResultBadge passed={sens.plateau_heatmaps} /></dd>
                      </div>
                      <div>
                        <dt className="text-[var(--q-text-muted)]">Joint draws</dt>
                        <dd className="mt-1"><GateResultBadge passed={sens.plateau_joint} /></dd>
                      </div>
                      <div>
                        <dt className="text-[var(--q-text-muted)]">Joint positive share</dt>
                        <dd className="q-num mt-1 text-sm font-medium">
                          {fmtPct(sens.joint_positive_share, 0)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--q-text-muted)]">Joint median ratio</dt>
                        <dd className="q-num mt-1 text-sm font-medium">
                          {fmtNum(sens.joint_median_r, 2)}
                        </dd>
                      </div>
                    </dl>
                  </CardContent>
                </Card>

                {Array.isArray(sens.tornado) && sens.tornado.length > 0 && (
                  <SensitivityTornadoChart rows={sens.tornado} />
                )}

                {Array.isArray(sens.heatmaps) &&
                  sens.heatmaps.map((hm) => (
                    <SensitivityHeatmapChart
                      key={hm.name}
                      data={hm}
                      threshold={heatmapThreshold}
                    />
                  ))}
              </>
            )}
          </TabsContent>

          {/* Tab 4: B2 Diagnostics (60+) */}
          <TabsContent value="diagnostics">
            <B2DiagnosticsView diagnostics={run.diagnostics} />
          </TabsContent>

          {/* Tab 5: Pre-Registration & Holdout */}
          <TabsContent value="prereg" className="space-y-4">
            <Card>
              <CardHeader
                title="Version pre-registration"
                description="Committed before the first backtest; frozen and immutable."
                icon={<FileText className="h-4 w-4" />}
              />
              <CardContent>
                {run.preregistration ? (
                  <div className="space-y-3 text-xs">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                        Hypothesis
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--q-text-primary)]">
                        {String(run.preregistration.hypothesis ?? "—")}
                      </p>
                    </div>
                    <dl className="grid gap-3 border-t border-[var(--q-border-subtle)] pt-3 sm:grid-cols-3">
                      <div>
                        <dt className="text-[var(--q-text-muted)]">Max drawdown limit</dt>
                        <dd className="q-num mt-0.5 font-medium">
                          {isFiniteNumber(run.preregistration.max_drawdown_limit)
                            ? fmtPct(run.preregistration.max_drawdown_limit)
                            : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--q-text-muted)]">Published Sharpe</dt>
                        <dd className="q-num mt-0.5 font-medium">
                          {isFiniteNumber(run.preregistration.published_sharpe)
                            ? `${fmtNum(run.preregistration.published_sharpe, 2)} (${String(run.preregistration.published_source ?? "")})`
                            : "Not stated"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--q-text-muted)]">Tightened gates</dt>
                        <dd className="q-num mt-0.5 font-medium">
                          {Object.keys(preregGates).length > 0
                            ? Object.entries(preregGates)
                                .map(([k, v]) => `${humanize(k)}: ${fmtNum(v, 3)}`)
                                .join("; ")
                            : "Defaults"}
                        </dd>
                      </div>
                    </dl>
                  </div>
                ) : (
                  <EmptyState title="No pre-registration stored on this run" />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader
                title="One-time holdout"
                description="Final out-of-sample test run at most once per version."
                icon={<Lock className="h-4 w-4" />}
                actions={
                  canRunHoldout && (
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={<Lock className="h-3.5 w-3.5" />}
                      loading={holdoutBusy}
                      onClick={() => setHoldoutConfirmOpen(true)}
                    >
                      Run one-time holdout
                    </Button>
                  )
                }
              />
              <CardContent className="space-y-3">
                {holdoutError && <InlineAlert tone="negative">{holdoutError}</InlineAlert>}
                {run.holdout ? (
                  <div className="space-y-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <GateResultBadge passed={run.holdout.passed} />
                      <span className="q-num text-[var(--q-text-secondary)]">
                        Window: {run.holdout.holdout_start} → {run.holdout.holdout_end}
                      </span>
                      <span className="q-num text-[var(--q-text-muted)]">
                        Recorded {fmtDate(run.holdout.created_at)}
                      </span>
                    </div>
                    {holdoutPassRule && (
                      <p className="text-[11px] text-[var(--q-text-muted)]">
                        Pass rule: {holdoutPassRule}
                      </p>
                    )}
                    {holdoutSummary && (
                      <dl className="grid gap-2.5 sm:grid-cols-4">
                        {HEADLINE_METRICS.filter(
                          (m) =>
                            m.key in holdoutSummary &&
                            holdoutSummary[m.key] !== undefined &&
                            typeof holdoutSummary[m.key] !== "object"
                        ).map((m) => (
                          <div
                            key={m.key}
                            className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2"
                          >
                            <dt className="text-[11px] text-[var(--q-text-muted)]">{m.label}</dt>
                            <dd className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                              {formatMetricValue(holdoutSummary[m.key], m.format)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                ) : (
                  <EmptyState
                    title="One-time holdout has not been run"
                    description={
                      run.matches_version
                        ? "Trigger the one-time holdout when ready to consume this version's out-of-sample evaluation."
                        : "Holdout runs are available on single backtests matching the deployment's current version."
                    }
                  />
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}

      <ConfirmDialog
        open={holdoutConfirmOpen}
        onOpenChange={setHoldoutConfirmOpen}
        title={`Run one-time holdout for ${run.deployment_name} v${run.version}?`}
        body="This holdout can only be executed once per version. Its result is final and cannot be repeated."
        confirmLabel="Run holdout once"
        destructive={false}
        loading={holdoutBusy}
        onConfirm={runHoldout}
      />
    </div>
  );
}
