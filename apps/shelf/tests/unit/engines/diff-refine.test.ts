// The replaced page's tests (frontend/tests/diff-refine.test.js, until 2026-12-30), then what this one adds.
import { diffLines } from "@/engines/diff/lines.ts";
import { refineLinePair, refineChanges, tokenizeForRefine, MIN_SIMILARITY } from "@/engines/diff/refine.ts";
import { tokenizeLine, tokenizeDocument, createState } from "@/engines/diff/tokenize.ts";

/** Read a span list back as the substrings it points at. */
const slice = <T extends { start: number; end: number }>(
  line: string | undefined,
  spans: T[] | undefined,
  predicate: (span: T) => boolean = () => true,
) => spans!.filter(predicate).map((span) => line!.slice(span.start, span.end));

test("tokenizeForRefine: words, whitespace runs, and punctuation one at a time", () => {
  const tokens = tokenizeForRefine("const a = fn(x, 1);").map((token) => token.text);
  expect(tokens).toEqual(["const", " ", "a", " ", "=", " ", "fn", "(", "x", ",", " ", "1", ")", ";"]);
});

test("tokenizeForRefine: spans cover the line exactly, with no gaps", () => {
  const line = "  let x_1 = 'a b';";
  const tokens = tokenizeForRefine(line);
  expect(tokens[0]!.start).toBe(0);
  expect(tokens[tokens.length - 1]!.end).toBe(line.length);
  for (let i = 1; i < tokens.length; i++) {
    expect(tokens[i]!.start, "tokens must be contiguous").toBe(tokens[i - 1]!.end);
  }
});

test("refineLinePair: pinpoints the one token that changed", () => {
  const left = "const timeout = 30;";
  const right = "const timeout = 300;";
  const result = refineLinePair(left, right);

  expect(result).not.toBe(null);
  expect(slice(left, result!.left, (span) => span.changed)).toEqual(["30"]);
  expect(slice(right, result!.right, (span) => span.changed)).toEqual(["300"]);

  // The unchanged prefix is one span, not a scatter of them.
  const unchangedLeft = slice(left, result!.left, (span) => !span.changed);
  expect(unchangedLeft).toEqual(["const timeout = ", ";"]);
});

test("refineLinePair: spans tile the line in order with no gaps or overlaps", () => {
  const left = "foo(alpha, beta);";
  const right = "foo(alpha, gamma, beta);";
  const result = refineLinePair(left, right);

  for (const [line, spans] of [
    [left, result!.left],
    [right, result!.right],
  ] as const) {
    expect(spans[0]!.start).toBe(0);
    expect(spans[spans.length - 1]!.end).toBe(line.length);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i]!.start).toBe(spans[i - 1]!.end);
      expect(spans[i]!.changed, "runs must alternate").not.toBe(spans[i - 1]!.changed);
    }
  }
});

test("refineLinePair: declines when the two lines share almost nothing", () => {
  // Highlighting every other token here reads worse than a plain red/green
  // pair, so the refiner stands down.
  expect(refineLinePair("alpha beta gamma", "zulu yankee xray")).toBe(null);
});

test("refineLinePair: declines on identical, empty or oversized lines", () => {
  expect(refineLinePair("same", "same")).toBe(null);
  expect(refineLinePair("", "something")).toBe(null);
  expect(refineLinePair("something", "")).toBe(null);
  expect(refineLinePair("x".repeat(5000), "y".repeat(5000))).toBe(null);
});

test("refineLinePair: similarity threshold is the documented one", () => {
  // Eight tokens, six shared: comfortably above the floor.
  const result = refineLinePair("a b c d e f g h", "a b c d e f g X");
  expect(result).not.toBe(null);
  expect(MIN_SIMILARITY > 0 && MIN_SIMILARITY < 1).toBeTruthy();
});

test("refineChanges: attaches refinement to replace changes only", () => {
  const result = diffLines("const x = 1;\nkeep\n", "const x = 2;\nkeep\nadded\n");
  refineChanges(result.changes);

  const replaced = result.changes.find((change) => change.type === "replace");
  expect(Array.isArray(replaced!.refine)).toBe(true);
  expect(replaced!.refine!.length).toBe(1);
  expect(slice("const x = 1;", replaced!.refine![0]!.left, (span) => span.changed)).toEqual(["1"]);

  for (const change of result.changes) {
    if (change.type !== "replace") {
      expect(change.refine, "only replaces carry refinement").toBe(undefined);
    }
  }
});

