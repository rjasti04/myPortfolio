/**
 * Plumbing for the Quant page (`/quant.html`, ADR-035): one request helper,
 * the sentence for every reason code the API refuses with, and the job
 * poller.
 *
 * `server/schemas/quant.py` is the wire contract. Every route is under
 * `/api/quant`; a refusal carries its reason code as a bare `detail` string,
 * except ticker validation, whose 422 `detail` is
 * `{code: "ticker_validation_failed", issues, refusals, warnings}` - the same
 * TickerIssues, blocking refusals first and then split (R136). A code is
 * always shown as a sentence, never as raw JSON (R52).
 *
 * Nothing here touches the DOM.
 */

import { API_BASE } from "../analytics.js";
import { authenticatedFetch } from "../auth.js";

/** `/quant/...` on the API base, read at call time (API_BASE is live). */
export function quantUrl(path) {
  return `${API_BASE}/quant${path}`;
}

/* Readiness codes (`DeploymentOut.readiness`): what blocks `/shadow` or
   `/activate`, each worded as what to do next. */
export const READINESS = {
  invalid_status: "The deployment's current stage does not allow this step.",
  preregistration_missing: "Pre-register the hypothesis and gates for the current version first.",
  backtest_missing: "Run a backtest of the current version on a passed data snapshot first.",
  paper_trading_disabled: "Paper trading is switched off on the server.",
  kill_switch_engaged: "The kill switch is engaged. Release it on the Overview before activating.",
  validation_pending: "The sensitivity grid has not finished, so the validation verdict is still pending.",
  limits_missing: "Set this deployment's dollar limits, with capital above zero.",
  global_limits_missing: "Set the account-wide limits on the Limits tab first.",
  capital_unavailable: "Activating would allocate more than the total capital cap allows.",
  max_active_deployments: "The maximum number of active deployments is already reached.",
};

/* Every other coded refusal (spec "PR 3 contract", route table). */
export const MESSAGES = {
  ...READINESS,
  step_up_required: "Confirm it is you to continue.",
  totp_required_for_step_up: "Two-factor authentication is required for this action. Set up 2FA in Account Settings first.",
  code_required: "Enter the 6-digit code from your authenticator app.",
  not_found: "Not found. It may have been removed.",
  name_taken: "A deployment with that name already exists. Choose another name.",
  deployment_stopped: "This deployment is stopped and can no longer be changed.",
  preset_not_for_template: "That preset universe does not fit the chosen template.",
  ticker_validation_failed: "Some tickers were refused. Fix the issues listed and try again.",
  universe_drop_stale: "The refused tickers have changed since the preset was checked. Go back to the Universe step and check it again.",
  preset_not_refused: "That preset now passes as frozen. Go back to the Universe step and use the preset itself.",
  broker_check_nothing_to_check: "None of these tickers is in the instrument reference, so there is nothing to ask the broker.",
  broker_check_rate_limited: "The broker has been asked as often as an hour allows. Try again later.",
  preregistration_locked: "This version is already pre-registered. A pre-registration is written once and never replaced.",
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
};

