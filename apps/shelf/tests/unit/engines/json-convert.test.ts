// The replaced page's tests (frontend/tests/json-convert.test.js, until 2026-12-30), then what this one adds.
import * as yaml from "@/engines/json/yaml.ts";
import * as csv from "@/engines/json/csv.ts";
import * as typescript from "@/engines/json/typescript.ts";
import { loose } from "./ported.ts";

const toYaml = loose(yaml.toYaml);
const fromYaml = loose(yaml.fromYaml);
const toCsv = loose(csv.toCsv);
const fromCsv = loose(csv.fromCsv);
const toTypeScript = loose(typescript.toTypeScript);

/* ---------------------------------------------------------------------------
   YAML
   ------------------------------------------------------------------------- */

test("YAML: round-trips every JSON shape", () => {
  const documents = [
    { a: 1, b: "two", c: true, d: null },
    { nested: { deep: { deeper: [1, 2, 3] } } },
    { list: [{ x: 1 }, { x: 2 }] },
    { empty_object: {}, empty_array: [] },
    { "key with spaces": 1, "key:with:colons": 2 },
    [1, "two", null, true],
    { mixed: [1, "a", null, { b: [2] }] },
    { unicode: "héllo 🚀", escaped: 'quote " backslash \\' },
  ];
  for (const doc of documents) {
    const yaml = toYaml(doc);
    const back = fromYaml(yaml);
    expect(back.ok, `parse failed for ${JSON.stringify(doc)}: ${back.error && back.error.message}`).toBe(true);
    expect(back.value, `round-trip changed ${JSON.stringify(doc)}\n--- yaml ---\n${yaml}`).toEqual(doc);
  }
});

test("YAML: the 1.1 ambiguity vectors survive as strings — the Norway problem", () => {
  // Each of these, written bare, is re-read by YAML as a boolean, null or number.
  const vectors = [
    "no",
    "NO",
    "No",
    "yes",
    "y",
    "n",
    "on",
    "off",
    "true",
    "false",
    "null",
    "~",
    "0755",
    "1:30",
    "1.0",
    "0x1A",
    "0o17",
    "1e5",
    "",
    " padded ",
    "-",
    "- dash",
    "#hash",
    "@at",
    "*star",
    "&amp",
    "!bang",
    "|pipe",
    ">gt",
    "%pct",
  ];
  for (const vector of vectors) {
    const yaml = toYaml({ k: vector });
    const back = fromYaml(yaml);
    expect(back.ok, `failed to parse ${JSON.stringify(vector)}: ${back.error && back.error.message}`).toBe(true);
    expect(typeof back.value.k, `${JSON.stringify(vector)} came back as ${typeof back.value.k}`).toBe("string");
    expect(back.value.k, `${JSON.stringify(vector)} changed value`).toBe(vector);
  }
});

test("YAML: keys that would resolve to another type are quoted too", () => {
  const yaml = toYaml({ no: 1, yes: 2, "0755": 3 });
  expect(yaml.includes('"no":'), yaml).toBeTruthy();
  expect(yaml.includes('"yes":'), yaml).toBeTruthy();
  const back = fromYaml(yaml);
  expect(Object.keys(back.value).sort()).toEqual(["0755", "no", "yes"]);
});

test("YAML: block scalars preserve newlines, and fold as documented", () => {
  const doc = { note: "line one\nline two\nline three" };
  const yaml = toYaml(doc);
  expect(yaml.includes("|-"), `expected a literal block scalar:\n${yaml}`).toBeTruthy();
  expect(fromYaml(yaml).value).toEqual(doc);

  const literal = fromYaml("text: |\n  one\n  two\n");
  expect(literal.value.text).toBe("one\ntwo\n");
  const stripped = fromYaml("text: |-\n  one\n  two\n");
  expect(stripped.value.text).toBe("one\ntwo");
  const kept = fromYaml("text: |+\n  one\n");
  expect(kept.value.text).toBe("one\n");
  const folded = fromYaml("text: >\n  one\n  two\n\n  three\n");
  expect(folded.value.text).toBe("one two\nthree\n");
});

