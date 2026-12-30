// The replaced page's tests (frontend/tests/regex.test.js, until 2026-12-30), then what this one adds.
import {
  evaluateRegex,
  normalizeFlags,
  replaceMatches,
  tokenizeRegex,
  type RegexMatch,
} from "@/engines/regex/regex.ts";

function run(pattern: string, flags = "g", text = "") {
  const result = evaluateRegex(pattern, flags, text);
  if (!result.valid) throw new Error(result.error);
  return result;
}
const groups = (match: RegexMatch | undefined) =>
  match!.groups.map(({ name, value, defined }) => [name, value, defined]);

test("tokens are told apart: sets, quantifiers, groups, anchors, escapes", () => {
  const tokens = tokenizeRegex("^(?<year>\\d{4})-[a-z]+?|\\.$");
  const types = (type: string) => tokens.filter((token) => token.type === type).map(({ text }) => text);
  expect(types("tok-anchor")).toEqual(["^", "$"]);
  expect(types("tok-group")).toEqual(["(?<year>", ")"]);
  expect(types("tok-quant")).toEqual(["{4}", "+?"]);
  expect(types("tok-class")).toEqual(expect.arrayContaining(["\\d", "[a-z]"]));
  expect(types("tok-alt")).toEqual(["|"]);
  expect(types("tok-escape")).toEqual(["\\."]);
});

test("the tokens put together are the pattern, whatever it is", () => {
  for (const pattern of [
    "[a-z0-9_]+@\\w+\\.\\w{2,4}",
    "(?:a|b)*?c",
    "(?<=\\$)\\d+",
    "[",
    "(",
    "a{2",
    "\\",
    "[^\\]]+",
    "x{2,}?",
  ]) {
    expect(
      tokenizeRegex(pattern)
        .map(({ text }) => text)
        .join(""),
    ).toBe(pattern);
  }
});

test("matches carry where they are and what their groups hold", () => {
  const { matches } = run("(\\w+)@(\\w+)\\.com", "g", "ada@example.com, bo@test.com");
  expect(matches.map(({ index, endIndex, match }) => [index, endIndex, match])).toEqual([
    [0, 15, "ada@example.com"],
    [17, 28, "bo@test.com"],
  ]);
  expect(groups(matches[1])).toEqual([
    [null, "bo", true],
    [null, "test", true],
  ]);
});

test("without the g flag only the first match is listed", () => {
  expect(run("a", "", "banana").matchCount).toBe(1);
  expect(run("a", "g", "banana").matchCount).toBe(3);
});

test("a broken pattern is reported and does not throw", () => {
  expect(evaluateRegex("(", "g", "x").valid).toBe(false);
  expect(evaluateRegex("a", "gg", "x").valid).toBe(false);
});

test("a pattern that matches nothing at all moves on instead of hanging", () => {
  expect(run("x*", "g", "abc").matchCount).toBe(4);
  expect(run("", "g", "abc").matchCount).toBe(0);
});

test("a match everywhere stops at a thousand, and a very long text is cut and says so", () => {
  expect(run("a", "g", "a".repeat(5000)).matchCount).toBe(1000);
  expect(run("b", "g", "a".repeat(100_001)).truncated).toBe(true);
});

test("flags are kept once each, and unknown ones dropped", () => {
  expect(normalizeFlags("ggiX")).toBe("gi");
});

test("a group keeps its own name when two groups hold the same text", () => {
  // The live page matched names to groups by their value, and gave both the first name.
  const { matches } = run("(?<first>\\w)(x)?(?<second>\\w)", "g", "aa");
  expect(groups(matches[0])).toEqual([
    ["first", "a", true],
    [null, "", false],
    ["second", "a", true],
  ]);
});

test("brackets in a set, after a backslash or that look around are not counted as groups", () => {
  const { matches } = run("[(](?:\\()?(?=(?<n>\\d))(?<!z)(\\d)", "g", "(7");
  expect(groups(matches[0])).toEqual([
    ["n", "7", true],
    [null, "7", true],
  ]);
});

test("replacing works as String.replace does", () => {
  expect(replaceMatches("(\\w+) (\\w+)", "", "Ada Lovelace", "$2, $1")).toBe("Lovelace, Ada");
  expect(replaceMatches("(?<year>\\d{4})", "g", "1815 and 1852", "[$<year>]")).toBe("[1815] and [1852]");
  expect(replaceMatches("a", "g", "banana", "$&$&")).toBe("baanaanaa");
  expect(replaceMatches("", "g", "same", "x")).toBe("same");
});
