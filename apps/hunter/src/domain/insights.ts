/**
 * Insights in words: the windows, the funnel, the splits of the response rate and the
 * evidence of a retargeting suggestion. The old page's rules and wording, ported from
 * `frontend/js/hunter/hunter-dashboard.js` and `hunter-insights.js`.
 */
import type { Funnel, Metrics, RateRow } from "@/api/types";
import { applyModeLabel, humanize, label, POSTING_SOURCES, RETARGET_EVIDENCE, rewriteLevelLabel } from "./labels";

export const WINDOWS = [30, 90, 365] as const;
export const LONGEST = Math.max(...WINDOWS);

export const windowLabel = (days: number): string => (days === 365 ? "1 year" : `${days} days`);

export const FUNNEL: [key: keyof Funnel, name: string][] = [
  ["tailored", "Tailored"],
  ["submitted", "Submitted"],
  ["responded", "Responded"],
  ["interviewing", "Interviewing"],
  ["offer", "Offers"],
  ["rejected", "Rejected"],
  ["ghosted", "Ghosted"],
];

/** The part for a submission that recorded no value. */
const UNKNOWN = "unknown";
const NOT_RECORDED = "Not recorded";

type SplitKey = "by_apply_mode" | "by_rewrite_level" | "by_source" | "by_master_variant";

const SPLITS: [key: SplitKey, title: string, name: (row: RateRow) => string][] = [
  ["by_apply_mode", "By apply mode", (row) => (row.key === UNKNOWN ? NOT_RECORDED : applyModeLabel(row.key))],
  ["by_rewrite_level", "By rewrite level", (row) => (row.key === UNKNOWN ? NOT_RECORDED : rewriteLevelLabel(row.key))],
  // `postings.source`, as the "submitted" event recorded it.
  [
    "by_source",
    "By source",
    (row) =>
      row.key === UNKNOWN
        ? NOT_RECORDED
        : Object.hasOwn(POSTING_SOURCES, row.key)
          ? (POSTING_SOURCES[row.key] as string)
          : humanize(row.key),
  ],
  // `key` is the resume's id, which is never shown. The server sends its name.
  [
    "by_master_variant",
    "By base resume",
    (row) => row.label || (row.key === UNKNOWN ? NOT_RECORDED : "Deleted resume"),
  ],
];

export interface Split {
  key: SplitKey;
  title: string;
  rows: { key: string; name: string; submitted: number; responded: number; rate: string }[];
}

/** "25.0%", as the admin pages write a share. */
export const percent = (ratio: unknown, digits = 1): string => `${(Number(ratio || 0) * 100).toFixed(digits)}%`;

/** A response rate, or "—" when nothing was sent to measure it by. */
export const rateText = (rate: unknown, submitted: unknown): string =>
  Number(submitted) > 0 && rate !== null && Number.isFinite(Number(rate)) ? percent(rate) : "—";

/** The splits worth showing: one with fewer than two parts says nothing. */
export const splitsOf = (metrics: Metrics): Split[] =>
  SPLITS.flatMap(([key, title, name]) => {
    const rows = metrics[key] ?? [];
    if (rows.length < 2) return [];
    return [
      {
        key,
        title,
        rows: rows.map((row) => ({
          key: row.key,
          name: name(row),
          submitted: Number(row.submitted) || 0,
          responded: Number(row.responded) || 0,
          rate: rateText(row.response_rate, row.submitted),
        })),
      },
    ];
  });

/** `{submitted: 8, responded: 0}` -> "Based on 8 sent and 0 answered." */
export function evidenceText(evidence: Record<string, unknown> | null | undefined): string {
  const parts = Object.entries(evidence ?? {})
    .filter(([, count]) => Number.isFinite(Number(count)))
    .map(([key, count]) => {
      const words = Object.hasOwn(RETARGET_EVIDENCE, key) ? RETARGET_EVIDENCE[key] : label({}, key).toLowerCase();
      return `${Number(count).toLocaleString("en-US")} ${words}`;
    });
  if (!parts.length) return "";
  const joined = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Based on ${joined}.`;
}

/** Where each kind of suggestion is carried out. `adopt_winner` is done in place. */
const ACTION_PAGES: Record<string, { to: string; name: string }> = {
  edit_search: { to: "/searches", name: "Searches" },
  enable_hide_ghost: { to: "/searches", name: "Searches" },
  favour_title: { to: "/searches", name: "Searches" },
  add_searches: { to: "/searches", name: "Searches" },
  set_rewrite_level: { to: "/profile", name: "Profile" },
  set_auto_min_fit_score: { to: "/profile", name: "Profile" },
};

export const actionPage = (kind: string | null | undefined): { to: string; name: string } | null =>
  kind && Object.hasOwn(ACTION_PAGES, kind) ? (ACTION_PAGES[kind] as { to: string; name: string }) : null;

/** Today as the server counts days, which is in UTC: `2026-12-23`. */
export const todayIso = (now = new Date()): string => now.toISOString().slice(0, 10);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** "1 Dec 2026", for a day written `2026-12-01`, whatever the reader's time zone. */
export function dayText(iso: string): string {
  if (!ISO_DAY.test(iso)) return iso;
  const day = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return iso;
  return day.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "1 Dec 2026 – 31 Dec 2026", or the one day. */
export const rangeText = (start: string, end: string): string =>
  start === end ? dayText(start) : `${dayText(start)} – ${dayText(end)}`;

/** What is wrong with a range of days, or null. */
export function rangeProblem(start: string, end: string, today = todayIso()): string | null {
  if (!ISO_DAY.test(start) || !ISO_DAY.test(end)) return "Choose a first and a last day.";
  if (start > end) return "Choose a first day that is no later than the last.";
  if (end > today) return "Choose a last day that is not in the future.";
  const span = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
  if (span > 366) return "Choose a range of a year at most.";
  return null;
}
