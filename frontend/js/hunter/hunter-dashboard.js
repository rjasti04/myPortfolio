/**
 * The Dashboard / Insights tab (`GET /hunter/metrics?days=`): the funnel from tailored to
 * offer, and the response rate split four ways - by apply mode, rewrite level,
 * source and master variant. Features an empty state when no submissions exist,
 * displays "—" for undefined response rates, suppresses single-bucket breakdowns,
 * and shows loading indicators during window changes (R42).
 */

import { API_BASE } from "../analytics.js";
import { el, barList, card, emptyState, failureCard, formatPercent, skeleton, statTile } from "../admin-ui.js";
import { humanize, isDenied, send } from "./hunter-api.js";
import { applyModeLabel, rewriteLevelLabel } from "./hunter-labels.js";

export const WINDOWS = [30, 90, 365];

const FUNNEL = [
  ["tailored", "Tailored"],
  ["submitted", "Submitted"],
  ["responded", "Responded"],
  ["interviewing", "Interviewing"],
  ["offer", "Offers"],
  ["rejected", "Rejected"],
  ["ghosted", "Ghosted"],
];

const SPLITS = [
  ["by_apply_mode", "By apply mode", (key) => applyModeLabel(key)],
  ["by_rewrite_level", "By rewrite level", (key) => rewriteLevelLabel(key)],
  ["by_source", "By source", (key) => humanize(key)],
  ["by_master_variant", "By resume variant", (key) => key || "Default"],
];

/** `ctx`: { announce, onDenied } */
export function createDashboard(root, ctx) {
  let seq = 0;
  let days = 30;

  const picker = el("div", "admin-window hunter-window");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Reporting window");
  for (const value of WINDOWS) {
    const option = el("button", "admin-window-btn", value === 365 ? "1 year" : `${value} days`);
    option.type = "button";
    option.dataset.days = String(value);
    option.setAttribute("aria-pressed", String(value === days));
    option.addEventListener("click", () => {
      if (value === days) return;
      days = value;
      for (const node of picker.querySelectorAll("button")) {
        node.setAttribute("aria-pressed", String(Number(node.dataset.days) === days));
      }
      content.replaceChildren(skeleton(4));
      load();
    });
    picker.appendChild(option);
  }

  const content = el("div", "hunter-dashboard");

  function render(data) {
    const submittedCount = Number(data.funnel?.submitted || 0);

    // Empty state if no applications submitted in this window
    if (submittedCount === 0) {
      const emptyCard = card({ title: "Insights", iconName: "chart-line" });
      emptyCard.body.appendChild(
        emptyState(
          `No applications submitted in the last ${days} days. Tailor and submit your first application to see conversion metrics.`,
          "chart-line"
        )
      );
      content.replaceChildren(emptyCard.node);
      return;
    }

    const rateText =
      data.response_rate !== null && data.response_rate !== undefined
        ? formatPercent(data.response_rate)
        : "—";

    const tiles = el("div", "admin-kpis hunter-kpis");
    tiles.appendChild(statTile({ label: "Response rate", value: rateText, iconName: "chart-line" }));
    for (const [key, label] of FUNNEL) {
      tiles.appendChild(statTile({ label, value: String(data.funnel?.[key] ?? 0) }));
    }

    const funnelCard = card({ title: "Funnel", iconName: "filter" });
    funnelCard.body.appendChild(
      barList(
        FUNNEL.map(([key, label]) => ({ label, value: data.funnel?.[key] ?? 0 })),
        { label: (row) => row.label, value: (row) => row.value, emptyText: "Nothing yet." }
      )
    );

    const grid = el("div", "hunter-dashboard-grid");
    grid.appendChild(funnelCard.node);

    // Only render multi-bucket breakdowns (hide single-bucket splits)
    for (const [key, title, name] of SPLITS) {
      const items = data[key] || [];
      if (items.length > 1) {
        const splitCard = card({ title, iconName: "chart-line" });
        splitCard.body.appendChild(
          barList(items, {
            label: (row) => name(row.key),
            value: (row) => row.submitted,
            detail: (row) =>
              `${row.responded} responded · ${
                row.response_rate !== null && row.response_rate !== undefined ? formatPercent(row.response_rate) : "—"
              }`,
            emptyText: "No submissions in this window.",
          })
        );
        grid.appendChild(splitCard.node);
      }
    }

    content.replaceChildren(
      el("p", "hunter-hint", `Bars count submissions in the last ${days} days; detail shows response rates.`),
      tiles,
      grid
    );
  }

  async function load() {
    const mine = ++seq;
    if (!root.contains(picker)) root.replaceChildren(picker, content);
    if (!content.childNodes.length) content.replaceChildren(skeleton(4));
    content.dataset.busy = "true";
    const result = await send(`${API_BASE}/hunter/metrics?days=${days}`);
    if (mine !== seq) return false;
    delete content.dataset.busy;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      content.replaceChildren(failureCard("Dashboard", "chart-line", () => load()));
      return false;
    }
    render(result.data);
    return true;
  }

  function clear() {
    seq += 1;
    content.replaceChildren();
    root.replaceChildren();
  }

  return { load, clear, get days() { return days; } };
}
