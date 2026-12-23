import type { Application, FollowUp, Suggestion } from "@/api/types";
import { BOARD_COLUMNS, boardColumn, type ColumnId, statusGroup } from "./labels";

/** Work first, then what is out with employers, then the ends. */
export const STATUS_ORDER = [
  "needs_input",
  "ready_for_review",
  "awaiting_submission",
  "awaiting_verification",
  "submit_uncertain",
  "scheduled",
  "submitting",
  "discovered",
  "queued",
  "tailoring",
  "submitted",
  "responded",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
  "skipped",
  "failed",
  "filtered_out",
];

/** What waits for the user, most urgent first. */
export const NEXT_STEPS = ["submit_uncertain", "needs_input", "ready_for_review", "awaiting_submission", "queued"];
const waiting = new Set(NEXT_STEPS);
export const needsUser = (status: string): boolean => waiting.has(status);

/** A status the server adds later comes last. */
export const statusRank = (status: string): number => {
  const at = STATUS_ORDER.indexOf(status);
  return at < 0 ? STATUS_ORDER.length : at;
};

/** The host in a posting's link, or null. */
export function hostOf(url: unknown): string | null {
  if (typeof url !== "string" || !URL.canParse(url)) return null;
  return new URL(url).host || null;
}

type Named = Partial<Pick<Application, "title" | "company" | "apply_url">>;

/** "Data Engineer", else "Job at example.com", else "Job at Acme". */
export function titleOf({ title, company, apply_url }: Named): string {
  if (title?.trim()) return title.trim();
  const place = hostOf(apply_url) ?? company?.trim();
  return place ? `Job at ${place}` : "Untitled job";
}

/** "Data Engineer · Acme". */
export function nameOf(job: Named): string {
  const title = job.title?.trim();
  const company = job.company?.trim();
  return title && company ? `${title} · ${company}` : titleOf(job);
}

/** The name of a job that comes without its link. */
export function shortNameOf({ title, company }: Pick<FollowUp | Suggestion, "title" | "company">): string {
  return title?.trim() || company?.trim() ? nameOf({ title, company }) : "An application";
}

export interface Age {
  short: string;
  long: string;
  iso: string;
}

/** How long a job has had its status: "3d". */
export function ageOf(
  { status_changed_at, submitted_at }: Pick<Application, "status_changed_at" | "submitted_at">,
  now: number,
): Age | null {
  const iso = status_changed_at ?? submitted_at;
  const time = iso ? Date.parse(iso) : NaN;
  if (!iso || Number.isNaN(time)) return null;
  const hours = Math.max(0, Math.floor((now - time) / 3_600_000));
  if (hours < 1) return { short: "now", long: "Changed just now", iso };
  const [count, unit] = hours < 24 ? [hours, "hour"] : [Math.floor(hours / 24), "day"];
  return { short: `${count}${unit[0]}`, long: `${count} ${unit}${count === 1 ? "" : "s"} in this status`, iso };
}

const sum = (counts: Record<string, number>, isWanted: (status: string) => boolean): number =>
  Object.entries(counts).reduce((total, [status, count]) => (isWanted(status) ? total + count : total), 0);

export interface Totals {
  all: number;
  inProgress: number;
  withEmployer: number;
  needUser: number;
}

export const totalsOf = (counts: Record<string, number>): Totals => ({
  all: sum(counts, () => true),
  inProgress: sum(counts, (status) => statusGroup(status) === "progress"),
  withEmployer: sum(counts, (status) => statusGroup(status) === "employer"),
  needUser: sum(counts, needsUser),
});

export interface Column {
  id: ColumnId;
  title: string;
  jobs: Application[];
  count: number;
}

/** The board: every column, with its jobs, and the count of all it holds where that is known. */
export function columnsOf(jobs: Application[], counts: Record<string, number> | null): Column[] {
  return BOARD_COLUMNS.map((column) => {
    const own = jobs.filter((job) => boardColumn(job.status) === column.id);
    const count = counts ? sum(counts, (status) => boardColumn(status) === column.id) : own.length;
    return { ...column, jobs: own, count };
  });
}

/** Whose move it is. It decides the colour of a job, next to its label. */
export type Turn = "you" | "hunter" | "employer" | "offer" | "closed" | "failed";

export function turnOf(status: string): Turn {
  if (needsUser(status)) return "you";
  if (status === "failed" || status === "offer") return status;
  return ({ progress: "hunter", employer: "employer", closed: "closed" } as const)[statusGroup(status)];
}

/** The six blazes of a job's trail. */
export const TRAIL = ["Added", "Prepared", "Applied", "Reply", "Interview", "Offer"] as const;

const ON_TRAIL: Record<ColumnId, number> = {
  discovered: 0,
  prepare: 0,
  review: 1,
  applying: 2,
  applied: 2,
  responded: 3,
  offer: 5,
  closed: -1,
};

/** Where on the trail a job stands, or -1 for one that has left it. */
export const trailStep = (status: string): number =>
  status === "interviewing" ? 4 : status === "tailoring" ? 1 : ON_TRAIL[boardColumn(status)];

/** Moves that end an application. */
const CLOSING = new Set(["rejected", "withdrawn", "skipped"]);
export const closes = (status: string): boolean => CLOSING.has(status);
