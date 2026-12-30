// The replaced page's tests (frontend/tests/json-parser.test.js, until 2026-12-30), then what this one adds.
import * as parser from "@/engines/json/parser.ts";
import { loose } from "./ported.ts";

const parseJson = loose(parser.parseJson);
const repairJson = loose(parser.repairJson);
const formatJson = loose(parser.formatJson);
const minifyJson = loose(parser.minifyJson);
const describeValue = loose(parser.describeValue);
const positionAt = loose(parser.positionAt);
const excerptAt = loose(parser.excerptAt);

test("parseJson: accepts every JSON shape", () => {
  const cases = [
    ['{"a":1}', { a: 1 }],
    ["[1,2,3]", [1, 2, 3]],
    ['"bare string"', "bare string"],
    ["42", 42],
    ["-1.5e3", -1500],
    ["true", true],
    ["null", null],
    ["{}", {}],
    ["[]", []],
    ['{"nested":{"deep":[{"x":null}]}}', { nested: { deep: [{ x: null }] } }],
    ['{"unicode":"\\u00e9\\ud83d\\ude80"}', { unicode: "é🚀" }],
    ['{"escapes":"a\\"b\\\\c\\nd\\te"}', { escapes: 'a"b\\c\nd\te' }],
  ];
  for (const [text, expected] of cases) {
    const result = parseJson(text);
    expect(result.ok, `should have parsed: ${text}`).toBe(true);
    expect(result.value).toEqual(expected);
  }
});

test("parseJson: agrees with JSON.parse on what is invalid", () => {
  const invalid = [
    '{"a":1,}',
    "{a:1}",
    "{'a':1}",
    '{"a":}',
    '{"a" 1}',
    "[1,2",
    '{"a":1}extra',
    "NaN",
    "undefined",
    "",
    "   ",
    "//comment",
    "[1,]",
    '{"a":01}',
    '{"a":.5}',
  ];
  for (const text of invalid) {
    let nativeThrew = false;
    try {
      JSON.parse(text);
    } catch {
      nativeThrew = true;
    }
    expect(nativeThrew, `precondition: JSON.parse should reject ${JSON.stringify(text)}`).toBe(true);
    expect(parseJson(text).ok, `parseJson should reject ${JSON.stringify(text)}`).toBe(false);
  }
});

test("parseJson: reports a real line and column, not an engine message", () => {
  const text = '{\n  "a": 1,\n  "b": ,\n  "c": 3\n}';
  const result = parseJson(text);
  expect(result.ok).toBe(false);
  expect(result.error.line).toBe(3);
  expect(result.error.column).toBe(8);
  expect(result.error.excerpt.caret.endsWith("^")).toBeTruthy();
  expect(result.error.excerpt.caret.length).toBe(result.error.column);
});

test("positionAt & excerptAt: offsets resolve to 1-based line and column", () => {
  const text = "one\ntwo\nthree";
  expect(positionAt(text, 0)).toEqual({ line: 1, column: 1, offset: 0 });
  expect(positionAt(text, 4)).toEqual({ line: 2, column: 1, offset: 4 });
  expect(positionAt(text, 9)).toEqual({ line: 3, column: 2, offset: 9 });
  // Past the end clamps rather than running off the string.
  expect(positionAt(text, 9999).line).toBe(3);
  expect(excerptAt(text, 4).text).toBe("two");
});

test("repairJson: one test per repair rule", () => {
  const cases = [
    ["trailing-comma", '{"a":1,}', { a: 1 }],
    ["trailing-comma", "[1,2,]", [1, 2]],
    ["unquoted-key", "{a:1}", { a: 1 }],
    ["single-quoted", "{'a':'b'}", { a: "b" }],
    ["comment", '{"a":1} // trailing note', { a: 1 }],
    ["comment", '{/* lead */"a":1}', { a: 1 }],
    ["non-finite", '{"a":NaN}', { a: null }],
    ["non-finite", '{"a":Infinity}', { a: null }],
    ["non-finite", '{"a":undefined}', { a: null }],
    ["python-literal", "{a:True,b:False,c:None}", { a: true, b: false, c: null }],
    ["smart-quote", "{\u201ca\u201d:\u201cb\u201d}", { a: "b" }],
    ["missing-comma", '{"a":1 "b":2}', { a: 1, b: 2 }],
    ["missing-comma", "[1 2]", [1, 2]],
    ["number-format", '{"a":0x10}', { a: 16 }],
    ["number-format", '{"a":+5}', { a: 5 }],
    ["number-format", '{"a":007}', { a: 7 }],
    ["trailing-garbage", '{"a":1} oops', { a: 1 }],
    ["unescaped-newline", '{"a":"x\ny"}', { a: "x\ny" }],
  ];
  for (const [rule, input, expected] of cases) {
    const result = repairJson(input);
    expect(result.ok, `should have repaired ${JSON.stringify(input)}`).toBe(true);
    expect(result.value, `wrong value for ${JSON.stringify(input)}`).toEqual(expected);
    expect(
      result.repairs.some((entry: parser.Repair) => entry.rule === rule),
      `expected rule "${rule}" in [${result.repairs.map((r: parser.Repair) => r.rule).join(", ")}] for ${JSON.stringify(input)}`,
    ).toBeTruthy();
  }
});

