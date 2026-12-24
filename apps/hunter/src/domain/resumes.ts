/**
 * The user's resumes and the copies made of them, as the old page worded and grouped them
 * (ported from `frontend/js/hunter/hunter-resumes.js`).
 */
import type { ResumeFile } from "@/api/types";

export const NAME_MAX = 120;

/** What the picker offers: a PDF or a Word file. */
export const ACCEPT =
  ".pdf,.docx,.PDF,.DOCX,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/octet-stream";

export function sizeText(bytes: unknown): string {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const nameOf = (document: Pick<ResumeFile, "label" | "filename">): string =>
  document.label || document.filename || "Untitled resume";

/** The job a copy is for, by name. */
export function jobOf(copy: Pick<ResumeFile, "application" | "kind">): string {
  if (copy.application) {
    return [copy.application.title, copy.application.company].filter(Boolean).join(" · ") || "Untitled job";
  }
  return copy.kind === "cover_letter" ? "Cover letter" : "Job removed";
}

export const isBase = (document: Pick<ResumeFile, "kind">): boolean => document.kind === "master_resume";

/** The base resumes that can be tailored from, compared and translated. */
export const usableBases = (items: ResumeFile[]): ResumeFile[] =>
  items.filter((document) => isBase(document) && !document.archived_at);

export interface Grouped {
  bases: { base: ResumeFile; copies: ResumeFile[] }[];
  /** Copies whose base resume is gone. */
  others: ResumeFile[];
}

/** Each copy under the base resume it was made from. */
export function grouped(items: ResumeFile[]): Grouped {
  const bases = items.filter(isBase);
  const ids = new Set(bases.map(({ id }) => id));
  const byBase = new Map<string, ResumeFile[]>();
  const others: ResumeFile[] = [];
  for (const document of items) {
    if (isBase(document)) continue;
    if (document.parent_id && ids.has(document.parent_id)) {
      byBase.set(document.parent_id, [...(byBase.get(document.parent_id) ?? []), document]);
    } else {
      others.push(document);
    }
  }
  return { bases: bases.map((base) => ({ base, copies: byBase.get(base.id) ?? [] })), others };
}

/** What a delete asks first: the draft copies that go with the resume, by their jobs. */
export function deleteQuestionBody(drafts: Pick<ResumeFile, "application" | "kind">[]): string {
  if (!drafts.length) return "It has no draft tailored copies, so only this file is deleted.";
  const jobs = drafts.map(jobOf).join("; ");
  return (
    `${plural(drafts.length, "draft tailored copy is", "draft tailored copies are")} deleted with it: ${jobs}. ` +
    `${drafts.length === 1 ? "Its job goes" : "Their jobs go"} back to the queue, to be tailored again.`
  );
}
