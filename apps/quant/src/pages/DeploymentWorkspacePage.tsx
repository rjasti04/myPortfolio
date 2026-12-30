import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Eye, Loader2, Lock, RefreshCw, Send } from "lucide-react";
import { quantSend } from "@/api/client";
import { useJobTracker } from "@/api/JobTrackerContext";
import { READINESS_MESSAGES } from "@/api/messages";
import { quantKeys, quantQueries } from "@/api/queries";
import type { DeploymentOut, JobOut, JobsOut, ReadinessCode } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import { ConfigEditor } from "@/components/quant/ConfigEditor";
import { HoldoutProvenanceNotices } from "@/components/quant/HoldoutNotices";
import { LimitsAndRiskPanels } from "@/components/quant/LimitsAndRiskPanels";
import {
  buildInitialPreregDraft,
  isPreregDraftDirty,
  PreregistrationView,
  type PreregDraftState,
} from "@/components/quant/PreregistrationView";
import {
  Badge,
  buildReturnHref,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Facts,
  Field,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  PageHeader,
  SignalChecks,
  StageBadge,
  StepTrack,
  useToast,
  VERDICT_WORDS,
  VerdictBadge,
} from "@/components/ui";
import {
  extractHoldoutSummaryMetrics,
  formatMetricValue,
  getValidationPollInterval,
  HEADLINE_METRICS,
  isBacktestUnsettled,
} from "@/lib/analytics";
import { cn } from "@/lib/cn";
import { fmtDate, fmtDay, fmtMoney, fmtNum, fmtPct, humanize } from "@/lib/format";
import { lineFromDeployment, STEP_IDS, type SignalState, type StepId } from "@/lib/pipeline";
import { VERDICT_MEANING } from "@/lib/run-words";

const VALID_STEPS: ReadonlySet<StepId> = new Set(STEP_IDS);

function formatHeadlineEntries(metrics: Record<string, unknown> | null | undefined) {
  if (!metrics) return [];
  const headlineRows = HEADLINE_METRICS.filter(
    (m) =>
      m.key in metrics && metrics[m.key] !== null && metrics[m.key] !== undefined && typeof metrics[m.key] !== "object",
  ).map((m) => ({
    key: m.key,
    label: m.label,
    value: formatMetricValue(metrics[m.key], m.format),
  }));
  if (headlineRows.length > 0) return headlineRows.slice(0, 8);
  return Object.entries(metrics)
    .filter(([, v]) => v === null || typeof v === "number" || typeof v === "string" || typeof v === "boolean")
    .slice(0, 8)
    .map(([k, v]) => ({
      key: k,
      label: humanize(k),
      value: typeof v === "number" ? fmtNum(v, 3) : String(v ?? "—"),
    }));
}

interface Condition {
  code: ReadinessCode;
  clear: string;
  /** Codes that mean the server could not judge this one yet. */
  unknownWith?: readonly ReadinessCode[];
}

/** What has to hold before a version starts, in the order a person would fix it. */
const CONDITIONS: readonly Condition[] = [
  { code: "invalid_status", clear: "This version can start from here" },
  { code: "preregistration_missing", clear: "The hypothesis is locked" },
  { code: "backtest_missing", clear: "It is tested on past data" },
  { code: "validation_pending", clear: "The verdict is in", unknownWith: ["backtest_missing"] },
  { code: "limits_missing", clear: "Its money limits are saved" },
  { code: "global_limits_missing", clear: "The account has its limits" },
  {
    code: "capital_unavailable",
    clear: "The account has enough money free",
    unknownWith: ["limits_missing", "global_limits_missing"],
  },
  { code: "max_active_deployments", clear: "The account has room for it", unknownWith: ["global_limits_missing"] },
  { code: "kill_switch_engaged", clear: "Trading is allowed" },
  { code: "paper_trading_disabled", clear: "Paper trading is on at the server" },
];

const LOCK_SIGNALS: Partial<Record<ReadinessCode, SignalState>> = {
  validation_pending: "idle",
  invalid_status: "stop",
  capital_unavailable: "stop",
  max_active_deployments: "stop",
  kill_switch_engaged: "stop",
  paper_trading_disabled: "stop",
};

const things = (count: number) => (count === 1 ? "one thing" : `${count} things`);

/** The things that lock a start button, each with its own signal and the way to clear it. */
function LockList({
  id,
  codes,
  shadow = false,
  actionFor,
}: {
  id: string;
  codes: readonly ReadinessCode[];
  shadow?: boolean;
  actionFor: (code: ReadinessCode) => ReactNode;
}) {
  const conditions = shadow ? CONDITIONS.slice(0, 3) : CONDITIONS;
  const known = new Set(conditions.map((condition) => condition.code));
  const clear = conditions.filter(
    (condition) => !codes.includes(condition.code) && !condition.unknownWith?.some((code) => codes.includes(code)),
  );
  // A code this build does not know still has to show, so nothing locks the button in silence.
  const locks = [
    ...conditions.map((c) => c.code).filter((c) => codes.includes(c)),
    ...codes.filter((c) => !known.has(c)),
  ];
  return (
    <div>
      {locks.length === 0 ? (
        <p className="font-semibold">Nothing is in the way.</p>
      ) : (
        <p className="font-semibold">Locked by {things(locks.length)}:</p>
      )}
      <SignalChecks
        id={id}
        checks={locks.map((code) => ({
          key: code,
          state: LOCK_SIGNALS[code] ?? "wait",
          label: READINESS_MESSAGES[code] || humanize(code),
          action: actionFor(code),
        }))}
      />
      <details className="mt-2">
        <summary className="min-h-6 cursor-pointer text-sm font-medium">
          {clear.length} {clear.length === 1 ? "signal is" : "signals are"} clear
        </summary>
        <SignalChecks checks={clear.map(({ code, clear: label }) => ({ key: code, state: "clear", label }))} />
      </details>
    </div>
  );
}

