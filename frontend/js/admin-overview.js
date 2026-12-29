/**
 * The aggregate report the old admin page's Overview tab drew, and the SPA's
 * App activity tab still draws: aggregate traffic and AI usage across every
 * visitor session. Open to the admin and to superusers holding owner
 * analytics or the client error report (ADR-037); each sees only the panels
 * they hold, and no other panel is requested.
 *
 * Reads top to bottom as a report: five headline figures, then events over
 * time beside the device split, then what visitors did and where they are,
 * then the client errors they hit (staff mount only), then what the AI cost.
 * The two charts are DOM, not canvas or a library, for the reason
 * activity-charts.js gives: a few positioned elements, readable by assistive
 * tech, coloured from tokens so every theme and custom palette carries through.
 *
 * The admin endpoints keep their own server-side gate (`require_permission`), so
 * a 401 or 403 on any of them clears the tab and hands back to the mount's
 * `onDenied` (the old admin page's admin.js re-checked the caller's role
 * there; the React Admin at /admin/ now draws its own Overview). The SPA's
 * App activity tab (app-activity.js) mounts the same report over `panels` of its own, the `/analytics/app` twins,
 * which need no sign-in at all - a deliberate widening, aggregates only
 * (docs/SECURITY.md, "Owner analytics"). Only the latest window change may paint: a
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
  timeCell,
} from "./admin-ui.js";

/* Each URL is written out in full rather than built from a variable segment.
   tests/backend/integration/test_frontend_api_contract.py scans this file for
   API_BASE template literals and asserts the backend serves every path it
   finds. An interpolated path segment normalises to a placeholder that
   matches no route, so the guard would fail rather than check. */
export function toWindowQuery(param) {
  if (typeof param === "number" || (typeof param === "string" && /^\d+$/.test(param))) {
    return `days=${param}`;
  }
  if (typeof param === "string" && param.includes("=")) {
    return param;
  }
  if (param && (param.start_date || param.startDate) && (param.end_date || param.endDate)) {
    const start = param.start_date || param.startDate;
    const end = param.end_date || param.endDate;
    return `start_date=${start}&end_date=${end}`;
  }
  return `days=${param?.days || 30}`;
}

const PANELS = [
  // compare=true adds the equal-length window before this one (`previous`),
  // which the headline deltas read. Only this admin route sends it: the public
  // twin in app-activity.js never asks, and its tiles show no delta.
  { key: "overview", url: (query) => `${API_BASE}/admin/analytics/overview?${toWindowQuery(query)}&compare=true` },
  { key: "funnel", url: (query) => `${API_BASE}/admin/analytics/funnel?${toWindowQuery(query)}` },
  { key: "locations", url: (query) => `${API_BASE}/admin/analytics/locations?${toWindowQuery(query)}` },
  { key: "llm", url: (query) => `${API_BASE}/admin/analytics/llm?${toWindowQuery(query)}` },
  // Staff only: no `/analytics/app` twin exists, and the card is drawn only
  // when a mount's `panels` carry this key, so App activity never asks.
  { key: "errors", url: (query) => `${API_BASE}/admin/analytics/errors?${toWindowQuery(query)}` },
];

async function fetchPanel({ key, url }, windowParam) {
  try {
    const response = await authenticatedFetch(url(windowParam));
    if (!response.ok) return { key, error: response.status };
    return { key, data: await response.json() };
  } catch {
    return { key, error: "network" };
  }
}

/** True for a custom date range, false for a rolling "last N days" window. */
function isCustomWindow(windowParam) {
  return Boolean(windowParam && typeof windowParam === "object" && (windowParam.start_date || windowParam.startDate));
}

/**
 * The comparison line under a headline figure: "+12% vs previous 30 days",
 * "−5% vs previous period", "No change", or "New" when the previous window
 * had none. Null when there is nothing to compare - no `previous` block, or
 * a figure that failed to load - so the tile shows no line rather than a
 * comparison nobody measured.
 */
