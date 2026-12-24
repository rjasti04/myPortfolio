/**
 * Overview's rules without React, ported from `frontend/js/admin-overview.js`: the change
 * against the previous window (`formatDelta`), the events series (`eventSeries`), its
 * names and axis, the device colours, the event names, the city card's words and the
 * model names. The words are the live module's, word for word.
 */
import type { ClientErrorGroup, FunnelStep, FunnelTransition, LocationCount, LocationsReport } from "@/api/types";
import { formatNumber, formatPercent } from "./format";
import { isCustomWindow, type ReportWindow, windowDays } from "./window";

/** A list in a card shows this many rows a page. */
export const CARD_PAGE_SIZE = 5;

/** Past this many days the trend sums by week: a year of daily columns is 365 slivers on a phone. */
export const WEEKLY_AFTER_DAYS = 90;

/**
 * The public city report refuses a window shorter than this, so one quiet day is never one
 * visitor's visit (`APP_LOCATIONS_MIN_DAYS` in `analytics_routes.py`). The admin route takes
 * any window; the card still explains that refusal should one come.
 */
export const MIN_PLACE_WINDOW_DAYS = 7;

const DAY_MS = 86_400_000;

/** A chart's data colour, as `@/ui/Chart` numbers them: the accent first, 4 the muted one. */
export type Slot = 1 | 2 | 3 | 4;

/** Colour follows the device, never its rank: mobile overtaking desktop keeps both colours. */
export const DEVICE_SLOTS: Readonly<Record<string, Slot>> = { desktop: 1, mobile: 2, tablet: 3 };

export const deviceSlot = (device: unknown): Slot => {
  const key = String(device).toLowerCase();
  return Object.hasOwn(DEVICE_SLOTS, key) ? (DEVICE_SLOTS[key] as Slot) : 4;
};

/** What visitors did, not the column value. A type this lacks is shown as stored. */
export const EVENT_NAMES: Readonly<Record<string, string>> = {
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

export const eventName = (type: string): string =>
  Object.hasOwn(EVENT_NAMES, type) ? (EVENT_NAMES[type] as string) : type;

export interface Delta {
  text: string;
  trend: "up" | "down" | "flat";
}

const isMissing = (value: unknown) => value === null || value === undefined;

/**
 * The line under a headline figure: "+12% vs previous 30 days", "−5% vs previous period",
 * "No change", or "New" when the previous window had none. Null when there is nothing to
 * compare, so the figure shows no line rather than a comparison nobody measured.
 */
export function formatDelta(current: unknown, previous: unknown, reportWindow: ReportWindow): Delta | null {
  if (isMissing(current) || isMissing(previous)) return null;
  const now = Number(current);
  const before = Number(previous);
  if (!Number.isFinite(now) || !Number.isFinite(before)) return null;
  if (before === 0) return now === 0 ? { text: "No change", trend: "flat" } : { text: "New", trend: "up" };
  const percent = Math.round(((now - before) / before) * 100);
  if (percent === 0) return { text: "No change", trend: "flat" };
  let span = "previous period";
  if (!isCustomWindow(reportWindow)) {
    const days = windowDays(reportWindow);
    span = `previous ${formatNumber(days)} day${days === 1 ? "" : "s"}`;
  }
  // U+2212, the typographic minus, so "−5%" lines up with "+12%".
  const sign = percent > 0 ? "+" : "\u2212";
  return { text: `${sign}${formatNumber(Math.abs(percent))}% vs ${span}`, trend: percent > 0 ? "up" : "down" };
}

/** A column of the trend: one day (`from === to`) or a week, as UTC midnights. */
export interface SeriesPoint {
  from: number;
  to: number;
  count: number;
}

const dayKey = (time: number) => new Date(time).toISOString().slice(0, 10);

/**
 * Events per day across the whole window, oldest first. A day the API leaves out is a zero,
 * not a gap. Past `WEEKLY_AFTER_DAYS` the days are summed into seven-day columns counted back
 * from today, so any short week is the oldest one, never the latest.
 */
export function eventSeries(
  rows: readonly { day: string; count: number }[] | null | undefined,
  reportWindow: ReportWindow,
  now = Date.now(),
): SeriesPoint[] {
  const counts = new Map<string, number>();
  for (const row of rows ?? []) {
    const key = String(row.day).slice(0, 10);
    counts.set(key, (counts.get(key) ?? 0) + (Number(row.count) || 0));
  }
  const days = windowDays(reportWindow);
  let first: number;
  let last: number;
  if (isCustomWindow(reportWindow)) {
    first = Date.parse(`${reportWindow.startDate}T00:00:00Z`);
    last = Date.parse(`${reportWindow.endDate}T00:00:00Z`);
  } else {
    const today = Math.floor(now / DAY_MS) * DAY_MS;
    first = today - (days - 1) * DAY_MS;
    last = today;
  }
  // "The last N days" runs to the second, so its first calendar day can be a partial one
  // before `first`; and the server's clock can be a day ahead. One day either way, no further.
  for (const key of counts.keys()) {
    const time = Date.parse(`${key}T00:00:00Z`);
    if (time === first - DAY_MS) first = time;
    if (time === last + DAY_MS) last = time;
  }
  const daily: SeriesPoint[] = [];
  for (let time = first; time <= last; time += DAY_MS) {
    daily.push({ from: time, to: time, count: counts.get(dayKey(time)) ?? 0 });
  }
  if (days <= WEEKLY_AFTER_DAYS) return daily;
  const weekly: SeriesPoint[] = [];
  for (let end = daily.length; end > 0; end -= 7) {
    const week = daily.slice(Math.max(0, end - 7), end);
    weekly.unshift({
      from: (week[0] as SeriesPoint).from,
      to: (week.at(-1) as SeriesPoint).to,
      count: week.reduce((sum, day) => sum + day.count, 0),
    });
  }
  return weekly;
}

const shortDate = (time: number, year = false) =>
  new Date(time).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });

