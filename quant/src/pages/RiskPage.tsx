import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  AlertTriangle,
  Check,
  Layers,
  Lock,
  RefreshCw,
  RotateCcw,
  Scale,
  Shield,
  Sliders,
} from "lucide-react";
import { quantSend } from "@/api/client";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type {
  BudgetsIn,
  BudgetsOut,
  GlobalLimitsIn,
  GlobalLimitsOut,
  PortfolioLimitIn,
  PortfolioLimitsOut,
  RiskEventOut,
} from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  DataTable,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  StageBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum, fmtPct, humanize } from "@/lib/format";
import {
  categoryForLimitKey,
  PORTFOLIO_LIMIT_CATEGORIES,
  sameNullableNum,
  validatePortfolioLimitRow,
  type PortfolioLimitCategoryId,
} from "@/lib/portfolio-limits";
import { validateNumberString } from "@/lib/params-schema";

function serializeDetail(detail: unknown): string {
  if (detail === null || detail === undefined) return "—";
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

// --- Sub-panel 1: Account-Wide Dollar Limits ---

function GlobalLimitsPanel({
  data,
  readOnly,
  onSaved,
}: {
  data: GlobalLimitsOut;
  readOnly: boolean;
  onSaved: () => void;
}) {
  const { withStepUp } = useStepUp();
  const { notify } = useToast();
  const row = data.limits;

  const [totalCap, setTotalCap] = useState(
    row ? String(row.total_capital_cap) : ""
  );
  const [maxOrder, setMaxOrder] = useState(
    row ? String(row.max_order_notional) : ""
  );
  const [maxDaily, setMaxDaily] = useState(
    row ? String(row.max_daily_notional) : ""
  );
  const [maxActive, setMaxActive] = useState(
    row ? String(row.max_active_deployments) : ""
  );
  const [volTarget, setVolTarget] = useState(
    row ? String(row.account_vol_target) : "0.1"
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allocShare =
    row && row.total_capital_cap > 0
      ? Math.min(1, data.allocated_total / row.total_capital_cap)
      : null;

  const save = async () => {
    setError(null);
    const moneyOpts = { min: 0.01, max: 10_000_000_000, decimals: 2 };
    const capRes = validateNumberString(totalCap, { ...moneyOpts, label: "Total capital cap ($)" });
    if (capRes.error || capRes.value === null) return setError(capRes.error || "Invalid capital cap.");

    const orderRes = validateNumberString(maxOrder, { ...moneyOpts, label: "Max per order ($)" });
    if (orderRes.error || orderRes.value === null) return setError(orderRes.error || "Invalid order cap.");

    const dailyRes = validateNumberString(maxDaily, { ...moneyOpts, label: "Max traded per day ($)" });
    if (dailyRes.error || dailyRes.value === null) return setError(dailyRes.error || "Invalid daily cap.");

    if (orderRes.value > dailyRes.value) {
      return setError("The per-order cap cannot be above the daily cap.");
    }

    const activeRes = validateNumberString(maxActive, {
      integer: true,
      min: 1,
      max: 50,
      label: "Max active deployments",
    });
    if (activeRes.error || activeRes.value === null) {
      return setError(activeRes.error || "Invalid active deployment cap.");
    }

    const volRes = validateNumberString(volTarget, {
      above: 0,
      max: 0.25,
      decimals: 6,
      label: "Account volatility target",
    });
    if (volRes.error || volRes.value === null) {
      return setError(volRes.error || "Invalid account volatility target.");
    }

    const payload: GlobalLimitsIn = {
      total_capital_cap: capRes.value,
      max_order_notional: orderRes.value,
      max_daily_notional: dailyRes.value,
      max_active_deployments: activeRes.value,
      account_vol_target: volRes.value,
    };

    setSaving(true);
    const res = await withStepUp(() =>
      quantSend<GlobalLimitsOut>("/limits", { method: "PUT", json: payload })
    );
    setSaving(false);
    if (!res) return;
    if (!res.ok) {
      setError(res.message || "Could not save account limits.");
      return;
    }
    notify({ title: "Account limits saved", tone: "positive" });
    onSaved();
  };

  return (
    <Card>
      <CardHeader
        title="Account-Wide Dollar Limits"
        description="Global capital, order/daily notional ceilings, max active deployments, and account annual volatility target."
        icon={<Scale className="h-4 w-4" />}
        meta={row ? undefined : "Not set"}
      />
      <CardContent className="space-y-4">
        {/* Live Utilization Strip */}
        <div className="grid gap-3 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-xs sm:grid-cols-3">
          <div>
            <p className="text-[11px] text-[var(--q-text-muted)]">Capital allocated</p>
            <p className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
              {fmtMoney(data.allocated_total)}
              {row ? ` / ${fmtMoney(row.total_capital_cap)}` : ""}
            </p>
            {allocShare !== null && (
              <progress
                aria-label="Capital allocation utilization"
                value={allocShare}
                max={1}
                className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full accent-[var(--q-accent-fill)]"
              />
            )}
          </div>
          <div>
            <p className="text-[11px] text-[var(--q-text-muted)]">Active deployments</p>
            <p className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
              {data.active_deployments}
              {row ? ` / ${row.max_active_deployments}` : ""}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[var(--q-text-muted)]">Last updated</p>
            <p className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-secondary)]">
              {row?.updated_at ? fmtDate(row.updated_at) : "Never set"}
            </p>
          </div>
        </div>

        {error && <InlineAlert tone="negative">{error}</InlineAlert>}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <label
              htmlFor="gl-total-cap"
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Total capital cap ($)
            </label>
            <input
              id="gl-total-cap"
              type="text"
              inputMode="decimal"
              disabled={readOnly}
              value={totalCap}
              onChange={(e) => setTotalCap(e.target.value)}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] disabled:opacity-60"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="gl-max-order"
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Max per order ($)
            </label>
            <input
              id="gl-max-order"
              type="text"
              inputMode="decimal"
              disabled={readOnly}
              value={maxOrder}
              onChange={(e) => setMaxOrder(e.target.value)}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] disabled:opacity-60"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="gl-max-daily"
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Max traded per day ($)
            </label>
            <input
              id="gl-max-daily"
              type="text"
              inputMode="decimal"
              disabled={readOnly}
              value={maxDaily}
              onChange={(e) => setMaxDaily(e.target.value)}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] disabled:opacity-60"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="gl-max-active"
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Max active deployments
            </label>
            <input
              id="gl-max-active"
              type="text"
              inputMode="numeric"
              disabled={readOnly}
              value={maxActive}
              onChange={(e) => setMaxActive(e.target.value)}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] disabled:opacity-60"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="gl-vol-target"
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Account volatility target
            </label>
            <input
              id="gl-vol-target"
              type="text"
              inputMode="decimal"
              disabled={readOnly}
              value={volTarget}
              onChange={(e) => setVolTarget(e.target.value)}
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] disabled:opacity-60"
            />
            <p className="text-[11px] text-[var(--q-text-muted)]">
              Annualised fraction in (0, 0.25], e.g. 0.10 for 10%.
            </p>
          </div>
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Check className="h-3.5 w-3.5" />}
              loading={saving}
              onClick={() => void save()}
            >
              Save account limits
            </Button>
            <span className="text-[11px] text-[var(--q-text-muted)]">
              Raising any stored ceiling requires Step-Up re-authentication.
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// --- Sub-panel 2: 25-Row C2 Portfolio Risk Matrix ---

