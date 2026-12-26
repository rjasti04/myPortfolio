import { useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ChevronLeft, ChevronRight, Pencil, Plus, RotateCcw, Sparkles } from "lucide-react";
import { quantSend } from "@/api/client";
import { issueSentence } from "@/api/messages";
import { quantKeys, quantQueries } from "@/api/queries";
import type {
  DeploymentCreateIn,
  DeploymentOut,
  DeploymentPreviewOut,
  TemplateKey,
  TemplateOut,
  TickerIssue,
  UniverseIn,
} from "@/api/types";
import { ParamsFormFields } from "@/components/quant/ParamsFormFields";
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
  ErrorState,
  GlossaryHint,
  HindsightBadge,
  InlineAlert,
  LifecycleStepper,
  LoadingState,
  StageBadge,
  useToast,
  type LifecycleStep,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtNum, humanize } from "@/lib/format";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import { buildInitialParamValues, collectChangedParams, validateNumberString } from "@/lib/params-schema";

type WizardStepId = "template" | "universe" | "params" | "review";
const WIZARD_STEPS: ReadonlyArray<{ id: WizardStepId; label: string; guide: string }> = [
  {
    id: "template",
    label: "1. Strategy",
    guide:
      "Pick the trading logic family first. Each template encodes a specific economic edge and rebalance schedule.",
  },
  {
    id: "universe",
    label: "2. Universe",
    guide:
      "Choose which assets this strategy trades before naming or tuning it. Presets avoid hindsight selection bias.",
  },
  {
    id: "params",
    label: "3. Name & Parameters",
    guide:
      "Give this strategy a clear name, declare any offline trials, and keep defaults unless you have a reason to tune.",
  },
  {
    id: "review",
    label: "4. Review & Create",
    guide:
      "Creates Draft v1 safely with zero orders. Next, the Launchpad guides you through pre-registration, backtesting, limits, and launch.",
  },
];

const RECOMMENDED_PAIRINGS: ReadonlyArray<{
  title: string;
  goal: string;
  template: TemplateKey;
  preset: string;
}> = [
  {
    title: "Crisis diversifier (T1)",
    goal: "Multi-asset trend on 20 global ETFs",
    template: "trend_ensemble",
    preset: "multi_asset_20",
  },
  {
    title: "Core stock book (F1)",
    goal: "Value, momentum, quality & low-vol US equities",
    template: "multi_factor",
    preset: "us_stocks_rule",
  },
  {
    title: "Concentrated rotation (T3)",
    goal: "Top-K momentum across 11 Sector SPDRs",
    template: "momentum_rotation",
    preset: "sector_spdrs_11",
  },
  {
    title: "Defensive equities (F2)",
    goal: "Low-volatility 100-stock quarterly formula",
    template: "conservative_formula",
    preset: "us_stocks_rule",
  },
];

const LAUNCHPAD_PREVIEW_STEPS = [
  { step: "1. Pre-register", note: "Lock hypothesis & max drawdown gate (required before backtest)" },
  { step: "2. Backtest", note: "Run simulation + sensitivity grid for verdict (optional 1× holdout)" },
  { step: "3. Limits", note: "Set simulated paper dollar caps & stops (optional for shadow)" },
  { step: "4. Launch", note: "Dry-run in shadow or activate on Alpaca paper (Step-Up)" },
] as const;