/** A day, or a week as a range. `year` for a window that spans more than one. */
export function pointName(point: SeriesPoint, year = false): string {
  if (point.from === point.to) return shortDate(point.from, year);
  return `${shortDate(point.from)} – ${shortDate(point.to, year)}`;
}

/** "12 events", "1 event". */
export const eventsText = (count: number): string => `${formatNumber(count)} event${count === 1 ? "" : "s"}`;

export interface Trend {
  points: SeriesPoint[];
  isWeekly: boolean;
  unit: "day" | "week";
  /** "Events per day", "Events per week": the card's meta. */
  meta: string;
  /** Total, average and the busiest point, as the card's three figures. */
  facts: [string, string][];
  /** The whole chart in a sentence, for assistive tech. */
  summary: string;
  /** Under the plot: the first, middle and last dates, "Today" for today. */
  ticks: [string, string, string];
}

/** What the Traffic card says about a window's events. */
export const trendMeta = (reportWindow: ReportWindow): string =>
  windowDays(reportWindow) > WEEKLY_AFTER_DAYS ? "Events per week" : "Events per day";

/** The Traffic card's chart and figures, or null for a window with no events. */
export function trendOf(
  rows: readonly { day: string; count: number }[] | null | undefined,
  reportWindow: ReportWindow,
  now = Date.now(),
): Trend | null {
  const points = eventSeries(rows, reportWindow, now);
  const total = points.reduce((sum, point) => sum + point.count, 0);
  if (!total) return null;
  const isWeekly = windowDays(reportWindow) > WEEKLY_AFTER_DAYS;
  const unit = isWeekly ? "week" : "day";
  const firstPoint = points[0] as SeriesPoint;
  const lastPoint = points.at(-1) as SeriesPoint;
  const busiest = points.reduce((top, point) => (point.count > top.count ? point : top), firstPoint);
  const average = Math.round(total / points.length);
  const summary = `Events per ${unit}, ${pointName(firstPoint, isWeekly)} to ${pointName(lastPoint, isWeekly)}: ${formatNumber(total)} in total, busiest ${pointName(busiest, isWeekly)} with ${formatNumber(busiest.count)}.`;
  // A year's axis names months, so the two Septembers at its ends differ.
  const tickDate = (time: number) =>
    isWeekly
      ? new Date(time).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" })
      : shortDate(time);
  const middle = points[Math.floor((points.length - 1) / 2)] as SeriesPoint;
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  return {
    points,
    isWeekly,
    unit,
    meta: trendMeta(reportWindow),
    facts: [
      ["Total", formatNumber(total)],
      [`Average per ${unit}`, formatNumber(average)],
      [isWeekly ? "Busiest week" : "Busiest day", `${formatNumber(busiest.count)} · ${pointName(busiest)}`],
    ],
    summary,
    ticks: [
      tickDate(firstPoint.from),
      tickDate(middle.from),
      lastPoint.to === today ? "Today" : tickDate(lastPoint.to),
    ],
  };
}