function PortfolioLimitsPanel({
  data,
  readOnly,
  onSaved,
}: {
  data: PortfolioLimitsOut;
  readOnly: boolean;
  onSaved: () => void;
}) {
  const { withStepUp } = useStepUp();
  const { notify } = useToast();
  const rows = data.limits;

  const [category, setCategory] = useState<"all" | PortfolioLimitCategoryId>("all");
  const [drafts, setDrafts] = useState<Record<string, { soft: string; hard: string }>>(() => {
    const init: Record<string, { soft: string; hard: string }> = {};
    for (const r of rows) {
      init[r.limit_key] = {
        soft: r.soft === null || r.soft === undefined ? "" : String(r.soft),
        hard: r.hard === null || r.hard === undefined ? "" : String(r.hard),
      };
    }
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const dirtyChanges = useMemo(() => {
    const out: PortfolioLimitIn[] = [];
    for (const r of rows) {
      const d = drafts[r.limit_key];
      if (!d) continue;
      const res = validatePortfolioLimitRow(r, d.soft, d.hard);
      if (!res.error) {
        if (!sameNullableNum(res.soft, r.soft) || !sameNullableNum(res.hard, r.hard)) {
          out.push({ limit_key: r.limit_key, soft: res.soft, hard: res.hard });
        }
      }
    }
    return out;
  }, [drafts, rows]);

  const dirtyCount = useMemo(() => {
    let count = 0;
    for (const r of rows) {
      const d = drafts[r.limit_key];
      if (!d) continue;
      const origSoft = r.soft === null || r.soft === undefined ? "" : String(r.soft);
      const origHard = r.hard === null || r.hard === undefined ? "" : String(r.hard);
      if (d.soft.trim() !== origSoft || d.hard.trim() !== origHard) count += 1;
    }
    return count;
  }, [drafts, rows]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: rows.length };
    for (const r of rows) {
      const cat = categoryForLimitKey(r.limit_key);
      counts[cat] = (counts[cat] ?? 0) + 1;
    }
    return counts;
  }, [rows]);

  const visibleRows = useMemo(
    () =>
      category === "all"
        ? rows
        : rows.filter((r) => categoryForLimitKey(r.limit_key) === category),
    [category, rows]
  );

  const resetUnsaved = () => {
    const next: Record<string, { soft: string; hard: string }> = {};
    for (const r of rows) {
      next[r.limit_key] = {
        soft: r.soft === null || r.soft === undefined ? "" : String(r.soft),
        hard: r.hard === null || r.hard === undefined ? "" : String(r.hard),
      };
    }
    setDrafts(next);
    setRowErrors({});
    setError(null);
  };

  const save = async () => {
    setError(null);
    const nextRowErrors: Record<string, string> = {};
    const changed: PortfolioLimitIn[] = [];

    for (const r of rows) {
      const d = drafts[r.limit_key] ?? { soft: "", hard: "" };
      const res = validatePortfolioLimitRow(r, d.soft, d.hard);
      if (res.error) {
        nextRowErrors[r.limit_key] = res.error;
        continue;
      }
      if (!sameNullableNum(res.soft, r.soft) || !sameNullableNum(res.hard, r.hard)) {
        changed.push({ limit_key: r.limit_key, soft: res.soft, hard: res.hard });
      }
    }

    setRowErrors(nextRowErrors);
    const firstErr = Object.values(nextRowErrors)[0];
    if (firstErr) {
      setError(firstErr);
      return;
    }
    if (changed.length === 0) {
      setError("Nothing changed.");
      return;
    }

    setSaving(true);
    const res = await withStepUp(() =>
      quantSend<PortfolioLimitsOut>("/portfolio-limits", {
        method: "PUT",
        json: { limits: changed },
      })
    );
    setSaving(false);
    if (!res) return;
    if (!res.ok) {
      setError(res.message || "Could not save portfolio limits.");
      return;
    }
    notify({
      title: "Portfolio limits saved",
      description: `Updated ${changed.length} limit ${changed.length === 1 ? "row" : "rows"}.`,
      tone: "positive",
    });
    onSaved();
  };

  if (rows.length === 0) {
    return <EmptyState title="No portfolio limits reported" />;
  }

  return (
    <Card>
      <CardHeader
        title="Portfolio Risk Matrix"
        description="Published defaults are the loosest allowed ceilings. Maximum limits may only tighten downward (> 0); loss triggers only tighten nearer zero (< 0); soft bounds must be tighter than hard bounds."
        icon={<Sliders className="h-4 w-4" />}
        meta={`${rows.length} rules`}
      />
      <CardContent className="space-y-4">
        {/* Category Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter limit categories">
          <button
            type="button"
            aria-pressed={category === "all"}
            onClick={() => setCategory("all")}
            className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              category === "all"
                ? "border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                : "border-[var(--q-border-default)] bg-[var(--q-bg-surface)] text-[var(--q-text-secondary)] hover:bg-[var(--q-bg-subtle)]"
            }`}
          >
            All ({categoryCounts.all ?? 0})
          </button>
          {PORTFOLIO_LIMIT_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              aria-pressed={category === cat.id}
              onClick={() => setCategory(cat.id)}
              className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                category === cat.id
                  ? "border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                  : "border-[var(--q-border-default)] bg-[var(--q-bg-surface)] text-[var(--q-text-secondary)] hover:bg-[var(--q-bg-subtle)]"
              }`}
            >
              {cat.label} ({categoryCounts[cat.id] ?? 0})
            </button>
          ))}
        </div>

        {error && <InlineAlert tone="negative">{error}</InlineAlert>}

        <div className="overflow-x-auto rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)]">
          <table className="w-full border-collapse text-left text-xs">
            <caption className="sr-only">Portfolio risk limits matrix</caption>
            <thead className="bg-[var(--q-bg-inset)] text-[11px] uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
              <tr className="border-b border-[var(--q-border-default)]">
                <th scope="col" className="px-3 py-2">Limit</th>
                <th scope="col" className="px-3 py-2">Direction</th>
                <th scope="col" className="px-3 py-2">Soft</th>
                <th scope="col" className="px-3 py-2">Hard</th>
                <th scope="col" className="px-3 py-2">Default (loosest)</th>
                <th scope="col" className="px-3 py-2">State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--q-border-subtle)]">
              {visibleRows.map((row) => {
                const draft = drafts[row.limit_key] ?? { soft: "", hard: "" };
                const rowErr = rowErrors[row.limit_key];
                const isModified =
                  dirtyChanges.some((c) => c.limit_key === row.limit_key) || Boolean(rowErr);
                return (
                  <tr
                    key={row.limit_key}
                    className={
                      rowErr
                        ? "bg-[var(--q-negative-soft)]"
                        : isModified
                          ? "bg-[var(--q-accent-soft)]"
                          : "hover:bg-[var(--q-bg-subtle)]"
                    }
                  >
                    <th scope="row" className="px-3 py-2 font-medium text-[var(--q-text-primary)]">
                      <div>{humanize(row.limit_key)}</div>
                      {rowErr && (
                        <p className="mt-0.5 text-[11px] font-normal text-[var(--q-negative)]">
                          {rowErr}
                        </p>
                      )}
                    </th>
                    <td className="px-3 py-2">
                      <Badge tone={row.direction === "loss" ? "warning" : "info"}>
                        {row.direction === "loss" ? "Loss (< 0)" : "Max (> 0)"}
                      </Badge>
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`${humanize(row.limit_key)} (soft)`}
                        aria-invalid={rowErr ? "true" : undefined}
                        disabled={readOnly}
                        value={draft.soft}
                        placeholder={row.default_soft === null ? "None" : String(row.default_soft)}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDrafts((prev) => ({
                            ...prev,
                            [row.limit_key]: { soft: v, hard: prev[row.limit_key]?.hard ?? "" },
                          }));
                          setRowErrors((prev) => {
                            if (!prev[row.limit_key]) return prev;
                            const next = { ...prev };
                            delete next[row.limit_key];
                            return next;
                          });
                        }}
                        className="q-num h-8 w-28 rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2 text-xs text-[var(--q-text-primary)] disabled:opacity-60"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`${humanize(row.limit_key)} (hard)`}
                        aria-invalid={rowErr ? "true" : undefined}
                        disabled={readOnly}
                        value={draft.hard}
                        placeholder={row.default_hard === null ? "None" : String(row.default_hard)}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDrafts((prev) => ({
                            ...prev,
                            [row.limit_key]: { soft: prev[row.limit_key]?.soft ?? "", hard: v },
                          }));
                          setRowErrors((prev) => {
                            if (!prev[row.limit_key]) return prev;
                            const next = { ...prev };
                            delete next[row.limit_key];
                            return next;
                          });
                        }}
                        className="q-num h-8 w-28 rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2 text-xs text-[var(--q-text-primary)] disabled:opacity-60"
                      />
                    </td>
                    <td className="q-num px-3 py-2 text-[var(--q-text-secondary)]">
                      {fmtNum(row.default_soft, 4)} / {fmtNum(row.default_hard, 4)}
                    </td>
                    <td className="px-3 py-2">
                      {isModified ? (
                        <Badge tone="warning">Modified</Badge>
                      ) : row.is_default ? (
                        <Badge tone="neutral">Default</Badge>
                      ) : (
                        <Badge tone="positive">Tightened</Badge>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Check className="h-3.5 w-3.5" />}
                loading={saving}
                onClick={() => void save()}
              >
                Save portfolio limits{dirtyCount > 0 ? ` (${dirtyCount})` : ""}
              </Button>
              {dirtyCount > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                  onClick={resetUnsaved}
                >
                  Reset unsaved
                </Button>
              )}
            </div>
            <span className="text-[11px] text-[var(--q-text-muted)]">
              Loosening any tightened limit back toward its default requires Step-Up.
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// --- Sub-panel 3: Per-Deployment Risk Budgets ---

function RiskBudgetsPanel({
  data,
  readOnly,
  onSaved,
}: {
  data: BudgetsOut;
  readOnly: boolean;
  onSaved: () => void;
}) {
  const { withStepUp } = useStepUp();
  const { notify } = useToast();
  const rows = data.budgets;

  const [drafts, setDrafts] = useState<
    Record<string, { vol: string; cluster: string }>
  >(() => {
    const init: Record<string, { vol: string; cluster: string }> = {};
    for (const r of rows) {
      init[r.deployment_id] = {
        vol: r.is_default || r.budget_vol === null ? "" : String(r.budget_vol),
        cluster: r.cluster_override ?? "",
      };
    }
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    const changed: BudgetsIn["budgets"] = [];

    for (const r of rows) {
      const d = drafts[r.deployment_id] ?? { vol: "", cluster: "" };
      const trimmedVol = d.vol.trim();
      let volVal: number | null = null;
      if (trimmedVol) {
        const res = validateNumberString(trimmedVol, {
          above: 0,
          max: 0.25,
          decimals: 6,
          label: `${r.deployment_name} budget volatility`,
        });
        if (res.error) return setError(res.error);
        volVal = res.value;
      }
      const clusterVal = d.cluster.trim() || null;
      if (clusterVal && clusterVal.length > 64) {
        return setError(`${r.deployment_name}: cluster override must be at most 64 characters.`);
      }
      const origVol = r.is_default ? null : r.budget_vol;
      const origCluster = r.cluster_override ?? null;
      if (!sameNullableNum(volVal, origVol) || clusterVal !== origCluster) {
        changed.push({
          deployment_id: r.deployment_id,
          budget_vol: volVal,
          cluster_override: clusterVal,
        });
      }
    }

    if (changed.length === 0) {
      setError("Nothing changed.");
      return;
    }

    setSaving(true);
    const res = await withStepUp(() =>
      quantSend<BudgetsOut>("/budgets", { method: "PUT", json: { budgets: changed } })
    );
    setSaving(false);
    if (!res) return;
    if (!res.ok) {
      setError(res.message || "Could not save risk budgets.");
      return;
    }
    notify({
      title: "Risk budgets saved",
      description: `Updated ${changed.length} deployment ${changed.length === 1 ? "budget" : "budgets"}.`,
      tone: "positive",
    });
    onSaved();
  };

  return (
    <Card>
      <CardHeader
        title="Risk Budgets"
        description="Per-deployment annual volatility allocation and optional correlation cluster override."
        icon={<Layers className="h-4 w-4" />}
        meta={
          data.account_vol_target !== null
            ? `Account target: ${fmtPct(data.account_vol_target)} / yr`
            : "Target not set"
        }
      />
      <CardContent className="space-y-4">
        {error && <InlineAlert tone="negative">{error}</InlineAlert>}

        {rows.length === 0 ? (
          <EmptyState
            title="No deployments to budget"
            description="Non-stopped deployments appear here once created."
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {rows.map((r) => {
              const d = drafts[r.deployment_id] ?? { vol: "", cluster: "" };
              return (
                <fieldset
                  key={r.deployment_id}
                  className="space-y-2.5 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3.5"
                >
                  <legend className="px-1 text-xs font-semibold text-[var(--q-text-primary)]">
                    {r.deployment_name}
                  </legend>
                  <div className="flex items-center justify-between gap-2">
                    <StageBadge stage={r.stage} />
                    <Badge tone={r.is_default ? "neutral" : "info"}>
                      {r.is_default ? "Equal per-cluster default" : "Custom override"}
                    </Badge>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor={`budget-vol-${r.deployment_id}`}
                        className="block text-[11px] font-medium text-[var(--q-text-secondary)]"
                      >
                        Budget (annual volatility)
                      </label>
                      <input
                        id={`budget-vol-${r.deployment_id}`}
                        type="text"
                        inputMode="decimal"
                        disabled={readOnly}
                        placeholder="Default (equal)"
                        value={d.vol}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDrafts((prev) => ({
                            ...prev,
                            [r.deployment_id]: {
                              vol: v,
                              cluster: prev[r.deployment_id]?.cluster ?? "",
                            },
                          }));
                        }}
                        className="q-num h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2.5 text-xs text-[var(--q-text-primary)] disabled:opacity-60"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`budget-cluster-${r.deployment_id}`}
                        className="block text-[11px] font-medium text-[var(--q-text-secondary)]"
                      >
                        Cluster override (optional)
                      </label>
                      <input
                        id={`budget-cluster-${r.deployment_id}`}
                        type="text"
                        maxLength={64}
                        disabled={readOnly}
                        placeholder="Auto"
                        value={d.cluster}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDrafts((prev) => ({
                            ...prev,
                            [r.deployment_id]: {
                              vol: prev[r.deployment_id]?.vol ?? "",
                              cluster: v,
                            },
                          }));
                        }}
                        className="h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2.5 text-xs text-[var(--q-text-primary)] disabled:opacity-60"
                      />
                    </div>
                  </div>
                </fieldset>
              );
            })}
          </div>
        )}

        {!readOnly && rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Check className="h-3.5 w-3.5" />}
              loading={saving}
              onClick={() => void save()}
            >
              Save risk budgets
            </Button>
            <span className="text-[11px] text-[var(--q-text-muted)]">
              Adding an override, raising volatility, moving clusters, or clearing back to default
              requires Step-Up.
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// --- Main Page ---

export function RiskPage() {
  const { isResearchOnly } = useAuth();
  const queryClient = useQueryClient();

  const overviewQuery = useQuery({
    queryKey: quantKeys.overview(),
    queryFn: quantQueries.overview,
  });
  const limitsQuery = useQuery({
    queryKey: quantKeys.globalLimits(),
    queryFn: quantQueries.globalLimits,
  });
  const portfolioQuery = useQuery({
    queryKey: opsKeys.portfolioLimits(),
    queryFn: opsQueries.portfolioLimits,
  });
  const budgetsQuery = useQuery({
    queryKey: opsKeys.budgets(),
    queryFn: opsQueries.budgets,
  });
  const eventsQuery = useQuery({
    queryKey: opsKeys.riskEvents(200),
    queryFn: () => opsQueries.riskEvents(200),
  });

  const isLoading =
    limitsQuery.isLoading ||
    portfolioQuery.isLoading ||
    budgetsQuery.isLoading ||
    eventsQuery.isLoading;

  const firstError =
    limitsQuery.error || portfolioQuery.error || budgetsQuery.error || eventsQuery.error;

  const isFetching =
    limitsQuery.isFetching ||
    portfolioQuery.isFetching ||
    budgetsQuery.isFetching ||
    eventsQuery.isFetching;

  const refreshAll = () => {
    void Promise.all([
      limitsQuery.refetch(),
      portfolioQuery.refetch(),
      budgetsQuery.refetch(),
      eventsQuery.refetch(),
    ]);
  };

  const deploymentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of overviewQuery.data?.deployments ?? []) {
      map.set(d.id, d.name);
    }
    for (const b of budgetsQuery.data?.budgets ?? []) {
      map.set(b.deployment_id, b.deployment_name);
    }
    return map;
  }, [budgetsQuery.data?.budgets, overviewQuery.data?.deployments]);

  const riskEventColumns = useMemo<ColumnDef<RiskEventOut>[]>(
    () => [
      {
        accessorKey: "occurred_at",
        header: "Occurred",
        cell: ({ row }) => (
          <span className="q-num text-xs text-[var(--q-text-secondary)]">
            {fmtDate(row.original.occurred_at)}
          </span>
        ),
      },
      {
        accessorKey: "session_date",
        header: "Session",
        cell: ({ row }) => (
          <span className="q-num text-xs text-[var(--q-text-secondary)]">
            {row.original.session_date ?? "—"}
          </span>
        ),
      },
      {
        accessorKey: "scope",
        header: "Scope",
        cell: ({ row }) => <Badge tone="neutral">{humanize(row.original.scope)}</Badge>,
      },
      {
        accessorKey: "kind",
        header: "Kind",
        cell: ({ row }) => (
          <span className="font-medium text-[var(--q-text-primary)]">
            {humanize(row.original.kind)}
          </span>
        ),
      },
      {
        accessorKey: "action",
        header: "Action",
        cell: ({ row }) => (row.original.action ? humanize(row.original.action) : "—"),
      },
      {
        accessorKey: "decision",
        header: "Decision",
        cell: ({ row }) =>
          row.original.decision ? (
            <Badge tone={row.original.decision === "applied" ? "warning" : "neutral"}>
              {humanize(row.original.decision)}
            </Badge>
          ) : (
            "—"
          ),
      },
      {
        accessorKey: "deployment_id",
        header: "Deployment",
        cell: ({ row }) => {
          const depId = row.original.deployment_id;
          if (!depId) {
            return <span className="text-[var(--q-text-muted)]">Account</span>;
          }
          const depName = deploymentNameById.get(depId);
          return (
            <Link
              to={`/deployments/${encodeURIComponent(depId)}`}
              className="text-xs font-medium text-[var(--q-accent)] hover:underline"
            >
              {depName || depId.slice(0, 8)}
            </Link>
          );
        },
      },
      {
        id: "detail",
        header: "Detail",
        accessorFn: (row) => serializeDetail(row.detail),
        cell: ({ row }) => {
          const text = serializeDetail(row.original.detail);
          if (text.length <= 56) {
            return <span className="q-num text-xs text-[var(--q-text-secondary)]">{text}</span>;
          }
          return (
            <details className="max-w-xs text-xs">
              <summary className="q-num cursor-pointer truncate text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]">
                {text}
              </summary>
              <pre className="q-num mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--q-bg-inset)] p-2 text-[11px] text-[var(--q-text-secondary)]">
                {typeof row.original.detail === "object" && row.original.detail !== null
                  ? JSON.stringify(row.original.detail, null, 2)
                  : text}
              </pre>
            </details>
          );
        },
      },
    ],
    [deploymentNameById]
  );

  if (isLoading) {
    return <LoadingState message="Loading risk limits and ledger…" />;
  }

  if (firstError) {
    return (
      <ErrorState
        message={
          firstError instanceof Error
            ? firstError.message
            : "Could not load risk configuration."
        }
        onRetry={refreshAll}
      />
    );
  }

  const globalLimits = limitsQuery.data!;
  const portfolioLimits = portfolioQuery.data!;
  const budgets = budgetsQuery.data!;
  const events = eventsQuery.data?.events ?? [];

  // Key editors on server payloads so saved updates cleanly sync local inputs.
  const globalKey = JSON.stringify(globalLimits.limits ?? "unset");
  const portfolioKey = portfolioLimits.limits
    .map((r) => `${r.limit_key}:${r.soft}:${r.hard}:${r.updated_at ?? ""}`)
    .join("|");
  const budgetsKey = budgets.budgets
    .map((b) => `${b.deployment_id}:${b.budget_vol}:${b.cluster_override ?? ""}:${b.is_default}`)
    .join("|");

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
              Risk &amp; Limits
            </h1>
            {isResearchOnly && (
              <Badge tone="info" icon={<Lock className="h-3 w-3" />}>
                Read-only (ADR-037)
              </Badge>
            )}
          </div>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Account-wide dollar ceilings, 25-row portfolio risk matrix, per-deployment risk
            budgets, and the 200-row risk events ledger.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          loading={isFetching}
          onClick={refreshAll}
        >
          Refresh
        </Button>
      </div>

      {isResearchOnly && (
        <InlineAlert tone="info" title="Research access — read-only view">
          Account limits, portfolio thresholds, and risk budgets can only be modified by the
          admin. All rules and risk events remain inspectable below.
        </InlineAlert>
      )}

      <Tabs defaultValue="account">
        <TabsList>
          <TabsTrigger value="account">
            <Scale className="h-3.5 w-3.5" aria-hidden="true" />
            Account Limits
          </TabsTrigger>
          <TabsTrigger value="portfolio">
            <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
            Portfolio Matrix ({portfolioLimits.limits.length})
          </TabsTrigger>
          <TabsTrigger value="budgets">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            Risk Budgets ({budgets.budgets.length})
          </TabsTrigger>
          <TabsTrigger value="events">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            Risk Events ({events.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="account">
          <GlobalLimitsPanel
            key={globalKey}
            data={globalLimits}
            readOnly={isResearchOnly}
            onSaved={() => {
              void queryClient.invalidateQueries({ queryKey: quantKeys.globalLimits() });
              void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
              void queryClient.invalidateQueries({ queryKey: opsKeys.budgets() });
            }}
          />
        </TabsContent>

        <TabsContent value="portfolio">
          <PortfolioLimitsPanel
            key={portfolioKey}
            data={portfolioLimits}
            readOnly={isResearchOnly}
            onSaved={() => {
              void queryClient.invalidateQueries({ queryKey: opsKeys.portfolioLimits() });
              void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
            }}
          />
        </TabsContent>

        <TabsContent value="budgets">
          <RiskBudgetsPanel
            key={budgetsKey}
            data={budgets}
            readOnly={isResearchOnly}
            onSaved={() => {
              void queryClient.invalidateQueries({ queryKey: opsKeys.budgets() });
              void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
            }}
          />
        </TabsContent>

        <TabsContent value="events">
          <Card>
            <CardHeader
              title="Risk Events Ledger"
              description="Up to 200 newest risk-layer interventions, circuit breakers, and threshold alerts."
              icon={<Shield className="h-4 w-4" />}
              meta={events.length}
            />
            <CardContent>
              {events.length === 0 ? (
                <EmptyState
                  title="No risk events recorded"
                  description="Portfolio circuit breakers, drawdown ladders, and stop triggers log here when fired."
                />
              ) : (
                <DataTable
                  caption="Quant risk events ledger"
                  data={events}
                  columns={riskEventColumns}
                  searchPlaceholder="Search scope, kind, action, or detail…"
                  csvFilename="quant-risk-events.csv"
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
