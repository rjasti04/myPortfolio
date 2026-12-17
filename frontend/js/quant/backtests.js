/**
 * The Backtests tab: every run, newest first (`GET /quant/backtests`), each
 * opening its validation report on the Validation tab, and a form that
 * queues a run (`POST /quant/backtests`) over one or more deployments in
 * `single`, `walk_forward` or `combined` mode. Queued jobs are polled and
 * their progress spoken in the page's job region; the list itself is re-read
 * while any run in it is unfinished (R135).
 */

import { dataTable, selectField } from "../admin-ui.js";
import { describe, jobRunId, listGone, pollJob, pollList, send } from "./api.js";
import {
  announce,
  badge,
  busy,
  button,
  card,
  checkbox,
  el,
  emptyState,
  failure,
  formatDate,
  hindsightBadge,
  humanize,
  loading,
  message,
  modeLabel,
  nextId,
  notJudged,
  sensitivityLabel,
  swapKeepingFocus,
  verdictBadge,
} from "./dom.js";

/** A run the list must re-read (R135): still running, or done but waiting on its grid's verdict. */
export function unfinishedRun(run) {
  if (run?.status === "running" || run?.status === "queued") return true;
  return run?.status === "succeeded" && !run.verdict && (run.sensitivity_status === "pending" || run.sensitivity_status === "in_progress");
}

const MODES = [
  ["single", "Single (then the sensitivity grid)"],
  ["walk_forward", "Walk-forward"],
  ["combined", "Combined (two or more deployments)"],
];

