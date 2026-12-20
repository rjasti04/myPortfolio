import { useId, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus, RotateCcw } from "lucide-react";
import { quantSend } from "@/api/client";
import { issueSentence } from "@/api/messages";
import { quantKeys, quantQueries } from "@/api/queries";
import type {
  DeploymentCreateIn,
  DeploymentOut,
  TemplateKey,
  TemplateOut,
  TickerIssue,
  UniverseIn,
} from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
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
  ErrorState,
  HindsightBadge,
  InlineAlert,
  LifecycleStepper,
  LoadingState,
  useToast,
  type LifecycleStep,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtNum, humanize } from "@/lib/format";
import {
  buildInitialParamValues,
  collectChangedParams,
  validateNumberString,
} from "@/lib/params-schema";

type WizardStepId = "template" | "params" | "universe" | "review";
const WIZARD_STEPS: ReadonlyArray<{ id: WizardStepId; label: string }> = [
  { id: "template", label: "1. Template" },
  { id: "params", label: "2. Parameters" },
  { id: "universe", label: "3. Universe" },
  { id: "review", label: "4. Review & Create" },
];

export function NewDeploymentPage() {
  const idPrefix = useId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isResearchOnly } = useAuth();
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
  const [offlineTrialsText, setOfflineTrialsText] = useState("0");
  const [paramValues, setParamValues] = useState<Record<string, string | boolean>>({});
  const [paramErrors, setParamErrors] = useState<Record<string, string>>({});
  const [changedParams, setChangedParams] = useState<Record<string, unknown>>({});
  const [universeDraft, setUniverseDraft] = useState<UniverseDraftState | null>(null);
  const [resolvedUniverse, setResolvedUniverse] = useState<UniverseIn | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const [apiIssues, setApiIssues] = useState<TickerIssue[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const catalog = catalogQuery.data;
  const presets = useMemo(() => presetsQuery.data?.presets ?? [], [presetsQuery.data?.presets]);
  const selectedTemplate: TemplateOut | null = useMemo(
    () => catalog?.templates.find((t) => t.key === templateKey) ?? null,
    [catalog?.templates, templateKey]
  );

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
  }));

  const selectTemplate = (key: TemplateKey) => {
    const tpl = catalog.templates.find((t) => t.key === key);
    if (!tpl) return;
    if (key !== templateKey) {
      setTemplateKey(key);
      setParamValues(buildInitialParamValues(tpl));
      setParamErrors({});
      setChangedParams({});
      setUniverseDraft(buildInitialUniverseDraft(tpl, presets));
      setResolvedUniverse(null);
    }
    setStepError(null);
  };

  const resetWizard = () => {
    setStepIdx(0);
    setTemplateKey(null);
    setName("");
    setOfflineTrialsText("0");
    setParamValues({});
    setParamErrors({});
    setChangedParams({});
    setUniverseDraft(null);
    setResolvedUniverse(null);
    setStepError(null);
    setApiIssues([]);
  };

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

  const handleNextFromParams = () => {
    if (!selectedTemplate) return;
    setStepError(null);
    setParamErrors({});

    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) {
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
    setStepIdx(2);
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
      created.warnings.length > 0
        ? ` Created with ${created.warnings.length} ticker warning(s).`
        : "";
    notify({
      title: `${created.name} created as draft`,
      description: `Continue setup in the guided Lifecycle Rail.${warningNote}`,
      tone: created.warnings.length > 0 ? "warning" : "positive",
    });

    const nextStep = isResearchOnly ? "prereg" : "limits";
    navigate(`/deployments/${encodeURIComponent(created.id)}?step=${nextStep}`);
  };

  const universeSummary = () => {
    if (!resolvedUniverse) return "—";
    if (resolvedUniverse.kind === "preset") {
      const preset = presets.find((p) => p.key === resolvedUniverse.preset);
      return preset ? `${preset.name} (${preset.key})` : resolvedUniverse.preset;
    }
    return `Custom list (${resolvedUniverse.tickers.length}): ${resolvedUniverse.tickers.join(" ")}`;
  };

  const currentStep = WIZARD_STEPS[stepIdx]!;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
            New Deployment
          </h1>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Configure template, parameters, and universe, then finish limits, pre-registration,
            backtesting, and holdout inside the Deployment Workspace.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
          onClick={resetWizard}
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
        />
        <CardContent className="space-y-5">
          {/* Step 1: Template */}
          {stepIdx === 0 && (
            <fieldset className="space-y-3">
              <legend className="text-xs font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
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
                          ? "border-[var(--q-accent)] bg-[var(--q-accent-soft)]"
                          : "border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] hover:border-[var(--q-border-strong)]"
                      )}
                    >
                      <input
                        type="radio"
                        name={`${idPrefix}-template`}
                        value={tpl.key}
                        checked={selected}
                        onChange={() => selectTemplate(tpl.key)}
                        className="mt-1 accent-[var(--q-accent-fill)]"
                      />
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[var(--q-text-primary)]">
                            {tpl.label} · {tpl.name}
                          </span>
                          <Badge tone="neutral">{humanize(tpl.family)}</Badge>
                          <Badge tone="neutral">{humanize(tpl.schedule)}</Badge>
                        </div>

                        <dl className="space-y-1 text-xs">
                          <div>
                            <dt className="inline font-medium text-[var(--q-text-muted)]">
                              Edge:{" "}
                            </dt>
                            <dd className="inline text-[var(--q-text-secondary)]">
                              {tpl.edge_source}
                            </dd>
                          </div>
                          <div>
                            <dt className="inline font-medium text-[var(--q-text-muted)]">
                              Persists because:{" "}
                            </dt>
                            <dd className="inline text-[var(--q-text-secondary)]">
                              {tpl.persists_because}
                            </dd>
                          </div>
                          <div>
                            <dt className="inline font-medium text-[var(--q-text-muted)]">
                              Fails when:{" "}
                            </dt>
                            <dd className="inline text-[var(--q-text-secondary)]">
                              {tpl.fails_when}
                            </dd>
                          </div>
                        </dl>

                        <p className="q-num pt-0.5 text-[11px] text-[var(--q-text-muted)]">
                          Warm-up: {fmtNum(tpl.warmup_sessions, 0)} sessions · {universeDesc}
                        </p>

                        {(tpl.refuses_cash_like || tpl.backtest_only_short) && (
                          <p className="text-[11px] text-[var(--q-text-muted)]">
                            {[
                              tpl.refuses_cash_like ? "Refuses cash-like funds." : null,
                              tpl.backtest_only_short
                                ? "Short side is backtest-only."
                                : null,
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
          )}

          {/* Step 2: Parameters */}
          {stepIdx === 1 && selectedTemplate && (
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
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Global Multi-Asset Trend v1"
                    className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
                  />
                  <p className="text-[11px] text-[var(--q-text-muted)]">
                    1 to 80 characters, unique across deployments.
                  </p>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor={`${idPrefix}-trials`}
                    className="block text-xs font-medium text-[var(--q-text-secondary)]"
                  >
                    Offline trials
                  </label>
                  <input
                    id={`${idPrefix}-trials`}
                    type="text"
                    inputMode="numeric"
                    value={offlineTrialsText}
                    onChange={(e) => setOfflineTrialsText(e.target.value)}
                    className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
                  />
                  <p className="text-[11px] text-[var(--q-text-muted)]">
                    Trials run outside this desk before v1; deflates Sharpe ratio (B1).
                  </p>
                </div>
              </div>

              <ParamsFormFields
                template={selectedTemplate}
                values={paramValues}
                onChange={(key, value) =>
                  setParamValues((prev) => ({ ...prev, [key]: value }))
                }
                errors={paramErrors}
              />
            </div>
          )}

          {/* Step 3: Universe */}
          {stepIdx === 2 && selectedTemplate && universeDraft && (
            <UniversePicker
              template={selectedTemplate}
              presets={presets}
              assetClasses={catalog.asset_classes}
              draft={universeDraft}
              onChange={setUniverseDraft}
            />
          )}

          {/* Step 4: Review & Create */}
          {stepIdx === 3 && selectedTemplate && resolvedUniverse && (
            <div className="space-y-4">
              <div className="rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-4">
                <dl className="grid gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Name</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-[var(--q-text-primary)]">
                      {name.trim()}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Template</dt>
                    <dd className="mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                      {selectedTemplate.label} · {selectedTemplate.name}
                    </dd>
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
                    <dt className="text-[var(--q-text-muted)]">Offline trials (B1)</dt>
                    <dd className="q-num mt-0.5 text-[var(--q-text-primary)]">
                      {offlineTrialsText}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-[var(--q-text-muted)]">Universe</dt>
                    <dd className="q-num mt-0.5 break-words text-[var(--q-text-primary)]">
                      {universeSummary()}
                    </dd>
                  </div>
                </dl>

                {resolvedUniverse.kind === "custom" && (
                  <div className="mt-3 flex items-center gap-2 border-t border-[var(--q-border-subtle)] pt-3">
                    <HindsightBadge />
                    <span className="text-xs text-[var(--q-text-secondary)]">
                      Custom universes carry a permanent hindsight-selected marker on this version.
                    </span>
                  </div>
                )}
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

          {/* Step navigation footer */}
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
                <span>Next: Parameters</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
            {stepIdx === 1 && (
              <Button variant="primary" onClick={handleNextFromParams}>
                <span>Next: Universe</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
            {stepIdx === 2 && (
              <Button
                variant="primary"
                loading={submitting}
                onClick={() => void handleNextFromUniverse()}
              >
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
    </div>
  );
}
