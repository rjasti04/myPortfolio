import type { Application } from "@/api/types";
import { statusRank, titleOf } from "./jobs";
import { sourceLabel } from "./labels";

export type SortKey = "status" | "role" | "company" | "source" | "changed" | "fit";
export interface Sort {
  by: SortKey;
  isDown: boolean;
}

/** What needs the user comes first, as the server's newest first within a status. */
export const DEFAULT_SORT: Sort = { by: "status", isDown: false };

/** The choices where there are no column heads to press. */
export const SORTS: [text: string, sort: Sort][] = [
  ["What needs you first", DEFAULT_SORT],
  ["Newest change first", { by: "changed", isDown: true }],
  ["Oldest change first", { by: "changed", isDown: false }],
  ["Best fit first", { by: "fit", isDown: true }],
  ["Role, A to Z", { by: "role", isDown: false }],
  ["Company, A to Z", { by: "company", isDown: false }],
];

/** The way a column is sorted when it is first pressed. */
export const firstWay = (by: SortKey): Sort => ({ by, isDown: by === "changed" || by === "fit" });

type Key = string | number | null;

const KEYS: Record<SortKey, (job: Application) => Key> = {
  status: (job) => statusRank(job.status),
  role: (job) => titleOf(job),
  company: (job) => job.company?.trim() || null,
  source: (job) => sourceLabel(job) || null,
  changed: (job) => {
    const time = Date.parse(job.status_changed_at ?? job.submitted_at ?? "");
    return Number.isNaN(time) ? null : time;
  },
  fit: (job) => job.fit_score,
};

/** Sorted anew. A job without the value comes last either way. */
export function sortJobs(jobs: Application[], { by, isDown }: Sort): Application[] {
  const way = isDown ? -1 : 1;
  return jobs
    .map((job) => ({ job, key: KEYS[by](job) }))
    .sort(({ key: a }, { key: b }) => {
      if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
      const order = typeof a === "string" ? a.localeCompare(String(b), undefined, { numeric: true }) : a - Number(b);
      return order * way;
    })
    .map(({ job }) => job);
}
