/** Plain words for the risk ledger: what was hit, and what the worker did about it. */

import type { RiskEventOut } from "@/api/types";
import { humanize } from "./format";
import { limitName } from "./portfolio-limits";

const HIT: Record<string, string> = {
  account_triggers: "A loss limit for the whole account",
  portfolio_limits: "A limit on all holdings together",
  dollar_limits: "The strategy's money limits",
  daily_loss: "The strategy's daily loss limit",
  breakdown_multiple: "Loss compared with the test",
  active_breakdown: "Falling behind the benchmark",
  vol_breach: "The strategy's volatility limit",
  stop_loss: "Stop-loss",
  trailing_stop: "Trailing stop",
  kill_switch: "Kill switch",
  frozen_price: "A price that stopped moving",
  quarantine: "A ticker with bad data",
  risk_drift_reallocation: "Shares of the risk that drifted apart",
  kill_halve: "Results far from the test",
};

const DONE: Record<string, string> = {
  pause: "Paused the strategy",
  protective_exit: "Sold the holding",
  protective_exit_queued: "Will sell the holding next session",
  clip_and_carry: "Cut the orders to fit",
  blocked: "Blocked the order",
  engaged: "Stopped all trading",
  kill_switch: "Stopped all trading",
  budget_multiplier: "Cut the risk budgets",
  scale_down: "Scaled it down",
  signal_frozen: "Kept the last signal and stopped buying",
  intraday_suspended: "Stopped checking its stops for the day",
  propose_reallocation: "Suggested new shares",
  propose_halve: "Suggested half the size",
};

export function riskHit(event: Pick<RiskEventOut, "kind">): string {
  return HIT[event.kind] ?? limitName(event.kind);
}

export function riskDone(event: Pick<RiskEventOut, "action" | "decision">): string {
  if (!event.action) return "—";
  const done = DONE[event.action] ?? humanize(event.action);
  return event.decision ? `${done} (you ${event.decision} it)` : done;
}
