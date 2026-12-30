import { useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, RotateCcw } from "lucide-react";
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
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  ErrorState,
  Field,
  GlossaryHint,
  HindsightBadge,
  InlineAlert,
  LifecycleStepper,
  LoadingState,
  PageHeader,
  StageBadge,
  useToast,
  type LifecycleStep,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtNum, humanize } from "@/lib/format";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import {
  buildInitialParamValues,
  collectChangedParams,
  extractTemplateFields,
  validateNumberString,
} from "@/lib/params-schema";
import { STEP_LABELS, strategyHref, type StepId } from "@/lib/pipeline";

type WizardStepId = "template" | "universe" | "params" | "review";
const WIZARD_STEPS: ReadonlyArray<{ id: WizardStepId; label: string; title: string; guide: string }> = [
  {
    id: "template",
    label: "Method",
    title: "How should it trade?",
    guide: "Each method is a published way of trading. Pick the one whose reason you believe.",
  },
  {
    id: "universe",
    label: "Tickers",
    title: "What may it trade?",
    guide: "A ready-made list is the safer choice. A list you pick yourself is marked as picked with hindsight.",
  },
  {
    id: "params",
    label: "Name and settings",
    title: "Name it and check the settings",
    guide: "The settings start at their published values. Keep them unless you have a reason to change one.",
  },
  {
    id: "review",
    label: "Review",
    title: "Is this right?",
    guide: "This makes a draft. It trades nothing until you start it yourself.",
  },
];

const RECOMMENDED_PAIRINGS: ReadonlyArray<{
  title: string;
  goal: string;
  template: TemplateKey;
  preset: string;
}> = [
  {
    title: "Something for a crisis",
    goal: "Follows trends in 20 funds across the world's markets",
    template: "trend_ensemble",
    preset: "multi_asset_20",
  },
  {
    title: "A core stock book",
    goal: "US stocks that are cheap, rising, profitable and steady",
    template: "multi_factor",
    preset: "us_stocks_rule",
  },
  {
    title: "A few strong sectors",
    goal: "The strongest of the 11 sector funds",
    template: "momentum_rotation",
    preset: "sector_spdrs_11",
  },
  {
    title: "Calmer stocks",
    goal: "100 steady US stocks, changed each quarter",
    template: "conservative_formula",
    preset: "us_stocks_rule",
  },
];

