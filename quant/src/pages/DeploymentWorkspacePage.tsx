import { useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  FileCode2,
  FlaskConical,
  Lock,
  OctagonAlert,
  Pause,
  Play,
  RefreshCw,
  Save,
  Send,
  Sliders,
} from "lucide-react";
import { quantSend } from "@/api/client";
import { useJobTracker } from "@/api/JobTrackerContext";
import { issueSentence, READINESS_MESSAGES } from "@/api/messages";
import { quantKeys, quantQueries } from "@/api/queries";
import type {
  AssetClass,
  DeploymentOut,
  DeploymentPatchIn,
  JobOut,
  JobsOut,
  PresetOut,
  TemplateOut,
  TickerIssue,
} from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import { LimitsAndRiskPanels } from "@/components/quant/LimitsAndRiskPanels";
import { ParamsFormFields } from "@/components/quant/ParamsFormFields";
import { PreregistrationView } from "@/components/quant/PreregistrationView";
import {
  buildInitialUniverseDraft,
  resolveUniverseInput,
  UniversePicker,
  type UniverseDraftState,
} from "@/components/quant/UniversePicker";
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
  LifecycleStepper,
  LoadingState,
  ReadinessList,
  StageBadge,
  VerdictBadge,
  useToast,
  type LifecycleStep,
} from "@/components/ui";
import {
  extractHoldoutSummaryMetrics,
  formatMetricValue,
  HEADLINE_METRICS,
} from "@/lib/analytics";
import { fmtDate, fmtNum, fmtPct, humanize } from "@/lib/format";
import {
  buildInitialParamValues,
  collectChangedParams,
  sameParamValue,
  validateNumberString,
} from "@/lib/params-schema";

type WorkspaceStepId = "config" | "limits" | "prereg" | "research" | "lifecycle";
const VALID_STEPS: ReadonlySet<WorkspaceStepId> = new Set([
  "config",
  "limits",
  "prereg",
  "research",
  "lifecycle",
]);

function extractAssetClassOverrides(universe: Record<string, unknown>): Record<string, AssetClass> {
  const raw = universe.asset_classes;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, AssetClass>;
}

function sameRecords(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k, i) => k === keysB[i] && sameParamValue(a[k], b[k]));
}

