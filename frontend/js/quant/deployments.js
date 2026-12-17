/**
 * The Deployments tab: the list (`GET /quant/deployments`) and one
 * deployment's detail (`GET /quant/deployments/{id}`) - its current version
 * (parameters with the changed ones marked, optional rules, tickers,
 * pre-registration), its dollar limits, risk thresholds, budget, readiness,
 * latest backtest and holdout - with the lifecycle actions: pause, stop and
 * hold, stop and liquidate, liquidate now (step-up), shadow and activate on
 * paper (step-up). Each action asks first; each refusal is a sentence.
 *
 * The contract lists no endpoint for a deployment's older versions, so the
 * detail shows the current version and what it runs: "running vN" only while it trades (R139).
 */

import { dataTable } from "../admin-ui.js";
import { confirmAction } from "../confirm-dialog.js";
import { READINESS, describe, listGone, pollList, send } from "./api.js";
import { withStepUp } from "./step-up.js";
import { holdoutFacts, metricFacts, preregistrationFacts } from "./validation.js";
import {
  announce,
  badge,
  busy,
  button,
  card,
  el,
  emptyState,
  facts,
  familyHoldoutNotice,
  failure,
  field,
  flagInvalid,
  fmtMoney,
  fmtNum,
  fmtPct,
  formatDate,
  hindsightBadge,
  humanize,
  input,
  keyValue,
  provenanceBlock,
  loading,
  message,
  notJudged,
  notJudgedNote,
  runningLabel,
  sensitivityLabel,
  sentenceList,
  sourceHoldoutNotice,
  stageBadge,
  stateVerdictBadge,
  swapKeepingFocus,
  textarea,
  verdictBadge,
} from "./dom.js";

const show = (value) => (value === null || value === undefined ? "Off" : String(value));

