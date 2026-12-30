// The replaced page's tests (frontend/tests/diff-patch.test.js, until 2026-12-30), then what this one adds.
import { diffLines } from "@/engines/diff/lines.ts";
import * as patches from "@/engines/diff/patch.ts";

const { writePatch, patchToView } = patches;

/** What a patch or its reading gave, with the part the answer does not have left empty. */
const parsePatch = (text: string) => {
  const parsed = patches.parsePatch(text);
  return { parsed, ok: parsed.ok, files: parsed.ok ? parsed.files : [], error: parsed.ok ? undefined : parsed.error };
};
const applyPatch = (text: string, patch: string | patches.ParsedPatch) => {
  const applied = patches.applyPatch(text, patch);
  return { ok: applied.ok, text: applied.ok ? applied.text : undefined, error: applied.ok ? undefined : applied.error };
};

/**
 * Reference output captured from real `git diff --no-index --no-color`. The
 * writer is not "close enough to" the unified format — it matches git byte for
 * byte on these, and this suite is what keeps it that way.
 */
const GIT_BASIC = `--- a/a.txt
+++ b/b.txt
@@ -1,8 +1,9 @@
 alpha
 beta
-gamma
+GAMMA
 delta
 epsilon
 zeta
+inserted
 eta
 theta
`;

const GIT_NO_EOL = `--- a/c.txt
+++ b/d.txt
@@ -1,3 +1,3 @@
 one
-two
+twoX
 three
\\ No newline at end of file
`;

const GIT_FROM_EMPTY = `--- a/e.txt
+++ b/f.txt
@@ -0,0 +1,2 @@
+x
+y
`;

test("writePatch: matches git byte for byte on a merged hunk", () => {
  const a = "alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\ntheta\n";
  const b = "alpha\nbeta\nGAMMA\ndelta\nepsilon\nzeta\ninserted\neta\ntheta\n";
  const patch = writePatch(diffLines(a, b), { leftLabel: "a/a.txt", rightLabel: "b/b.txt" });
  expect(patch).toBe(GIT_BASIC);
});

test("writePatch: emits the no-newline marker exactly where git does", () => {
  const patch = writePatch(diffLines("one\ntwo\nthree", "one\ntwoX\nthree", { context: 1 }), {
    leftLabel: "a/c.txt",
    rightLabel: "b/d.txt",
  });
  expect(patch).toBe(GIT_NO_EOL);
});

test("writePatch: a count of zero anchors on the preceding line", () => {
  const patch = writePatch(diffLines("", "x\ny\n"), {
    leftLabel: "a/e.txt",
    rightLabel: "b/f.txt",
  });
  expect(patch).toBe(GIT_FROM_EMPTY);
  expect(patch).toMatch(/^@@ -0,0 \+1,2 @@$/m);
});

test("writePatch: a single-line range is written bare, without ',1'", () => {
  const patch = writePatch(diffLines("a\nb\nc\n", "a\nX\nc\n", { context: 0 }));
  expect(patch).toMatch(/^@@ -2 \+2 @@$/m);
});

test("writePatch: an unchanged pair produces no patch at all", () => {
  expect(writePatch(diffLines("same\n", "same\n"))).toBe("");
});

test("parsePatch: reads git output back into the engine's hunk structure", () => {
  const parsed = parsePatch(GIT_BASIC);
  expect(parsed.ok).toBe(true);
  expect(parsed.files.length).toBe(1);

  const [file] = parsed.files;
  expect(file!.oldPath).toBe("a/a.txt");
  expect(file!.newPath).toBe("b/b.txt");
  expect(file!.hunks.length).toBe(1);

  const [hunk] = file!.hunks;
  expect(hunk!.leftStart).toBe(0);
  expect(hunk!.leftCount).toBe(8);
  expect(hunk!.rightStart).toBe(0);
  expect(hunk!.rightCount).toBe(9);

  // Adjacent delete/insert runs are paired into `replace`, exactly as the
  // engine pairs them, so the renderer cannot tell the two sources apart.
  const replaced = hunk!.changes.find((change) => change.type === "replace");
  expect(replaced!.leftLines).toEqual(["gamma"]);
  expect(replaced!.rightLines).toEqual(["GAMMA"]);
  const inserted = hunk!.changes.find((change) => change.type === "insert");
  expect(inserted!.rightLines).toEqual(["inserted"]);
});

