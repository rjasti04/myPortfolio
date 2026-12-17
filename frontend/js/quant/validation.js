/**
 * The validation report for one backtest run (`BacktestOut`, the contract's
 * "Backtest JSON"), and the Validation tab that shows it.
 *
 * `renderReport(run)` draws: the verdict and hindsight labels, the headline
 * metrics (with the trial count, DSR and PSR), the `gate_results` table, the
 * NAV, frictionless-NAV and drawdown charts from `weekly_series`, the
 * sensitivity grid (progress while it runs; then the plateau reading, the
 * tornado and every heatmap), the holdout, the pre-registration and a
 * generic rendering of `diagnostics`. Any part may be NULL and says so.
 *
 * The wizard and the Backtests tab reuse it; while a run's grid is pending
 * the caller polls `pollRun` and swaps the report in when it is done.
 */

import { describe, pollRun, send } from "./api.js";
import { chartTable, heatmap, lineChart, sparkline, tornado } from "./charts.js";
import { selectField } from "../admin-ui.js";
import {
  badge,
  card,
  el,
  emptyState,
  facts,
  failure,
  familyHoldoutNotice,
  fmtMoney,
  fmtNum,
  fmtPct,
  formatDate,
  gateBadge,
  hashText,
  hindsightBadge,
  humanize,
  keyValue,
  loading,
  message,
  modeLabel,
  notJudged,
  passBadge,
  sentenceList,
  sourceHoldoutNotice,
  tip,
  verdictBadge,
} from "./dom.js";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);

/* R124: before R102 (2026-12-14) a missing trial-Sharpe variance was read as 0, so N trials
   deflated nothing: the stored SR0 (`significance.expected_max_sharpe`) was exactly 0 and the
   DSR equalled the PSR. Such a run stored no method. */
const PRE_FIX_LABEL = "DSR not deflated (pre-fix method)";
const PRE_FIX_METHOD = "Version 1, before 2026-12-14: a missing trial-Sharpe variance was read as 0";
const VARIANCE_SOURCES = {
  declared: "a declared variance",
  trials: "the family's trials",
  grid: "the sensitivity grid's default points",
};

/* The stored SR0 says it exactly; where the run's diagnostics are not at hand, a DSR equal to
   its PSR does (a deflated run's could only match it where both round to 0 or 1). */
function preFixDsr(metrics, significance) {
  if (metrics.dsr_method || !isNum(metrics.n_trials) || metrics.n_trials <= 1 || !isNum(metrics.dsr)) return false;
  if (significance && typeof significance === "object" && "expected_max_sharpe" in significance) {
    return significance.expected_max_sharpe === 0;
  }
  return metrics.dsr === metrics.psr_zero;
}

/* How the DSR was deflated (`dsr_method`, R124), in words. */
function dsrMethodText(method, metrics, preFix) {
  if (preFix) return PRE_FIX_METHOD;
  if (!method || typeof method !== "object") return null;
  const version = isNum(method.version) ? `Version ${method.version}` : "Version unknown";
  const source = VARIANCE_SOURCES[method.variance_source];
  if (source) {
    const count = isNum(method.n_variance) ? ` (${fmtNum(method.n_variance, 0)} Sharpes)` : "";
    return `${version}: variance from ${source}${count}`;
  }
  if (isNum(metrics.n_trials) && metrics.n_trials <= 1) return `${version}: one trial, nothing to deflate`;
  return `${version}: no trial-Sharpe variance yet, so no DSR`;
}

/* Headline metrics, in the contract's order, each with how it prints (the whole metrics
   object is the second argument, and whether the DSR predates the fix the third). */
