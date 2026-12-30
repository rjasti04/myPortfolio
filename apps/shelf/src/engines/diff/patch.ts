/**
 * Writes, reads and applies unified patches. A patch is read into the same hunks a
 * comparison gives, so the page draws both without knowing which it has, and a patch
 * written from a comparison must apply back to the text it came from: the tests hold
 * the three to that. What cannot be read is reported with its line, never thrown.
 */

import { splitLines, type Change, type DiffResult, type Hunk } from "./lines.ts";

export interface PatchError {
  line: number;
  column: number;
  message: string;
  excerpt?: string;
}

export interface PatchFile {
  oldPath: string | null;
  newPath: string | null;
  hunks: Hunk[];
  oldNoEol: boolean;
  newNoEol: boolean;
}

type Failure = { ok: false; error: PatchError };
export type ParsedPatch = { ok: true; files: PatchFile[] } | Failure;

/** Git's marker for a final line with no terminating newline. */
const NO_EOL = "\\ No newline at end of file";

const HUNK_HEADER = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@+(.*)$/;

function fail(line: number, column: number, message: string, source: string[]): Failure {
  return {
    ok: false,
    error: { line, column, message, excerpt: excerptAt(source, line, column) },
  };
}

/**
 * One line of context with a caret under the offending column, for the UI to
 * show verbatim.
 */
function excerptAt(lines: string[], line: number, column: number): string {
  const text = lines[line - 1] ?? "";
  return `${text}\n${" ".repeat(Math.max(0, column - 1))}^`;
}

/**
 * Render a hunk header the way git does: a count of exactly 1 is written bare,
 * and a count of 0 anchors on the line *before* the change rather than on a
 * line that does not exist.
 */
function formatRange(start: number, count: number): string {
  if (count === 0) return `${start},0`;
  if (count === 1) return `${start + 1}`;
  return `${start + 1},${count}`;
}

/**
 * Serialise a diff result as a standard unified patch.
 */
export function writePatch(
  result: Pick<DiffResult, "hunks" | "left" | "right">,
  options: { leftLabel?: string; rightLabel?: string } = {},
): string {
  const leftLabel = options.leftLabel ?? "a/original";
  const rightLabel = options.rightLabel ?? "b/changed";

  if (result.hunks.length === 0) return "";

  const out = [`--- ${leftLabel}`, `+++ ${rightLabel}`];
  const lastLeft = result.left.lines.length - 1;
  const lastRight = result.right.lines.length - 1;

  for (const hunk of result.hunks) {
    out.push(`@@ -${formatRange(hunk.leftStart, hunk.leftCount)} +${formatRange(hunk.rightStart, hunk.rightCount)} @@`);

    for (const change of hunk.changes) {
      if (change.type === "equal") {
        change.leftLines.forEach((line, index) => {
          out.push(` ${line}`);
          const isLast = change.leftStart + index === lastLeft && change.rightStart + index === lastRight;
          if (isLast && (result.left.noEol || result.right.noEol)) out.push(NO_EOL);
        });
        continue;
      }
      change.leftLines.forEach((line, index) => {
        out.push(`-${line}`);
        if (change.leftStart + index === lastLeft && result.left.noEol) out.push(NO_EOL);
      });
      change.rightLines.forEach((line, index) => {
        out.push(`+${line}`);
        if (change.rightStart + index === lastRight && result.right.noEol) out.push(NO_EOL);
      });
    }
  }

  return `${out.join("\n")}\n`;
}

/** Fold delete/insert neighbours into `replace`, matching the engine's output. */
function pairRuns(raw: Change[]): Change[] {
  const changes: Change[] = [];
  for (let i = 0; i < raw.length; i++) {
    const current = raw[i]!;
    const next = raw[i + 1];
    if (current.type === "delete" && next && next.type === "insert") {
      changes.push({
        type: "replace",
        leftStart: current.leftStart,
        leftLines: current.leftLines,
        rightStart: next.rightStart,
        rightLines: next.rightLines,
      });
      i++;
      continue;
    }
    changes.push(current);
  }
  return changes;
}

/**
 * Parse unified patch text.
 *
 * Accepts a full `git diff` (several files, `diff --git` preambles and index
 * lines included) and a bare paste of hunks with no file headers at all, which
 * is what people actually copy out of a code review.
 */
