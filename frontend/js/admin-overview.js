/**
 * The admin page's Overview tab: aggregate traffic and AI usage across every
 * visitor session. Open to the admin and to superusers.
 *
 * The four endpoints keep their own server-side gate (`require_superuser`), so
 * a 401 or 403 on any of them clears the tab and hands back to admin.js, which
 * re-checks the caller's role. Only the latest window change may paint: a
 * 1-year query is slower than a 7-day one, and pressing one then the other
 * must not leave the older figures under the newer button (C14).
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import {
  barList,
  card,
  el,
  emptyState,
  failureCard,
  formatNumber,
  formatPercent,
  icon,
  pager,
  skeleton,
  statTile,
} from "./admin-ui.js";

/* Each URL is written out in full rather than built from a variable segment.
   tests/backend/integration/test_frontend_api_contract.py scans this file for
   API_BASE template literals and asserts the backend serves every path it
   finds. An interpolated path segment normalises to a placeholder that
   matches no route, so the guard would fail rather than check. */
const PANELS = [
  { key: "overview", url: (days) => `${API_BASE}/admin/analytics/overview?days=${days}` },
  { key: "funnel", url: (days) => `${API_BASE}/admin/analytics/funnel?days=${days}` },
  { key: "commands", url: (days) => `${API_BASE}/admin/analytics/commands?days=${days}` },
  { key: "llm", url: (days) => `${API_BASE}/admin/analytics/llm?days=${days}` },
];

async function fetchPanel({ key, url }, days) {
  try {
    const response = await authenticatedFetch(url(days));
    if (!response.ok) return { key, error: response.status };
    return { key, data: await response.json() };
  } catch {
    return { key, error: "network" };
  }
}

const CARD_PAGE_SIZE = 5;

function renderPaginatedBars(
  body,
  rows,
  { label, value, emptyText, detail = null, noun = "items", pageSize = CARD_PAGE_SIZE, extra = null }
) {
  const list = rows || [];
  if (!list.length) {
    body.appendChild(emptyState(emptyText));
    return;
  }
  const peak = Math.max(...list.map((row) => Number(value(row)) || 0), 1);
  let offset = 0;

  function paintPage() {
    body.replaceChildren();
    const slice = list.slice(offset, offset + pageSize);
    body.appendChild(
      barList(slice, {
        label,
        value,
        emptyText,
        detail,
        peak,
      })
    );
    if (extra) {
      body.appendChild(typeof extra === "function" ? extra() : extra);
    }
    if (list.length > pageSize) {
      body.appendChild(
        pager({
          offset,
          limit: pageSize,
          total: list.length,
          noun,
          onChange: (next) => {
            offset = next;
            paintPage();
          },
        })
      );
    }
  }

  paintPage();
}

