import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, Shield, Sliders, Wand2 } from "lucide-react";
import { quantSend } from "@/api/client";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BudgetsOut, DeploymentOut, DollarLimitsIn, RiskThresholdsIn } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader } from "@/components/ui/Card";
import { buildReturnHref } from "@/components/ui/ReturnToBanner";
import { Select } from "@/components/ui/Select";
import { InlineAlert } from "@/components/ui/States";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toast";
import { fmtMoney, fmtNum, fmtPct, humanize } from "@/lib/format";
import { validateNumberString } from "@/lib/params-schema";

const MONEY_RULE = { min: 0.01, max: 10_000_000_000, decimals: 2 };
const FRACTION_RULE = { above: 0, below: 1, decimals: 6 };
const MULTIPLE_RULE = { min: 1, max: 5, decimals: 6 };

export interface LimitsAndRiskPanelsProps {
  deployment: DeploymentOut;
  onUpdated: (updated: DeploymentOut) => void;
  disabled?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export function LimitsAndRiskPanels({
  deployment,
  onUpdated,
  disabled = false,
  onDirtyChange,
}: LimitsAndRiskPanelsProps) {
  const idPrefix = useId();
  const { isResearchOnly } = useAuth();
  const { withStepUp } = useStepUp();
  const { notify } = useToast();

  const globalLimitsQuery = useQuery({
    queryKey: quantKeys.globalLimits(),
    queryFn: quantQueries.globalLimits,
    enabled: !isResearchOnly,
  });

  // --- Dollar limits + risk budget state (synced independently from risk thresholds) ---
  const [allocatedText, setAllocatedText] = useState(
    deployment.limits ? String(deployment.limits.allocated_capital) : "",
  );
  const [maxOrderText, setMaxOrderText] = useState(
    deployment.limits ? String(deployment.limits.max_order_notional) : "",
  );
  const [maxDailyText, setMaxDailyText] = useState(
    deployment.limits ? String(deployment.limits.max_daily_notional) : "",
  );
  const [maxPosText, setMaxPosText] = useState(
    deployment.limits ? String(deployment.limits.max_position_notional) : "",
  );
  const [budgetVolText, setBudgetVolText] = useState(
    !deployment.budget.is_default && deployment.budget.budget_vol !== null ? String(deployment.budget.budget_vol) : "",
  );
  const [clusterOverride, setClusterOverride] = useState(deployment.budget.cluster_override ?? "");
  const [limitsError, setLimitsError] = useState<string | null>(null);
  const [savingLimits, setSavingLimits] = useState(false);

  // --- Risk thresholds state (synced independently so saving dollar limits never wipes risk edits) ---
  const r = deployment.risk;
  const [stopLossOn, setStopLossOn] = useState(r.stop_loss_pct !== null);
  const [stopLossText, setStopLossText] = useState(r.stop_loss_pct !== null ? String(r.stop_loss_pct) : "");
  const [trailingKind, setTrailingKind] = useState<"off" | "pct" | "atr">(r.trailing_stop_kind ?? "off");
  const [trailingValText, setTrailingValText] = useState(
    r.trailing_stop_value !== null ? String(r.trailing_stop_value) : "",
  );
  const [reentryText, setReentryText] = useState(String(r.reentry_cooldown_sessions));
  const [losingText, setLosingText] = useState(String(r.losing_stop_cooldown_sessions));
  const [stopCheck, setStopCheck] = useState<"close" | "intraday">(r.stop_check);
  const [dailyLossOn, setDailyLossOn] = useState(r.daily_loss_pct !== null);
  const [dailyLossText, setDailyLossText] = useState(r.daily_loss_pct !== null ? String(r.daily_loss_pct) : "");
  const [breakdownOn, setBreakdownOn] = useState(r.breakdown_multiple !== null);
  const [breakdownText, setBreakdownText] = useState(r.breakdown_multiple !== null ? String(r.breakdown_multiple) : "");
  const [volBreachOn, setVolBreachOn] = useState(r.vol_breach_multiple !== null);
  const [volBreachText, setVolBreachText] = useState(
    r.vol_breach_multiple !== null ? String(r.vol_breach_multiple) : "",
  );
  const [drawdownLadder, setDrawdownLadder] = useState(r.drawdown_ladder);
  const [activeBreakdown, setActiveBreakdown] = useState(r.active_breakdown);
  const [riskError, setRiskError] = useState<string | null>(null);
  const [savingRisk, setSavingRisk] = useState(false);

  const limitsSyncKey = JSON.stringify([deployment.id, deployment.limits, deployment.budget]);
  const prevLimitsSyncKeyRef = useRef(limitsSyncKey);
  useEffect(() => {
    if (prevLimitsSyncKeyRef.current === limitsSyncKey) return;
    prevLimitsSyncKeyRef.current = limitsSyncKey;
    setAllocatedText(deployment.limits ? String(deployment.limits.allocated_capital) : "");
    setMaxOrderText(deployment.limits ? String(deployment.limits.max_order_notional) : "");
    setMaxDailyText(deployment.limits ? String(deployment.limits.max_daily_notional) : "");
    setMaxPosText(deployment.limits ? String(deployment.limits.max_position_notional) : "");
    setBudgetVolText(
      !deployment.budget.is_default && deployment.budget.budget_vol !== null
        ? String(deployment.budget.budget_vol)
        : "",
    );
    setClusterOverride(deployment.budget.cluster_override ?? "");
  }, [deployment.budget, deployment.limits, limitsSyncKey]);

  const riskSyncKey = JSON.stringify([deployment.id, deployment.risk]);
  const prevRiskSyncKeyRef = useRef(riskSyncKey);
  useEffect(() => {
    if (prevRiskSyncKeyRef.current === riskSyncKey) return;
    prevRiskSyncKeyRef.current = riskSyncKey;
    const nextRisk = deployment.risk;
    setStopLossOn(nextRisk.stop_loss_pct !== null);
    setStopLossText(nextRisk.stop_loss_pct !== null ? String(nextRisk.stop_loss_pct) : "");
    setTrailingKind(nextRisk.trailing_stop_kind ?? "off");
    setTrailingValText(nextRisk.trailing_stop_value !== null ? String(nextRisk.trailing_stop_value) : "");
    setReentryText(String(nextRisk.reentry_cooldown_sessions));
    setLosingText(String(nextRisk.losing_stop_cooldown_sessions));
    setStopCheck(nextRisk.stop_check);
    setDailyLossOn(nextRisk.daily_loss_pct !== null);
    setDailyLossText(nextRisk.daily_loss_pct !== null ? String(nextRisk.daily_loss_pct) : "");
    setBreakdownOn(nextRisk.breakdown_multiple !== null);
    setBreakdownText(nextRisk.breakdown_multiple !== null ? String(nextRisk.breakdown_multiple) : "");
    setVolBreachOn(nextRisk.vol_breach_multiple !== null);
    setVolBreachText(nextRisk.vol_breach_multiple !== null ? String(nextRisk.vol_breach_multiple) : "");
    setDrawdownLadder(nextRisk.drawdown_ladder);
    setActiveBreakdown(nextRisk.active_breakdown);
  }, [deployment.risk, riskSyncKey]);

  const initAllocated = deployment.limits ? String(deployment.limits.allocated_capital) : "";
  const initMaxOrder = deployment.limits ? String(deployment.limits.max_order_notional) : "";
  const initMaxDaily = deployment.limits ? String(deployment.limits.max_daily_notional) : "";
  const initMaxPos = deployment.limits ? String(deployment.limits.max_position_notional) : "";
  const initBudgetVol =
    !deployment.budget.is_default && deployment.budget.budget_vol !== null ? String(deployment.budget.budget_vol) : "";
  const initCluster = deployment.budget.cluster_override ?? "";
  const isDirty =
    !isResearchOnly &&
    (allocatedText !== initAllocated ||
      maxOrderText !== initMaxOrder ||
      maxDailyText !== initMaxDaily ||
      maxPosText !== initMaxPos ||
      budgetVolText !== initBudgetVol ||
      clusterOverride !== initCluster ||
      stopLossOn !== (r.stop_loss_pct !== null) ||
      stopLossText !== (r.stop_loss_pct !== null ? String(r.stop_loss_pct) : "") ||
      trailingKind !== (r.trailing_stop_kind ?? "off") ||
      trailingValText !== (r.trailing_stop_value !== null ? String(r.trailing_stop_value) : "") ||
      reentryText !== String(r.reentry_cooldown_sessions) ||
      losingText !== String(r.losing_stop_cooldown_sessions) ||
      stopCheck !== r.stop_check ||
      dailyLossOn !== (r.daily_loss_pct !== null) ||
      dailyLossText !== (r.daily_loss_pct !== null ? String(r.daily_loss_pct) : "") ||
      breakdownOn !== (r.breakdown_multiple !== null) ||
      breakdownText !== (r.breakdown_multiple !== null ? String(r.breakdown_multiple) : "") ||
      volBreachOn !== (r.vol_breach_multiple !== null) ||
      volBreachText !== (r.vol_breach_multiple !== null ? String(r.vol_breach_multiple) : "") ||
      drawdownLadder !== r.drawdown_ladder ||
      activeBreakdown !== r.active_breakdown);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange, limitsSyncKey, riskSyncKey]);

  if (isResearchOnly) {
    return (
      <div className="space-y-4">
        <InlineAlert tone="info" title="Owner-managed controls (ADR-037)">
          Dollar limits, risk budgets, and risk thresholds are configured by the site owner. Current values are shown
          read-only below.
        </InlineAlert>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Dollar limits &amp; risk budget" icon={<Sliders className="h-4 w-4" />} />
            <CardContent className="space-y-2 text-xs">
              {deployment.limits ? (
                <dl className="grid grid-cols-2 gap-2">
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Allocated capital</dt>
                    <dd className="q-num font-medium">{fmtMoney(deployment.limits.allocated_capital)}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Max per order</dt>
                    <dd className="q-num font-medium">{fmtMoney(deployment.limits.max_order_notional)}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Max per day</dt>
                    <dd className="q-num font-medium">{fmtMoney(deployment.limits.max_daily_notional)}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Max per position</dt>
                    <dd className="q-num font-medium">{fmtMoney(deployment.limits.max_position_notional)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="text-[var(--q-text-secondary)]">Dollar limits are not set yet.</p>
              )}
              <div className="border-t border-[var(--q-border-subtle)] pt-2">
                <p className="text-[var(--q-text-muted)]">
                  Risk budget:{" "}
                  <span className="q-num text-[var(--q-text-primary)]">
                    {deployment.budget.is_default
                      ? "Equal per cluster (default)"
                      : fmtPct(deployment.budget.budget_vol)}
                  </span>
                  {deployment.budget.cluster_override ? ` · Cluster: ${deployment.budget.cluster_override}` : ""}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader
              title="Risk thresholds"
              description={r.is_default ? "Using standard defaults" : "Custom stored thresholds"}
              icon={<Shield className="h-4 w-4" />}
            />
            <CardContent>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-[var(--q-text-muted)]">Stop-loss</dt>
                  <dd className="q-num font-medium">{r.stop_loss_pct !== null ? fmtPct(r.stop_loss_pct) : "Off"}</dd>
                </div>
                <div>
                  <dt className="text-[var(--q-text-muted)]">Trailing stop</dt>
                  <dd className="q-num font-medium">
                    {r.trailing_stop_kind === "pct"
                      ? `Percentage, ${fmtPct(r.trailing_stop_value)}`
                      : r.trailing_stop_kind === "atr"
                        ? `${fmtNum(r.trailing_stop_value)} × ATR(20)`
                        : "Off"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--q-text-muted)]">Daily loss limit</dt>
                  <dd className="q-num font-medium">{r.daily_loss_pct !== null ? fmtPct(r.daily_loss_pct) : "Off"}</dd>
                </div>
                <div>
                  <dt className="text-[var(--q-text-muted)]">Stop check</dt>
                  <dd className="font-medium">{humanize(r.stop_check)}</dd>
                </div>
                <div>
                  <dt className="text-[var(--q-text-muted)]">Drawdown ladder</dt>
                  <dd className="font-medium">{r.drawdown_ladder ? "On" : "Off"}</dd>
                </div>
                <div>
                  <dt className="text-[var(--q-text-muted)]">Active breakdown</dt>
                  <dd className="q-num font-medium">
                    {r.active_breakdown ? `On (${r.breakdown_multiple ?? "—"}×)` : "Off"}
                  </dd>
                </div>
              </dl>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const globalLimits = globalLimitsQuery.data?.limits;
  const allocatedTotal = globalLimitsQuery.data?.allocated_total ?? 0;
  const currentActiveAlloc =
    (deployment.stage === "paper" || deployment.stage === "paused") && deployment.limits
      ? deployment.limits.allocated_capital
      : 0;
  const remainingCap = globalLimits
    ? Math.max(0, globalLimits.total_capital_cap - Math.max(0, allocatedTotal - currentActiveAlloc))
    : null;

  const parsedAllocated = Number(allocatedText.trim());
  const canQuickFillCaps = Number.isFinite(parsedAllocated) && parsedAllocated > 0 && !disabled;

  const quickFillStandardCaps = () => {
    if (!canQuickFillCaps) return;
    const cap = parsedAllocated;
    const pos = Math.min(cap, Math.max(1, Math.round(cap * 0.25 * 100) / 100));
    const dailyBase = Math.max(1, Math.round(cap * 0.25 * 100) / 100);
    const daily = globalLimits ? Math.min(globalLimits.max_daily_notional, dailyBase) : dailyBase;
    const orderBase = Math.max(1, Math.round(Math.min(daily, cap * 0.1) * 100) / 100);
    const order = globalLimits ? Math.min(globalLimits.max_order_notional, daily, orderBase) : orderBase;

    setMaxPosText(String(pos));
    setMaxDailyText(String(daily));
    setMaxOrderText(String(order));
    setLimitsError(null);
  };

  const saveLimitsAndBudget = async () => {
    setLimitsError(null);
    const allocated = validateNumberString(allocatedText, {
      label: "Allocated capital",
      ...MONEY_RULE,
    });
    const maxOrder = validateNumberString(maxOrderText, {
      label: "Max per order",
      ...MONEY_RULE,
    });
    const maxDaily = validateNumberString(maxDailyText, {
      label: "Max traded per day",
      ...MONEY_RULE,
    });
    const maxPos = validateNumberString(maxPosText, {
      label: "Max per position",
      ...MONEY_RULE,
    });
    const budgetVol = validateNumberString(budgetVolText, {
      label: "Risk budget",
      required: false,
      above: 0,
      max: 0.25,
      decimals: 6,
    });

    const firstErr = allocated.error || maxOrder.error || maxDaily.error || maxPos.error || budgetVol.error;
    if (firstErr) {
      setLimitsError(firstErr);
      return;
    }
    if (maxOrder.value! > maxDaily.value!) {
      setLimitsError("The per-order cap cannot be above the daily cap.");
      return;
    }
    if (maxPos.value! > allocated.value!) {
      setLimitsError("The position cap cannot be above the allocated capital.");
      return;
    }
    const cleanCluster = clusterOverride.trim() || null;
    if (cleanCluster && cleanCluster.length > 64) {
      setLimitsError("Cluster override must be at most 64 characters.");
      return;
    }

    const payload: DollarLimitsIn = {
      allocated_capital: allocated.value!,
      max_order_notional: maxOrder.value!,
      max_daily_notional: maxDaily.value!,
      max_position_notional: maxPos.value!,
    };

    setSavingLimits(true);
    const limitsRes = await withStepUp(() =>
      quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(deployment.id)}/limits`, {
        method: "PUT",
        json: payload,
      }),
    );
    if (!limitsRes) {
      setSavingLimits(false);
      return;
    }
    if (!limitsRes.ok || !limitsRes.data) {
      setSavingLimits(false);
      setLimitsError(limitsRes.message || "Could not save dollar limits.");
      return;
    }

    let latestDep = limitsRes.data;
    const prevBudgetVol = deployment.budget.is_default ? null : deployment.budget.budget_vol;
    const prevCluster = deployment.budget.cluster_override ?? null;
    const budgetChanged = budgetVol.value !== prevBudgetVol || cleanCluster !== prevCluster;

    if (budgetChanged) {
      const budgetRes = await withStepUp(() =>
        quantSend<BudgetsOut>("/budgets", {
          method: "PUT",
          json: {
            budgets: [
              {
                deployment_id: deployment.id,
                budget_vol: budgetVol.value,
                cluster_override: cleanCluster,
              },
            ],
          },
        }),
      );
      if (!budgetRes) {
        setSavingLimits(false);
        onUpdated(latestDep);
        return;
      }
      if (!budgetRes.ok) {
        setSavingLimits(false);
        onUpdated(latestDep);
        setLimitsError(budgetRes.message || "Dollar limits saved, but risk budget failed.");
        return;
      }
      const refreshed = await quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(deployment.id)}`);
      if (refreshed.ok && refreshed.data) {
        latestDep = refreshed.data;
      }
    }

    setSavingLimits(false);
    onUpdated(latestDep);
    notify({ title: "Dollar limits saved", tone: "positive" });
  };

  const saveRiskThresholds = async () => {
    setRiskError(null);
    const stopLoss = stopLossOn
      ? validateNumberString(stopLossText, { label: "Stop-loss", ...FRACTION_RULE })
      : { value: null, error: null };
    const dailyLoss = dailyLossOn
      ? validateNumberString(dailyLossText, { label: "Daily loss limit", ...FRACTION_RULE })
      : { value: null, error: null };
    const breakdown = breakdownOn
      ? validateNumberString(breakdownText, { label: "Breakdown multiple", ...MULTIPLE_RULE })
      : { value: null, error: null };
    const volBreach = volBreachOn
      ? validateNumberString(volBreachText, {
          label: "Volatility breach multiple",
          ...MULTIPLE_RULE,
        })
      : { value: null, error: null };
    const reentry = validateNumberString(reentryText, {
      label: "Re-entry cooldown",
      integer: true,
      min: 0,
      max: 63,
    });
    const losing = validateNumberString(losingText, {
      label: "Losing stop cooldown",
      integer: true,
      min: 0,
      max: 63,
    });
    const trailingVal =
      trailingKind === "off"
        ? { value: null, error: null }
        : validateNumberString(trailingValText, {
            label: "Trailing stop value",
            required: true,
            above: 0,
            max: trailingKind === "pct" ? undefined : 10,
            below: trailingKind === "pct" ? 1 : undefined,
            decimals: 6,
          });

    const firstErr =
      stopLoss.error ||
      dailyLoss.error ||
      breakdown.error ||
      volBreach.error ||
      reentry.error ||
      losing.error ||
      trailingVal.error;
    if (firstErr) {
      setRiskError(firstErr);
      return;
    }

    const payload: RiskThresholdsIn = {
      stop_loss_pct: stopLoss.value,
      trailing_stop_kind: trailingKind === "off" ? null : trailingKind,
      trailing_stop_value: trailingVal.value,
      reentry_cooldown_sessions: reentry.value!,
      losing_stop_cooldown_sessions: losing.value!,
      stop_check: stopCheck,
      drawdown_ladder: drawdownLadder,
      active_breakdown: activeBreakdown,
      breakdown_multiple: breakdown.value,
      daily_loss_pct: dailyLoss.value,
      vol_breach_multiple: volBreach.value,
    };

    setSavingRisk(true);
    const res = await withStepUp(() =>
      quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(deployment.id)}/risk`, {
        method: "PUT",
        json: payload,
      }),
    );
    setSavingRisk(false);
    if (!res) return;
    if (!res.ok || !res.data) {
      setRiskError(res.message || "Could not save risk thresholds.");
      return;
    }
    onUpdated(res.data);
    notify({ title: "Risk thresholds saved", tone: "positive" });
  };

  return (
    <div className="space-y-5">
      {/* Dollar limits & risk budget */}
      <Card>
        <CardHeader
          title="Dollar limits &amp; risk budget"
          description="Required only before activating on paper. Raising a stored limit or budget requires Step-Up re-authentication."
          icon={<Sliders className="h-4 w-4" />}
          actions={
            canQuickFillCaps ? (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Wand2 className="h-3.5 w-3.5" />}
                onClick={quickFillStandardCaps}
              >
                Auto-fill caps from capital
              </Button>
            ) : undefined
          }
        />
        <CardContent className="space-y-4">
          {globalLimits ? (
            <div className="flex flex-wrap gap-4 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3.5 py-2.5 text-xs">
              <span>
                <span className="text-[var(--q-text-muted)]">Account cap: </span>
                <span className="q-num font-medium">{fmtMoney(globalLimits.total_capital_cap)}</span>
              </span>
              <span>
                <span className="text-[var(--q-text-muted)]">Available room: </span>
                <span className="q-num font-semibold text-[var(--q-positive)]">{fmtMoney(remainingCap)}</span>
              </span>
              <span>
                <span className="text-[var(--q-text-muted)]">Order cap: </span>
                <span className="q-num font-medium">{fmtMoney(globalLimits.max_order_notional)}</span>
              </span>
              <span>
                <span className="text-[var(--q-text-muted)]">Daily cap: </span>
                <span className="q-num font-medium">{fmtMoney(globalLimits.max_daily_notional)}</span>
              </span>
            </div>
          ) : globalLimitsQuery.isSuccess ? (
            <InlineAlert tone="warning" title="Account-wide limits not set yet">
              Set your account-wide capital and order caps first before activating this strategy on simulated paper.{" "}
              <Link
                to={buildReturnHref("/risk", `/deployments/${deployment.id}?step=limits`, deployment.name)}
                className="inline-flex items-center gap-0.5 font-medium text-[var(--q-accent)] underline"
              >
                <span>Open Risk &amp; Limits</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            </InlineAlert>
          ) : null}

          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-allocated`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Allocated capital ($)
              </label>
              <input
                id={`${idPrefix}-allocated`}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                placeholder="e.g. 25000"
                value={allocatedText}
                onChange={(e) => setAllocatedText(e.target.value)}
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-max-order`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Max per order ($)
              </label>
              <input
                id={`${idPrefix}-max-order`}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                placeholder="≤ daily cap"
                value={maxOrderText}
                onChange={(e) => setMaxOrderText(e.target.value)}
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-max-daily`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Max traded per day ($)
              </label>
              <input
                id={`${idPrefix}-max-daily`}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                placeholder="e.g. 10000"
                value={maxDailyText}
                onChange={(e) => setMaxDailyText(e.target.value)}
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-max-pos`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Max per position ($)
              </label>
              <input
                id={`${idPrefix}-max-pos`}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                placeholder="≤ allocated capital"
                value={maxPosText}
                onChange={(e) => setMaxPosText(e.target.value)}
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
              />
            </div>
          </div>

          <div className="grid gap-3.5 border-t border-[var(--q-border-subtle)] pt-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-budget-vol`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Risk budget (annual vol fraction, optional)
              </label>
              <input
                id={`${idPrefix}-budget-vol`}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                placeholder="Equal per cluster (default)"
                value={budgetVolText}
                onChange={(e) => setBudgetVolText(e.target.value)}
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
              />
              <p className="text-[11px] text-[var(--q-text-muted)]">
                In (0, 0.25]. Leave blank for equal-per-cluster budget.
              </p>
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-cluster`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Cluster override (optional)
              </label>
              <input
                id={`${idPrefix}-cluster`}
                type="text"
                maxLength={64}
                disabled={disabled}
                placeholder="Worker clustering (default)"
                value={clusterOverride}
                onChange={(e) => setClusterOverride(e.target.value)}
                className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)]"
              />
            </div>
          </div>

          {limitsError && <InlineAlert tone="negative">{limitsError}</InlineAlert>}

          <div className="flex justify-end">
            <Button
              variant="primary"
              leftIcon={<Check className="h-4 w-4" />}
              loading={savingLimits}
              disabled={disabled}
              onClick={() => void saveLimitsAndBudget()}
            >
              Save dollar limits
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Risk thresholds */}
      <Card>
        <CardHeader
          title="Risk thresholds"
          description={
            r.is_default
              ? "Currently using standard defaults. Loosening any threshold requires Step-Up re-authentication."
              : "Stored thresholds. Loosening any threshold requires Step-Up re-authentication."
          }
          icon={<Shield className="h-4 w-4" />}
          meta={r.is_default ? <Badge tone="neutral">Standard defaults</Badge> : undefined}
        />
        <CardContent className="space-y-4">
          {deployment.family === "trend" && (
            <InlineAlert tone="info" title="Trend template exit guidance">
              Trend templates ({deployment.template_label}) already embed protective exits inside their signal rule.
              Leave per-position stops off unless explicitly pre-registered, as additional stops alter what the backtest
              measured.
            </InlineAlert>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {/* Stop-loss */}
            <div className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
              <Switch
                id={`${idPrefix}-sl-on`}
                label="Stop-loss"
                checked={stopLossOn}
                disabled={disabled}
                onCheckedChange={setStopLossOn}
              />
              <label htmlFor={`${idPrefix}-sl-val`} className="block text-[11px] text-[var(--q-text-muted)]">
                Fraction of entry price (e.g. 0.08)
              </label>
              <input
                id={`${idPrefix}-sl-val`}
                type="text"
                inputMode="decimal"
                disabled={disabled || !stopLossOn}
                value={stopLossText}
                onChange={(e) => setStopLossText(e.target.value)}
                className="q-num h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)] disabled:opacity-50"
              />
            </div>

            {/* Trailing stop */}
            <div className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
              <Select
                id={`${idPrefix}-trail-kind`}
                label="Trailing stop"
                value={trailingKind}
                disabled={disabled}
                onValueChange={(v) => setTrailingKind(v as "off" | "pct" | "atr")}
                options={[
                  { value: "off", label: "Off" },
                  { value: "pct", label: "Percentage (< 1)" },
                  { value: "atr", label: "ATR multiple (× ATR 20)" },
                ]}
              />
              <label htmlFor={`${idPrefix}-trail-val`} className="block text-[11px] text-[var(--q-text-muted)]">
                Trailing stop value
              </label>
              <input
                id={`${idPrefix}-trail-val`}
                type="text"
                inputMode="decimal"
                disabled={disabled || trailingKind === "off"}
                value={trailingValText}
                onChange={(e) => setTrailingValText(e.target.value)}
                className="q-num h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)] disabled:opacity-50"
              />
            </div>

            {/* Daily loss limit */}
            <div className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
              <Switch
                id={`${idPrefix}-dl-on`}
                label="Daily loss limit"
                checked={dailyLossOn}
                disabled={disabled}
                onCheckedChange={setDailyLossOn}
              />
              <label htmlFor={`${idPrefix}-dl-val`} className="block text-[11px] text-[var(--q-text-muted)]">
                Positive fraction of NAV (e.g. 0.05)
              </label>
              <input
                id={`${idPrefix}-dl-val`}
                type="text"
                inputMode="decimal"
                disabled={disabled || !dailyLossOn}
                value={dailyLossText}
                onChange={(e) => setDailyLossText(e.target.value)}
                className="q-num h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)] disabled:opacity-50"
              />
            </div>

            {/* Breakdown multiple */}
            <div className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
              <Switch
                id={`${idPrefix}-bd-on`}
                label="Breakdown multiple"
                checked={breakdownOn}
                disabled={disabled}
                onCheckedChange={setBreakdownOn}
              />
              <label htmlFor={`${idPrefix}-bd-val`} className="block text-[11px] text-[var(--q-text-muted)]">
                Multiple in [1, 5] (e.g. 1.25)
              </label>
              <input
                id={`${idPrefix}-bd-val`}
                type="text"
                inputMode="decimal"
                disabled={disabled || !breakdownOn}
                value={breakdownText}
                onChange={(e) => setBreakdownText(e.target.value)}
                className="q-num h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)] disabled:opacity-50"
              />
            </div>

            {/* Volatility breach */}
            <div className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
              <Switch
                id={`${idPrefix}-vb-on`}
                label="Volatility breach multiple"
                checked={volBreachOn}
                disabled={disabled}
                onCheckedChange={setVolBreachOn}
              />
              <label htmlFor={`${idPrefix}-vb-val`} className="block text-[11px] text-[var(--q-text-muted)]">
                Multiple in [1, 5] (e.g. 1.5)
              </label>
              <input
                id={`${idPrefix}-vb-val`}
                type="text"
                inputMode="decimal"
                disabled={disabled || !volBreachOn}
                value={volBreachText}
                onChange={(e) => setVolBreachText(e.target.value)}
                className="q-num h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)] disabled:opacity-50"
              />
            </div>

            {/* Cooldowns & stop check */}
            <div className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
              <Select
                id={`${idPrefix}-stop-check`}
                label="Stops checked at"
                value={stopCheck}
                disabled={disabled}
                onValueChange={(v) => setStopCheck(v as "close" | "intraday")}
                options={[
                  { value: "close", label: "Close" },
                  { value: "intraday", label: "Intraday" },
                ]}
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`${idPrefix}-reentry`} className="block text-[11px] text-[var(--q-text-muted)]">
                    Re-entry (0–63)
                  </label>
                  <input
                    id={`${idPrefix}-reentry`}
                    type="text"
                    inputMode="numeric"
                    disabled={disabled}
                    value={reentryText}
                    onChange={(e) => setReentryText(e.target.value)}
                    className="q-num mt-0.5 h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)]"
                  />
                </div>
                <div>
                  <label htmlFor={`${idPrefix}-losing`} className="block text-[11px] text-[var(--q-text-muted)]">
                    Losing stop (0–63)
                  </label>
                  <input
                    id={`${idPrefix}-losing`}
                    type="text"
                    inputMode="numeric"
                    disabled={disabled}
                    value={losingText}
                    onChange={(e) => setLosingText(e.target.value)}
                    className="q-num mt-0.5 h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 text-xs text-[var(--q-text-primary)]"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 border-t border-[var(--q-border-subtle)] pt-3">
            <Switch
              id={`${idPrefix}-ladder`}
              label="Drawdown ladder"
              checked={drawdownLadder}
              disabled={disabled}
              onCheckedChange={setDrawdownLadder}
            />
            <Switch
              id={`${idPrefix}-active-bd`}
              label="Active breakdown circuit breaker"
              checked={activeBreakdown}
              disabled={disabled}
              onCheckedChange={setActiveBreakdown}
            />
          </div>

          {riskError && <InlineAlert tone="negative">{riskError}</InlineAlert>}

          <div className="flex justify-end">
            <Button
              variant="primary"
              leftIcon={<Check className="h-4 w-4" />}
              loading={savingRisk}
              disabled={disabled}
              onClick={() => void saveRiskThresholds()}
            >
              Save risk thresholds
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
