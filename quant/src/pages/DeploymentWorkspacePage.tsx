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
  Loader2,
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
  DeploymentPreviewOut,
  FamilyHoldoutOut,
  JobOut,
  JobsOut,
  PresetOut,
  ReadinessCode,
  SourceHoldoutOut,
  TemplateOut,
  TickerIssue,
} from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import { LimitsAndRiskPanels } from "@/components/quant/LimitsAndRiskPanels";
import { ParamsFormFields } from "@/components/quant/ParamsFormFields";
import {
  buildInitialPreregDraft,
  isPreregDraftDirty,
  PreregistrationView,
  type PreregDraftState,
} from "@/components/quant/PreregistrationView";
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
  GlossaryHint,
  HindsightBadge,
  InlineAlert,
  LifecycleStepper,
  LoadingState,
  ReadinessList,
  StageBadge,
  VerdictBadge,
  useToast,
  type LifecycleStep,
  type ReadinessActionItem,
} from "@/components/ui";
import {
  extractHoldoutSummaryMetrics,
  formatMetricValue,
  HEADLINE_METRICS,
} from "@/lib/analytics";
import { fmtDate, fmtNum, fmtPct, humanize } from "@/lib/format";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import {
  buildInitialParamValues,
  collectChangedParams,
  sameParamValue,
  validateNumberString,
} from "@/lib/params-schema";