export function createDeployments(panel, ctx) {
  let seq = 0;
  let selected = null;
  const listHost = el("div", "quant-dep-list");
  const detailHost = el("div", "quant-dep-detail");

  const live = (mine) => mine === seq && ctx.current();

  function refuse(slot, result) {
    if (ctx.isDenied(result)) return ctx.onDenied();
    slot.replaceChildren(message(describe(result), "error"));
    return undefined;
  }

  function versionCard(dep) {
    const version = dep.current_version || {};
    const { node, body } = card({ title: `Version ${version.version ?? "?"}`, iconName: "file-lines", meta: runningLabel(dep.stage, dep.active_version) });
    const changed = new Set(version.changed_from_default || []);
    const rows = Object.entries(version.params || {}).map(([key, value]) => ({ key, value }));
    body.appendChild(
      rows.length
        ? dataTable({
            caption: "Parameters",
            columns: [
              { key: "key", label: "Parameter" },
              { key: "value", label: "Value" },
              { key: "changed", label: "From default" },
            ],
            rows,
            cell: (row, column) => {
              if (column.key === "key") return row.key;
              if (column.key === "value") return typeof row.value === "object" ? JSON.stringify(row.value) : String(row.value);
              return changed.has(row.key) ? badge("Changed", "warn", "pen") : "Default";
            },
          })
        : emptyState("No parameters.")
    );
    body.appendChild(
      facts([
        ["Optional rules on", version.enabled_optional_rules?.length ? version.enabled_optional_rules.join(", ") : "None"],
        ["Tickers", version.tickers?.length ? version.tickers.join(" ") : "Built by rule"],
        ["Offline trials", fmtNum(version.offline_trials, 0)],
        ["Config hash", version.config_hash ? String(version.config_hash).slice(0, 16) : "—"],
        ["Created", formatDate(version.created_at)],
      ])
    );
    if (version.hindsight_selected) body.appendChild(hindsightBadge());
    // R137: a list derived from a preset says which preset, and which rule dropped each ticker.
    const provenance = provenanceBlock(version.universe_provenance);
    if (provenance) body.appendChild(provenance);
    const familyHoldout = familyHoldoutNotice(dep.family_holdout);
    if (familyHoldout) body.appendChild(familyHoldout);
    const sourceHoldout = sourceHoldoutNotice(dep.source_holdout);
    if (sourceHoldout) body.appendChild(sourceHoldout);
    const universe = el("details", "quant-diagnostics");
    universe.appendChild(el("summary", "", "Universe as stored"));
    universe.appendChild(keyValue(version.universe || {}));
    body.appendChild(universe);
    body.appendChild(el("h4", "quant-subtitle", "Pre-registration"));
    body.appendChild(preregistrationFacts(version.preregistration));
    return node;
  }

  function limitsCard(dep) {
    const { node, body } = card({ title: "Limits and thresholds", iconName: "sliders" });
    const limits = dep.limits;
    body.appendChild(
      limits
        ? facts([
            ["Allocated capital", fmtMoney(limits.allocated_capital)],
            ["Max per order", fmtMoney(limits.max_order_notional)],
            ["Max per day", fmtMoney(limits.max_daily_notional)],
            ["Max per position", fmtMoney(limits.max_position_notional)],
          ])
        : emptyState("Dollar limits are not set.")
    );
    const risk = dep.risk || {};
    body.appendChild(el("h4", "quant-subtitle", risk.is_default ? "Risk thresholds (the §10 defaults)" : "Risk thresholds"));
    body.appendChild(
      facts([
        ["Stop-loss", risk.stop_loss_pct === null || risk.stop_loss_pct === undefined ? "Off" : fmtPct(risk.stop_loss_pct)],
        [
          "Trailing stop",
          // A percentage stop prints as the stop-loss does; an ATR one as a multiple (R89).
          risk.trailing_stop_kind === "pct"
            ? `Percentage, ${fmtPct(risk.trailing_stop_value)}`
            : risk.trailing_stop_kind === "atr"
              ? `ATR multiple, ${show(risk.trailing_stop_value)} × ATR(20)`
              : "Off",
        ],
        ["Re-entry cooldown", `${show(risk.reentry_cooldown_sessions)} sessions`],
        ["Cooldown after a losing stop", `${show(risk.losing_stop_cooldown_sessions)} sessions`],
        ["Stops checked at", humanize(risk.stop_check)],
        ["Drawdown ladder", risk.drawdown_ladder ? "On" : "Off"],
        ["Active breakdown", risk.active_breakdown ? `On, ${show(risk.breakdown_multiple)}×` : "Off"],
        ["Daily loss limit", risk.daily_loss_pct === null || risk.daily_loss_pct === undefined ? "Off" : fmtPct(risk.daily_loss_pct)],
        ["Volatility breach", show(risk.vol_breach_multiple)],
      ])
    );
    const budget = dep.budget || {};
    body.appendChild(el("h4", "quant-subtitle", "Risk budget"));
    body.appendChild(
      facts([
        ["Budget", budget.is_default ? "Equal per cluster (default)" : fmtPct(budget.budget_vol)],
        ["Cluster", budget.cluster_override || "The worker's"],
        ["Ramp", dep.ramp ? `${fmtPct(dep.ramp.fraction, 0)} since ${dep.ramp.started_on}` : "Not started"],
      ])
    );
    return node;
  }

  function readinessCard(dep) {
    const { node, body } = card({ title: "Readiness", iconName: "circle-check" });
    for (const [key, label] of [
      ["shadow", "To start in shadow"],
      ["activate", "To activate on paper"],
    ]) {
      body.appendChild(el("p", "quant-label", label));
      const codes = dep.readiness?.[key] || [];
      if (!codes.length) {
        body.appendChild(badge("Ready", "ok", "circle-check"));
      } else {
        const list = sentenceList(codes.map((code) => READINESS[code] || humanize(code)));
        list.id = `quant-detail-ready-${key}`;
        body.appendChild(list);
      }
      // R141 (D4): not a blocker - a Rejected verdict still activates, with a written reason.
      if (key === "activate" && dep.activation_override_required) {
        body.appendChild(message("Its backtest's verdict is Rejected: activating needs a written reason (Lifecycle, below).", "warn"));
      }
    }
    return node;
  }

  function researchCard(dep) {
    const { node, body } = card({ title: "Latest backtest and holdout", iconName: "diagram-project" });
    const run = dep.latest_backtest;
    if (!run) {
      body.appendChild(emptyState("No backtest of the current version yet."));
    } else {
      const labels = el("div", "quant-badges");
      const state = run.verdict_state ?? (notJudged(run) ? "not_judged" : undefined);
      labels.append(stateVerdictBadge(state, run.verdict, "Verdict"), badge(`Sensitivity: ${sensitivityLabel(run.sensitivity_status)}`, "muted", "sliders"));
      body.appendChild(labels);
      const why = notJudgedNote(state, run.verdict_note);
      if (why) body.appendChild(why);
      body.appendChild(metricFacts(run.metrics));
      const open = button("Open the validation report", { iconName: "circle-check" });
      open.addEventListener("click", () => ctx.openRun(run.id));
      body.appendChild(open);
    }
    body.appendChild(el("h4", "quant-subtitle", "Holdout"));
    body.appendChild(holdoutFacts(dep.holdout));
    return node;
  }

  function actionsCard(dep) {
    const { node, body } = card({ title: "Lifecycle", iconName: "gear" });
    const slot = el("div", "quant-msg-slot");
    if (dep.stage === "stopped") {
      body.appendChild(message(`Stopped ${formatDate(dep.stopped_at)} (${humanize(dep.stop_mode)}). A stopped deployment cannot be restarted.`, "info"));
      return node;
    }
    const id = encodeURIComponent(dep.id);
    const act = async (btn, { path, json, step = false, confirm = null, done }) => {
      if (confirm && !(await confirmAction(confirm))) return;
      const mine = seq;
      const request = () => send(`/deployments/${id}/${path}`, { method: "POST", json });
      const result = await busy(btn, () => (step ? withStepUp(ctx.user(), request, { current: () => live(mine) }) : request()));
      if (!live(mine) || !result) return;
      if (!result.ok) return refuse(slot, result);
      announce(done);
      ctx.invalidate?.("overview");
      // The pressed button is gone with the redraw: focus goes to the detail's title, as
      // openDetail does, not to <body> (R89).
      showDetail(result.data, mine)?.focus();
      loadList(mine);
    };
    const row = el("div", "quant-actions");
    if (["draft", "backtested"].includes(dep.stage)) {
      const wizard = button("Continue in the wizard", { variant: "primary", iconName: "wand-magic-sparkles" });
      wizard.addEventListener("click", () => ctx.resumeWizard(dep.id));
      row.appendChild(wizard);
    }
    const shadow = button("Start in shadow", { iconName: "eye" });
    shadow.addEventListener("click", () => act(shadow, { path: "shadow", done: `${dep.name} is running in shadow.` }));
    // Research access (ADR-037): shadow is research; activating, pausing and
    // stopping are the admin's, so none of those controls is drawn. Nor is
    // shadow on a paused deployment: from there it resumes, lifting the
    // owner's or the worker's pause, and the server refuses it (403) - which
    // this page would otherwise read as access withdrawn.
    if (ctx.research?.()) {
      if (dep.stage === "paused") {
        body.append(row, message("This deployment is paused. Resuming, activating and stopping stay with the site owner.", "info"), slot);
        return node;
      }
      if ((dep.readiness?.shadow || []).length > 0) {
        shadow.disabled = true;
        shadow.setAttribute("aria-describedby", "quant-detail-ready-shadow");
      }
      row.appendChild(shadow);
      body.append(row, message("Activating, pausing and stopping stay with the site owner.", "info"), slot);
      return node;
    }
    const activate = button("Activate on paper", { variant: "primary", iconName: "paper-plane", note: "Needs re-authentication" });
    // R141 (the owner's D4): a version whose run is Rejected activates only with a written reason,
    // 20 to 500 characters, kept beside the verdict and in the audit log. The server holds the
    // same rule; checking here first saves spending the step-up on a refusal.
    const override =
      dep.activation_override_required && !(dep.readiness?.activate || []).length
        ? textarea({ name: "override_reason", rows: 3, maxLength: 500, autocomplete: "off" })
        : null;
    activate.addEventListener("click", () => {
      if (!override) {
        act(activate, { path: "activate", step: true, done: `${dep.name} is active on paper.` });
        return;
      }
      const reason = override.value.trim();
      if (reason.length < 20) {
        flagInvalid(override, slot, "Write at least 20 characters on why this Rejected version should run on paper.");
        return;
      }
      override.removeAttribute("aria-invalid");
      act(activate, {
        path: "activate",
        step: true,
        json: { override_reason: reason },
        confirm: {
          title: `Activate ${dep.name} although it was Rejected?`,
          body: "Its backtest's validation verdict is Rejected. It will trade on paper, labelled Rejected at activation, with your reason recorded beside the verdict and in the audit log.",
          confirmLabel: "Activate on paper",
          destructive: false,
        },
        done: `${dep.name} is active on paper; its override reason is recorded.`,
      });
    });
    // Enabled only when nothing blocks it (amendment A11): `/activate` spends
    // the step-up grant before its readiness checks. A blocked button points
    // at the Readiness card's sentences; every showDetail() re-evaluates.
    for (const [key, btn] of [
      ["shadow", shadow],
      ["activate", activate],
    ]) {
      if ((dep.readiness?.[key] || []).length > 0) {
        btn.disabled = true;
        btn.setAttribute("aria-describedby", `quant-detail-ready-${key}`);
      }
    }
    if (override) {
      body.appendChild(
        field("Why activate a Rejected version?", override, {
          hint: "Required, 20 to 500 characters. Kept beside the Rejected verdict and in the audit log; it does not change the verdict.",
        })
      );
    }
    row.append(shadow, activate);
    body.appendChild(row);

    // The server pauses only a running deployment (shadow or paper): anywhere else the
    // button could only end in a refusal (R89).
    if (dep.stage === "shadow" || dep.stage === "paper") {
      const reason = input("text", { name: "reason", maxLength: 500, autocomplete: "off" });
      const pause = button("Pause", { iconName: "pause" });
      pause.addEventListener("click", () =>
        act(pause, {
          path: "pause",
          json: reason.value.trim() ? { reason: reason.value.trim() } : {},
          confirm: {
            title: `Pause ${dep.name}?`,
            body: `It stops trading and keeps its positions. ${dep.stage === "paper" ? "Activate it on paper" : "Start it in shadow"} again to resume.`,
            confirmLabel: "Pause",
            destructive: false,
          },
          done: `${dep.name} paused.`,
        })
      );
      const pauseRow = el("div", "quant-field-row");
      pauseRow.append(field("Pause reason (optional)", reason), pause);
      body.appendChild(pauseRow);
    }

    const stops = el("div", "quant-actions");
    const hold = button("Stop and hold", { variant: "danger", iconName: "stop-circle" });
    hold.addEventListener("click", () =>
      act(hold, {
        path: "stop",
        json: { mode: "hold" },
        confirm: { title: `Stop ${dep.name} and hold?`, body: "It stops for good and keeps its positions. This cannot be undone.", confirmLabel: "Stop and hold" },
        done: `${dep.name} stopped; positions held.`,
      })
    );
    const liquidate = button("Stop and liquidate", { variant: "danger", iconName: "stop-circle" });
    liquidate.addEventListener("click", () =>
      act(liquidate, {
        path: "stop",
        json: { mode: "liquidate" },
        confirm: {
          title: `Stop ${dep.name} and liquidate?`,
          body: "It stops for good and sells its positions within the dollar caps. This cannot be undone.",
          confirmLabel: "Stop and liquidate",
        },
        done: `${dep.name} stopped; liquidating.`,
      })
    );
    const now = button("Liquidate now", { variant: "danger", iconName: "triangle-exclamation", note: "Needs re-authentication" });
    now.addEventListener("click", () =>
      act(now, {
        path: "stop",
        json: { mode: "liquidate", immediate: true },
        step: true,
        confirm: {
          title: `Liquidate ${dep.name} now?`,
          body: "It stops for good and sells everything at once, outside the dollar caps. This cannot be undone.",
          confirmLabel: "Liquidate now",
        },
        done: `${dep.name} stopped; liquidating now.`,
      })
    );
    stops.append(hold, liquidate, now);
    body.append(stops, slot);
    return node;
  }

  function showDetail(dep, mine) {
    if (!live(mine)) return;
    selected = dep.id;
    const head = el("div", "quant-report-head");
    const title = el("h3", "quant-report-title", dep.name);
    title.tabIndex = -1;
    head.appendChild(title);
    const labels = el("div", "quant-badges");
    labels.append(stageBadge(dep.stage));
    // Only a deployment that was activated has a label at activation; "Pending" would wait forever (R139).
    if (dep.activation_label) labels.append(verdictBadge(dep.activation_label, "At activation"));
    if (dep.current_version?.hindsight_selected) labels.appendChild(hindsightBadge());
    head.appendChild(labels);
    head.appendChild(
      facts([
        ["Template", `${dep.template_label} · ${humanize(dep.template)} (${humanize(dep.family)})`],
        ["Schedule", humanize(dep.schedule)],
        ["Mode", humanize(dep.mode)],
        ["Universe", dep.universe_kind === "preset" ? `Preset ${dep.universe_preset}` : "Custom list"],
        ["Activated", dep.activated_at ? formatDate(dep.activated_at) : "Never"],
        // R141 (D4): a Rejected activation names its override, or says an older one recorded none.
        ...(dep.activation_label === "rejected"
          ? [["At activation", dep.activation_reason ? `Rejected - override: ${dep.activation_reason}` : "Rejected - no override reason recorded"]]
          : []),
        ["Paused", dep.paused_at ? `${formatDate(dep.paused_at)} by ${humanize(dep.paused_by)}${dep.pause_reason ? `: ${dep.pause_reason}` : ""}` : "No"],
      ])
    );
    const close = button("Back to the list", { iconName: "chevron-left" });
    close.addEventListener("click", () => {
      selected = null;
      detailHost.replaceChildren();
      listHost.querySelector("button")?.focus();
    });
    const grid = el("div", "quant-detail-grid");
    grid.append(actionsCard(dep), readinessCard(dep), versionCard(dep), limitsCard(dep), researchCard(dep));
    detailHost.replaceChildren(close, head, grid);
    return title;
  }

  async function openDetail(id) {
    const mine = seq;
    detailHost.replaceChildren(loading("Loading the deployment…"));
    const result = await send(`/deployments/${encodeURIComponent(id)}`);
    if (!live(mine)) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      detailHost.replaceChildren(failure(describe(result), () => openDetail(id)));
      return;
    }
    showDetail(result.data, mine)?.focus();
  }

  // What the list last drew, and the `seq` whose list poll is running (R135).
  let drawnList = null;
  let polling = 0;
  const verdictComing = (rows) => rows.some((row) => row.verdict_state === "pending");

  async function loadList(mine = seq) {
    const result = await send("/deployments");
    if (!live(mine)) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      drawnList = null;
      listHost.replaceChildren(failure(describe(result), () => loadList(seq)));
      return;
    }
    const rows = result.data?.deployments || [];
    drawList(rows);
    followList(mine, rows);
  }

  /* Re-reads the list while a deployment's verdict is still coming (R135, R139). */
  function followList(mine, rows) {
    if (polling === mine || !verdictComing(rows)) return;
    polling = mine;
    pollList(() => send("/deployments"), (result) => listGone(result) || (result.ok && !verdictComing(result.data?.deployments || [])), {
      isCurrent: () => live(mine),
      onUpdate: (result) => {
        if (result.ok) drawList(result.data?.deployments || []);
        else if (ctx.isDenied(result)) ctx.onDenied();
      },
    }).then(() => {
      if (polling === mine) polling = 0;
    });
  }

  function drawList(rows) {
    const text = JSON.stringify(rows);
    if (text === drawnList && listHost.firstChild) return;
    drawnList = text;
    if (!rows.length) {
      listHost.replaceChildren(emptyState("No deployments yet. Start one in the New deployment tab."));
      return;
    }
    // In a card, as the admin dashboard's tables are, not on the backdrop.
    const { node, body } = card({ title: "All deployments", iconName: "layer-group", meta: String(rows.length), className: "admin-card--table" });
    body.appendChild(
      dataTable({
        caption: "Deployments",
        columns: [
          { key: "name", label: "Name" },
          { key: "template", label: "Template" },
          { key: "stage", label: "Stage" },
          { key: "verdict", label: "Latest verdict" },
          { key: "capital", label: "Capital", align: "end" },
          { key: "open", label: "Detail" },
        ],
        rows,
        rowKey: (row) => row.id,
        cell: (row, column) => {
          if (column.key === "name") {
            const wrap = el("span", "quant-inline");
            wrap.append(el("span", "", row.name));
            if (row.hindsight_selected) wrap.append(" ", hindsightBadge());
            return wrap;
          }
          if (column.key === "template") return `${row.template_label} · v${row.current_version}`;
          if (column.key === "stage") return stageBadge(row.stage);
          if (column.key === "verdict") {
            const wrap = el("span", "quant-inline");
            wrap.append(stateVerdictBadge(row.verdict_state, row.latest_verdict));
            if (row.verdict_state === "not_judged" && row.verdict_note) wrap.append(el("span", "quant-hint", row.verdict_note));
            return wrap;
          }
          if (column.key === "capital") return row.allocated_capital ? fmtMoney(row.allocated_capital) : "—";
          const open = button("Open", { iconName: "chevron-right", label: `Open ${row.name}` });
          open.addEventListener("click", () => openDetail(row.id));
          return open;
        },
      })
    );
    // Swapped in once filled, so focus can find the same row's control in the new table (R135).
    const old = listHost.firstElementChild;
    if (old && old.classList.contains("admin-card")) swapKeepingFocus(old, node);
    else listHost.replaceChildren(node);
  }

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(detailHost, listHost);
    drawnList = null;
    listHost.replaceChildren(loading());
    const wanted = ctx.takeDeployment?.() || selected;
    await loadList(mine);
    if (wanted && live(mine)) openDetail(wanted);
    else detailHost.replaceChildren();
  }

  return {
    load,
    clear() {
      seq += 1;
      selected = null;
      drawnList = null;
      listHost.replaceChildren();
      detailHost.replaceChildren();
      panel.replaceChildren();
    },
  };
}
