/**
 * The Data tab (`GET /quant/data/health`): the latest snapshot and the
 * newest twenty, the instrument reference's size and as-of session, and the
 * worker's heartbeat. A snapshot's issues are rendered as text: each one's code, severity,
 * dataset, count and detail, and its examples as labelled lines naming the ticker (R148).
 * The tab re-reads itself on the list clock while it is drawn, and the
 * heartbeat's age counts between reads (R135).
 */

import { dataTable } from "../admin-ui.js";
import { describe, listGone, pollList, send } from "./api.js";
import { badge, card, el, emptyState, facts, failure, fmtNum, formatDate, humanize, keyValue, liveAge, loading, runningJobs } from "./dom.js";

function statusBadge(status) {
  return status === "passed" ? badge("Passed", "ok", "circle-check") : badge(humanize(status) || "Unknown", "danger", "times-circle");
}

const ISSUE_NAMES = {
  gaps: "Gaps in price history",
  unexplained_moves: "Unexplained price moves",
  stale: "Stale snapshot",
  issues_truncated: "More issues not listed",
};

/* What each place of a `duplicate_keys` example holds, by dataset (the dataset's key); "p" is the
   permaticker. server/quant_worker/data/snapshots.py writes the examples positionally. */
const DUPLICATE_KEYS = {
  sep: "p date",
  sfp: "p date",
  daily: "p date",
  sf1: "p dimension datekey reportperiod",
  actions: "p date action contraticker",
  tickers: "p table",
  tbill: "date",
};

const plain = (value) => (value === null || value === undefined ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value));
const scalar = (value) => value !== null && value !== undefined && typeof value !== "object";

/**
 * One issue example as a labelled line (R148). A permaticker reads "SPY (permaticker 196884)", or
 * "permaticker 196884" where `tickers` has none, and never takes thousands separators. Every value
 * is untrusted text; an unexpected shape prints its values joined by ", ".
 */
export function exampleText(code, dataset, example, tickers = {}) {
  const who = (id) => {
    const ticker = tickers && Object.hasOwn(tickers, String(id)) ? tickers[String(id)] : null;
    return ticker ? `${String(ticker)} (permaticker ${String(id)})` : `permaticker ${String(id)}`;
  };
  const row = Array.isArray(example) ? example : null;
  if (code === "held_symbols_missing" && scalar(example)) return who(example);
  if (code === "unexplained_moves" && row?.length === 3 && row.slice(0, 2).every(scalar) && typeof row[2] === "number") {
    return `${who(row[0])}, date ${row[1]}, return ${row[2] > 0 ? "+" : ""}${(row[2] * 100).toFixed(1)}%`;
  }
  if (code === "gaps" && row?.length === 2 && row.every(scalar)) return `${who(row[0])}, missing sessions ${row[1]}`;
  const labels = code === "duplicate_keys" ? DUPLICATE_KEYS[dataset]?.split(" ") : null;
  if (labels && row?.length === labels.length && row.every((value) => value === null || scalar(value))) {
    return labels.map((label, i) => (label === "p" ? who(row[i]) : `${label} ${plain(row[i])}`)).join(", ");
  }
  return row ? row.map(plain).join(", ") : plain(example);
}

/** A snapshot's issues as a list of text (R148); anything but a list falls back to the generic view. */
function issueList(issues, tickers) {
  if (!Array.isArray(issues)) return keyValue(issues);
  if (!issues.length) return emptyState("No issues.");
  const list = el("ul", "quant-issue-list");
  for (const item of issues) {
    const li = el("li", "quant-issue");
    const code = String(item?.code ?? "unknown");
    const head = el("p", "quant-issue-head");
    const blocking = item?.severity === "blocking";
    head.append(
      badge(blocking ? "Blocking" : humanize(item?.severity) || "Warning", blocking ? "danger" : "warn", blocking ? "times-circle" : "circle-exclamation"),
      ` ${ISSUE_NAMES[code] || humanize(code)}${item?.dataset ? ` in ${String(item.dataset).toUpperCase()}` : ""}: ${fmtNum(item?.count ?? null, 0)}`
    );
    li.appendChild(head);
    if (item?.detail) li.appendChild(el("p", "quant-hint", String(item.detail)));
    const examples = Array.isArray(item?.examples) ? item.examples : [];
    if (examples.length) {
      const ul = el("ul", "quant-examples");
      ul.setAttribute("aria-label", "Examples");
      for (const example of examples) ul.appendChild(el("li", "", exampleText(code, item?.dataset, example, tickers)));
      li.appendChild(ul);
    }
    list.appendChild(li);
  }
  return list;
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
            ["Running", runningJobs(heartbeat.running)],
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
        details.appendChild(issueList(latest.issues, latest.tickers || {}));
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
