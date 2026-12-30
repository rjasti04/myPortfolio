import type { DiffResult } from "@/engines/diff/lines.ts";
import { headlineOf, type Kind } from "@/engines/diff/view.ts";
import type { Texts } from "./state.ts";

export const KIND_NAMES: Record<Kind, string> = { reworked: "Reworked", new: "New", gone: "Gone", same: "Same" };

export function headline({ left, right }: Texts, result: DiffResult, isEditing: boolean): string {
  if (!left.text && !right.text) return "Paste two texts to compare";
  if (isEditing && !(left.text && right.text)) return `Now the ${left.text ? "changed" : "original"} text`;
  if (!result.identical) return headlineOf(result.stats);
  return left.text === right.text ? "The two are the same" : "The same, apart from what is ignored";
}

const usesWindowsEnds = (lines: readonly string[]) => lines.length > 0 && lines.every((line) => line.endsWith("\r"));

/** What the lines on show do not tell by themselves. */
export function notesOn({ algorithm, left, right }: DiffResult): string[] {
  const notes: string[] = [];
  if (algorithm === "histogram") {
    notes.push("Large edit, so this is a histogram diff. The result is good, but not guaranteed minimal.");
  }
  if (!left.lines.length || !right.lines.length) return notes;
  if (usesWindowsEnds(left.lines.slice(0, -1)) !== usesWindowsEnds(right.lines.slice(0, -1))) {
    notes.push("The two end their lines differently (Windows and Unix). Ignore spaces at line ends to see past that.");
  }
  if (left.noEol !== right.noEol) {
    notes.push(`Only ${left.noEol ? "the original" : "the changed text"} has no line break at its end.`);
  }
  return notes;
}