const METRICS = [
  ["sharpe", "Sharpe", (v) => fmtNum(v, 2)],
  ["cagr", "CAGR", (v) => fmtPct(v)],
  ["vol", "Volatility", (v) => fmtPct(v)],
  ["sortino", "Sortino", (v) => fmtNum(v, 2)],
  ["calmar", "Calmar", (v) => fmtNum(v, 2)],
  ["max_dd", "Max drawdown", (v) => fmtPct(v)],
  ["dsr", "Deflated Sharpe (DSR)", (v, m, preFix) => (preFix ? `${fmtNum(v, 3)}: ${PRE_FIX_LABEL}` : fmtNum(v, 3))],
  ["psr_zero", "PSR (Sharpe > 0)", (v) => fmtNum(v, 3)],
  ["n_trials", "Trials counted", (v) => fmtNum(v, 0)],
  ["sr0", "Benchmark Sharpe SR0", (v) => fmtNum(v, 2)],
  ["trial_sharpe_variance", "Variance of trial Sharpes", (v) => fmtNum(v, 3)],
  ["dsr_method", "DSR method", (v, m, preFix) => dsrMethodText(v, m, preFix)],
  ["turnover_annual_one_way", "Turnover (annual, one way)", (v) => fmtPct(v, 0)],
  ["cost_drag_bp", "Cost drag (bp a year)", (v) => fmtNum(v, 1)],
  ["break_even_cost_multiple", "Break-even cost multiple", (v) => fmtNum(v, 2)],
  ["total_return", "Total return", (v) => fmtPct(v)],
  ["final_nav", "Final NAV", (v) => fmtMoney(v)],
  ["start", "Start", (v) => v],
  ["end", "End", (v) => v],
  ["n_sessions", "Sessions", (v) => fmtNum(v, 0)],
  ["config_hash", "Config hash", (v) => hashText(v)],
];

/* R146: three checks from the diagnostics that join the headline metrics in a report. */
const DIAGNOSTIC_METRICS = [
  [["benchmark", "equity", "beta"], "Beta vs equity benchmark"],
  [["benchmark", "template", "information_ratio"], "Information ratio vs benchmark"],
  [["concentration", "ex_top10_months_sharpe"], "Sharpe excluding the top 10 months"],
];

/**
 * The headline metrics; `significance` is the run's `diagnostics.significance` where it is at hand
 * (R124). With the run's `diagnostics` (a report) the three R146 rows follow, "—" when absent.
 */
export function metricFacts(metrics, significance = null, diagnostics = null) {
  if (!metrics || typeof metrics !== "object") return emptyState("No metrics yet.");
  const preFix = preFixDsr(metrics, significance);
  // A pre-fix run stored no method: name the old one in its place.
  const shown = preFix ? { ...metrics, dsr_method: null } : metrics;
  const rows = METRICS.filter(([key]) => key in shown).map(([key, label, show]) => [
    label,
    show(shown[key], shown, preFix) ?? "—",
  ]);
  if (diagnostics && typeof diagnostics === "object") {
    for (const [path, label] of DIAGNOSTIC_METRICS) rows.push([label, fmtNum(path.reduce((at, key) => at?.[key], diagnostics) ?? null, 2)]);
  }
  return rows.length ? facts(rows, "quant-metrics") : emptyState("No metrics yet.");
}

function cellText(value) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return fmtNum(value, 3);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => partText(key, item)).join(" · ");
  return String(value);
}

/* A plateau gate's parts (R145): "r10 0.917", "largest step 0.120", "sign change: no". */
const PARTS = { max_step: "largest step", sign_change: "sign change", positive_share: "positive share", median_r: "median ratio" };

function partText(key, value) {
  const label = PARTS[key] ?? humanize(key).replace(/^R(\d)/, "r$1");
  if (typeof value === "boolean") return `${label}: ${value ? "yes" : "no"}`;
  return `${label} ${key.endsWith("share") ? fmtPct(value, 0) : cellText(value)}`;
}

/* "97th percentile" from 0.97. */
function percentile(value) {
  if (!isNum(value)) return "—";
  const n = Math.round(value * 100);
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th";
  return `${n}${suffix} percentile`;
}

const SHARE_GATES = new Set(["subsamples", "plateau_heatmaps", "max_drawdown"]);

/**
 * A gate's value or threshold as words (R145, display only): parts labelled, shares as
 * percentages, the walk-forward share as "1 of 3 windows (33%)", the placebo percentile ranked.
 */
export function gateText(gate, which, run = null) {
  const value = gate?.[which];
  const name = gate?.name;
  if (name === "placebos" && isNum(value)) return percentile(value);
  if ((SHARE_GATES.has(name) || name === "walk_forward") && isNum(value)) {
    const windows = run?.diagnostics?.walkforward?.n_windows;
    if (name === "walk_forward" && which === "value" && isNum(windows) && windows > 0) {
      return `${Math.round(value * windows)} of ${windows} windows (${fmtPct(value, 0)})`;
    }
    return fmtPct(value, 0);
  }
  return cellText(value);
}

