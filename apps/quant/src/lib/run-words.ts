import type { BacktestSummary, Verdict } from "@/api/types";

export type RunKind = "single" | "walk_forward" | "combined";

/** Plain names for the server's test kinds. */
export const RUN_KIND_LABELS: Record<RunKind, string> = {
  single: "Full test",
  walk_forward: "Walk-forward test",
  combined: "Combined test",
};

export function runKind(run: Pick<BacktestSummary, "mode" | "matches_version">): RunKind {
  if (run.mode === "combined" || run.matches_version === false) return "combined";
  return run.mode === "walk_forward" ? "walk_forward" : "single";
}

/** Status of a job or a test. */
export const STATUS_WORDS: Record<string, string> = {
  queued: "Waiting",
  running: "Running",
  succeeded: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Status of the nearby-settings check that follows a full test. */
export const NEARBY_WORDS: Record<string, string> = {
  pending: "Waiting",
  in_progress: "Running",
  done: "Done",
  failed: "Failed",
  none: "Not run",
};

/** What each verdict means, next to its one-word badge. */
export const VERDICT_MEANING: Record<Verdict, string> = {
  validated: "Every check passed.",
  unvalidated: "One check failed, so the evidence is not strong enough yet.",
  rejected: "Two or more checks failed, or its best settings look like luck.",
};
