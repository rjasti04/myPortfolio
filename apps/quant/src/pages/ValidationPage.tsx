import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Lock, RefreshCw, XCircle } from "lucide-react";
import { quantSend } from "@/api/client";
import { useJobTracker } from "@/api/JobTrackerContext";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BacktestSummary, JobOut } from "@/api/types";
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
import { HoldoutProvenanceNotices } from "@/components/quant/HoldoutNotices";
import { ResultsNav } from "@/components/quant/SectionNav";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Facts,
  Figures,
  GlossaryHint,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  MetricCard,
  PageHeader,
  Select,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  VERDICT_WORDS,
  VerdictBadge,
  useToast,
  type FactItem,
} from "@/components/ui";
import {
  B2_SECTIONS,
  extractHoldoutSummaryMetrics,
  extractSensitivityPlateau,
  formatMetricValue,
  getDiagValue,
  getValidationPollInterval,
  HEADLINE_METRICS,
  isBacktestUnsettled,
  isFiniteNumber,
  type MetricFormatKind,
} from "@/lib/analytics";
import { fmtDate, fmtDay, fmtNum, fmtPct, humanize } from "@/lib/format";
import { gateLabel, gateWhy } from "@/lib/gates";
import { lookupGlossary } from "@/lib/glossary";
import { strategyHref } from "@/lib/pipeline";
import { RUN_KIND_LABELS, runKind, STATUS_WORDS, VERDICT_MEANING } from "@/lib/run-words";

export { getValidationPollInterval };

type TearsheetTab = "summary" | "curves" | "sensitivity" | "diagnostics" | "prereg";
const VALID_TABS: ReadonlySet<TearsheetTab> = new Set(["summary", "curves", "sensitivity", "diagnostics", "prereg"]);

const B2_FIELD_MAP = new Map<string, { label: string; format: MetricFormatKind }>(
  B2_SECTIONS.flatMap((sec) => sec.fields.map((f) => [f.path, { label: f.label, format: f.format }])),
);

function CheckResult({ passed, applicable }: { passed?: boolean | null; applicable?: boolean }) {
  if (applicable === false) return <Badge>Does not apply</Badge>;
  if (passed === true) {
    return (
      <Badge tone="positive" icon={<CheckCircle2 />}>
        Passed
      </Badge>
    );
  }
  if (passed === false) {
    return (
      <Badge tone="negative" icon={<XCircle />}>
        Failed
      </Badge>
    );
  }
  return <Badge>Not judged yet</Badge>;
}

/** The four figures the report opens with. The rest follow in a list, so none shows twice. */
const LEAD_FIGURES = ["sharpe", "cagr", "max_dd", "break_even_cost_multiple"];

function headlineFacts(metrics: Record<string, unknown>, keys: (key: string) => boolean): FactItem[] {
  return HEADLINE_METRICS.filter((m) => keys(m.key)).map((m) => {
    const glossary = lookupGlossary(m.key);
    return {
      key: m.key,
      label: m.label,
      value: formatMetricValue(metrics[m.key], m.format),
      aside: glossary && <GlossaryHint term={m.label} definition={glossary} />,
    };
  });
}