/* What each gate checks and when it passes, in plain words (R145); gates.py's table. */
const GATE_HELP = {
  dsr: "Deflated Sharpe ratio: the chance the true Sharpe is above zero once every trial of this idea is allowed for. Passes at or above the threshold.",
  pbo: "Probability of backtest overfitting: how often the configuration that looked best in-sample did worse than the median out-of-sample. Passes at or below the threshold.",
  bootstrap_sharpe: "The 5th percentile of the Sharpe over resampled returns: an unlucky draw. Passes above the threshold.",
  break_even_costs: "How many times the modelled trading costs the strategy survives before its edge is gone. Passes at or above the threshold.",
  execution_lag: "The Sharpe with every trade a day late, as a ratio of the on-time Sharpe. Passes at or above the threshold.",
  double_costs: "The Sharpe with trading costs doubled. Passes above the threshold.",
  leave_one_out: "The lowest Sharpe after removing any one asset or asset class, so no single holding carries the result. Passes above the threshold.",
  subsamples: "The share of sub-periods with a positive result. Passes at or above the threshold.",
  walk_forward: "After a three-year warm-up, the history is cut into 12-month windows, each judged on returns from that window alone. Passes when the share of windows with a positive Sharpe is at or above the threshold.",
  factor_alpha_t: "The t-statistic of the return left after the standard factors explain what they can. Passes at or above the threshold.",
  ic_t: "The t-statistic of the information coefficient: how reliably the signal's ranking predicts the next month's returns. Passes at or above the threshold.",
  average_exposure: "Whether the strategy beats simply holding its average exposure all the time. Yes: its timing added return. No: a constant position of the same size did as well. Passes on Yes.",
  placebos: "The signal against random placebo signals: the percentile its Sharpe reaches among them, and whether the placebo checks behaved. Passes when they behaved and the percentile is at or above the threshold.",
  max_drawdown: "The deepest fall from a peak. Passes at or below the limit set at pre-registration.",
  plateau_one_at_a_time: "Each parameter moved alone: r10 and r20 are the worst Sharpe ratios to the default at 10% and 20% moves, the largest step the biggest jump between neighbouring values. Passes when r10 and r20 reach their thresholds, the step stays below its own and the Sharpe never changes sign.",
  plateau_heatmaps: "Two parameters moved together: the share of heatmap cells whose Sharpe stays near the default's. Passes at or above the threshold.",
  plateau_joint: "Random draws moving every parameter at once: the share with a positive Sharpe, and their median ratio to the default. Passes when both reach their thresholds.",
};

/* Gates a run's provisional table cannot judge (R133): the grid's own, and the DSR while its trial
   variance waits on the grid; a walk-forward run never computes the robustness and placebo gates.
   Mirrors `GRID_GATES` and `WALK_FORWARD_SKIPS` in server/quant_worker/engine/validation/gates.py. */
const GRID_GATES = new Set(["pbo", "plateau_one_at_a_time", "plateau_heatmaps", "plateau_joint"]);
const WALK_FORWARD_SKIPS = new Set(["execution_lag", "double_costs", "leave_one_out", "subsamples", "placebos"]);
const GATE_STATUSES = new Set(["passed", "failed", "pending", "not_applicable"]);

const blank = (value) =>
  value === null ||
  value === undefined ||
  (typeof value === "object" && Object.values(value).every((v) => v === null || v === undefined));

function awaitsGrid(name, run) {
  return GRID_GATES.has(name) || name === "dsr" || (run?.mode === "walk_forward" && WALK_FORWARD_SKIPS.has(name));
}

/**
 * A gate row's state (R133): `passed`, `failed`, `pending`, `not_run` or `not_applicable`.
 * The server's `status` decides; a row stored before it had one reads `pending` where the run has
 * no verdict yet and the gate's input was never computed, rather than the `failed` it was written
 * as. A pending gate on a run no grid will ever follow is `not_run`: "Pending" would wait forever.
 * Display only - no verdict is formed here.
 */
export function gateState(gate, run = null) {
  if (gate?.applicable === false) return "not_applicable";
  let state = GATE_STATUSES.has(gate?.status) ? gate.status : null;
  if (!state) {
    state = gate?.passed === true ? "passed" : gate?.passed === false ? "failed" : "pending";
    if (state === "failed" && run && !run.verdict && blank(gate?.value) && awaitsGrid(gate?.name, run)) state = "pending";
  }
  return state === "pending" && run && notJudged(run) ? "not_run" : state;
}

