// The replaced page's tests (frontend/tests/diff-engine.test.js, until 2026-12-30), then what this one adds.
import {
  buildHunks,
  diffLines,
  diffSequences,
  lineKey,
  splitLines,
  type DiffOptions,
  type DiffResult,
} from "@/engines/diff/lines.ts";

/** Flatten a diff back into the two documents it claims to describe. */
function reconstruct(result: DiffResult) {
  const left: string[] = [];
  const right: string[] = [];
  for (const change of result.changes) {
    left.push(...change.leftLines);
    right.push(...change.rightLines);
  }
  return { left, right };
}

/**
 * The invariant every diff must satisfy: walking the changes in order and
 * concatenating each side reproduces the inputs exactly. A diff that loses,
 * duplicates or reorders a line fails here regardless of how it renders.
 */
function assertLossless(a: string, b: string, options?: DiffOptions) {
  const result = diffLines(a, b, options);
  const { left, right } = reconstruct(result);
  expect(left, "left side must reconstruct").toEqual(splitLines(a).lines);
  expect(right, "right side must reconstruct").toEqual(splitLines(b).lines);
  return result;
}

test("splitLines: terminators, emptiness and the missing final newline", () => {
  expect(splitLines("")).toEqual({ lines: [], noEol: false });
  expect(splitLines("a\n")).toEqual({ lines: ["a"], noEol: false });
  expect(splitLines("a")).toEqual({ lines: ["a"], noEol: true });
  expect(splitLines("a\nb")).toEqual({ lines: ["a", "b"], noEol: true });
  expect(splitLines("a\nb\n")).toEqual({ lines: ["a", "b"], noEol: false });
  expect(splitLines("\n")).toEqual({ lines: [""], noEol: false });
  // CRLF keeps its carriage return, so the lines genuinely differ from LF.
  expect(splitLines("a\r\nb\r\n")).toEqual({ lines: ["a\r", "b\r"], noEol: false });
});

test("lineKey: each normalisation option, and only that option", () => {
  expect(lineKey("  a  b  ", {})).toBe("  a  b  ");
  expect(lineKey("  a  b  ", { trimTrailing: true })).toBe("  a  b");
  expect(lineKey("  a  b  ", { ignoreWhitespace: true })).toBe("ab");
  expect(lineKey("AbC", { ignoreCase: true })).toBe("abc");
  expect(lineKey("a\r", { trimTrailing: true })).toBe("a");
});

test("diffLines: identical documents produce no changes", () => {
  const text = "one\ntwo\nthree\n";
  const result = diffLines(text, text);
  expect(result.identical).toBe(true);
  expect(result.hunks.length).toBe(0);
  expect(result.stats).toEqual({ additions: 0, deletions: 0, modifications: 0 });
});

test("diffLines: degenerate inputs", () => {
  expect(diffLines("", "").identical).toBe(true);
  expect(diffLines("", "").hunks.length).toBe(0);

  const added = assertLossless("", "a\nb\n");
  expect(added.stats.additions).toBe(2);
  expect(added.stats.deletions).toBe(0);

  const removed = assertLossless("a\nb\n", "");
  expect(removed.stats.deletions).toBe(2);
  expect(removed.stats.additions).toBe(0);

  const single = assertLossless("only", "only changed");
  expect(single.stats.modifications).toBe(1);
});

test("diffLines: a one-line change in the middle of a file", () => {
  const a = "a\nb\nc\nd\ne\n";
  const b = "a\nb\nX\nd\ne\n";
  const result = assertLossless(a, b);

  expect(result.identical).toBe(false);
  expect(result.algorithm).toBe("myers");
  expect(result.stats).toEqual({ additions: 0, deletions: 0, modifications: 1 });

  const replaced = result.changes.filter((change) => change.type === "replace");
  expect(replaced.length).toBe(1);
  expect(replaced[0]!.leftLines).toEqual(["c"]);
  expect(replaced[0]!.rightLines).toEqual(["X"]);
  expect(replaced[0]!.leftStart).toBe(2);
  expect(replaced[0]!.rightStart).toBe(2);
});