/** The Events figure's hint: "4.3 per session", or what it counts. */
export const eventsHint = (events: number | null, sessions: number, fallback: string): string =>
  sessions && events !== null ? `${(events / sessions).toFixed(1)} per session` : fallback;

/** "62%", or "62% · then /#contact": where a page's visitors went next. */
export function funnelDetail(step: FunnelStep, transitions: readonly FunnelTransition[]): string {
  const next = transitions.find((edge) => edge.from === step.path);
  const share = formatPercent(step.share, 0);
  return next ? `${share} · then ${next.to}` : share;
}

/**
 * The live sentence for a city report the server refused, or null for any other answer.
 * A 422 over a window shorter than `MIN_PLACE_WINDOW_DAYS`, or over a custom range, is a
 * refusal with nothing to retry until the window changes; any other failure, the same status
 * over a long enough preset window included, is the panel's failure with Retry.
 */
export function placesRefusal(status: number | null | undefined, reportWindow: ReportWindow): string | null {
  if (status !== 422) return null;
  if (windowDays(reportWindow) < MIN_PLACE_WINDOW_DAYS) {
    return `City counts are shown for windows of ${MIN_PLACE_WINDOW_DAYS} days or more.`;
  }
  if (isCustomWindow(reportWindow)) return "City counts are shown for the preset windows, not a custom range.";
  return null;
}

/**
 * A place as the card names it: the most specific part GeoJS gave, the rest as the detail.
 * GeoJS often answers with a region and no city, so "Virginia" can sit beside "Charlotte".
 */
export function placeParts(row: Pick<LocationCount, "city" | "region" | "country">): { name: string; rest: string } {
  const parts = [row.city, row.region, row.country].filter(Boolean) as string[];
  // "Osaka, Osaka, Japan" is one city in a region of the same name.
  const unique = parts.filter((part, index) => part !== parts[index - 1]);
  return { name: unique[0] || "Unknown", rest: unique.slice(1).join(", ") };
}

/** The whole place, on hover. */
export const placeTitle = (row: Pick<LocationCount, "city" | "region" | "country">): string =>
  [row.city, row.region, row.country].filter(Boolean).join(", ");

/** "North Carolina, United States · 6 sessions". */
export function placeDetail(row: LocationCount): string {
  const sessions = Number(row.sessions) || 0;
  const count = `${formatNumber(sessions)} session${sessions === 1 ? "" : "s"}`;
  const { rest } = placeParts(row);
  return rest ? `${rest} · ${count}` : count;
}

/** "7 of 9 located", with the window the card covers where it is not the tab's. */
export function placesMeta(data: LocationsReport, reportWindow: ReportWindow): string | undefined {
  const total = Number(data.total_visitors) || 0;
  const located = Number(data.located_visitors) || 0;
  const shown = Number(data.window_days) || 0;
  const weeks =
    !isCustomWindow(reportWindow) && shown && shown !== windowDays(reportWindow)
      ? `last ${formatNumber(shown)} days`
      : null;
  const meta = [total ? `${formatNumber(located)} of ${formatNumber(total)} located` : null, weeks]
    .filter(Boolean)
    .join(" · ");
  return meta || undefined;
}

/** How much of the window the bars leave out, or null when they cover it. */
export function placesNote(data: LocationsReport): string | null {
  const missing = (Number(data.total_visitors) || 0) - (Number(data.located_visitors) || 0);
  if (!data.locations?.length || missing <= 0) return null;
  return `Approximate, from IP address. ${formatNumber(missing)} visitor${missing === 1 ? " has" : "s have"} no stored location yet.`;
}

export const placesEmpty = (data: LocationsReport): string =>
  Number(data.total_visitors)
    ? "None of this window's visitors has a stored location yet."
    : "No visitors in this window.";

/** "TypeError · /#resume": what broke, and where. */
export const errorWhere = (group: Pick<ClientErrorGroup, "name" | "path">): string =>
  [group.name, group.path].filter(Boolean).join(" · ");

/** "us.anthropic.claude-haiku-4-5-20251001-v1:0" → "claude-haiku-4-5-20251001". */
export const modelName = (id: string | null | undefined): string =>
  String(id || "unknown")
    .replace(/^(us|eu|apac|global)\./, "")
    .replace(/^anthropic\./, "")
    .replace(/-v\d+(:\d+)?$/, "");
