import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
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
  GlossaryHint,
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
  B2_SECTIONS,
  extractHoldoutSummaryMetrics,
  extractSensitivityPlateau,
  formatMetricValue,
  getDiagValue,
  HEADLINE_METRICS,
  isFiniteNumber,
  type MetricFormatKind,
} from "@/lib/analytics";
import { cn } from "@/lib/cn";
import { fmtDate, fmtNum, fmtPct, humanize } from "@/lib/format";
import { lookupGlossary, QUANT_GLOSSARY } from "@/lib/glossary";
import { HoldoutProvenanceNotices } from "./DeploymentWorkspacePage";

type TearsheetTab = "summary" | "curves" | "sensitivity" | "diagnostics" | "prereg";
const VALID_TABS: ReadonlySet<TearsheetTab> = new Set([
  "summary",
  "curves",
  "sensitivity",
  "diagnostics",
  "prereg",
]);

const B2_FIELD_MAP = new Map<string, { label: string; format: MetricFormatKind }>(
  B2_SECTIONS.flatMap((sec) =>
    sec.fields.map((f) => [f.path, { label: f.label, format: f.format }])
  )
);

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

function isPercentGate(name: string | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase();
  return (
    n.includes("drawdown") ||
    n.includes("max_dd") ||
    n.includes("share") ||
    n.includes("pct")
  );
}

function formatGateCell(value: unknown, gateName?: string): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    if (isPercentGate(gateName) && Math.abs(value) <= 1.5) {
      return fmtPct(value, 2);
    }
    return fmtNum(value, 3);
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function resolveCommittedMetricValue(
  metricPath: string,
  diagnostics: Record<string, unknown> | null | undefined,
  summaryMetrics: Record<string, unknown> | null | undefined
): unknown {
  const fromDiag = getDiagValue(diagnostics, metricPath);
  if (fromDiag !== undefined && fromDiag !== null) return fromDiag;
  if (summaryMetrics) {
    if (metricPath in summaryMetrics) return summaryMetrics[metricPath];
    const leaf = metricPath.split(".").pop() ?? "";
    if (leaf in summaryMetrics) return summaryMetrics[leaf];
  }
  return undefined;
}