export function parsePatch(text: string): ParsedPatch {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length === 0) {
    return { ok: false, error: { line: 1, column: 1, message: "Patch is empty", excerpt: "" } };
  }

  const files: PatchFile[] = [];
  let file: PatchFile | null = null;
  let hunk: Hunk | null = null;
  let raw: Change[] = [];
  let leftCursor = 0;
  let rightCursor = 0;

  const startFile = (oldPath: string | null, newPath: string | null): PatchFile => {
    const started = { oldPath, newPath, hunks: [], oldNoEol: false, newNoEol: false };
    files.push(started);
    return started;
  };

  const closeHunk = (index: number): Failure | null => {
    if (!hunk || !file) return null;
    const seenLeft = leftCursor - hunk.leftStart;
    const seenRight = rightCursor - hunk.rightStart;
    if (seenLeft !== hunk.leftCount || seenRight !== hunk.rightCount) {
      return fail(
        index,
        1,
        `Hunk claims ${hunk.leftCount} line(s) before and ${hunk.rightCount} after, but carries ${seenLeft} and ${seenRight}`,
        lines,
      );
    }
    hunk.changes = pairRuns(raw);
    file.hunks.push(hunk);
    hunk = null;
    raw = [];
    return null;
  };

  /** The hunk still misses lines its header promised, so what comes next is one of them. */
  const isOpen = () =>
    hunk !== null && (leftCursor - hunk.leftStart < hunk.leftCount || rightCursor - hunk.rightStart < hunk.rightCount);

  const push = (type: "insert" | "delete" | "equal", line: string) => {
    const last = raw[raw.length - 1];
    if (last && last.type === type) {
      if (type === "insert") last.rightLines.push(line);
      else if (type === "delete") last.leftLines.push(line);
      else {
        last.leftLines.push(line);
        last.rightLines.push(line);
      }
      return;
    }
    if (type === "insert") {
      raw.push({ type, leftStart: leftCursor, leftLines: [], rightStart: rightCursor, rightLines: [line] });
    } else if (type === "delete") {
      raw.push({ type, leftStart: leftCursor, leftLines: [line], rightStart: rightCursor, rightLines: [] });
    } else {
      raw.push({ type, leftStart: leftCursor, leftLines: [line], rightStart: rightCursor, rightLines: [line] });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNumber = i + 1;

    if (line.startsWith("diff --git ") || line.startsWith("index ")) {
      const closed = closeHunk(lineNumber);
      if (closed) return closed;
      continue;
    }

    // `git format-patch` signs off with "-- " and its version. After a whole hunk that is the end.
    if (line === "-- " && hunk && !isOpen()) {
      const closed = closeHunk(lineNumber);
      if (closed) return closed;
      continue;
    }

    // A removed line that begins with "-- ", as an SQL comment does, reads "--- " in a hunk.
    if (line.startsWith("--- ") && !isOpen()) {
      const closed = closeHunk(lineNumber);
      if (closed) return closed;
      file = startFile(line.slice(4).trim(), null);
      continue;
    }

    if (line.startsWith("+++ ") && !isOpen()) {
      file ??= startFile(null, null);
      file.newPath = line.slice(4).trim();
      continue;
    }

    const header = HUNK_HEADER.exec(line);
    if (header) {
      const closed = closeHunk(lineNumber);
      if (closed) return closed;
      file ??= startFile("a", "b");

      const leftCount = header[2] === undefined ? 1 : Number(header[2]);
      const rightCount = header[4] === undefined ? 1 : Number(header[4]);
      const leftDeclared = Number(header[1]);
      const rightDeclared = Number(header[3]);
      // A count of 0 anchors on the preceding line, so it is already the
      // 0-based index; anything else is 1-based and steps back by one.
      hunk = {
        leftStart: leftCount === 0 ? leftDeclared : leftDeclared - 1,
        leftCount,
        rightStart: rightCount === 0 ? rightDeclared : rightDeclared - 1,
        rightCount,
        header: header[5]!.trim(),
        changes: [],
      };
      if (hunk.leftStart < 0 || hunk.rightStart < 0) {
        return fail(lineNumber, 4, "Hunk header line numbers must be positive", lines);
      }
      raw = [];
      leftCursor = hunk.leftStart;
      rightCursor = hunk.rightStart;
      continue;
    }

    if (line.startsWith("@@")) {
      return fail(lineNumber, 1, "Malformed hunk header — expected @@ -old,count +new,count @@", lines);
    }

    if (!hunk || !file) {
      // Preamble, commit message, "new file mode", trailing junk: ignored
      // outside a hunk, which is what makes an email-pasted patch work.
      continue;
    }

    if (line === NO_EOL || line.startsWith("\\ No newline")) {
      const last = raw[raw.length - 1];
      if (last?.type === "insert") file.newNoEol = true;
      else if (last?.type === "delete") file.oldNoEol = true;
      else {
        file.oldNoEol = true;
        file.newNoEol = true;
      }
      continue;
    }

    const marker = line[0];
    const content = line.slice(1);
    if (marker === "+") {
      push("insert", content);
      rightCursor++;
    } else if (marker === "-") {
      push("delete", content);
      leftCursor++;
    } else if (marker === " " || line === "") {
      // A genuinely empty line in the body is a context line whose single
      // leading space some mailers strip. Treating it as context is what most
      // patches in the wild need.
      push("equal", marker === " " ? content : "");
      leftCursor++;
      rightCursor++;
    } else {
      return fail(lineNumber, 1, `Unexpected "${marker}" in hunk body — expected " ", "+", "-" or "\\"`, lines);
    }
  }

  const closed = closeHunk(lines.length);
  if (closed) return closed;

  if (files.length === 0 || files.every((entry) => entry.hunks.length === 0)) {
    return fail(1, 1, "No hunks found — expected at least one @@ header", lines);
  }

  return { ok: true, files };
}

