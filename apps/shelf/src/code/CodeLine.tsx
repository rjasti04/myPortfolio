import { memo } from "react";
import type { Span } from "@/engines/diff/lines.ts";
import { segmentsOf } from "@/engines/diff/segments.ts";
import { createState, tokenizeLine } from "@/engines/diff/tokenize.ts";
import styles from "./code.module.css";

/** A line longer than this keeps one colour: finding its words is no longer worth the wait. */
const LONGEST_COLOURED = 4000;

/** For each line, whether a block comment that began above it is still open. */
export function commentsOver(lines: readonly string[]): boolean[] {
  const state = createState();
  if (!lines.some((line) => line.includes("/*"))) return [];
  return lines.map((line) => {
    const isOver = state.inBlockComment;
    tokenizeLine(line, state);
    return isOver;
  });
}

interface CodeLineProps {
  text: string;
  isInComment?: boolean;
  /** Data and not a program: its only words of the language are true, false and null. */
  isData?: boolean;
  /** Text to read, where an apostrophe does not begin a string. */
  isPlain?: boolean;
  /** The parts that differ from the other side. */
  marks?: Span[];
}

/** One line in its colours. Text only: whatever is pasted is shown as characters. */
export const CodeLine = memo(function CodeLine(props: CodeLineProps) {
  const { text, isInComment = false, isData = false, isPlain = false, marks } = props;
  const isColoured = !isPlain && text.length <= LONGEST_COLOURED;
  if (!isColoured && !marks) return text;
  const state = createState();
  state.inBlockComment = isInComment;
  const syntax = isColoured ? tokenizeLine(text, state) : [];
  const segments = segmentsOf(text, syntax, marks);
  return segments.map(({ text: part, syntax: type, isChanged }, index) => {
    // The key of a member is what the eye looks for, so it keeps the ink's colour.
    const isKey = type === "string" && /^\s*:/.test(segments[index + 1]?.text ?? "");
    const isWord = isData && type === "keyword" && !/^(true|false|null)$/.test(part);
    const colour = type && !isKey && !isWord ? styles[type] : undefined;
    if (isChanged) {
      return (
        <mark key={index} className={colour}>
          {part}
        </mark>
      );
    }
    return colour ? (
      <span key={index} className={colour}>
        {part}
      </span>
    ) : (
      part
    );
  });
});