test("YAML: sequences of mappings emit the idiomatic inline dash", () => {
  const yaml = toYaml({ people: [{ name: "Ada", age: 36 }] });
  expect(yaml.includes("- name: Ada"), yaml).toBeTruthy();
  expect(!/-\s*\n\s+name/.test(yaml), `dash should not be stranded on its own line:\n${yaml}`).toBeTruthy();
});

test("YAML: flow collections, comments and a leading document marker parse", () => {
  const result = fromYaml("---\n# a comment\na: [1, 2, {b: 'c'}]  # trailing\nd: {e: 1}\n");
  expect(result.ok, result.error && result.error.message).toBe(true);
  expect(result.value).toEqual({ a: [1, 2, { b: "c" }], d: { e: 1 } });
});

test("YAML: unsupported constructs are refused by name, never guessed at", () => {
  const cases = [
    ["anchors", "base: &anchor\n  a: 1\nuse: *anchor\n", /anchor|alias/i],
    ["merge keys", "a: 1\n<<: *base\n", /merge/i],
    ["tags", "a: !!binary QQ==\n", /tag/i],
    ["multi-document", "a: 1\n---\nb: 2\n", /multi-document/i],
  ];
  for (const [label, source, pattern] of cases as [string, string, RegExp][]) {
    const result = fromYaml(source);
    expect(result.ok, `${label} should be refused`).toBe(false);
    expect(result.error.message, `${label} should say what it found`).toMatch(pattern);
  }
});

test("YAML: .inf and .nan are refused because JSON cannot hold them", () => {
  expect(fromYaml("a: .inf\n").ok).toBe(false);
  expect(fromYaml("a: .nan\n").ok).toBe(false);
});

test("YAML: empty input is an error, not an empty document", () => {
  expect(fromYaml("").ok).toBe(false);
  expect(fromYaml("   ").ok).toBe(false);
});

/* ---------------------------------------------------------------------------
   CSV
   ------------------------------------------------------------------------- */

test("CSV: the header is the union of every row's keys, in first-seen order", () => {
  const result = toCsv([{ a: 1 }, { b: 2 }, { a: 3, c: 4 }]);
  expect(result.ok).toBe(true);
  expect(result.columns).toEqual(["a", "b", "c"]);
  const [header, ...rows] = result.text.trim().split("\n");
  expect(header).toBe("a,b,c");
  expect(rows[1], "a row missing the first column must not shift left").toBe(",2,");
});

test("CSV: RFC 4180 quoting round-trips commas, quotes and newlines", () => {
  const rows = [{ plain: "simple", comma: "a,b", quote: 'he said "hi"', newline: "one\ntwo", crlf: "x\r\ny" }];
  const csv = toCsv(rows);
  expect(csv.ok).toBe(true);
  const back = fromCsv(csv.text);
  expect(back.ok).toBe(true);
  expect(back.value[0].comma).toBe("a,b");
  expect(back.value[0].quote).toBe('he said "hi"');
  expect(back.value[0].newline).toBe("one\ntwo");
});

test("CSV: inference refuses to guess — zip codes and phone numbers stay strings", () => {
  const csv = "zip,phone,big,count,ratio,flag,blank\n00123,+15551234567,1e999,42,3.5,true,\n";
  const { value } = fromCsv(csv);
  expect(value[0].zip, "a leading zero means it was never a number").toBe("00123");
  expect(value[0].phone).toBe("+15551234567");
  expect(value[0].big, "a value that does not round-trip stays a string").toBe("1e999");
  expect(value[0].count).toBe(42);
  expect(value[0].ratio).toBe(3.5);
  expect(value[0].flag).toBe(true);
  expect(value[0].blank).toBe(null);
});

test("CSV: a quoted cell is always a string, and inference can be turned off", () => {
  const { value } = fromCsv('n,m\n"42",42\n');
  expect(value[0].n, "the author quoted it on purpose").toBe("42");
  expect(value[0].m).toBe(42);

  const raw = fromCsv("n\n42\n", { inferTypes: false });
  expect(raw.value[0].n).toBe("42");
});

