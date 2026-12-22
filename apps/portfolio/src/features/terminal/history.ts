/** What was typed before, for the arrow keys. It is kept from visit to visit, in this browser only. */
import { readStorage, writeStorage } from "@/lib/storage";

const KEY = "rj_terminal_history_v2";
/** Where the first version kept it. */
const OLD_KEY = "rj_terminal_history";
const MAX_LINES = 100;
const MAX_LENGTH = 500;

function read(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(readStorage(key) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((line): line is string => typeof line === "string" && line !== "")
      .map((line) => line.slice(0, MAX_LENGTH))
      .slice(-MAX_LINES);
  } catch {
    return [];
  }
}

let lines = read(KEY);
if (!lines.length) lines = read(OLD_KEY);
/** Where the arrow keys are. One past the end is the line being typed. */
let position = lines.length;

export const pastLines = (): readonly string[] => lines;

export function rememberLine(line: string): void {
  const kept = line.slice(0, MAX_LENGTH);
  if (kept !== lines.at(-1)) {
    lines = [...lines, kept].slice(-MAX_LINES);
    writeStorage(KEY, JSON.stringify(lines));
  }
  leaveHistory();
}

/** Null when there is none. */
export function olderLine(): string | null {
  position = Math.max(0, position - 1);
  return lines[position] ?? null;
}

/** Empty after the newest. */
export function newerLine(): string {
  position = Math.min(lines.length, position + 1);
  return lines[position] ?? "";
}

export function leaveHistory(): void {
  position = lines.length;
}