export function createBacktests(panel, ctx) {
  let seq = 0;
  const live = (mine) => mine === seq && ctx.current();
  // The jobs queued from this tab, kept across a Refresh, which redraws the tab and stops
  // its polls: id -> { text, runId, settled }. Unsettled ones are polled again (R88).
  const jobs = new Map();
  const shortId = (id) => String(id).slice(0, 8);

  function jobItem(id, mine) {
    const entry = jobs.get(id);
    const item = el("li", "quant-job");
    const line = el("span", "", entry.text);
    item.appendChild(line);
    // The run the job wrote (`result.backtest_run_ids`), one press away.
    const addOpen = (runId) => {
      const open = button("Open the report", { iconName: "circle-check", label: `Open the report for job ${shortId(id)}` });
      open.addEventListener("click", () => ctx.openRun(runId));
      item.appendChild(open);
    };
    if (entry.settled) {
      if (entry.runId) addOpen(entry.runId);
      return item;
    }
    pollJob(id, {
      isCurrent: () => live(mine),
      onUpdate: (update) => {
        if (!update.ok) return;
        const pct = typeof update.data.progress === "number" ? ` ${Math.round(update.data.progress * 100)}%` : "";
        entry.text = `Job ${shortId(id)}: ${humanize(update.data.status)}${pct}${update.data.error ? `: ${update.data.error}` : ""}`;
        line.textContent = entry.text;
        ctx.jobStatus(entry.text);
      },
    }).then((done) => {
      if (!done?.ok || !live(mine)) return;
      entry.settled = true;
      entry.runId = done.data.status === "succeeded" ? jobRunId(done.data) : null;
      refreshRuns(mine);
      if (entry.runId) addOpen(entry.runId);
    });
    return item;
  }

  function runsTable(runs) {
    return dataTable({
      caption: "Backtest runs",
      columns: [
        { key: "who", label: "Deployment" },
        { key: "status", label: "Status" },
        { key: "verdict", label: "Verdict" },
        { key: "sensitivity", label: "Sensitivity" },
        { key: "window", label: "Window" },
        { key: "created", label: "Queued" },
        { key: "open", label: "Report" },
      ],
      rows: runs,
      rowKey: (run) => run.id,
      cell: (run, column) => {
        if (column.key === "who") {
          const wrap = el("span", "quant-inline");
          wrap.append(el("span", "", `${run.deployment_name} v${run.version}`));
          if (run.mode === "combined" || run.matches_version === false) wrap.append(" ", badge("Combined", "muted", "layer-group"));
          else if (run.mode === "walk_forward") wrap.append(" ", badge(modeLabel(run.mode), "muted", "chart-line"));
          if (run.hindsight_selected) wrap.append(" ", hindsightBadge());
          return wrap;
        }
        if (column.key === "status") return humanize(run.status);
        if (column.key === "verdict") {
          // A run no grid follows, or whose grid failed, is never judged (R88, R122).
          return notJudged(run) ? "Not judged" : verdictBadge(run.verdict);
        }
        if (column.key === "sensitivity") return sensitivityLabel(run.sensitivity_status);
        if (column.key === "window") return run.start_date ? `${run.start_date} to ${run.end_date}` : "—";
        if (column.key === "created") return formatDate(run.created_at);
        const open = button("Open", { iconName: "chevron-right", label: `Open the report for ${run.deployment_name} v${run.version}` });
        open.addEventListener("click", () => ctx.openRun(run.id));
        return open;
      },
    });
  }

  function runForm(deployments, mine) {
    const { node, body } = card({ title: "Queue a backtest", iconName: "play" });
    if (!deployments.length) {
      body.appendChild(emptyState("Create a deployment first."));
      return node;
    }
    const group = el("fieldset", "quant-options quant-options--compact");
    group.appendChild(el("legend", "quant-label", "Deployments"));
    // Named by deployment and version, never its id (R151): the id stays out of the DOM.
    const ids = new Map();
    const boxes = deployments
      .filter((dep) => dep.stage !== "stopped")
      .map((dep) => {
        const { wrap, box } = checkbox(`${dep.name} v${dep.current_version}`, false);
        ids.set(box, dep.id);
        group.appendChild(wrap);
        return box;
      });
    let mode = "single";
    const slot = el("div", "quant-msg-slot");
    const progress = el("ul", "quant-job-list");
    const go = button("Queue", { variant: "primary", iconName: "play" });
    go.addEventListener("click", async () => {
      const chosen = boxes.filter((box) => box.checked).map((box) => ids.get(box));
      if (!chosen.length) {
        slot.replaceChildren(message("Choose at least one deployment.", "error"));
        boxes[0]?.focus();
        return;
      }
      if (mode === "combined" && chosen.length < 2) {
        slot.replaceChildren(message("A combined backtest needs at least two deployments.", "error"));
        return;
      }
      const result = await busy(go, () => send("/backtests", { method: "POST", json: { deployment_ids: chosen, mode } }));
      if (!live(mine) || !result) return;
      if (!result.ok) {
        if (ctx.isDenied(result)) return ctx.onDenied();
        slot.replaceChildren(message(describe(result), "error"));
        return;
      }
      slot.replaceChildren(message("Queued.", "ok"));
      announce("Backtest queued.");
      for (const job of result.data?.jobs || []) {
        jobs.set(job.id, { text: `Job ${shortId(job.id)}: ${humanize(job.status)}`, runId: null, settled: false });
        progress.appendChild(jobItem(job.id, mine));
      }
    });
    for (const id of jobs.keys()) progress.appendChild(jobItem(id, mine));
    body.append(
      group,
      selectField({
        id: nextId("quant-bt-mode"),
        label: "Mode",
        options: MODES,
        value: mode,
        onChange: (value) => {
          mode = value;
        },
      }),
      go,
      slot,
      progress
    );
    return node;
  }

  const runsHost = el("div", "quant-runs");
  // What the list last drew, and the `seq` whose list poll is running (R135).
  let drawn = null;
  let polling = 0;

  function drawRuns(runs) {
    const text = JSON.stringify(runs);
    if (text === drawn && runsHost.firstChild) return;
    drawn = text;
    const { node, body } = card({ title: "Backtest runs", iconName: "diagram-project", meta: runs.length ? String(runs.length) : null, className: "admin-card--table" });
    body.appendChild(runs.length ? runsTable(runs) : emptyState("No backtests yet."));
    const old = runsHost.firstElementChild;
    if (old && old.classList.contains("admin-card")) swapKeepingFocus(old, node);
    else runsHost.replaceChildren(node);
  }

  /* Re-reads the list while a run in it is unfinished, so a run's status, verdict and grid
     move without a Refresh; one poll per draw of the tab, ended by a redraw or a clear. */
  function followRuns(mine, runs) {
    if (polling === mine || !runs.some(unfinishedRun)) return;
    polling = mine;
    pollList(() => send("/backtests?limit=50"), (result) => listGone(result) || (result.ok && !(result.data?.runs || []).some(unfinishedRun)), {
      isCurrent: () => live(mine),
      onUpdate: (result) => {
        if (result.ok) drawRuns(result.data?.runs || []);
        else if (ctx.isDenied(result)) ctx.onDenied();
      },
    }).then(() => {
      if (polling === mine) polling = 0;
    });
  }

  async function refreshRuns(mine) {
    const result = await send("/backtests?limit=50");
    if (!live(mine)) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      drawn = null;
      runsHost.replaceChildren(failure(describe(result), () => refreshRuns(seq)));
      return;
    }
    const runs = result.data?.runs || [];
    drawRuns(runs);
    followRuns(mine, runs);
  }

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(loading());
    const deps = await send("/deployments");
    if (!live(mine)) return;
    if (!deps.ok) {
      if (ctx.isDenied(deps)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(deps), load));
      return;
    }
    drawn = null;
    runsHost.replaceChildren(loading());
    panel.replaceChildren(runForm(deps.data?.deployments || [], mine), runsHost);
    await refreshRuns(mine);
  }

  return {
    load,
    clear() {
      seq += 1;
      jobs.clear();
      drawn = null;
      runsHost.replaceChildren();
      panel.replaceChildren();
    },
  };
}