export function NewDeploymentPage() {
  const idPrefix = useId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { notify } = useToast();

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

  const [stepIdx, setStepIdx] = useState(0);
  const [templateKey, setTemplateKey] = useState<TemplateKey | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState(false);
  const [offlineTrialsText, setOfflineTrialsText] = useState("0");
  const [trialsError, setTrialsError] = useState(false);
  const [paramValues, setParamValues] = useState<Record<string, string | boolean>>({});
  const [paramErrors, setParamErrors] = useState<Record<string, string>>({});
  const [changedParams, setChangedParams] = useState<Record<string, unknown>>({});
  const [universeDraft, setUniverseDraft] = useState<UniverseDraftState | null>(null);
  const [resolvedUniverse, setResolvedUniverse] = useState<UniverseIn | null>(null);
  const [preview, setPreview] = useState<DeploymentPreviewOut | null>(null);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [apiIssues, setApiIssues] = useState<TickerIssue[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const catalog = catalogQuery.data;
  const presets = useMemo(() => presetsQuery.data?.presets ?? [], [presetsQuery.data?.presets]);
  const selectedTemplate: TemplateOut | null = useMemo(
    () => catalog?.templates.find((t) => t.key === templateKey) ?? null,
    [catalog?.templates, templateKey],
  );

  // Preview config_hash and existing duplicates upon entering Step 4 Review.
  useEffect(() => {
    if (stepIdx !== 3 || !selectedTemplate || !resolvedUniverse || !name.trim()) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    const trials = validateNumberString(offlineTrialsText, {
      label: "Offline trials",
      integer: true,
      min: 0,
      max: 100_000,
    });
    const runPreview = async () => {
      const res = await quantSend<DeploymentPreviewOut>("/deployments/preview", {
        method: "POST",
        json: {
          name: name.trim(),
          template: selectedTemplate.key,
          params: changedParams,
          universe: resolvedUniverse,
          offline_trials: trials.value ?? 0,
        },
      });
      if (!cancelled && res.ok && res.data) {
        setPreview(res.data);
      }
    };
    void runPreview();
    return () => {
      cancelled = true;
    };
  }, [changedParams, name, offlineTrialsText, resolvedUniverse, selectedTemplate, stepIdx]);

  if (catalogQuery.isLoading || presetsQuery.isLoading) {
    return <LoadingState message="Loading strategy catalog and presets…" />;
  }
  if (catalogQuery.isError || presetsQuery.isError || !catalog) {
    const err = catalogQuery.error ?? presetsQuery.error;
    return (
      <ErrorState
        message={err instanceof Error ? err.message : "Could not load catalog."}
        onRetry={() => {
          void catalogQuery.refetch();
          void presetsQuery.refetch();
        }}
      />
    );
  }

  const stepperItems: LifecycleStep[] = WIZARD_STEPS.map((s, i) => ({
    id: s.id,
    label: s.label,
    status: i < stepIdx ? "done" : i === stepIdx ? "current" : "pending",
    disabled: i > stepIdx,
  }));

  const isDirty = Boolean(templateKey !== null || name.trim() !== "" || stepIdx > 0);

  const selectTemplate = (key: TemplateKey, preferredPreset?: string) => {
    const tpl = catalog.templates.find((t) => t.key === key);
    if (!tpl) return;
    setTemplateKey(key);
    setParamValues(buildInitialParamValues(tpl));
    setParamErrors({});
    setChangedParams({});
    const baseDraft = buildInitialUniverseDraft(tpl, presets);
    if (preferredPreset && presets.some((p) => p.key === preferredPreset && p.templates.includes(key))) {
      baseDraft.mode = "preset";
      baseDraft.presetKey = preferredPreset;
    }
    setUniverseDraft(baseDraft);
    setResolvedUniverse(null);
    setPreview(null);
    setStepError(null);
  };

  const resetWizardNow = () => {
    setStepIdx(0);
    setTemplateKey(null);
    setName("");
    setNameError(false);
    setOfflineTrialsText("0");
    setTrialsError(false);
    setParamValues({});
    setParamErrors({});
    setChangedParams({});
    setUniverseDraft(null);
    setResolvedUniverse(null);
    setPreview(null);
    setResetConfirmOpen(false);
    setStepError(null);
    setApiIssues([]);
  };

  const handleStartOverClick = () => {
    if (isDirty) {
      setResetConfirmOpen(true);
    } else {
      resetWizardNow();
    }
  };

  // Computed AFTER Step 2 Universe is chosen so suggested name always matches the selected universe.
  const suggestedName = selectedTemplate
    ? (() => {
        const presetKey =
          resolvedUniverse?.kind === "preset" || resolvedUniverse?.kind === "derived"
            ? resolvedUniverse.preset
            : universeDraft?.mode === "preset" || universeDraft?.mode === "derived"
              ? universeDraft.presetKey
              : null;
        const presetLabel = presetKey ? presets.find((p) => p.key === presetKey)?.name : null;
        const customTag = resolvedUniverse?.kind === "custom" ? `Custom (${resolvedUniverse.tickers.length})` : null;
        const suffix = presetLabel ?? customTag;
        const raw = suffix
          ? `${selectedTemplate.label} ${selectedTemplate.name} — ${suffix}`
          : `${selectedTemplate.label} ${selectedTemplate.name}`;
        return raw.slice(0, 80);
      })()
    : "";

  const handleNextFromTemplate = () => {
    if (!selectedTemplate) {
      setStepError("Select a strategy template to continue.");
      return;
    }
    if (!universeDraft) {
      setUniverseDraft(buildInitialUniverseDraft(selectedTemplate, presets));
    }
    setStepError(null);
    setStepIdx(1);
  };

  const handleNextFromUniverse = async () => {
    if (!selectedTemplate || !universeDraft) return;
    setStepError(null);
    setSubmitting(true);
    const resolved = await resolveUniverseInput(selectedTemplate, universeDraft);
    setSubmitting(false);
    setUniverseDraft(resolved.draft);
    if (!resolved.ok) {
      setStepError(resolved.error);
      return;
    }
    setResolvedUniverse(resolved.universe);
    setStepIdx(2);
  };

  const handleNextFromParams = () => {
    if (!selectedTemplate) return;
    setStepError(null);
    setParamErrors({});
    setNameError(false);
    setTrialsError(false);

    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) {
      setNameError(true);
      setStepError("Enter a deployment name between 1 and 80 characters.");
      return;
    }

    const trials = validateNumberString(offlineTrialsText, {
      label: "Offline trials",
      integer: true,
      min: 0,
      max: 100_000,
    });
    if (trials.error || trials.value === null) {
      setTrialsError(true);
      setStepError(trials.error || "Invalid offline trials value.");
      return;
    }

    const { changed, errors } = collectChangedParams(selectedTemplate, paramValues);
    if (Object.keys(errors).length > 0) {
      setParamErrors(errors);
      setStepError("Fix the highlighted parameter errors before continuing.");
      return;
    }

    setChangedParams(changed);
    setStepIdx(3);
  };

  const handleCreate = async () => {
    if (!selectedTemplate || !resolvedUniverse) return;
    const trials = validateNumberString(offlineTrialsText, {
      label: "Offline trials",
      integer: true,
      min: 0,
      max: 100_000,
    });
    const payload: DeploymentCreateIn = {
      name: name.trim(),
      template: selectedTemplate.key,
      params: changedParams,
      universe: resolvedUniverse,
      offline_trials: trials.value ?? 0,
    };

    setSubmitting(true);
    setStepError(null);
    setApiIssues([]);
    const res = await quantSend<DeploymentOut>("/deployments", {
      method: "POST",
      json: payload,
    });
    setSubmitting(false);

    if (!res.ok || !res.data) {
      setStepError(res.message || "Could not create deployment.");
      setApiIssues(res.issues);
      return;
    }

    const created = res.data;
    queryClient.setQueryData(quantKeys.deployment(created.id), created);
    void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
    void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });

    const warningNote =
      created.warnings.length > 0 ? ` Created with ${created.warnings.length} ticker warning(s).` : "";
    notify({
      title: `${created.name} created as draft`,
      description: `Pre-register your hypothesis next to unlock backtesting.${warningNote}`,
      tone: created.warnings.length > 0 ? "warning" : "positive",
    });

    navigate(`/deployments/${encodeURIComponent(created.id)}?step=prereg`);
  };

  const universeSummary = () => {
    if (!resolvedUniverse) return "—";
    if (resolvedUniverse.kind === "preset") {
      const preset = presets.find((p) => p.key === resolvedUniverse.preset);
      return preset ? `${preset.name} (${preset.key})` : resolvedUniverse.preset;
    }
    if (resolvedUniverse.kind === "derived") {
      const preset = presets.find((p) => p.key === resolvedUniverse.preset);
      return `Derived from ${preset ? preset.name : resolvedUniverse.preset} (dropped: ${resolvedUniverse.drop.join(", ")})`;
    }
    return `Custom list (${resolvedUniverse.tickers.length}): ${resolvedUniverse.tickers.join(" ")}`;
  };

  const currentStep = WIZARD_STEPS[stepIdx]!;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="q-display text-2xl font-bold text-[var(--q-text-primary)]">New Deployment</h1>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Pick a strategy and universe, name and tune parameters, and save Draft v1 to continue in the Launchpad.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
          onClick={handleStartOverClick}
        >
          Start over
        </Button>
      </div>

      <LifecycleStepper
        steps={stepperItems}
        onSelect={(id) => {
          const targetIdx = WIZARD_STEPS.findIndex((s) => s.id === id);
          if (targetIdx >= 0 && targetIdx < stepIdx) {
            setStepError(null);
            setStepIdx(targetIdx);
          }
        }}
      />

      <Card>
        <CardHeader
          title={`Step ${stepIdx + 1} of ${WIZARD_STEPS.length}: ${currentStep.label.replace(/^\d+\.\s*/, "")}`}
          description={currentStep.guide}
        />
        <CardContent className="space-y-5">
          {/* Step 1: Strategy Template */}
          {stepIdx === 0 && (
            <div className="space-y-4">
              {catalog.templates.length >= 2 && presets.length > 0 && (
                <div className="space-y-2 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--q-text-primary)]">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--q-warning)]" aria-hidden="true" />
                    Recommended starter pairings
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {RECOMMENDED_PAIRINGS.filter((rec) => catalog.templates.some((t) => t.key === rec.template)).map(
                      (rec) => {
                        const active =
                          templateKey === rec.template &&
                          universeDraft?.mode === "preset" &&
                          universeDraft.presetKey === rec.preset;
                        return (
                          <button
                            key={rec.title}
                            type="button"
                            onClick={() => selectTemplate(rec.template, rec.preset)}
                            className={cn(
                              "rounded-[var(--q-radius-sm)] border p-2.5 text-left text-xs transition-colors cursor-pointer",
                              active
                                ? "border-[var(--q-accent-signal)] bg-[var(--q-accent-soft)]"
                                : "border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] hover:border-[var(--q-border-strong)]",
                            )}
                          >
                            <p className="font-semibold text-[var(--q-text-primary)]">{rec.title}</p>
                            <p className="mt-0.5 text-[11px] text-[var(--q-text-secondary)]">{rec.goal}</p>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>
              )}

              <fieldset className="space-y-3">
                <legend className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--q-text-muted)]">
                  Choose a strategy template
                </legend>
                <div className="grid gap-3 lg:grid-cols-2">
                  {catalog.templates.map((tpl) => {
                    const selected = templateKey === tpl.key;
                    const universeDesc =
                      tpl.universe_kind === "rule"
                        ? "Rule-built from US common stocks"
                        : `${humanize(tpl.universe_kind)} · ${tpl.min_tickers}–${tpl.max_tickers ?? "∞"} tickers`;

                    return (
                      <label
                        key={tpl.key}
                        className={cn(
                          "flex cursor-pointer items-start gap-3 rounded-[var(--q-radius-md)] border p-4 transition-colors",
                          selected
                            ? "border-[var(--q-accent-signal)] bg-[var(--q-accent-soft)]"
                            : "border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] hover:border-[var(--q-border-strong)]",
                        )}
                      >
                        <input
                          type="radio"
                          name={`${idPrefix}-template`}
                          value={tpl.key}
                          checked={selected}
                          onChange={() => {
                            if (tpl.key !== templateKey) {
                              selectTemplate(tpl.key);
                            }
                          }}
                          className="mt-1 accent-[var(--q-accent-fill)]"
                        />
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="q-display text-sm font-semibold text-[var(--q-text-primary)]">
                              {tpl.label} · {tpl.name}
                            </span>
                            <Badge tone="neutral">{humanize(tpl.family)}</Badge>
                            <Badge tone="neutral">{humanize(tpl.schedule)}</Badge>
                          </div>

                          <dl className="space-y-1 text-xs">
                            <div>
                              <dt className="inline font-medium text-[var(--q-text-muted)]">Edge: </dt>
                              <dd className="inline text-[var(--q-text-secondary)]">{tpl.edge_source}</dd>
                            </div>
                            <div>
                              <dt className="inline font-medium text-[var(--q-text-muted)]">Persists because: </dt>
                              <dd className="inline text-[var(--q-text-secondary)]">{tpl.persists_because}</dd>
                            </div>
                            <div>
                              <dt className="inline font-medium text-[var(--q-text-muted)]">Fails when: </dt>
                              <dd className="inline text-[var(--q-text-secondary)]">{tpl.fails_when}</dd>
                            </div>
                          </dl>

                          <p className="q-num pt-0.5 text-[11px] text-[var(--q-text-muted)]">
                            Warm-up: {fmtNum(tpl.warmup_sessions, 0)} sessions · {universeDesc}
                          </p>

                          {(tpl.refuses_cash_like || tpl.backtest_only_short) && (
                            <p className="text-[11px] text-[var(--q-text-muted)]">
                              {[
                                tpl.refuses_cash_like ? "Refuses cash-like funds." : null,
                                tpl.backtest_only_short ? "Short side is backtest-only." : null,
                              ]
                                .filter(Boolean)
                                .join(" ")}
                            </p>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </div>
          )}

          {/* Step 2: Universe */}
          {stepIdx === 1 && selectedTemplate && universeDraft && (
            <UniversePicker
              template={selectedTemplate}
              presets={presets}
              assetClasses={catalog.asset_classes}
              draft={universeDraft}
              onChange={setUniverseDraft}
            />
          )}

          {/* Step 3: Name & Parameters */}
          {stepIdx === 2 && selectedTemplate && (
            <div className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor={`${idPrefix}-name`}
                    className="block text-xs font-medium text-[var(--q-text-secondary)]"
                  >
                    Deployment name
                  </label>
                  <input
                    id={`${idPrefix}-name`}
                    type="text"
                    required
                    maxLength={80}
                    autoComplete="off"
                    aria-invalid={nameError ? "true" : undefined}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (nameError) setNameError(false);
                    }}
                    placeholder={suggestedName || "e.g. Global Multi-Asset Trend v1"}
                    className={cn(
                      "h-9 w-full rounded-[var(--q-radius-sm)] border bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]",
                      nameError ? "border-[var(--q-negative)]" : "border-[var(--q-border-default)]",
                    )}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-[var(--q-text-muted)]">
                      1 to 80 characters, unique across deployments.
                    </p>
                    {!name.trim() && suggestedName && (
                      <button
                        type="button"
                        onClick={() => {
                          setName(suggestedName);
                          setNameError(false);
                        }}
                        className="text-[11px] font-medium text-[var(--q-accent)] hover:underline cursor-pointer"
                      >
                        Use suggested name
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor={`${idPrefix}-trials`}
                      className="block text-xs font-medium text-[var(--q-text-secondary)]"
                    >
                      Offline trials
                    </label>
                    <GlossaryHint term="offline trials" definition={QUANT_GLOSSARY.offline_trials} />
                  </div>
                  <input
                    id={`${idPrefix}-trials`}
                    type="text"
                    inputMode="numeric"
                    aria-invalid={trialsError ? "true" : undefined}
                    value={offlineTrialsText}
                    onChange={(e) => {
                      setOfflineTrialsText(e.target.value);
                      if (trialsError) setTrialsError(false);
                    }}
                    className={cn(
                      "q-num h-9 w-full rounded-[var(--q-radius-sm)] border bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]",
                      trialsError ? "border-[var(--q-negative)]" : "border-[var(--q-border-default)]",
                    )}
                  />
                  <p className="text-[11px] text-[var(--q-text-muted)]">
                    Trials tested outside this desk before v1; included in Deflated Sharpe.
                  </p>
                </div>
              </div>

              <ParamsFormFields
                template={selectedTemplate}
                values={paramValues}
                onChange={(key, value) => setParamValues((prev) => ({ ...prev, [key]: value }))}
                errors={paramErrors}
              />
            </div>
          )}

          {/* Step 4: Review & Create */}
          {stepIdx === 3 && selectedTemplate && resolvedUniverse && (
            <div className="space-y-4">
              {preview && preview.duplicates.length > 0 && (
                <InlineAlert tone="warning" title="This exact configuration already exists">
                  <p>
                    Config hash <span className="q-num font-medium">{preview.config_hash.slice(0, 12)}</span> is already
                    held by:
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {preview.duplicates.map((dup) => (
                      <li key={`${dup.deployment_id}-${dup.version}`} className="flex items-center gap-2">
                        <Link
                          to={`/deployments/${encodeURIComponent(dup.deployment_id)}`}
                          className="font-medium text-[var(--q-accent)] hover:underline"
                        >
                          {dup.name} (v{dup.version})
                        </Link>
                        <StageBadge stage={dup.stage} />
                      </li>
                    ))}
                  </ul>
                </InlineAlert>
              )}

              <div className="rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] p-4">
                <dl className="grid gap-3.5 text-xs sm:grid-cols-2">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--q-text-muted)]">Template</dt>
                      <button
                        type="button"
                        onClick={() => setStepIdx(0)}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--q-accent)] hover:underline cursor-pointer"
                      >
                        <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    </div>
                    <dd className="mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                      {selectedTemplate.label} · {selectedTemplate.name}
                    </dd>
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--q-text-muted)]">Name</dt>
                      <button
                        type="button"
                        onClick={() => setStepIdx(2)}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--q-accent)] hover:underline cursor-pointer"
                      >
                        <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    </div>
                    <dd className="mt-0.5 text-sm font-semibold text-[var(--q-text-primary)]">{name.trim()}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Changed parameters</dt>
                    <dd className="q-num mt-0.5 text-[var(--q-text-primary)]">
                      {Object.keys(changedParams).length > 0
                        ? Object.entries(changedParams)
                            .map(([k, v]) => `${k} = ${String(v)}`)
                            .join(", ")
                        : "None (published defaults)"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Offline trials</dt>
                    <dd className="q-num mt-0.5 text-[var(--q-text-primary)]">
                      {offlineTrialsText}
                      {preview ? ` · Hash ${preview.config_hash.slice(0, 12)}` : ""}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--q-text-muted)]">Universe</dt>
                      <button
                        type="button"
                        onClick={() => setStepIdx(1)}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--q-accent)] hover:underline cursor-pointer"
                      >
                        <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    </div>
                    <dd className="q-num mt-0.5 break-words text-[var(--q-text-primary)]">{universeSummary()}</dd>
                  </div>
                </dl>

                {(resolvedUniverse.kind === "custom" || resolvedUniverse.kind === "derived") && (
                  <div className="mt-3 flex items-center gap-2 border-t border-[var(--q-border-subtle)] pt-3">
                    <HindsightBadge />
                    <span className="text-xs text-[var(--q-text-secondary)]">
                      Custom and derived universes carry a permanent hindsight-selected marker on this version.
                    </span>
                  </div>
                )}
              </div>

              {/* Plain-English What Happens Next Launchpad Roadmap */}
              <div className="rounded-[var(--q-radius-md)] border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] p-4">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--q-text-primary)]">
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--q-accent)]" aria-hidden="true" />
                  What happens next after saving Draft v1
                </p>
                <p className="mt-0.5 text-xs text-[var(--q-text-secondary)]">
                  Creating a deployment places no orders. You will land in its Launchpad to finish four clear gates:
                </p>
                <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {LAUNCHPAD_PREVIEW_STEPS.map((item) => (
                    <li
                      key={item.step}
                      className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] p-2.5 text-xs"
                    >
                      <p className="q-display font-semibold text-[var(--q-text-primary)]">{item.step}</p>
                      <p className="mt-0.5 text-[11px] text-[var(--q-text-secondary)]">{item.note}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          )}

          {stepError && <InlineAlert tone="negative">{stepError}</InlineAlert>}

          {apiIssues.length > 0 && (
            <InlineAlert tone="negative" title="Ticker validation issues">
              <ul className="list-disc pl-4">
                {apiIssues.map((issue, idx) => (
                  <li key={`${issue.code}-${issue.ticker ?? idx}`}>{issueSentence(issue)}</li>
                ))}
              </ul>
            </InlineAlert>
          )}

          {/* Step Navigation Footer */}
          <div className="flex items-center justify-between border-t border-[var(--q-border-subtle)] pt-4">
            <Button
              variant="outline"
              leftIcon={<ChevronLeft className="h-4 w-4" />}
              disabled={stepIdx === 0 || submitting}
              onClick={() => {
                setStepError(null);
                setStepIdx((prev) => Math.max(0, prev - 1));
              }}
            >
              Back
            </Button>

            {stepIdx === 0 && (
              <Button variant="primary" onClick={handleNextFromTemplate}>
                <span>Next: Universe</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
            {stepIdx === 1 && (
              <Button variant="primary" loading={submitting} onClick={() => void handleNextFromUniverse()}>
                <span>Next: Name &amp; Parameters</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
            {stepIdx === 2 && (
              <Button variant="primary" onClick={handleNextFromParams}>
                <span>Next: Review</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
            {stepIdx === 3 && (
              <Button
                variant="primary"
                leftIcon={<Plus className="h-4 w-4" />}
                loading={submitting}
                onClick={() => void handleCreate()}
              >
                Create deployment
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title="Discard draft and start over?"
        body="All template, universe, and parameter selections in this wizard will be cleared."
        confirmLabel="Start over"
        destructive
        onConfirm={resetWizardNow}
      />
    </div>
  );
}
