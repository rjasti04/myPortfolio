import { trackEvent } from "@/lib/track";
import { commandNames, Failure, findCommand } from "./commands";
import { rememberLine } from "./history";
import { print } from "./log";

export async function runLine(line: string): Promise<void> {
  const typed = line.trim();
  if (!typed) return;
  rememberLine(typed);
  const [word = "", ...args] = typed.split(/\s+/);
  const name = word.toLowerCase();
  const command = findCommand(name);
  // Which command, never what else was typed: `echo` takes any text at all.
  trackEvent("terminal_command", {
    command: command ? name : "__unknown__",
    argc: args.length,
    ok: Boolean(command),
  });
  if (!command) {
    print(typed, <Failure>bash: {name}: command not found. Type 'help' for available commands.</Failure>);
    return;
  }
  try {
    print(typed, await command.run(args));
  } catch (error) {
    console.warn(`terminal: ${name} failed`, error);
    print(typed, <Failure>{name}: command failed.</Failure>);
  }
}

function sharedStart(words: string[]): string {
  let start = words[0] ?? "";
  while (!words.every((word) => word.startsWith(start))) start = start.slice(0, -1);
  return start;
}

/**
 * What Tab makes of a line. The last word becomes the one that begins with it.
 * Several can: then it becomes what they share, and `matches` has them all.
 */
export function completeLine(line: string): { line: string; matches: string[] } {
  const words = line.trim().split(/\s+/);
  const partial = /\s$/.test(line) ? "" : (words.pop() ?? "");
  const [first] = words;
  const matches = first
    ? (findCommand(first)?.complete?.(partial) ?? [])
    : commandNames().filter((name) => name.startsWith(partial.toLowerCase()));
  const completed = matches.length === 1 ? `${matches[0]} ` : sharedStart(matches);
  if (completed.length <= partial.length) return { line, matches };
  return { line: [...words, completed].join(" "), matches };
}
