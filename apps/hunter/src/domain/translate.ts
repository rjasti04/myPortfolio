/**
 * The checks of a translation and of a LinkedIn text, in words. They never block: the
 * reader decides. Word for word the old page's, ported from `frontend/js/hunter/hunter-translate.js`.
 */
import type { TranslationCheck, LinkedInCheck } from "@/api/types";

/** The most text that can be pasted. */
export const TEXT_MAX = 20_000;
export const HEADLINE_MAX = 220;
export const ABOUT_MAX = 2600;

/** Scripts that say more in fewer characters, and so have their own length band. */
const DENSE = new Set(["ja", "ko", "zh"]);

/** Characters as a reader counts them: an emoji is one. */
export const chars = (text: unknown): number => Array.from(String(text ?? "")).length;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const quoted = (value: unknown): string => `‘${String(value)}’`;

/** A translation's check as a list of issues in words. Empty when it passed. */
export function translationIssues(check: TranslationCheck | null | undefined, lang = ""): string[] {
  if (!check) return [];
  const issues: string[] = [];
  for (const number of list(check.numbers?.missing)) issues.push(`Number ${number} is missing from the translation`);
  for (const number of list(check.numbers?.extra)) issues.push(`Number ${number} was added in the translation`);
  for (const entity of list(check.entities?.missing)) issues.push(`${quoted(entity)} was changed`);
  const untranslated = list(check.untranslated).length;
  if (untranslated) {
    issues.push(untranslated === 1 ? "1 section was not translated" : `${untranslated} sections were not translated`);
  }
  const ratio = Number(check.length_ratio);
  if (check.passed === false && Number.isFinite(ratio)) {
    // The latin-script band is 0.5 to 2.5. A denser script has its own, so a failure that
    // nothing else explains is put down to length.
    const isOutside = DENSE.has(lang) ? !issues.length : ratio < 0.5 || ratio > 2.5;
    if (isOutside) {
      issues.push(
        ratio < 1
          ? "The translation is much shorter than the original"
          : "The translation is much longer than the original",
      );
    }
  }
  if (check.passed === false && !issues.length) issues.push("The check found a difference from the original");
  return issues;
}

/** A LinkedIn text's check as a list of issues in words. `which`: "headline" or "About section". */
export function linkedinIssues(check: LinkedInCheck | null | undefined, which: string, lang = ""): string[] {
  if (!check) return [];
  const issues: string[] = [];
  for (const number of list(check.numbers?.invented)) issues.push(`Number ${number} is not in your resume`);
  for (const entity of list(check.entities?.invented)) issues.push(`${quoted(entity)} is not in your resume`);
  if (check.length?.truncated) {
    issues.push(
      `The ${which} was too long and was cut to ${Number(check.length.limit).toLocaleString("en-US")} characters`,
    );
  }
  if (check.consistency) issues.push(...translationIssues(check.consistency, lang));
  if (check.passed === false && !issues.length) issues.push(`The ${which} differs from your resume`);
  return issues;
}