export function createOverview(root, { onDenied = () => {} } = {}) {
  let loadSeq = 0;
  // The window last asked for, so a failed card's Retry asks for it again.
  let requested = 30;

  function clear() {
    loadSeq += 1;
    root.replaceChildren();
    delete root.dataset.busy;
  }

  async function load(nextDays) {
    const seq = ++loadSeq;
    requested = nextDays;
    if (!root.childElementCount) root.appendChild(skeleton(6));
    root.dataset.busy = "true";
    root.setAttribute("aria-busy", "true");
    const results = await Promise.all(PANELS.map((panel) => fetchPanel(panel, nextDays)));
    if (seq !== loadSeq) return false;
    root.dataset.busy = "false";
    root.removeAttribute("aria-busy");
    // A rejected endpoint must not leave partial aggregate data visible.
    if (results.some((result) => result.error === 401 || result.error === 403)) {
      clear();
      onDenied();
      return false;
    }
    paint(Object.fromEntries(results.map((result) => [result.key, result])));
    return true;
  }

  const retry = () => load(requested);

  function paint({ overview, funnel, commands, llm }) {
    root.replaceChildren();

    // --- Headline figures --------------------------------------------------
    const kpis = el("div", "admin-kpis");
    const events = overview?.data
      ? (overview.data.event_types || []).reduce((sum, row) => sum + (Number(row.count) || 0), 0)
      : null;
    kpis.append(
      statTile({
        label: "Sessions",
        iconName: "display",
        value: overview?.data ? formatNumber(overview.data.sessions) : null,
        hint: "Browser tabs that opened the site",
      }),
      statTile({
        label: "Distinct IPs",
        iconName: "network-wired",
        value: overview?.data ? formatNumber(overview.data.distinct_ips) : null,
        hint: "A floor on people, not a count",
      }),
      statTile({
        label: "Live now",
        iconName: "circle",
        tone: "live",
        value: overview?.data ? formatNumber(overview.data.active_sessions) : null,
        hint: "Sessions still sending a heartbeat",
      }),
      statTile({
        label: "Events",
        iconName: "layer-group",
        value: events === null ? null : formatNumber(events),
        hint: "Everything the sessions recorded",
      }),
      statTile({
        label: "AI turns",
        iconName: "robot",
        value: llm?.data ? formatNumber(llm.data.turns) : null,
        hint: "Completed chat replies",
      }),
    );
    root.appendChild(kpis);

    // --- What visitors do --------------------------------------------------
    const behaviour = el("div", "admin-grid admin-grid--3");
    if (overview?.data) {
      const { node, body } = card({ title: "Event mix", iconName: "layer-group" });
      renderPaginatedBars(body, overview.data.event_types, {
        label: (row) => row.type,
        value: (row) => row.count,
        emptyText: "No events in this window.",
        noun: "events",
      });
      behaviour.appendChild(node);
    } else {
      behaviour.appendChild(failureCard("Event mix", "layer-group", retry));
    }

    if (funnel?.data) {
      const transitions = funnel.data.transitions || [];
      const { node, body } = card({
        title: "Where visitors go",
        iconName: "compass",
        meta: `${formatNumber(funnel.data.total_hits)} page events`,
      });
      renderPaginatedBars(body, funnel.data.steps, {
        label: (row) => row.path || "—",
        value: (row) => row.hits,
        detail: (row) => {
          const next = transitions.find((edge) => edge.from === row.path);
          const share = formatPercent(row.share, 0);
          return next ? `${share} · then ${next.to}` : share;
        },
        emptyText: "No navigation recorded in this window.",
        noun: "pages",
      });
      behaviour.appendChild(node);
    } else {
      behaviour.appendChild(failureCard("Where visitors go", "compass", retry));
    }

    if (commands?.data) {
      const rows = commands.data.commands || [];
      const unrecognised = rows.filter((row) => row.recognised < row.runs);
      const { node, body } = card({ title: "Terminal commands", iconName: "code" });
      let note = null;
      if (unrecognised.length) {
        // A command typed but not recognised is a feature request in disguise.
        note = el("p", "admin-note");
        note.append(
          icon("circle-info"),
          el(
            "span",
            "",
            `${unrecognised.length} command${unrecognised.length === 1 ? " was" : "s were"} typed but not recognised.`
          )
        );
      }
      renderPaginatedBars(body, rows, {
        label: (row) => row.command,
        value: (row) => row.runs,
        detail: (row) => (row.recognised < row.runs ? "not recognised" : null),
        emptyText: "Nobody has run a command in this window.",
        noun: "commands",
        extra: note,
      });
      behaviour.appendChild(node);
    } else {
      behaviour.appendChild(failureCard("Terminal commands", "code", retry));
    }
    root.appendChild(behaviour);

    // --- Devices and AI ----------------------------------------------------
    const platform = el("div", "admin-grid admin-grid--split");
    if (overview?.data) {
      const { node, body } = card({ title: "Devices", iconName: "mobile-screen" });
      body.appendChild(
        barList(overview.data.devices, {
          label: (row) => row.device,
          value: (row) => row.count,
          emptyText: "No sessions in this window.",
        })
      );
      platform.appendChild(node);
    } else {
      platform.appendChild(failureCard("Devices", "mobile-screen", retry));
    }

    if (llm?.data) {
      const { data } = llm;
      const { node, body } = card({ title: "AI usage", iconName: "robot", meta: "Amazon Bedrock" });
      const stats = el("div", "admin-stats");
      stats.append(
        statTile({ label: "Turns", value: formatNumber(data.turns) }),
        statTile({ label: "Input tokens", value: formatNumber(data.input_tokens) }),
        statTile({ label: "Output tokens", value: formatNumber(data.output_tokens) }),
        statTile({
          label: "Cache hit rate",
          value: data.turns ? `${Math.round(data.cache_hit_rate * 100)}%` : null,
        }),
        statTile({
          label: "Mean latency",
          // An em dash until a turn has been measured: 0 ms is a measurement,
          // and this is the absence of one. Same rule as the chat top bar.
          value: data.mean_latency_ms == null ? null : `${Math.round(data.mean_latency_ms)} ms`,
        }),
      );
      body.appendChild(stats);
      if ((data.by_model || []).length) {
        body.appendChild(el("h3", "admin-subhead", "By model"));
        body.appendChild(
          barList(data.by_model, {
            label: (row) => row.model_id || "unknown",
            value: (row) => row.turns,
            detail: (row) =>
              `${formatNumber(row.input_tokens)} in · ${formatNumber(row.output_tokens)} out`,
            emptyText: "",
          })
        );
      }
      platform.appendChild(node);
    } else {
      platform.appendChild(failureCard("AI usage", "robot", retry));
    }
    root.appendChild(platform);
  }

  return { load, clear };
}