export function formatDelta(current, previous, windowParam) {
  if (current == null || previous == null) return null;
  const now = Number(current);
  const before = Number(previous);
  if (!Number.isFinite(now) || !Number.isFinite(before)) return null;
  if (before === 0) return now === 0 ? { text: "No change", trend: "flat" } : { text: "New", trend: "up" };
  const percent = Math.round(((now - before) / before) * 100);
  if (percent === 0) return { text: "No change", trend: "flat" };
  let span = "previous period";
  if (!isCustomWindow(windowParam)) {
    const days = typeof windowParam === "number" ? windowParam : Number(windowParam?.days ?? windowParam) || 30;
    span = `previous ${formatNumber(days)} day${days === 1 ? "" : "s"}`;
  }
  // U+2212, the typographic minus, so "−5%" lines up with "+12%".
  const sign = percent > 0 ? "+" : "\u2212";
  return { text: `${sign}${formatNumber(Math.abs(percent))}% vs ${span}`, trend: percent > 0 ? "up" : "down" };
}

const CARD_PAGE_SIZE = 5;
const DAY_MS = 86_400_000;
// Past this many days the trend sums by week: a year of daily columns is 365
// slivers narrower than a pixel on a phone.
const WEEKLY_AFTER_DAYS = 90;
// Colour follows the device, never its rank: a window where mobile overtakes
// desktop must not swap their colours.
const DEVICE_SLOTS = { desktop: "accent", mobile: "secondary", tablet: "data" };
// Event mix names what visitors did, not the column value: App activity
// shows this card to anyone, and "scroll_depth" reads as a database dump. The
// stored type stays on hover; one this map lacks is shown as stored.
const EVENT_NAMES = {
  page_view: "Page views",
  click: "Clicks",
  scroll_depth: "Scroll milestones",
  terminal_command: "Terminal commands",
  theme_change: "Theme changes",
  copy_email: "Emails copied",
  copy_phone: "Phone numbers copied",
  contact_submission: "Messages sent",
  contact_prompt: "Contact prompts",
  ai_llm_telemetry: "AI replies",
  client_error: "Client errors",
};