/** What the strategy page asks for once the draft exists. */
const NEXT_STEPS: ReadonlyArray<{ step: StepId; note: string }> = [
  { step: "prereg", note: "Say what you expect and the deepest fall you accept. The test stays locked until you do." },
  { step: "research", note: "Test it on past data. You get a verdict: passed, not proven or failed." },
  { step: "limits", note: "Set how much money it may use. Shadow does not need this." },
  { step: "lifecycle", note: "Start it in shadow, where it sends no orders, or on paper." },
];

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
      label: "Trials you ran elsewhere",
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
    return <LoadingState message="Loading methods and ticker lists…" />;
  }
  if (catalogQuery.isError || presetsQuery.isError || !catalog) {
    const err = catalogQuery.error ?? presetsQuery.error;
    return (
      <ErrorState
        message={err instanceof Error ? err.message : "Could not load the methods."}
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
        const customTag = resolvedUniverse?.kind === "custom" ? `${resolvedUniverse.tickers.length} own tickers` : null;
        const suffix = presetLabel ?? customTag;
        const raw = suffix ? `${selectedTemplate.name}, ${suffix}` : selectedTemplate.name;
        return raw.slice(0, 80);
      })()
    : "";

  const handleNextFromTemplate = () => {
    if (!selectedTemplate) {
      setStepError("Choose a method first.");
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
      setStepError("Give it a name of 1 to 80 characters.");
      return;
    }

    const trials = validateNumberString(offlineTrialsText, {
      label: "Trials you ran elsewhere",
      integer: true,
      min: 0,
      max: 100_000,
    });
    if (trials.error || trials.value === null) {
      setTrialsError(true);
      setStepError(trials.error || "Enter a whole number of trials.");
      return;
    }

    const { changed, errors } = collectChangedParams(selectedTemplate, paramValues);
    if (Object.keys(errors).length > 0) {
      setParamErrors(errors);
      setStepError("Some settings need fixing. Each one says what is wrong.");
      return;
    }

    setChangedParams(changed);
    setStepIdx(3);
  };

  const handleCreate = async () => {
    if (!selectedTemplate || !resolvedUniverse) return;
    const trials = validateNumberString(offlineTrialsText, {
      label: "Trials you ran elsewhere",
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
      setStepError(res.message || "Could not create the strategy.");
      setApiIssues(res.issues);
      return;
    }

    const created = res.data;
    queryClient.setQueryData(quantKeys.deployment(created.id), created);
    void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
    void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });

    const warningNote =
      created.warnings.length > 0
        ? ` ${created.warnings.length} ${created.warnings.length === 1 ? "ticker has" : "tickers have"} a warning.`
        : "";
    notify({
      title: `${created.name} is saved as a draft`,
      description: `Next, write down what you expect from it.${warningNote}`,
      tone: created.warnings.length > 0 ? "warning" : "positive",
    });

    navigate(`/deployments/${encodeURIComponent(created.id)}?step=prereg`);
  };

  const universeSummary = () => {
    if (!resolvedUniverse) return "—";
    if (resolvedUniverse.kind === "preset") {
      const preset = presets.find((p) => p.key === resolvedUniverse.preset);
      return preset ? preset.name : resolvedUniverse.preset;
    }
    if (resolvedUniverse.kind === "derived") {
      const preset = presets.find((p) => p.key === resolvedUniverse.preset);
      return `${preset ? preset.name : resolvedUniverse.preset}, without ${resolvedUniverse.drop.join(", ")}`;
    }
    return `Your own ${resolvedUniverse.tickers.length} tickers: ${resolvedUniverse.tickers.join(", ")}`;
  };

  const currentStep = WIZARD_STEPS[stepIdx]!;
  const fields = selectedTemplate ? extractTemplateFields(selectedTemplate) : null;
  const fieldLabels = new Map(
    fields ? [...fields.coreFields, ...fields.optionalRuleFields].map((field) => [field.key, field.label]) : [],
  );

  const goTo = (index: number) => {
    setStepError(null);
    setStepIdx(index);
  };
  const changeButton = (what: string, index: number) => (
    <Button size="sm" aria-label={`Change ${what}`} onClick={() => goTo(index)}>
      Change
    </Button>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        crumb={
          <Link to="/deployments" className="underline underline-offset-4">
            All strategies
          </Link>
        }
        title="New strategy"
        description="Four short steps make a draft. Nothing trades until you start it yourself."
        actions={
          isDirty && (
            <Button variant="ghost" leftIcon={<RotateCcw className="h-4 w-4" />} onClick={handleStartOverClick}>
              Start over
            </Button>
          )
        }
      />

      <LifecycleStepper
        ariaLabel="Steps to a new strategy"
        steps={stepperItems}
        onSelect={(id) => {
          const target = WIZARD_STEPS.findIndex((s) => s.id === id);
          if (target >= 0 && target < stepIdx) goTo(target);
        }}
      />

      <Card>
        <CardHeader title={currentStep.title} description={currentStep.guide} />
        <CardContent className="space-y-6">
          {stepIdx === 0 && (
            <>
              {catalog.templates.length >= 2 && presets.length > 0 && (
                <div role="group" aria-labelledby={`${idPrefix}-starters`}>
                  <h3 id={`${idPrefix}-starters`} className="text-base">
                    Good places to start
                  </h3>
                  <div className="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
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
                            aria-pressed={active}
                            onClick={() => selectTemplate(rec.template, rec.preset)}
                            className={cn(
                              "cursor-pointer border-2 p-3 text-left",
                              active
                                ? "border-[var(--q-accent)] bg-[var(--q-accent-soft)]"
                                : "border-[var(--q-control)] bg-[var(--q-bg-plate)] hover:bg-[var(--q-bg-hover)]",
                            )}
                          >
                            <span className="q-display flex items-center justify-between gap-2 text-base font-semibold">
                              {rec.title}
                              {active && <Check className="h-5 w-5 shrink-0" aria-hidden="true" />}
                            </span>
                            <span className="block font-sans font-normal">{rec.goal}</span>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>
              )}

              <fieldset>
                <legend className="q-display text-base font-semibold">All methods</legend>
                <div className="divide-y divide-[var(--q-rule)]">
                  {catalog.templates.map((tpl) => {
                    const selected = templateKey === tpl.key;
                    const id = `${idPrefix}-${tpl.key}`;
                    const trades =
                      tpl.universe_kind === "rule"
                        ? "US stocks chosen by a rule"
                        : tpl.max_tickers
                          ? `${tpl.min_tickers} to ${tpl.max_tickers} tickers`
                          : `${tpl.min_tickers} tickers or more`;
                    return (
                      <label
                        key={tpl.key}
                        className={cn(
                          "-mx-5 flex cursor-pointer items-start gap-4 px-5 py-4",
                          selected ? "bg-[var(--q-accent-soft)]" : "hover:bg-[var(--q-bg-hover)]",
                        )}
                      >
                        <input
                          type="radio"
                          name={`${idPrefix}-template`}
                          value={tpl.key}
                          checked={selected}
                          onChange={() => {
                            if (tpl.key !== templateKey) selectTemplate(tpl.key);
                          }}
                          aria-labelledby={`${id}-name`}
                          aria-describedby={`${id}-about`}
                          className="mt-1 size-5 shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-baseline gap-x-4">
                            <span id={`${id}-name`} className="q-display text-lg font-semibold">
                              {tpl.name}
                            </span>
                            <span className="q-num font-sans text-xs text-[var(--q-text-secondary)]">
                              Trades {humanize(tpl.schedule).toLowerCase()}. {trades}. Needs{" "}
                              {fmtNum(tpl.warmup_sessions, 0)} days of history.
                            </span>
                          </span>
                          <span
                            id={`${id}-about`}
                            className="mt-1 grid gap-x-8 gap-y-2 font-sans text-[var(--q-text-secondary)] lg:grid-cols-3"
                          >
                            <span>
                              <strong className="block font-semibold text-[var(--q-text-primary)]">Why it works</strong>
                              {tpl.edge_source}
                            </span>
                            <span>
                              <strong className="block font-semibold text-[var(--q-text-primary)]">Why it lasts</strong>
                              {tpl.persists_because}
                            </span>
                            <span>
                              <strong className="block font-semibold text-[var(--q-text-primary)]">
                                When it loses
                              </strong>
                              {tpl.fails_when}
                              {tpl.refuses_cash_like && " It does not accept funds that act like cash."}
                              {tpl.backtest_only_short && " Short positions exist only in tests."}
                            </span>
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </>
          )}

          {stepIdx === 1 && selectedTemplate && universeDraft && (
            <UniversePicker
              template={selectedTemplate}
              presets={presets}
              assetClasses={catalog.asset_classes}
              draft={universeDraft}
              onChange={setUniverseDraft}
            />
          )}

          {stepIdx === 2 && selectedTemplate && (
            <>
              <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
                <div>
                  <Field
                    id={`${idPrefix}-name`}
                    label="Strategy name"
                    required
                    maxLength={80}
                    autoComplete="off"
                    value={name}
                    onValueChange={(value) => {
                      setName(value);
                      setNameError(false);
                    }}
                    hint="Each strategy needs a different name."
                    error={nameError ? "Give it a name of 1 to 80 characters." : undefined}
                  />
                  {!name.trim() && suggestedName && (
                    <button
                      type="button"
                      onClick={() => {
                        setName(suggestedName);
                        setNameError(false);
                      }}
                      className="mt-1 min-h-6 cursor-pointer text-left text-sm font-medium text-[var(--q-accent)] underline underline-offset-4"
                    >
                      Use “{suggestedName}”
                    </button>
                  )}
                </div>
                <Field
                  id={`${idPrefix}-trials`}
                  label="Trials you ran elsewhere"
                  aside={<GlossaryHint term="trials you ran elsewhere" definition={QUANT_GLOSSARY.offline_trials} />}
                  inputMode="numeric"
                  numeric
                  value={offlineTrialsText}
                  onValueChange={(value) => {
                    setOfflineTrialsText(value);
                    setTrialsError(false);
                  }}
                  hint="Leave it at 0 if this is your first try at the idea."
                  error={trialsError ? "Enter a whole number from 0 to 100,000." : undefined}
                />
              </div>

              <ParamsFormFields
                template={selectedTemplate}
                values={paramValues}
                onChange={(key, value) => setParamValues((prev) => ({ ...prev, [key]: value }))}
                errors={paramErrors}
              />
            </>
          )}

          {stepIdx === 3 && selectedTemplate && resolvedUniverse && (
            <>
              {preview && preview.duplicates.length > 0 && (
                <InlineAlert tone="warning" title="You already have this strategy">
                  <p>The same method, tickers and settings are in:</p>
                  <ul className="mt-1 space-y-1">
                    {preview.duplicates.map((dup) => (
                      <li key={`${dup.deployment_id}-${dup.version}`} className="flex flex-wrap items-center gap-2">
                        <Link
                          to={strategyHref(dup.deployment_id)}
                          className="font-semibold underline underline-offset-4"
                        >
                          {dup.name}, version {dup.version}
                        </Link>
                        <StageBadge stage={dup.stage} />
                      </li>
                    ))}
                  </ul>
                </InlineAlert>
              )}

              <dl className="divide-y divide-[var(--q-rule)]">
                {[
                  { label: "Name", value: name.trim(), edit: changeButton("the name", 2) },
                  { label: "Method", value: selectedTemplate.name, edit: changeButton("the method", 0) },
                  {
                    label: "Tickers",
                    value: (
                      <>
                        {universeSummary()}
                        {resolvedUniverse.kind !== "preset" && (
                          <span className="mt-1 block">
                            <HindsightBadge />
                          </span>
                        )}
                      </>
                    ),
                    edit: changeButton("the tickers", 1),
                  },
                  {
                    label: "Settings",
                    value:
                      Object.keys(changedParams).length > 0
                        ? Object.entries(changedParams)
                            .map(([key, value]) => {
                              const label = fieldLabels.get(key) ?? humanize(key);
                              return `${label}: ${typeof value === "boolean" ? (value ? "on" : "off") : String(value)}`;
                            })
                            .join(", ")
                        : "All at their published values",
                    edit: changeButton("the settings", 2),
                  },
                  {
                    label: "Trials you ran elsewhere",
                    value: offlineTrialsText,
                    edit: changeButton("the trials", 2),
                  },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 py-3 sm:grid-cols-[13rem_minmax(0,1fr)_auto]"
                  >
                    <dt className="text-[var(--q-text-secondary)] max-sm:col-span-2">{row.label}</dt>
                    <dd className="q-num min-w-0 break-words font-medium">{row.value}</dd>
                    <dd>{row.edit}</dd>
                  </div>
                ))}
              </dl>

              <div>
                <h3 className="text-base">What happens after you create it</h3>
                <ol className="mt-2 grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
                  {NEXT_STEPS.map((item) => (
                    <li key={item.step} className="border-t-4 border-[var(--q-track)] pt-2">
                      <strong className="q-display block font-semibold">{STEP_LABELS[item.step]}</strong>
                      <span className="text-[var(--q-text-secondary)]">{item.note}</span>
                    </li>
                  ))}
                </ol>
                {preview && (
                  <p className="q-num mt-4 text-xs text-[var(--q-text-secondary)]">
                    Fingerprint of these settings: {preview.config_hash.slice(0, 12)}
                  </p>
                )}
              </div>
            </>
          )}

          {stepError && <InlineAlert tone="negative">{stepError}</InlineAlert>}

          {apiIssues.length > 0 && (
            <InlineAlert tone="negative" title="These tickers cannot be used">
              <ul className="list-disc pl-5">
                {apiIssues.map((issue, idx) => (
                  <li key={`${issue.code}-${issue.ticker ?? idx}`}>{issueSentence(issue)}</li>
                ))}
              </ul>
            </InlineAlert>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--q-rule)] pt-4">
            {stepIdx > 0 ? (
              <Button disabled={submitting} onClick={() => goTo(stepIdx - 1)}>
                Back
              </Button>
            ) : (
              <span />
            )}
            {stepIdx === 0 && (
              <Button variant="primary" onClick={handleNextFromTemplate}>
                Next: tickers
              </Button>
            )}
            {stepIdx === 1 && (
              <Button variant="primary" loading={submitting} onClick={() => void handleNextFromUniverse()}>
                Next: name and settings
              </Button>
            )}
            {stepIdx === 2 && (
              <Button variant="primary" onClick={handleNextFromParams}>
                Next: review
              </Button>
            )}
            {stepIdx === 3 && (
              <Button
                variant="primary"
                leftIcon={<Plus className="h-4 w-4" />}
                loading={submitting}
                onClick={() => void handleCreate()}
              >
                Create strategy
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title="Start over?"
        body="Everything you filled in on these four steps is cleared."
        confirmLabel="Start over"
        destructive
        onConfirm={resetWizardNow}
      />
    </div>
  );
}
