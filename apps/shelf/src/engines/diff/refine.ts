/**
 * Finds what changed inside a changed line, with the same algorithm as the file, run on
 * words. Two lines that are very long, or share next to nothing, are left as whole
 * lines: marking them up would cost more than it tells.
 */

import { diffSequences, MAX_REFINE_LENGTH, type Change, type Span } from "./lines.ts";

interface Token {
  text: string;
  start: number;
  end: number;
}

/**
 * Fraction of tokens the two lines must share before a character-level
 * highlight is an improvement rather than noise.
 */
export const MIN_SIMILARITY = 0.25;

/**
 * Split a line into the units a reader thinks in: identifiers and numbers as
 * whole words, runs of whitespace as one token, and every other character on
 * its own so a changed bracket or comma is pinpointed rather than swallowed
 * into the word beside it.
 */
export function tokenizeForRefine(line: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < line.length) {
    const start = index;
    const character = line[index]!;

    if (/\s/.test(character)) {
      while (index < line.length && /\s/.test(line[index]!)) index++;
    } else if (/[A-Za-z0-9_$]/.test(character)) {
      while (index < line.length && /[A-Za-z0-9_$]/.test(line[index]!)) index++;
    } else {
      index++;
    }

    tokens.push({ text: line.slice(start, index), start, end: index });
  }
  return tokens;
}

/** Prose is marked on much less in common, for a reader wants to see which words moved. */
const MIN_SIMILARITY_OF_PROSE = 0.1;
/** A paragraph is often one line. */
const MAX_PARAGRAPH = 20_000;

/** The same for text to read: a word is one in any language, with its apostrophes and hyphens. */
export function wordsOf(line: string): Token[] {
  return [...line.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*|\s+|./gsu)].map(({ 0: text, index }) => ({
    text,
    start: index,
    end: index + text.length,
  }));
}

/** Collapse neighbouring ranges of the same kind so the DOM gets fewer spans. */
function mergeSpans(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of spans) {
    if (span.end <= span.start) continue;
    const last = merged[merged.length - 1];
    if (last && last.changed === span.changed && last.end === span.start) {
      last.end = span.end;
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

/** What all the pairs of a comparison may cost together: a fraction of a second. */
const MAX_REFINE_WORK = 20_000_000;

interface RefineOptions {
  byWord?: boolean;
  /** Taken from by every pair that is given the same one. */
  budget?: { left: number };
}

/**
 * Character ranges to highlight within one changed line pair.
 */
export function refineLinePair(
  leftLine: string,
  rightLine: string,
  { byWord = false, budget }: RefineOptions = {},
): { left: Span[]; right: Span[] } | null {
  if (leftLine === rightLine) return null;
  const longest = byWord ? MAX_PARAGRAPH : MAX_REFINE_LENGTH;
  if (leftLine.length > longest || rightLine.length > longest) return null;
  if (leftLine.length === 0 || rightLine.length === 0) return null;

  const split = byWord ? wordsOf : tokenizeForRefine;
  const leftTokens = split(leftLine);
  const rightTokens = split(rightLine);

  if (budget) budget.left -= leftTokens.length + rightTokens.length;
  const { ops } = diffSequences(
    leftTokens.map((token) => token.text),
    rightTokens.map((token) => token.text),
    budget && {
      onWork: (work) => {
        budget.left -= work;
      },
    },
  );

  // Similarity counts only tokens with substance. Two lines that share nothing
  // but the spaces between their words are not similar, and letting whitespace
  // vote was enough on its own to push unrelated lines over the threshold.
  const substantial = (text: string) => text.trim() !== "";
  let shared = 0;
  for (const op of ops) {
    if (op.type !== "equal") continue;
    for (let i = op.aStart; i < op.aEnd; i++) {
      if (substantial(leftTokens[i]!.text)) shared++;
    }
  }
  const total =
    leftTokens.filter((token) => substantial(token.text)).length +
    rightTokens.filter((token) => substantial(token.text)).length;
  const similarity = total === 0 ? 0 : (2 * shared) / total;
  if (similarity < (byWord ? MIN_SIMILARITY_OF_PROSE : MIN_SIMILARITY)) return null;

  const left: Span[] = [];
  const right: Span[] = [];
  for (const op of ops) {
    const changed = op.type !== "equal";
    if (op.aEnd > op.aStart) {
      left.push({
        start: leftTokens[op.aStart]!.start,
        end: leftTokens[op.aEnd - 1]!.end,
        changed,
      });
    }
    if (op.bEnd > op.bStart) {
      right.push({
        start: rightTokens[op.bStart]!.start,
        end: rightTokens[op.bEnd - 1]!.end,
        changed,
      });
    }
  }

  return { left: mergeSpans(left), right: mergeSpans(right) };
}

/**
 * Attach refinement to every `replace` change in place.
 *
 * Lines are paired by position within the change. A replace of three lines by
 * five refines the first three pairs and leaves the remaining two as plain
 * insertions, which is what the renderer draws them as anyway. Once the budget is spent,
 * the pairs after it stay whole lines: each can take a while, and there can be thousands.
 */
export function refineChanges(changes: Change[], { byWord }: { byWord?: boolean } = {}): Change[] {
  const budget = { left: MAX_REFINE_WORK };
  for (const change of changes) {
    if (change.type !== "replace") continue;
    const pairs = Math.min(change.leftLines.length, change.rightLines.length);
    const refine: NonNullable<Change["refine"]> = [];
    for (let i = 0; i < pairs; i++) {
      refine.push(
        budget.left > 0 ? refineLinePair(change.leftLines[i]!, change.rightLines[i]!, { byWord, budget }) : null,
      );
    }
    change.refine = refine;
  }
  return changes;
}