test("diffLines: pure insertion and pure deletion keep their line numbers", () => {
  const inserted = assertLossless("a\nb\n", "a\nnew\nb\n");
  const insert = inserted.changes.find((change) => change.type === "insert");
  expect(insert!.rightLines).toEqual(["new"]);
  expect(insert!.rightStart).toBe(1);
  expect(inserted.stats.additions).toBe(1);

  const deleted = assertLossless("a\ngone\nb\n", "a\nb\n");
  const remove = deleted.changes.find((change) => change.type === "delete");
  expect(remove!.leftLines).toEqual(["gone"]);
  expect(remove!.leftStart).toBe(1);
  expect(deleted.stats.deletions).toBe(1);
});

test("diffLines: known Myers vector ABCABBA -> CBABAC", () => {
  // Myers (1986) worked example. Edit distance is 5; whatever script we emit
  // must cost exactly that, or the algorithm is not finding an optimal path.
  // Both documents are newline-terminated, so every line is an ordinary line
  // and the edit-distance oracle below is exact. The unterminated case is a
  // different question, pinned in its own test.
  const a = "A\nB\nC\nA\nB\nB\nA\n";
  const b = "C\nB\nA\nB\nA\nC\n";
  const result = assertLossless(a, b);

  let edits = 0;
  for (const change of result.changes) {
    if (change.type === "equal") continue;
    edits += change.leftLines.length + change.rightLines.length;
  }
  expect(edits, "edit script must be minimal").toBe(5);
});

test("diffLines: minimality holds across randomised pairs", () => {
  // A cheap oracle: the LCS length from a straightforward O(NM) table. The
  // engine's edit count must equal N + M - 2 * LCS for every pair.
  const lcs = (a: string[], b: string[]) => {
    const table = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        table[i]![j] = a[i - 1] === b[j - 1] ? table[i - 1]![j - 1] + 1 : Math.max(table[i - 1]![j], table[i]![j - 1]);
      }
    }
    return table[a.length]![b.length];
  };

  let seed = 20260914;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const alphabet = "abcde";
  const makeLines = (count: number) =>
    Array.from({ length: count }, () => alphabet[Math.floor(random() * alphabet.length)]!);

  for (let round = 0; round < 60; round++) {
    const a = makeLines(1 + Math.floor(random() * 12));
    const b = makeLines(1 + Math.floor(random() * 12));
    // Terminated on both sides, so no final line carries the no-newline
    // marker and the LCS oracle measures the algorithm alone.
    const result = diffLines(`${a.join("\n")}\n`, `${b.join("\n")}\n`);

    const { left, right } = reconstruct(result);
    expect(left, `lossless left: ${a} / ${b}`).toEqual(a);
    expect(right, `lossless right: ${a} / ${b}`).toEqual(b);

    let edits = 0;
    for (const change of result.changes) {
      if (change.type === "equal") continue;
      edits += change.leftLines.length + change.rightLines.length;
    }
    expect(edits, `minimal: ${a} / ${b}`).toBe(a.length + b.length - 2 * lcs(a, b));
  }
});

test("diffLines: CRLF against LF differs by default and matches under trimTrailing", () => {
  const crlf = "a\r\nb\r\n";
  const lf = "a\nb\n";
  expect(diffLines(crlf, lf).identical).toBe(false);
  expect(diffLines(crlf, lf, { trimTrailing: true }).identical).toBe(true);
});

test("diffLines: ignoreWhitespace and ignoreCase change equality, not content", () => {
  const a = "const  X = 1;\n";
  const b = "const X   = 1;\n";
  expect(diffLines(a, b).identical).toBe(false);

  const relaxed = diffLines(a, b, { ignoreWhitespace: true });
  expect(relaxed.identical).toBe(true);
  // The rendered text is still the original, spacing intact.
  expect(relaxed.changes[0]!.leftLines).toEqual(["const  X = 1;"]);
  expect(relaxed.changes[0]!.rightLines).toEqual(["const X   = 1;"]);

  expect(diffLines("Alpha\n", "alpha\n", { ignoreCase: true }).identical).toBe(true);
  expect(diffLines("Alpha\n", "alpha\n").identical).toBe(false);
});

