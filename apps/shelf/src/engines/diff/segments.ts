/** One line cut into pieces that look the same throughout: by syntax, and by what differs from the other side. */

import type { Span } from "./lines.ts";
import type { SyntaxSpan, SyntaxType } from "./tokenize.ts";

export interface Segment {
  text: string;
  syntax: SyntaxType | null;
  isChanged: boolean;
}

/** Both lists are in order and do not overlap, so one pass over their ends is enough. */
export function segmentsOf(line: string, syntax: readonly SyntaxSpan[], marks: readonly Span[] = []): Segment[] {
  const ends = new Set([0, line.length]);
  for (const { start, end } of [...syntax, ...marks]) ends.add(start).add(end);
  const cuts = [...ends].filter((at) => at <= line.length).sort((a, b) => a - b);

  const segments: Segment[] = [];
  let s = 0;
  let m = 0;
  for (let i = 1; i < cuts.length; i += 1) {
    const [from, to] = [cuts[i - 1]!, cuts[i]!];
    while (s < syntax.length && syntax[s]!.end <= from) s += 1;
    while (m < marks.length && marks[m]!.end <= from) m += 1;
    const token = syntax[s];
    const mark = marks[m];
    segments.push({
      text: line.slice(from, to),
      syntax: token && token.start <= from ? token.type : null,
      isChanged: mark !== undefined && mark.start <= from && mark.changed,
    });
  }
  return segments;
}
