import type { ReadinessCode, TickerIssue, TickerIssueCode } from "./types";

export const READINESS_MESSAGES: Record<ReadinessCode, string> = {
  invalid_status: "The deployment's current stage does not allow this step.",
  preregistration_missing: "Pre-register the hypothesis and gates for the current version first.",
  backtest_missing: "Run a backtest of the current version on a passed data snapshot first.",
  paper_trading_disabled: "Paper trading is switched off on the server.",
  kill_switch_engaged: "The kill switch is engaged. Release it on the Overview before activating.",
  validation_pending: "The sensitivity grid has not finished, so the validation verdict is still pending.",
  limits_missing: "Set this deployment's dollar limits, with capital above zero.",
  global_limits_missing: "Set the account-wide limits on the Risk & Limits page first.",
  capital_unavailable: "Activating would allocate more than the total capital cap allows.",
  max_active_deployments: "The maximum number of active deployments is already reached.",
};

export const API_MESSAGES: Record<string, string> = {
  ...READINESS_MESSAGES,
  step_up_required: "Confirm it is you to continue.",
  totp_required_for_step_up:
    "Two-factor authentication is required for this action. Set up 2FA in Portfolio Account Settings first.",
  code_required: "Enter the 6-digit code from your authenticator app.",
  not_found: "Not found. It may have been removed.",
  name_taken: "A deployment with that name already exists. Choose another name.",
  deployment_stopped: "This deployment is stopped and can no longer be changed.",
  preset_not_for_template: "That preset universe does not fit the chosen template.",
  ticker_validation_failed: "Some tickers were refused. Fix the issues listed and try again.",
  preregistration_locked:
    "This version is already pre-registered. A pre-registration is written once and never replaced.",
  order_above_daily: "The per-order cap cannot be above the daily cap.",
  position_above_capital: "The position cap cannot be above the allocated capital.",
  above_global_limit: "A value is above the account-wide limit. Lower it, or raise the global limit first.",
  immediate_needs_liquidate: "Liquidating now only works with the liquidate stop mode.",
  looser_than_default: "A portfolio limit can only be as tight as, or tighter than, its default.",
  soft_looser_than_hard: "A soft limit must be tighter than its hard limit.",
  unknown_limit: "That portfolio limit is not recognised.",
  combined_needs_two: "A combined backtest needs at least two deployments.",
  holdout_done: "The one-time holdout has already been run for this version.",
  holdout_queued: "The holdout for this version is already queued.",
  backtest_not_succeeded: "The holdout needs a backtest of this version that succeeded.",
  not_current_version: "That backtest is of an older version. Run a backtest of the current version first.",
  already_acknowledged: "This alert was already acknowledged.",
  override_reason_required:
    "Write a 20 to 500 character override reason to activate a rejected backtest.",
  universe_drop_stale:
    "The preset's refused tickers changed since you checked it. Check the preset again and use the updated list.",
  preset_not_refused: "This preset passes every check as-is; use the preset directly.",
  broker_check_nothing_to_check: "None of those symbols are in the instrument reference.",
  broker_check_rate_limited:
    "Six broker checks were queued in the last hour. Wait a few minutes and try again.",
};

export const TICKER_ISSUE_CLAUSES: Record<TickerIssueCode, string> = {
  duplicate_ticker: "is listed more than once",
  unknown_ticker: "is not in the instrument reference",
  delisted: "is delisted",
  insufficient_history: "has less price history than the template's warm-up",
  etf_too_new: "is a fund with under a year (252 sessions) of history",
  etf_illiquid: "is a fund trading under $5M a day (63-day median), or its volume is unknown",
  leveraged_or_inverse: "is a leveraged or inverse fund (from a curated list, which is not exhaustive)",
  cash_like: "is cash-like, which this template refuses",
  alpaca_not_tradable: "is not tradable at the broker",
  alpaca_not_fractionable: "is not fractionable at the broker, so orders round to whole shares",
  alpaca_unchecked: "has not been checked against the broker yet",
  asset_class_assumed: "has an assumed asset class; set it below if it is wrong",
  list_not_allowed: "This template builds its universe by rule, so a custom list is not allowed.",
  list_too_short: "The list has fewer tickers than the template needs.",
  list_too_long: "The list has more tickers than the template allows.",
};

export function issueSentence(issue: Partial<TickerIssue> | null | undefined): string {
  const clause = issue?.code ? TICKER_ISSUE_CLAUSES[issue.code] : undefined;
  if (!issue?.ticker) return clause || String(issue?.message || "This list was refused.");
  return clause ? `${issue.ticker} ${clause}.` : `${issue.ticker}: ${issue.message || issue.code}`;
}

function validationSentence(detail: unknown[]): string {
  const first = (detail[0] ?? {}) as { loc?: unknown[]; msg?: unknown };
  const where = Array.isArray(first.loc)
    ? first.loc.filter((part) => part !== "body").join(".")
    : "";
  const what = typeof first.msg === "string" ? first.msg : "is not valid";
  return where ? `Check ${where}: ${what}.` : `Check the form: ${what}.`;
}

export function describeApiError(params: {
  status: number;
  code: string | null;
  detail: unknown;
}): string {
  const { status, code, detail } = params;
  if (code && API_MESSAGES[code]) return API_MESSAGES[code];
  if (status === 0) return "Could not reach the API. Check the connection and try again.";
  if (status === 401) return "Your session has ended. Sign in again.";
  if (status === 403) return "Quant is not available to this account.";
  if (status === 404) return "Not found. Quant may be switched off, or this was removed.";
  if (status === 409) return "This changed since it was loaded. Reload and try again.";
  if (status === 422 && Array.isArray(detail) && detail.length > 0) {
    return validationSentence(detail);
  }
  if (status === 422) return "Some values are not valid. Check the form and try again.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  return "Something went wrong. Try again.";
}