function gateNote(gate, state, run) {
  if (state === "not_run") {
    if (run?.mode === "walk_forward" && WALK_FORWARD_SKIPS.has(gate?.name)) return "Not computed by a walk-forward run.";
    return run?.sensitivity_status === "failed"
      ? "The sensitivity grid failed, so this gate was never computed."
      : "No sensitivity grid follows this run, so this gate is not computed.";
  }
  if (gate?.note) return String(gate.note);
  if (state !== "pending") return "—";
  return gate?.name === "dsr" ? "Waits for the trial-Sharpe variance from the sensitivity grid." : "Waits for the sensitivity grid.";
}

/** The `gate_results` table: name, value, threshold, result, note; `run` labels gates still waiting (R133). */
export function gateTable(gates, run = null) {
  if (!Array.isArray(gates) || !gates.length) return emptyState("No gate results yet.");
  const wrap = el("div", "admin-table-wrap");
  const table = el("table", "admin-table quant-gates");
  table.appendChild(el("caption", "sr-only", "Validation gates"));
  const head = el("tr");
  for (const label of ["Gate", "Value", "Threshold", "Result", "Note"]) {
    const th = el("th", label === "Value" || label === "Threshold" ? "is-num" : "", label);
    th.scope = "col";
    head.appendChild(th);
  }
  const thead = el("thead");
  thead.appendChild(head);
  const body = el("tbody");
  for (const gate of gates) {
    const tr = el("tr");
    const name = el("th");
    name.appendChild(tip(humanize(gate?.name), GATE_HELP[gate?.name] || "A validation gate: it passes when the value meets the threshold beside it."));
    name.scope = "row";
    name.dataset.label = "Gate";
    const cells = [
      ["Value", gateText(gate, "value", run), "is-num"],
      ["Threshold", gateText(gate, "threshold", run), "is-num"],
    ];
    tr.appendChild(name);
    for (const [label, text, cls] of cells) {
      const td = el("td", cls, text);
      td.dataset.label = label;
      tr.appendChild(td);
    }
    const result = el("td");
    result.dataset.label = "Result";
    const state = gateState(gate, run);
    tr.dataset.state = state;
    result.appendChild(gateBadge(state));
    const note = el("td", "quant-note", gateNote(gate, state, run));
    note.dataset.label = "Note";
    tr.append(result, note);
    body.appendChild(tr);
  }
  table.append(thead, body);
  wrap.appendChild(table);
  return wrap;
}

/** Progress of the B3 grid while it runs, in its own polite region. */
export function sensitivityProgress(run) {
  const node = el("div", "quant-progress");
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", "polite");
  const sens = run?.sensitivity || {};
  const done = isNum(sens.done) ? sens.done : null;
  const total = isNum(sens.total) ? sens.total : null;
  const text =
    run?.sensitivity_status === "pending"
      ? "Sensitivity grid: queued. The verdict waits for it."
      : done !== null && total
        ? `Sensitivity grid: ${done} of ${total} configurations run. The verdict waits for it.`
        : "Sensitivity grid: running. The verdict waits for it.";
  const bar = el("progress", "quant-progress-bar");
  if (done !== null && total) {
    bar.max = total;
    bar.value = done;
  }
  bar.setAttribute("aria-label", "Sensitivity grid progress");
  node.append(el("p", "", text), bar);
  return node;
}

/* Why a run has no grid (`sensitivity_status: "none"`, R88): only a single run enqueues one. */
function noGridText(run) {
  if (run?.mode === "walk_forward") {
    return "No sensitivity grid: a walk-forward run is a stability check, so it gets no grid and no verdict. A single backtest of the version gives the verdict.";
  }
  if (run?.mode === "combined" || run?.matches_version === false) {
    return "No sensitivity grid: a combined run nets several versions into one book, so it gets no grid and no verdict. Each version's own single backtest gives its verdict.";
  }
  return "No sensitivity grid follows this run, so it carries no verdict.";
}

/* The plateau reading (R134): the worker stores the grid as `run.sensitivity`
   ({status, n_configs, results, plateau: {plateau, plateau_oat, ..., tornado, heatmaps}}) and the
   same reading as `diagnostics.sensitivity`; read either, never the grid's own top level. */
export function plateauOf(run) {
  const nested = run?.sensitivity?.plateau;
  if (nested && typeof nested === "object") return nested;
  const diag = run?.diagnostics?.sensitivity;
  return diag && typeof diag === "object" ? diag : null;
}

