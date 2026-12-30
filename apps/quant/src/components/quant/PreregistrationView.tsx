import { useEffect, useId, useMemo, useState } from "react";
import { Lock, Plus, X } from "lucide-react";
import { quantSend } from "@/api/client";
import type { DeploymentOut, PreregistrationIn, PreregistrationRulesOut } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Facts } from "@/components/ui/Facts";
import { Field } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/States";
import { B2_SECTIONS } from "@/lib/analytics";
import { fmtDate, fmtNum, fmtPct } from "@/lib/format";
import { gateLabel } from "@/lib/gates";
import { sameParamValue, validateNumberString } from "@/lib/params-schema";

export interface PreregDraftState {
  hypothesis: string;
  metrics: string[];
  maxDdText: string;
  publishedSharpeText: string;
  publishedSource: string;
  gateDrafts: Record<string, string>;
}

const DEFAULT_PREREG_METRICS = ["return_risk.sharpe", "drawdown.max_dd"];

const ALL_B2_METRIC_OPTIONS = B2_SECTIONS.flatMap((section) =>
  section.fields.map((field) => ({
    path: field.path,
    label: field.label,
    sectionTitle: section.title,
  })),
);

const B2_LABEL_BY_PATH = new Map(ALL_B2_METRIC_OPTIONS.map((opt) => [opt.path, opt.label]));

export function buildInitialPreregDraft(rules: PreregistrationRulesOut): PreregDraftState {
  return {
    hypothesis: "",
    metrics: [...DEFAULT_PREREG_METRICS],
    maxDdText: "",
    publishedSharpeText: "",
    publishedSource: "",
    gateDrafts: Object.fromEntries(Object.entries(rules.gate_defaults).map(([k, v]) => [k, String(v)])),
  };
}

export function isPreregDraftDirty(
  draft: PreregDraftState | null | undefined,
  rules: PreregistrationRulesOut,
): boolean {
  if (!draft) return false;
  if (draft.hypothesis.trim().length > 0) return true;
  if (draft.maxDdText.trim().length > 0) return true;
  if (draft.publishedSharpeText.trim().length > 0) return true;
  if (draft.publishedSource.trim().length > 0) return true;
  if (
    draft.metrics.length !== DEFAULT_PREREG_METRICS.length ||
    draft.metrics.some((m, i) => m !== DEFAULT_PREREG_METRICS[i])
  ) {
    return true;
  }
  return Object.entries(rules.gate_defaults).some(([k, v]) => (draft.gateDrafts[k] ?? String(v)).trim() !== String(v));
}

export interface PreregistrationViewProps {
  deployment: DeploymentOut;
  rules: PreregistrationRulesOut;
  onUpdated: (updated: DeploymentOut) => void;
  disabled?: boolean;
  draft?: PreregDraftState;
  onDraftChange?: (next: PreregDraftState) => void;
}