export function ValidationPage() {
  const { runId: routeRunId } = useParams<{ runId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { trackJob } = useJobTracker();
  const { notify } = useToast();

  const rawTab = searchParams.get("tab") as TearsheetTab | null;
  const activeTab: TearsheetTab = rawTab && VALID_TABS.has(rawTab) ? rawTab : "summary";

  const setActiveTab = (next: string) => {
    const tab = VALID_TABS.has(next as TearsheetTab) ? (next as TearsheetTab) : "summary";
    if (tab === "summary") {
      setSearchParams({}, { replace: true });
    } else {
      setSearchParams({ tab }, { replace: true });
    }
  };

  const [failedGatesOnly, setFailedGatesOnly] = useState(false);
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
    setFailedGatesOnly(false);
  }, [activeRunId]);

  const pickerOptions = useMemo(() => {
    const opts = recentRuns.map((run) => ({
      value: run.id,
      label: `${run.deployment_name} v${run.version} · ${fmtDate(run.created_at, { time: false })} · ${
        run.verdict ? humanize(run.verdict) : humanize(run.status)
      }${run.mode && run.mode !== "single" ? ` · ${humanize(run.mode)}` : ""}`,
    }));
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
  const effectiveVerdictState =
    run.verdict_state ??
    (run.status === "succeeded" &&
    (run.sensitivity_status === "none" || run.sensitivity_status === "failed") &&
    !run.verdict
      ? "not_judged"
      : undefined);

  const preregGates =
    run.preregistration &&
    typeof run.preregistration.gates === "object" &&
    run.preregistration.gates !== null
      ? (run.preregistration.gates as Record<string, number>)
      : {};
  const committedMetrics = Array.isArray(run.preregistration?.metrics)
    ? (run.preregistration!.metrics as string[])
    : [];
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
  const holdoutDiagnostics =
    run.holdout?.metrics && typeof run.holdout.metrics === "object"
      ? (run.holdout.metrics as Record<string, unknown>)
      : null;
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

  const allGates = Array.isArray(run.gate_results) ? run.gate_results : [];
  const applicableGates = allGates.filter((g) => g.applicable !== false);
  const passedGateCount = applicableGates.filter((g) => g.passed === true).length;
  const failedGateCount = applicableGates.filter((g) => g.passed === false).length;
  const displayedGates = failedGatesOnly
    ? allGates.filter((g) => g.applicable !== false && g.passed === false)
    : allGates;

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
      kind: res.data.kind,
      deploymentId: run.deployment_id,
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
      {/* Breadcrumb back to Deployment Workspace (R13) */}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <Link
          to={`/deployments/${encodeURIComponent(run.deployment_id)}`}
          className="inline-flex items-center gap-1.5 font-medium text-[var(--q-accent)] hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Deployment workspace ({run.deployment_name})
        </Link>
        <span className="text-[var(--q-text-muted)]" aria-hidden="true">
          ·
        </span>
        <Link to="/backtests" className="text-[var(--q-text-secondary)] hover:underline">
          All backtest runs
        </Link>
      </div>

      {/* Header & Run Picker */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
              {run.deployment_name} · v{run.version}
            </h1>
            <VerdictBadge
              verdict={run.verdict}
              verdictState={effectiveVerdictState}
              verdictNote={run.verdict_note}
              prefix="Verdict"
            />
            {run.data_quality?.flagged && (
              <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />}>
                Data-quality flag
              </Badge>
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
            {run.snapshot?.session_date ?? run.snapshot_session_date ?? "—"} · Finished:{" "}
            {fmtDate(run.finished_at)}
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

      {/* Verdict Note, Data-Quality Caveats, Snapshot Warnings & Trial-Family Holdout (R12, R13) */}
      {run.verdict_note && (
        <InlineAlert tone="info" title="Verdict status note">
          {run.verdict_note}
        </InlineAlert>
      )}

      {run.data_quality?.flagged && run.data_quality.reasons.length > 0 && (
        <InlineAlert tone="warning" title="Snapshot data-quality caveat (display only)">
          <ul className="list-disc space-y-0.5 pl-4">
            {run.data_quality.reasons.map((reason, idx) => (
              <li key={`${reason.code}-${reason.dataset}-${idx}`}>
                {humanize(reason.code)} in <span className="q-num">{reason.dataset}</span>:{" "}
                <span className="q-num font-medium">
                  {fmtNum(reason.count, 0)} / {fmtNum(reason.rows, 0)} rows (
                  {fmtPct(reason.share, 2)} vs {fmtPct(reason.threshold, 2)} threshold)
                </span>
              </li>
            ))}
          </ul>
        </InlineAlert>
      )}

      {run.snapshot && run.snapshot.warnings.length > 0 && (
        <InlineAlert tone="info" title={`Snapshot ${run.snapshot.session_date} non-blocking warnings`}>
          <p className="q-num">
            {run.snapshot.warnings
              .map((w) =>
                w.dataset
                  ? `${humanize(w.code)} (${w.dataset}: ${fmtNum(w.count, 0)})`
                  : `${humanize(w.code)} (${fmtNum(w.count, 0)})`
              )
              .join(" · ")}
          </p>
        </InlineAlert>
      )}

      <HoldoutProvenanceNotices
        familyHoldout={run.family_holdout}
        sourceHoldout={run.source_holdout}
      />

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

      {/* 5-Tab Institutional Tearsheet (URL-synced via ?tab=) */}
      {run.status === "succeeded" && (
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList aria-label="Validation tearsheet sections">
            <TabsTrigger value="summary">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Summary &amp; Gates</span>
              {applicableGates.length > 0 && (
                <span className="q-num text-[11px] opacity-80">
                  ({passedGateCount}/{applicableGates.length})
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="curves">
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              Performance &amp; Curves
            </TabsTrigger>
            <TabsTrigger value="sensitivity">
              <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
              Robustness &amp; Sensitivity
            </TabsTrigger>
            <TabsTrigger value="diagnostics">
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              Analytical Diagnostics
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
                hint={`Deflated SR ${formatMetricValue(run.metrics?.dsr, "num3")}`}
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
                    {HEADLINE_METRICS.map((m) => {
                      const glossary = lookupGlossary(m.key);
                      return (
                        <div
                          key={m.key}
                          className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2"
                        >
                          <dt className="flex items-center justify-between gap-1 text-[11px] text-[var(--q-text-muted)]">
                            <span>{m.label}</span>
                            {glossary && <GlossaryHint term={m.label} definition={glossary} />}
                          </dt>
                          <dd className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                            {formatMetricValue(run.metrics?.[m.key], m.format)}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                ) : (
                  <EmptyState title="No headline metrics recorded" />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader
                title="Validation gates"
                meta={
                  applicableGates.length > 0
                    ? `${passedGateCount}/${applicableGates.length} passed`
                    : 0
                }
                icon={<CheckCircle2 className="h-4 w-4" />}
                actions={
                  failedGateCount > 0 ? (
                    <button
                      type="button"
                      aria-pressed={failedGatesOnly}
                      onClick={() => setFailedGatesOnly((f) => !f)}
                      className={cn(
                        "rounded-[var(--q-radius-full)] border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                        failedGatesOnly
                          ? "border-[var(--q-negative-border)] bg-[var(--q-negative-soft)] text-[var(--q-negative)]"
                          : "border-[var(--q-border-default)] bg-[var(--q-bg-inset)] text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]"
                      )}
                    >
                      Failed only ({failedGateCount})
                    </button>
                  ) : undefined
                }
              />
              <CardContent>
                {displayedGates.length > 0 ? (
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
                        {displayedGates.map((gate, idx) => {
                          const glossary = gate.name ? lookupGlossary(gate.name) : undefined;
                          const isFailed = gate.applicable !== false && gate.passed === false;
                          return (
                            <tr
                              key={`${gate.name ?? "gate"}-${idx}`}
                              className={isFailed ? "bg-[var(--q-negative-soft)]" : undefined}
                            >
                              <th scope="row" className="px-3 py-2 font-medium text-[var(--q-text-primary)]">
                                <span className="inline-flex items-center gap-1.5">
                                  <span>{humanize(gate.name)}</span>
                                  {glossary && (
                                    <GlossaryHint
                                      term={humanize(gate.name)}
                                      definition={glossary}
                                    />
                                  )}
                                </span>
                              </th>
                              <td className="q-num px-3 py-2 text-right text-[var(--q-text-primary)]">
                                {formatGateCell(gate.value, gate.name)}
                              </td>
                              <td className="q-num px-3 py-2 text-right text-[var(--q-text-secondary)]">
                                {formatGateCell(gate.threshold, gate.name)}
                              </td>
                              <td className="px-3 py-2">
                                <GateResultBadge passed={gate.passed} applicable={gate.applicable} />
                              </td>
                              <td className="px-3 py-2 text-[var(--q-text-secondary)]">
                                {gate.note ? String(gate.note) : "—"}
                              </td>
                            </tr>
                          );
                        })}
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

          {/* Tab 3: Robustness & Sensitivity */}
          <TabsContent value="sensitivity" className="space-y-4">
            {run.sensitivity_status === "none" ? (
              <EmptyState
                title="No sensitivity grid for this run"
                description={
                  run.mode === "walk_forward"
                    ? "Walk-forward runs are stability checks and do not enqueue a parameter sensitivity grid."
                    : run.mode === "combined" || !run.matches_version
                      ? "Combined runs net multiple strategies into one book; each deployment's single backtest runs its own grid."
                      : "No sensitivity grid follows this run."
                }
              />
            ) : run.sensitivity_status === "failed" ? (
              <InlineAlert tone="negative" title="Sensitivity grid failed">
                The parameter sensitivity grid job failed, so this run cannot receive a final
                verdict. Queue a new single backtest to re-evaluate.
              </InlineAlert>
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
                    title="Parameter plateau summary"
                    description="Verifies strategy robustness across ±20% one-at-a-time sweeps, 2D interaction heatmaps, and 200 Latin-hypercube joint draws."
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

          {/* Tab 4: Analytical Diagnostics */}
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
                  <div className="space-y-4 text-xs">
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

                    {/* Committed Metrics vs. Achieved Backtest & Holdout Results (R13) */}
                    {committedMetrics.length > 0 && (
                      <div className="border-t border-[var(--q-border-subtle)] pt-3">
                        <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                          Committed metrics vs. achieved results
                        </p>
                        <div className="overflow-x-auto rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)]">
                          <table className="w-full border-collapse text-left text-xs">
                            <caption className="sr-only">
                              Pre-registered metrics compared with backtest and holdout results
                            </caption>
                            <thead className="bg-[var(--q-bg-inset)] text-[11px] uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                              <tr className="border-b border-[var(--q-border-subtle)]">
                                <th scope="col" className="px-3 py-1.5">Committed metric</th>
                                <th scope="col" className="px-3 py-1.5 text-right">Backtest</th>
                                <th scope="col" className="px-3 py-1.5 text-right">Holdout</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--q-border-subtle)]">
                              {committedMetrics.map((metricPath) => {
                                const def = B2_FIELD_MAP.get(metricPath);
                                const fmtKind: MetricFormatKind = def?.format ?? "num3";
                                const btVal = resolveCommittedMetricValue(
                                  metricPath,
                                  run.diagnostics,
                                  run.metrics
                                );
                                const hoVal = run.holdout
                                  ? resolveCommittedMetricValue(
                                      metricPath,
                                      holdoutDiagnostics,
                                      holdoutSummary
                                    )
                                  : undefined;
                                return (
                                  <tr key={metricPath}>
                                    <th
                                      scope="row"
                                      className="px-3 py-1.5 font-medium text-[var(--q-text-primary)]"
                                    >
                                      <span>{def?.label ?? humanize(metricPath)}</span>{" "}
                                      <span className="q-num text-[11px] font-normal text-[var(--q-text-muted)]">
                                        ({metricPath})
                                      </span>
                                    </th>
                                    <td className="q-num px-3 py-1.5 text-right font-medium text-[var(--q-text-primary)]">
                                      {formatMetricValue(btVal, fmtKind)}
                                    </td>
                                    <td className="q-num px-3 py-1.5 text-right text-[var(--q-text-secondary)]">
                                      {run.holdout ? formatMetricValue(hoVal, fmtKind) : "Not run"}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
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

      <div className="hidden" aria-hidden="true">
        {QUANT_GLOSSARY.dsr}
      </div>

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