function isPercentGate(name: string | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase();
  return n.includes("drawdown") || n.includes("max_dd") || n.includes("share") || n.includes("pct");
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
  summaryMetrics: Record<string, unknown> | null | undefined,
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

function runOptionLabel(run: BacktestSummary): string {
  const result = run.verdict ? VERDICT_WORDS[run.verdict] : (STATUS_WORDS[run.status] ?? humanize(run.status));
  const kind = runKind(run);
  return `${run.deployment_name}, version ${run.version}, ${fmtDate(run.created_at, { time: false })}: ${result}${
    kind === "single" ? "" : ` (${RUN_KIND_LABELS[kind].toLowerCase()})`
  }`;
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
    refetchInterval: (query) => getValidationPollInterval(query.state.status, query.state.error, query.state.data),
  });

  // Invalidate list & deployment queries once the currently viewed polled run settles.
  const unsettledRunIdRef = useRef<string | null>(null);
  useEffect(() => {
    const currentlyUnsettled = isBacktestUnsettled(detailQuery.data);
    if (activeRunId && unsettledRunIdRef.current === activeRunId && !currentlyUnsettled && detailQuery.data) {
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
      label: runOptionLabel(run),
    }));
    if (activeRunId && detailQuery.data && !recentRuns.some((r) => r.id === activeRunId)) {
      const r = detailQuery.data;
      opts.unshift({
        value: r.id,
        label: runOptionLabel(r),
      });
    }
    return opts;
  }, [activeRunId, detailQuery.data, recentRuns]);

  if (runsQuery.isLoading && !routeRunId) {
    return <LoadingState message="Loading tests…" />;
  }
  if (runsQuery.isError && !routeRunId) {
    return (
      <ErrorState
        message={runsQuery.error instanceof Error ? runsQuery.error.message : "Could not load the tests."}
        onRetry={() => void runsQuery.refetch()}
      />
    );
  }
  if (!activeRunId) {
    return (
      <div className="space-y-5">
        <ResultsNav />
        <PageHeader title="Report" />
        <EmptyState
          title="No tests yet"
          description="A report appears here once a strategy has been tested."
          action={
            <Button variant="primary" onClick={() => navigate("/backtests")}>
              Go to Backtests
            </Button>
          }
        />
      </div>
    );
  }

  if (detailQuery.isLoading) {
    return <LoadingState message="Loading the report…" />;
  }
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <ErrorState
        message={detailQuery.error instanceof Error ? detailQuery.error.message : "Could not load the report."}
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
    run.preregistration && typeof run.preregistration.gates === "object" && run.preregistration.gates !== null
      ? (run.preregistration.gates as Record<string, number>)
      : {};
  const committedMetrics = Array.isArray(run.preregistration?.metrics)
    ? (run.preregistration!.metrics as string[])
    : [];
  const heatmapThreshold =
    preregGates.heatmap_cell_r_min ?? catalogQuery.data?.preregistration.gate_defaults.heatmap_cell_r_min ?? 0.5;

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
    run.holdout?.metrics && typeof run.holdout.metrics.pass_rule === "string" ? run.holdout.metrics.pass_rule : null;

  const rollingPoints = (getDiagValue(run.diagnostics, "stability.rolling36_sharpe") ?? []) as RollingSharpePoint[];
  const rollingPosShare = getDiagValue(run.diagnostics, "stability.rolling36_positive_share") as
    | number
    | null
    | undefined;

  const allGates = Array.isArray(run.gate_results) ? run.gate_results : [];
  const applicableGates = allGates.filter((g) => g.applicable !== false);
  const passedGateCount = applicableGates.filter((g) => g.passed === true).length;
  const failedGateCount = applicableGates.filter((g) => g.passed === false).length;
  // Failed checks first: they are what a reader has to act on.
  const rank = (gate: (typeof allGates)[number]) =>
    gate.applicable === false ? 3 : gate.passed === false ? 0 : gate.passed === true ? 2 : 1;
  const displayedGates = (
    failedGatesOnly ? allGates.filter((g) => g.applicable !== false && g.passed === false) : [...allGates]
  ).sort((x, y) => rank(x) - rank(y));

  const canRunHoldout = run.status === "succeeded" && run.matches_version && !run.holdout;

  const runHoldout = async () => {
    setHoldoutBusy(true);
    setHoldoutError(null);
    const res = await quantSend<JobOut>(`/backtests/${encodeURIComponent(run.id)}/holdout`, { method: "POST" });
    setHoldoutBusy(false);
    setHoldoutConfirmOpen(false);
    if (!res.ok || !res.data) {
      setHoldoutError(res.message || "Could not start the holdout.");
      return;
    }
    trackJob({
      id: res.data.id,
      kind: res.data.kind,
      deploymentId: run.deployment_id,
      status: res.data.status,
      progress: res.data.progress,
      label: `Holdout of ${run.deployment_name}`,
    });
    notify({
      title: "One-time holdout started",
      description: "You can follow it under Jobs at the top.",
      tone: "info",
    });
  };

  const kind = runKind(run);
  const unfinished =
    run.status === "succeeded" && (run.sensitivity_status === "pending" || run.sensitivity_status === "in_progress");
  const verdictLine = run.verdict
    ? VERDICT_MEANING[run.verdict]
    : run.verdict_note ||
      (kind === "single"
        ? unfinished
          ? "The verdict comes when the nearby settings are tested too."
          : ""
        : `A ${RUN_KIND_LABELS[kind].toLowerCase()} gives no verdict. Only a full test does.`);
  const nearbyProgress =
    isFiniteNumber(sensProgress?.done) && isFiniteNumber(sensProgress?.total) && sensProgress.total > 0
      ? { done: sensProgress.done, total: sensProgress.total }
      : null;
  const nearbyParts: FactItem[] = sens
    ? [
        { label: "Overall", value: <CheckResult passed={sens.plateau} /> },
        { label: "One setting at a time", value: <CheckResult passed={sens.plateau_oat} /> },
        { label: "Two at a time", value: <CheckResult passed={sens.plateau_heatmaps} /> },
        { label: "All at random", value: <CheckResult passed={sens.plateau_joint} /> },
        { label: "Random mixes that made money", value: fmtPct(sens.joint_positive_share, 0) },
        { label: "Sharpe kept by the middle mix", value: fmtPct(sens.joint_median_r, 0) },
      ]
    : [];

  return (
    <div className="space-y-5">
      <ResultsNav />
      <PageHeader
        crumb={
          <Link to={strategyHref(run.deployment_id, "research")} className="underline underline-offset-4">
            Back to {run.deployment_name}
          </Link>
        }
        title={`${run.deployment_name}, version ${run.version}`}
        meta={
          <>
            <VerdictBadge
              verdict={run.verdict}
              verdictState={effectiveVerdictState}
              verdictNote={run.verdict_note}
              prefix="Verdict"
            />
            {run.hindsight_selected && <HindsightBadge />}
            <span className="q-num text-xs text-[var(--q-text-secondary)]">
              {RUN_KIND_LABELS[kind]}
              {run.start_date
                ? ` over ${fmtDay(run.start_date, { year: true })} to ${fmtDay(run.end_date, { year: true })}`
                : ""}
              , finished {fmtDate(run.finished_at)}
            </span>
          </>
        }
        actions={
          <>
            <Button
              variant="ghost"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={detailQuery.isFetching}
              onClick={() => void detailQuery.refetch()}
            >
              Refresh
            </Button>
            <Button onClick={() => navigate(`/compare?runs=${encodeURIComponent(run.id)}`)}>Compare with others</Button>
          </>
        }
      />

      {pickerOptions.length > 1 && (
        <Select
          label="Show another report"
          value={activeRunId}
          onValueChange={(nextId) => navigate(`/validation/${encodeURIComponent(nextId)}`)}
          options={pickerOptions}
          className="max-w-xl"
        />
      )}

      {run.status === "failed" && (
        <InlineAlert tone="negative" title="The test stopped with an error">
          {run.error || "It did not finish. Start it again from Backtests."}
        </InlineAlert>
      )}
      {(run.status === "running" || unfinished) && (
        <div role="status" aria-live="polite" className="space-y-3 bg-[var(--q-bg-surface)] p-5">
          <p className="flex items-center gap-3 font-medium">
            <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
            {!unfinished
              ? "The test is running. This page updates on its own."
              : nearbyProgress
                ? `Testing nearby settings: ${nearbyProgress.done} of ${nearbyProgress.total} done. The verdict comes after that.`
                : "Next it tests nearby settings. The verdict comes after that."}
          </p>
          {unfinished && nearbyProgress && (
            <progress
              aria-label="Nearby settings tested"
              value={nearbyProgress.done}
              max={nearbyProgress.total}
              className="h-2 w-full accent-[var(--q-accent)]"
            />
          )}
        </div>
      )}

      {run.data_quality?.flagged && run.data_quality.reasons.length > 0 && (
        <InlineAlert tone="warning" title="Some of the prices behind this test are doubtful">
          <ul>
            {run.data_quality.reasons.map((reason, idx) => (
              <li key={`${reason.code}-${reason.dataset}-${idx}`} className="q-num">
                {humanize(reason.code)} in {reason.dataset}: {fmtNum(reason.count, 0)} of {fmtNum(reason.rows, 0)} rows
                ({fmtPct(reason.share, 2)}, where {fmtPct(reason.threshold, 2)} is normal)
              </li>
            ))}
          </ul>
          The verdict does not take this into account.
        </InlineAlert>
      )}

      <HoldoutProvenanceNotices familyHoldout={run.family_holdout} sourceHoldout={run.source_holdout} />

      {run.status === "succeeded" && (
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList aria-label="Parts of the report">
            <TabsTrigger value="summary">Summary</TabsTrigger>
            <TabsTrigger value="curves">Charts</TabsTrigger>
            <TabsTrigger value="sensitivity">Nearby settings</TabsTrigger>
            <TabsTrigger value="diagnostics">All figures</TabsTrigger>
            <TabsTrigger value="prereg">Hypothesis and holdout</TabsTrigger>
          </TabsList>

          <TabsContent value="summary" className="space-y-5">
            {run.metrics ? (
              <div className="bg-[var(--q-bg-surface)]">
                <Figures className="bg-transparent">
                  {headlineFacts(run.metrics, (key) => LEAD_FIGURES.includes(key)).map((item) => (
                    <MetricCard
                      key={item.key}
                      label={
                        <span className="flex items-center gap-1">
                          {item.label}
                          {item.aside}
                        </span>
                      }
                      value={String(item.value)}
                    />
                  ))}
                </Figures>
                <Facts
                  className="border-t border-[var(--q-rule)] p-5 lg:grid-cols-6"
                  items={headlineFacts(run.metrics, (key) => !LEAD_FIGURES.includes(key))}
                />
              </div>
            ) : (
              <EmptyState title="This test has no figures" />
            )}

            <Card>
              <CardHeader
                title={
                  applicableGates.length > 0
                    ? `${passedGateCount} of ${applicableGates.length} checks passed`
                    : "No checks yet"
                }
                description={verdictLine}
                actions={
                  failedGateCount > 0 && (
                    <Switch
                      checked={failedGatesOnly}
                      onCheckedChange={setFailedGatesOnly}
                      label={`Only the ${failedGateCount} that failed`}
                    />
                  )
                }
              />
              {displayedGates.length > 0 && (
                <CardContent>
                  <ul className="divide-y divide-[var(--q-rule)]">
                    {displayedGates.map((gate, idx) => {
                      const name = gate.name ?? "";
                      const why = gateWhy(name);
                      return (
                        <li
                          key={`${name}-${idx}`}
                          className="grid gap-x-8 gap-y-1 py-4 md:grid-cols-[9.5rem_minmax(0,1fr)_auto]"
                        >
                          <span>
                            <CheckResult passed={gate.passed} applicable={gate.applicable} />
                          </span>
                          <span className="min-w-0">
                            <strong className="q-display block text-base font-semibold">
                              {name ? gateLabel(name) : "Unnamed check"}
                            </strong>
                            {why && <span className="block text-[var(--q-text-secondary)]">{why}</span>}
                            {gate.note ? <span className="block">{String(gate.note)}</span> : null}
                            {name && <span className="text-xs text-[var(--q-text-secondary)]">{humanize(name)}</span>}
                          </span>
                          {gate.applicable !== false && (
                            <dl className="q-num flex gap-6 md:text-right">
                              <div className="md:min-w-20">
                                <dt className="text-xs text-[var(--q-text-secondary)]">Result</dt>
                                <dd className="font-semibold">{formatGateCell(gate.value, gate.name)}</dd>
                              </div>
                              <div className="md:min-w-20">
                                <dt className="text-xs text-[var(--q-text-secondary)]">Pass mark</dt>
                                <dd>{formatGateCell(gate.threshold, gate.name)}</dd>
                              </div>
                            </dl>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              )}
            </Card>

            {run.snapshot && (
              <p className="q-num text-xs text-[var(--q-text-secondary)]">
                Prices up to {fmtDay(run.snapshot.session_date ?? run.snapshot_session_date, { year: true })}
                {run.snapshot.warnings.length > 0
                  ? `, with small warnings that change nothing: ${run.snapshot.warnings
                      .map((w) => `${humanize(w.code)}${w.dataset ? ` in ${w.dataset}` : ""} (${fmtNum(w.count, 0)})`)
                      .join(", ")}`
                  : ""}
                . Test {run.id.slice(0, 8)}.
              </p>
            )}
          </TabsContent>

          <TabsContent value="curves" className="space-y-5">
            <EquityCurveChart
              dates={run.weekly_series?.dates}
              nav={run.weekly_series?.nav}
              frictionlessNav={run.weekly_series?.frictionless_nav}
            />
            <DrawdownChart dates={run.weekly_series?.dates} drawdown={run.weekly_series?.drawdown} />
            <MonthlyReturnsChart dates={run.weekly_series?.dates} nav={run.weekly_series?.nav} />
            <RollingSharpeChart points={rollingPoints} positiveShare={rollingPosShare} />
          </TabsContent>

          <TabsContent value="sensitivity" className="space-y-5">
            {run.sensitivity_status === "none" ? (
              <EmptyState
                title="This test did not try nearby settings"
                description="Only a full test of one strategy does."
              />
            ) : run.sensitivity_status === "failed" ? (
              <InlineAlert tone="negative" title="The nearby settings could not be tested">
                So this test has no verdict. Run a full test again to get one.
              </InlineAlert>
            ) : run.sensitivity_status !== "done" ? (
              <EmptyState
                title="Nearby settings are being tested"
                description="The charts appear here when they are done."
              />
            ) : !sens ? (
              <EmptyState title="The nearby settings came back empty" description="Run a full test again." />
            ) : (
              <>
                <Card>
                  <CardHeader
                    title="Does it still work when the settings move?"
                    description="A real effect holds up with slightly different settings. A lucky one falls apart."
                  />
                  <CardContent>
                    <Facts className="sm:grid-cols-3 lg:grid-cols-6" items={nearbyParts} />
                  </CardContent>
                </Card>

                {Array.isArray(sens.tornado) && sens.tornado.length > 0 && (
                  <SensitivityTornadoChart rows={sens.tornado} />
                )}

                {Array.isArray(sens.heatmaps) &&
                  sens.heatmaps.map((hm) => (
                    <SensitivityHeatmapChart key={hm.name} data={hm} threshold={heatmapThreshold} />
                  ))}
              </>
            )}
          </TabsContent>

          <TabsContent value="diagnostics">
            <B2DiagnosticsView diagnostics={run.diagnostics} />
          </TabsContent>

          <TabsContent value="prereg" className="space-y-5">
            <Card>
              <CardHeader
                title="What you wrote down before the test"
                description={run.preregistration ? "Locked before the first test of this version." : undefined}
              />
              <CardContent className="space-y-5">
                {run.preregistration ? (
                  <>
                    <p className="max-w-prose whitespace-pre-wrap text-lg">
                      {String(run.preregistration.hypothesis ?? "No hypothesis")}
                    </p>
                    <Facts
                      className="sm:grid-cols-3"
                      items={[
                        {
                          label: "Deepest fall you accept",
                          value: isFiniteNumber(run.preregistration.max_drawdown_limit)
                            ? fmtPct(run.preregistration.max_drawdown_limit)
                            : "—",
                        },
                        {
                          label: "Published Sharpe",
                          value: isFiniteNumber(run.preregistration.published_sharpe)
                            ? `${fmtNum(run.preregistration.published_sharpe, 2)}${
                                run.preregistration.published_source
                                  ? `, from ${String(run.preregistration.published_source)}`
                                  : ""
                              }`
                            : "Not given",
                        },
                        {
                          label: "Stricter pass marks",
                          value:
                            Object.keys(preregGates).length > 0
                              ? Object.entries(preregGates)
                                  .map(([k, v]) => `${gateLabel(k)}: ${fmtNum(v, 3)}`)
                                  .join("; ")
                              : "None",
                        },
                      ]}
                    />

                    {committedMetrics.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left">
                          <caption className="q-display pb-2 text-left text-base font-semibold">
                            The numbers you said you would judge it by
                          </caption>
                          <thead className="text-xs text-[var(--q-text-secondary)]">
                            <tr className="border-b-2 border-[var(--q-track)]">
                              <th scope="col" className="py-2 pr-4 font-semibold">
                                Figure
                              </th>
                              <th scope="col" className="px-3 py-2 text-right font-semibold">
                                Test
                              </th>
                              <th scope="col" className="py-2 pl-3 text-right font-semibold">
                                Holdout
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--q-rule)]">
                            {committedMetrics.map((metricPath) => {
                              const def = B2_FIELD_MAP.get(metricPath);
                              const fmtKind: MetricFormatKind = def?.format ?? "num3";
                              const btVal = resolveCommittedMetricValue(metricPath, run.diagnostics, run.metrics);
                              const hoVal = run.holdout
                                ? resolveCommittedMetricValue(metricPath, holdoutDiagnostics, holdoutSummary)
                                : undefined;
                              return (
                                <tr key={metricPath}>
                                  <th scope="row" className="py-2 pr-4 font-medium">
                                    {def?.label ?? humanize(metricPath.split(".").pop())}
                                    <span className="block text-xs font-normal text-[var(--q-text-secondary)]">
                                      {metricPath}
                                    </span>
                                  </th>
                                  <td className="q-num px-3 py-2 text-right font-semibold">
                                    {formatMetricValue(btVal, fmtKind)}
                                  </td>
                                  <td className="q-num py-2 pl-3 text-right">
                                    {run.holdout ? formatMetricValue(hoVal, fmtKind) : "Not run"}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                ) : (
                  <p>Nothing was written down for this test.</p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader
                title="One-time holdout"
                description="One run on recent data the strategy has never seen. You get one go per version."
                actions={
                  canRunHoldout && (
                    <Button
                      leftIcon={<Lock className="h-4 w-4" />}
                      loading={holdoutBusy}
                      onClick={() => setHoldoutConfirmOpen(true)}
                    >
                      Run the one-time holdout
                    </Button>
                  )
                }
              />
              <CardContent className="space-y-4">
                {holdoutError && <InlineAlert tone="negative">{holdoutError}</InlineAlert>}
                {run.holdout ? (
                  <>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <CheckResult passed={run.holdout.passed} />
                      <span className="q-num text-[var(--q-text-secondary)]">
                        Data from {fmtDay(run.holdout.holdout_start, { year: true })} to{" "}
                        {fmtDay(run.holdout.holdout_end, { year: true })}, run {fmtDate(run.holdout.created_at)}
                      </span>
                    </div>
                    {holdoutPassRule && <p>To pass: {holdoutPassRule}</p>}
                    {holdoutSummary && (
                      <Facts
                        items={headlineFacts(
                          holdoutSummary,
                          (key) => holdoutSummary[key] !== undefined && typeof holdoutSummary[key] !== "object",
                        )}
                      />
                    )}
                  </>
                ) : (
                  <p>
                    {run.matches_version
                      ? "Not run yet."
                      : "Only a full test of the strategy's current version can have a holdout."}
                  </p>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}

      <ConfirmDialog
        open={holdoutConfirmOpen}
        onOpenChange={setHoldoutConfirmOpen}
        title={`Run the holdout for ${run.deployment_name}, version ${run.version}?`}
        body="You can do this once per version. The result is final and cannot be repeated."
        confirmLabel="Run it once"
        destructive={false}
        loading={holdoutBusy}
        onConfirm={runHoldout}
      />
    </div>
  );
}
