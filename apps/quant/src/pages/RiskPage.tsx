import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Check, RefreshCw } from "lucide-react";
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
  Facts,
  Field,
  FilterBar,
  InlineAlert,
  LoadingState,
  MetricCard,
  PageHeader,
  ReturnToBanner,
  StageBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtAxis, fmtDate, fmtDay, fmtMoney, fmtNum, fmtPct, humanize } from "@/lib/format";
import { validateNumberString } from "@/lib/params-schema";
import { strategyHref } from "@/lib/pipeline";
import {
  categoryForLimitKey,
  limitName,
  limitWhy,
  PORTFOLIO_LIMIT_CATEGORIES,
  sameNullableNum,
  validatePortfolioLimitRow,
  type PortfolioLimitCategoryId,
} from "@/lib/portfolio-limits";
import { riskDone, riskHit } from "@/lib/risk-words";

const STEP_UP_NOTE = "Making a limit looser asks for your password again.";

function serializeDetail(detail: unknown): string {
  if (detail === null || detail === undefined) return "—";
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

/** The save buttons under an editor, with what saving may ask for. */
function SaveRow({ note, children }: { note: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      {children}
      <p className="text-sm text-[var(--q-text-secondary)]">{note}</p>
    </div>
  );
}

// --- Limits on the whole account ---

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

  const [totalCap, setTotalCap] = useState(row ? String(row.total_capital_cap) : "");
  const [maxOrder, setMaxOrder] = useState(row ? String(row.max_order_notional) : "");
  const [maxDaily, setMaxDaily] = useState(row ? String(row.max_daily_notional) : "");
  const [maxActive, setMaxActive] = useState(row ? String(row.max_active_deployments) : "");
  const [volTarget, setVolTarget] = useState(row ? String(row.account_vol_target) : "0.1");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allocShare =
    row && row.total_capital_cap > 0 ? Math.min(1, data.allocated_total / row.total_capital_cap) : null;

  const save = async () => {
    setError(null);
    const moneyOpts = { min: 0.01, max: 10_000_000_000, decimals: 2 };
    const capRes = validateNumberString(totalCap, { ...moneyOpts, label: "Money all strategies may use ($)" });
    if (capRes.error || capRes.value === null)
      return setError(capRes.error || "Enter the money all strategies may use.");

    const orderRes = validateNumberString(maxOrder, { ...moneyOpts, label: "Largest single order ($)" });
    if (orderRes.error || orderRes.value === null) return setError(orderRes.error || "Enter the largest single order.");

    const dailyRes = validateNumberString(maxDaily, { ...moneyOpts, label: "Most to trade in a day ($)" });
    if (dailyRes.error || dailyRes.value === null)
      return setError(dailyRes.error || "Enter the most to trade in a day.");

    if (orderRes.value > dailyRes.value) {
      return setError("The largest single order cannot be above the most to trade in a day.");
    }

    const activeRes = validateNumberString(maxActive, {
      integer: true,
      min: 1,
      max: 50,
      label: "Strategies running at once",
    });
    if (activeRes.error || activeRes.value === null) {
      return setError(activeRes.error || "Enter how many strategies may run at once.");
    }

    const volRes = validateNumberString(volTarget, {
      above: 0,
      max: 0.25,
      decimals: 6,
      label: "Yearly volatility to aim for",
    });
    if (volRes.error || volRes.value === null) {
      return setError(volRes.error || "Enter the yearly volatility to aim for.");
    }

    const payload: GlobalLimitsIn = {
      total_capital_cap: capRes.value,
      max_order_notional: orderRes.value,
      max_daily_notional: dailyRes.value,
      max_active_deployments: activeRes.value,
      account_vol_target: volRes.value,
    };

    setSaving(true);
    const res = await withStepUp(() => quantSend<GlobalLimitsOut>("/limits", { method: "PUT", json: payload }));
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
        title="Limits for the whole account"
        description="No strategy can go past these, whatever its own limits say."
        meta={row?.updated_at ? `Last changed ${fmtDate(row.updated_at)}` : undefined}
      />
      <CardContent className="space-y-6">
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <MetricCard
            label="Given to strategies"
            value={fmtMoney(data.allocated_total, 0)}
            progressPct={allocShare === null ? null : allocShare * 100}
            hint={row ? `${fmtPct(allocShare, 0)} of ${fmtMoney(row.total_capital_cap, 0)}` : "No limit set yet"}
          />
          <MetricCard
            label="Strategies running"
            value={fmtNum(data.active_deployments, 0)}
            progressPct={row ? (data.active_deployments / row.max_active_deployments) * 100 : null}
            hint={row ? `Up to ${row.max_active_deployments} at once` : "No limit set yet"}
          />
        </div>

        {error && <InlineAlert tone="negative">{error}</InlineAlert>}

        {readOnly ? (
          row ? (
            <Facts
              items={[
                { label: "Money all strategies may use", value: fmtMoney(row.total_capital_cap) },
                { label: "Largest single order", value: fmtMoney(row.max_order_notional) },
                { label: "Most to trade in a day", value: fmtMoney(row.max_daily_notional) },
                { label: "Strategies running at once", value: fmtNum(row.max_active_deployments, 0) },
                { label: "Yearly volatility to aim for", value: fmtPct(row.account_vol_target, 1) },
              ]}
            />
          ) : (
            <p>No limits set yet.</p>
          )
        ) : (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              <Field
                id="gl-total-cap"
                label="Money all strategies may use ($)"
                inputMode="decimal"
                numeric
                value={totalCap}
                onValueChange={setTotalCap}
              />
              <Field
                id="gl-max-order"
                label="Largest single order ($)"
                inputMode="decimal"
                numeric
                value={maxOrder}
                onValueChange={setMaxOrder}
              />
              <Field
                id="gl-max-daily"
                label="Most to trade in a day ($)"
                inputMode="decimal"
                numeric
                value={maxDaily}
                onValueChange={setMaxDaily}
              />
              <Field
                id="gl-max-active"
                label="Strategies running at once"
                inputMode="numeric"
                numeric
                hint="1 to 50"
                value={maxActive}
                onValueChange={setMaxActive}
              />
              <Field
                id="gl-vol-target"
                label="Yearly volatility to aim for"
                inputMode="decimal"
                numeric
                hint="0.10 means 10%. At most 0.25."
                value={volTarget}
                onValueChange={setVolTarget}
              />
            </div>
            <SaveRow note={STEP_UP_NOTE}>
              <Button type="submit" variant="primary" leftIcon={<Check className="h-4 w-4" />} loading={saving}>
                Save account limits
              </Button>
            </SaveRow>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// --- Limits on all holdings together ---

type LimitDraft = { soft: string; hard: string };

const asText = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));

function limitDrafts(rows: PortfolioLimitsOut["limits"]): Record<string, LimitDraft> {
  return Object.fromEntries(rows.map((r) => [r.limit_key, { soft: asText(r.soft), hard: asText(r.hard) }]));
}

const limitPct = (value: number | null) => (value === null ? "none" : fmtAxis(value, "pct"));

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
  const [drafts, setDrafts] = useState(() => limitDrafts(rows));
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
      if (d.soft.trim() !== asText(r.soft) || d.hard.trim() !== asText(r.hard)) count += 1;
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
    () => (category === "all" ? rows : rows.filter((r) => categoryForLimitKey(r.limit_key) === category)),
    [category, rows],
  );

  const resetUnsaved = () => {
    setDrafts(limitDrafts(rows));
    setRowErrors({});
    setError(null);
  };

  const edit = (key: string, side: keyof LimitDraft, value: string) => {
    setDrafts((prev) => ({ ...prev, [key]: { ...(prev[key] ?? { soft: "", hard: "" }), [side]: value } }));
    setRowErrors((prev) => {
      if (!prev[key]) return prev;
      const { [key]: _cleared, ...rest } = prev;
      return rest;
    });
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
      }),
    );
    setSaving(false);
    if (!res) return;
    if (!res.ok) {
      setError(res.message || "Could not save portfolio limits.");
      return;
    }
    notify({
      title: "Portfolio limits saved",
      description: changed.length === 1 ? "One limit changed." : `${changed.length} limits changed.`,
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
        title="Limits on all holdings together"
        description="At the soft limit nothing new is bought. At the hard limit holdings are cut back. You can only make a limit stricter than its loosest value."
      />
      <CardContent className="space-y-5">
        <FilterBar
          label="Show limits on"
          options={[
            { value: "all" as const, label: "All", count: categoryCounts.all ?? 0 },
            ...PORTFOLIO_LIMIT_CATEGORIES.map((c) => ({
              value: c.id,
              label: c.label,
              count: categoryCounts[c.id] ?? 0,
            })),
          ]}
          value={category}
          onChange={setCategory}
        />

        {error && <InlineAlert tone="negative">{error}</InlineAlert>}

        <p className="text-sm text-[var(--q-text-secondary)]">
          Write 0.10 for 10%. A loss is below zero: -0.05 for 5%.
        </p>

        <ul className="divide-y divide-[var(--q-rule)] border-y border-[var(--q-rule)]">
          {visibleRows.map((row) => {
            const draft = drafts[row.limit_key] ?? { soft: "", hard: "" };
            const rowErr = rowErrors[row.limit_key];
            const changed = dirtyChanges.some((c) => c.limit_key === row.limit_key) || Boolean(rowErr);
            const name = limitName(row.limit_key);
            return (
              <li
                key={row.limit_key}
                className="grid gap-x-6 gap-y-3 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"
              >
                <div className="min-w-0">
                  <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-semibold">
                    {name}
                    {changed ? (
                      <Badge tone="warning">Not saved</Badge>
                    ) : (
                      !row.is_default && <Badge tone="positive">Stricter</Badge>
                    )}
                  </h3>
                  <p className="text-sm text-[var(--q-text-secondary)]">
                    {limitWhy(row.limit_key)} Loosest:{" "}
                    <span className="q-num">
                      {row.default_soft === null
                        ? limitPct(row.default_hard)
                        : `${limitPct(row.default_soft)} soft, ${limitPct(row.default_hard)} hard`}
                    </span>
                    .
                  </p>
                  {rowErr && (
                    <p id={`limit-error-${row.limit_key}`} className="mt-1 text-sm text-[var(--q-negative)]">
                      {rowErr}
                    </p>
                  )}
                </div>
                <div className="flex gap-3">
                  {(["soft", "hard"] as const).map((side) => (
                    <label key={side} className="block text-sm">
                      <span className="text-[var(--q-text-secondary)]">{side === "soft" ? "Soft" : "Hard"}</span>
                      {readOnly ? (
                        <span className="q-num block w-24 font-medium">{limitPct(row[side])}</span>
                      ) : (
                        <input
                          type="text"
                          inputMode={row.direction === "loss" ? "text" : "decimal"}
                          aria-label={`${name} (${side})`}
                          aria-invalid={rowErr ? "true" : undefined}
                          aria-describedby={rowErr ? `limit-error-${row.limit_key}` : undefined}
                          value={draft[side]}
                          placeholder={asText(side === "soft" ? row.default_soft : row.default_hard) || "none"}
                          onChange={(event) => edit(row.limit_key, side, event.target.value)}
                          className={cn("q-field q-num block h-11 w-24 px-3", side === "hard" && "font-semibold")}
                        />
                      )}
                    </label>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>

        {!readOnly && (
          <SaveRow note={STEP_UP_NOTE}>
            <Button
              variant="primary"
              leftIcon={<Check className="h-4 w-4" />}
              loading={saving}
              onClick={() => void save()}
            >
              Save portfolio limits{dirtyCount > 0 ? ` (${dirtyCount})` : ""}
            </Button>
            {dirtyCount > 0 && <Button onClick={resetUnsaved}>Undo changes</Button>}
          </SaveRow>
        )}
      </CardContent>
    </Card>
  );
}

// --- How much risk each strategy may take ---

function RiskBudgetsPanel({ data, readOnly, onSaved }: { data: BudgetsOut; readOnly: boolean; onSaved: () => void }) {
  const { withStepUp } = useStepUp();
  const { notify } = useToast();
  const rows = data.budgets;

  const [drafts, setDrafts] = useState<Record<string, { vol: string; cluster: string }>>(() => {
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
          label: `${r.deployment_name}: risk budget`,
        });
        if (res.error) return setError(res.error);
        volVal = res.value;
      }
      const clusterVal = d.cluster.trim() || null;
      if (clusterVal && clusterVal.length > 64) {
        return setError(`${r.deployment_name}: the group name can have at most 64 characters.`);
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
      quantSend<BudgetsOut>("/budgets", { method: "PUT", json: { budgets: changed } }),
    );
    setSaving(false);
    if (!res) return;
    if (!res.ok) {
      setError(res.message || "Could not save risk budgets.");
      return;
    }
    notify({
      title: "Risk budgets saved",
      description: changed.length === 1 ? "One strategy changed." : `${changed.length} strategies changed.`,
      tone: "positive",
    });
    onSaved();
  };

  const edit = (id: string, field: "vol" | "cluster", value: string) =>
    setDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { vol: "", cluster: "" }), [field]: value } }));

  return (
    <Card>
      <CardHeader
        title="How much risk each strategy may take"
        description="Risk is measured as yearly volatility. Strategies in the same group move alike, so they share one budget."
        meta={
          data.account_vol_target === null
            ? undefined
            : `The account aims for ${fmtPct(data.account_vol_target, 1)} a year`
        }
      />
      <CardContent className="space-y-5">
        {error && <InlineAlert tone="negative">{error}</InlineAlert>}

        {rows.length === 0 ? (
          <EmptyState title="No strategies yet" description="Every strategy that is not stopped shows up here." />
        ) : (
          <ul className="divide-y divide-[var(--q-rule)] border-y border-[var(--q-rule)]">
            {rows.map((r) => {
              const draft = drafts[r.deployment_id] ?? { vol: "", cluster: "" };
              return (
                <li
                  key={r.deployment_id}
                  className="grid gap-x-8 gap-y-4 py-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]"
                >
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold break-words">{r.deployment_name}</h3>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <StageBadge stage={r.stage} />
                      <span className="q-num text-sm text-[var(--q-text-secondary)]">
                        {r.is_default ? "Equal share" : `Set to ${fmtPct(r.budget_vol, 1)} a year`}
                        {readOnly && r.cluster_override ? `. Group: ${r.cluster_override}` : ""}
                      </span>
                    </div>
                  </div>
                  {!readOnly && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field
                        id={`budget-vol-${r.deployment_id}`}
                        label="Yearly volatility"
                        inputMode="decimal"
                        numeric
                        placeholder="Equal share"
                        hint="0.05 means 5%. Empty means an equal share."
                        value={draft.vol}
                        onValueChange={(value) => edit(r.deployment_id, "vol", value)}
                      />
                      <Field
                        id={`budget-cluster-${r.deployment_id}`}
                        label="Group (optional)"
                        maxLength={64}
                        placeholder="Worked out for you"
                        value={draft.cluster}
                        onValueChange={(value) => edit(r.deployment_id, "cluster", value)}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {!readOnly && rows.length > 0 && (
          <SaveRow note="Raising a budget, changing a group or going back to an equal share asks for your password again.">
            <Button
              variant="primary"
              leftIcon={<Check className="h-4 w-4" />}
              loading={saving}
              onClick={() => void save()}
            >
              Save risk budgets
            </Button>
          </SaveRow>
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
    limitsQuery.isLoading || portfolioQuery.isLoading || budgetsQuery.isLoading || eventsQuery.isLoading;

  const firstError = limitsQuery.error || portfolioQuery.error || budgetsQuery.error || eventsQuery.error;

  const isFetching =
    limitsQuery.isFetching || portfolioQuery.isFetching || budgetsQuery.isFetching || eventsQuery.isFetching;

  const refreshAll = () => {
    void Promise.all([limitsQuery.refetch(), portfolioQuery.refetch(), budgetsQuery.refetch(), eventsQuery.refetch()]);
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
        header: "When",
        cell: ({ row }) => <span className="q-num">{fmtDate(row.original.occurred_at)}</span>,
      },
      {
        id: "kind",
        header: "What was hit",
        meta: { wrap: true },
        accessorFn: riskHit,
        cell: ({ getValue }) => <span className="font-medium">{String(getValue())}</span>,
      },
      {
        id: "action",
        header: "What happened",
        meta: { wrap: true },
        accessorFn: riskDone,
      },
      {
        id: "strategy",
        header: "Where",
        meta: { wrap: true },
        accessorFn: (row) =>
          row.deployment_id
            ? (deploymentNameById.get(row.deployment_id) ?? `Strategy ${row.deployment_id.slice(0, 8)}`)
            : "Whole account",
        cell: ({ row, getValue }) =>
          row.original.deployment_id ? (
            <Link to={strategyHref(row.original.deployment_id)} className="font-medium underline underline-offset-4">
              {String(getValue())}
            </Link>
          ) : (
            String(getValue())
          ),
      },
      {
        accessorKey: "session_date",
        header: "Trading day",
        cell: ({ row }) => <span className="q-num">{fmtDay(row.original.session_date, { year: true })}</span>,
      },
      { id: "scope", header: "Kind of rule", accessorFn: (row) => humanize(row.scope) },
      {
        id: "detail",
        header: "Details",
        meta: { wrap: true },
        accessorFn: (row) => serializeDetail(row.detail),
        cell: ({ row, getValue }) => {
          const { detail } = row.original;
          if (typeof detail !== "object" || detail === null) return String(getValue());
          return (
            <details className="min-w-56">
              <summary className="min-h-6 cursor-pointer">Show the numbers</summary>
              <pre className="q-num mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs">
                {JSON.stringify(detail, null, 2)}
              </pre>
            </details>
          );
        },
      },
    ],
    [deploymentNameById],
  );

  if (isLoading) {
    return <LoadingState message="Loading limits…" />;
  }

  if (firstError) {
    return (
      <ErrorState
        message={firstError instanceof Error ? firstError.message : "Could not load the limits."}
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
      <ReturnToBanner contextHint="Save the limits for the whole account below, then go back." />

      <PageHeader
        title="Limits"
        description="What keeps the paper account from losing too much, and what those rules have done so far."
        actions={
          <Button
            variant="ghost"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            loading={isFetching}
            onClick={refreshAll}
          >
            Refresh
          </Button>
        }
      />

      {isResearchOnly && (
        <InlineAlert tone="info">The site owner sets these. You can read them, not change them.</InlineAlert>
      )}

      <Tabs defaultValue="account">
        <TabsList>
          <TabsTrigger value="account">Account limits</TabsTrigger>
          <TabsTrigger value="portfolio">Portfolio limits ({portfolioLimits.limits.length})</TabsTrigger>
          <TabsTrigger value="budgets">Risk budgets ({budgets.budgets.length})</TabsTrigger>
          <TabsTrigger value="events">What was hit ({events.length})</TabsTrigger>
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
            <CardHeader title="What the risk rules did" description="The newest 200 times a limit or stop was hit." />
            <CardContent>
              {events.length === 0 ? (
                <EmptyState
                  title="No limit has been hit"
                  description="When one is, it shows up here with what happened."
                />
              ) : (
                <DataTable
                  caption="Risk rules that were hit, newest first"
                  data={events}
                  columns={riskEventColumns}
                  searchPlaceholder="Search by limit, strategy or detail"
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