export function PreregistrationView({
  deployment,
  rules,
  onUpdated,
  disabled = false,
  draft: controlledDraft,
  onDraftChange,
}: PreregistrationViewProps) {
  const idPrefix = useId();
  const existing = deployment.current_version.preregistration;
  const lockedAt = deployment.current_version.preregistered_at;

  const [localDraft, setLocalDraft] = useState<PreregDraftState>(
    () => controlledDraft ?? buildInitialPreregDraft(rules),
  );
  const draft = controlledDraft ?? localDraft;

  const updateDraft = (patch: Partial<PreregDraftState>) => {
    const next = { ...draft, ...patch };
    setLocalDraft(next);
    onDraftChange?.(next);
  };

  useEffect(() => {
    if (controlledDraft) {
      setLocalDraft(controlledDraft);
    }
  }, [controlledDraft]);

  const [metricQuery, setMetricQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendingPayload, setPendingPayload] = useState<PreregistrationIn | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const matchingMetricOptions = useMemo(() => {
    const q = metricQuery.trim().toLowerCase();
    const unselected = ALL_B2_METRIC_OPTIONS.filter((opt) => !draft.metrics.includes(opt.path));
    if (!q) return unselected.slice(0, 8);
    return unselected
      .filter(
        (opt) =>
          opt.label.toLowerCase().includes(q) ||
          opt.path.toLowerCase().includes(q) ||
          opt.sectionTitle.toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [draft.metrics, metricQuery]);

  if (existing) {
    const metrics = Array.isArray(existing.metrics) ? (existing.metrics as string[]) : [];
    const gates =
      existing.gates && typeof existing.gates === "object" ? (existing.gates as Record<string, number>) : {};
    const maxDd = typeof existing.max_drawdown_limit === "number" ? existing.max_drawdown_limit : null;
    const pubSharpe = typeof existing.published_sharpe === "number" ? existing.published_sharpe : null;
    const pubSource = typeof existing.published_source === "string" ? existing.published_source : null;

    return (
      <Card>
        <CardHeader
          title="What you wrote down"
          description={`Locked for version ${deployment.current_version.version}${lockedAt ? ` on ${fmtDate(lockedAt)}` : ""}. Nobody can change it, so the test stays honest.`}
        />
        <CardContent className="space-y-5">
          <blockquote className="max-w-prose border-l-4 border-[var(--q-track)] pl-4 whitespace-pre-wrap">
            {String(existing.hypothesis ?? "—")}
          </blockquote>
          <Facts
            className="sm:grid-cols-3"
            items={[
              { label: "Deepest fall you accept", value: maxDd !== null ? fmtPct(maxDd) : "—" },
              { label: "Published Sharpe", value: pubSharpe !== null ? fmtNum(pubSharpe, 2) : "Not given" },
              { label: "Source", value: pubSource || "—" },
            ]}
          />
          <div>
            <h3 className="text-base">Numbers you will judge it by</h3>
            <ul className="mt-1 list-disc pl-5">
              {metrics.map((metric) => (
                <li key={metric}>
                  {B2_LABEL_BY_PATH.get(metric) ?? metric}{" "}
                  <span className="q-num text-xs break-all text-[var(--q-text-secondary)]">{metric}</span>
                </li>
              ))}
            </ul>
          </div>
          {Object.keys(gates).length > 0 && (
            <div>
              <h3 className="text-base">Pass marks you made stricter</h3>
              <dl className="mt-1 divide-y divide-[var(--q-rule)]">
                {Object.entries(gates).map(([key, value]) => (
                  <div key={key} className="flex justify-between gap-6 py-1.5">
                    <dt>{gateLabel(key)}</dt>
                    <dd className="q-num font-medium">{fmtNum(value, 3)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  const addMetric = (path: string) => {
    const cleaned = path.trim();
    if (!cleaned || draft.metrics.includes(cleaned)) return;
    if (draft.metrics.length >= rules.max_metrics) {
      setError(`You can choose at most ${rules.max_metrics} numbers.`);
      return;
    }
    setError(null);
    updateDraft({ metrics: [...draft.metrics, cleaned] });
    setMetricQuery("");
  };

  const removeMetric = (path: string) => {
    updateDraft({ metrics: draft.metrics.filter((m) => m !== path) });
  };

  const validateAndPrepare = () => {
    setError(null);
    const trimmedHyp = draft.hypothesis.trim();
    if (trimmedHyp.length < rules.hypothesis_min || draft.hypothesis.length > rules.hypothesis_max) {
      setError(`Write a hypothesis between ${rules.hypothesis_min} and ${rules.hypothesis_max} characters.`);
      return;
    }

    const metrics = draft.metrics.map((m) => m.trim()).filter(Boolean);
    if (metrics.length === 0 || metrics.length > rules.max_metrics) {
      setError(`Choose 1 to ${rules.max_metrics} different numbers to judge it by.`);
      return;
    }
    if (metrics.some((m) => m.length > rules.metric_name_max) || new Set(metrics).size !== metrics.length) {
      setError(`Each number can appear once, with a name of at most ${rules.metric_name_max} characters.`);
      return;
    }

    const ddRes = validateNumberString(draft.maxDdText, {
      label: "Deepest fall you accept",
      required: true,
      above: 0,
      max: 1,
    });
    if (ddRes.error || ddRes.value === null) {
      setError(ddRes.error || "Deepest fall you accept is required.");
      return;
    }

    const sharpeRes = validateNumberString(draft.publishedSharpeText, {
      label: "Published Sharpe",
      required: false,
      above: 0,
      max: 5,
    });
    if (sharpeRes.error) {
      setError(sharpeRes.error);
      return;
    }
    const cleanSource = draft.publishedSource.trim();
    if ((sharpeRes.value === null) !== (cleanSource === "")) {
      setError("Fill in both the published Sharpe and its source, or leave both empty.");
      return;
    }
    if (cleanSource.length > rules.source_max) {
      setError(`The source can have at most ${rules.source_max} characters.`);
      return;
    }

    const tightenedGates: Record<string, number> = {};
    for (const [key, fallback] of Object.entries(rules.gate_defaults)) {
      const direction = rules.gate_directions[key] ?? "min";
      const raw = draft.gateDrafts[key] ?? String(fallback);
      const res = validateNumberString(raw, {
        label: gateLabel(key),
        required: true,
        min: direction === "min" ? fallback : null,
        max: direction === "max" ? fallback : null,
      });
      if (res.error || res.value === null) {
        setError(
          direction === "min"
            ? `${gateLabel(key)} can only get stricter: ${fallback} or higher.`
            : `${gateLabel(key)} can only get stricter: ${fallback} or lower.`,
        );
        return;
      }
      if (!sameParamValue(res.value, fallback)) {
        tightenedGates[key] = res.value;
      }
    }

    const payload: PreregistrationIn = {
      hypothesis: draft.hypothesis,
      metrics,
      gates: tightenedGates,
      max_drawdown_limit: ddRes.value,
      ...(sharpeRes.value !== null ? { published_sharpe: sharpeRes.value, published_source: cleanSource } : {}),
    };
    setPendingPayload(payload);
  };

  const commitPreregistration = async () => {
    if (!pendingPayload) return;
    setSubmitting(true);
    setError(null);
    const res = await quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(deployment.id)}/preregistration`, {
      method: "PUT",
      json: pendingPayload,
    });
    setSubmitting(false);
    setPendingPayload(null);
    if (!res.ok || !res.data) {
      setError(res.message || "Could not lock it.");
      return;
    }
    onUpdated(res.data);
  };

  const canAddCustomMetric =
    metricQuery.trim().length > 0 &&
    /^[a-z0-9_.]+$/i.test(metricQuery.trim()) &&
    !draft.metrics.includes(metricQuery.trim());

  const version = deployment.current_version.version;

  return (
    <>
      <Card>
        <CardHeader
          title="What do you expect, and why?"
          description={`Write this down before the first test of version ${version}. Once locked it cannot be changed, so you cannot move the goalposts after you see the result.`}
        />
        <CardContent className="space-y-6">
          <div>
            <label htmlFor={`${idPrefix}-hypothesis`} className="block text-sm font-semibold">
              Hypothesis
            </label>
            <textarea
              id={`${idPrefix}-hypothesis`}
              rows={5}
              disabled={disabled}
              minLength={rules.hypothesis_min}
              maxLength={rules.hypothesis_max}
              value={draft.hypothesis}
              onChange={(e) => updateDraft({ hypothesis: e.target.value })}
              aria-describedby={`${idPrefix}-hypothesis-hint`}
              className="q-field mt-1 w-full p-3"
            />
            <p id={`${idPrefix}-hypothesis-hint`} className="mt-1 text-xs text-[var(--q-text-secondary)]">
              Why should this make money, why should it keep working, and what would prove you wrong?{" "}
              <span className="q-num">
                {draft.hypothesis.trim().length} of {rules.hypothesis_max} characters, at least {rules.hypothesis_min}.
              </span>
            </p>
          </div>

          <Field
            id={`${idPrefix}-max-dd`}
            label="Deepest fall you accept"
            hint="As a fraction from the highest point: 0.25 means 25%. The test fails if it falls further."
            inputMode="decimal"
            numeric
            className="max-w-sm"
            disabled={disabled}
            value={draft.maxDdText}
            onValueChange={(maxDdText) => updateDraft({ maxDdText })}
          />

          <div>
            <label htmlFor={`${idPrefix}-metric-search`} className="block text-sm font-semibold">
              Numbers you will judge it by ({draft.metrics.length} of {rules.max_metrics})
            </label>
            {draft.metrics.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-2">
                {draft.metrics.map((metric) => {
                  const friendly = B2_LABEL_BY_PATH.get(metric);
                  return (
                    <li
                      key={metric}
                      title={metric}
                      className="inline-flex min-h-9 items-center gap-1 bg-[var(--q-bg-hover)] pl-3 text-sm font-medium"
                    >
                      {friendly ?? metric}
                      {!disabled && (
                        <button
                          type="button"
                          aria-label={`Remove ${friendly ?? metric}`}
                          onClick={() => removeMetric(metric)}
                          className="grid h-9 w-9 cursor-pointer place-items-center hover:bg-[var(--q-bg-surface)]"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                id={`${idPrefix}-metric-search`}
                type="search"
                spellCheck={false}
                disabled={disabled}
                value={metricQuery}
                onChange={(e) => setMetricQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const first = matchingMetricOptions[0];
                    if (first) addMetric(first.path);
                    else if (canAddCustomMetric) addMetric(metricQuery);
                  }
                }}
                placeholder="Find another, such as Sortino"
                className="q-field h-11 min-w-0 flex-1 basis-56 px-3"
              />
              {canAddCustomMetric && (
                <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => addMetric(metricQuery)}>
                  Add &ldquo;{metricQuery.trim()}&rdquo;
                </Button>
              )}
            </div>
            {!disabled && matchingMetricOptions.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                {matchingMetricOptions.map((opt) => (
                  <button
                    key={opt.path}
                    type="button"
                    title={opt.path}
                    onClick={() => addMetric(opt.path)}
                    className="inline-flex min-h-8 cursor-pointer items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <details open={draft.publishedSharpeText !== "" || draft.publishedSource !== "" || undefined}>
            <summary className="min-h-6 cursor-pointer text-sm font-semibold">
              Did you get the idea from a paper or a book? (optional)
            </summary>
            <div className="mt-3 grid gap-x-6 gap-y-5 sm:grid-cols-2">
              <Field
                id={`${idPrefix}-pub-sharpe`}
                label="Published Sharpe"
                hint="Above 0, up to 5. The test expects half of it, because published results shrink."
                inputMode="decimal"
                numeric
                disabled={disabled}
                value={draft.publishedSharpeText}
                onValueChange={(publishedSharpeText) => updateDraft({ publishedSharpeText })}
              />
              <Field
                id={`${idPrefix}-pub-source`}
                label="Source"
                hint="The paper or book that reports it."
                maxLength={rules.source_max}
                disabled={disabled}
                value={draft.publishedSource}
                onValueChange={(publishedSource) => updateDraft({ publishedSource })}
              />
            </div>
          </details>

          <details>
            <summary className="min-h-6 cursor-pointer text-sm font-semibold">
              Make the pass marks stricter (optional)
            </summary>
            <p className="mt-1 text-[var(--q-text-secondary)]">You can make a pass mark harder, never easier.</p>
            <div className="mt-3 grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-3">
              {Object.entries(rules.gate_defaults).map(([key, fallback]) => (
                <Field
                  key={key}
                  id={`${idPrefix}-gate-${key}`}
                  label={gateLabel(key)}
                  hint={
                    (rules.gate_directions[key] ?? "min") === "max" ? `${fallback} or lower.` : `${fallback} or higher.`
                  }
                  inputMode="decimal"
                  numeric
                  disabled={disabled}
                  value={draft.gateDrafts[key] ?? String(fallback)}
                  onValueChange={(next) => updateDraft({ gateDrafts: { ...draft.gateDrafts, [key]: next } })}
                />
              ))}
            </div>
          </details>

          {error && <InlineAlert tone="negative">{error}</InlineAlert>}

          <Button
            variant="primary"
            leftIcon={<Lock className="h-4 w-4" />}
            disabled={disabled}
            onClick={validateAndPrepare}
          >
            Lock it for version {version}
          </Button>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(pendingPayload)}
        onOpenChange={(open) => {
          if (!open) setPendingPayload(null);
        }}
        title={`Lock this for version ${version}?`}
        body="Your hypothesis, the numbers you judge it by, the deepest fall and any stricter pass marks are saved once. They can never be changed for this version."
        confirmLabel="Lock it"
        destructive={false}
        loading={submitting}
        onConfirm={commitPreregistration}
      />
    </>
  );
}