/** Paper starts with a quarter of the strategy's money. Each car is one more quarter. */
function SizeTrain({ fraction }: { fraction: number }) {
  const cars = Math.max(1, Math.min(4, Math.round(fraction * 4)));
  return (
    <span role="img" aria-label={`${cars} of 4 quarters`} className="flex items-center gap-1">
      {[4, 3, 2, 1].map((car) => (
        <span
          key={car}
          className={cn(
            "h-6 w-10",
            car <= cars ? "bg-[var(--q-accent)]" : "border-2 border-dashed border-[var(--q-track-ahead)]",
            car === 1 && "q-train",
          )}
        />
      ))}
    </span>
  );
}

function NextStep({ children, actions }: { children: ReactNode; actions: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-t-4 border-[var(--q-track)] pt-4">
      <p className="min-w-0 flex-1 basis-72">
        <strong className="q-display font-semibold">What happens next. </strong>
        {children}
      </p>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

function StopChoice({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 py-4">
      <div className="min-w-0 flex-1 basis-72">
        <h3 className="text-base">{title}</h3>
        <div className="text-[var(--q-text-secondary)]">{children}</div>
      </div>
      {action}
    </li>
  );
}

export function DeploymentWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isResearchOnly } = useAuth();
  const { withStepUp } = useStepUp();
  const { jobs, trackJob } = useJobTracker();
  const { notify } = useToast();
  const pauseReasonId = useId();
  const overrideReasonId = useId();

  const rawStep = searchParams.get("step") as StepId | null;
  const explicitStep: StepId | null = rawStep && VALID_STEPS.has(rawStep) ? rawStep : null;

  const setActiveStep = (next: StepId) => {
    setSearchParams({ step: next }, { replace: true });
  };

  const [configDirty, setConfigDirty] = useState(false);
  const [limitsDirty, setLimitsDirty] = useState(false);
  const [pendingStep, setPendingStep] = useState<StepId | null>(null);
  const [preregDraft, setPreregDraft] = useState<PreregDraftState | null>(null);
  const [pauseReason, setPauseReason] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    kind: "holdout" | "pause" | "stop_hold" | "stop_liquidate" | "liquidate_now";
    title: string;
    body: string;
    confirmLabel: string;
    destructive: boolean;
  } | null>(null);

  // Reset transient workspace inputs/drafts whenever navigating between distinct deployments.
  useEffect(() => {
    setConfigDirty(false);
    setLimitsDirty(false);
    setPendingStep(null);
    setPreregDraft(null);
    setPauseReason("");
    setOverrideReason("");
    setActionBusy(null);
    setActionError(null);
    setConfirmState(null);
  }, [id]);

  const depQuery = useQuery({
    queryKey: quantKeys.deployment(id ?? ""),
    queryFn: () => quantQueries.deployment(id ?? ""),
    enabled: Boolean(id),
  });

  const catalogQuery = useQuery({
    queryKey: quantKeys.catalog(),
    queryFn: quantQueries.catalog,
    staleTime: 5 * 60_000,
  });

  const presetsQuery = useQuery({
    queryKey: quantKeys.presets(),
    queryFn: quantQueries.presets,
    staleTime: 5 * 60_000,
  });

  // Live poll unsettled backtest/sensitivity grid directly inside Launchpad so verdicts never stall on Pending.
  const latestBtSummary = depQuery.data?.latest_backtest;
  const shouldPollLatestBt = isBacktestUnsettled(latestBtSummary);

  const liveRunQuery = useQuery({
    queryKey: quantKeys.backtest(latestBtSummary?.id ?? ""),
    queryFn: () => quantQueries.backtest(latestBtSummary!.id),
    enabled: shouldPollLatestBt,
    refetchInterval: (q) => getValidationPollInterval(q.state.status, q.state.error, q.state.data),
  });

  const invalidatedRunIdRef = useRef<string | null>(null);
  useEffect(() => {
    invalidatedRunIdRef.current = null;
  }, [latestBtSummary?.id]);

  useEffect(() => {
    if (
      shouldPollLatestBt &&
      id &&
      latestBtSummary?.id &&
      liveRunQuery.data?.id === latestBtSummary.id &&
      !isBacktestUnsettled(liveRunQuery.data) &&
      invalidatedRunIdRef.current !== latestBtSummary.id
    ) {
      invalidatedRunIdRef.current = latestBtSummary.id;
      void queryClient.invalidateQueries({ queryKey: quantKeys.deployment(id) });
      void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
      void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
    }
  }, [id, latestBtSummary?.id, liveRunQuery.data, queryClient, shouldPollLatestBt]);

  const handleDeploymentUpdated = (updated: DeploymentOut) => {
    setConfigDirty(false);
    if (updated.current_version.preregistration) {
      setPreregDraft(null);
    }
    queryClient.setQueryData(quantKeys.deployment(updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
    void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
  };

  if (depQuery.isLoading || catalogQuery.isLoading || presetsQuery.isLoading) {
    return <LoadingState message="Loading the strategy…" />;
  }

  if (depQuery.isError || !depQuery.data) {
    return (
      <div className="space-y-4">
        <Link
          to="/deployments"
          className="inline-flex items-center gap-1.5 text-xs text-[var(--q-accent)] hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          All strategies
        </Link>
        <ErrorState
          message={depQuery.error instanceof Error ? depQuery.error.message : "Could not load the strategy."}
          onRetry={() => void depQuery.refetch()}
        />
      </div>
    );
  }

  const dep = depQuery.data;
  const catalog = catalogQuery.data;
  const presets = presetsQuery.data?.presets ?? [];
  const template = catalog?.templates.find((t) => t.key === dep.template) ?? null;
  const isStopped = dep.stage === "stopped";
  const canHoldPositions = dep.stage === "paper" || dep.stage === "paused" || dep.active_version !== null;

  const hasPrereg = Boolean(dep.current_version.preregistration);
  const hasCurrentBacktest = Boolean(
    dep.latest_backtest &&
    dep.latest_backtest.status === "succeeded" &&
    dep.latest_backtest.deployment_version_id === dep.current_version.id,
  );
  const canRunHoldout = !isStopped && !dep.holdout && hasCurrentBacktest;
  const preregDirty = !hasPrereg && catalog ? isPreregDraftDirty(preregDraft, catalog.preregistration) : false;

  const activeDeploymentJobs = jobs.filter(
    (j) => j.deploymentId === dep.id && (j.status === "queued" || j.status === "running"),
  );

  const lineState = lineFromDeployment(dep, { isResearchOnly });
  const activeStep: StepId = explicitStep ?? lineState.at;

  const requestStepChange = (next: StepId) => {
    if (next === activeStep) return;
    if ((activeStep === "config" && configDirty) || (activeStep === "limits" && limitsDirty)) {
      setPendingStep(next);
      return;
    }
    setActiveStep(next);
  };

  const returnPath = `/deployments/${dep.id}?step=${activeStep}`;
  const lockAction = (code: ReadinessCode): ReactNode => {
    const go = (label: string, onClick: () => void) => (
      <Button size="sm" onClick={onClick}>
        {label}
      </Button>
    );
    const toStep = (step: StepId, label: string) =>
      step === activeStep ? null : go(label, () => requestStepChange(step));
    switch (code) {
      case "preregistration_missing":
        return toStep("prereg", "Write it down");
      case "backtest_missing":
        return toStep("research", "Test it");
      case "validation_pending":
        return toStep("research", "See progress");
      case "limits_missing":
      case "capital_unavailable":
        return toStep("limits", "Set limits");
      case "global_limits_missing":
      case "max_active_deployments":
        return go("Open Limits", () => navigate(buildReturnHref("/risk", returnPath, dep.name)));
      case "kill_switch_engaged":
        return go("Open Overview", () => navigate(buildReturnHref("/", returnPath, dep.name)));
      default:
        return null;
    }
  };

  const version = dep.current_version.version;
  const shadowLocked = dep.readiness.shadow.length > 0;
  const paperLocked = dep.readiness.activate.length > 0;
  const isRunningCurrentPaper = dep.stage === "paper" && dep.active_version === version;
  const isRunningCurrentShadow = dep.stage === "shadow" && dep.active_version === version;
  const testing = activeDeploymentJobs.length > 0 || shouldPollLatestBt;
  const latestRun = dep.latest_backtest;
  const latestIsCurrent = latestRun?.deployment_version_id === dep.current_version.id;

  const notes: Record<StepId, ReactNode> = {
    config: configDirty ? "Changes not saved" : `Version ${version}`,
    prereg: hasPrereg ? "Locked" : preregDirty ? "Draft, not locked yet" : "Hypothesis to write",
    research: testing
      ? "Test running"
      : latestRun && latestIsCurrent
        ? latestRun.verdict
          ? VERDICT_WORDS[latestRun.verdict]
          : "No verdict yet"
        : "Not tested yet",
    limits: limitsDirty
      ? "Changes not saved"
      : dep.limits
        ? fmtMoney(dep.limits.allocated_capital, 0)
        : isResearchOnly
          ? "Set by the site owner"
          : "Not set yet",
    lifecycle: isStopped
      ? "Stopped for good"
      : dep.stage === "paused"
        ? "Paused"
        : isRunningCurrentPaper
          ? "Running on paper"
          : isRunningCurrentShadow
            ? "Running in shadow"
            : (isResearchOnly ? shadowLocked : paperLocked)
              ? `Locked by ${things(isResearchOnly ? dep.readiness.shadow.length : dep.readiness.activate.length)}`
              : "Ready",
  };

  const queueSingleBacktest = async () => {
    setActionBusy("backtest");
    setActionError(null);
    const res = await quantSend<JobsOut>("/backtests", {
      method: "POST",
      json: { deployment_ids: [dep.id], mode: "single" },
    });
    setActionBusy(null);
    if (!res.ok || !res.data) {
      setActionError(res.message || "Could not start the test.");
      return;
    }
    for (const job of res.data.jobs) {
      trackJob({
        id: job.id,
        kind: job.kind,
        deploymentId: dep.id,
        status: job.status,
        progress: job.progress,
        label: `Test of ${dep.name}`,
      });
    }
    notify({
      title: "Test started",
      description: "You can follow it here or under Jobs at the top.",
      tone: "info",
    });
  };

  const runLifecyclePost = async (
    key: string,
    path: string,
    options: { json?: unknown; stepUp?: boolean; doneTitle: string },
  ) => {
    setActionBusy(key);
    setActionError(null);
    const exec = () =>
      quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(dep.id)}/${path}`, {
        method: "POST",
        json: options.json,
      });
    const res = options.stepUp ? await withStepUp(exec) : await exec();
    setActionBusy(null);
    if (!res) return;
    if (!res.ok || !res.data) {
      setActionError(res.message || "That did not work.");
      return;
    }
    handleDeploymentUpdated(res.data);
    setPauseReason("");
    setOverrideReason("");
    notify({ title: options.doneTitle, tone: "positive" });
  };

  const needsOverrideReason = Boolean(dep.activation_override_required || dep.latest_backtest?.verdict === "rejected");

  const handleActivateClick = async () => {
    if (needsOverrideReason) {
      const trimmed = overrideReason.trim();
      if (trimmed.length < 20 || trimmed.length > 500) {
        setActionError("It failed its test, so write 20 to 500 characters on why you want to run it anyway.");
        return;
      }
      await runLifecyclePost("activate", "activate", {
        json: { override_reason: trimmed },
        stepUp: true,
        doneTitle: `${dep.name} is running on paper`,
      });
      return;
    }
    await runLifecyclePost("activate", "activate", {
      stepUp: true,
      doneTitle: `${dep.name} is running on paper`,
    });
  };

  const handleConfirm = async () => {
    if (!confirmState) return;
    const kind = confirmState.kind;
    setConfirmState(null);

    if (kind === "holdout") {
      if (!dep.latest_backtest) return;
      setActionBusy("holdout");
      setActionError(null);
      const res = await quantSend<JobOut>(`/backtests/${encodeURIComponent(dep.latest_backtest.id)}/holdout`, {
        method: "POST",
      });
      setActionBusy(null);
      if (!res.ok || !res.data) {
        setActionError(res.message || "Could not start the holdout.");
        return;
      }
      trackJob({
        id: res.data.id,
        kind: res.data.kind,
        deploymentId: dep.id,
        status: res.data.status,
        progress: res.data.progress,
        label: `Holdout of ${dep.name}`,
      });
      notify({
        title: "One-time holdout started",
        description: "You can follow it here or under Jobs at the top.",
        tone: "info",
      });
      return;
    }

    if (kind === "pause") {
      const trimmed = pauseReason.trim();
      await runLifecyclePost("pause", "pause", {
        json: trimmed ? { reason: trimmed } : {},
        doneTitle: `${dep.name} is paused`,
      });
      return;
    }

    if (kind === "stop_hold") {
      await runLifecyclePost("stop_hold", "stop", {
        json: { mode: "hold" },
        doneTitle: `${dep.name} is stopped and keeps its holdings`,
      });
      return;
    }

    if (kind === "stop_liquidate") {
      await runLifecyclePost("stop_liquidate", "stop", {
        json: { mode: "liquidate" },
        doneTitle: `${dep.name} is stopped and is selling its holdings`,
      });
      return;
    }

    if (kind === "liquidate_now") {
      await runLifecyclePost("liquidate_now", "stop", {
        json: { mode: "liquidate", immediate: true },
        stepUp: true,
        doneTitle: `${dep.name} is stopped and is selling everything now`,
      });
    }
  };

  const backtestEntries = formatHeadlineEntries(dep.latest_backtest?.metrics);
  const holdoutSummary = extractHoldoutSummaryMetrics(dep.holdout?.metrics);
  const holdoutEntries = formatHeadlineEntries(holdoutSummary);
  const sensProgress = liveRunQuery.data?.sensitivity as { done?: number; total?: number } | null | undefined;

  return (
    <div className="space-y-5">
      <PageHeader
        crumb={
          <Link to="/deployments" className="underline underline-offset-4">
            All strategies
          </Link>
        }
        title={dep.name}
        description={<span className="text-lg leading-snug text-[var(--q-text-primary)]">{lineState.instruction}</span>}
        meta={
          <>
            <StageBadge stage={dep.stage} />
            {dep.current_version.hindsight_selected && <HindsightBadge />}
            {dep.activation_label && <VerdictBadge verdict={dep.activation_label} prefix="When it started" />}
            <span className="q-num text-xs text-[var(--q-text-secondary)]">
              {humanize(dep.template)}, runs {humanize(dep.schedule).toLowerCase()}, version {version}
              {dep.active_version && dep.active_version !== version
                ? ` (version ${dep.active_version} is running)`
                : ""}
            </span>
          </>
        }
        actions={
          <>
            <Button
              variant="ghost"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={depQuery.isFetching}
              onClick={() => void depQuery.refetch()}
            >
              Refresh
            </Button>
            {lineState.at !== activeStep && lineState.needsYou && (
              <Button variant="primary" onClick={() => requestStepChange(lineState.at)}>
                {lineState.action}
              </Button>
            )}
          </>
        }
      />

      {dep.paused_at && dep.stage === "paused" && (
        <InlineAlert tone="warning" title={`Paused ${fmtDate(dep.paused_at)}`}>
          By the {dep.paused_by ?? "owner"}
          {dep.pause_reason ? `: ${dep.pause_reason}` : ". No reason was given."}
        </InlineAlert>
      )}
      {dep.stopped_at && isStopped && (
        <InlineAlert tone="info" title={`Stopped ${fmtDate(dep.stopped_at)}`}>
          {dep.stop_mode === "liquidate" ? "Its holdings were sold." : "Its holdings were kept."} A stopped strategy
          cannot start again.
        </InlineAlert>
      )}
      {dep.activation_reason && (
        <InlineAlert tone="warning" title="It runs even though it failed its test">
          Your reason: {dep.activation_reason}
        </InlineAlert>
      )}

      <StepTrack line={lineState} notes={notes} active={activeStep} onSelect={requestStepChange} />

      <div
        className={cn(
          "grid items-start gap-5",
          activeStep !== "lifecycle" && !isStopped && "lg:grid-cols-[minmax(0,1fr)_21rem]",
        )}
      >
        <div className="min-w-0 space-y-5">
          {activeStep === "config" &&
            (template && catalog ? (
              <>
                <ConfigEditor
                  key={dep.id}
                  deployment={dep}
                  template={template}
                  presets={presets}
                  assetClasses={catalog.asset_classes}
                  onUpdated={handleDeploymentUpdated}
                  onDirtyChange={setConfigDirty}
                />
                {!isStopped && (
                  <NextStep actions={<Button onClick={() => requestStepChange("prereg")}>Go to Write it down</Button>}>
                    {hasPrereg
                      ? `The hypothesis for version ${version} is already locked.`
                      : "When the settings look right, write down what you expect before you test it."}
                  </NextStep>
                )}
              </>
            ) : (
              <ErrorState
                message="Could not load the settings for this kind of strategy."
                onRetry={() => void catalogQuery.refetch()}
              />
            ))}

          {activeStep === "prereg" && catalog && (
            <>
              <PreregistrationView
                key={dep.current_version.id}
                deployment={dep}
                rules={catalog.preregistration}
                disabled={isStopped}
                draft={preregDraft ?? buildInitialPreregDraft(catalog.preregistration)}
                onDraftChange={setPreregDraft}
                onUpdated={handleDeploymentUpdated}
              />
              {hasPrereg && !isStopped && (
                <NextStep actions={<Button onClick={() => requestStepChange("research")}>Go to Test</Button>}>
                  Test version {version} on past data.
                </NextStep>
              )}
            </>
          )}

          {activeStep === "research" && (
            <>
              <HoldoutProvenanceNotices familyHoldout={dep.family_holdout} sourceHoldout={dep.source_holdout} />
              <Card>
                <CardHeader
                  title="Test on past data"
                  description="Runs this version over history with realistic costs, then nudges every setting to see if the result holds."
                  actions={
                    !isStopped && (
                      <Button
                        variant={latestIsCurrent ? "outline" : "primary"}
                        disabled={!hasPrereg}
                        aria-describedby={hasPrereg ? undefined : "ws-test-locked"}
                        loading={actionBusy === "backtest"}
                        onClick={() => void queueSingleBacktest()}
                      >
                        {!hasPrereg
                          ? "Run the test, locked until you write it down"
                          : latestIsCurrent
                            ? "Run the test again"
                            : "Run the test"}
                      </Button>
                    )
                  }
                />
                <CardContent className="space-y-4">
                  {!hasPrereg && !isStopped && (
                    <div id="ws-test-locked">
                      <SignalChecks
                        checks={[
                          {
                            key: "prereg",
                            state: "wait",
                            label: "The test is locked until you write down what you expect.",
                            action: (
                              <Button size="sm" onClick={() => setActiveStep("prereg")}>
                                Write it down
                              </Button>
                            ),
                          },
                        ]}
                      />
                    </div>
                  )}
                  {testing && (
                    <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-3">
                      {!(liveRunQuery.isError && activeDeploymentJobs.length === 0) && (
                        <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
                      )}
                      <span className="q-num min-w-0 flex-1">
                        {activeDeploymentJobs.length > 0
                          ? activeDeploymentJobs
                              .map(
                                (j) =>
                                  `${j.label}: ${j.status === "queued" ? "waiting for the worker" : "running"}${typeof j.progress === "number" ? `, ${Math.round(j.progress * 100)}%` : ""}`,
                              )
                              .join(". ")
                          : liveRunQuery.isError
                            ? "Lost touch with the test. It may still be running."
                            : typeof sensProgress?.done === "number" && typeof sensProgress?.total === "number"
                              ? `Trying nearby settings: ${sensProgress.done} of ${sensProgress.total} done.`
                              : "The test is running. This page updates on its own."}
                      </span>
                      {liveRunQuery.isError && activeDeploymentJobs.length === 0 && (
                        <Button size="sm" onClick={() => void liveRunQuery.refetch()}>
                          Check again
                        </Button>
                      )}
                    </div>
                  )}
                  {latestRun ? (
                    <>
                      {!latestIsCurrent && (
                        <InlineAlert tone="warning">
                          This result is for an older version. Version {version} is not tested yet.
                        </InlineAlert>
                      )}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <VerdictBadge
                          verdict={latestRun.verdict}
                          verdictState={latestRun.verdict_state}
                          verdictNote={latestRun.verdict_note}
                        />
                        <p className="min-w-0 flex-1 basis-60">
                          {latestRun.verdict_note ||
                            (latestRun.verdict
                              ? VERDICT_MEANING[latestRun.verdict]
                              : latestRun.status === "failed"
                                ? "The test stopped with an error."
                                : "")}
                          {latestRun.sensitivity_status === "failed"
                            ? " The nearby-settings check did not finish."
                            : ""}
                        </p>
                      </div>
                      {backtestEntries.length > 0 && <Facts items={backtestEntries} />}
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                        <Button onClick={() => navigate(`/validation/${encodeURIComponent(latestRun.id)}`)}>
                          Read the full report
                        </Button>
                        <Link to="/backtests" className="text-sm font-medium underline underline-offset-4">
                          Other kinds of test
                        </Link>
                        {latestRun.snapshot_session_date && (
                          <span className="q-num text-xs text-[var(--q-text-secondary)]">
                            Prices up to {fmtDay(latestRun.snapshot_session_date, { year: true })}
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    hasPrereg && !testing && <p>No test yet. It usually takes the worker a few minutes.</p>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader
                  title="One-time holdout"
                  description="The last exam: one run on recent data this strategy has never seen. You get one go per version, and you may skip it."
                  actions={
                    !isStopped &&
                    !dep.holdout && (
                      <Button
                        leftIcon={<Lock className="h-4 w-4" />}
                        disabled={!canRunHoldout}
                        aria-describedby="ws-holdout-state"
                        loading={actionBusy === "holdout"}
                        onClick={() =>
                          setConfirmState({
                            kind: "holdout",
                            title: `Run the holdout for version ${version}?`,
                            body: "You can do this once per version. The result is final and cannot be repeated.",
                            confirmLabel: "Run it once",
                            destructive: false,
                          })
                        }
                      >
                        Run the one-time holdout
                      </Button>
                    )
                  }
                />
                <CardContent className="space-y-4 pt-3">
                  {dep.holdout ? (
                    <>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <Badge
                          tone={
                            dep.holdout.passed === true
                              ? "positive"
                              : dep.holdout.passed === false
                                ? "negative"
                                : "neutral"
                          }
                        >
                          {dep.holdout.passed === true
                            ? "Holdout passed"
                            : dep.holdout.passed === false
                              ? "Holdout failed"
                              : "Holdout done"}
                        </Badge>
                        <span className="q-num text-[var(--q-text-secondary)]">
                          Data from {fmtDay(dep.holdout.holdout_start, { year: true })} to{" "}
                          {fmtDay(dep.holdout.holdout_end, { year: true })}, run {fmtDate(dep.holdout.created_at)}
                        </span>
                      </div>
                      {holdoutEntries.length > 0 && <Facts items={holdoutEntries} />}
                    </>
                  ) : (
                    <p id="ws-holdout-state">
                      {hasCurrentBacktest
                        ? "Not run yet."
                        : `Locked until version ${version} has a finished test on past data.`}
                    </p>
                  )}
                </CardContent>
              </Card>

              {actionError && <InlineAlert tone="negative">{actionError}</InlineAlert>}

              {hasCurrentBacktest && !isStopped && (
                <NextStep
                  actions={
                    <>
                      {!isResearchOnly && (
                        <Button onClick={() => requestStepChange("limits")}>Go to Money limits</Button>
                      )}
                      <Button onClick={() => requestStepChange("lifecycle")}>Go to Start</Button>
                    </>
                  }
                >
                  {isResearchOnly
                    ? "Start it in shadow to watch it on live prices."
                    : "Set how much money it may use, or start it in shadow without any."}
                </NextStep>
              )}
            </>
          )}

          {activeStep === "limits" && (
            <>
              <LimitsAndRiskPanels
                key={dep.id}
                deployment={dep}
                disabled={isStopped}
                onUpdated={handleDeploymentUpdated}
                onDirtyChange={setLimitsDirty}
              />
              {!isStopped && (
                <NextStep actions={<Button onClick={() => requestStepChange("lifecycle")}>Go to Start</Button>}>
                  Start it in shadow or on paper.
                </NextStep>
              )}
            </>
          )}

          {activeStep === "lifecycle" && (
            <>
              {isRunningCurrentPaper && (
                <Card>
                  <CardHeader title={`Version ${version} is running on paper`} />
                  <CardContent className="space-y-4 pt-3">
                    {dep.ramp && (
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                        <SizeTrain fraction={dep.ramp.fraction} />
                        <p className="min-w-0 flex-1 basis-72">
                          It uses <strong className="q-num font-semibold">{fmtPct(dep.ramp.fraction, 0)}</strong> of its
                          money, on paper since {fmtDay(dep.ramp.started_on, { year: true })}.
                          {dep.ramp.fraction < 1 &&
                            " Each month that it stays close to its shadow adds another quarter."}
                        </p>
                      </div>
                    )}
                    {!isResearchOnly && (
                      <p>
                        To change it, save new settings in{" "}
                        <button
                          type="button"
                          onClick={() => requestStepChange("config")}
                          className="cursor-pointer font-semibold text-[var(--q-accent)] underline underline-offset-4"
                        >
                          Set up
                        </button>
                        . That makes version {version + 1}, and this one keeps running until you start it.
                      </p>
                    )}
                  </CardContent>
                </Card>
              )}

              {!isStopped && !isRunningCurrentPaper && !(isResearchOnly && dep.stage === "paused") && (
                <div className={cn("grid items-start gap-5", !isResearchOnly && "lg:grid-cols-2")}>
                  <Card>
                    <CardHeader
                      title="In shadow"
                      description="Follows live prices every day and sends no orders. It needs no money limits."
                    />
                    <CardContent className="space-y-4 pt-3">
                      {isRunningCurrentShadow ? (
                        <SignalChecks
                          checks={[
                            { key: "running", state: "clear", label: `Version ${version} is running in shadow now.` },
                          ]}
                        />
                      ) : (
                        <>
                          <LockList id="ws-ready-shadow" codes={dep.readiness.shadow} shadow actionFor={lockAction} />
                          <Button
                            variant={isResearchOnly ? "primary" : "outline"}
                            leftIcon={shadowLocked ? <Lock className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            disabled={shadowLocked}
                            aria-describedby={shadowLocked ? "ws-ready-shadow" : undefined}
                            loading={actionBusy === "shadow"}
                            onClick={() =>
                              void runLifecyclePost("shadow", "shadow", {
                                doneTitle: `${dep.name} is running in shadow`,
                              })
                            }
                          >
                            {dep.stage === "paused" && dep.mode === "shadow" ? "Resume in shadow" : "Start in shadow"}
                            {shadowLocked && `, locked by ${things(dep.readiness.shadow.length)}`}
                          </Button>
                        </>
                      )}
                    </CardContent>
                  </Card>

                  {!isResearchOnly && (
                    <Card>
                      <CardHeader
                        title="On paper"
                        description="Sends simulated orders to the broker. It starts with a quarter of its money and grows each month it stays close to its shadow."
                      />
                      <CardContent className="space-y-4 pt-3">
                        <LockList id="ws-ready-activate" codes={dep.readiness.activate} actionFor={lockAction} />
                        {needsOverrideReason && (
                          <div>
                            <label htmlFor={overrideReasonId} className="block text-sm font-semibold">
                              Why run it even though it failed its test?
                            </label>
                            <textarea
                              id={overrideReasonId}
                              rows={3}
                              minLength={20}
                              maxLength={500}
                              value={overrideReason}
                              onChange={(e) => setOverrideReason(e.target.value)}
                              aria-describedby={`${overrideReasonId}-hint`}
                              className="q-field mt-1 w-full p-3"
                            />
                            <p
                              id={`${overrideReasonId}-hint`}
                              className="q-num mt-1 text-xs text-[var(--q-text-secondary)]"
                            >
                              {overrideReason.trim().length} of 500 characters, at least 20. It stays on the record.
                            </p>
                          </div>
                        )}
                        <Button
                          variant="primary"
                          leftIcon={paperLocked ? <Lock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                          disabled={paperLocked}
                          aria-describedby={paperLocked ? "ws-ready-activate" : "ws-paper-note"}
                          loading={actionBusy === "activate"}
                          onClick={() => void handleActivateClick()}
                        >
                          {dep.stage === "paused" && dep.mode === "paper" ? "Resume on paper" : "Start on paper"}
                          {paperLocked && `, locked by ${things(dep.readiness.activate.length)}`}
                        </Button>
                        <p id="ws-paper-note" className="text-xs text-[var(--q-text-secondary)]">
                          Asks for your password and authenticator code.
                        </p>
                      </CardContent>
                    </Card>
                  )}
                </div>
              )}

              {actionError && <InlineAlert tone="negative">{actionError}</InlineAlert>}

              {isResearchOnly && !isStopped && (
                <InlineAlert tone="info">
                  The site owner starts, pauses, resumes and stops strategies on paper.
                </InlineAlert>
              )}

              {!isResearchOnly && !isStopped && (
                <Card>
                  <CardHeader title={canHoldPositions ? "Pause or stop" : "Stop for good"} />
                  <CardContent className="pt-0 pb-2">
                    <ul className="divide-y divide-[var(--q-rule)]">
                      {(dep.stage === "shadow" || dep.stage === "paper") && (
                        <StopChoice
                          title="Pause"
                          action={
                            <Button
                              loading={actionBusy === "pause"}
                              onClick={() =>
                                setConfirmState({
                                  kind: "pause",
                                  title: `Pause ${dep.name}?`,
                                  body: `It stops trading and keeps its holdings. Start it ${dep.stage === "paper" ? "on paper" : "in shadow"} again to resume.`,
                                  confirmLabel: "Pause",
                                  destructive: false,
                                })
                              }
                            >
                              Pause
                            </Button>
                          }
                        >
                          <p>Stops trading and keeps its holdings. You can resume it later.</p>
                          <Field
                            id={pauseReasonId}
                            label="Reason (optional)"
                            maxLength={500}
                            className="mt-3 max-w-md text-[var(--q-text-primary)]"
                            value={pauseReason}
                            onValueChange={setPauseReason}
                          />
                        </StopChoice>
                      )}
                      {canHoldPositions ? (
                        <>
                          <StopChoice
                            title="Stop and keep its holdings"
                            action={
                              <Button
                                variant="stop"
                                loading={actionBusy === "stop_hold"}
                                onClick={() =>
                                  setConfirmState({
                                    kind: "stop_hold",
                                    title: `Stop ${dep.name} and keep its holdings?`,
                                    body: "It stops for good and its holdings stay in the account. You cannot undo this.",
                                    confirmLabel: "Stop and keep holdings",
                                    destructive: true,
                                  })
                                }
                              >
                                Stop and keep holdings
                              </Button>
                            }
                          >
                            <p>Stops for good. What it holds stays in the account.</p>
                          </StopChoice>
                          <StopChoice
                            title="Stop and sell"
                            action={
                              <Button
                                variant="stop"
                                loading={actionBusy === "stop_liquidate"}
                                onClick={() =>
                                  setConfirmState({
                                    kind: "stop_liquidate",
                                    title: `Stop ${dep.name} and sell?`,
                                    body: "It stops for good and sells its holdings within the money limits. You cannot undo this.",
                                    confirmLabel: "Stop and sell",
                                    destructive: true,
                                  })
                                }
                              >
                                Stop and sell
                              </Button>
                            }
                          >
                            <p>Stops for good and sells within its money limits, which can take a few days.</p>
                          </StopChoice>
                          <StopChoice
                            title="Sell everything now"
                            action={
                              <Button
                                variant="stop"
                                loading={actionBusy === "liquidate_now"}
                                onClick={() =>
                                  setConfirmState({
                                    kind: "liquidate_now",
                                    title: `Sell everything ${dep.name} holds now?`,
                                    body: "It stops for good and sells everything at once, ignoring the money limits. This asks for your password and authenticator code. You cannot undo it.",
                                    confirmLabel: "Sell everything now",
                                    destructive: true,
                                  })
                                }
                              >
                                Sell everything now
                              </Button>
                            }
                          >
                            <p>Stops for good and sells at once, ignoring the money limits.</p>
                          </StopChoice>
                        </>
                      ) : (
                        <StopChoice
                          title="Drop this strategy"
                          action={
                            <Button
                              variant="stop"
                              loading={actionBusy === "stop_hold"}
                              onClick={() =>
                                setConfirmState({
                                  kind: "stop_hold",
                                  title: `Stop ${dep.name} for good?`,
                                  body: "Its record is kept, but it can never start again. You cannot undo this.",
                                  confirmLabel: "Stop for good",
                                  destructive: true,
                                })
                              }
                            >
                              Stop for good
                            </Button>
                          }
                        >
                          <p>It holds nothing on paper. Its record is kept, but it can never start again.</p>
                        </StopChoice>
                      )}
                    </ul>
                  </CardContent>
                </Card>
              )}

              {isStopped && (
                <Card>
                  <CardContent>
                    <EmptyState
                      title="There is nothing left to do here"
                      description="Read its settings, hypothesis and test in the other steps, or start a new strategy."
                      action={<Button onClick={() => navigate("/new")}>New strategy</Button>}
                    />
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>

        {activeStep !== "lifecycle" && !isStopped && (
          <aside aria-label="What is left to do" className="lg:sticky lg:top-20">
            <Card>
              <CardHeader title={isResearchOnly ? "Before it runs in shadow" : "Before it runs on paper"} />
              <CardContent className="space-y-4 pt-3">
                {isRunningCurrentPaper || (isResearchOnly && isRunningCurrentShadow) ? (
                  <SignalChecks
                    checks={[
                      {
                        key: "running",
                        state: "clear",
                        label: `Version ${version} is running ${isRunningCurrentPaper ? "on paper" : "in shadow"}.`,
                      },
                    ]}
                  />
                ) : (
                  <LockList
                    id="ws-locks"
                    codes={isResearchOnly ? dep.readiness.shadow : dep.readiness.activate}
                    shadow={isResearchOnly}
                    actionFor={lockAction}
                  />
                )}
                <Button className="w-full" onClick={() => requestStepChange("lifecycle")}>
                  Go to Start
                </Button>
              </CardContent>
            </Card>
          </aside>
        )}
      </div>

      {pendingStep && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingStep(null);
          }}
          title="Leave without saving?"
          body="Your changes on this step are not saved. They are lost if you go to another step."
          confirmLabel="Leave without saving"
          destructive
          onConfirm={() => {
            const next = pendingStep;
            setPendingStep(null);
            setConfigDirty(false);
            setLimitsDirty(false);
            setActiveStep(next);
          }}
        />
      )}

      {confirmState && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirmState(null);
          }}
          title={confirmState.title}
          body={confirmState.body}
          confirmLabel={confirmState.confirmLabel}
          destructive={confirmState.destructive}
          loading={Boolean(actionBusy)}
          onConfirm={handleConfirm}
        />
      )}
    </div>
  );
}