/* `TickerIssue.code`, as the clause that follows the ticker. */
export const TICKER_ISSUES = {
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

/* `TickerIssue.rule`: the family a code belongs to (R136), as "dropped by the ..." reads it. */
export const TICKER_RULES = {
  list: "list rule",
  reference: "instrument-reference rule",
  history: "price-history rule",
  liquidity: "liquidity rule",
  fund_type: "fund-type rule",
  broker: "broker rule",
  asset_class: "asset-class rule",
};

/** One ticker a derived list dropped (R137): the rule that dropped it, then why. */
export function droppedSentence(item) {
  const rule = TICKER_RULES[item?.rule];
  const why = TICKER_ISSUES[item?.code] || String(item?.message || "was refused");
  return `${item?.ticker}: dropped by ${rule ? `the ${rule}` : "a ticker rule"} - it ${why}.`;
}

/** One ticker issue as a sentence. */
export function issueSentence(issue) {
  const clause = TICKER_ISSUES[issue?.code];
  if (!issue?.ticker) return clause || String(issue?.message || "This list was refused.");
  return clause ? `${issue.ticker} ${clause}.` : `${issue.ticker}: ${issue.message || issue.code}`;
}

/** Pydantic's 422 list as one sentence ("Check params.top_k: ..."). */
function validationSentence(detail) {
  const first = detail[0] || {};
  const where = Array.isArray(first.loc) ? first.loc.filter((part) => part !== "body").join(".") : "";
  const what = typeof first.msg === "string" ? first.msg : "is not valid";
  return where ? `Check ${where}: ${what}.` : `Check the form: ${what}.`;
}

/** The sentence for a failed `send()` result. */
export function describe(result) {
  const status = result?.status ?? 0;
  const code = result?.code ?? null;
  if (code && MESSAGES[code]) return MESSAGES[code];
  if (status === 0) return "Could not reach the API. Check the connection and try again.";
  if (status === 401) return "Your session has ended. Sign in again.";
  if (status === 403) return "Quant is not available to this account.";
  if (status === 404) return "Not found. Quant may be switched off, or this was removed.";
  if (status === 409) return "This changed since it was loaded. Reload and try again.";
  if (status === 422 && Array.isArray(result?.detail) && result.detail.length) return validationSentence(result.detail);
  if (status === 422) return "Some values are not valid. Check the form and try again.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  return "Something went wrong. Try again.";
}

async function readJson(response) {
  try {
    if (response.status === 204) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * One request to `/api/quant{path}` through `authenticatedFetch` (which
 * refreshes an expired token once). Never throws: a network failure is
 * `status: 0`. Returns `{ok, status, data, detail, code, issues, message}`.
 */
export async function send(path, { method = "GET", json } = {}) {
  const init = { method };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers = { "Content-Type": "application/json" };
  }
  let response;
  try {
    response = await authenticatedFetch(quantUrl(path), init);
  } catch {
    const result = { ok: false, status: 0, data: null, detail: null, code: null, issues: [] };
    return { ...result, message: describe(result) };
  }
  const data = await readJson(response);
  const detail = data && typeof data === "object" && !Array.isArray(data) ? (data.detail ?? null) : null;
  let code = typeof detail === "string" ? detail : null;
  let issues = [];
  if (detail && typeof detail === "object" && !Array.isArray(detail) && typeof detail.code === "string") {
    code = detail.code;
    issues = Array.isArray(detail.issues) ? detail.issues : [];
  }
  const result = { ok: response.ok, status: response.status, data, detail, code, issues };
  return { ...result, message: response.ok ? "" : describe(result) };
}

/** A refusal that means the role or the feature is gone, not a step-up prompt. */
export function isDenied(result) {
  return result.status === 401 || (result.status === 403 && result.code !== "step_up_required");
}

// --- Polling ------------------------------------------------------------------------
// Jobs (`GET /quant/jobs/{id}`) and a run's sensitivity grid are polled with a
// growing delay, stop once done, pause while the page is hidden and stop on
// `pagehide` or sign-out. Lists (the Backtests runs while one is unfinished, the
// Overview and the Data tab's health) are polled the same way on a slower clock
// that starts after the first draw (R135).

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const timing = { initial: 1500, max: 15000, factor: 1.6 };
const listTiming = { initial: 5000, max: 30000, factor: 1.5 };
const polls = new Set();

/** Tests shorten the delays. */
export function setPollTiming(next) {
  Object.assign(timing, next);
}

/** Tests shorten the list delays (R135). */
export function setListPollTiming(next) {
  Object.assign(listTiming, next);
}

function isHidden() {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * Calls `fetchOnce()` until `isDone(result)` (or the poll is stopped, or
 * `isCurrent()` turns false - the run was replaced, the tab cleared), handing
 * each result to `onUpdate`. Resolves the last result, or null when stopped.
 */
export function poll(fetchOnce, isDone, { onUpdate = () => {}, isCurrent = () => true, clock = timing, wait = false } = {}) {
  return new Promise((resolve) => {
    const handle = { timer: null, stopped: false, waiting: false };
    let delay = clock.initial;
    const finish = (value) => {
      if (handle.stopped) return;
      handle.stopped = true;
      clearTimeout(handle.timer);
      polls.delete(handle);
      resolve(value);
    };
    const tick = async () => {
      if (handle.stopped) return;
      if (!isCurrent()) {
        finish(null);
        return;
      }
      if (isHidden()) {
        handle.waiting = true;
        return;
      }
      const result = await fetchOnce();
      if (handle.stopped) return;
      if (!isCurrent()) {
        finish(null);
        return;
      }
      onUpdate(result);
      if (isDone(result)) {
        finish(result);
        return;
      }
      handle.timer = setTimeout(tick, delay);
      delay = Math.min(clock.max, delay * clock.factor);
    };
    handle.stop = () => finish(null);
    handle.resume = () => {
      if (!handle.waiting || handle.stopped) return;
      handle.waiting = false;
      tick();
    };
    polls.add(handle);
    if (wait) {
      // A list was just drawn: its first re-read waits one delay.
      handle.timer = setTimeout(tick, delay);
      delay = Math.min(clock.max, delay * clock.factor);
    } else {
      tick();
    }
  });
}

/**
 * Re-reads a list the page has just drawn (R135): `fetchOnce` after a delay that grows from
 * 5 s to 30 s, `onUpdate` with each answer, until `isDone(answer)` or `isCurrent()` turns
 * false. Paused while the page is hidden, stopped on sign-out and `pagehide` like any poll.
 */
export function pollList(fetchOnce, isDone, { onUpdate, isCurrent } = {}) {
  return poll(fetchOnce, isDone, { onUpdate, isCurrent, clock: listTiming, wait: true });
}

/** A list poll's end: the caller is refused or the list is gone; a transient failure retries. */
export function listGone(result) {
  return !result.ok && (result.status === 401 || result.status === 403 || result.status === 404);
}

/* `JobOut.result` is the worker's result, passed through
   (`server/quant_worker/engine/research.py`): a `backtest` job gives
   `{mode, backtest_run_ids: [...], snapshot_id, config_hash, n_trials,
   sensitivity_job_id}`, a holdout `{mode: "holdout", holdout_run_id, ...}`. */

/** The first run a finished `backtest` job wrote, or null. */
export function jobRunId(job) {
  const ids = job?.result?.backtest_run_ids;
  return Array.isArray(ids) && ids.length ? ids[0] : null;
}

/** The holdout run a finished holdout job wrote, or null. */
export function jobHoldoutId(job) {
  return job?.result?.holdout_run_id ?? null;
}

/** Polls one job to a terminal status. A failed request ends the poll too. */
export function pollJob(id, { onUpdate, isCurrent } = {}) {
  return poll(
    () => send(`/jobs/${encodeURIComponent(id)}`),
    (result) => !result.ok || TERMINAL.has(result.data?.status),
    { onUpdate, isCurrent }
  );
}

/** Polls a backtest run until it has finished and its sensitivity grid is done or failed - or no
 *  grid follows it (`none`: a failed, walk-forward or combined run, R88). */
export function pollRun(id, { onUpdate, isCurrent } = {}) {
  return poll(
    () => send(`/backtests/${encodeURIComponent(id)}`),
    (result) =>
      !result.ok ||
      result.data?.status === "failed" ||
      result.data?.sensitivity_status === "done" ||
      result.data?.sensitivity_status === "failed" ||
      result.data?.sensitivity_status === "none",
    { onUpdate, isCurrent }
  );
}

/** Stops every poll in flight (sign-out, page hide). */
export function stopPolls() {
  for (const handle of [...polls]) handle.stop();
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (isHidden()) return;
    for (const handle of [...polls]) handle.resume();
  });
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", stopPolls);
}
