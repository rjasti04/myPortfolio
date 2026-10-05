/**
 * The Dashboard tab (`GET /hunter/metrics?days=`): the funnel from tailored to
 * offer, and the response rate split four ways - by apply mode, rewrite level,
 * source and master variant - so the user can see which choices get answers.
 *
 * Drawn as DOM bars (`barList` from admin-ui.js, the idiom
 * `activity-charts.js` set): text a screen reader reads in order, no canvas.
 */

import { API_BASE } from "../analytics.js";
import { el, barList, card, failureCard, formatPercent, skeleton, statTile } from "../admin-ui.js";
import { humanize, isDenied, send } from "./hunter-api.js";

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
  ["by_apply_mode", "By apply mode", (key) => humanize(key)],
  ["by_rewrite_level", "By rewrite level", (key) => `L${key}`],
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
      load();
    });
    picker.appendChild(option);
  }
  const content = el("div", "hunter-dashboard");

  function render(data) {
    const tiles = el("div", "admin-kpis hunter-kpis");
    tiles.appendChild(statTile({ label: "Response rate", value: formatPercent(data.response_rate), iconName: "chart-line" }));
    for (const [key, label] of FUNNEL) tiles.appendChild(statTile({ label, value: String(data.funnel?.[key] ?? 0) }));

    const funnel = card({ title: "Funnel", iconName: "filter" });
    funnel.body.appendChild(
      barList(
        FUNNEL.map(([key, label]) => ({ label, value: data.funnel?.[key] ?? 0 })),
        { label: (row) => row.label, value: (row) => row.value, emptyText: "Nothing yet." }
      )
    );
    const grid = el("div", "hunter-dashboard-grid");
    grid.appendChild(funnel.node);
    for (const [key, title, name] of SPLITS) {
      const split = card({ title, iconName: "chart-line" });
      split.body.appendChild(
        barList(data[key] || [], {
          label: (row) => name(row.key),
          value: (row) => row.submitted,
          detail: (row) => `${row.responded} responded · ${formatPercent(row.response_rate)}`,
          emptyText: "No submissions in this window.",
        })
      );
      grid.appendChild(split.node);
    }
    content.replaceChildren(
      el("p", "hunter-hint", `Bars count submissions in the last ${days} days; the line under each is the response rate.`),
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
