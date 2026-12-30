/**
 * Compares two documents by what they say, not by how they are written: both are printed
 * the same way first, with their keys in order unless that is switched off.
 */

import { diffLines, type DiffResult, type Hunk, type Stats } from "../diff/lines.ts";
import { parseJson, type JsonError } from "./parser.ts";
import { sortKeys, type Json } from "./value.ts";

export type Comparison =
  | { ok: false; leftError: JsonError | null; rightError: JsonError | null }
  | {
      ok: true;
      leftError: null;
      rightError: null;
      identical: boolean;
      leftCanonical: string;
      rightCanonical: string;
      result: DiffResult;
      stats: Stats;
    };

export interface CompareOptions {
  indent?: number;
  ignoreKeyOrder?: boolean;
  context?: number;
}

export interface CompareRow {
  type: "hunk" | "equal" | "delete" | "insert";
  left?: number | null;
  right?: number | null;
  text: string;
}

/**
 * Canonical text for a parsed value: keys sorted at every depth, one fixed
 * indent, so two documents that mean the same thing print the same way.
 *
 * Array order is preserved - it is meaningful in JSON, and sorting it would
 * make the comparison lie about a real difference.
 */
export function canonicalise(value: Json, indent = 2): string {
  return JSON.stringify(sortKeys(value), null, indent);
}

/**
 * Compare two JSON documents.
 *
 * With `ignoreKeyOrder` on (the default) both sides are canonicalised first,
 * so key order stops being a difference. With it off the two sides are still
 * pretty-printed to the same indent - comparing raw text would report every
 * whitespace choice as a change and drown the real ones.
 *
 * A document that does not parse is reported, not thrown: pasting something
 * half-copied is the normal way to arrive here.
 */
export function compareDocuments(leftText: string, rightText: string, options: CompareOptions = {}): Comparison {
  const left = parseJson(leftText);
  const right = parseJson(rightText);

  if (!left.ok || !right.ok) {
    return {
      ok: false,
      leftError: left.ok ? null : left.error,
      rightError: right.ok ? null : right.error,
    };
  }

  return compareValues(left.value, right.value, options);
}

/** The same for two documents that have been read. */
export function compareValues(
  left: Json,
  right: Json,
  { indent = 2, ignoreKeyOrder = true, context = 3 }: CompareOptions = {},
): Extract<Comparison, { ok: true }> {
  const render = (value: Json) => (ignoreKeyOrder ? canonicalise(value, indent) : JSON.stringify(value, null, indent));
  const leftCanonical = render(left);
  const rightCanonical = render(right);
  const result = diffLines(leftCanonical, rightCanonical, { context });
  return {
    ok: true,
    leftError: null,
    rightError: null,
    identical: result.identical,
    leftCanonical,
    rightCanonical,
    result,
    stats: result.stats,
  };
}

/**
 * The comparison as flat rows, ready to paint.
 *
 * Only the hunks are walked, so an unchanged run between two differences costs
 * its context lines and nothing more - the same reason `/diff` builds hunks
 * rather than rendering every line of both documents.
 */
export function compareRows(result: DiffResult, { maxRows = 4000 } = {}): CompareRow[] {
  const rows: CompareRow[] = [];

  // The cap is checked per LINE, not per change: a single `replace` can carry
  // hundreds of lines, so a check that only ran between changes would let one
  // of them blow straight through the limit it exists to enforce.
  for (const hunk of result.hunks) {
    if (rows.length >= maxRows) return rows;
    rows.push({ type: "hunk", text: hunkHeader(hunk) });

    for (const change of hunk.changes) {
      const equal = change.type === "equal";

      for (const [i, line] of change.leftLines.entries()) {
        if (rows.length >= maxRows) return rows;
        rows.push({
          type: equal ? "equal" : "delete",
          left: change.leftStart + i + 1,
          right: equal ? change.rightStart + i + 1 : null,
          text: line,
        });
      }

      // An `equal` run is one row per line, already emitted above - its right
      // side is the same text at a different number.
      if (equal) continue;

      for (const [i, line] of change.rightLines.entries()) {
        if (rows.length >= maxRows) return rows;
        rows.push({ type: "insert", left: null, right: change.rightStart + i + 1, text: line });
      }
    }
  }

  return rows;
}

function hunkHeader(hunk: Hunk): string {
  return `@@ -${hunk.leftStart + 1},${hunk.leftCount} +${hunk.rightStart + 1},${hunk.rightCount} @@`;
}