test("parsePatch: no-newline markers attach to the right side", () => {
  const parsed = parsePatch(GIT_NO_EOL);
  expect(parsed.ok).toBe(true);
  expect(parsed.files[0]!.oldNoEol).toBe(true);
  expect(parsed.files[0]!.newNoEol).toBe(true);
});

test("parsePatch: multi-file git diff with preambles and index lines", () => {
  const multi = `diff --git a/one.js b/one.js
index 1111111..2222222 100644
--- a/one.js
+++ b/one.js
@@ -1,2 +1,2 @@
 keep
-old
+new
diff --git a/two.js b/two.js
index 3333333..4444444 100644
--- a/two.js
+++ b/two.js
@@ -5,1 +5,2 @@
 context
+added
`;
  const parsed = parsePatch(multi);
  expect(parsed.ok).toBe(true);
  expect(parsed.files.length).toBe(2);
  expect(parsed.files[0]!.newPath).toBe("b/one.js");
  expect(parsed.files[1]!.hunks[0]!.leftStart).toBe(4);
});

test("parsePatch: a bare paste of hunks, with no file headers, still works", () => {
  const parsed = parsePatch("@@ -1,2 +1,2 @@\n keep\n-old\n+new\n");
  expect(parsed.ok).toBe(true);
  expect(parsed.files[0]!.hunks.length).toBe(1);
});

test("parsePatch: a context line stripped of its leading space is tolerated", () => {
  // Mail clients do this routinely to blank context lines.
  const parsed = parsePatch("@@ -1,3 +1,3 @@\n a\n\n-b\n+B\n");
  expect(parsed.ok).toBe(true);
  const kinds = parsed.files[0]!.hunks[0]!.changes.map((change) => change.type);
  expect(kinds).toEqual(["equal", "replace"]);
});

test("parsePatch: malformed hunk header reports line, column and an excerpt", () => {
  const parsed = parsePatch("--- a\n+++ b\n@@ nonsense @@\n context\n");
  expect(parsed.ok).toBe(false);
  expect(parsed.error!.line).toBe(3);
  expect(parsed.error!.column).toBe(1);
  expect(parsed.error!.message).toMatch(/Malformed hunk header/);
  expect(parsed.error!.excerpt).toMatch(/\^/);
});

test("parsePatch: a hunk whose declared counts do not match its body is rejected", () => {
  const parsed = parsePatch("@@ -1,5 +1,5 @@\n a\n-b\n+B\n");
  expect(parsed.ok).toBe(false);
  expect(parsed.error!.message).toMatch(/carries 2 and 2/);
});

test("parsePatch: an unexpected marker in the hunk body is rejected", () => {
  const parsed = parsePatch("@@ -1,2 +1,2 @@\n a\n?b\n");
  expect(parsed.ok).toBe(false);
  expect(parsed.error!.message).toMatch(/Unexpected "\?"/);
});

test("parsePatch: empty input and hunk-free input are both refused", () => {
  expect(parsePatch("").ok).toBe(false);
  const noHunks = parsePatch("--- a\n+++ b\n");
  expect(noHunks.ok).toBe(false);
  expect(noHunks.error!.message).toMatch(/No hunks found/);
});

test("applyPatch: rejects a patch whose context does not match the source", () => {
  const result = applyPatch("completely\ndifferent\n", GIT_BASIC);
  expect(result.ok).toBe(false);
  expect(result.error!.message).toMatch(/Context does not match/);
});

