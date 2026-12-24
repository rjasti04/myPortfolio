/**
 * The filters on Jobs. Each reads a field that the list already has, so filtering
 * sends nothing, and the downloads stay whole. The rules are the old page's, ported from
 * `frontend/js/hunter/hunter-filters.js`.
 */
import type { Application } from "@/api/types";
import { hostOf, needsUser, statusRank } from "./jobs";
import {
  APPLY_MODES,
  applyModeLabel,
  BLOCK_REASONS,
  BOARD_COLUMNS,
  blockReasonLabel,
  boardColumn,
  EMPLOYER_MATCH_STATES,
  label,
  POSTING_SOURCES,
  POSTING_VIAS,
  REWRITE_LEVELS,
  rewriteLevelLabel,
  sourceLabel,
  type StatusGroup,
  statusGroup,
  statusLabel,
  VENDORS,
  vendorLabel,
} from "./labels";

/** The filters that are offered only where they can narrow the list. */
export const MORE = ["fit", "site", "source", "match", "when", "block", "rewrite", "mode"] as const;
export type MoreFilter = (typeof MORE)[number];

export interface Filters extends Record<MoreFilter, string> {
  q: string;
  /** A status, `group:employer`, `stage:prepare` or "". */
  status: string;
  attention: boolean;
  ghosted: boolean;
  /** Skipped jobs are hidden until asked for. This widens the list, so it is no filter. */
  skipped: boolean;
}

export const NO_FILTERS: Filters = {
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
  skipped: false,
};

export type Option = [value: string, text: string];

const GROUPS: [StatusGroup, string][] = [
  ["progress", "All in progress"],
  ["employer", "All with employer"],
  ["closed", "All closed"],
];

const FIT_BANDS: Option[] = [
  ["strong", "70 and up"],
  ["fair", "40 and up"],
  ["weak", "Below 40"],
  ["unscored", "Not scored"],
];

interface Window {
  label: string;
  days: number;
  /** Counts from the application instead of the last change. */
  isApplied?: boolean;
  isOlder?: boolean;
}

const WINDOWS: Record<string, Window> = {
  changed_7: { label: "Changed in the last 7 days", days: 7 },
  changed_30: { label: "Changed in the last 30 days", days: 30 },
  changed_90: { label: "Changed in the last 90 days", days: 90 },
  stale_30: { label: "Unchanged for over 30 days", days: 30, isOlder: true },
  applied_7: { label: "Applied in the last 7 days", days: 7, isApplied: true },
  applied_30: { label: "Applied in the last 30 days", days: 30, isApplied: true },
  applied_90: { label: "Applied in the last 90 days", days: 90, isApplied: true },
};

type Value = string | number | null | undefined;

/** A filter by value: what a job has, the words for it, and the order of the choices. */
interface Facet {
  title: string;
  any: string;
  values: (job: Application) => Value[];
  text: (value: string) => string;
  order: string[];
}

const FACETS: Record<Exclude<MoreFilter, "fit" | "when">, Facet> = {
  site: {
    title: "Job site",
    any: "Any site",
    values: (job) => [job.target, job.employer_target],
    text: vendorLabel,
    order: Object.keys(VENDORS),
  },
  // By the words, so that an older `source` and a `source_kind` that read the same are one choice.
  source: {
    title: "Where it came from",
    any: "Any source",
    values: (job) => [sourceLabel(job)],
    text: (value) => value,
    order: [...Object.values(POSTING_VIAS), ...Object.values(POSTING_SOURCES)],
  },
  match: {
    title: "Employer match",
    any: "Any result",
    values: (job) => [job.employer_match_state],
    text: (value) => label(EMPLOYER_MATCH_STATES, value),
    order: Object.keys(EMPLOYER_MATCH_STATES),
  },
  block: {
    title: "Blocked by",
    any: "Any reason",
    values: (job) => [job.block_reason],
    text: blockReasonLabel,
    order: Object.keys(BLOCK_REASONS),
  },
  rewrite: {
    title: "Rewrite level",
    any: "Any level",
    values: (job) => [job.rewrite_level],
    text: rewriteLevelLabel,
    order: Object.keys(REWRITE_LEVELS),
  },
  mode: {
    title: "Apply mode",
    any: "Any mode",
    values: (job) => [job.apply_mode_at_decision],
    text: applyModeLabel,
    order: Object.keys(APPLY_MODES),
  },
};

export const moreTitle = (key: MoreFilter): string =>
  key === "fit" ? "Fit score" : key === "when" ? "When" : FACETS[key].title;

export const moreCount = (filters: Filters): number => MORE.filter((key) => filters[key]).length;

export const isFiltering = (filters: Filters): boolean =>
  Boolean(filters.q.trim() || filters.status || filters.attention || filters.ghosted || moreCount(filters));

/** Until "Show skipped" is on, or Status asks for them. */
export const hidesSkipped = ({ skipped, status }: Filters): boolean => !skipped && status !== "skipped";

export type FitBand = "strong" | "fair" | "weak";

/** The bands of a score, on the rounded number that is shown. */
export function fitBand(score: Value): FitBand | null {
  if (score === null || score === undefined || score === "" || !Number.isFinite(Number(score))) return null;
  const shown = Math.round(Number(score));
  return shown >= 70 ? "strong" : shown >= 40 ? "fair" : "weak";
}

function fits(score: Value, wanted: string): boolean {
  const band = fitBand(score);
  if (wanted === "fair") return band === "strong" || band === "fair";
  return band === (wanted === "unscored" ? null : wanted);
}