/** Apply a parsed or textual patch to a text. The first file with hunks is the one applied. */
export function applyPatch(sourceText: string, patch: string | ParsedPatch): { ok: true; text: string } | Failure {
  const parsed = typeof patch === "string" ? parsePatch(patch) : patch;
  if (!parsed.ok) return parsed;

  const source = splitLines(sourceText);
  const file = parsed.files.find((entry) => entry.hunks.length > 0);
  if (!file) return { ok: true, text: sourceText };
  const out: string[] = [];
  // One by one: a spread of a very long list is more than a call can take.
  const add = (lines: readonly string[]) => {
    for (const line of lines) out.push(line);
  };
  let cursor = 0;

  for (const hunk of file.hunks) {
    if (hunk.leftStart < cursor) {
      return { ok: false, error: { line: 0, column: 0, message: "Hunks are out of order" } };
    }
    add(source.lines.slice(cursor, hunk.leftStart));
    cursor = hunk.leftStart;

    for (const change of hunk.changes) {
      if (change.type === "insert") {
        add(change.rightLines);
        continue;
      }
      const actual = source.lines.slice(cursor, cursor + change.leftLines.length);
      if (actual.join("\n") !== change.leftLines.join("\n")) {
        return {
          ok: false,
          error: {
            line: cursor + 1,
            column: 1,
            message: `Context does not match at line ${cursor + 1}`,
          },
        };
      }
      cursor += change.leftLines.length;
      if (change.type === "equal") add(change.leftLines);
      else if (change.type === "replace") add(change.rightLines);
    }
  }

  // When the patch never reaches the final line, the tail is copied verbatim
  // and the result's terminator is the *source's*, not the patch's — a unified
  // diff has nowhere to record a no-newline marker for a line it does not
  // include. That is safe here because a pair whose terminators disagree always
  // makes the final line unequal, so the patch is guaranteed to cover it.
  const tailCopied = cursor < source.lines.length;
  add(source.lines.slice(cursor));
  if (out.length === 0) return { ok: true, text: "" };
  const noEol = tailCopied ? source.noEol : file.newNoEol;
  return { ok: true, text: out.join("\n") + (noEol ? "" : "\n") };
}

/** The first file of a patch that changes any lines, in the shape the page draws. */
export function patchToView(parsed: ParsedPatch | null): DiffResult & { files: PatchFile[] } {
  const empty: DiffResult & { files: PatchFile[] } = {
    hunks: [],
    changes: [],
    algorithm: "patch",
    identical: true,
    stats: { additions: 0, deletions: 0, modifications: 0 },
    left: { lines: [], noEol: false },
    right: { lines: [], noEol: false },
    files: [],
  };
  // A caller that skipped the `ok` check gets an empty view rather than a
  // crash — this is reached from a paste handler on every keystroke.
  if (!parsed?.ok || !parsed.files.length) return empty;

  const file = parsed.files.find((entry) => entry.hunks.length > 0) ?? parsed.files[0]!;
  return { ...viewOfFile(file), files: parsed.files };
}

/**
 * One file of a patch in the shape a comparison has. Only its hunks are known, for a patch
 * says nothing of the lines between them, so what is drawn is the patch and not the file.
 */
export function viewOfFile(file: PatchFile): DiffResult {
  let additions = 0;
  let deletions = 0;
  let modifications = 0;

  for (const hunk of file.hunks) {
    for (const change of hunk.changes) {
      if (change.type === "insert") additions += change.rightLines.length;
      else if (change.type === "delete") deletions += change.leftLines.length;
      else if (change.type === "replace") {
        modifications += Math.min(change.leftLines.length, change.rightLines.length);
        additions += Math.max(0, change.rightLines.length - change.leftLines.length);
        deletions += Math.max(0, change.leftLines.length - change.rightLines.length);
      }
    }
  }

  return {
    hunks: file.hunks,
    changes: file.hunks.flatMap((hunk) => hunk.changes),
    algorithm: "patch",
    identical: file.hunks.length === 0,
    stats: { additions, deletions, modifications },
    left: { lines: [], noEol: file.oldNoEol },
    right: { lines: [], noEol: file.newNoEol },
  };
}