function sensitivitySection(run, threshold) {
  const { node, body } = card({ title: "Sensitivity (B3)", iconName: "sliders" });
  if (run.sensitivity_status === "none") {
    body.appendChild(emptyState(noGridText(run)));
    return node;
  }
  if (run.sensitivity_status === "failed") {
    const error = run.sensitivity?.error;
    body.appendChild(
      message(
        `The sensitivity grid failed${error ? `: ${String(error)}` : "."} The run has no verdict; a new single backtest of the version queues a new grid.`,
        "error"
      )
    );
    return node;
  }
  if (run.sensitivity_status !== "done") {
    body.appendChild(sensitivityProgress(run));
    return node;
  }
  const sens = plateauOf(run);
  if (!sens) {
    body.appendChild(emptyState("The grid finished but reported nothing."));
    return node;
  }
  body.appendChild(
    facts([
      ["Plateau overall", passBadge(sens.plateau)],
      ["One at a time", passBadge(sens.plateau_oat)],
      ["Heatmaps", passBadge(sens.plateau_heatmaps)],
      ["Joint draws", passBadge(sens.plateau_joint)],
      ["Joint positive share", fmtPct(sens.joint_positive_share, 0)],
      ["Joint median ratio", fmtNum(sens.joint_median_r, 2)],
    ])
  );
  if (Array.isArray(sens.tornado) && sens.tornado.length) {
    body.appendChild(tornado({ title: "Sensitivity tornado: ratio to the default", rows: sens.tornado }));
  }
  for (const map of Array.isArray(sens.heatmaps) ? sens.heatmaps : []) {
    body.appendChild(
      heatmap({
        title: `Heatmap ${humanize(map.name)}: ${map.x} by ${map.y}`,
        xName: map.x,
        yName: map.y,
        xValues: map.x_values,
        yValues: map.y_values,
        r: map.r,
        threshold,
        share: map.share,
        passed: map.passed,
      })
    );
  }
  return node;
}

function seriesSection(series) {
  const { node, body } = card({ title: "Weekly series", iconName: "chart-line" });
  if (!series || !Array.isArray(series.dates) || series.dates.length < 2) {
    body.appendChild(emptyState("No weekly series in this run."));
    return node;
  }
  body.appendChild(
    lineChart({
      title: "NAV and frictionless NAV",
      dates: series.dates,
      series: [
        { name: "NAV", values: series.nav || [] },
        { name: "Frictionless NAV", values: series.frictionless_nav || [] },
      ],
      format: (v) => fmtNum(v, 2),
    })
  );
  body.appendChild(
    lineChart({
      title: "Drawdown",
      dates: series.dates,
      series: [{ name: "Drawdown", values: series.drawdown || [], area: true }],
      format: (v) => fmtPct(v),
      baseline: 0,
    })
  );
  return node;
}

export function holdoutFacts(holdout) {
  if (!holdout) return emptyState("The one-time holdout has not been run.");
  const wrap = el("div", "quant-stack");
  wrap.appendChild(
    facts([
      ["Result", passBadge(holdout.passed)],
      ["Window", `${holdout.holdout_start} to ${holdout.holdout_end}`],
      ["Run", formatDate(holdout.created_at)],
    ])
  );
  if (holdout.metrics) wrap.appendChild(metricFacts(holdout.metrics));
  return wrap;
}

export function preregistrationFacts(prereg) {
  if (!prereg || typeof prereg !== "object") return emptyState("Not pre-registered.");
  const wrap = el("div", "quant-stack");
  wrap.appendChild(el("p", "quant-hypothesis", String(prereg.hypothesis ?? "")));
  const gates = prereg.gates && Object.keys(prereg.gates).length
    ? Object.entries(prereg.gates).map(([key, value]) => `${humanize(key)}: ${fmtNum(value, 3)}`).join("; ")
    : "Defaults";
  wrap.appendChild(
    facts([
      ["Metrics judged", Array.isArray(prereg.metrics) ? prereg.metrics.join(", ") : "—"],
      ["Max drawdown limit", fmtPct(prereg.max_drawdown_limit)],
      ["Gates tightened", gates],
      [
        "Published Sharpe",
        isNum(prereg.published_sharpe) ? `${fmtNum(prereg.published_sharpe, 2)} (${prereg.published_source ?? ""})` : "Not stated",
      ],
    ])
  );
  return wrap;
}

/** R140: the snapshot a run read - its session, kind, status and id (8 characters, the whole
 *  id on hover) - or, from an older API, its session alone. */