test("patchToView: counts additions, deletions and modifications from a patch", () => {
  const view = patchToView(patches.parsePatch(GIT_BASIC));
  expect(view.stats).toEqual({ additions: 1, deletions: 0, modifications: 1 });
  expect(view.algorithm).toBe("patch");
  expect(view.hunks.length).toBe(1);
});

test("ROUND TRIP: applyPatch(a, writePatch(diff(a, b))) === b, over generated pairs", () => {
  // The single most valuable assertion in this suite. It holds the engine, the
  // writer and the parser against each other: an off-by-one in a hunk header
  // is invisible to inspection and silently corrupts a file in use.
  let seed = 913;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const alphabet = ["alpha", "beta", "gamma", "delta", "epsilon", "", "  indented", "}"];
  const makeDoc = (count: number, trailingNewline: boolean) => {
    const lines = Array.from({ length: count }, () => alphabet[Math.floor(random() * alphabet.length)]);
    return lines.join("\n") + (trailingNewline ? "\n" : "");
  };

  for (let round = 0; round < 200; round++) {
    const a = makeDoc(1 + Math.floor(random() * 18), random() > 0.25);
    const b = makeDoc(1 + Math.floor(random() * 18), random() > 0.25);
    const context = Math.floor(random() * 4);

    const result = diffLines(a, b, { context });
    const patch = writePatch(result);

    if (patch === "") {
      expect(a, "an empty patch must mean the documents are identical").toBe(b);
      continue;
    }

    const parsed = parsePatch(patch);
    expect(parsed.ok, `patch must re-parse:\n${patch}`).toBe(true);

    const applied = applyPatch(a, parsed.parsed);
    expect(applied.ok, `patch must apply:\n${patch}`).toBe(true);
    expect(applied.text, `round trip must reproduce b:\n${patch}`).toBe(b);
  }
});

test("ROUND TRIP: holds for the degenerate documents too", () => {
  const cases = [
    ["", "a\n"],
    ["a\n", ""],
    ["a", "b"],
    ["a\nb\nc", "a\nb\nc\n"],
    ["one\n", "one\ntwo\nthree\n"],
    ["one\ntwo\nthree\n", "one\n"],
    ["\n\n\n", "\n"],
  ];
  for (const [a, b] of cases as [string, string][]) {
    const patch = writePatch(diffLines(a, b));
    if (patch === "") {
      expect(a).toBe(b);
      continue;
    }
    const applied = applyPatch(a, patch);
    expect(applied.ok, `must apply for ${JSON.stringify([a, b])}:\n${patch}`).toBe(true);
    expect(applied.text, `must reproduce b for ${JSON.stringify([a, b])}:\n${patch}`).toBe(b);
  }
});

describe("what the old page got wrong", () => {
  test("removed and added lines that look like a file header are lines", () => {
    const a = "SELECT 1;\n-- drop it\n++ odd\nend\n";
    const b = "SELECT 1;\n++ new\n-- keep it\nend\n";
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const applied = applyPatch(from, writePatch(diffLines(from, to)));
      expect(applied.text).toBe(to);
    }
  });

  test("the signature of `git format-patch` ends the patch", () => {
    const parsed = parsePatch(`From 0a1b Mon Sep 17 00:00:00 2001\nSubject: [PATCH] x\n\n${GIT_BASIC}-- \n2.43.0\n\n`);
    expect(parsed.ok && parsed.files.map(({ hunks }) => hunks.length)).toEqual([1]);
    expect(parsed.ok && parsed.files[0]!.hunks[0]!.changes).toHaveLength(5);
  });
});

test("a patch applies to a text of very many lines", () => {
  // More lines than a call can take arguments, which is how they were put together.
  const before = Array.from({ length: 200_000 }, (_, i) => `${i}\n`).join("");
  const after = before.replace("\n199990\n", "\nchanged\n");
  expect(applyPatch(before, writePatch(diffLines(before, after)))).toMatchObject({ ok: true, text: after });
});
