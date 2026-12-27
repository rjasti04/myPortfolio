import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Circle,
  CircleDot,
  Compass,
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
  buildReturnHref,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  derivePipelineFromDeployment,
  EmptyState,
  ErrorState,
  GlossaryHint,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  ReadinessList,
  StageBadge,
  VerdictBadge,
  WaypointRail,
  useToast,
  type LaunchpadStepId,
  type ReadinessActionItem,
  type WaypointState,
} from "@/components/ui";
import {
  extractHoldoutSummaryMetrics,
  formatMetricValue,
  getValidationPollInterval,
  HEADLINE_METRICS,
  isBacktestUnsettled,
} from "@/lib/analytics";
import { cn } from "@/lib/cn";
import { fmtDate, fmtNum, fmtPct, humanize } from "@/lib/format";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import {
  buildInitialParamValues,
  collectChangedParams,
  sameParamValue,
  validateNumberString,
} from "@/lib/params-schema";

type WorkspaceStepId = LaunchpadStepId;
const VALID_STEPS: ReadonlySet<WorkspaceStepId> = new Set(["config", "prereg", "research", "limits", "lifecycle"]);

const ACCOUNT_WIDE_CODES: ReadonlySet<ReadinessCode> = new Set([
  "global_limits_missing",
  "max_active_deployments",
  "kill_switch_engaged",
  "paper_trading_disabled",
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
      m.key in metrics && metrics[m.key] !== null && metrics[m.key] !== undefined && typeof metrics[m.key] !== "object",
  ).map((m) => ({
    key: m.key,
    label: m.label,
    display: formatMetricValue(metrics[m.key], m.format),
  }));
  if (headlineRows.length > 0) return headlineRows.slice(0, 8);
  return Object.entries(metrics)
    .filter(([, v]) => v === null || typeof v === "number" || typeof v === "string" || typeof v === "boolean")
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
            familyHoldout.own ? "Out-of-sample holdout consumed by this version" : "Trial-family holdout already spent"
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
          {sourceHoldout.preset}&rsquo;s family used its holdout on {fmtDate(sourceHoldout.used_at, { time: false })} by{" "}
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
    buildInitialParamValues(template, ver.params),
  );
  const [universeDraft, setUniverseDraft] = useState<UniverseDraftState>(() =>
    buildInitialUniverseDraft(template, presets, {
      kind: deployment.universe_kind,
      preset: deployment.universe_preset,
      tickers: ver.tickers,
      assetClasses: extractAssetClassOverrides(ver.universe),
    }),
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
      }),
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
    const trialsChanged = Number.isInteger(trialsParsed) && trialsParsed !== ver.offline_trials;

    const { changed } = collectChangedParams(template, paramValues);
    const paramsChanged = !sameRecords(changed, currentChangedFromDefaults);

    const storedTickers = ver.tickers.join(" ");
    const storedOverrides = extractAssetClassOverrides(ver.universe);
    const universeChanged =
      universeDraft.mode === "derived" ||
      universeDraft.mode !== deployment.universe_kind ||
      (universeDraft.mode === "preset" && universeDraft.presetKey !== deployment.universe_preset) ||
      (universeDraft.mode === "custom" &&
        (universeDraft.tickersText
          .trim()
          .toUpperCase()
          .replace(/[\s,;]+/g, " ") !== storedTickers ||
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
        : universeDraft.mode === "derived" && universeDraft.presetKey && universeDraft.derivedDrop.length > 0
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
    const res = await quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(deployment.id)}`, {
      method: "PATCH",
      json: patch,
    });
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
  const provPreset = provenance && typeof provenance.preset === "string" ? provenance.preset : null;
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
          meta={deployment.active_version ? `Running v${deployment.active_version}` : "Not running"}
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
                {ver.enabled_optional_rules.length > 0 ? ver.enabled_optional_rules.join(", ") : "None"}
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
              <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">{fmtNum(ver.offline_trials, 0)}</dd>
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
                      .map((d) => (d.ticker ? `${d.ticker} (${humanize(d.rule ?? d.code)})` : null))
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
              <p className="q-num mt-0.5 break-words text-[var(--q-text-primary)]">{ver.tickers.join(" ")}</p>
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
            onChange={(key, value) => setParamValues((prev) => ({ ...prev, [key]: value }))}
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
                draftPreview.createsNewVersion ? `Will create version v${ver.version + 1}` : "In-place rename only"
              }
            >
              {draftPreview.createsNewVersion
                ? "Parameter, universe, or offline-trial edits write a new version. Pre-registration, backtest, and holdout will need to run for the new version."
                : "Renaming keeps the current version, pre-registration, backtest, and holdout intact."}
            </InlineAlert>
          )}

          {preview && preview.duplicates.length > 0 && !isStopped && (
            <InlineAlert tone="warning" title="Duplicate configuration detected">
              Hash <span className="q-num font-medium">{preview.config_hash.slice(0, 12)}</span> already exists on{" "}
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
                {draftPreview.createsNewVersion ? `Save as v${ver.version + 1}` : "Save changes"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

interface LaunchpadStageMeta {
  id: WorkspaceStepId;
  code: "DEF" | "PRG" | "TST" | "CAP" | "RUN";
  label: string;
  requirement: string;
  shortDesc: string;
  whatItMeans: string;
  whatNext: string;
  state: WaypointState;
  detail?: string;
}

function LaunchpadStageIcon({ state }: { state: WaypointState }) {
  if (state === "done")
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--q-positive)]" aria-hidden="true" />;
  if (state === "current") return <CircleDot className="h-4 w-4 shrink-0 text-[var(--q-warning)]" aria-hidden="true" />;
  if (state === "blocked") {
    return <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--q-negative)]" aria-hidden="true" />;
  }
  return <Circle className="h-4 w-4 shrink-0 text-[var(--q-text-muted)]" aria-hidden="true" />;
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
  const explicitStep: WorkspaceStepId | null = rawStep && VALID_STEPS.has(rawStep) ? rawStep : null;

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
          message={depQuery.error instanceof Error ? depQuery.error.message : "Could not load deployment."}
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

  const guidance = derivePipelineFromDeployment(dep, { isResearchOnly });
  const activeStep: WorkspaceStepId = explicitStep ?? guidance.recommendedStep;

  const requestStepChange = (next: WorkspaceStepId) => {
    if (next === activeStep) return;
    if ((activeStep === "config" && configDirty) || (activeStep === "limits" && limitsDirty)) {
      setPendingStep(next);
      return;
    }
    setActiveStep(next);
  };

  const returnPath = `/deployments/${dep.id}?step=${activeStep}`;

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
          onAction: () => navigate(buildReturnHref("/risk", returnPath, dep.name)),
        };
      case "kill_switch_engaged":
        return {
          key: code,
          message,
          actionLabel: "Overview",
          onAction: () => navigate(buildReturnHref("/", returnPath, dep.name)),
        };
      default:
        return { key: code, message };
    }
  };

  const shadowCodes = dep.readiness.shadow;
  const activateCodes = dep.readiness.activate;
  const shadowItems = shadowCodes.map(mapReadinessItem);
  const activateItems = activateCodes.map(mapReadinessItem);
  const shadowBlockers = shadowItems.map((i) => i.message);
  const activateBlockers = activateItems.map((i) => i.message);

  const strategyActivateItems = activateCodes.filter((c) => !ACCOUNT_WIDE_CODES.has(c)).map(mapReadinessItem);
  const accountActivateItems = activateCodes.filter((c) => ACCOUNT_WIDE_CODES.has(c)).map(mapReadinessItem);

  const isRunningCurrentPaper = dep.stage === "paper" && dep.active_version === dep.current_version.version;
  const isRunningCurrentShadow = dep.stage === "shadow" && dep.active_version === dep.current_version.version;

  const wpById = new Map(guidance.waypoints.map((w) => [w.id, w.state]));

  const stages: LaunchpadStageMeta[] = [
    {
      id: "config",
      code: "DEF",
      label: `Configuration (v${dep.current_version.version})`,
      requirement: "Required",
      shortDesc: "Template, parameters & universe",
      whatItMeans:
        "Defines what this strategy trades and its parameters. Renaming updates in place; changing parameters or universe mints a new immutable version and resets pre-registration.",
      whatNext: hasPrereg
        ? `v${dep.current_version.version} is configured and pre-registered. Review backtest results or tune parameters to mint v${dep.current_version.version + 1}.`
        : `Once v${dep.current_version.version} looks right, continue to Pre-Registration to lock your hypothesis.`,
      state: wpById.get("config") ?? "done",
      detail: configDirty ? "Unsaved" : undefined,
    },
    {
      id: "prereg",
      code: "PRG",
      label: "Pre-Registration",
      requirement: "Required before backtest",
      shortDesc: "Write-once hypothesis & drawdown gate",
      whatItMeans:
        "Commits your hypothesis, tracked diagnostic metrics, and max drawdown limit before running a backtest so you cannot move the goalposts after seeing results. Write-once per version.",
      whatNext: hasPrereg
        ? `Pre-registration is locked for v${dep.current_version.version}. Continue to Backtest & Holdout.`
        : "Locking pre-registration immediately unlocks backtesting for this version.",
      state: wpById.get("prereg") ?? "pending",
      detail: preregDirty ? "Draft" : undefined,
    },
    {
      id: "research",
      code: "TST",
      label: "Backtest & Holdout",
      requirement: "Required · Holdout optional",
      shortDesc: "Simulation, sensitivity grid & 1× holdout",
      whatItMeans:
        "Runs a point-in-time single backtest plus a parameter sensitivity grid to earn a validation verdict. Optional: spend the irreversible one-time holdout on unseen out-of-sample data.",
      whatNext: hasCurrentBacktest
        ? isResearchOnly
          ? "Backtest completed. Open the full Validation tearsheet or proceed to start in Shadow."
          : "Inspect the full Validation tearsheet, optionally run the one-time holdout, or continue to Limits & Risk."
        : "Queue a single backtest below to run validation gates and generate a verdict.",
      state: wpById.get("research") ?? "pending",
      detail: activeDeploymentJobs.length > 0 || shouldPollLatestBt ? "Running" : undefined,
    },
    {
      id: "limits",
      code: "CAP",
      label: "Limits & Risk",
      requirement: isResearchOnly ? "Owner-managed" : "Required for paper",
      shortDesc: "Dollar caps, stop-losses & vol budget",
      whatItMeans:
        "Sets how much simulated paper capital this strategy may allocate and its per-order, daily, and position caps. Required before activating on paper; optional if you only run in Shadow.",
      whatNext: isResearchOnly
        ? "Dollar limits and risk thresholds are read-only in research mode (ADR-037)."
        : dep.limits
          ? "Dollar limits are saved. Continue to Lifecycle & Activation to launch in Shadow or Paper."
          : "Save dollar limits above $0 (and ensure account-wide limits exist on Risk & Limits) to unlock Paper activation.",
      state: wpById.get("limits") ?? "pending",
      detail: limitsDirty ? "Unsaved" : undefined,
    },
    {
      id: "lifecycle",
      code: "RUN",
      label: "Lifecycle & Activation",
      requirement: "Shadow or Paper",
      shortDesc: "Shadow dry-run, paper ramp & controls",
      whatItMeans:
        "Shadow tracks live signals with zero broker orders. Paper submits simulated Alpaca paper orders starting at a 25% sizing ramp and requires Step-Up re-authentication.",
      whatNext: isRunningCurrentPaper
        ? `v${dep.current_version.version} is active on simulated paper. Use Pause or Stop controls below if intervention is needed.`
        : "Start in Shadow anytime after a succeeded backtest, or Activate on paper once all blockers clear.",
      state: wpById.get("lifecycle") ?? "pending",
    },
  ];

  const activeStageMeta = stages.find((s) => s.id === activeStep) ?? stages[0]!;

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
      setActionError(res.message || "Action refused.");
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
        setActionError("Write a 20 to 500 character override reason to activate a rejected backtest.");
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
      const res = await quantSend<JobOut>(`/backtests/${encodeURIComponent(dep.latest_backtest.id)}/holdout`, {
        method: "POST",
      });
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
  const sensProgress = liveRunQuery.data?.sensitivity as { done?: number; total?: number } | null | undefined;

  return (
    <div className="space-y-5">
      {/* Breadcrumb & Launchpad Header */}
      <div className="space-y-3">
        <Link
          to="/deployments"
          className="inline-flex items-center gap-1.5 text-xs text-[var(--q-accent)] hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          All deployments
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-4 rounded-[var(--q-radius-lg)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="q-display text-2xl font-bold text-[var(--q-text-primary)]">{dep.name}</h1>
              <StageBadge stage={dep.stage} />
              {dep.activation_label && <VerdictBadge verdict={dep.activation_label} prefix="At activation" />}
              {dep.current_version.hindsight_selected && <HindsightBadge />}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="q-num text-xs text-[var(--q-text-secondary)]">
                {dep.template_label} · {humanize(dep.template)} ({humanize(dep.family)}) · {humanize(dep.schedule)} ·
                Mode: {humanize(dep.mode)} · v{dep.current_version.version}
                {dep.active_version ? ` (running v${dep.active_version})` : ""}
                {dep.ramp ? ` · Ramp ${fmtPct(dep.ramp.fraction, 0)} since ${dep.ramp.started_on}` : ""}
              </p>
              {dep.ramp && <GlossaryHint term="paper sizing ramp" definition={QUANT_GLOSSARY.ramp} />}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2">
              <WaypointRail waypoints={guidance.waypoints} />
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
            Stopped {fmtDate(dep.stopped_at)} ({humanize(dep.stop_mode)}). Stopped deployments cannot be restarted.
          </InlineAlert>
        )}
      </div>

      {/* Split Launchpad Dossier: Left Checklist & Contextual Blockers | Right Active Step */}
      <div className="grid items-start gap-5 lg:grid-cols-[310px_minmax(0,1fr)]">
        {/* Left Launchpad Column */}
        <aside className="space-y-4 lg:sticky lg:top-28">
          <div className="rounded-[var(--q-radius-lg)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-3">
            <div className="mb-2.5 flex items-center justify-between border-b border-[var(--q-border-subtle)] pb-2">
              <span className="q-display flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-[var(--q-text-primary)]">
                <Compass className="h-3.5 w-3.5 text-[var(--q-accent)]" aria-hidden="true" />
                Launchpad checklist
              </span>
              <span className="q-num text-[11px] text-[var(--q-text-muted)]">v{dep.current_version.version}</span>
            </div>

            <nav aria-label="Research lifecycle">
              <ol className="space-y-1.5">
                {stages.map((stage, idx) => {
                  const isCurrent = stage.id === activeStep;
                  return (
                    <li key={stage.id}>
                      <button
                        type="button"
                        onClick={() => requestStepChange(stage.id)}
                        aria-current={isCurrent ? "step" : undefined}
                        className={cn(
                          "flex w-full items-start gap-2.5 rounded-[var(--q-radius-sm)] border px-2.5 py-2 text-left transition-colors cursor-pointer",
                          isCurrent
                            ? "border-[var(--q-accent-signal)] bg-[var(--q-accent-soft)]"
                            : "border-transparent bg-transparent hover:border-[var(--q-border-default)] hover:bg-[var(--q-bg-inset)]",
                        )}
                      >
                        <span className="mt-0.5">
                          <LaunchpadStageIcon state={stage.state} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="text-xs font-semibold text-[var(--q-text-primary)]">{stage.label}</span>
                            {stage.detail && (
                              <span className="q-num rounded bg-[var(--q-warning-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--q-warning)]">
                                {stage.detail}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-[var(--q-text-muted)]">
                            <span className="q-num font-medium">{idx + 1}.</span> {stage.shortDesc}
                          </p>
                          <span className="mt-1 inline-block text-[10px] font-medium uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                            {stage.requirement}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>
          </div>

          {/* Contextual Readiness & Next-Step Panel */}
          {!isStopped && (
            <div className="space-y-3 rounded-[var(--q-radius-lg)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-3.5">
              <div className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-2.5 text-xs">
                <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--q-warning)]">
                  Next step
                </p>
                <p className="mt-0.5 font-medium text-[var(--q-text-primary)]">{guidance.nextAction}</p>
              </div>

              {isResearchOnly ? (
                <div className="space-y-2.5">
                  <ReadinessList
                    id="ws-ready-shadow"
                    label="To start in shadow"
                    blockers={shadowBlockers}
                    items={shadowItems}
                  />
                  <p className="border-t border-[var(--q-border-subtle)] pt-2 text-[11px] text-[var(--q-text-muted)]">
                    Paper capital caps and activation belong to the site owner (ADR-037).
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <ReadinessList
                    id="ws-ready-shadow"
                    label="To start in shadow (optional dry-run)"
                    blockers={shadowBlockers}
                    items={shadowItems}
                  />
                  <div className="border-t border-[var(--q-border-subtle)] pt-3">
                    {isRunningCurrentPaper ? (
                      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--q-positive)]">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Active on paper (v{dep.current_version.version})</span>
                      </div>
                    ) : activateItems.length === 0 ? (
                      <ReadinessList id="ws-ready-activate" label="To activate on paper" blockers={[]} items={[]} />
                    ) : (
                      <div id="ws-ready-activate" className="space-y-2.5">
                        <p className="text-xs font-medium text-[var(--q-text-secondary)]">To activate on paper</p>
                        {strategyActivateItems.length > 0 && (
                          <div className="space-y-1">
                            <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--q-text-muted)]">
                              On this strategy
                            </p>
                            <ReadinessList
                              label=""
                              blockers={strategyActivateItems.map((i) => i.message)}
                              items={strategyActivateItems}
                            />
                          </div>
                        )}
                        {accountActivateItems.length > 0 && (
                          <div className="space-y-1">
                            <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--q-text-muted)]">
                              Account-wide
                            </p>
                            <ReadinessList
                              label=""
                              blockers={accountActivateItems.map((i) => i.message)}
                              items={accountActivateItems}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>

        {/* Right Active Stage Pane */}
        <div className="min-w-0 space-y-4">
          {/* Plain-English Stage Guide */}
          <div className="rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-4 py-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="q-display text-sm font-semibold text-[var(--q-text-primary)]">{activeStageMeta.label}</p>
              <Badge tone="neutral">{activeStageMeta.requirement}</Badge>
            </div>
            <p className="mt-1 text-[var(--q-text-secondary)]">{activeStageMeta.whatItMeans}</p>
            <p className="mt-1 text-[11px] text-[var(--q-accent)]">{activeStageMeta.whatNext}</p>
          </div>

          {activeStep === "config" && template && catalog && (
            <div className="space-y-4">
              <ConfigEditorPanel
                key={dep.id}
                deployment={dep}
                template={template}
                presets={presets}
                assetClasses={catalog.asset_classes}
                onUpdated={handleDeploymentUpdated}
                onDirtyChange={setConfigDirty}
              />
              {!isStopped && (
                <div className="flex justify-end">
                  <Button variant="outline" size="sm" onClick={() => requestStepChange("prereg")}>
                    <span>Next step: Lock hypothesis</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {activeStep === "prereg" && catalog && (
            <div className="space-y-4">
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
                <div className="flex justify-end">
                  <Button variant="primary" size="sm" onClick={() => requestStepChange("research")}>
                    <span>Next step: Run backtest</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {activeStep === "research" && (
            <div className="space-y-4">
              <HoldoutProvenanceNotices familyHoldout={dep.family_holdout} sourceHoldout={dep.source_holdout} />

              {(activeDeploymentJobs.length > 0 || shouldPollLatestBt) && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--q-radius-md)] border border-[var(--q-info-border)] bg-[var(--q-info-soft)] px-4 py-3 text-xs text-[var(--q-text-primary)]"
                >
                  <span className="inline-flex items-center gap-2 font-medium">
                    {!(liveRunQuery.isError && activeDeploymentJobs.length === 0) && (
                      <Loader2 className="h-4 w-4 animate-spin text-[var(--q-info)]" aria-hidden="true" />
                    )}
                    {activeDeploymentJobs.length > 0
                      ? activeDeploymentJobs
                          .map(
                            (j) =>
                              `${j.label} (${humanize(j.status)}${typeof j.progress === "number" ? ` · ${Math.round(j.progress * 100)}%` : ""})`,
                          )
                          .join(" · ")
                      : liveRunQuery.isError
                        ? "Live status polling paused due to a network error."
                        : typeof sensProgress?.done === "number" && typeof sensProgress?.total === "number"
                          ? `Sensitivity grid running: ${sensProgress.done} of ${sensProgress.total} configurations complete.`
                          : "Backtest / sensitivity grid in progress — refreshing automatically…"}
                  </span>
                  {liveRunQuery.isError && activeDeploymentJobs.length === 0 ? (
                    <Button variant="outline" size="sm" onClick={() => void liveRunQuery.refetch()}>
                      Retry status
                    </Button>
                  ) : (
                    <span className="text-[11px] text-[var(--q-text-secondary)]">Auto-refreshing every 3s</span>
                  )}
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
                        <Badge tone={dep.latest_backtest.sensitivity_status === "failed" ? "negative" : "neutral"}>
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
                        <p className="text-xs text-[var(--q-text-secondary)]">{dep.latest_backtest.verdict_note}</p>
                      )}

                      {backtestEntries.length > 0 && (
                        <dl className="grid grid-cols-2 gap-2.5 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-xs sm:grid-cols-4">
                          {backtestEntries.map((entry) => (
                            <div key={entry.key}>
                              <dt className="text-[var(--q-text-muted)]">{entry.label}</dt>
                              <dd className="q-num font-medium text-[var(--q-text-primary)]">{entry.display}</dd>
                            </div>
                          ))}
                        </dl>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => navigate(`/validation/${encodeURIComponent(dep.latest_backtest!.id)}`)}
                        >
                          Open validation report →
                        </Button>
                        <Link
                          to="/backtests"
                          className="text-xs font-medium text-[var(--q-text-secondary)] hover:text-[var(--q-accent)] hover:underline"
                        >
                          Walk-forward or combined book on Backtests →
                        </Link>
                      </div>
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
                  description="Optional final exam: tests the current version once on unseen out-of-sample data. Irreversible and final."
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
                        <span className="q-num text-[var(--q-text-muted)]">Run {fmtDate(dep.holdout.created_at)}</span>
                      </div>
                      {holdoutEntries.length > 0 && (
                        <dl className="grid grid-cols-2 gap-2.5 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 sm:grid-cols-4">
                          {holdoutEntries.map((entry) => (
                            <div key={entry.key}>
                              <dt className="text-[var(--q-text-muted)]">{entry.label}</dt>
                              <dd className="q-num font-medium text-[var(--q-text-primary)]">{entry.display}</dd>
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
                          ? "A succeeded backtest exists for this version. Run the one-time holdout when ready, or skip ahead to Shadow / Paper limits."
                          : "Complete a succeeded backtest of the current version before running the one-time holdout."
                      }
                    />
                  )}
                </CardContent>
              </Card>

              {actionError && <InlineAlert tone="negative">{actionError}</InlineAlert>}

              {hasCurrentBacktest && !isStopped && (
                <div className="flex justify-end gap-2">
                  {!isResearchOnly && (
                    <Button variant="outline" size="sm" onClick={() => requestStepChange("limits")}>
                      <span>Next step: Set dollar limits</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  )}
                  <Button variant="primary" size="sm" onClick={() => requestStepChange("lifecycle")}>
                    <span>Next step: Launch</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {activeStep === "limits" && (
            <div className="space-y-4">
              <LimitsAndRiskPanels
                key={dep.id}
                deployment={dep}
                disabled={isStopped}
                onUpdated={handleDeploymentUpdated}
                onDirtyChange={setLimitsDirty}
              />
              {!isStopped && (
                <div className="flex justify-end">
                  <Button variant="primary" size="sm" onClick={() => requestStepChange("lifecycle")}>
                    <span>Next step: Launch</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )}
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
                    Stopped {fmtDate(dep.stopped_at)} ({humanize(dep.stop_mode)}). A stopped deployment cannot be
                    restarted.
                  </InlineAlert>
                ) : isResearchOnly ? (
                  <div className="space-y-3">
                    {dep.stage === "paused" ? (
                      <InlineAlert tone="info" title="Owner-managed resume (ADR-037)">
                        This deployment is paused. Resuming, activating, and stopping stay with the site owner.
                      </InlineAlert>
                    ) : (
                      <>
                        <div className="rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3.5 text-xs">
                          <p className="font-semibold text-[var(--q-text-primary)]">Shadow mode (live dry-run)</p>
                          <p className="mt-1 text-[var(--q-text-secondary)]">
                            Computes daily target weights on live Sharadar snapshots without routing broker orders or
                            requiring dollar limits.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="primary"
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
                        </div>
                        <InlineAlert tone="info">
                          Activating on paper, pausing, and stopping stay with the site owner.
                        </InlineAlert>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* Plain-English Shadow vs. Paper comparison */}
                    {!isRunningCurrentPaper && (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <p className="q-display font-semibold text-[var(--q-text-primary)]">Shadow dry-run</p>
                            <Badge tone="info">Optional · Zero orders</Badge>
                          </div>
                          <p className="mt-1 text-[var(--q-text-secondary)]">
                            Runs daily signals on live data with no Alpaca orders. Needs only pre-registration and a
                            succeeded backtest.
                          </p>
                        </div>
                        <div className="rounded-[var(--q-radius-md)] border border-[var(--q-accent-border)] bg-[var(--q-bg-inset)] p-3.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <p className="q-display font-semibold text-[var(--q-text-primary)]">Simulated paper</p>
                            <Badge tone="warning">Step-Up · 25% ramp</Badge>
                          </div>
                          <p className="mt-1 text-[var(--q-text-secondary)]">
                            Routes simulated Alpaca paper orders starting at 25% sizing ramp. Requires settled verdict,
                            dollar limits, and released kill switch.
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Already-running current paper version clarity (avoids cryptic invalid_status) */}
                    {isRunningCurrentPaper ? (
                      <InlineAlert tone="positive" title={`Running v${dep.current_version.version} on simulated paper`}>
                        This version is already active on paper
                        {dep.ramp ? ` at ${fmtPct(dep.ramp.fraction, 0)} ramp` : ""}. To change parameters or universe,
                        save v{dep.current_version.version + 1} in Configuration first.
                      </InlineAlert>
                    ) : (
                      <>
                        {/* Upfront Rejected-verdict override disclosure */}
                        {needsOverrideReason && activateBlockers.length > 0 && (
                          <InlineAlert tone="warning" title="Rejected verdict requires a written override">
                            Once the remaining blockers clear, activating this rejected version on paper will require a
                            20–500 character audit rationale recorded permanently.
                          </InlineAlert>
                        )}

                        {needsOverrideReason && activateBlockers.length === 0 && (
                          <div className="space-y-2 rounded-[var(--q-radius-md)] border border-[var(--q-warning-border)] bg-[var(--q-warning-soft)] p-3.5">
                            <label
                              htmlFor={overrideReasonId}
                              className="block text-xs font-semibold text-[var(--q-text-primary)]"
                            >
                              Rejected backtest override rationale (required, 20–500 chars)
                            </label>
                            <p className="text-xs text-[var(--q-text-secondary)]">
                              The latest backtest verdict is Rejected. Activating on paper requires a written
                              justification recorded permanently in the audit log.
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
                          {!isRunningCurrentShadow && (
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
                          )}

                          <Button
                            variant="primary"
                            leftIcon={<Send className="h-4 w-4" />}
                            disabled={activateBlockers.length > 0}
                            aria-describedby={activateBlockers.length > 0 ? "ws-ready-activate" : undefined}
                            loading={actionBusy === "activate"}
                            onClick={() => void handleActivateClick()}
                          >
                            Activate on paper (Step-Up)
                          </Button>
                        </div>
                      </>
                    )}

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

                    {/* Contextual Permanent Stop Controls */}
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
                          This deployment holds no paper positions, so liquidation modes do not apply. Stopping is
                          permanent and cannot be undone.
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
        </div>
      </div>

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