function snapshotFact(run) {
  const snapshot = run?.snapshot;
  if (!snapshot || typeof snapshot !== "object") return run?.snapshot_session_date ?? "—";
  const wrap = el("span", "quant-snapshot");
  const full = String(snapshot.id ?? "");
  const id = el("abbr", "", full.slice(0, 8));
  id.title = full;
  wrap.append(`${snapshot.session_date ?? "—"} · ${humanize(snapshot.kind)} · ${humanize(snapshot.status)} · `, id);
  return wrap;
}

/** The warnings that snapshot passed with, `{code, dataset, count}`, folded; null when none. */
function snapshotWarningList(snapshot) {
  const warnings = Array.isArray(snapshot?.warnings) ? snapshot.warnings : [];
  if (!warnings.length) return null;
  const box = el("details", "quant-diagnostics quant-snapshot-warnings");
  box.appendChild(el("summary", "", `Data snapshot warnings (${warnings.length})`));
  box.appendChild(
    sentenceList(
      warnings.map((item) => `${String(item?.code ?? "unknown")}${item?.dataset ? ` in ${String(item.dataset)}` : ""}: ${fmtNum(Number(item?.count), 0)}`),
      "quant-issues-warn"
    )
  );
  return box;
}

/* R140 (the owner's D3): `DataQualityReason.code`, as what was counted. */
const DATA_QUALITY = {
  unexplained_moves: "price moves over 50% with no split or spin-off",
  unresolved_ticker_rows: "rows whose ticker could not be matched to a company",
};

/** A stock verdict's data-quality flag (D3): each measure over its threshold; null when none. */
function dataQualityNote(quality) {
  const reasons = quality?.flagged && Array.isArray(quality.reasons) ? quality.reasons : [];
  if (!reasons.length) return null;
  const box = el("div", "quant-data-quality");
  box.appendChild(message("Data-quality flag: the snapshot this verdict read is noisier than the stock thresholds allow. The verdict is unchanged; weigh it with this.", "warn"));
  box.appendChild(
    sentenceList(
      reasons.map(
        (item) =>
          `${String(item?.dataset ?? "?").toUpperCase()}: ${fmtNum(Number(item?.count), 0)} ${DATA_QUALITY[item?.code] || String(item?.code ?? "issues")} in ${fmtNum(Number(item?.rows), 0)} rows (${fmtPct(Number(item?.share), 2)}), over the ${fmtPct(Number(item?.threshold), 1)} threshold.`
      ),
      "quant-issues-warn"
    )
  );
  return box;
}

/* A captioned table that scrolls on its own at phone width. */
function diagTable(title, columns, rows) {
  const wrap = el("div", "admin-table-wrap");
  wrap.appendChild(chartTable({ caption: title, columns, rows }));
  const section = el("section", "quant-diag-section");
  section.append(el("h4", "quant-subhead", title), wrap);
  return section;
}

const PBO_ROWS = [
  ["pbo", "Probability of backtest overfitting"],
  ["n_splits", "Splits"],
  ["n_blocks", "Blocks"],
  ["n_configs", "Configurations"],
  ["logit_mean", "Logit mean"],
  ["logit_p5", "Logit 5th percentile"],
  ["logit_p25", "Logit 25th percentile"],
  ["logit_median", "Logit median"],
  ["logit_p75", "Logit 75th percentile"],
  ["logit_p95", "Logit 95th percentile"],
  ["most_selected_config", "Most selected configuration"],
  ["most_selected_share", "Most selected share"],
  ["note", "Note"],
];

/**
 * Diagnostics (B2, R146): the walk-forward windows, PBO and IC decay (with a sparkline the
 * table repeats) as tables; everything else generically, without repeating those three.
 */
