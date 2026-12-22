/**
 * The Home status board's filters (spec 2026-10-29). Every filter reads a
 * field `GET /hunter/applications` already returns (`ApplicationSummary`),
 * so filtering is in memory: no request, no query string, and the CSV and
 * XLSX downloads stay whole.
 *
 * - `filterItems(items, filters, now)` keeps the items every set filter
 *   matches (AND). The search is a case-insensitive substring of the title,
 *   the company or the `apply_url` host. The date windows read
 *   `status_changed_at`, else `submitted_at`, as the tile's age does; "Applied
 *   in ..." reads `submitted_at` alone. The fit bands are `fitTone()`'s, so a
 *   filter agrees with the badge beside it.
 * - `filterBar()` draws the bar: the search, Status and the "Needs
 *   attention" / "No reply" toggles in one row, the rest under "More
 *   filters", then the result line with "Clear filters". A "More filters"
 *   select is drawn only when the loaded items hold two or more values for
 *   its field, or it is set, and it offers only the values present. The bar
 *   never redraws itself: `onChange(patch)` hands each change to the
 *   pipeline, which repaints the results under it, so focus stays put.
 *
 * Skipped jobs stay off the board (spec 2026-10-29-hunter-quick-skip) until
 * the "Show skipped" toggle is on or Status asks for "Skipped":
 * `visibleItems()` and `visibleCounts()` apply that before any filter.
 *
 * The state lives in the pipeline, never in web storage. Every string is
 * written with textContent.
 */

import { el, icon } from "../admin-ui.js";
import { button, field, input, select } from "./hunter-api.js";
import { fitTone } from "./hunter-ui.js";
import {
  APPLY_MODES,
  BLOCK_REASONS,
  EMPLOYER_MATCH_STATES,
  POSTING_SOURCES,
  POSTING_VIAS,
  REWRITE_LEVELS,
  VENDORS,
  applyModeLabel,
  blockReasonLabel,
  label,
  rewriteLevelLabel,
  sourceLabel,
  statusGroup,
  statusLabel,
  vendorLabel,
} from "./hunter-labels.js";

/* "Needs attention": the statuses waiting on the user, as "Your next steps"
   lists them and the KPI tile counts them. */
export const ATTENTION_STATUSES = new Set([
  "submit_uncertain",
  "needs_input",
  "ready_for_review",
  "awaiting_submission",
  "queued",
]);

const DAY = 86_400_000;

const EMPTY = {
  q: "",
  status: "",
  attention: false,
  ghosted: false,
  fit: "",
  site: "",
  source: "",
  match: "",
  when: "",
  block: "",
  rewrite: "",
  mode: "",
  // "Show skipped" (spec 2026-10-29-hunter-quick-skip): skipped jobs are off
  // the board until asked for. It widens the view, so it is not a filter.
  skipped: false,
};

/* The fields under "More filters", in the order they are drawn. */
const MORE = ["fit", "site", "source", "match", "when", "block", "rewrite", "mode"];

const GROUPS = [
  ["progress", "All in progress"],
  ["employer", "All with employer"],
  ["closed", "All closed"],
];

const FIT_BANDS = [
  ["strong", "70 and up"],
  ["fair", "40 and up"],
  ["weak", "Below 40"],
  ["unscored", "Not scored"],
];

const WINDOWS = {
  changed_7: { label: "Changed in the last 7 days", days: 7 },
  changed_30: { label: "Changed in the last 30 days", days: 30 },
  changed_90: { label: "Changed in the last 90 days", days: 90 },
  stale_30: { label: "Unchanged for over 30 days", days: 30, older: true },
  applied_7: { label: "Applied in the last 7 days", days: 7, applied: true },
  applied_30: { label: "Applied in the last 30 days", days: 30, applied: true },
  applied_90: { label: "Applied in the last 90 days", days: 90, applied: true },
};

/* The "More filters" selects that compare values: each item's values for
   the field (empty ones dropped), the option text, the order the label map
   gives the options, and the "Any ..." choice. A job matches when one of its
   values is the one chosen. */