function ConfigEditorPanel({
  deployment,
  template,
  presets,
  assetClasses,
  onUpdated,
}: {
  deployment: DeploymentOut;
  template: TemplateOut;
  presets: PresetOut[];
  assetClasses: AssetClass[];
  onUpdated: (updated: DeploymentOut) => void;
}) {
  const idPrefix = useId();
  const { notify } = useToast();
  const isStopped = deployment.stage === "stopped";
  const ver = deployment.current_version;

  const [name, setName] = useState(deployment.name);
  const [offlineTrialsText, setOfflineTrialsText] = useState(String(ver.offline_trials));
  const [paramValues, setParamValues] = useState<Record<string, string | boolean>>(() =>
    buildInitialParamValues(template, ver.params)
  );
  const [universeDraft, setUniverseDraft] = useState<UniverseDraftState>(() =>
    buildInitialUniverseDraft(template, presets, {
      kind: deployment.universe_kind,
      preset: deployment.universe_preset,
      tickers: ver.tickers,
      assetClasses: extractAssetClassOverrides(ver.universe),
    })
  );
  const [paramErrors, setParamErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<TickerIssue[]>([]);
  const [saving, setSaving] = useState(false);

  // Re-sync local editor state when version or deployment ID changes (e.g. after PATCH creates v+1).
  useEffect(() => {
    setName(deployment.name);
    setOfflineTrialsText(String(deployment.current_version.offline_trials));
    setParamValues(buildInitialParamValues(template, deployment.current_version.params));
    setUniverseDraft(
      buildInitialUniverseDraft(template, presets, {
        kind: deployment.universe_kind,
        preset: deployment.universe_preset,
        tickers: deployment.current_version.tickers,
        assetClasses: extractAssetClassOverrides(deployment.current_version.universe),
      })
    );
    setParamErrors({});
  }, [
    deployment.id,
    deployment.name,
    deployment.universe_kind,
    deployment.universe_preset,
    deployment.current_version,
    template,
    presets,
  ]);

  // Compute current diff relative to stored deployment
  const currentChangedFromDefaults = useMemo(() => {
    const baseline: Record<string, unknown> = {};
    for (const key of ver.changed_from_default) {
      if (key in ver.params) baseline[key] = ver.params[key];
    }
    return baseline;
  }, [ver.changed_from_default, ver.params]);

  const draftPreview = useMemo(() => {
    const nameChanged = name.trim() !== deployment.name;
    const trialsParsed = Number(offlineTrialsText.trim());
    const trialsChanged =
      Number.isInteger(trialsParsed) && trialsParsed !== ver.offline_trials;

    const { changed } = collectChangedParams(template, paramValues);
    const paramsChanged = !sameRecords(changed, currentChangedFromDefaults);

    const storedTickers = ver.tickers.join(" ");
    const storedOverrides = extractAssetClassOverrides(ver.universe);
    const universeChanged =
      universeDraft.mode !== deployment.universe_kind ||
      (universeDraft.mode === "preset" && universeDraft.presetKey !== deployment.universe_preset) ||
      (universeDraft.mode === "custom" &&
        (universeDraft.tickersText.trim().toUpperCase().replace(/[\s,;]+/g, " ") !==
          storedTickers ||
          !sameRecords(universeDraft.assetClasses, storedOverrides)));

    const createsNewVersion = paramsChanged || universeChanged || trialsChanged;
    const hasAnyChange = nameChanged || createsNewVersion;
    return {
      nameChanged,
      paramsChanged,
      universeChanged,
      trialsChanged,
      createsNewVersion,
      hasAnyChange,
    };
  }, [
    currentChangedFromDefaults,
    deployment.name,
    deployment.universe_kind,
    deployment.universe_preset,
    name,
    offlineTrialsText,
    paramValues,
    template,
    universeDraft,
    ver.offline_trials,
    ver.tickers,
    ver.universe,
  ]);

  const savePatch = async () => {
    setSaveError(null);
    setParamErrors({});
    setWarnings([]);

    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) {
      setSaveError("Deployment name must be 1 to 80 characters.");
      return;
    }

    const trialsRes = validateNumberString(offlineTrialsText, {
      label: "Offline trials",
      integer: true,
      min: 0,
      max: 100_000,
    });
    if (trialsRes.error || trialsRes.value === null) {
      setSaveError(trialsRes.error || "Invalid offline trials value.");
      return;
    }

    const { changed, errors } = collectChangedParams(template, paramValues);
    if (Object.keys(errors).length > 0) {
      setParamErrors(errors);
      setSaveError("Fix the highlighted parameter values before saving.");
      return;
    }

    const patch: DeploymentPatchIn = {};
    if (cleanName !== deployment.name) {
      patch.name = cleanName;
    }
    if (!sameRecords(changed, currentChangedFromDefaults)) {
      patch.params = changed;
    }
    if (trialsRes.value !== ver.offline_trials) {
      patch.offline_trials = trialsRes.value;
    }

    let nextDraft = universeDraft;
    if (draftPreview.universeChanged) {
      const resolved = await resolveUniverseInput(template, universeDraft);
      nextDraft = resolved.draft;
      setUniverseDraft(nextDraft);
      if (!resolved.ok) {
        setSaveError(resolved.error);
        return;
      }
      patch.universe = resolved.universe;
    }

    if (Object.keys(patch).length === 0) {
      setSaveError("No configuration changes to save.");
      return;
    }

    setSaving(true);
    const res = await quantSend<DeploymentOut>(
      `/deployments/${encodeURIComponent(deployment.id)}`,
      { method: "PATCH", json: patch }
    );
    setSaving(false);

    if (!res.ok || !res.data) {
      setSaveError(res.message || "Could not update deployment configuration.");
      if (res.issues.length > 0) setWarnings(res.issues);
      return;
    }

    setWarnings(res.data.warnings ?? []);
    onUpdated(res.data);
    notify({
      title:
        res.data.current_version.version > ver.version
          ? `Saved as v${res.data.current_version.version}`
          : "Deployment renamed",
      description:
        res.data.current_version.version > ver.version
          ? "Pre-register and backtest the new version before activating."
          : `Updated name to ${res.data.name}.`,
      tone: "positive",
    });
  };

  return (
    <div className="space-y-4">
      {/* Stored version snapshot */}
      <Card>
        <CardHeader
          title={`Current stored version (v${ver.version})`}
          description={`Config hash ${ver.config_hash.slice(0, 16)} · Created ${fmtDate(ver.created_at)}`}
          icon={<FileCode2 className="h-4 w-4" />}
          meta={
            deployment.active_version
              ? `Running v${deployment.active_version}`
              : "Not running"
          }
        />
        <CardContent className="space-y-3 text-xs">
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-[var(--q-text-muted)]">Changed from defaults</dt>
              <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">
                {ver.changed_from_default.length > 0
                  ? ver.changed_from_default.join(", ")
                  : "None (published defaults)"}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--q-text-muted)]">Optional rules enabled</dt>
              <dd className="mt-0.5 font-medium text-[var(--q-text-primary)]">
                {ver.enabled_optional_rules.length > 0
                  ? ver.enabled_optional_rules.join(", ")
                  : "None"}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--q-text-muted)]">Universe</dt>
              <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">
                {deployment.universe_kind === "preset"
                  ? `Preset: ${deployment.universe_preset}`
                  : `Custom (${ver.tickers.length} tickers)`}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--q-text-muted)]">Offline trials (B1)</dt>
              <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">
                {fmtNum(ver.offline_trials, 0)}
              </dd>
            </div>
          </dl>

          {ver.tickers.length > 0 && (
            <div className="border-t border-[var(--q-border-subtle)] pt-2.5">
              <p className="text-[11px] text-[var(--q-text-muted)]">Tickers</p>
              <p className="q-num mt-0.5 break-words text-[var(--q-text-primary)]">
                {ver.tickers.join(" ")}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* In-place PATCH editor */}
      <Card>
        <CardHeader
          title="Edit configuration"
          description="Renaming updates in place. Changing parameters, universe, or offline trials writes a new version."
          icon={<Sliders className="h-4 w-4" />}
        />
        <CardContent className="space-y-5">
          {isStopped && (
            <InlineAlert tone="info" title="Stopped deployment is immutable">
              Stopped deployments cannot be edited or restarted.
            </InlineAlert>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-dep-name`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Deployment name
              </label>
              <input
                id={`${idPrefix}-dep-name`}
                type="text"
                maxLength={80}
                disabled={isStopped}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] disabled:opacity-50"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-offline-trials`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Offline trials (B1 deflated Sharpe)
              </label>
              <input
                id={`${idPrefix}-offline-trials`}
                type="text"
                inputMode="numeric"
                disabled={isStopped}
                value={offlineTrialsText}
                onChange={(e) => setOfflineTrialsText(e.target.value)}
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] disabled:opacity-50"
              />
            </div>
          </div>

          <ParamsFormFields
            template={template}
            values={paramValues}
            onChange={(key, value) =>
              setParamValues((prev) => ({ ...prev, [key]: value }))
            }
            errors={paramErrors}
            disabled={isStopped}
          />

          <div className="border-t border-[var(--q-border-subtle)] pt-4">
            <UniversePicker
              template={template}
              presets={presets}
              assetClasses={assetClasses}
              draft={universeDraft}
              onChange={setUniverseDraft}
              disabled={isStopped}
            />
          </div>

          {draftPreview.hasAnyChange && !isStopped && (
            <InlineAlert
              tone={draftPreview.createsNewVersion ? "warning" : "info"}
              title={
                draftPreview.createsNewVersion
                  ? `Will create version v${ver.version + 1}`
                  : "In-place rename only"
              }
            >
              {draftPreview.createsNewVersion
                ? "Parameter, universe, or offline-trial edits write a new version. Pre-registration, backtest, and holdout will need to run for the new version."
                : "Renaming keeps the current version, pre-registration, backtest, and holdout intact."}
            </InlineAlert>
          )}

          {saveError && <InlineAlert tone="negative">{saveError}</InlineAlert>}

          {warnings.length > 0 && (
            <InlineAlert tone="warning" title="Ticker warnings">
              <ul className="list-disc pl-4">
                {warnings.map((w, idx) => (
                  <li key={`${w.code}-${w.ticker ?? idx}`}>{issueSentence(w)}</li>
                ))}
              </ul>
            </InlineAlert>
          )}

          {!isStopped && (
            <div className="flex justify-end">
              <Button
                variant="primary"
                leftIcon={<Save className="h-4 w-4" />}
                disabled={!draftPreview.hasAnyChange}
                loading={saving}
                onClick={() => void savePatch()}
              >
                {draftPreview.createsNewVersion
                  ? `Save as v${ver.version + 1}`
                  : "Save changes"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function DeploymentWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isResearchOnly } = useAuth();
  const { withStepUp } = useStepUp();
  const { trackJob } = useJobTracker();
  const { notify } = useToast();
  const pauseReasonId = useId();

  const rawStep = searchParams.get("step") as WorkspaceStepId | null;
  const activeStep: WorkspaceStepId =
    rawStep && VALID_STEPS.has(rawStep) ? rawStep : "config";

  const setActiveStep = (next: WorkspaceStepId) => {
    setSearchParams({ step: next }, { replace: true });
  };

  const [pauseReason, setPauseReason] = useState("");
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    kind: "holdout" | "pause" | "stop_hold" | "stop_liquidate" | "liquidate_now";
    title: string;
    body: string;
    confirmLabel: string;
    destructive: boolean;
  } | null>(null);

  // Reset transient workspace inputs/modals whenever navigating between deployments.
  useEffect(() => {
    setPauseReason("");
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

  const handleDeploymentUpdated = (updated: DeploymentOut) => {
    queryClient.setQueryData(quantKeys.deployment(updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
    void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
  };

  if (depQuery.isLoading || catalogQuery.isLoading || presetsQuery.isLoading) {
    return <LoadingState message="Loading deployment workspace…" />;
  }

  if (depQuery.isError || !depQuery.data) {
    return (
      <div className="space-y-4">
        <Link
          to="/deployments"
          className="inline-flex items-center gap-1.5 text-xs text-[var(--q-accent)] hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to deployments
        </Link>
        <ErrorState
          message={
            depQuery.error instanceof Error
              ? depQuery.error.message
              : "Could not load deployment."
          }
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

  const hasPrereg = Boolean(dep.current_version.preregistration);
  const hasCurrentBacktest = Boolean(
    dep.latest_backtest &&
      dep.latest_backtest.status === "succeeded" &&
      dep.latest_backtest.deployment_version_id === dep.current_version.id
  );
  const canRunHoldout = !isStopped && !dep.holdout && hasCurrentBacktest;

  const shadowBlockers = dep.readiness.shadow.map(
    (code) => READINESS_MESSAGES[code] || humanize(code)
  );
  const activateBlockers = dep.readiness.activate.map(
    (code) => READINESS_MESSAGES[code] || humanize(code)
  );

  const railSteps: LifecycleStep[] = [
    {
      id: "config",
      label: `Configuration (v${dep.current_version.version})`,
      status: activeStep === "config" ? "current" : "done",
    },
    {
      id: "limits",
      label: "Limits & Risk",
      status: activeStep === "limits" ? "current" : dep.limits ? "done" : "pending",
    },
    {
      id: "prereg",
      label: "Pre-Registration",
      status: activeStep === "prereg" ? "current" : hasPrereg ? "done" : "pending",
    },
    {
      id: "research",
      label: "Backtest & Holdout",
      status:
        activeStep === "research"
          ? "current"
          : hasCurrentBacktest
            ? "done"
            : !hasPrereg
              ? "blocked"
              : "pending",
    },
    {
      id: "lifecycle",
      label: "Lifecycle & Activation",
      status:
        activeStep === "lifecycle"
          ? "current"
          : isStopped
            ? "blocked"
            : dep.stage === "paper" || dep.stage === "shadow"
              ? "done"
              : "pending",
    },
  ];

  const queueSingleBacktest = async () => {
    setActionBusy("backtest");
    setActionError(null);
    const res = await quantSend<JobsOut>("/backtests", {
      method: "POST",
      json: { deployment_ids: [dep.id], mode: "single" },
    });
    setActionBusy(null);
    if (!res.ok || !res.data) {
      setActionError(res.message || "Could not queue backtest.");
      return;
    }
    for (const job of res.data.jobs) {
      trackJob({ id: job.id, status: job.status, progress: job.progress, label: `Backtest · ${dep.name}` });
    }
    notify({
      title: "Backtest queued",
      description: `Tracking progress in the topbar Jobs monitor.`,
      tone: "info",
    });
  };

  const runLifecyclePost = async (
    key: string,
    path: string,
    options: { json?: unknown; stepUp?: boolean; doneTitle: string }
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
      setActionError(res.message || "Action refused.");
      return;
    }
    handleDeploymentUpdated(res.data);
    setPauseReason("");
    notify({ title: options.doneTitle, tone: "positive" });
  };

  const handleConfirm = async () => {
    if (!confirmState) return;
    const kind = confirmState.kind;
    setConfirmState(null);

    if (kind === "holdout") {
      if (!dep.latest_backtest) return;
      setActionBusy("holdout");
      setActionError(null);
      const res = await quantSend<JobOut>(
        `/backtests/${encodeURIComponent(dep.latest_backtest.id)}/holdout`,
        { method: "POST" }
      );
      setActionBusy(null);
      if (!res.ok || !res.data) {
        setActionError(res.message || "Could not queue holdout.");
        return;
      }
      trackJob({
        id: res.data.id,
        status: res.data.status,
        progress: res.data.progress,
        label: `Holdout · ${dep.name}`,
      });
      notify({
        title: "One-time holdout queued",
        description: "Tracking progress in the topbar Jobs monitor.",
        tone: "info",
      });
      return;
    }

    if (kind === "pause") {
      const trimmed = pauseReason.trim();
      await runLifecyclePost("pause", "pause", {
        json: trimmed ? { reason: trimmed } : {},
        doneTitle: `${dep.name} paused`,
      });
      return;
    }

    if (kind === "stop_hold") {
      await runLifecyclePost("stop_hold", "stop", {
        json: { mode: "hold" },
        doneTitle: `${dep.name} stopped (positions held)`,
      });
      return;
    }

    if (kind === "stop_liquidate") {
      await runLifecyclePost("stop_liquidate", "stop", {
        json: { mode: "liquidate" },
        doneTitle: `${dep.name} stopped (liquidating within caps)`,
      });
      return;
    }

    if (kind === "liquidate_now") {
      await runLifecyclePost("liquidate_now", "stop", {
        json: { mode: "liquidate", immediate: true },
        stepUp: true,
        doneTitle: `${dep.name} stopped (immediate liquidation)`,
      });
    }
  };

  const latestMetrics = dep.latest_backtest?.metrics ?? null;
  const holdoutSummary = extractHoldoutSummaryMetrics(dep.holdout?.metrics);
  const holdoutEntries = holdoutSummary
    ? (() => {
        const headlineRows = HEADLINE_METRICS.filter(
          (m) =>
            m.key in holdoutSummary &&
            holdoutSummary[m.key] !== null &&
            holdoutSummary[m.key] !== undefined &&
            typeof holdoutSummary[m.key] !== "object"
        ).map((m) => ({
          key: m.key,
          label: m.label,
          display: formatMetricValue(holdoutSummary[m.key], m.format),
        }));
        if (headlineRows.length > 0) return headlineRows.slice(0, 8);
        return Object.entries(holdoutSummary)
          .filter(
            ([, v]) =>
              v === null ||
              typeof v === "number" ||
              typeof v === "string" ||
              typeof v === "boolean"
          )
          .slice(0, 8)
          .map(([k, v]) => ({
            key: k,
            label: humanize(k),
            display: typeof v === "number" ? fmtNum(v, 3) : String(v ?? "—"),
          }));
      })()
    : [];

  return (
    <div className="space-y-5">
      {/* Breadcrumb & Header */}
      <div className="space-y-2">
        <Link
          to="/deployments"
          className="inline-flex items-center gap-1.5 text-xs text-[var(--q-accent)] hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          All deployments
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
                {dep.name}
              </h1>
              <StageBadge stage={dep.stage} />
              {dep.activation_label && (
                <VerdictBadge verdict={dep.activation_label} prefix="At activation" />
              )}
              {dep.current_version.hindsight_selected && <HindsightBadge />}
            </div>
            <p className="q-num text-xs text-[var(--q-text-secondary)]">
              {dep.template_label} · {humanize(dep.template)} ({humanize(dep.family)}) ·{" "}
              {humanize(dep.schedule)} · Mode: {humanize(dep.mode)} · v
              {dep.current_version.version}
              {dep.active_version ? ` (running v${dep.active_version})` : ""}
              {dep.ramp ? ` · Ramp ${fmtPct(dep.ramp.fraction, 0)} since ${dep.ramp.started_on}` : ""}
            </p>
          </div>

          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            loading={depQuery.isFetching}
            onClick={() => void depQuery.refetch()}
          >
            Refresh
          </Button>
        </div>

        {dep.paused_at && dep.stage === "paused" && (
          <InlineAlert tone="warning" title="Deployment paused">
            Paused {fmtDate(dep.paused_at)} by {humanize(dep.paused_by)}
            {dep.pause_reason ? ` — ${dep.pause_reason}` : "."}
          </InlineAlert>
        )}

        {dep.stopped_at && isStopped && (
          <InlineAlert tone="info" title="Deployment stopped">
            Stopped {fmtDate(dep.stopped_at)} ({humanize(dep.stop_mode)}). Stopped deployments
            cannot be restarted.
          </InlineAlert>
        )}
      </div>

      {/* Persistent Guided Research Lifecycle Rail */}
      <LifecycleStepper
        steps={railSteps}
        onSelect={(stepId) => setActiveStep(stepId as WorkspaceStepId)}
      />

      {/* Persistent Readiness Summary */}
      {!isStopped && (
        <div className="grid gap-3 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] p-3.5 md:grid-cols-2">
          <ReadinessList
            id="ws-ready-shadow"
            label="To start in shadow"
            blockers={shadowBlockers}
          />
          <ReadinessList
            id="ws-ready-activate"
            label="To activate on paper"
            blockers={activateBlockers}
          />
        </div>
      )}

      {/* Active Workspace Step */}
      {activeStep === "config" && template && catalog && (
        <ConfigEditorPanel
          key={dep.id}
          deployment={dep}
          template={template}
          presets={presets}
          assetClasses={catalog.asset_classes}
          onUpdated={handleDeploymentUpdated}
        />
      )}

      {activeStep === "limits" && (
        <LimitsAndRiskPanels
          key={JSON.stringify([dep.id, dep.limits, dep.risk, dep.budget])}
          deployment={dep}
          disabled={isStopped}
          onUpdated={handleDeploymentUpdated}
        />
      )}

      {activeStep === "prereg" && catalog && (
        <PreregistrationView
          key={dep.current_version.id}
          deployment={dep}
          rules={catalog.preregistration}
          disabled={isStopped}
          onUpdated={handleDeploymentUpdated}
        />
      )}

      {activeStep === "research" && (
        <div className="space-y-4">
          <Card>
            <CardHeader
              title="Backtest &amp; validation"
              description="Run a single backtest of the current pre-registered version and inspect its validation report."
              icon={<FlaskConical className="h-4 w-4" />}
              actions={
                !isStopped && (
                  <Button
                    variant="primary"
                    size="sm"
                    leftIcon={<Play className="h-3.5 w-3.5" />}
                    disabled={!hasPrereg}
                    loading={actionBusy === "backtest"}
                    onClick={() => void queueSingleBacktest()}
                  >
                    {dep.latest_backtest ? "Run backtest again" : "Run backtest"}
                  </Button>
                )
              }
            />
            <CardContent className="space-y-3">
              {!hasPrereg && !isStopped && (
                <InlineAlert tone="warning" title="Pre-registration required first">
                  Pre-register v{dep.current_version.version} before queuing a backtest.{" "}
                  <button
                    type="button"
                    onClick={() => setActiveStep("prereg")}
                    className="font-medium text-[var(--q-accent)] underline cursor-pointer"
                  >
                    Open Pre-Registration →
                  </button>
                </InlineAlert>
              )}

              {dep.latest_backtest ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <VerdictBadge verdict={dep.latest_backtest.verdict} prefix="Verdict" />
                    <Badge tone="neutral">
                      Sensitivity: {humanize(dep.latest_backtest.sensitivity_status)}
                    </Badge>
                    <Badge tone="neutral">Status: {humanize(dep.latest_backtest.status)}</Badge>
                    {dep.latest_backtest.snapshot_session_date && (
                      <span className="q-num text-xs text-[var(--q-text-muted)]">
                        Snapshot {dep.latest_backtest.snapshot_session_date}
                      </span>
                    )}
                  </div>

                  {latestMetrics && (
                    <dl className="grid grid-cols-2 gap-2.5 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-xs sm:grid-cols-4">
                      {Object.entries(latestMetrics)
                        .slice(0, 8)
                        .map(([k, v]) => (
                          <div key={k}>
                            <dt className="text-[var(--q-text-muted)]">{humanize(k)}</dt>
                            <dd className="q-num font-medium text-[var(--q-text-primary)]">
                              {typeof v === "number" ? fmtNum(v, 3) : String(v ?? "—")}
                            </dd>
                          </div>
                        ))}
                    </dl>
                  )}

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      navigate(`/validation/${encodeURIComponent(dep.latest_backtest!.id)}`)
                    }
                  >
                    Open validation report →
                  </Button>
                </div>
              ) : (
                <EmptyState
                  title="No backtest of the current version yet"
                  description="Once pre-registered, queue a single backtest to run the validation gates and sensitivity grid."
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader
              title="One-time holdout"
              description="Tests the current version once on out-of-sample holdout data. Irreversible and final."
              icon={<Lock className="h-4 w-4" />}
              actions={
                !isStopped && (
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<Lock className="h-3.5 w-3.5" />}
                    disabled={!canRunHoldout}
                    loading={actionBusy === "holdout"}
                    onClick={() =>
                      setConfirmState({
                        kind: "holdout",
                        title: `Run one-time holdout for v${dep.current_version.version}?`,
                        body: "The holdout can only be run once per version. Its result is final and cannot be repeated.",
                        confirmLabel: "Run holdout once",
                        destructive: false,
                      })
                    }
                  >
                    Run one-time holdout
                  </Button>
                )
              }
            />
            <CardContent>
              {dep.holdout ? (
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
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
                          : "Recorded"}
                    </Badge>
                    <span className="q-num text-[var(--q-text-secondary)]">
                      Window: {dep.holdout.holdout_start} → {dep.holdout.holdout_end}
                    </span>
                    <span className="q-num text-[var(--q-text-muted)]">
                      Run {fmtDate(dep.holdout.created_at)}
                    </span>
                  </div>
                  {holdoutEntries.length > 0 && (
                    <dl className="grid grid-cols-2 gap-2.5 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 sm:grid-cols-4">
                      {holdoutEntries.map((entry) => (
                        <div key={entry.key}>
                          <dt className="text-[var(--q-text-muted)]">{entry.label}</dt>
                          <dd className="q-num font-medium text-[var(--q-text-primary)]">
                            {entry.display}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              ) : (
                <EmptyState
                  title="Holdout not yet run for this version"
                  description={
                    hasCurrentBacktest
                      ? "A succeeded backtest exists for this version. Run the one-time holdout when ready."
                      : "Complete a succeeded backtest of the current version before running the one-time holdout."
                  }
                />
              )}
            </CardContent>
          </Card>

          {actionError && <InlineAlert tone="negative">{actionError}</InlineAlert>}
        </div>
      )}

      {activeStep === "lifecycle" && (
        <Card>
          <CardHeader
            title="Lifecycle &amp; activation"
            description="Shadow runs on live data without orders. Activating places simulated paper orders only and requires Step-Up re-authentication."
            icon={<CheckCircle2 className="h-4 w-4" />}
          />
          <CardContent className="space-y-4">
            {isStopped ? (
              <InlineAlert tone="info" title="Stopped permanently">
                Stopped {fmtDate(dep.stopped_at)} ({humanize(dep.stop_mode)}). A stopped deployment
                cannot be restarted.
              </InlineAlert>
            ) : isResearchOnly ? (
              <div className="space-y-3">
                {dep.stage === "paused" ? (
                  <InlineAlert tone="info" title="Owner-managed resume (ADR-037)">
                    This deployment is paused. Resuming, activating, and stopping stay with the
                    site owner.
                  </InlineAlert>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        leftIcon={<Eye className="h-4 w-4" />}
                        disabled={shadowBlockers.length > 0}
                        aria-describedby={
                          shadowBlockers.length > 0 ? "ws-ready-shadow" : undefined
                        }
                        loading={actionBusy === "shadow"}
                        onClick={() =>
                          void runLifecyclePost("shadow", "shadow", {
                            doneTitle: `${dep.name} is running in shadow`,
                          })
                        }
                      >
                        Start in shadow
                      </Button>
                    </div>
                    <InlineAlert tone="info">
                      Activating on paper, pausing, and stopping stay with the site owner.
                    </InlineAlert>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-5">
                {/* Launch actions: Shadow & Activate (both strictly gated on readiness lists per A11) */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <Button
                    variant="secondary"
                    leftIcon={<Eye className="h-4 w-4" />}
                    disabled={shadowBlockers.length > 0}
                    aria-describedby={shadowBlockers.length > 0 ? "ws-ready-shadow" : undefined}
                    loading={actionBusy === "shadow"}
                    onClick={() =>
                      void runLifecyclePost("shadow", "shadow", {
                        doneTitle: `${dep.name} is running in shadow`,
                      })
                    }
                  >
                    Start in shadow
                  </Button>

                  <Button
                    variant="primary"
                    leftIcon={<Send className="h-4 w-4" />}
                    disabled={activateBlockers.length > 0}
                    aria-describedby={
                      activateBlockers.length > 0 ? "ws-ready-activate" : undefined
                    }
                    loading={actionBusy === "activate"}
                    onClick={() =>
                      void runLifecyclePost("activate", "activate", {
                        stepUp: true,
                        doneTitle: `${dep.name} is active on paper`,
                      })
                    }
                  >
                    Activate on paper (Step-Up)
                  </Button>
                </div>

                {/* Pause (running shadow or paper only) */}
                {(dep.stage === "shadow" || dep.stage === "paper") && (
                  <div className="flex flex-wrap items-end gap-2 border-t border-[var(--q-border-subtle)] pt-4">
                    <div className="min-w-[220px] flex-1 space-y-1">
                      <label
                        htmlFor={pauseReasonId}
                        className="block text-xs font-medium text-[var(--q-text-secondary)]"
                      >
                        Pause reason (optional)
                      </label>
                      <input
                        id={pauseReasonId}
                        type="text"
                        maxLength={500}
                        value={pauseReason}
                        onChange={(e) => setPauseReason(e.target.value)}
                        placeholder="e.g. Reviewing quarterly rebalance"
                        className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
                      />
                    </div>
                    <Button
                      variant="outline"
                      leftIcon={<Pause className="h-4 w-4" />}
                      loading={actionBusy === "pause"}
                      onClick={() =>
                        setConfirmState({
                          kind: "pause",
                          title: `Pause ${dep.name}?`,
                          body: `It stops trading and keeps its positions. ${dep.stage === "paper" ? "Activate it on paper" : "Start it in shadow"} again to resume.`,
                          confirmLabel: "Pause",
                          destructive: false,
                        })
                      }
                    >
                      Pause
                    </Button>
                  </div>
                )}

                {/* Irreversible Stop controls */}
                <div className="space-y-2 border-t border-[var(--q-border-subtle)] pt-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.04em] text-[var(--q-negative)]">
                    Permanent stop controls
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="danger"
                      size="sm"
                      leftIcon={<OctagonAlert className="h-3.5 w-3.5" />}
                      loading={actionBusy === "stop_hold"}
                      onClick={() =>
                        setConfirmState({
                          kind: "stop_hold",
                          title: `Stop ${dep.name} and hold?`,
                          body: "Stops permanently and retains existing positions. This cannot be undone.",
                          confirmLabel: "Stop and hold",
                          destructive: true,
                        })
                      }
                    >
                      Stop and hold
                    </Button>

                    <Button
                      variant="danger"
                      size="sm"
                      leftIcon={<OctagonAlert className="h-3.5 w-3.5" />}
                      loading={actionBusy === "stop_liquidate"}
                      onClick={() =>
                        setConfirmState({
                          kind: "stop_liquidate",
                          title: `Stop ${dep.name} and liquidate?`,
                          body: "Stops permanently and sells positions within dollar caps. This cannot be undone.",
                          confirmLabel: "Stop and liquidate",
                          destructive: true,
                        })
                      }
                    >
                      Stop and liquidate
                    </Button>

                    <Button
                      variant="danger"
                      size="sm"
                      leftIcon={<AlertTriangle className="h-3.5 w-3.5" />}
                      loading={actionBusy === "liquidate_now"}
                      onClick={() =>
                        setConfirmState({
                          kind: "liquidate_now",
                          title: `Liquidate ${dep.name} now?`,
                          body: "Stops permanently and sells everything immediately outside dollar caps. Requires Step-Up re-authentication and cannot be undone.",
                          confirmLabel: "Liquidate now",
                          destructive: true,
                        })
                      }
                    >
                      Liquidate now (Step-Up)
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {actionError && <InlineAlert tone="negative">{actionError}</InlineAlert>}
          </CardContent>
        </Card>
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