const timeOf = (iso: string | null): number | null => {
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(time) ? null : time;
};
const changedAt = (job: Application): number | null => timeOf(job.status_changed_at || job.submitted_at);

function isInWindow(job: Application, { days, isApplied, isOlder }: Window, now: number): boolean {
  const time = isApplied ? timeOf(job.submitted_at) : changedAt(job);
  if (time === null) return false;
  const isRecent = now - time <= days * 86_400_000;
  return isOlder ? !isRecent : isRecent;
}

const valuesOf = (facet: Facet, job: Application): string[] =>
  facet
    .values(job)
    .filter((value) => value !== null && value !== undefined && value !== "")
    .map(String);

function hasStatus(job: Application, wanted: string): boolean {
  if (wanted.startsWith("group:")) return statusGroup(job.status) === wanted.slice(6);
  if (wanted.startsWith("stage:")) return boardColumn(job.status) === wanted.slice(6);
  return job.status === wanted;
}

function matches(job: Application, filters: Filters, now: number): boolean {
  const query = filters.q.trim().toLowerCase();
  const texts = [job.title, job.company, hostOf(job.apply_url)];
  if (query && !texts.some((text) => text?.toLowerCase().includes(query))) return false;
  if (filters.status && !hasStatus(job, filters.status)) return false;
  if (filters.attention && !needsUser(job.status)) return false;
  if (filters.ghosted && !job.ghosted) return false;
  if (filters.fit && !fits(job.fit_score, filters.fit)) return false;
  const window = WINDOWS[filters.when];
  if (window && !isInWindow(job, window, now)) return false;
  return Object.entries(FACETS).every(([key, facet]) => {
    const wanted = filters[key as MoreFilter];
    return !wanted || valuesOf(facet, job).includes(wanted);
  });
}

/** What the list shows: every filter that is set has to agree. */
export const filterJobs = (jobs: Application[], filters: Filters, now: number): Application[] =>
  jobs.filter((job) => !(hidesSkipped(filters) && job.status === "skipped") && matches(job, filters, now));

/** "Any status", the groups, then the statuses that are there. */
export function statusOptions(jobs: Application[], current: string): Option[] {
  const statuses = new Set(jobs.map((job) => job.status));
  const groups = new Set<string>([...statuses].map(statusGroup));
  const [kind, id] = current.split(":");
  if (kind === "group" && id) groups.add(id);
  else if (current && kind !== "stage") statuses.add(current);
  const stage = kind === "stage" && BOARD_COLUMNS.find((column) => column.id === id);
  return [
    ["", "Any status"],
    ...GROUPS.filter(([group]) => groups.has(group)).map(([group, text]): Option => [`group:${group}`, text]),
    // Today links to one column of the board. It is a choice only while it is the one chosen.
    ...(stage ? [[current, `Column: ${stage.title}`] satisfies Option] : []),
    ...[...statuses].sort((a, b) => statusRank(a) - statusRank(b)).map((code): Option => [code, statusLabel(code)]),
  ];
}

function facetOptions(facet: Facet, jobs: Application[], current: string): Option[] | null {
  const own = jobs.map((job) => valuesOf(facet, job));
  const values = new Set(own.flat());
  const choices = values.size + (own.some((list) => !list.length) ? 1 : 0);
  if (choices < 2 && !current) return null;
  if (current) values.add(current);
  const rank = (value: string) => {
    const at = facet.order.indexOf(value);
    return at < 0 ? facet.order.length : at;
  };
  const sorted = [...values].sort((a, b) => rank(a) - rank(b) || facet.text(a).localeCompare(facet.text(b)));
  return [["", facet.any], ...sorted.map((value): Option => [value, facet.text(value)])];
}

function fitOptions(jobs: Application[], current: string): Option[] | null {
  const bands = new Set<string>(jobs.map((job) => fitBand(job.fit_score) ?? "unscored"));
  if (bands.size < 2 && !current) return null;
  // "40 and up" holds the strong ones too.
  if (bands.has("strong")) bands.add("fair");
  return [["", "Any fit"], ...FIT_BANDS.filter(([value]) => bands.has(value) || value === current)];
}

function whenOptions(jobs: Application[], current: string): Option[] | null {
  const isKnown = {
    changed: jobs.some((job) => changedAt(job)),
    applied: jobs.some((job) => timeOf(job.submitted_at)),
  };
  const offered = Object.entries(WINDOWS).filter(
    ([value, window]) => isKnown[window.isApplied ? "applied" : "changed"] || value === current,
  );
  return offered.length ? [["", "Any time"], ...offered.map(([value, window]): Option => [value, window.label])] : null;
}

/** The choices of a filter, or null where it could not change the list. */
export function moreOptions(key: MoreFilter, jobs: Application[], current: string): Option[] | null {
  if (key === "fit") return fitOptions(jobs, current);
  if (key === "when") return whenOptions(jobs, current);
  return facetOptions(FACETS[key], jobs, current);
}

/** What the list says about itself: how much a filter leaves, and what the server did not send. */
export function resultLine(shown: number | null, loaded: number, all: number): string {
  const isCut = all > loaded;
  if (shown === null) {
    return isCut ? `These are the ${loaded} most recently updated of ${all} jobs. Downloads include every job.` : "";
  }
  const line = `Showing ${shown} of ${loaded} ${loaded === 1 ? "job" : "jobs"}. Downloads include every job.`;
  return isCut ? `${line} Filters cover the ${loaded} most recently updated jobs.` : line;
}