const FACETS = {
  site: {
    title: "Job site",
    any: "Any site",
    values: (item) => [item.target, item.employer_target],
    text: vendorLabel,
    order: Object.keys(VENDORS),
  },
  // The words the Source column shows, so a `source_kind` and an older
  // `source` that read the same are one choice.
  source: {
    title: "Where it came from",
    any: "Any source",
    values: (item) => [sourceLabel(item)],
    text: (value) => value,
    order: [...Object.values(POSTING_VIAS), ...Object.values(POSTING_SOURCES)],
  },
  match: {
    title: "Employer match",
    any: "Any result",
    values: (item) => [item.employer_match_state],
    text: (value) => label(EMPLOYER_MATCH_STATES, value),
    order: Object.keys(EMPLOYER_MATCH_STATES),
  },
  block: {
    title: "Blocked by",
    any: "Any reason",
    values: (item) => [item.block_reason],
    text: blockReasonLabel,
    order: Object.keys(BLOCK_REASONS),
  },
  rewrite: {
    title: "Rewrite level",
    any: "Any level",
    values: (item) => [
      item.rewrite_level === null || item.rewrite_level === undefined ? null : String(item.rewrite_level),
    ],
    text: rewriteLevelLabel,
    order: Object.keys(REWRITE_LEVELS),
  },
  mode: {
    title: "Apply mode",
    any: "Any mode",
    values: (item) => [item.apply_mode_at_decision],
    text: applyModeLabel,
    order: Object.keys(APPLY_MODES),
  },
};

