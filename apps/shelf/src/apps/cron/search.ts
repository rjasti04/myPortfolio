import { evaluateRegex, replaceMatches, type RegexResult } from "@/engines/regex/regex.ts";

/** What is searched for, where, and what to put in place of each match. */
export interface Question {
  pattern: string;
  flags: string;
  text: string;
  replacement: string;
}

export interface Answer {
  result: RegexResult;
  /** The text with its matches replaced. Null while nothing is typed to replace them with. */
  replaced: string | null;
}

/** What the worker says: first that it has begun, so that waiting for its file is not counted. */
export type Message = "begun" | Answer;

export function search({ pattern, flags, text, replacement }: Question): Answer {
  const result = evaluateRegex(pattern, flags, text);
  return {
    result,
    replaced: result.valid && pattern && replacement ? replaceMatches(pattern, flags, text, replacement) : null,
  };
}