test("CSV: nested objects flatten to dotted columns and come back nested", () => {
  const rows = [{ id: 1, address: { city: "London", geo: { lat: 51.5 } } }];
  const csv = toCsv(rows);
  expect(csv.columns).toEqual(["id", "address.city", "address.geo.lat"]);
  const back = fromCsv(csv.text);
  expect(back.value[0]).toEqual({ id: 1, address: { city: "London", geo: { lat: 51.5 } } });
});

test("CSV: alternative delimiters", () => {
  for (const delimiter of [";", "\t", "|"]) {
    const csv = toCsv([{ a: 1, b: "x,y" }], { delimiter });
    const back = fromCsv(csv.text, { delimiter });
    expect(back.value[0]).toEqual({ a: 1, b: "x,y" });
  }
});

test("CSV: arrays of scalars join; arrays of objects are refused by name", () => {
  const joined = toCsv([{ tags: ["a", "b"] }]);
  expect(joined.ok).toBe(true);
  expect(joined.text.includes("a; b")).toBeTruthy();

  const refused = toCsv([{ items: [{ id: 1 }] }]);
  expect(refused.ok).toBe(false);
  expect(refused.error).toMatch(/array of objects/i);
  expect(refused.error, "the message should name the column").toMatch(/items/);
});

test("CSV: an API envelope is tabulated from its one array, and says which", () => {
  const result = toCsv({
    page: 1,
    members: [
      { id: 1, name: "Ada" },
      { id: 2, name: "Alan" },
    ],
  });
  expect(result.ok).toBe(true);
  expect(result.sourceKey, "the caller must be told the envelope was unwrapped").toBe("members");
  expect(result.rows).toBe(2);
  expect(result.columns).toEqual(["id", "name"]);

  // Two candidate arrays is ambiguous, so it falls back to the one-row path
  // (which then refuses, naming the column).
  const ambiguous = toCsv({ a: [{ x: 1 }], b: [{ y: 2 }] });
  expect(ambiguous.ok).toBe(false);
  expect(ambiguous.sourceKey).toBe(null);

  // A plain object with no array of objects is still a one-row table.
  const single = toCsv({ id: 1, name: "Ada" });
  expect(single.ok).toBe(true);
  expect(single.sourceKey).toBe(null);
  expect(single.rows).toBe(1);
});

test("CSV: a bare array of scalars becomes a one-column table", () => {
  const result = toCsv([1, 2, 3]);
  expect(result.ok).toBe(true);
  expect(result.text.trim().split("\n")[0]).toBe("value");
  expect(result.rows).toBe(3);
});

test("CSV: an unterminated quoted field is an error, not a truncated row", () => {
  const result = fromCsv('a\n"never closed\n');
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/Unterminated/i);
});

/* ---------------------------------------------------------------------------
   TypeScript
   ------------------------------------------------------------------------- */

