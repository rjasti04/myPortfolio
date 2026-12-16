/**
 * The Overview tab (`GET /quant/overview`): the kill switch, the paper
 * trading flag, capital against its cap, active deployments against their
 * maximum, today's dollars traded, equity, open alerts, recent risk events,
 * the worker's heartbeat, the latest data snapshot and one card per
 * deployment.
 *
 * Until PR 4's trading cycle fills the ledgers, equity, dollars traded and
 * risk events are empty; each says so rather than painting a zero nobody
 * measured. Engaging the kill switch asks once; releasing it is a step-up.
 *
 * The tab re-reads itself on the list clock while it is drawn (R135): each part
 * is redrawn only when its own data changed, the kill switch only when its state
 * did, and the heartbeat's age counts between reads.
 */

import { statTile } from "../admin-ui.js";
import { confirmAction } from "../confirm-dialog.js";
import { describe, listGone, pollList, send } from "./api.js";
import { withStepUp } from "./step-up.js";
import {
  announce,
  badge,
  busy,
  button,
  card,
  el,
  emptyState,
  facts,
  failure,
  field,
  fmtMoney,
  formatDate,
  hindsightBadge,
  humanize,
  input,
  liveAge,
  loading,
  message,
  notJudgedNote,
  runningLabel,
  stageBadge,
  stateVerdictBadge,
  swapKeepingFocus,
  verdictBadge,
} from "./dom.js";

export function deploymentCard(summary, { onOpen = null } = {}) {
  const node = el("article", "quant-dep-card");
  const head = el("div", "quant-dep-head");
  head.appendChild(el("h3", "quant-dep-name", summary.name));
  head.appendChild(stageBadge(summary.stage));
  node.appendChild(head);
  const labels = el("div", "quant-badges");
  labels.appendChild(stateVerdictBadge(summary.verdict_state, summary.latest_verdict, "Latest verdict"));
  if (summary.activation_label) labels.appendChild(verdictBadge(summary.activation_label, "At activation"));
  if (summary.hindsight_selected) labels.appendChild(hindsightBadge());
  node.appendChild(labels);
  const why = notJudgedNote(summary.verdict_state, summary.verdict_note);
  if (why) node.appendChild(why);
  node.appendChild(
    facts([
      ["Template", `${summary.template_label} · ${humanize(summary.template)}`],
      ["Mode", humanize(summary.mode)],
      // One phrase for the stage and the version it ran, never "Stopped" beside "running" (R139).
      ["Version", `${summary.current_version} · ${runningLabel(summary.stage, summary.active_version)}`],
      ["Allocated capital", summary.allocated_capital ? fmtMoney(summary.allocated_capital) : "Not set"],
    ])
  );
  if (onOpen) {
    const open = button("Open", { iconName: "chevron-right", label: `Open ${summary.name}` });
    open.addEventListener("click", () => onOpen(summary.id));
    node.appendChild(open);
  }
  return node;
}

