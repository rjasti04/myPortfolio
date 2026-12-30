/** Says what a repair did, with a line for each kind of change rather than for each change. */

import type { Repair } from "./parser.ts";

const MANY: Record<string, (n: number) => string> = {
  comment: (n) => `Removed ${n} comments`,
  escape: (n) => `Corrected ${n} escapes`,
  "single-quoted": (n) => `Converted ${n} single-quoted strings to double quotes`,
  "smart-quote": (n) => `Replaced curly quotes around ${n} strings`,
  "unescaped-newline": (n) => `Escaped ${n} raw newlines inside strings`,
  "control-char": (n) => `Escaped ${n} raw control characters inside strings`,
  "number-format": (n) => `Rewrote ${n} numbers the way JSON writes them`,
  "python-literal": (n) => `Converted ${n} Python words`,
  "non-finite": (n) => `Replaced ${n} values that JSON cannot represent with null`,
  "unquoted-key": (n) => `Quoted ${n} bare keys`,
  "trailing-comma": (n) => `Removed ${n} trailing commas`,
  "missing-comma": (n) => `Inserted ${n} missing commas`,
};

export interface RepairGroup {
  /** Where the first one is. */
  line: number;
  column: number;
  says: string;
  /** Something in the document is gone. */
  lossy: boolean;
}

export function groupRepairs(repairs: readonly Repair[]): RepairGroup[] {
  const groups = new Map<string, Repair[]>();
  for (const repair of repairs) {
    const group = groups.get(repair.rule);
    if (group) group.push(repair);
    else groups.set(repair.rule, [repair]);
  }
  return [...groups].map(([rule, group]) => {
    const { line, column, detail } = group[0]!;
    const says = group.length > 1 && MANY[rule] ? MANY[rule](group.length) : detail;
    return { line, column, says, lossy: group.some((repair) => repair.lossy) };
  });
}
