import type { ReadinessCode, TickerIssue, TickerIssueCode } from "./types";

export const READINESS_MESSAGES: Record<ReadinessCode, string> = {
  invalid_status: "This version cannot start from where the strategy is now.",
  preregistration_missing: "Write down what you expect of this version and lock it.",
  backtest_missing: "Test this version on past data.",
  paper_trading_disabled: "Paper trading is switched off on the server.",
  kill_switch_engaged: "All trading is stopped. Allow it again on Overview.",
  validation_pending: "The worker is still testing, so there is no verdict yet.",
  limits_missing: "Save this strategy's money limits, above $0.",
  global_limits_missing: "Set the limits for the whole account on the Limits page.",
  capital_unavailable: "The account does not have enough money free for this strategy.",
  max_active_deployments: "The account already runs as many strategies as it allows.",
};

export const API_MESSAGES: Record<string, string> = {
  ...READINESS_MESSAGES,
  step_up_required: "Confirm it is you to continue.",
  totp_required_for_step_up:
    "This needs two-factor authentication. Set it up in your account settings on the main site first.",
  code_required: "Enter the 6-digit code from your authenticator app.",
  not_found: "Not found. It may have been removed.",
  name_taken: "Another strategy already has that name. Choose a different one.",
  deployment_stopped: "This strategy is stopped for good and cannot be changed.",
  preset_not_for_template: "That list does not fit this kind of strategy.",
  ticker_validation_failed: "Some tickers were refused. Fix the issues listed and try again.",
  preregistration_locked: "This version's hypothesis is already locked. It cannot be changed.",
  order_above_daily: "The largest single order cannot be above the daily limit.",
  position_above_capital: "The largest single holding cannot be above the money the strategy may use.",
  above_global_limit: "A value is above the account's limit. Lower it, or raise the account's limit first.",
  immediate_needs_liquidate: "Selling right now only works when you stop and sell.",
  looser_than_default: "A portfolio limit can be stricter than its default, never looser.",
  soft_looser_than_hard: "A warning level has to come before the hard limit.",
  unknown_limit: "That portfolio limit is not recognised.",
  combined_needs_two: "A combined test needs at least two strategies.",
  holdout_done: "The one-time holdout has already been run for this version.",
  holdout_queued: "The one-time holdout for this version is already waiting to run.",
  backtest_not_succeeded: "The one-time holdout needs a finished test of this version first.",
  not_current_version: "That test is of an older version. Test the current version first.",
  already_acknowledged: "This alert is already marked as seen.",
  override_reason_required: "It failed its test, so write 20 to 500 characters on why you want to run it anyway.",
  universe_drop_stale: "The refused tickers changed since you checked this list. Check it again.",
  preset_not_refused: "Every ticker in this list can be used, so use the whole list.",
  broker_check_nothing_to_check: "None of those tickers are in the instrument data.",
  broker_check_rate_limited: "Six broker checks were queued in the last hour. Wait a few minutes and try again.",
};

export const TICKER_ISSUE_CLAUSES: Record<TickerIssueCode, string> = {
  duplicate_ticker: "is listed more than once",
  unknown_ticker: "is not in the instrument data",
  delisted: "is delisted",
  insufficient_history: "has too little price history for this kind of strategy",
  etf_too_new: "is a fund with less than a year of history",
  etf_illiquid: "is a fund that trades under $5M a day, or its volume is unknown",
  leveraged_or_inverse: "is on our list of leveraged and inverse funds, which may miss some",
  cash_like: "is close to cash, which this kind of strategy refuses",
  alpaca_not_tradable: "cannot be traded at the broker",
  alpaca_not_fractionable: "can only be bought in whole shares at the broker",
  alpaca_unchecked: "has not been checked against the broker yet",
  asset_class_assumed: "has a guessed asset class. Correct it below if it is wrong",
  list_not_allowed: "This kind of strategy picks its stocks by rule, so it cannot use your own list.",
  list_too_short: "The list has fewer tickers than this kind of strategy needs.",
  list_too_long: "The list has more tickers than this kind of strategy allows.",
};

export function issueSentence(issue: Partial<TickerIssue> | null | undefined): string {
  const clause = issue?.code ? TICKER_ISSUE_CLAUSES[issue.code] : undefined;
  if (!issue?.ticker) return clause || String(issue?.message || "This list was refused.");
  return clause ? `${issue.ticker} ${clause}.` : `${issue.ticker}: ${issue.message || issue.code}`;
}

function validationSentence(detail: unknown[]): string {
  const first = (detail[0] ?? {}) as { loc?: unknown[]; msg?: unknown };
  const where = Array.isArray(first.loc) ? first.loc.filter((part) => part !== "body").join(".") : "";
  const what = typeof first.msg === "string" ? first.msg : "is not valid";
  return where ? `Check ${where}: ${what}.` : `Check the form: ${what}.`;
}

export function describeApiError(params: { status: number; code: string | null; detail: unknown }): string {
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