test("diffLines: ignoreBlankLines skips blanks but keeps real line numbers", () => {
  const a = "a\n\n\nb\n";
  const b = "a\nb\n";
  expect(diffLines(a, b).identical).toBe(false);

  const result = diffLines(a, b, { ignoreBlankLines: true });
  expect(result.identical).toBe(true);
  const { left, right } = reconstruct(result);
  expect(left, "blank lines are still rendered").toEqual(["a", "", "", "b"]);
  expect(right).toEqual(["a", "b"]);
});

test("diffSequences: the histogram fallback engages and stays lossless", () => {
  const a = Array.from({ length: 120 }, (_, i) => `left-${i % 7}`);
  const b = Array.from({ length: 120 }, (_, i) => `right-${i % 11}`);

  const myers = diffSequences(a, b);
  expect(myers.algorithm).toBe("myers");

  // A work ceiling low enough that the meter trips on this input.
  const fallback = diffSequences(a, b, { maxWork: 50 });
  expect(fallback.algorithm).toBe("histogram");

  for (const { ops } of [myers, fallback]) {
    const left: string[] = [];
    const right: string[] = [];
    for (const op of ops) {
      if (op.type !== "insert") left.push(...a.slice(op.aStart, op.aEnd));
      if (op.type !== "delete") right.push(...b.slice(op.bStart, op.bEnd));
    }
    expect(left).toEqual(a);
    expect(right).toEqual(b);
  }
});

test("diffLines: forceHistogram produces a good, lossless, disclosed diff", () => {
  const a = "alpha\nbeta\ngamma\ndelta\nepsilon\n";
  const b = "alpha\nbeta\nCHANGED\ndelta\nepsilon\n";
  const result = assertLossless(a, b, { forceHistogram: true });
  expect(result.algorithm).toBe("histogram");
  expect(result.identical).toBe(false);
  expect(result.stats.modifications).toBe(1);
});

test("buildHunks: context, and merging hunks whose context would overlap", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const changed = [...lines];
  changed[5] = "CHANGED 5";
  changed[9] = "CHANGED 9";
  changed[30] = "CHANGED 30";

  const result = diffLines(lines.join("\n"), changed.join("\n"));
  // Lines 5 and 9 sit three apart, inside 2 * context, so they share a hunk.
  // Line 30 is far away and gets its own.
  expect(result.hunks.length).toBe(2);

  const [first, second] = result.hunks;
  expect(first!.leftStart, "hunk opens three lines of context early").toBe(2);
  expect(second!.leftStart).toBe(27);
  for (const hunk of result.hunks) {
    expect(hunk.leftCount).toBe(hunk.changes.reduce((sum, change) => sum + change.leftLines.length, 0));
    expect(hunk.rightCount).toBe(hunk.changes.reduce((sum, change) => sum + change.rightLines.length, 0));
  }
});

test("buildHunks: zero context emits only the changed lines", () => {
  const result = diffLines("a\nb\nc\n", "a\nX\nc\n", { context: 0 });
  expect(result.hunks.length).toBe(1);
  expect(result.hunks[0]!.leftStart).toBe(1);
  expect(result.hunks[0]!.leftCount).toBe(1);
});

test("buildHunks: an unchanged document has no hunks at any context", () => {
  expect(buildHunks([{ type: "equal", leftStart: 0, leftLines: ["a"], rightStart: 0, rightLines: ["a"] }], 3)).toEqual(
    [],
  );
});

