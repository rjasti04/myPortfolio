/**
 * The Insights tab (R42), `GET /hunter/metrics?days=`: the response rate,
 * the funnel from tailored to offer (once, as a bar list), and the response
 * rate split by apply mode, rewrite level, source and base resume. Until the
 * window holds a submission an empty state takes the place of the figures; a
 * rate with no submissions reads "—". Splits are labelled in words and hidden
 * below two buckets. Changing the window keeps the old figures, marked busy,
 * until the new ones arrive. The window picker stays visible throughout.
 *
 * "Retargeting suggestions" (hunter-insights.js, R108) sit below the figures;
 * they cover the last two weeks whatever the window, so a window change does
 * not reload them.
 */

import { API_BASE } from "../analytics.js";
import { el, barList, card, emptyState, failureCard, formatPercent, skeleton, statTile } from "../admin-ui.js";
import { announce, busy, button, humanize, isDenied, send } from "./hunter-api.js";
import { createInsights } from "./hunter-insights.js";
import { applyModeLabel, rewriteLevelLabel } from "./hunter-labels.js";

export const WINDOWS = [30, 90, 365];
const LONGEST = Math.max(...WINDOWS);

const windowLabel = (days) => (days === 365 ? "1 year" : `${days} days`);

const FUNNEL = [
  ["tailored", "Tailored"],
  ["submitted", "Submitted"],
  ["responded", "Responded"],
  ["interviewing", "Interviewing"],
  ["offer", "Offers"],
  ["rejected", "Rejected"],
  ["ghosted", "Ghosted"],
];

/* `postings.source`, as recorded on the "submitted" event. Local because
   `hunter-labels.js` has no map for it yet. */
const SOURCES = {
  link: "A link you added",
  board: "Job board",
  search: "Saved search",
  mail_alert: "Job alert email",
};

/* The bucket for a submission that recorded no value. */
const UNKNOWN = "unknown";
const NOT_RECORDED = "Not recorded";

const SPLITS = [
  ["by_apply_mode", "By apply mode", (row) => (row.key === UNKNOWN ? NOT_RECORDED : applyModeLabel(row.key))],
  ["by_rewrite_level", "By rewrite level", (row) => (row.key === UNKNOWN ? NOT_RECORDED : rewriteLevelLabel(row.key))],
  ["by_source", "By source", (row) => (row.key === UNKNOWN ? NOT_RECORDED : SOURCES[row.key] || humanize(row.key))],
  // `key` is the resume's id: never shown. The server sends the label.
  ["by_master_variant", "By base resume", (row) => row.label || (row.key === UNKNOWN ? NOT_RECORDED : "Deleted resume")],
];

/** A response rate, or "—" when nothing was submitted to measure it by. */
export function rateText(rate, submitted) {
  return Number(submitted) > 0 && Number.isFinite(Number(rate)) && rate !== null ? formatPercent(rate) : "—";
}

/** `ctx`: { onDenied, openTab, invalidate } */
export function createDashboard(root, ctx = {}) {
  let seq = 0;
  let days = 30;
  const insights = createInsights({
    onDenied: () => {
      clear();
      ctx.onDenied?.();
    },
    openTab: (tabId) => ctx.openTab?.(tabId),
    invalidate: (tabId) => ctx.invalidate?.(tabId),
  });

  const picker = ctx.pickerSlot || el("div", "admin-window hunter-window");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Reporting window");
  picker.replaceChildren();
  for (const value of WINDOWS) {
    const option = el("button", "admin-window-btn", windowLabel(value));
    option.type = "button";
    option.dataset.days = String(value);
    option.setAttribute("aria-pressed", String(value === days));
    option.addEventListener("click", () => {
      if (value === days) return;
      days = value;
      for (const node of picker.querySelectorAll("button")) {
        node.setAttribute("aria-pressed", String(Number(node.dataset.days) === days));
      }
      busy(option, async () => {
        if (await load(false)) announce(`Showing the last ${windowLabel(value)}.`);
      });
    });
    picker.appendChild(option);
  }

  const content = el("div", "hunter-dashboard");

  function renderEmpty() {
    const { node, body } = card({ title: "Insights", iconName: "chart-line" });
    if (days === LONGEST) {
      body.appendChild(
        emptyState("Insights appear once you've sent your first application. Mark a job as applied from Home.", "chart-line")
      );
      const home = button("Go to Home", { variant: "primary", iconName: "home" });
      home.addEventListener("click", () => ctx.openTab?.("pipeline"));
      body.appendChild(home);
    } else {
      body.appendChild(emptyState(`No applications sent in the last ${days} days.`, "chart-line"));
      const longer = WINDOWS.filter((value) => value > days).map(windowLabel);
      body.appendChild(el("p", "hunter-hint", `Try a longer window: ${longer.join(" or ")}.`));
    }
    node.classList.add("hunter-insights-empty");
    content.replaceChildren(node);
  }

  function render(data) {
    const funnel = data.funnel || {};
    const submitted = Number(funnel.submitted || 0);
    if (submitted === 0) {
      renderEmpty();
      return;
    }

    const tiles = el("div", "admin-kpis hunter-kpis");
    tiles.appendChild(
      statTile({
        label: "Response rate",
        value: rateText(data.response_rate, submitted),
        hint: `Of ${submitted} sent in the last ${days} days`,
        iconName: "chart-line",
      })
    );

    const funnelCard = card({ title: "Funnel", iconName: "filter" });
    funnelCard.body.appendChild(
      barList(
        FUNNEL.map(([key, label]) => ({ label, value: Number(funnel[key] ?? 0) })),
        { label: (row) => row.label, value: (row) => row.value, emptyText: "Nothing yet." }
      )
    );

    const grid = el("div", "hunter-dashboard-grid");
    grid.appendChild(funnelCard.node);
    for (const [key, title, name] of SPLITS) {
      const rows = data[key] || [];
      if (rows.length < 2) continue;
      const split = card({ title, iconName: "chart-line" });
      split.node.dataset.split = key;
      split.body.appendChild(
        barList(rows, {
          label: name,
          value: (row) => row.submitted,
          detail: (row) => `${row.responded} responded · ${rateText(row.response_rate, row.submitted)}`,
          emptyText: "No submissions in this window.",
        })
      );
      grid.appendChild(split.node);
    }

    content.replaceChildren(
      tiles,
      grid,
      el("p", "hunter-hint", `Bars count applications in the last ${days} days. Each split shows how many heard back.`)
    );
  }

  async function load(withSuggestions = true) {
    const mine = ++seq;
    if (ctx.pickerSlot && !root.contains(ctx.pickerSlot)) {
      if (!root.contains(content)) root.replaceChildren(content, insights.node);
    } else {
      if (!root.contains(picker) || !root.contains(content)) {
        root.replaceChildren(picker, content, insights.node);
      }
    }
    if (withSuggestions) void insights.load();
    if (!content.childNodes.length) content.replaceChildren(skeleton(4));
    // The figures on screen stay until the new window's arrive.
    content.setAttribute("aria-busy", "true");
    const result = await send(`${API_BASE}/hunter/metrics?days=${days}`);
    if (mine !== seq) return false;
    content.removeAttribute("aria-busy");
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      content.replaceChildren(failureCard("Insights", "chart-line", () => load()));
      return false;
    }
    render(result.data || {});
    return true;
  }

  function clear() {
    seq += 1;
    insights.clear();
    content.removeAttribute("aria-busy");
    content.replaceChildren();
    if (picker) root.replaceChildren(picker);
    else root.replaceChildren();
  }

  return {
    load,
    clear,
    get days() {
      return days;
    },
  };
}
