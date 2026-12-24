/**
 * Resume experiments in words: a rate with its 95% range, a p-value, the verdict. Word for
 * word the old page's, ported from `frontend/js/hunter/hunter-experiments.js`.
 */
import type { Experiment, ResumeFile, Variant } from "@/api/types";

export const NAME_MAX = 80;
export const MIN_LOW = 10;
export const MIN_HIGH = 200;
export const MIN_DEFAULT = 20;

const pct = (value: unknown): string => `${Math.round(Number(value) * 100)}%`;
const isMissing = (value: unknown): boolean => value === null || value === undefined;

/** "12% (5-24%)", or "—" while nothing was sent. */
export function rateWithInterval(variant: Partial<Variant> | null | undefined): string {
  if (!Number(variant?.submitted) || isMissing(variant?.response_rate)) return "—";
  const rate = pct(variant?.response_rate);
  if (isMissing(variant?.ci_low) || isMissing(variant?.ci_high)) return rate;
  return `${rate} (${Math.round(Number(variant?.ci_low) * 100)}-${pct(variant?.ci_high)})`;
}

/** "p = 0.02", "p < 0.001", or "" without one. */
export function pText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  const p = Number(value);
  if (!Number.isFinite(p)) return "";
  if (p < 0.001) return "p < 0.001";
  return `p = ${Number(p.toPrecision(2))}`;
}

type Named = Pick<ResumeFile, "id" | "label" | "filename">;

/** A resume of the experiment by its name. A variant has it, else the resume itself. */
export function variantName(experiment: Pick<Experiment, "variants">, documentId: string, masters: Named[]): string {
  const variant = experiment.variants.find((row) => row.document_id === documentId);
  if (variant?.label) return variant.label;
  const document = masters.find((row) => row.id === documentId);
  return document?.label || document?.filename || "This resume";
}

/** The verdict in words. */
export function verdictText(experiment: Experiment, masters: Named[] = []): string {
  if (experiment.verdict === "leader" && experiment.leader_document_id) {
    const p = pText(experiment.p_value);
    return `${variantName(experiment, experiment.leader_document_id, masters)} is ahead${p ? ` (${p})` : ""}.`;
  }
  if (experiment.verdict === "no_clear_winner") return "No clear winner yet.";
  return `Still collecting: each resume needs ${Number(experiment.min_per_variant) || MIN_DEFAULT} sent.`;
}

/** The resume that leads, by name, where one does. */
export const leaderOf = (experiment: Experiment, masters: Named[]): string | null =>
  experiment.verdict === "leader" && experiment.leader_document_id
    ? variantName(experiment, experiment.leader_document_id, masters)
    : null;