function dayKey(time) {
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * The events-per-day series across the whole window, oldest first. The API
 * omits a day with no events; left out, it would read as a gap in collection
 * rather than a quiet day, so every day is filled. A window longer than
 * WEEKLY_AFTER_DAYS is summed into seven-day columns counted back from today,
 * so any short week is the oldest one, not the latest: a one-day "week" at
 * the right edge would read as traffic falling off a cliff.
 */
export function eventSeries(rows, windowParam, now = Date.now()) {
  const counts = new Map();
  for (const row of rows || []) {
    const key = String(row.day).slice(0, 10);
    counts.set(key, (counts.get(key) || 0) + (Number(row.count) || 0));
  }
  let first;
  let last;
  let days;

  if (windowParam && typeof windowParam === "object" && (windowParam.start_date || windowParam.startDate)) {
    const startIso = windowParam.start_date || windowParam.startDate;
    const endIso = windowParam.end_date || windowParam.endDate;
    first = Date.parse(`${startIso}T00:00:00Z`);
    last = Date.parse(`${endIso}T00:00:00Z`);
    days = Math.round((last - first) / DAY_MS) + 1;
  } else {
    days = typeof windowParam === "number" ? windowParam : Number(windowParam) || 30;
    const today = Math.floor(now / DAY_MS) * DAY_MS;
    first = today - (days - 1) * DAY_MS;
    last = today;
  }

  // The window is "the last N days" to the second, so its first calendar day
  // can be a partial one before `first`; and the server's clock can be a day
  // ahead of this one. Stretch one day either way for those, no further.
  for (const key of counts.keys()) {
    const time = Date.parse(`${key}T00:00:00Z`);
    if (time === first - DAY_MS) first = time;
    if (time === last + DAY_MS) last = time;
  }
  const daily = [];
  for (let time = first; time <= last; time += DAY_MS) {
    daily.push({ from: time, to: time, count: counts.get(dayKey(time)) || 0 });
  }
  if (days <= WEEKLY_AFTER_DAYS) return daily;
  const weekly = [];
  for (let end = daily.length; end > 0; end -= 7) {
    const week = daily.slice(Math.max(0, end - 7), end);
    weekly.unshift({ from: week[0].from, to: week.at(-1).to, count: week.reduce((sum, day) => sum + day.count, 0) });
  }
  return weekly;
}

function shortDate(time, { year = false } = {}) {
  return new Date(time).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

/** A day, or a week as a range. `year` for a window that spans more than one. */
function pointName(point, { year = false } = {}) {
  if (point.from === point.to) return shortDate(point.from, { year });
  return `${shortDate(point.from)} – ${shortDate(point.to, { year })}`;
}

/** A clean axis ceiling: 1, 2, 4, 6, 8 or 10 times a power of ten. */
function niceCeiling(value) {
  if (value <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 4, 6, 8, 10].find((candidate) => candidate * power >= value);
  return step * power;
}

function trendCard(data, windowParam) {
  const points = eventSeries(data.daily_events, windowParam);
  let days = typeof windowParam === "number" ? windowParam : Number(windowParam) || 30;
  if (windowParam && typeof windowParam === "object" && (windowParam.start_date || windowParam.startDate)) {
    const start = Date.parse(`${windowParam.start_date || windowParam.startDate}T00:00:00Z`);
    const end = Date.parse(`${windowParam.end_date || windowParam.endDate}T00:00:00Z`);
    days = Math.round((end - start) / DAY_MS) + 1;
  }
  const weekly = days > WEEKLY_AFTER_DAYS;
  const unit = weekly ? "week" : "day";
  const { node, body } = card({
    title: "Traffic",
    iconName: "chart-line",
    className: "admin-card--traffic",
    meta: weekly ? "Events per week" : "Events per day",
  });
  const total = points.reduce((sum, point) => sum + point.count, 0);
  if (!total) {
    body.appendChild(emptyState("No events in this window."));
    return node;
  }
  const busiest = points.reduce((top, point) => (point.count > top.count ? point : top), points[0]);
  const average = Math.round(total / points.length);

  const stats = el("dl", "admin-trend-stats");
  [
    ["Total", formatNumber(total)],
    [`Average per ${unit}`, formatNumber(average)],
    [weekly ? "Busiest week" : "Busiest day", `${formatNumber(busiest.count)} · ${pointName(busiest)}`],
  ].forEach(([term, value]) => {
    const item = el("div", "admin-trend-stat");
    item.append(el("dt", "", term), el("dd", "", value));
    stats.appendChild(item);
  });
  body.appendChild(stats);

  const ceiling = niceCeiling(busiest.count);
  const figure = el("figure", "admin-trend");
  const summary = `Events per ${unit}, ${pointName(points[0], { year: weekly })} to ${pointName(points.at(-1), { year: weekly })}: ${formatNumber(total)} in total, busiest ${pointName(busiest, { year: weekly })} with ${formatNumber(busiest.count)}.`;

  const axis = el("div", "admin-trend-y");
  axis.setAttribute("aria-hidden", "true");
  const ticks = [ceiling, ceiling / 2, 0].filter((tick) => Number.isInteger(tick));
  ticks.forEach((tick) => axis.appendChild(el("span", "", formatNumber(tick))));

  // One tab stop for the whole plot, not one per column: arrow keys move a
  // cursor across it and a live region reads the value out.
  const plot = el("div", "admin-trend-plot");
  plot.tabIndex = 0;
  // Not role="img": an image's children are presentational, which would hide
  // the live readout below from the arrow keys that drive it (20261001-U1).
  plot.setAttribute("role", "group");
  plot.setAttribute("aria-roledescription", "chart");
  plot.setAttribute("aria-label", `${summary} Use the arrow keys to read each ${unit}.`);
  ticks.forEach((tick) => {
    const line = el("span", "admin-trend-line");
    line.style.bottom = `${(tick / ceiling) * 100}%`;
    plot.appendChild(line);
  });
  const columns = el("div", "admin-trend-cols");
  columns.dataset.dense = String(points.length > 45);
  const bars = points.map((point) => {
    const column = el("span", "admin-trend-col");
    const bar = el("span", "admin-trend-bar");
    bar.style.height = `${point.count ? Math.max(1.5, (point.count / ceiling) * 100) : 0}%`;
    column.appendChild(bar);
    columns.appendChild(column);
    return column;
  });
  plot.appendChild(columns);
  const tip = el("div", "admin-trend-tip");
  tip.hidden = true;
  const tipValue = el("strong", "admin-trend-tip-value");
  const tipLabel = el("span", "admin-trend-tip-label");
  tip.append(tipValue, tipLabel);
  plot.appendChild(tip);

  const live = el("p", "sr-only");
  live.setAttribute("aria-live", "polite");

  let active = -1;
  function show(index, { announce = false } = {}) {
    active = Math.max(0, Math.min(points.length - 1, index));
    bars.forEach((column, position) => column.classList.toggle("is-active", position === active));
    columns.classList.add("has-active");
    const point = points[active];
    tipValue.textContent = `${formatNumber(point.count)} event${point.count === 1 ? "" : "s"}`;
    tipLabel.textContent = pointName(point, { year: weekly });
    const centre = ((active + 0.5) / points.length) * 100;
    tip.style.left = `${centre}%`;
    tip.dataset.edge = centre < 15 ? "start" : centre > 85 ? "end" : "";
    tip.hidden = false;
    if (announce) live.textContent = `${tipLabel.textContent}: ${tipValue.textContent}`;
  }
  function hide() {
    if (document.activeElement === plot) return;
    active = -1;
    bars.forEach((column) => column.classList.remove("is-active"));
    columns.classList.remove("has-active");
    tip.hidden = true;
  }
  plot.addEventListener("pointermove", (event) => {
    const box = columns.getBoundingClientRect();
    if (!box.width) return;
    show(Math.floor(((event.clientX - box.left) / box.width) * points.length));
  });
  plot.addEventListener("pointerleave", hide);
  plot.addEventListener("focus", () => show(active < 0 ? points.length - 1 : active, { announce: true }));
  plot.addEventListener("blur", () => {
    active = -1;
    hide();
  });
  plot.addEventListener("keydown", (event) => {
    const moves = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: points.length - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    show(moves[event.key], { announce: true });
  });

  const x = el("div", "admin-trend-x");
  x.setAttribute("aria-hidden", "true");
  // A year's axis names months, so the two Septembers at its ends differ.
  const tickDate = (time) =>
    weekly
      ? new Date(time).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" })
      : shortDate(time);
  const middle = points[Math.floor((points.length - 1) / 2)];
  const todayUtc = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const lastPoint = points.at(-1);
  const isToday = lastPoint && lastPoint.to === todayUtc;
  const endLabel = isToday ? "Today" : tickDate(lastPoint.to);
  x.append(el("span", "", tickDate(points[0].from)), el("span", "", tickDate(middle.from)), el("span", "", endLabel));

  const frame = el("div", "admin-trend-frame");
  // The empty span fills the grid cell under the axis, so the dates sit under the plot.
  frame.append(axis, plot, el("span"), x);
  figure.append(frame, live);
  body.appendChild(figure);
  return node;
}

function devicesCard(rows) {
  const { node, body } = card({ title: "Devices", iconName: "laptop", className: "admin-card--devices" });
  const list = (rows || []).filter((row) => Number(row.count) > 0);
  const total = list.reduce((sum, row) => sum + Number(row.count), 0);
  if (!total) {
    body.appendChild(emptyState("No sessions in this window."));
    return node;
  }
  const share = (row) => Number(row.count) / total;
  const slot = (row) => DEVICE_SLOTS[String(row.device).toLowerCase()] || "muted";
  const lead = list[0];

  const hero = el("p", "admin-split-hero");
  hero.append(
    el("span", "admin-split-hero-value", formatPercent(share(lead), 0)),
    el("span", "admin-split-hero-label", `of sessions on ${lead.device}`),
  );

  // Part-to-whole as one stacked bar; the legend below carries every figure,
  // so the colour is never the only way to tell the segments apart.
  const bar = el("div", "admin-split");
  bar.setAttribute("aria-hidden", "true");
  list.forEach((row) => {
    const segment = el("span", `admin-split-seg admin-split-seg--${slot(row)}`);
    segment.style.flexGrow = String(row.count);
    bar.appendChild(segment);
  });

  const legend = el("ul", "admin-legend");
  list.forEach((row) => {
    const item = el("li", "admin-legend-item");
    const swatch = el("span", `admin-legend-swatch admin-split-seg--${slot(row)}`);
    swatch.setAttribute("aria-hidden", "true");
    item.append(
      swatch,
      el("span", "admin-legend-label", row.device),
      el("span", "admin-legend-value", formatNumber(row.count)),
      el("span", "admin-legend-share", formatPercent(share(row), 0)),
    );
    legend.appendChild(item);
  });
  const key = el("div", "admin-split-key");
  key.append(bar, legend);
  body.append(hero, key);
  return node;
}

// The public city report (`/analytics/app/locations`) answers only rolling
// windows of whole weeks and no custom range, so one quiet day cannot be read
// as one visitor's visit: it is `APP_LOCATIONS_MIN_DAYS` in
// server/routes/analytics_routes.py. The admin route takes any window and
// never sends the 422 this explains.
const MIN_PLACE_WINDOW_DAYS = 7;

/** A window's length in days: a rolling "last N days", or a custom range counted inclusively. */
function windowDays(windowParam) {
  if (isCustomWindow(windowParam)) {
    const start = Date.parse(`${windowParam.start_date || windowParam.startDate}T00:00:00Z`);
    const end = Date.parse(`${windowParam.end_date || windowParam.endDate}T00:00:00Z`);
    return Math.round((end - start) / DAY_MS) + 1;
  }
  return typeof windowParam === "number" ? windowParam : Number(windowParam?.days ?? windowParam) || 30;
}

/**
 * A place as the Visitors by city card names it: the most specific part
 * GeoJS gave as the name, the rest as the detail. GeoJS often answers with a
 * region and no city, which is why "Virginia" can sit beside "Charlotte".
 */
function placeParts(row) {
  const parts = [row.city, row.region, row.country].filter(Boolean);
  // "Osaka, Osaka, Japan" is one city in a region of the same name.
  const unique = parts.filter((part, index) => part !== parts[index - 1]);
  return { name: unique[0] || "Unknown", rest: unique.slice(1).join(", ") };
}

function visitorsByCityCard(data, requested) {
  const rows = data.locations || [];
  const total = Number(data.total_visitors) || 0;
  const located = Number(data.located_visitors) || 0;
  // The public twin answers whole weeks only (app-activity.js asks for the
  // nearest), so say so when that is not the window the rest of the tab shows.
  const shown = Number(data.window_days) || 0;
  const weeksNote =
    !isCustomWindow(requested) && shown && shown !== windowDays(requested) ? `last ${formatNumber(shown)} days` : null;
  const { node, body } = card({
    title: "Visitors by city",
    iconName: "location-dot",
    meta:
      [total ? `${formatNumber(located)} of ${formatNumber(total)} located` : null, weeksNote]
        .filter(Boolean)
        .join(" · ") || null,
  });
  // A location exists only for an address already seen on the admin Visitors
  // tab, so the card says how much of the window its bars cover.
  let note = null;
  const missing = total - located;
  if (rows.length && missing > 0) {
    note = el("p", "admin-note");
    note.append(
      icon("circle-info"),
      el(
        "span",
        "",
        `Approximate, from IP address. ${formatNumber(missing)} visitor${missing === 1 ? " has" : "s have"} no stored location yet.`,
      ),
    );
  }
  renderPaginatedBars(body, rows, {
    label: (row) => placeParts(row).name,
    title: (row) => [row.city, row.region, row.country].filter(Boolean).join(", "),
    value: (row) => row.visitors,
    detail: (row) => {
      const sessions = Number(row.sessions) || 0;
      const count = `${formatNumber(sessions)} session${sessions === 1 ? "" : "s"}`;
      const { rest } = placeParts(row);
      return rest ? `${rest} · ${count}` : count;
    },
    emptyText: total ? "None of this window's visitors has a stored location yet." : "No visitors in this window.",
    noun: "places",
    extra: note,
  });
  return node;
}

const plural = (count, noun) => `${formatNumber(count)} ${noun}${Number(count) === 1 ? "" : "s"}`;

/** One error group: what broke, where, how often, and the head of its stack. */
function errorRow(group) {
  const row = el("li", "admin-error");
  const head = el("div", "admin-error-head");
  head.appendChild(el("p", "admin-error-message", group.message || "(no message)"));
  const count = el("span", "admin-error-count", formatNumber(group.count));
  count.appendChild(el("span", "sr-only", Number(group.count) === 1 ? " occurrence" : " occurrences"));
  head.appendChild(count);
  row.appendChild(head);

  const where = [group.name, group.path].filter(Boolean).join(" · ");
  if (where) row.appendChild(el("p", "admin-error-where", where));

  const facts = el("p", "admin-error-facts");
  facts.append(el("span", "", `${plural(group.sessions, "session")} · last seen `), timeCell(group.last_seen));
  row.appendChild(facts);

  const stack = el("details", "admin-error-stack");
  // A flex summary loses the native disclosure marker, so the chevron is it.
  const toggle = el("summary");
  toggle.append(icon("chevron-right"), el("span", "", "Stack trace"));
  stack.appendChild(toggle);
  stack.appendChild(
    group.stack_head
      ? el("pre", "admin-error-pre", group.stack_head)
      : el("p", "admin-error-facts", "No stack was recorded."),
  );
  row.appendChild(stack);
  return row;
}

/**
 * Client errors, grouped by the server (≤50, worst first). Every field is
 * whatever a page POSTed as an event, so all of it is attacker-controllable
 * text and reaches the DOM through `textContent` only.
 */
function errorsCard(data) {
  const groups = data.groups || [];
  const total = Number(data.total) || 0;
  const { node, body } = card({
    title: "Client errors",
    iconName: "triangle-exclamation",
    className: "admin-card--errors",
    meta: plural(total, "error"),
  });
  if (!groups.length) {
    body.appendChild(emptyState("No client errors in this window."));
    return node;
  }
  let offset = 0;
  function paintPage() {
    body.replaceChildren();
    const list = el("ol", "admin-errors");
    groups.slice(offset, offset + CARD_PAGE_SIZE).forEach((group) => list.appendChild(errorRow(group)));
    body.appendChild(list);
    if (groups.length > CARD_PAGE_SIZE) {
      body.appendChild(
        pager({
          offset,
          limit: CARD_PAGE_SIZE,
          total: groups.length,
          noun: "errors",
          compact: true,
          onChange: (next) => {
            offset = next;
            paintPage();
          },
        }),
      );
    }
  }
  paintPage();
  return node;
}

/** "us.anthropic.claude-haiku-4-5-20251001-v1:0" -> "claude-haiku-4-5-20251001". */
function modelName(id) {
  return String(id || "unknown")
    .replace(/^(us|eu|apac|global)\./, "")
    .replace(/^anthropic\./, "")
    .replace(/-v\d+(:\d+)?$/, "");
}

function renderPaginatedBars(
  body,
  rows,
  {
    label,
    value,
    emptyText,
    detail = null,
    noun = "items",
    pageSize = CARD_PAGE_SIZE,
    extra = null,
    mono = false,
    title = null,
  },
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
        mono,
        title,
      }),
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
          compact: true,
          onChange: (next) => {
            offset = next;
            paintPage();
          },
        }),
      );
    }
  }

  paintPage();
}

