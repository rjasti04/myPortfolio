/**
 * The Data tab (`GET /quant/data/health`): the latest snapshot and the
 * newest twenty, the instrument reference's size and as-of session, and the
 * worker's heartbeat. A snapshot's issues are rendered generically, as text.
 * The tab re-reads itself on the list clock while it is drawn, and the
 * heartbeat's age counts between reads (R135).
 */

import { dataTable } from "../admin-ui.js";
import { describe, listGone, pollList, send } from "./api.js";
import { badge, card, el, emptyState, facts, failure, fmtNum, formatDate, humanize, keyValue, liveAge, loading } from "./dom.js";

function statusBadge(status) {
  return status === "passed" ? badge("Passed", "ok", "circle-check") : badge(humanize(status) || "Unknown", "danger", "times-circle");
}

export function createData(panel, ctx) {
  let seq = 0;

  function heartbeatCard(heartbeat) {
    const beat = card({ title: "Worker heartbeat", iconName: "server" });
    const last = () => {
      const wrap = el("span", "quant-inline");
      wrap.append(liveAge(heartbeat.age_seconds), ` (${formatDate(heartbeat.beat_at)})`);
      return wrap;
    };
    beat.body.appendChild(
      heartbeat
        ? facts([
            ["Worker", heartbeat.worker_id],
            ["Last beat", last()],
            ["Current job", heartbeat.current_job_id || "Idle"],
            ["Code version", heartbeat.code_version || "—"],
          ])
        : emptyState("No heartbeat yet: the worker has not started.")
    );
    return beat.node;
  }

  // What the tab last drew: the snapshot part's data, and the heartbeat card (R135).
  let drawnSnapshots = null;
  let beatNode = null;

  function render(health) {
    drawnSnapshots = JSON.stringify([health.latest, health.snapshots, health.instruments]);
    const latest = health.latest;
    const snap = card({ title: "Latest snapshot", iconName: "database" });
    if (!latest) {
      snap.body.appendChild(emptyState("No data snapshot yet. The worker writes one after each ingest."));
    } else {
      snap.body.appendChild(
        facts([
          ["Status", statusBadge(latest.status)],
          ["Session", latest.session_date],
          ["Kind", humanize(latest.kind)],
          ["Issues", fmtNum(latest.issue_count, 0)],
          ["Written", formatDate(latest.created_at)],
        ])
      );
      if (latest.issues) {
        const details = el("details", "quant-diagnostics");
        details.appendChild(el("summary", "", "Issues"));
        details.appendChild(keyValue(latest.issues));
        snap.body.appendChild(details);
      }
    }

    const ref = card({ title: "Instrument reference", iconName: "table-list" });
    const instruments = health.instruments || {};
    ref.body.appendChild(
      facts([
        ["Instruments", fmtNum(instruments.count ?? 0, 0)],
        ["As of", instruments.as_of || "Never refreshed"],
      ])
    );

    beatNode = heartbeatCard(health.heartbeat);

    const history = card({ title: "Recent snapshots", iconName: "database" });
    const rows = health.snapshots || [];
    history.body.appendChild(
      rows.length
        ? dataTable({
            caption: "Recent data snapshots",
            columns: [
              { key: "session_date", label: "Session" },
              { key: "kind", label: "Kind" },
              { key: "status", label: "Status" },
              { key: "issue_count", label: "Issues", align: "end" },
              { key: "created_at", label: "Written" },
            ],
            rows,
            cell: (row, column) => {
              if (column.key === "status") return statusBadge(row.status);
              if (column.key === "kind") return humanize(row.kind);
              if (column.key === "created_at") return formatDate(row.created_at);
              return row[column.key];
            },
          })
        : emptyState("No snapshots yet.")
    );
    const grid = el("div", "quant-detail-grid");
    grid.append(snap.node, ref.node, beatNode);
    panel.replaceChildren(grid, history.node);
  }

  /* A poll's answer: the heartbeat card each time (it holds no control); the snapshot cards
     only when a snapshot or the reference moved, with an open Issues list left open. */
  function refresh(health) {
    if (!beatNode?.isConnected) return;
    if (JSON.stringify([health.latest, health.snapshots, health.instruments]) !== drawnSnapshots) {
      const open = panel.querySelector("details.quant-diagnostics")?.open;
      render(health);
      const details = panel.querySelector("details.quant-diagnostics");
      if (open && details) details.open = true;
      return;
    }
    const next = heartbeatCard(health.heartbeat);
    beatNode.replaceWith(next);
    beatNode = next;
  }

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(loading());
    const result = await send("/data/health");
    if (mine !== seq || !ctx.current()) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(result), load));
      return;
    }
    render(result.data || {});
    pollList(() => send("/data/health"), listGone, {
      isCurrent: () => mine === seq && ctx.current(),
      onUpdate: (next) => {
        if (next.ok) refresh(next.data || {});
        else if (ctx.isDenied(next)) ctx.onDenied();
      },
    });
  }

  return {
    load,
    clear() {
      seq += 1;
      panel.replaceChildren();
    },
  };
}
