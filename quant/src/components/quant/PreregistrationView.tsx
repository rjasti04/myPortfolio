import { useId, useState } from "react";
import { Lock } from "lucide-react";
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
import { fmtDate, fmtNum, fmtPct, humanize } from "@/lib/format";
import { sameParamValue, validateNumberString } from "@/lib/params-schema";

export interface PreregistrationViewProps {
  deployment: DeploymentOut;
  rules: PreregistrationRulesOut;
  onUpdated: (updated: DeploymentOut) => void;
  disabled?: boolean;
}

export function PreregistrationView({
  deployment,
  rules,
  onUpdated,
  disabled = false,
}: PreregistrationViewProps) {
  const idPrefix = useId();
  const existing = deployment.current_version.preregistration;
  const lockedAt = deployment.current_version.preregistered_at;

  const [hypothesis, setHypothesis] = useState("");
  const [metricsText, setMetricsText] = useState("return_risk.sharpe\nreturn_risk.max_drawdown");
  const [maxDdText, setMaxDdText] = useState("");
  const [publishedSharpeText, setPublishedSharpeText] = useState("");
  const [publishedSource, setPublishedSource] = useState("");
  const [gateDrafts, setGateDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(rules.gate_defaults).map(([k, v]) => [k, String(v)])
    )
  );
  const [error, setError] = useState<string | null>(null);
  const [pendingPayload, setPendingPayload] = useState<PreregistrationIn | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
              {metrics.map((metric) => (
                <Badge key={metric} tone="neutral">
                  <span className="q-num">{metric}</span>
                </Badge>
              ))}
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

  const validateAndPrepare = () => {
    setError(null);
    const trimmedHyp = hypothesis.trim();
    if (trimmedHyp.length < rules.hypothesis_min || hypothesis.length > rules.hypothesis_max) {
      setError(
        `Write a hypothesis between ${rules.hypothesis_min} and ${rules.hypothesis_max} characters.`
      );
      return;
    }

    const metrics = metricsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (metrics.length === 0 || metrics.length > rules.max_metrics) {
      setError(`List 1 to ${rules.max_metrics} distinct metric names, one per line.`);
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

    const ddRes = validateNumberString(maxDdText, {
      label: "Max drawdown limit",
      required: true,
      above: 0,
      max: 1,
    });
    if (ddRes.error || ddRes.value === null) {
      setError(ddRes.error || "Max drawdown limit is required.");
      return;
    }

    const sharpeRes = validateNumberString(publishedSharpeText, {
      label: "Published Sharpe",
      required: false,
      above: 0,
      max: 5,
    });
    if (sharpeRes.error) {
      setError(sharpeRes.error);
      return;
    }
    const cleanSource = publishedSource.trim();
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
      const raw = gateDrafts[key] ?? String(fallback);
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
      hypothesis,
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
            value={hypothesis}
            onChange={(e) => setHypothesis(e.target.value)}
            placeholder="Describe the economic edge, why it should persist out of sample, and what would falsify it…"
            className="w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] p-2.5 text-sm text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
          />
          <p className="q-num text-[11px] text-[var(--q-text-muted)]">
            {hypothesis.trim().length} / {rules.hypothesis_max} chars (minimum{" "}
            {rules.hypothesis_min})
          </p>
        </div>

        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-metrics`}
            className="block text-xs font-medium text-[var(--q-text-secondary)]"
          >
            Metrics judged (one per line)
          </label>
          <textarea
            id={`${idPrefix}-metrics`}
            rows={3}
            spellCheck={false}
            disabled={disabled}
            value={metricsText}
            onChange={(e) => setMetricsText(e.target.value)}
            className="q-num w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] p-2.5 text-sm text-[var(--q-text-primary)]"
          />
          <p className="text-[11px] text-[var(--q-text-muted)]">
            Up to {rules.max_metrics} distinct B2 metric identifiers.
          </p>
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
              value={maxDdText}
              onChange={(e) => setMaxDdText(e.target.value)}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
            />
            <p className="text-[11px] text-[var(--q-text-muted)]">
              Fraction in (0, 1], e.g. 0.25 for 25%.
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
              value={publishedSharpeText}
              onChange={(e) => setPublishedSharpeText(e.target.value)}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
            />
            <p className="text-[11px] text-[var(--q-text-muted)]">
              Literature Sharpe in (0, 5]; paired with source.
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
              value={publishedSource}
              onChange={(e) => setPublishedSource(e.target.value)}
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
                    value={gateDrafts[key] ?? String(fallback)}
                    onChange={(e) =>
                      setGateDrafts((prev) => ({ ...prev, [key]: e.target.value }))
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