/**
 * `canOpenVisitors()` is asked at paint time, so a role that changes between
 * loads is honoured; when it answers true the Distinct IPs tile becomes a
 * button calling `onOpenVisitors()`. Both default off, which is how the public
 * App activity mount (no Visitors tab) gets a plain tile.
 *
 * `includePanel(key)` is asked on every load: a panel it refuses is neither
 * requested nor drawn. The four aggregates (overview, funnel, locations, llm)
 * and the errors card are each drawn only when present.
 */
export function createOverview(
  root,
  {
    onDenied = () => {},
    panels = PANELS,
    canOpenVisitors = () => false,
    onOpenVisitors = null,
    includePanel = () => true,
  } = {},
) {
  let loadSeq = 0;
  // The window last asked for, so a failed card's Retry asks for it again.
  let requested = 30;
  // The panel keys the last load asked for; paint draws only these.
  let shown = new Set();
  // A refresh replaces every figure in place. The region is polite-live so a
  // screen reader hears the new figures, and aria-busy holds that back until
  // the whole tab is painted rather than reading the skeleton (20260928-U1).
  root.setAttribute("aria-live", "polite");

  function clear() {
    loadSeq += 1;
    root.replaceChildren();
    delete root.dataset.busy;
    root.removeAttribute("aria-busy");
  }

  async function load(nextWindow) {
    const seq = ++loadSeq;
    requested = nextWindow;
    if (!root.childElementCount) root.appendChild(skeleton(6));
    root.dataset.busy = "true";
    root.setAttribute("aria-busy", "true");
    const wanted = panels.filter((panel) => includePanel(panel.key));
    shown = new Set(wanted.map((panel) => panel.key));
    const results = await Promise.all(wanted.map((panel) => fetchPanel(panel, nextWindow)));
    if (seq !== loadSeq) return false;
    root.dataset.busy = "false";
    // A rejected endpoint must not leave partial aggregate data visible.
    if (results.some((result) => result.error === 401 || result.error === 403)) {
      clear();
      onDenied();
      return false;
    }
    paint(Object.fromEntries(results.map((result) => [result.key, result])));
    root.removeAttribute("aria-busy");
    // Failure cards are painted too, but a load where no panel answered is not
    // fresh data: the caller's "Updated" stamp read as if it were.
    return results.some((result) => !result.error);
  }

  const retry = () => load(requested);

  function paint({ overview, funnel, locations, llm, errors }) {
    root.replaceChildren();
    // The headline figures, the trend and the event mix all come from the
    // overview panel; an account without owner analytics gets none of them.
    const aggregates = shown.has("overview");
    if (!aggregates) {
      if (shown.has("errors")) {
        root.appendChild(
          errors?.data ? errorsCard(errors.data) : failureCard("Client errors", "triangle-exclamation", retry),
        );
      }
      return;
    }

    // --- Headline figures --------------------------------------------------
    const kpis = el("div", "admin-kpis");
    const events = overview?.data
      ? (overview.data.event_types || []).reduce((sum, row) => sum + (Number(row.count) || 0), 0)
      : null;
    const sessions = overview?.data ? Number(overview.data.sessions) || 0 : 0;
    // Absent unless the route was asked to compare; then no tile has a delta.
    const previous = overview?.data?.previous || null;
    const delta = (current, key) => (previous ? formatDelta(current, previous[key], requested) : null);
    const drill = onOpenVisitors && canOpenVisitors();
    // A tile reading "—" over its usual description looked like a quiet
    // window, not a failed request.
    const overviewFailed = Boolean(overview?.error);
    const hintFor = (text) => (overviewFailed ? "Couldn't load" : text);
    kpis.append(
      statTile({
        label: "Sessions",
        iconName: "display",
        value: overview?.data ? formatNumber(overview.data.sessions) : null,
        hint: hintFor("Browser tabs that opened the site"),
        delta: overview?.data ? delta(overview.data.sessions, "sessions") : null,
      }),
      statTile({
        label: "Distinct IPs",
        iconName: "network-wired",
        value: overview?.data ? formatNumber(overview.data.distinct_ips) : null,
        // Visitors lists anonymous sessions only, so its total is smaller;
        // naming this tile's population is what lets the two disagree honestly.
        hint: hintFor("All sessions, signed in or not"),
        delta: overview?.data ? delta(overview.data.distinct_ips, "distinct_ips") : null,
        onClick: drill ? () => onOpenVisitors() : null,
        action: drill ? "Open the Visitors tab" : null,
      }),
      statTile({
        label: "Live now",
        iconName: "circle",
        // The dot pulses only while someone is actually here.
        tone: overview?.data?.active_sessions > 0 ? "live" : "quiet",
        value: overview?.data ? formatNumber(overview.data.active_sessions) : null,
        hint: hintFor("Sessions still sending a heartbeat"),
      }),
      statTile({
        label: "Events",
        iconName: "layer-group",
        value: events === null ? null : formatNumber(events),
        hint:
          sessions && events !== null
            ? `${(events / sessions).toFixed(1)} per session`
            : hintFor("Everything the sessions recorded"),
        delta: events === null ? null : delta(events, "events"),
      }),
    );
    root.appendChild(kpis);

    // --- Over time, and on what --------------------------------------------
    const traffic = el("div", "admin-grid admin-grid--split");
    if (overview?.data) {
      traffic.append(trendCard(overview.data, requested), devicesCard(overview.data.devices));
    } else {
      traffic.append(failureCard("Traffic", "chart-line", retry), failureCard("Devices", "laptop", retry));
    }
    root.appendChild(traffic);

    // --- What visitors do --------------------------------------------------
    const behaviour = el("div", "admin-grid admin-grid--3");
    if (overview?.data) {
      const { node, body } = card({ title: "Event mix", iconName: "layer-group" });
      renderPaginatedBars(body, overview.data.event_types, {
        label: (row) => EVENT_NAMES[row.type] || row.type,
        title: (row) => row.type,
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
        mono: true,
      });
      behaviour.appendChild(node);
    } else {
      behaviour.appendChild(failureCard("Where visitors go", "compass", retry));
    }

    if (locations?.data) {
      behaviour.appendChild(visitorsByCityCard(locations.data, requested));
    } else if (
      locations?.error === 422 &&
      (windowDays(requested) < MIN_PLACE_WINDOW_DAYS || isCustomWindow(requested))
    ) {
      // A refusal, not a failure: there is nothing to retry until the window
      // changes. The public twin refuses a short window and any custom range.
      const { node, body } = card({ title: "Visitors by city", iconName: "location-dot" });
      body.appendChild(
        emptyState(
          windowDays(requested) < MIN_PLACE_WINDOW_DAYS
            ? `City counts are shown for windows of ${MIN_PLACE_WINDOW_DAYS} days or more.`
            : "City counts are shown for the preset windows, not a custom range.",
        ),
      );
      behaviour.appendChild(node);
    } else {
      behaviour.appendChild(failureCard("Visitors by city", "location-dot", retry));
    }
    root.appendChild(behaviour);

    // --- What broke for them (client error report only) --------------------
    if (shown.has("errors")) {
      root.appendChild(
        errors?.data ? errorsCard(errors.data) : failureCard("Client errors", "triangle-exclamation", retry),
      );
    }

    // --- AI ----------------------------------------------------------------
    if (llm?.data) {
      const { data } = llm;
      const { node, body } = card({ title: "AI usage", iconName: "robot", meta: "Amazon Bedrock" });
      const layout = el("div", "admin-ai");
      const stats = el("div", "admin-stats");
      stats.append(
        statTile({ label: "Turns", value: formatNumber(data.turns) }),
        statTile({
          label: "Mean latency",
          // An em dash until a turn has been measured: 0 ms is a measurement,
          // and this is the absence of one. Same rule as the chat top bar.
          value: data.mean_latency_ms == null ? null : `${formatNumber(Math.round(data.mean_latency_ms))} ms`,
        }),
        statTile({ label: "Input tokens", value: formatNumber(data.input_tokens) }),
        statTile({ label: "Output tokens", value: formatNumber(data.output_tokens) }),
      );
      layout.appendChild(stats);
      if ((data.by_model || []).length) {
        const models = el("div", "admin-ai-models");
        models.appendChild(el("h3", "admin-subhead", "By model"));
        models.appendChild(
          barList(data.by_model, {
            label: (row) => modelName(row.model_id),
            title: (row) => row.model_id || null,
            value: (row) => row.turns,
            detail: (row) => `${formatNumber(row.input_tokens)} in · ${formatNumber(row.output_tokens)} out`,
            emptyText: "",
            mono: true,
          }),
        );
        layout.appendChild(models);
      }
      body.appendChild(layout);
      root.appendChild(node);
    } else {
      root.appendChild(failureCard("AI usage", "robot", retry));
    }
  }

  return { load, clear };
}
