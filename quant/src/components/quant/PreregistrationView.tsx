import { useEffect, useId, useMemo, useState } from "react";
import { Lock, Plus, Search, X } from "lucide-react";
import { quantSend } from "@/api/client";
import type {
  DeploymentOut,
  PreregistrationIn,
  PreregistrationRulesOut,
} from "@/api/types";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { InlineAlert } from "@/components/ui/States";
import { B2_SECTIONS } from "@/lib/analytics";
import { fmtDate, fmtNum, fmtPct, humanize } from "@/lib/format";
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
  }))
);

const B2_LABEL_BY_PATH = new Map(
  ALL_B2_METRIC_OPTIONS.map((opt) => [opt.path, opt.label])
);

export function buildInitialPreregDraft(rules: PreregistrationRulesOut): PreregDraftState {
  return {
    hypothesis: "",
    metrics: [...DEFAULT_PREREG_METRICS],
    maxDdText: "",
    publishedSharpeText: "",
    publishedSource: "",
    gateDrafts: Object.fromEntries(
      Object.entries(rules.gate_defaults).map(([k, v]) => [k, String(v)])
    ),
  };
}

export function isPreregDraftDirty(
  draft: PreregDraftState | null | undefined,
  rules: PreregistrationRulesOut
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
  return Object.entries(rules.gate_defaults).some(
    ([k, v]) => (draft.gateDrafts[k] ?? String(v)).trim() !== String(v)
  );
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

  const [localDraft, setLocalDraft] = useState<PreregDraftState>(() =>
    controlledDraft ?? buildInitialPreregDraft(rules)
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
    const unselected = ALL_B2_METRIC_OPTIONS.filter(
      (opt) => !draft.metrics.includes(opt.path)
    );
    if (!q) return unselected.slice(0, 8);
    return unselected
      .filter(
        (opt) =>
          opt.label.toLowerCase().includes(q) ||
          opt.path.toLowerCase().includes(q) ||
          opt.sectionTitle.toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [draft.metrics, metricQuery]);

  if (existing) {
    const metrics = Array.isArray(existing.metrics) ? (existing.metrics as string[]) : [];
    const gates =
      existing.gates && typeof existing.gates === "object"
        ? (existing.gates as Record<string, number>)
        : {};
    const maxDd =
      typeof existing.max_drawdown_limit === "number" ? existing.max_drawdown_limit : null;
    const pubSharpe =
      typeof existing.published_sharpe === "number" ? existing.published_sharpe : null;
    const pubSource =
      typeof existing.published_source === "string" ? existing.published_source : null;

    return (
      <div className="space-y-4">
        <InlineAlert tone="positive" title="Pre-registration locked (write-once)">
          This version (v{deployment.current_version.version}) is pre-registered
          {lockedAt ? ` as of ${fmtDate(lockedAt)}` : ""}. A pre-registration is written once and
          can never be replaced.
        </InlineAlert>

        <div className="space-y-3 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] p-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
              Hypothesis
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--q-text-primary)]">
              {String(existing.hypothesis ?? "—")}
            </p>
          </div>

          <div className="grid gap-3 border-t border-[var(--q-border-subtle)] pt-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Max drawdown limit
              </p>
              <p className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                {maxDd !== null ? fmtPct(maxDd) : "—"}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Published Sharpe
              </p>
              <p className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                {pubSharpe !== null ? fmtNum(pubSharpe, 2) : "Not stated"}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Published source
              </p>
              <p className="mt-0.5 text-sm text-[var(--q-text-primary)]">
                {pubSource || "—"}
              </p>
            </div>
          </div>

          <div className="border-t border-[var(--q-border-subtle)] pt-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
              Committed metrics ({metrics.length})
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {metrics.map((metric) => {
                const friendly = B2_LABEL_BY_PATH.get(metric);
                return (
                  <Badge key={metric} tone="neutral">
                    {friendly ? `${friendly} · ` : ""}
                    <span className="q-num">{metric}</span>
                  </Badge>
                );
              })}
            </div>
          </div>

          {Object.keys(gates).length > 0 && (
            <div className="border-t border-[var(--q-border-subtle)] pt-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Tightened gate overrides
              </p>
              <dl className="mt-1.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {Object.entries(gates).map(([key, value]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between rounded-[var(--q-radius-sm)] bg-[var(--q-bg-inset)] px-2.5 py-1.5 text-xs"
                  >
                    <dt className="text-[var(--q-text-secondary)]">{humanize(key)}</dt>
                    <dd className="q-num font-medium text-[var(--q-text-primary)]">
                      {fmtNum(value, 3)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
      </div>
    );
  }

  const addMetric = (path: string) => {
    const cleaned = path.trim();
    if (!cleaned || draft.metrics.includes(cleaned)) return;
    if (draft.metrics.length >= rules.max_metrics) {
      setError(`You can commit at most ${rules.max_metrics} metrics.`);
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
    if (
      trimmedHyp.length < rules.hypothesis_min ||
      draft.hypothesis.length > rules.hypothesis_max
    ) {
      setError(
        `Write a hypothesis between ${rules.hypothesis_min} and ${rules.hypothesis_max} characters.`
      );
      return;
    }

    const metrics = draft.metrics.map((m) => m.trim()).filter(Boolean);
    if (metrics.length === 0 || metrics.length > rules.max_metrics) {
      setError(`Select 1 to ${rules.max_metrics} distinct metrics to judge.`);
      return;
    }
    if (
      metrics.some((m) => m.length > rules.metric_name_max) ||
      new Set(metrics).size !== metrics.length
    ) {
      setError(
        `Metric names must be distinct and at most ${rules.metric_name_max} characters each.`
      );
      return;
    }

    const ddRes = validateNumberString(draft.maxDdText, {
      label: "Max drawdown limit",
      required: true,
      above: 0,
      max: 1,
    });
    if (ddRes.error || ddRes.value === null) {
      setError(ddRes.error || "Max drawdown limit is required.");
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
      setError("Provide Published Sharpe and Published source together, or leave both empty.");
      return;
    }
    if (cleanSource.length > rules.source_max) {
      setError(`Published source must be at most ${rules.source_max} characters.`);
      return;
    }

    const tightenedGates: Record<string, number> = {};
    for (const [key, fallback] of Object.entries(rules.gate_defaults)) {
      const direction = rules.gate_directions[key] ?? "min";
      const raw = draft.gateDrafts[key] ?? String(fallback);
      const res = validateNumberString(raw, {
        label: humanize(key),
        required: true,
        min: direction === "min" ? fallback : null,
        max: direction === "max" ? fallback : null,
      });
      if (res.error || res.value === null) {
        setError(
          direction === "min"
            ? `${humanize(key)} may only be tightened (at least ${fallback}).`
            : `${humanize(key)} may only be tightened (at most ${fallback}).`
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
      ...(sharpeRes.value !== null
        ? { published_sharpe: sharpeRes.value, published_source: cleanSource }
        : {}),
    };
    setPendingPayload(payload);
  };

  const commitPreregistration = async () => {
    if (!pendingPayload) return;
    setSubmitting(true);
    setError(null);
    const res = await quantSend<DeploymentOut>(
      `/deployments/${encodeURIComponent(deployment.id)}/preregistration`,
      { method: "PUT", json: pendingPayload }
    );
    setSubmitting(false);
    setPendingPayload(null);
    if (!res.ok || !res.data) {
      setError(res.message || "Could not save pre-registration.");
      return;
    }
    onUpdated(res.data);
  };

  const canAddCustomMetric =
    metricQuery.trim().length > 0 &&
    /^[a-z0-9_.]+$/i.test(metricQuery.trim()) &&
    !draft.metrics.includes(metricQuery.trim());

  return (
    <div className="space-y-4">
      <InlineAlert tone="warning" title="Write once before your first backtest">
        Commit your hypothesis, judged metrics, and max drawdown gate for v
        {deployment.current_version.version}. Once saved, it is frozen on the server and can never
        be overwritten.
      </InlineAlert>

      <div className="space-y-4 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] p-4">
        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-hypothesis`}
            className="block text-xs font-medium text-[var(--q-text-secondary)]"
          >
            Hypothesis
          </label>
          <textarea
            id={`${idPrefix}-hypothesis`}
            rows={4}
            disabled={disabled}
            minLength={rules.hypothesis_min}
            maxLength={rules.hypothesis_max}
            value={draft.hypothesis}
            onChange={(e) => updateDraft({ hypothesis: e.target.value })}
            placeholder="Describe the economic edge, why it should persist out of sample, and what would falsify it…"
            className="w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] p-2.5 text-sm text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
          />
          <p className="q-num text-[11px] text-[var(--q-text-muted)]">
            {draft.hypothesis.trim().length} / {rules.hypothesis_max} chars (minimum{" "}
            {rules.hypothesis_min})
          </p>
        </div>

        {/* Searchable Diagnostic Metric Chip Picker (R5) */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label
              htmlFor={`${idPrefix}-metric-search`}
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Committed diagnostic metrics ({draft.metrics.length} / {rules.max_metrics})
            </label>
            <span className="text-[11px] text-[var(--q-text-muted)]">
              Compared directly against backtest and holdout outcomes.
            </span>
          </div>

          {draft.metrics.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {draft.metrics.map((metric) => {
                const friendly = B2_LABEL_BY_PATH.get(metric);
                return (
                  <span
                    key={metric}
                    className="inline-flex items-center gap-1.5 rounded-[var(--q-radius-full)] border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] px-2.5 py-1 text-xs text-[var(--q-text-primary)]"
                  >
                    {friendly && <span className="font-medium">{friendly}</span>}
                    <span className="q-num text-[11px] text-[var(--q-text-secondary)]">
                      {metric}
                    </span>
                    {!disabled && (
                      <button
                        type="button"
                        aria-label={`Remove ${friendly ?? metric}`}
                        onClick={() => removeMetric(metric)}
                        className="rounded p-0.5 text-[var(--q-text-muted)] hover:text-[var(--q-text-primary)] cursor-pointer"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--q-text-muted)]"
                aria-hidden="true"
              />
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
                placeholder="Search diagnostic metrics (e.g. Sortino,SPY correlation, IC, ulcer)…"
                className="h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] pl-8 pr-3 text-xs text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
              />
            </div>
            {canAddCustomMetric && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => addMetric(metricQuery)}
              >
                Add &ldquo;{metricQuery.trim()}&rdquo;
              </Button>
            )}
          </div>

          {!disabled && matchingMetricOptions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {matchingMetricOptions.map((opt) => (
                <button
                  key={opt.path}
                  type="button"
                  onClick={() => addMetric(opt.path)}
                  className="inline-flex items-center gap-1 rounded-[var(--q-radius-full)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-2.5 py-0.5 text-[11px] text-[var(--q-text-secondary)] transition-colors hover:border-[var(--q-border-strong)] hover:text-[var(--q-text-primary)] cursor-pointer"
                >
                  <Plus className="h-3 w-3 text-[var(--q-accent)]" aria-hidden="true" />
                  <span>{opt.label}</span>
                  <span className="q-num text-[10px] text-[var(--q-text-muted)]">({opt.path})</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid gap-3.5 sm:grid-cols-3">
          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-max-dd`}
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Max drawdown limit (required)
            </label>
            <input
              id={`${idPrefix}-max-dd`}
              type="text"
              inputMode="decimal"
              disabled={disabled}
              placeholder="0.25"
              value={draft.maxDdText}
              onChange={(e) => updateDraft({ maxDdText: e.target.value })}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
            />
            <p className="text-[11px] text-[var(--q-text-muted)]">
              Maximum acceptable peak-to-trough loss fraction in (0, 1], e.g. 0.25 for 25%.
            </p>
          </div>

          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-pub-sharpe`}
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Published Sharpe (optional)
            </label>
            <input
              id={`${idPrefix}-pub-sharpe`}
              type="text"
              inputMode="decimal"
              disabled={disabled}
              placeholder="0.80"
              value={draft.publishedSharpeText}
              onChange={(e) => updateDraft({ publishedSharpeText: e.target.value })}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
            />
            <p className="text-[11px] text-[var(--q-text-muted)]">
              Literature Sharpe in (0, 5]; judged at 50% post-publication haircut.
            </p>
          </div>

          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-pub-source`}
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Published source (optional)
            </label>
            <input
              id={`${idPrefix}-pub-source`}
              type="text"
              maxLength={rules.source_max}
              disabled={disabled}
              placeholder="Moskowitz et al. (2012)"
              value={draft.publishedSource}
              onChange={(e) => updateDraft({ publishedSource: e.target.value })}
              className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
            />
            <p className="text-[11px] text-[var(--q-text-muted)]">
              Paper or book reporting the published Sharpe.
            </p>
          </div>
        </div>

        <details className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
          <summary className="cursor-pointer text-xs font-semibold text-[var(--q-text-primary)]">
            Tighten validation gates (optional)
          </summary>
          <p className="mt-1 text-[11px] text-[var(--q-text-muted)]">
            Gates may only be tightened beyond defaults (`min` gates may rise; `max` gates may
            fall).
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(rules.gate_defaults).map(([key, fallback]) => {
              const dir = rules.gate_directions[key] ?? "min";
              const gateId = `${idPrefix}-gate-${key}`;
              return (
                <div key={key} className="space-y-1">
                  <label
                    htmlFor={gateId}
                    className="block text-xs font-medium text-[var(--q-text-secondary)]"
                  >
                    {humanize(key)}
                  </label>
                  <input
                    id={gateId}
                    type="text"
                    inputMode="decimal"
                    disabled={disabled}
                    value={draft.gateDrafts[key] ?? String(fallback)}
                    onChange={(e) =>
                      updateDraft({
                        gateDrafts: { ...draft.gateDrafts, [key]: e.target.value },
                      })
                    }
                    className="q-num h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)]"
                  />
                  <p className="q-num text-[10px] text-[var(--q-text-muted)]">
                    {dir === "max"
                      ? `≤ ${fallback} (lower is tighter)`
                      : `≥ ${fallback} (higher is tighter)`}
                  </p>
                </div>
              );
            })}
          </div>
        </details>

        {error && <InlineAlert tone="negative">{error}</InlineAlert>}

        <div className="flex justify-end">
          <Button
            variant="primary"
            leftIcon={<Lock className="h-4 w-4" />}
            disabled={disabled}
            onClick={validateAndPrepare}
          >
            Pre-register v{deployment.current_version.version}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingPayload)}
        onOpenChange={(open) => {
          if (!open) setPendingPayload(null);
        }}
        title={`Pre-register v${deployment.current_version.version}?`}
        body="The hypothesis, committed metrics, max drawdown limit, and tightened gates are written once and can never be replaced."
        confirmLabel="Pre-register"
        destructive={false}
        loading={submitting}
        onConfirm={commitPreregistration}
      />
    </div>
  );
}
