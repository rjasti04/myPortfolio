import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Wand2 } from "lucide-react";
import { quantSend } from "@/api/client";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BudgetsOut, DeploymentOut, DollarLimitsIn, RiskThresholdsIn } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader } from "@/components/ui/Card";
import { Facts } from "@/components/ui/Facts";
import { Field } from "@/components/ui/Field";
import { buildReturnHref } from "@/components/ui/ReturnToBanner";
import { Select } from "@/components/ui/Select";
import { InlineAlert } from "@/components/ui/States";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toast";
import { fmtMoney, fmtNum, fmtPct } from "@/lib/format";
import { validateNumberString } from "@/lib/params-schema";

const MONEY_LABELS = {
  capital: "Money this strategy may use",
  order: "Largest single order",
  daily: "Most it may trade in a day",
  position: "Largest single holding",
} as const;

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
    const { limits, budget } = deployment;
    return (
      <div className="space-y-5">
        <InlineAlert tone="info">The site owner sets these. You can read them, not change them.</InlineAlert>
        <Card>
          <CardHeader title="What it may spend" />
          <CardContent className="pt-3">
            {limits ? (
              <Facts
                items={[
                  { label: MONEY_LABELS.capital, value: fmtMoney(limits.allocated_capital) },
                  { label: MONEY_LABELS.order, value: fmtMoney(limits.max_order_notional) },
                  { label: MONEY_LABELS.daily, value: fmtMoney(limits.max_daily_notional) },
                  { label: MONEY_LABELS.position, value: fmtMoney(limits.max_position_notional) },
                ]}
              />
            ) : (
              <p>No money limits yet.</p>
            )}
            <p className="mt-4 text-[var(--q-text-secondary)]">
              Risk budget: {budget.is_default ? "an equal share for each group" : `${fmtPct(budget.budget_vol)} a year`}
              {budget.cluster_override ? `. Group: ${budget.cluster_override}` : ""}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader title="Automatic brakes" meta={r.is_default ? "Standard settings" : "Custom settings"} />
          <CardContent className="pt-3">
            <Facts
              items={[
                { label: "Stop-loss", value: r.stop_loss_pct !== null ? fmtPct(r.stop_loss_pct) : "Off" },
                {
                  label: "Trailing stop",
                  value:
                    r.trailing_stop_kind === "pct"
                      ? fmtPct(r.trailing_stop_value)
                      : r.trailing_stop_kind === "atr"
                        ? `${fmtNum(r.trailing_stop_value)} × the average daily range`
                        : "Off",
                },
                { label: "Daily loss limit", value: r.daily_loss_pct !== null ? fmtPct(r.daily_loss_pct) : "Off" },
                { label: "Stops are checked", value: r.stop_check === "close" ? "At the close" : "During the day" },
                { label: "Drawdown ladder", value: r.drawdown_ladder ? "On" : "Off" },
                {
                  label: "Loss compared with the test",
                  value: r.breakdown_multiple !== null ? `${fmtNum(r.breakdown_multiple)} ×` : "Off",
                },
              ]}
            />
          </CardContent>
        </Card>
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
      label: MONEY_LABELS.capital,
      ...MONEY_RULE,
    });
    const maxOrder = validateNumberString(maxOrderText, {
      label: MONEY_LABELS.order,
      ...MONEY_RULE,
    });
    const maxDaily = validateNumberString(maxDailyText, {
      label: MONEY_LABELS.daily,
      ...MONEY_RULE,
    });
    const maxPos = validateNumberString(maxPosText, {
      label: MONEY_LABELS.position,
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
      setLimitsError("The largest single order cannot be above what it may trade in a day.");
      return;
    }
    if (maxPos.value! > allocated.value!) {
      setLimitsError("The largest single holding cannot be above the money this strategy may use.");
      return;
    }
    const cleanCluster = clusterOverride.trim() || null;
    if (cleanCluster && cleanCluster.length > 64) {
      setLimitsError("The group name can have at most 64 characters.");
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
      setLimitsError(limitsRes.message || "Could not save the money limits.");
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
        setLimitsError(budgetRes.message || "The money limits are saved, but the risk budget is not.");
        return;
      }
      const refreshed = await quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(deployment.id)}`);
      if (refreshed.ok && refreshed.data) {
        latestDep = refreshed.data;
      }
    }

    setSavingLimits(false);
    onUpdated(latestDep);
    notify({ title: "Money limits saved", tone: "positive" });
  };

  const saveRiskThresholds = async () => {
    setRiskError(null);
    const stopLoss = stopLossOn
      ? validateNumberString(stopLossText, { label: "Stop-loss fraction", ...FRACTION_RULE })
      : { value: null, error: null };
    const dailyLoss = dailyLossOn
      ? validateNumberString(dailyLossText, { label: "Daily loss fraction", ...FRACTION_RULE })
      : { value: null, error: null };
    const breakdown = breakdownOn
      ? validateNumberString(breakdownText, { label: "Times the worst tested fall", ...MULTIPLE_RULE })
      : { value: null, error: null };
    const volBreach = volBreachOn
      ? validateNumberString(volBreachText, {
          label: "Times the risk budget",
          ...MULTIPLE_RULE,
        })
      : { value: null, error: null };
    const reentry = validateNumberString(reentryText, {
      label: "Wait after a stop",
      integer: true,
      min: 0,
      max: 63,
    });
    const losing = validateNumberString(losingText, {
      label: "Wait after a loss",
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
      setRiskError(res.message || "Could not save the automatic brakes.");
      return;
    }
    onUpdated(res.data);
    notify({ title: "Automatic brakes saved", tone: "positive" });
  };

  const brake = {
    inputMode: "decimal" as const,
    numeric: true,
  };

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="What it may spend"
          description="Needed before it can run on paper. Raising one later asks for your password and authenticator code."
        />
        <CardContent className="space-y-5">
          {globalLimits ? (
            <p>
              The account has <strong className="q-num font-semibold">{fmtMoney(remainingCap)}</strong> free of{" "}
              <span className="q-num">{fmtMoney(globalLimits.total_capital_cap, 0)}</span>. Its own limits are{" "}
              <span className="q-num">{fmtMoney(globalLimits.max_order_notional, 0)}</span> an order and{" "}
              <span className="q-num">{fmtMoney(globalLimits.max_daily_notional, 0)}</span> a day.
            </p>
          ) : globalLimitsQuery.isSuccess ? (
            <InlineAlert tone="warning" title="The account has no limits yet">
              Set the limits for the whole account first. This strategy has to fit inside them.{" "}
              <Link
                to={buildReturnHref("/risk", `/deployments/${deployment.id}?step=limits`, deployment.name)}
                className="font-semibold text-[var(--q-accent)] underline underline-offset-4"
              >
                Open Limits
              </Link>
            </InlineAlert>
          ) : null}

          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
            <Field
              id={`${idPrefix}-allocated`}
              label={MONEY_LABELS.capital}
              hint="In dollars. It starts with a quarter of this and grows each month it behaves."
              inputMode="decimal"
              numeric
              disabled={disabled}
              value={allocatedText}
              onValueChange={setAllocatedText}
            />
            <div className="flex flex-col items-start justify-end">
              <Button
                leftIcon={<Wand2 className="h-4 w-4" />}
                disabled={!canQuickFillCaps}
                onClick={quickFillStandardCaps}
              >
                Fill in the other three
              </Button>
              <p className="mt-1 text-xs text-[var(--q-text-secondary)]">
                Uses 10% an order, 25% a day and 25% a holding.
              </p>
            </div>
            <Field
              id={`${idPrefix}-max-order`}
              label={MONEY_LABELS.order}
              hint="In dollars. No higher than the daily limit."
              inputMode="decimal"
              numeric
              disabled={disabled}
              value={maxOrderText}
              onValueChange={setMaxOrderText}
            />
            <Field
              id={`${idPrefix}-max-daily`}
              label={MONEY_LABELS.daily}
              hint="In dollars, buys and sells together."
              inputMode="decimal"
              numeric
              disabled={disabled}
              value={maxDailyText}
              onValueChange={setMaxDailyText}
            />
            <Field
              id={`${idPrefix}-max-pos`}
              label={MONEY_LABELS.position}
              hint="In dollars. No higher than the money it may use."
              inputMode="decimal"
              numeric
              disabled={disabled}
              value={maxPosText}
              onValueChange={setMaxPosText}
            />
          </div>

          <details open={budgetVolText !== "" || clusterOverride !== "" || undefined}>
            <summary className="min-h-6 cursor-pointer text-sm font-semibold">Share of the risk (optional)</summary>
            <div className="mt-3 grid gap-x-6 gap-y-5 sm:grid-cols-2">
              <Field
                id={`${idPrefix}-budget-vol`}
                label="Risk budget"
                hint="Yearly volatility as a fraction, up to 0.25. Empty means an equal share for each group."
                inputMode="decimal"
                numeric
                disabled={disabled}
                value={budgetVolText}
                onValueChange={setBudgetVolText}
              />
              <Field
                id={`${idPrefix}-cluster`}
                label="Group"
                hint="Strategies in one group share its risk. Empty lets the worker group them."
                maxLength={64}
                disabled={disabled}
                value={clusterOverride}
                onValueChange={setClusterOverride}
              />
            </div>
          </details>

          {limitsError && <InlineAlert tone="negative">{limitsError}</InlineAlert>}
          <Button
            variant="primary"
            loading={savingLimits}
            disabled={disabled}
            onClick={() => void saveLimitsAndBudget()}
          >
            Save money limits
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader
          title="Automatic brakes"
          description="What the worker does without asking you. Loosening one asks for your password and authenticator code."
          meta={r.is_default ? "Standard settings" : "Custom settings"}
        />
        <CardContent className="space-y-5">
          {deployment.family === "trend" && (
            <InlineAlert tone="info">
              Trend strategies already sell when the trend ends. Leave the two stops off unless you planned them,
              because they change what the test measured.
            </InlineAlert>
          )}

          <div className="grid gap-x-8 gap-y-7 sm:grid-cols-2">
            <Brake help="Sells a holding that falls this far below its average buying price.">
              <Switch
                id={`${idPrefix}-sl-on`}
                label="Stop-loss"
                checked={stopLossOn}
                disabled={disabled}
                onCheckedChange={setStopLossOn}
              />
              <Field
                {...brake}
                id={`${idPrefix}-sl-val`}
                label="Stop-loss fraction"
                hint="0.08 means 8%."
                disabled={disabled || !stopLossOn}
                value={stopLossText}
                onValueChange={setStopLossText}
              />
            </Brake>

            <Brake help="Sells a holding that falls this far below its highest close since you bought it.">
              <Select
                id={`${idPrefix}-trail-kind`}
                label="Trailing stop"
                value={trailingKind}
                disabled={disabled}
                onValueChange={(v) => setTrailingKind(v as "off" | "pct" | "atr")}
                options={[
                  { value: "off", label: "Off" },
                  { value: "pct", label: "A fraction of the price" },
                  { value: "atr", label: "A multiple of the average daily range" },
                ]}
              />
              <Field
                {...brake}
                id={`${idPrefix}-trail-val`}
                label="Trailing stop value"
                hint={trailingKind === "atr" ? "3 means three times the 20-day range." : "0.10 means 10%."}
                disabled={disabled || trailingKind === "off"}
                value={trailingValText}
                onValueChange={setTrailingValText}
              />
            </Brake>

            <Brake help="Pauses the strategy when it loses this much in one day.">
              <Switch
                id={`${idPrefix}-dl-on`}
                label="Daily loss limit"
                checked={dailyLossOn}
                disabled={disabled}
                onCheckedChange={setDailyLossOn}
              />
              <Field
                {...brake}
                id={`${idPrefix}-dl-val`}
                label="Daily loss fraction"
                hint="0.05 means 5% of the strategy's value."
                disabled={disabled || !dailyLossOn}
                value={dailyLossText}
                onValueChange={setDailyLossText}
              />
            </Brake>

            <Brake help="Pauses the strategy when it falls this many times further than the worst fall in its test.">
              <Switch
                id={`${idPrefix}-bd-on`}
                label="Loss compared with the test"
                checked={breakdownOn}
                disabled={disabled}
                onCheckedChange={setBreakdownOn}
              />
              <Field
                {...brake}
                id={`${idPrefix}-bd-val`}
                label="Times the worst tested fall"
                hint="From 1 to 5."
                disabled={disabled || !breakdownOn}
                value={breakdownText}
                onValueChange={setBreakdownText}
              />
            </Brake>

            <Brake help="Shrinks the strategy when its 20-day swings go above this many times its risk budget.">
              <Switch
                id={`${idPrefix}-vb-on`}
                label="Volatility limit"
                checked={volBreachOn}
                disabled={disabled}
                onCheckedChange={setVolBreachOn}
              />
              <Field
                {...brake}
                id={`${idPrefix}-vb-val`}
                label="Times the risk budget"
                hint="From 1 to 5."
                disabled={disabled || !volBreachOn}
                value={volBreachText}
                onValueChange={setVolBreachText}
              />
            </Brake>

            <Brake help="How often the two stops are checked, and how many trading days pass before it may buy the same thing again.">
              <Select
                id={`${idPrefix}-stop-check`}
                label="Stops are checked"
                value={stopCheck}
                disabled={disabled}
                onValueChange={(v) => setStopCheck(v as "close" | "intraday")}
                options={[
                  { value: "close", label: "At the close" },
                  { value: "intraday", label: "During the day" },
                ]}
              />
              <div className="grid grid-cols-2 gap-4">
                <Field
                  id={`${idPrefix}-reentry`}
                  label="Wait after a stop"
                  hint="0 to 63 days."
                  inputMode="numeric"
                  numeric
                  disabled={disabled}
                  value={reentryText}
                  onValueChange={setReentryText}
                />
                <Field
                  id={`${idPrefix}-losing`}
                  label="Wait after a loss"
                  hint="0 to 63 days."
                  inputMode="numeric"
                  numeric
                  disabled={disabled}
                  value={losingText}
                  onValueChange={setLosingText}
                />
              </div>
            </Brake>

            <Brake help="Cuts the strategy's size once it is down 10%, to a quarter by 25% down, and restores it the same way.">
              <Switch
                id={`${idPrefix}-ladder`}
                label="Drawdown ladder"
                checked={drawdownLadder}
                disabled={disabled}
                onCheckedChange={setDrawdownLadder}
              />
            </Brake>

            <Brake help="Pauses a stock-picking strategy that falls much further behind its benchmark than its test did.">
              <Switch
                id={`${idPrefix}-active-bd`}
                label="Falling behind the benchmark"
                checked={activeBreakdown}
                disabled={disabled}
                onCheckedChange={setActiveBreakdown}
              />
            </Brake>
          </div>

          {riskError && <InlineAlert tone="negative">{riskError}</InlineAlert>}
          <Button loading={savingRisk} disabled={disabled} onClick={() => void saveRiskThresholds()}>
            Save automatic brakes
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function Brake({ help, children }: { help: string; children: ReactNode }) {
  return (
    <div className="space-y-3 border-t border-[var(--q-rule)] pt-4">
      {children}
      <p className="text-xs text-[var(--q-text-secondary)]">{help}</p>
    </div>
  );
}