function diagnosticsBody(diag) {
  const wrap = el("div", "quant-stack");
  const rest = { ...diag };
  const wf = diag.walkforward;
  if (Array.isArray(wf?.windows) && wf.windows.length) {
    const { windows, ...others } = wf;
    rest.walkforward = others;
    wrap.appendChild(
      diagTable(
        "Walk-forward windows",
        [{ label: "Window" }, { label: "Test period" }, { label: "Trained from" }, { label: "Sessions", align: "end" }, { label: "Sharpe", align: "end" }],
        windows.map((w, i) => [String(i + 1), `${w?.test_start ?? "—"} to ${w?.test_end ?? "—"}`, `${w?.train_start ?? "—"} to ${w?.train_end ?? "—"}`, fmtNum(w?.n_sessions ?? null, 0), fmtNum(w?.sharpe ?? null, 2)])
      )
    );
  }
  const pbo = diag.pbo;
  if (pbo && typeof pbo === "object" && !Array.isArray(pbo)) {
    delete rest.pbo;
    const rows = PBO_ROWS.filter(([key]) => key in pbo).map(([key, label]) => {
      const v = pbo[key];
      if (key === "pbo" && v === null) return [label, "Not computed"];
      if (key === "most_selected_share") return [label, fmtPct(v, 0)];
      return [label, key === "note" ? String(v ?? "—") : fmtNum(v, 3)];
    });
    wrap.appendChild(diagTable("Probability of backtest overfitting (PBO)", [{ label: "Measure" }, { label: "Value", align: "end" }], rows));
  }
  const decay = diag.signal?.ic_decay;
  if (decay && typeof decay === "object" && !Array.isArray(decay)) {
    rest.signal = { ...diag.signal };
    delete rest.signal.ic_decay;
    const horizons = Object.keys(decay).sort((a, b) => Number(a) - Number(b));
    const values = horizons.map((h) => (isNum(decay[h]) ? decay[h] : null));
    const section = diagTable(
      "IC decay: mean information coefficient by horizon",
      [{ label: "Horizon" }, { label: "Mean IC", align: "end" }],
      horizons.map((h, i) => [`${h} month${h === "1" ? "" : "s"}`, fmtNum(values[i], 4)])
    );
    section.insertBefore(sparkline(values), section.lastChild);
    wrap.appendChild(section);
  }
  wrap.appendChild(keyValue(rest));
  return wrap;
}

/**
 * The full report. `catalog` (CatalogOut) supplies the default heatmap
 * threshold when the pre-registration did not tighten it.
 */
export function renderReport(run, { catalog = null } = {}) {
  const root = el("div", "quant-report");
  root.dataset.runId = String(run?.id ?? "");
  const head = el("div", "quant-report-head");
  head.appendChild(el("h3", "quant-report-title", `${run?.deployment_name ?? "Backtest"}, version ${run?.version ?? "?"}`));
  const labels = el("div", "quant-badges");
  // A run no grid follows, or whose grid failed, is never judged: "Pending" would wait forever (R88, R122).
  const unjudged = run?.status === "succeeded" && notJudged(run);
  labels.appendChild(unjudged ? badge("Verdict: not judged", "muted", "circle-info") : verdictBadge(run?.verdict, "Verdict"));
  if (run?.hindsight_selected) labels.appendChild(hindsightBadge());
  if (run?.mode === "combined" || run?.matches_version === false) labels.appendChild(badge("Combined run", "muted", "layer-group"));
  else if (run?.mode === "walk_forward") labels.appendChild(badge(modeLabel(run.mode), "muted", "chart-line"));
  const quality = dataQualityNote(run?.data_quality);
  if (quality) labels.appendChild(badge("Data-quality flag", "warn", "triangle-exclamation"));
  head.appendChild(labels);
  const snapshotWarnings = snapshotWarningList(run?.snapshot);
  head.appendChild(
    facts([
      ["Status", humanize(run?.status)],
      ["Window", run?.start_date ? `${run.start_date} to ${run.end_date}` : "—"],
      ["Data snapshot", snapshotFact(run)],
      ["Finished", run?.finished_at ? formatDate(run.finished_at) : "—"],
    ])
  );
  if (quality) head.appendChild(quality);
  if (snapshotWarnings) head.appendChild(snapshotWarnings);
  const familyHoldout = familyHoldoutNotice(run?.family_holdout);
  if (familyHoldout) head.appendChild(familyHoldout);
  const sourceHoldout = sourceHoldoutNotice(run?.source_holdout);
  if (sourceHoldout) head.appendChild(sourceHoldout);
  root.appendChild(head);

  if (run?.status === "failed") {
    root.appendChild(message(run.error ? String(run.error) : "The backtest failed.", "error"));
    return root;
  }
  if (run?.status === "running") {
    root.appendChild(message("The backtest is still running.", "info"));
    return root;
  }

  const metrics = card({ title: "Headline metrics", iconName: "chart-line" });
  metrics.body.appendChild(metricFacts(run?.metrics, run?.diagnostics?.significance, run?.diagnostics || {}));
  root.appendChild(metrics.node);

  const gates = card({ title: "Validation gates", iconName: "circle-check" });
  gates.body.appendChild(gateTable(run?.gate_results, run));
  root.appendChild(gates.node);

  root.appendChild(seriesSection(run?.weekly_series));

  const threshold =
    run?.preregistration?.gates?.heatmap_cell_r_min ?? catalog?.preregistration?.gate_defaults?.heatmap_cell_r_min ?? 0.5;
  root.appendChild(sensitivitySection(run || {}, threshold));

  const holdout = card({ title: "One-time holdout", iconName: "lock" });
  holdout.body.appendChild(holdoutFacts(run?.holdout));
  root.appendChild(holdout.node);

  const prereg = card({ title: "Pre-registration", iconName: "file-lines" });
  prereg.body.appendChild(preregistrationFacts(run?.preregistration));
  root.appendChild(prereg.node);

  const diagnostics = el("details", "quant-diagnostics");
  diagnostics.appendChild(el("summary", "", "Diagnostics (B2)"));
  diagnostics.appendChild(run?.diagnostics ? diagnosticsBody(run.diagnostics) : emptyState("No diagnostics in this run."));
  root.appendChild(diagnostics);
  return root;
}