export function createOverview(panel, ctx) {
  let seq = 0;

  function killSwitch(controls) {
    const { node, body } = card({ title: "Kill switch", iconName: "stop-circle", className: controls.kill_switch_engaged ? "quant-kill is-engaged" : "quant-kill" });
    const slot = el("div", "quant-msg-slot");
    // Research access sees the state, never the switch (ADR-037).
    if (ctx.research?.()) {
      body.appendChild(
        controls.kill_switch_engaged
          ? badge("Engaged: no new orders", "danger", "stop-circle")
          : badge("Released: trading allowed", "ok", "circle-check")
      );
      if (controls.kill_switch_engaged) body.appendChild(facts([["Engaged", formatDate(controls.engaged_at)]]));
      return node;
    }
    if (controls.kill_switch_engaged) {
      body.appendChild(badge("Engaged: no new orders", "danger", "stop-circle"));
      body.appendChild(
        facts([
          ["Engaged", formatDate(controls.engaged_at)],
          ["By", humanize(controls.engaged_by)],
          ["Reason", controls.engaged_reason || "None given"],
        ])
      );
      const release = button("Release kill switch", { variant: "primary", iconName: "play", note: "Needs re-authentication" });
      release.addEventListener("click", async () => {
        const mine = seq;
        const result = await busy(release, () =>
          withStepUp(ctx.user(), () => send("/kill-switch", { method: "POST", json: { engaged: false } }), {
            current: () => mine === seq && ctx.current(),
          })
        );
        if (mine !== seq || !result) return;
        if (!result.ok) return refuse(slot, result);
        announce("Kill switch released.");
        load();
      });
      body.append(release, slot);
    } else {
      body.appendChild(badge("Released: trading allowed", "ok", "circle-check"));
      if (controls.released_at) body.appendChild(facts([["Last released", formatDate(controls.released_at)]]));
      const reason = input("text", { name: "reason", maxLength: 500, autocomplete: "off" });
      const engage = button("Engage kill switch", { variant: "danger", iconName: "stop-circle" });
      engage.addEventListener("click", async () => {
        const ok = await confirmAction({
          title: "Engage the kill switch?",
          body: "Every deployment stops placing new orders until it is released. Releasing needs re-authentication.",
          confirmLabel: "Engage",
        });
        if (!ok) return;
        const mine = seq;
        const json = { engaged: true };
        if (reason.value.trim()) json.reason = reason.value.trim();
        const result = await busy(engage, () => send("/kill-switch", { method: "POST", json }));
        if (mine !== seq || !result) return;
        if (!result.ok) return refuse(slot, result);
        announce("Kill switch engaged.");
        load();
      });
      body.append(field("Reason (optional)", reason), engage, slot);
    }
    return node;
  }

  function refuse(slot, result) {
    if (ctx.isDenied(result)) return ctx.onDenied();
    slot.replaceChildren(message(describe(result), "error"));
    return undefined;
  }

  function statusCard(data) {
    const flags = card({ title: "Status", iconName: "circle-info" });
    flags.body.appendChild(
      data.paper_trading_enabled
        ? badge("Paper trading enabled", "ok", "paper-plane")
        : badge("Paper trading disabled on the server", "warn", "pause")
    );
    const heartbeat = data.heartbeat;
    const snapshot = data.latest_snapshot;
    const beat = () => {
      const wrap = el("span", "quant-inline");
      wrap.append(liveAge(heartbeat.age_seconds), ` (${heartbeat.worker_id})`);
      return wrap;
    };
    flags.body.appendChild(
      facts([
        ["Worker heartbeat", heartbeat ? beat() : "No heartbeat yet"],
        [
          "Latest data snapshot",
          snapshot
            ? (() => {
                const wrap = el("span", "quant-inline");
                wrap.append(badge(humanize(snapshot.status), snapshot.status === "passed" ? "ok" : "danger", snapshot.status === "passed" ? "circle-check" : "times-circle"));
                wrap.append(` ${snapshot.session_date}, ${humanize(snapshot.kind)}`);
                return wrap;
              })()
            : "No snapshot yet",
        ],
      ])
    );
    return flags.node;
  }

  function tilesRow(data) {
    const limits = data.global_limits;
    const tiles = el("div", "admin-kpis quant-kpis");
    tiles.append(
      statTile({
        label: "Capital allocated",
        value: fmtMoney(data.allocated_total),
        hint: limits ? `of a ${fmtMoney(limits.total_capital_cap)} cap` : "No capital cap set",
        iconName: "scale-balanced",
      }),
      statTile({
        label: "Active deployments",
        value: String(data.active_deployments ?? 0),
        hint: limits ? `of at most ${limits.max_active_deployments}` : "No maximum set",
        iconName: "layer-group",
      }),
      statTile({
        label: "Traded today",
        value: fmtMoney(data.traded_today),
        hint: limits ? `daily cap ${fmtMoney(limits.max_daily_notional)}` : "No daily cap set",
        iconName: "paper-plane",
      }),
      statTile({
        label: "Equity",
        value: data.equity === null || data.equity === undefined ? null : fmtMoney(data.equity),
        hint: data.equity_date ? `as of ${data.equity_date}` : "No paper ledger yet",
        iconName: "chart-line",
      }),
      statTile({
        label: "Open alerts",
        value: String(data.open_alerts ?? 0),
        hint: `${data.open_p1_alerts ?? 0} P1`,
        iconName: "triangle-exclamation",
        // A danger tone while a P1 is open; the "live" tone is admin.css's green pulse (R89).
        tone: data.open_p1_alerts ? "danger" : "",
        onClick: () => ctx.openTab("alerts"),
        action: "Open the alert inbox",
      })
    );
    return tiles;
  }

  function eventsCard(data) {
    const events = card({ title: "Recent risk events", iconName: "triangle-exclamation" });
    const list = data.recent_risk_events || [];
    if (!list.length) {
      events.body.appendChild(emptyState("No risk events. They are recorded once paper trading runs."));
    } else {
      const ul = el("ul", "quant-events");
      for (const event of list) {
        const li = el("li", "quant-event");
        li.append(
          el("span", "quant-option-title", `${humanize(event.kind)} (${humanize(event.scope)})`),
          el("span", "quant-hint", `${formatDate(event.occurred_at)}${event.action ? ` · ${humanize(event.action)}` : ""}${event.decision ? ` · ${humanize(event.decision)}` : ""}`)
        );
        ul.appendChild(li);
      }
      events.body.appendChild(ul);
    }
    return events.node;
  }

  function deploymentsCard(data) {
    const deps = card({ title: "Deployments", iconName: "layer-group", meta: `${(data.deployments || []).length}` });
    if (!(data.deployments || []).length) {
      deps.body.appendChild(emptyState("No deployments yet. Start one in the New deployment tab."));
    } else {
      const grid = el("div", "quant-dep-grid");
      for (const summary of data.deployments) grid.appendChild(deploymentCard(summary, { onOpen: ctx.openDeployment }));
      deps.body.appendChild(grid);
    }
    return deps.node;
  }

  /* Each part, the data it is drawn from, and how it is drawn. */
  const PARTS = {
    kill: [(data) => data.controls || {}, (data) => killSwitch(data.controls || {})],
    status: [(data) => [data.paper_trading_enabled, data.heartbeat?.worker_id, data.heartbeat?.beat_at, data.latest_snapshot], statusCard],
    tiles: [(data) => [data.global_limits, data.allocated_total, data.active_deployments, data.traded_today, data.equity, data.equity_date, data.open_alerts, data.open_p1_alerts], tilesRow],
    deps: [(data) => data.deployments || [], deploymentsCard],
    events: [(data) => data.recent_risk_events || [], eventsCard],
  };
  let shown = {};

  function render(data) {
    seq += 1;
    const nodes = {};
    shown = {};
    for (const [name, [pick, draw]] of Object.entries(PARTS)) {
      nodes[name] = draw(data);
      shown[name] = { text: JSON.stringify(pick(data)), node: nodes[name] };
    }
    const top = el("div", "quant-overview-top");
    top.append(nodes.kill, nodes.status);
    ctx.setTabBadge?.("alerts", data.open_alerts);
    panel.replaceChildren(top, nodes.tiles, nodes.deps, nodes.events);
    follow(seq);
  }

  /* A poll's answer: redraw only the parts whose data moved, keeping focus where it was. */
  function refresh(data) {
    for (const [name, [pick, draw]] of Object.entries(PARTS)) {
      const text = JSON.stringify(pick(data));
      const part = shown[name];
      if (!part || part.text === text || !part.node.isConnected) continue;
      const node = draw(data);
      swapKeepingFocus(part.node, node);
      shown[name] = { text, node };
    }
    ctx.setTabBadge?.("alerts", data.open_alerts);
  }

  function follow(mine) {
    pollList(() => send("/overview"), listGone, {
      isCurrent: () => mine === seq && ctx.current(),
      onUpdate: (result) => {
        if (result.ok) refresh(result.data || {});
        else if (ctx.isDenied(result)) ctx.onDenied();
      },
    });
  }

  async function load() {
    const mine = ++seq;
    if (!panel.childElementCount) panel.replaceChildren(loading());
    const result = await send("/overview");
    if (mine !== seq || !ctx.current()) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(result), load));
      return;
    }
    render(result.data);
  }

  return {
    load,
    render,
    clear() {
      seq += 1;
      panel.replaceChildren();
    },
  };
}
