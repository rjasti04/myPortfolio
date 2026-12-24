/**
 * The reporting window Overview and Visitors share (R13): the last 7, 30 or 90 days, a
 * year, or a custom range of whole UTC days. Ported from `frontend/js/admin-overview.js`
 * (`toWindowQuery`, `isCustomWindow`, `windowDays`), `admin.js` (`windowMatches`) and
 * `date-range-picker.js` (`toIsoDate`, `parseIsoDate`, `formatRangeLabel`, the range rules).
 */

/** A custom range, both ends included, as `YYYY-MM-DD`. */
export interface CustomRange {
  startDate: string;
  endDate: string;
}

/** A rolling "last N days", or a custom range. */
export type ReportWindow = number | CustomRange;

export const DEFAULT_WINDOW = 30;

/** The old `admin.html`'s window buttons, in order. */
export const PRESETS: readonly { days: number; label: string }[] = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

/** The picker refuses an end more than this many days after the start. */
export const MAX_SPAN_DAYS = 365;

const DAY_MS = 86_400_000;

/** The old page's window shape, also with the server's snake_case names. */
type Loose = ReportWindow | string | { days?: number; start_date?: string; end_date?: string } | null | undefined;

/**
 * The query string a windowed route takes: `days=30`, or `start_date=…&end_date=…`.
 * The live function, case for case: a string that already is a query passes through.
 */
export function toWindowQuery(param: Loose): string {
  if (typeof param === "number" || (typeof param === "string" && /^\d+$/.test(param))) {
    return `days=${param}`;
  }
  if (typeof param === "string" && param.includes("=")) {
    return param;
  }
  if (param && typeof param === "object") {
    const loose = param as { startDate?: string; endDate?: string; start_date?: string; end_date?: string };
    const start = loose.start_date || loose.startDate;
    const end = loose.end_date || loose.endDate;
    if (start && end) return `start_date=${start}&end_date=${end}`;
  }
  const days = param && typeof param === "object" && "days" in param ? param.days : undefined;
  return `days=${days || 30}`;
}

/** True for a custom date range, false for a rolling "last N days" window. */
export function isCustomWindow(window: Loose): window is CustomRange {
  if (!window || typeof window !== "object") return false;
  const loose = window as { startDate?: string; start_date?: string };
  return Boolean(loose.start_date || loose.startDate);
}

/** A window's length in days: a rolling "last N days", or a custom range counted inclusively. */
export function windowDays(window: Loose): number {
  if (isCustomWindow(window)) {
    const loose = window as CustomRange & { start_date?: string; end_date?: string };
    const start = Date.parse(`${loose.start_date || loose.startDate}T00:00:00Z`);
    const end = Date.parse(`${loose.end_date || loose.endDate}T00:00:00Z`);
    return Math.round((end - start) / DAY_MS) + 1;
  }
  if (typeof window === "number") return window;
  const days = window && typeof window === "object" && "days" in window ? window.days : window;
  return Number(days) || 30;
}

/** The same window: the same number of days, or the same two dates. */
export function sameWindow(a: ReportWindow, b: ReportWindow): boolean {
  if (typeof a === "number" || typeof b === "number") return a === b;
  return a.startDate === b.startDate && a.endDate === b.endDate;
}

export function toIsoDate(date: Date | null | undefined): string {
  if (!date) return "";
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** A `YYYY-MM-DD` that names a real day, as a UTC midnight, or null. */
export function parseIsoDate(text: unknown): Date | null {
  if (!text || typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [y = 0, m = 0, d = 0] = text.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) return null;
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

/** "Oct 1", "Oct 1 – Oct 15", with the year where it is not this one. "Custom" for no range. */
export function formatRangeLabel(startIso: string | null, endIso: string | null, now = Date.now()): string {
  if (!startIso) return "Custom";
  const start = parseIsoDate(startIso);
  if (!start) return "Custom";
  if (!endIso || startIso === endIso) {
    return start.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  }
  const end = parseIsoDate(endIso);
  if (!end) return "Custom";
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const currentYear = start.getUTCFullYear() === new Date(now).getUTCFullYear();
  const startText = start.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(!sameYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
  const endText = end.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...((sameYear && !currentYear) || !sameYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
  return `${startText} – ${endText}`;
}

/** What the window picker's button says for a window. */
export function windowLabel(window: ReportWindow, now = Date.now()): string {
  if (isCustomWindow(window)) return formatRangeLabel(window.startDate, window.endDate, now);
  return PRESETS.find(({ days }) => days === window)?.label ?? `${window} days`;
}

/** Today, as the picker's calendar has it: the UTC date. */
export const todayIso = (now = Date.now()): string => toIsoDate(new Date(now));

/**
 * Why a custom range cannot be applied, or null when it can. The live calendar disables the
 * days these refuse: a day after today, and an end more than a year after the start. A start
 * after the end cannot be picked there either (it becomes the new start).
 */
export function rangeProblem(startIso: string, endIso: string, now = Date.now()): string | null {
  const start = parseIsoDate(startIso);
  const end = parseIsoDate(endIso);
  if (!start || !end) return "Choose a start date and an end date.";
  const today = todayIso(now);
  if (startIso > today || endIso > today) return "Choose dates no later than today.";
  if (startIso > endIso) return "The start date has to be on or before the end date.";
  if (Math.round((end.getTime() - start.getTime()) / DAY_MS) > MAX_SPAN_DAYS) {
    return "Choose a range of at most a year.";
  }
  return null;
}