/** A run still worth polling: running, or succeeded with its grid to come. */
function unsettled(run) {
  if (run?.status === "running") return true;
  return run?.status === "succeeded" && (run.sensitivity_status === "pending" || run.sensitivity_status === "in_progress");
}

/**
 * Shows `run` in `host`, and while it runs or its grid is pending keeps
 * polling: the grid's progress is swapped in place, and the whole report is
 * redrawn when the run's status changes or it settles (R88). `isCurrent()`
 * says whether `host` still wants this run.
 */
export function showRun(host, run, { catalog = null, isCurrent = () => true, onDone = null } = {}) {
  host.replaceChildren(renderReport(run, { catalog }));
  if (!unsettled(run)) return Promise.resolve(run);
  let shown = run;
  return pollRun(run.id, {
    isCurrent,
    onUpdate: (result) => {
      if (!result.ok || !isCurrent()) return;
      const next = result.data;
      const settled = !unsettled(next);
      if (settled || next.status !== shown.status) {
        host.replaceChildren(renderReport(next, { catalog }));
      } else {
        host.querySelector(".quant-progress")?.replaceWith(sensitivityProgress(next));
      }
      shown = next;
      if (settled) onDone?.(next);
    },
  });
}

/** The Validation tab: a run picker over `GET /backtests`, and the report. */
export function createValidation(panel, ctx) {
  let seq = 0;
  let selected = null;

  async function openRun(id, host, mine) {
    host.replaceChildren(loading("Loading the report…"));
    const result = await send(`/backtests/${encodeURIComponent(id)}`);
    if (mine !== seq) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      host.replaceChildren(failure(describe(result), () => openRun(id, host, mine)));
      return;
    }
    showRun(host, result.data, { catalog: ctx.catalog(), isCurrent: () => mine === seq });
  }

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(loading());
    // The catalog's gate defaults give the heatmap threshold; not needed to draw.
    ctx.loadCatalog?.();
    const result = await send("/backtests?limit=50");
    if (mine !== seq) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(result), load));
      return;
    }
    const runs = result.data?.runs || [];
    const wanted = ctx.takeRun?.() || selected;
    // A run asked for by id but older than the newest 50 is fetched on its own and
    // listed first, rather than silently showing another run (R88).
    if (wanted && !runs.some((run) => run.id === wanted)) {
      const own = await send(`/backtests/${encodeURIComponent(wanted)}`);
      if (mine !== seq) return;
      if (own.ok && own.data?.id) runs.unshift(own.data);
    }
    if (!runs.length) {
      panel.replaceChildren(emptyState("No backtests yet. Run one from the New deployment wizard."));
      return;
    }
    selected = runs.some((run) => run.id === wanted) ? wanted : runs[0].id;
    const host = el("div", "quant-report-host");
    const picker = selectField({
      id: "quant-validation-run",
      label: "Backtest run",
      options: runs.map((run) => [
        run.id,
        `${run.deployment_name} v${run.version} · ${formatDate(run.created_at, { time: false })} · ${run.verdict ? humanize(run.verdict) : humanize(run.status)}${run.mode && run.mode !== "single" ? ` · ${modeLabel(run.mode)}` : ""}`,
      ]),
      value: selected,
      onChange: (value) => {
        selected = value;
        const next = ++seq;
        openRun(value, host, next);
      },
    });
    panel.replaceChildren(picker, host);
    openRun(selected, host, mine);
  }

  return {
    load,
    clear() {
      seq += 1;
      selected = null;
      panel.replaceChildren();
    },
  };
}