test("TypeScript: nested objects become their own named interfaces", () => {
  const out = toTypeScript({ user: { name: "Ada", address: { city: "London" } } }, "Root");
  expect(out).toMatch(/export interface Root \{/);
  expect(out).toMatch(/export interface User \{/);
  expect(out).toMatch(/export interface Address \{/);
  expect(out).toMatch(/user: User;/);
  expect(out).toMatch(/city: string;/);
});

test("TypeScript: keys missing from some array elements become optional", () => {
  const out = toTypeScript({ users: [{ id: 1, nickname: "A" }, { id: 2 }] }, "Root");
  expect(out).toMatch(/id: number;/);
  expect(out).toMatch(/nickname\?: string;/);
  expect(!/id\?:/.test(out), "a key present in every element is not optional").toBeTruthy();
});

test("TypeScript: heterogeneous arrays become a parenthesised union", () => {
  const out = toTypeScript({ mixed: [1, "two", null] }, "Root");
  expect(out).toMatch(/mixed: \(string \| number \| null\)\[\];/);
});

test("TypeScript: empty arrays and objects degrade honestly", () => {
  const out = toTypeScript({ nothing: [], blank: {}, nil: null }, "Root");
  expect(out).toMatch(/nothing: unknown\[\];/);
  expect(out).toMatch(/blank: Record<string, unknown>;/);
  expect(out).toMatch(/nil: null;/);
});

test("TypeScript: identical shapes share one interface", () => {
  const out = toTypeScript({ a: { x: 1 }, b: { x: 2 }, c: { x: 3 } }, "Root");
  const declarations = out.match(/export interface /g) ?? [];
  expect(declarations.length, `expected Root plus one shared shape, got:\n${out}`).toBe(2);
});

test("TypeScript: keys that are not valid identifiers are quoted", () => {
  const out = toTypeScript({ "not-an-ident": 1, "with space": 2, "3leading": 4, ok_key: 5 }, "Root");
  expect(out).toMatch(/"not-an-ident": number;/);
  expect(out).toMatch(/"with space": number;/);
  expect(out).toMatch(/"3leading": number;/);
  expect(out).toMatch(/\n {2}ok_key: number;/);
});

test("TypeScript: a non-object root becomes a type alias", () => {
  expect(toTypeScript([1, 2, 3], "Numbers")).toMatch(/export type Numbers = number\[\];/);
  expect(toTypeScript("hello", "Greeting")).toMatch(/export type Greeting = string;/);
});

test("TypeScript: array element names are singularised", () => {
  // Distinct shapes, or the structural cache would (correctly) merge them.
  const out = toTypeScript({ categories: [{ id: 1 }], boxes: [{ label: "x" }] }, "Root");
  expect(out).toMatch(/export interface Category \{/);
  expect(out).toMatch(/export interface Box/);
});

test("TypeScript: deep recursion terminates", () => {
  let deep: object = { leaf: 1 };
  for (let i = 0; i < 200; i += 1) deep = { child: deep };
  const out = toTypeScript(deep, "Deep");
  expect(out.length > 0).toBeTruthy();
  expect(out, "past the depth guard the type degrades to unknown").toMatch(/unknown/);
});

test("a member called __proto__ is a member in YAML and CSV too", () => {
  const document = JSON.parse('{"__proto__":{"x":1},"a":[{"__proto__":"y"}]}');
  expect(JSON.stringify(fromYaml(toYaml(document)).value)).toBe(JSON.stringify(document));
  expect(JSON.stringify(fromYaml('{"__proto__": 1, "a": 2}').value)).toBe('{"__proto__":1,"a":2}');

  const rows = fromCsv("__proto__.polluted,a\n1,2\n").value;
  expect(JSON.stringify(rows)).toBe('[{"__proto__":{"polluted":1},"a":2}]');
  expect(({} as { polluted?: number }).polluted).toBeUndefined();
  expect(toCsv(rows).text).toBe("__proto__.polluted,a\n1,2\n");
});

test("YAML: a line the reader cannot place is named, never dropped", () => {
  // Each of these lost what follows the first value, in silence.
  for (const [source, line] of [
    ["  a: 1\nb: 2", 2],
    ["a: 1\n    b: 2", 2],
    ["a: hello\n  world\nc: 3", 2],
    ["- a\nb: 1", 2],
    ["a:\n  - 1\n - 2", 3],
    ["a: 1\n...\nb: 2", 3],
    ["a:\n\tb: 1", 2],
  ] as const) {
    const result = fromYaml(source);
    expect(result.ok, source).toBe(false);
    expect(result.error.line, source).toBe(line);
  }
});

test("YAML: a document in flow form, and a list item in every shape", () => {
  for (const [source, value] of [
    ['{"a": 1, "b": [1, 2]}', { a: 1, b: [1, 2] }],
    ["---\n[1, two]\n...\n", [1, "two"]],
    ["a:\n  [1, 2]\nb: 3", { a: [1, 2], b: 3 }],
    ["-   a: 1\n    b: 2", [{ a: 1, b: 2 }]],
    ['- "a": 1\n  b: 2', [{ a: 1, b: 2 }]],
    ["- - 1\n  - 2\n- 3", [[1, 2], 3]],
  ] as const) {
    const result = fromYaml(source);
    expect(result.error, source).toBeNull();
    expect(result.value, source).toEqual(value);
  }
  for (const value of [[], {}, [[]], [[1, [2]], [{ a: [] }]]]) expect(fromYaml(toYaml(value)).value).toEqual(value);
});