/** The host of a posting link, as text, or null. */
export function hostOf(url) {
  if (typeof url !== "string" || !url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/** Every filter off. */
export function emptyFilters() {
  return { ...EMPTY };
}

/** How many "More filters" fields are set. */
export function moreCount(filters) {
  return MORE.filter((key) => filters?.[key]).length;
}

/** True when any filter is set; a blank search does not count. */
export function isFiltering(filters) {
  if (!filters) return false;
  return Boolean(
    String(filters.q || "").trim() || filters.status || filters.attention || filters.ghosted || moreCount(filters),
  );
}

/** True while skipped jobs stay off the board: until "Show skipped" is on,
 *  or Status asks for them by name. */
export function hidesSkipped(filters) {
  return !filters?.skipped && filters?.status !== "skipped";
}

/** `items` without the skipped jobs while they are hidden. */
export function visibleItems(items, filters) {
  return hidesSkipped(filters) ? items.filter((item) => item.status !== "skipped") : [...items];
}

/** The server's `counts` without `skipped` while skipped jobs are hidden. */
export function visibleCounts(counts, filters) {
  const shown = { ...(counts || {}) };
  if (hidesSkipped(filters)) delete shown.skipped;
  return shown;
}

/** "strong" at 70 and up, "fair" from 40, "weak" below, null with no score:
 *  `fitTone()`'s bands, rounded as `fitBadge()` rounds. */
export function fitBand(score) {
  if (score === null || score === undefined || score === "" || !Number.isFinite(Number(score))) return null;
  return { ok: "strong", info: "fair", muted: "weak" }[fitTone(Math.round(Number(score)))];
}

function fitMatches(score, wanted) {
  const band = fitBand(score);
  if (wanted === "strong") return band === "strong";
  if (wanted === "fair") return band === "strong" || band === "fair";
  if (wanted === "weak") return band === "weak";
  if (wanted === "unscored") return band === null;
  return true;
}

function stampOf(value) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? null : time;
}

function changedAt(item) {
  return stampOf(item.status_changed_at || item.submitted_at);
}

function inWindow(item, code, now) {
  if (!Object.hasOwn(WINDOWS, code)) return true;
  const window = WINDOWS[code];
  const time = window.applied ? stampOf(item.submitted_at) : changedAt(item);
  if (time === null) return false;
  const age = now - time;
  return window.older ? age > window.days * DAY : age <= window.days * DAY;
}

function present(value) {
  return value !== null && value !== undefined && value !== "";
}

function valuesOf(facet, item) {
  return facet.values(item).filter(present).map(String);
}

/** True when `item` passes every filter that is set. */
export function matchesFilters(item, filters, now = Date.now()) {
  const query = String(filters?.q || "")
    .trim()
    .toLowerCase();
  if (
    query &&
    ![item.title, item.company, hostOf(item.apply_url)].some(
      (part) => typeof part === "string" && part.toLowerCase().includes(query),
    )
  ) {
    return false;
  }
  const status = filters?.status || "";
  if (status.startsWith("group:")) {
    if (statusGroup(item.status) !== status.slice(6)) return false;
  } else if (status && item.status !== status) {
    return false;
  }
  if (filters?.attention && !ATTENTION_STATUSES.has(item.status)) return false;
  if (filters?.ghosted && item.ghosted !== true) return false;
  if (filters?.fit && !fitMatches(item.fit_score, filters.fit)) return false;
  if (filters?.when && !inWindow(item, filters.when, now)) return false;
  for (const [key, facet] of Object.entries(FACETS)) {
    if (filters?.[key] && !valuesOf(facet, item).includes(filters[key])) return false;
  }
  return true;
}

/** The items every set filter matches, in their order. */
export function filterItems(items, filters, now = Date.now()) {
  if (!isFiltering(filters)) return [...items];
  return items.filter((item) => matchesFilters(item, filters, now));
}

// --- Options -------------------------------------------------------------------

function ranked(order) {
  return (value) => {
    const at = order.indexOf(value);
    return at < 0 ? order.length : at;
  };
}

/** "Any status", the groups and the statuses on the board, in board order. */
function statusOptions(items, current, order) {
  const statuses = new Set(items.map((item) => item.status).filter(present));
  const groups = new Set([...statuses].map(statusGroup));
  if (current.startsWith("group:")) groups.add(current.slice(6));
  else if (current) statuses.add(current);
  const rank = ranked(order);
  return [
    ["", "Any status"],
    ...GROUPS.filter(([id]) => groups.has(id)).map(([id, text]) => [`group:${id}`, text]),
    ...[...statuses].sort((a, b) => rank(a) - rank(b)).map((code) => [code, statusLabel(code)]),
  ];
}

/** A facet's options, or null when it could not change the result. */
function facetOptions(facet, items, current) {
  const values = new Set();
  let empty = false;
  for (const item of items) {
    const own = valuesOf(facet, item);
    if (!own.length) empty = true;
    for (const value of own) values.add(value);
  }
  if (values.size + (empty ? 1 : 0) < 2 && !current) return null;
  if (current) values.add(current);
  const rank = ranked(facet.order);
  const sorted = [...values].sort((a, b) => rank(a) - rank(b) || facet.text(a).localeCompare(facet.text(b)));
  return [["", facet.any], ...sorted.map((value) => [value, facet.text(value)])];
}

function fitOptions(items, current) {
  const bands = new Set(items.map((item) => fitBand(item.fit_score) ?? "unscored"));
  if (bands.size < 2 && !current) return null;
  const offered = {
    strong: bands.has("strong"),
    fair: bands.has("strong") || bands.has("fair"),
    weak: bands.has("weak"),
    unscored: bands.has("unscored"),
  };
  return [["", "Any fit"], ...FIT_BANDS.filter(([value]) => offered[value] || value === current)];
}

function whenOptions(items, current) {
  const changed = items.some((item) => changedAt(item) !== null);
  const applied = items.some((item) => stampOf(item.submitted_at) !== null);
  const offered = Object.entries(WINDOWS).filter(
    ([value, window]) => (window.applied ? applied : changed) || value === current,
  );
  if (!offered.length) return null;
  return [["", "Any time"], ...offered.map(([value, window]) => [value, window.label])];
}

function moreOptions(key, items, current) {
  if (key === "fit") return fitOptions(items, current);
  if (key === "when") return whenOptions(items, current);
  return facetOptions(FACETS[key], items, current);
}

const MORE_TITLES = { fit: "Fit score", when: "When" };

// --- The bar -------------------------------------------------------------------

/**
 * The filter bar for `items` (the loaded, unfiltered page) and `filters`.
 * `statusOrder` orders the Status choices. Returns `{ node, update(filters,
 * {shown, loaded, total}), focus() }`; the pipeline calls `update` after each
 * repaint to set the result line, the "More filters" count and "Clear
 * filters".
 */
export function filterBar({
  items = [],
  filters = emptyFilters(),
  statusOrder = [],
  moreOpen = false,
  onChange,
  onClear,
  onMore,
} = {}) {
  const form = el("form", "hunter-board-filters");
  form.setAttribute("role", "search");
  form.setAttribute("aria-label", "Filter jobs");
  form.noValidate = true;
  form.addEventListener("submit", (event) => event.preventDefault());

  const row = el("div", "hunter-form hunter-form--inline hunter-board-filter-row");
  const q = input("search", {
    name: "q",
    value: filters.q,
    maxlength: 100,
    autocomplete: "off",
    placeholder: "Role, company or site",
  });
  q.addEventListener("input", () => onChange?.({ q: q.value }));
  const status = select(statusOptions(items, filters.status, statusOrder), filters.status, { name: "status" });
  status.addEventListener("change", () => onChange?.({ status: status.value }));

  function toggle(key, text, glyph, count) {
    const chip = el("button", `hunter-chip${filters[key] ? " is-active" : ""}`);
    chip.type = "button";
    chip.dataset.filter = key;
    chip.setAttribute("aria-pressed", String(Boolean(filters[key])));
    chip.append(glyph, el("span", "", text), el("span", "hunter-chip-count", String(count)));
    chip.addEventListener("click", () => {
      const on = chip.getAttribute("aria-pressed") !== "true";
      chip.setAttribute("aria-pressed", String(on));
      chip.classList.toggle("is-active", on);
      onChange?.({ [key]: on });
    });
    return chip;
  }

  row.append(
    field("Search jobs", q, { className: "hunter-board-search" }),
    field("Status", status),
    toggle(
      "attention",
      "Needs attention",
      icon("hand-pointer"),
      items.filter((item) => ATTENTION_STATUSES.has(item.status)).length,
    ),
    toggle("ghosted", "No reply", icon("envelope"), items.filter((item) => item.ghosted === true).length),
  );
  const skipped = items.filter((item) => item.status === "skipped").length;
  if (skipped || filters.skipped) row.appendChild(toggle("skipped", "Show skipped", icon("eye"), skipped));
  form.appendChild(row);

  const more = el("details", "hunter-details hunter-board-more");
  const summary = el("summary");
  const setCount = el("span", "hunter-count");
  summary.append(el("span", "", "More filters"), setCount);
  const grid = el("div", "hunter-grid");
  for (const key of MORE) {
    const options = moreOptions(key, items, filters[key]);
    if (!options) continue;
    const control = select(options, filters[key], { name: key });
    control.addEventListener("change", () => onChange?.({ [key]: control.value }));
    grid.appendChild(field(MORE_TITLES[key] || FACETS[key].title, control));
  }
  if (grid.children.length) {
    more.open = moreOpen;
    more.addEventListener("toggle", () => onMore?.(more.open));
    more.append(summary, grid);
    form.appendChild(more);
  }

  const line = el("div", "hunter-board-filtered");
  const said = el("span", "hunter-board-filtered-text");
  said.setAttribute("role", "status");
  const reset = button("Clear filters", { iconName: "times" });
  reset.addEventListener("click", () => onClear?.());
  line.append(said, reset);
  form.appendChild(line);

  function update(current, { shown = 0, loaded = 0, total = 0 } = {}) {
    const on = isFiltering(current);
    const set = moreCount(current);
    setCount.textContent = set ? String(set) : "";
    setCount.hidden = !set;
    reset.hidden = !on;
    line.classList.toggle("is-empty", !on);
    if (!on) {
      said.textContent = "";
      return;
    }
    let text = `Showing ${shown} of ${loaded} ${loaded === 1 ? "job" : "jobs"}. Downloads include every job.`;
    if (total > loaded) text += ` Filters cover the ${loaded} most recently updated jobs.`;
    said.textContent = text;
  }

  update(filters, { shown: items.length, loaded: items.length, total: items.length });
  return { node: form, update, focus: () => q.focus() };
}