test("repairJson: repaired output always re-parses as strict JSON", () => {
  const messy = `{
    // a config someone actually pasted
    name: 'widget',
    'count': 007,
    tags: ['a', 'b',],
    ratio: NaN,
    enabled: True,
    nested: { x: 1 "y": 2 },
  }`;
  const result = repairJson(messy);
  expect(result.ok).toBe(true);
  expect(parseJson(result.text).ok, "repaired text must be strictly valid").toBe(true);
  expect(result.value).toEqual({
    name: "widget",
    count: 7,
    tags: ["a", "b"],
    ratio: null,
    enabled: true,
    nested: { x: 1, y: 2 },
  });
});

test("repairJson: valid input is a no-op with an empty log", () => {
  const result = repairJson('{"a": [1, 2], "b": "x"}');
  expect(result.ok).toBe(true);
  expect(result.repairs).toEqual([]);
  expect(result.value).toEqual({ a: [1, 2], b: "x" });
});

test("repairJson: value-changing repairs are flagged lossy, syntax ones are not", () => {
  const lossy = repairJson('{"a":NaN}');
  expect(lossy.repairs.find((r: parser.Repair) => r.rule === "non-finite").lossy).toBe(true);

  const syntax = repairJson('{"a":1,}');
  expect(syntax.repairs.find((r: parser.Repair) => r.rule === "trailing-comma").lossy).toBe(false);
});

test("repairJson: every repair carries a line and column", () => {
  const result = repairJson("{\n  a: 1,\n  b: 'two',\n}");
  expect(result.repairs.length >= 3).toBeTruthy();
  for (const entry of result.repairs) {
    expect(typeof entry.line).toBe("number");
    expect(typeof entry.column).toBe("number");
    expect(entry.line >= 1 && entry.column >= 1).toBeTruthy();
    expect(typeof entry.detail).toBe("string");
    expect(entry.detail.length > 0).toBeTruthy();
  }
});

test("repairJson: an unrepairable document returns the original text, not a mangled one", () => {
  const broken = '{"a": [1, 2';
  const result = repairJson(broken);
  expect(result.ok).toBe(false);
  expect(result.text, "must not hand back a half-repaired document").toBe(broken);
  expect(result.value).toBe(null);
  expect(result.error.message.length > 0).toBeTruthy();
  expect(typeof result.error.line).toBe("number");
});

test("repairJson: never reorders or drops members", () => {
  const result = repairJson("{z:1, a:2, m:3,}");
  expect(Object.keys(result.value)).toEqual(["z", "a", "m"]);
});

test("parser: deep nesting is refused rather than overflowing the stack", () => {
  const deep = `${"[".repeat(5000)}1${"]".repeat(5000)}`;
  const result = repairJson(deep);
  expect(result.ok).toBe(false);
  expect(result.error.message).toMatch(/Nesting deeper/);
});

test("formatJson & minifyJson: indent, tabs and sorted keys", () => {
  const value = { b: 1, a: { d: 2, c: 3 } };
  expect(minifyJson(value)).toBe('{"b":1,"a":{"d":2,"c":3}}');
  expect(formatJson(value, { indent: 2 }).includes('\n  "b": 1')).toBeTruthy();
  expect(formatJson(value, { indent: 4 }).includes('\n    "b": 1')).toBeTruthy();
  expect(formatJson(value, { indent: "tab" }).includes('\n\t"b": 1')).toBeTruthy();

  const sorted = JSON.parse(formatJson(value, { sortKeys: true }));
  expect(Object.keys(sorted)).toEqual(["a", "b"]);
  expect(Object.keys(sorted.a), "sorting is recursive").toEqual(["c", "d"]);
});

test("describeValue: counts containers, scalars and depth", () => {
  const stats = describeValue({ a: [1, 2, { b: "x" }], c: null });
  expect(stats.objects).toBe(2);
  expect(stats.arrays).toBe(1);
  expect(stats.scalars).toBe(4);
  expect(stats.depth).toBe(4);
});

test("a member called __proto__ survives a repair and a sort", () => {
  // The old page lost it: `out["__proto__"] = …` changes the object instead of adding to it.
  const source = '{"b":1,"__proto__":{"x":1},"a":2,}';
  const repaired = repairJson(source, { indent: 0 });
  expect(JSON.stringify(repaired.value)).toBe('{"b":1,"__proto__":{"x":1},"a":2}');
  expect(JSON.stringify(JSON.parse(formatJson(repaired.value, { sortKeys: true })))).toBe(
    '{"__proto__":{"x":1},"a":2,"b":1}',
  );
  expect(({} as { x?: number }).x).toBeUndefined();
});

test("repairJson: every repair has its line, however many there are", () => {
  const { repairs } = repairJson("[\n  'a',\n  // note\n  'b', 'c',\n]");
  expect(repairs.map((r: parser.Repair) => [r.rule, r.line, r.column])).toEqual(
    repairs.map((r: parser.Repair) => {
      const { line, column } = parser.positionAt("[\n  'a',\n  // note\n  'b', 'c',\n]", r.offset);
      return [r.rule, line, column];
    }),
  );
  expect(repairs.length).toBeGreaterThan(4);

  // The line was counted from the top for each repair: 64 KB took a second, and a megabyte minutes.
  const started = performance.now();
  expect(repairJson(`[${"'a',\n".repeat(100_000)}]`).repairs.at(-1).line).toBe(100_001);
  expect(performance.now() - started).toBeLessThan(2000);
});