test("diffLines: one very long single line is handled as a whole-line change", () => {
  const a = `${"x".repeat(5000)}\n`;
  const b = `${"y".repeat(5000)}\n`;
  const result = assertLossless(a, b);
  expect(result.stats.modifications).toBe(1);
});

test("diffLines: a final line without a newline never matches a terminated one", () => {
  // Verified against `git diff --no-index`, which emits "-A / +A" plus the
  // marker here rather than treating the two as equal. A line's terminator is
  // part of what the line is, and a diff that hid this could not round-trip
  // through a unified patch.
  const result = diffLines("x\ny\nA\n", "x\ny\nA");
  expect(result.identical).toBe(false);
  expect(result.stats.modifications).toBe(1);

  const replaced = result.changes.find((change) => change.type === "replace");
  expect(replaced!.leftLines).toEqual(["A"]);
  expect(replaced!.rightLines).toEqual(["A"]);
  expect(result.left.noEol).toBe(false);
  expect(result.right.noEol).toBe(true);
});

test("diffLines: adding a trailing newline is a real difference", () => {
  expect(diffLines("a\nb\nc", "a\nb\nc\n").identical).toBe(false);
  expect(diffLines("a\nb\nc", "a\nb\nc").identical).toBe(true);
  expect(diffLines("a\nb\nc\n", "a\nb\nc\n").identical).toBe(true);
});

test("diffLines: two unterminated files ending on different lines compare correctly", () => {
  // Both lack a trailing newline, but on different final lines. The shared "}"
  // is last in one and not the other, so it cannot be treated as equal.
  const result = diffLines("a\n}\nindented", "a\n}");
  expect(result.identical).toBe(false);
  const { left, right } = reconstruct(result);
  expect(left).toEqual(["a", "}", "indented"]);
  expect(right).toEqual(["a", "}"]);
});

describe("a large edit", () => {
  const lines = (n: number, line: (i: number) => string) =>
    `${Array.from({ length: n }, (_, i) => line(i)).join("\n")}\n`;

  it("keeps every line the two sides share as an anchor", () => {
    const left = lines(20_000, (i) => `const a${i} = ${i};`);
    const right = lines(20_000, (i) => (i % 10 === 0 ? `const b${i} = ${i};` : `const a${i} = ${i};`));
    const { algorithm, stats } = diffLines(left, right);
    expect(algorithm).toBe("histogram");
    expect(stats).toEqual({ additions: 0, deletions: 0, modifications: 2000 });
  });

  it("is anchored on the rarest lines where none is unique", () => {
    const left = lines(12_000, (i) => (i % 3 === 0 ? `head ${Math.floor(i / 6)}` : "}"));
    const right = lines(12_000, (i) => (i % 3 === 0 ? `head ${Math.floor(i / 6)}` : i % 30 === 1 ? `new ${i}` : "}"));
    const { algorithm, stats } = diffLines(left, right, { maxWork: 1000 });
    expect(algorithm).toBe("histogram");
    expect(stats.modifications + stats.additions + stats.deletions).toBeLessThan(1000);
  });

  it("gives back both sides, however little work is allowed", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
    for (let round = 0; round < 300; round += 1) {
      const words = 1 + random(30);
      const [left, right] = [random(60), random(60)].map((n) => lines(n, () => `w${random(words)}`));
      const { changes } = diffLines(left!, right!, { maxWork: random(200) });
      const join = (side: "leftLines" | "rightLines") =>
        changes.flatMap((change) => change[side].map((line) => `${line}\n`)).join("");
      expect(join("leftLines")).toBe(left);
      expect(join("rightLines")).toBe(right);
      for (const { type, leftLines, rightLines } of changes)
        if (type === "equal") expect(leftLines).toEqual(rightLines);
    }
  });
});

test("lineKey: a long run of spaces inside a line is no work", () => {
  const line = `${" \t".repeat(200_000)}x`;
  const started = performance.now();
  expect(lineKey(`${line} \t\r`, { trimTrailing: true })).toBe(line);
  expect(performance.now() - started).toBeLessThan(1_000);
});