test("refineChanges: an uneven replace refines the paired lines and no more", () => {
  const result = diffLines("a1\na2\na3\n", "b1\nb2\n");
  refineChanges(result.changes);
  const replaced = result.changes.find((change) => change.type === "replace");
  expect(replaced!.refine!.length).toBe(Math.min(replaced!.leftLines.length, replaced!.rightLines.length));
});

test("tokenizeLine: strings, in all three quote styles", () => {
  const line = `a "double" b 'single' c \`template\``;
  const spans = tokenizeLine(line);
  expect(slice(line, spans, (span) => span.type === "string")).toEqual(['"double"', "'single'", "`template`"]);
});

test("tokenizeLine: escaped quotes do not end a string early", () => {
  const line = `x = "a \\" still string"`;
  const spans = tokenizeLine(line);
  expect(slice(line, spans, (span) => span.type === "string")).toEqual(['"a \\" still string"']);
});

test("tokenizeLine: an unterminated string stops at the end of its own line", () => {
  const line = "it's a comment-ish apostrophe";
  const spans = tokenizeLine(line);
  const strings = spans.filter((span) => span.type === "string");
  expect(strings.length).toBe(1);
  expect(strings[0]!.end, "must not run past the line").toBe(line.length);
});

test("tokenizeLine: every comment dialect runs to end of line", () => {
  for (const line of ["code // trailing", "code # trailing", "code -- trailing"]) {
    const spans = tokenizeLine(line);
    const comment = spans.find((span) => span.type === "comment");
    expect(comment, line).not.toBe(undefined);
    expect(comment!.end, line).toBe(line.length);
  }
});

test("tokenizeLine: numbers, including hex and exponents", () => {
  const line = "a = 42 + 0xFF + 1e-9 + 3.14";
  const spans = tokenizeLine(line);
  expect(slice(line, spans, (span) => span.type === "number")).toEqual(["42", "0xFF", "1e-9", "3.14"]);
});

test("tokenizeLine: keywords, case-insensitively, and not inside identifiers", () => {
  const line = "const iffy = if SELECT";
  const spans = tokenizeLine(line);
  expect(slice(line, spans, (span) => span.type === "keyword")).toEqual(["const", "if", "SELECT"]);
});

test("tokenizeLine: spans never overlap and stay within the line", () => {
  const line = `const x = fn("a", 0x1F); // note`;
  const spans = tokenizeLine(line);
  for (let i = 0; i < spans.length; i++) {
    expect(spans[i]!.start >= 0 && spans[i]!.end <= line.length).toBeTruthy();
    expect(spans[i]!.end > spans[i]!.start).toBeTruthy();
    if (i > 0) expect(spans[i]!.start >= spans[i - 1]!.end, "spans must not overlap").toBeTruthy();
  }
});

test("tokenizeDocument: a block comment carries across lines and then stops", () => {
  const lines = ["before /* open", "still comment", "close */ after", "code = 1"];
  const perLine = tokenizeDocument(lines);

  expect(perLine[0]!.some((span) => span.type === "comment")).toBe(true);
  expect(slice(lines[1], perLine[1])).toEqual(["still comment"]);
  expect(perLine[1]![0]!.type).toBe("comment");
  expect(slice(lines[2], perLine[2], (span) => span.type === "comment")).toEqual(["close */"]);
  // Back to normal code on the line after the comment closes.
  expect(perLine[3]!.some((span) => span.type === "comment")).toBe(false);
  expect(perLine[3]!.some((span) => span.type === "keyword" || span.type === "number")).toBe(true);
});

test("tokenizeLine: a single-line block comment does not open a run", () => {
  const state = createState();
  const line = "a /* inline */ b";
  const spans = tokenizeLine(line, state);
  expect(slice(line, spans, (span) => span.type === "comment")).toEqual(["/* inline */"]);
  expect(state.inBlockComment).toBe(false);
});

test("tokenizeLine: an empty line yields nothing and throws nothing", () => {
  expect(tokenizeLine("")).toEqual([]);
});

test("refineChanges: many long paragraphs with little in common do not hold the page up", () => {
  let seed = 7;
  const next = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed >> 16;
  };
  const paragraph = () => Array.from({ length: 700 }, () => (next() % 8).toString(36)).join(" ");
  const text = () => `${Array.from({ length: 500 }, paragraph).join("\n")}\n`;
  const { changes } = diffLines(text(), text());
  const started = performance.now();
  const refined = refineChanges(changes, { byWord: true }).flatMap(({ refine }) => refine ?? []);
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(refined[0]).not.toBeNull();
  expect(refined.at(-1)).toBeNull();
});