type WorkspaceStepId = "config" | "prereg" | "research" | "limits" | "lifecycle";
const VALID_STEPS: ReadonlySet<WorkspaceStepId> = new Set([
  "config",
  "prereg",
  "research",
  "limits",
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

function formatHeadlineEntries(metrics: Record<string, unknown> | null | undefined) {
  if (!metrics) return [];
  const headlineRows = HEADLINE_METRICS.filter(
    (m) =>
      m.key in metrics &&
      metrics[m.key] !== null &&
      metrics[m.key] !== undefined &&
      typeof metrics[m.key] !== "object"
  ).map((m) => ({
    key: m.key,
    label: m.label,
    display: formatMetricValue(metrics[m.key], m.format),
  }));
  if (headlineRows.length > 0) return headlineRows.slice(0, 8);
  return Object.entries(metrics)
    .filter(
      ([, v]) =>
        v === null || typeof v === "number" || typeof v === "string" || typeof v === "boolean"
    )
    .slice(0, 8)
    .map(([k, v]) => ({
      key: k,
      label: humanize(k),
      display: typeof v === "number" ? fmtNum(v, 3) : String(v ?? "—"),
    }));
}

export function HoldoutProvenanceNotices({
  familyHoldout,
  sourceHoldout,
}: {
  familyHoldout?: FamilyHoldoutOut | null;
  sourceHoldout?: SourceHoldoutOut | null;
}) {
  if (!familyHoldout && !sourceHoldout) return null;
  return (
    <div className="space-y-2">
      {familyHoldout && (
        <InlineAlert
          tone={familyHoldout.own ? "info" : "warning"}
          title={
            familyHoldout.own
              ? "Out-of-sample holdout consumed by this version"
              : "Trial-family holdout already spent"
          }
        >
          Holdout used on {fmtDate(familyHoldout.used_at, { time: false })} by{" "}
          <Link
            to={`/deployments/${encodeURIComponent(familyHoldout.deployment_id)}`}
            className="font-medium text-[var(--q-accent)] hover:underline"
          >
            {familyHoldout.deployment_name} (v{familyHoldout.version})
          </Link>
          {familyHoldout.count > 1
            ? ` · ${familyHoldout.count} holdouts run in this family (later runs count as trials).`
            : " — the out-of-sample window is no longer unseen for this family."}
        </InlineAlert>
      )}

      {sourceHoldout && (
        <InlineAlert tone="info" title={`Source preset (${sourceHoldout.preset}) holdout note`}>
          {sourceHoldout.preset}&rsquo;s family used its holdout on{" "}
          {fmtDate(sourceHoldout.used_at, { time: false })} by{" "}
          <Link
            to={`/deployments/${encodeURIComponent(sourceHoldout.deployment_id)}`}
            className="font-medium text-[var(--q-accent)] hover:underline"
          >
            {sourceHoldout.deployment_name} (v{sourceHoldout.version})
          </Link>
          .
        </InlineAlert>
      )}
    </div>
  );
}

function ConfigEditorPanel({
  deployment,
  template,
  presets,
  assetClasses,
  onUpdated,
  onDirtyChange,
}: {
  deployment: DeploymentOut;
  template: TemplateOut;
  presets: PresetOut[];
  assetClasses: AssetClass[];
  onUpdated: (updated: DeploymentOut) => void;
  onDirtyChange?: (dirty: boolean) => void;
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
  const [preview, setPreview] = useState<DeploymentPreviewOut | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<TickerIssue[]>([]);
  const [saving, setSaving] = useState(false);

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
    setPreview(null);
  }, [
    deployment.id,
    deployment.name,
    deployment.universe_kind,
    deployment.universe_preset,
    deployment.current_version,
    template,
    presets,
  ]);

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
      universeDraft.mode === "derived" ||
      universeDraft.mode !== deployment.universe_kind ||
      (universeDraft.mode === "preset" && universeDraft.presetKey !== deployment.universe_preset) ||
      (universeDraft.mode === "custom" &&
        (universeDraft.tickersText.trim().toUpperCase().replace(/[\s,;]+/g, " ") !==
          storedTickers ||
          !sameRecords(universeDraft.assetClasses, storedOverrides)));

    const createsNewVersion = paramsChanged || universeChanged || trialsChanged;
    const hasAnyChange = nameChanged || createsNewVersion;
    return {
      changed,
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

  useEffect(() => {
    onDirtyChange?.(draftPreview.hasAnyChange);
  }, [draftPreview.hasAnyChange, onDirtyChange]);

  // Preview duplicate configurations when parameter/preset edits would mint v+1 (R10).
  useEffect(() => {
    if (isStopped || !draftPreview.createsNewVersion) {
      setPreview(null);
      return;
    }
    if (universeDraft.mode === "custom" && !universeDraft.validation?.valid) {
      setPreview(null);
      return;
    }
    const previewUniverse =
      universeDraft.mode === "preset" && universeDraft.presetKey
        ? { kind: "preset" as const, preset: universeDraft.presetKey }
        : universeDraft.mode === "derived" &&
            universeDraft.presetKey &&
            universeDraft.derivedDrop.length > 0
          ? {
              kind: "derived" as const,
              preset: universeDraft.presetKey,
              drop: universeDraft.derivedDrop,
            }
          : universeDraft.mode === "custom" && universeDraft.validation?.valid
            ? {
                kind: "custom" as const,
                tickers: universeDraft.validation.tickers,
                asset_classes: universeDraft.assetClasses,
              }
            : null;
    if (!previewUniverse) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const trialsParsed = Number(offlineTrialsText.trim());
      const res = await quantSend<DeploymentPreviewOut>("/deployments/preview", {
        method: "POST",
        json: {
          name: name.trim() || deployment.name,
          template: template.key,
          params: draftPreview.changed,
          universe: previewUniverse,
          offline_trials: Number.isInteger(trialsParsed) ? trialsParsed : ver.offline_trials,
        },
      });
      if (!cancelled && res.ok && res.data) {
        setPreview(res.data);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    deployment.name,
    draftPreview.changed,
    draftPreview.createsNewVersion,
    isStopped,
    name,
    offlineTrialsText,
    template.key,
    universeDraft,
    ver.offline_trials,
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
    onDirtyChange?.(false);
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

  const provenance = ver.universe_provenance;
  const provPreset =
    provenance && typeof provenance.preset === "string" ? provenance.preset : null;
  const provDropped =
    provenance && Array.isArray(provenance.dropped)
      ? (provenance.dropped as Array<{ ticker?: string; rule?: string; code?: string }>)
      : [];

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
                  : provPreset
                    ? `Derived from ${provPreset} (${ver.tickers.length} tickers)`
                    : `Custom (${ver.tickers.length} tickers)`}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--q-text-muted)]">Offline trials</dt>
              <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">
                {fmtNum(ver.offline_trials, 0)}
              </dd>
            </div>
          </dl>

          {provPreset && (
            <div className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-2.5">
              <p className="font-medium text-[var(--q-text-primary)]">
                Derived universe provenance (preset {provPreset})
              </p>
              {provDropped.length > 0 && (
                <p className="mt-0.5 text-[11px] text-[var(--q-text-secondary)]">
                  Rule-dropped symbols:{" "}
                  <span className="q-num">
                    {provDropped
                      .map((d) =>
                        d.ticker ? `${d.ticker} (${humanize(d.rule ?? d.code)})` : null
                      )
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </p>
              )}
            </div>
          )}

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
              <div className="flex items-center gap-1.5">
                <label
                  htmlFor={`${idPrefix}-offline-trials`}
                  className="block text-xs font-medium text-[var(--q-text-secondary)]"
                >
                  Offline trials (Deflated Sharpe)
                </label>
                <GlossaryHint term="offline trials" definition={QUANT_GLOSSARY.offline_trials} />
              </div>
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

          {preview && preview.duplicates.length > 0 && !isStopped && (
            <InlineAlert tone="warning" title="Duplicate configuration detected">
              Hash <span className="q-num font-medium">{preview.config_hash.slice(0, 12)}</span>{" "}
              already exists on{" "}
              {preview.duplicates.map((d) => `${d.name} (v${d.version})`).join(", ")}.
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
  const { jobs, trackJob } = useJobTracker();
  const { notify } = useToast();
  const pauseReasonId = useId();
  const overrideReasonId = useId();

  const rawStep = searchParams.get("step") as WorkspaceStepId | null;
  const activeStep: WorkspaceStepId =
    rawStep && VALID_STEPS.has(rawStep) ? rawStep : "config";

  const setActiveStep = (next: WorkspaceStepId) => {
    setSearchParams({ step: next }, { replace: true });
  };

  const [configDirty, setConfigDirty] = useState(false);
  const [limitsDirty, setLimitsDirty] = useState(false);
  const [pendingStep, setPendingStep] = useState<WorkspaceStepId | null>(null);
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

  const requestStepChange = (next: WorkspaceStepId) => {
    if (next === activeStep) return;
    if ((activeStep === "config" && configDirty) || (activeStep === "limits" && limitsDirty)) {
      setPendingStep(next);
      return;
    }
    setActiveStep(next);
  };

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

  const handleDeploymentUpdated = (updated: DeploymentOut) => {
    setConfigDirty(false);
    setLimitsDirty(false);
    if (updated.current_version.preregistration) {
      setPreregDraft(null);
    }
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
  const canHoldPositions =
    dep.stage === "paper" || dep.stage === "paused" || dep.active_version !== null;

  const hasPrereg = Boolean(dep.current_version.preregistration);
  const hasCurrentBacktest = Boolean(
    dep.latest_backtest &&
      dep.latest_backtest.status === "succeeded" &&
      dep.latest_backtest.deployment_version_id === dep.current_version.id
  );
  const canRunHoldout = !isStopped && !dep.holdout && hasCurrentBacktest;

  const preregDirty =
    !hasPrereg && catalog ? isPreregDraftDirty(preregDraft, catalog.preregistration) : false;

  const activeDeploymentJobs = jobs.filter(
    (j) =>
      j.deploymentId === dep.id &&
      (j.status === "queued" || j.status === "running")
  );

  const mapReadinessItem = (code: ReadinessCode): ReadinessActionItem => {
    const message = READINESS_MESSAGES[code] || humanize(code);
    switch (code) {
      case "preregistration_missing":
        return {
          key: code,
          message,
          actionLabel: "Pre-register",
          onAction: () => requestStepChange("prereg"),
        };
      case "backtest_missing":
      case "validation_pending":
        return {
          key: code,
          message,
          actionLabel: "Backtest",
          onAction: () => requestStepChange("research"),
        };
      case "limits_missing":
      case "capital_unavailable":
        return {
          key: code,
          message,
          actionLabel: "Limits",
          onAction: () => requestStepChange("limits"),
        };
      case "global_limits_missing":
      case "max_active_deployments":
        return {
          key: code,
          message,
          actionLabel: "Risk & Limits",
          onAction: () => navigate("/risk"),
        };
      case "kill_switch_engaged":
        return {
          key: code,
          message,
          actionLabel: "Overview",
          onAction: () => navigate("/"),
        };
      default:
        return { key: code, message };
    }
  };

  const shadowItems = dep.readiness.shadow.map(mapReadinessItem);
  const activateItems = dep.readiness.activate.map(mapReadinessItem);
  const shadowBlockers = shadowItems.map((i) => i.message);
  const activateBlockers = activateItems.map((i) => i.message);

  // Guided Research-First Lifecycle Rail (R9):
  // Configuration -> Pre-Registration -> Backtest & Holdout -> Limits & Risk -> Lifecycle & Activation
  const railSteps: LifecycleStep[] = [
    {
      id: "config",
      label: `Configuration (v${dep.current_version.version})`,
      status: activeStep === "config" ? "current" : "done",
      detail: configDirty ? "Unsaved" : undefined,
    },
    {
      id: "prereg",
      label: "Pre-Registration",
      status: activeStep === "prereg" ? "current" : hasPrereg ? "done" : "pending",
      detail: preregDirty ? "Draft" : undefined,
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
      detail: activeDeploymentJobs.length > 0 ? "Running" : undefined,
    },
    {
      id: "limits",
      label: "Limits & Risk",
      status: activeStep === "limits" ? "current" : dep.limits ? "done" : "pending",
      detail: limitsDirty ? "Unsaved" : undefined,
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
      trackJob({
        id: job.id,
        kind: job.kind,
        deploymentId: dep.id,
        status: job.status,
        progress: job.progress,
        label: `Backtest · ${dep.name}`,
      });
    }
    notify({
      title: "Backtest queued",
      description: "Tracking progress here and in the topbar Jobs monitor.",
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
    setOverrideReason("");
    notify({ title: options.doneTitle, tone: "positive" });
  };

  const needsOverrideReason = Boolean(
    dep.activation_override_required || dep.latest_backtest?.verdict === "rejected"
  );

  const handleActivateClick = async () => {
    if (needsOverrideReason) {
      const trimmed = overrideReason.trim();
      if (trimmed.length < 20 || trimmed.length > 500) {
        setActionError(
          "Write a 20 to 500 character override reason to activate a rejected backtest."
        );
        return;
      }
      await runLifecyclePost("activate", "activate", {
        json: { override_reason: trimmed },
        stepUp: true,
        doneTitle: `${dep.name} is active on paper`,
      });
      return;
    }
    await runLifecyclePost("activate", "activate", {
      stepUp: true,
      doneTitle: `${dep.name} is active on paper`,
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
        kind: res.data.kind,
        deploymentId: dep.id,
        status: res.data.status,
        progress: res.data.progress,
        label: `Holdout · ${dep.name}`,
      });
      notify({
        title: "One-time holdout queued",
        description: "Tracking progress here and in the topbar Jobs monitor.",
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

  const backtestEntries = formatHeadlineEntries(dep.latest_backtest?.metrics);
  const holdoutSummary = extractHoldoutSummaryMetrics(dep.holdout?.metrics);
  const holdoutEntries = formatHeadlineEntries(holdoutSummary);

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
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="q-num text-xs text-[var(--q-text-secondary)]">
                {dep.template_label} · {humanize(dep.template)} ({humanize(dep.family)}) ·{" "}
                {humanize(dep.schedule)} · Mode: {humanize(dep.mode)} · v
                {dep.current_version.version}
                {dep.active_version ? ` (running v${dep.active_version})` : ""}
                {dep.ramp
                  ? ` · Ramp ${fmtPct(dep.ramp.fraction, 0)} since ${dep.ramp.started_on}`
                  : ""}
              </p>
              {dep.ramp && <GlossaryHint term="paper sizing ramp" definition={QUANT_GLOSSARY.ramp} />}
            </div>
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

        {dep.activation_reason && (
          <InlineAlert tone="warning" title="Activated with rejected-verdict override">
            At activation: Rejected — override reason: {dep.activation_reason}
          </InlineAlert>
        )}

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
        onSelect={(stepId) => requestStepChange(stepId as WorkspaceStepId)}
      />

      {/* Persistent Actionable Readiness Summary (R9) */}
      {!isStopped && (
        <div className="grid gap-3 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] p-3.5 md:grid-cols-2">
          <ReadinessList
            id="ws-ready-shadow"
            label="To start in shadow"
            blockers={shadowBlockers}
            items={shadowItems}
          />
          <ReadinessList
            id="ws-ready-activate"
            label="To activate on paper"
            blockers={activateBlockers}
            items={activateItems}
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
          onDirtyChange={setConfigDirty}
        />
      )}

      {activeStep === "prereg" && catalog && (
        <PreregistrationView
          key={dep.current_version.id}
          deployment={dep}
          rules={catalog.preregistration}
          disabled={isStopped}
          draft={preregDraft ?? buildInitialPreregDraft(catalog.preregistration)}
          onDraftChange={setPreregDraft}
          onUpdated={handleDeploymentUpdated}
        />
      )}

      {activeStep === "research" && (
        <div className="space-y-4">
          <HoldoutProvenanceNotices
            familyHoldout={dep.family_holdout}
            sourceHoldout={dep.source_holdout}
          />

          {activeDeploymentJobs.length > 0 && (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--q-radius-md)] border border-[var(--q-info-border)] bg-[var(--q-info-soft)] px-4 py-3 text-xs text-[var(--q-text-primary)]"
            >
              <span className="inline-flex items-center gap-2 font-medium">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--q-info)]" aria-hidden="true" />
                {activeDeploymentJobs
                  .map(
                    (j) =>
                      `${j.label} (${humanize(j.status)}${typeof j.progress === "number" ? ` · ${Math.round(j.progress * 100)}%` : ""})`
                  )
                  .join(" · ")}
              </span>
              <span className="text-[11px] text-[var(--q-text-secondary)]">
                Auto-refreshing upon completion
              </span>
            </div>
          )}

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
                    <VerdictBadge
                      verdict={dep.latest_backtest.verdict}
                      verdictState={dep.latest_backtest.verdict_state}
                      verdictNote={dep.latest_backtest.verdict_note}
                      prefix="Verdict"
                    />
                    <Badge
                      tone={
                        dep.latest_backtest.sensitivity_status === "failed"
                          ? "negative"
                          : "neutral"
                      }
                    >
                      Sensitivity: {humanize(dep.latest_backtest.sensitivity_status)}
                    </Badge>
                    <Badge tone="neutral">Status: {humanize(dep.latest_backtest.status)}</Badge>
                    {dep.latest_backtest.snapshot_session_date && (
                      <span className="q-num text-xs text-[var(--q-text-muted)]">
                        Snapshot {dep.latest_backtest.snapshot_session_date}
                      </span>
                    )}
                  </div>

                  {dep.latest_backtest.verdict_note && (
                    <p className="text-xs text-[var(--q-text-secondary)]">
                      {dep.latest_backtest.verdict_note}
                    </p>
                  )}

                  {backtestEntries.length > 0 && (
                    <dl className="grid grid-cols-2 gap-2.5 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-xs sm:grid-cols-4">
                      {backtestEntries.map((entry) => (
                        <div key={entry.key}>
                          <dt className="text-[var(--q-text-muted)]">{entry.label}</dt>
                          <dd className="q-num font-medium text-[var(--q-text-primary)]">
                            {entry.display}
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

      {activeStep === "limits" && (
        <LimitsAndRiskPanels
          key={JSON.stringify([dep.id, dep.limits, dep.risk, dep.budget])}
          deployment={dep}
          disabled={isStopped}
          onUpdated={handleDeploymentUpdated}
          onDirtyChange={setLimitsDirty}
        />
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
                {/* Rejected-verdict Override Reason Input (R12, admin-only) */}
                {needsOverrideReason && activateBlockers.length === 0 && (
                  <div className="space-y-2 rounded-[var(--q-radius-md)] border border-[var(--q-warning-border)] bg-[var(--q-warning-soft)] p-3.5">
                    <label
                      htmlFor={overrideReasonId}
                      className="block text-xs font-semibold text-[var(--q-text-primary)]"
                    >
                      Rejected backtest override rationale (required, 20–500 chars)
                    </label>
                    <p className="text-xs text-[var(--q-text-secondary)]">
                      The latest backtest verdict is Rejected. Activating on paper requires a
                      written justification recorded permanently in the audit log.
                    </p>
                    <textarea
                      id={overrideReasonId}
                      rows={2}
                      minLength={20}
                      maxLength={500}
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="Explain why this rejected version is safe to run on simulated paper…"
                      className="w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-3 py-2 text-xs text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
                    />
                    <p className="q-num text-[11px] text-[var(--q-text-muted)]">
                      {overrideReason.trim().length} / 500 chars (minimum 20)
                    </p>
                  </div>
                )}

                {/* Launch actions: Shadow & Activate */}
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
                    onClick={() => void handleActivateClick()}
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

                {/* Contextual Permanent Stop Controls (R9: liquidation hidden on zero-position drafts) */}
                {canHoldPositions ? (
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
                ) : (
                  <details className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-xs">
                    <summary className="cursor-pointer font-medium text-[var(--q-text-secondary)]">
                      Archive / permanently stop this {dep.stage} deployment
                    </summary>
                    <p className="mt-1.5 text-[var(--q-text-muted)]">
                      This deployment holds no paper positions, so liquidation modes do not apply.
                      Stopping is permanent and cannot be undone.
                    </p>
                    <div className="mt-2.5">
                      <Button
                        variant="danger"
                        size="sm"
                        leftIcon={<OctagonAlert className="h-3.5 w-3.5" />}
                        loading={actionBusy === "stop_hold"}
                        onClick={() =>
                          setConfirmState({
                            kind: "stop_hold",
                            title: `Permanently stop ${dep.name}?`,
                            body: "Marks this deployment stopped permanently. This cannot be undone.",
                            confirmLabel: "Stop permanently",
                            destructive: true,
                          })
                        }
                      >
                        Stop permanently
                      </Button>
                    </div>
                  </details>
                )}
              </div>
            )}

            {actionError && <InlineAlert tone="negative">{actionError}</InlineAlert>}
          </CardContent>
        </Card>
      )}

      {pendingStep && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingStep(null);
          }}
          title="Discard unsaved edits?"
          body="Switching steps will discard your unsaved changes on this form."
          confirmLabel="Discard & switch"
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
