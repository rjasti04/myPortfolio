// The replaced page's tests (frontend/tests/json-query.test.js, until 2026-12-30), then what this one adds.
import { readFileSync } from "node:fs";
import * as query from "@/engines/json/query.ts";
import { loose } from "./ported.ts";

const parseQuery = loose(query.parseQuery);
const evaluate = loose(query.evaluate);
const runQuery = loose(query.runQuery);
const formatPath = loose(query.formatPath);

const DOC = {
  store: {
    name: "Corner shop",
    items: [
      { id: 1, name: "apple", price: 30, tags: ["fruit", "red"] },
      { id: 2, name: "bread", price: 80, tags: ["bakery"] },
      { id: 3, name: "cheese", price: 120, tags: ["dairy"], organic: true },
      { id: 4, name: "date", price: 50, tags: ["fruit", "dried"] },
    ],
    open: true,
  },
  "odd key": { "with space": 7 },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const values = (expression: string, root: unknown = DOC): any[] => {
  const result = runQuery(expression, root);
  expect(result.ok, result.error ? result.error.message : "query should parse").toBe(true);
  return result.matches.map((match: query.Match) => match.value);
};

test("segments: child, bracket, index and negative index", () => {
  expect(values("$.store.name")).toEqual(["Corner shop"]);
  expect(values("store.name"), "bare dot-notation equals the $-rooted form").toEqual(["Corner shop"]);
  expect(values("$['store']['name']")).toEqual(["Corner shop"]);
  expect(values("$.store.items[0].name")).toEqual(["apple"]);
  expect(values("$.store.items[-1].name")).toEqual(["date"]);
  expect(values("$.store.items[-2].name")).toEqual(["cheese"]);
  expect(values("$['odd key']['with space']")).toEqual([7]);
});

test("segments: out-of-range and missing keys yield no match rather than an error", () => {
  expect(values("$.store.items[99]")).toEqual([]);
  expect(values("$.store.items[-99]")).toEqual([]);
  expect(values("$.nope.deeper")).toEqual([]);
});

test("segments: wildcard over arrays and objects", () => {
  expect(values("$.store.items[*].id")).toEqual([1, 2, 3, 4]);
  expect(values("$.store.items[0].tags[*]")).toEqual(["fruit", "red"]);
  expect(values("$.odd key".replace("odd key", "store")).length).toEqual(1);
  expect(values("$['odd key'].*")).toEqual([7]);
});

test("segments: slices, including step and negative bounds", () => {
  expect(values("$.store.items[0:2].id")).toEqual([1, 2]);
  expect(values("$.store.items[1:].id")).toEqual([2, 3, 4]);
  expect(values("$.store.items[:2].id")).toEqual([1, 2]);
  expect(values("$.store.items[::2].id")).toEqual([1, 3]);
  expect(values("$.store.items[-2:].id")).toEqual([3, 4]);
  expect(values("$.store.items[::-1].id")).toEqual([4, 3, 2, 1]);
  expect(values("$.store.items[0:0].id")).toEqual([]);
});

test("segments: recursive descent", () => {
  expect(values("$..price")).toEqual([30, 80, 120, 50]);
  expect(values("$..id")).toEqual([1, 2, 3, 4]);
  expect(values("$..organic")).toEqual([true]);
  expect(values("$..*").length > 10).toBeTruthy();
});

test("filters: comparison operators", () => {
  expect(values("$.store.items[?(@.price > 50)].name")).toEqual(["bread", "cheese"]);
  expect(values("$.store.items[?(@.price >= 50)].name")).toEqual(["bread", "cheese", "date"]);
  expect(values("$.store.items[?(@.price < 50)].name")).toEqual(["apple"]);
  expect(values("$.store.items[?(@.id == 2)].name")).toEqual(["bread"]);
  expect(values("$.store.items[?(@.id != 2)].id")).toEqual([1, 3, 4]);
  expect(values("$.store.items[?(@.name == 'apple')].id")).toEqual([1]);
});

test("filters: boolean composition and precedence", () => {
  // && binds tighter than ||, so this is (price>100) || (price<40 && id==1).
  expect(values("$.store.items[?(@.price > 100 || @.price < 40 && @.id == 1)].id")).toEqual([1, 3]);
  expect(values("$.store.items[?(@.price > 40 && @.price < 100)].id")).toEqual([2, 4]);
  expect(values("$.store.items[?(!(@.price > 40))].id")).toEqual([1]);
  expect(values("$.store.items[?((@.id == 1 || @.id == 2) && @.price > 50)].id")).toEqual([2]);
});

test("filters: word operators over strings and arrays", () => {
  expect(values("$.store.items[?(@.name contains 'ea')].name")).toEqual(["bread"]);
  expect(values("$.store.items[?(@.name startsWith 'a')].name")).toEqual(["apple"]);
  expect(values("$.store.items[?(@.name endsWith 'e')].name")).toEqual(["apple", "cheese", "date"]);
  expect(values("$.store.items[?(@.tags contains 'fruit')].id")).toEqual([1, 4]);
});

test("filters: a missing operand is never ordered and never equal", () => {
  expect(values("$.store.items[?(@.organic == true)].id")).toEqual([3]);
  expect(values("$.store.items[?(@.organic > 0)].id")).toEqual([]);
  expect(values("$.store.items[?(@.missing)].id")).toEqual([]);
});

test("filter(...) sugar equals its JSONPath form, and chains", () => {
  const sugar = values("store.items.filter(price > 50)").map((v) => v.id);
  const explicit = values("$.store.items[?(@.price > 50)]").map((v) => v.id);
  expect(sugar).toEqual(explicit);
  expect(sugar).toEqual([2, 3]);

  // Bare `filter(...)` applies to the root.
  expect(
    runQuery("filter(price > 100)", DOC.store.items).matches.map((m: { value: { id: number } }) => m.value.id),
  ).toEqual([3]);
  // And it composes with further segments.
  expect(values("store.items.filter(price > 50).name")).toEqual(["bread", "cheese"]);
});

test("a property genuinely called `filter` is still reachable", () => {
  const doc = { filter: { kind: "hepa" } };
  expect(runQuery("$['filter'].kind", doc).matches.map((m: query.Match) => m.value)).toEqual(["hepa"]);
});

test("returned paths round-trip back to the same node", () => {
  const result = runQuery("$..price", DOC);
  for (const match of result.matches) {
    for (const dialect of ["jsonpath", "dot"]) {
      const rendered = formatPath(match.path, dialect);
      const again = runQuery(rendered, DOC);
      expect(again.ok, `re-parsing ${rendered} should succeed`).toBe(true);
      expect(
        again.matches.map((m: query.Match) => m.value),
        `round-trip failed for ${rendered}`,
      ).toEqual([match.value]);
    }
  }
});

test("formatPath: both dialects, including keys needing escapes", () => {
  expect(formatPath(["items", 0, "id"], "jsonpath")).toBe("$.items[0].id");
  expect(formatPath(["items", 0, "id"], "dot")).toBe("items[0].id");
  expect(formatPath(["odd key", 2], "jsonpath")).toBe('$["odd key"][2]');
  expect(formatPath(["odd key"], "dot")).toBe('["odd key"]');
  expect(formatPath([], "jsonpath")).toBe("$");
});

test("syntax errors return a column rather than throwing", () => {
  const bad = [
    "$.items[",
    "$.items[?(@.price >)]",
    "$.items[?(@.price > 5",
    "$..",
    "$.items[?()]",
    "items.filter(price >",
    "$.a..[",
    "$['unterminated",
  ];
  for (const expression of bad) {
    const result = parseQuery(expression);
    expect(result.ok, `should have rejected: ${expression}`).toBe(false);
    expect(typeof result.error.column).toBe("number");
    expect(result.error.message.length > 0).toBeTruthy();
  }
});

test("an empty query selects the root", () => {
  const parsed = parseQuery("");
  expect(parsed.ok).toBe(true);
  expect(evaluate(parsed.ast, DOC)).toEqual([{ path: [], value: DOC }]);
  expect(evaluate(parseQuery("$").ast, DOC)).toEqual([{ path: [], value: DOC }]);
});

/* ---------------------------------------------------------------------------
   Security. The conventional JSONPath filter implementation is eval(); these
   assert refusal, not sanitisation, and that the module has no evaluator to
   reach for in the first place.
   ------------------------------------------------------------------------- */

test("SECURITY: expression injection is refused, not executed", () => {
  const world = globalThis as { __jsonQueryPwned?: boolean };
  world.__jsonQueryPwned = false;
  const payloads = [
    "$.store.items[?(@.x == 1); globalThis.__jsonQueryPwned = true)]",
    "$.store.items[?(constructor.constructor('globalThis.__jsonQueryPwned = true')())]",
    "$.store.items[?(@.constructor.constructor('return 1')())]",
    "$.store.items[?(1); alert(1)]",
    "$.store.items[?(globalThis.__jsonQueryPwned = true)]",
    "$.store.items[?(process.exit(1))]",
    "$.store.items[?(@.price.toString.constructor('x')())]",
    "$.store.items[?(this)]",
  ];
  for (const payload of payloads) {
    const result = runQuery(payload, DOC);
    const harmless = !result.ok || result.matches.length === 0;
    expect(harmless, `payload should not have selected anything: ${payload}`).toBeTruthy();
  }
  expect(world.__jsonQueryPwned, "no payload may run script").toBe(false);
  delete world.__jsonQueryPwned;
});

test("SECURITY: member access never reaches the prototype chain", () => {
  const doc = { items: [{ own: 1 }] };
  for (const expression of [
    "$.items[0].constructor",
    "$.items[0].__proto__",
    "$.items[0].toString",
    "$.items[0].hasOwnProperty",
    "$.constructor",
    "$.__proto__.polluted",
  ]) {
    expect(values(expression, doc), `${expression} must not resolve`).toEqual([]);
  }
  // A filter testing an inherited member finds nothing, because the member is
  // Nothing rather than a function. (`!=` against it would be *true* — RFC 9535
  // makes a missing member unequal to every value — so truthiness is the
  // assertion that actually distinguishes "absent" from "leaked".)
  expect(values("$.items[?(@.constructor)]", doc)).toEqual([]);
  expect(values("$.items[?(@.__proto__)]", doc)).toEqual([]);
});

test("SECURITY: the module source contains no evaluator", () => {
  const source = readFileSync("src/engines/json/query.ts", "utf8");
  // Strip the block comments, which discuss eval by name on purpose.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const forbidden of ["eval(", "new Function", "Function(", "setTimeout(", "setInterval(", "innerHTML"]) {
    expect(!code.includes(forbidden), `query.ts must not contain ${forbidden}`).toBeTruthy();
  }
});

test("a query that would fill the memory is stopped", () => {
  // The old page went on until the tab died, and a query can come out of a link.
  const document: Record<string, unknown> = {};
  let node = document;
  for (let i = 0; i < 300; i += 1) node = node.a = {} as Record<string, unknown>;
  for (const expression of ["$..*..*..*", "$..a..a..nothing"]) {
    const result = runQuery(expression, document);
    expect(result.ok, expression).toBe(false);
    expect(result.error.message).toMatch(/more than the page can hold/);
  }

  const list = Array.from({ length: 200_000 }, (_, id) => ({ id, price: 1 }));
  expect(runQuery("$..price", list).matches).toHaveLength(200_000);
});

test("a filter that sets each value against the whole document is stopped", () => {
  // It wrote the document out again for every value: a megabyte took minutes.
  const list = Array.from({ length: 30_000 }, (_, id) => ({ id, name: `user ${id}`, tags: ["a", "b"] }));
  const started = performance.now();
  for (const expression of ["$..*[?(@ == $)]", "filter($ == $)"]) expect(runQuery(expression, list).ok).toBe(true);
  const twins = { a: list, b: structuredClone(list), log: "x".repeat(4_000_000) };
  for (const expression of ["$.a[*][?($.a == $.b)]", "$.a[*][?($.log contains 'y')]"]) {
    expect(runQuery(expression, twins).error.message, expression).toMatch(/more than the page can hold/);
  }
  expect(performance.now() - started).toBeLessThan(5_000);
});

test("objects and lists are compared as they are written", () => {
  const document = { same: [1, { a: null, b: "x" }], list: [] as unknown[] };
  document.list = [
    [1, { a: null, b: "x" }],
    [1, { b: "x", a: null }],
    [1],
    [1, { a: null, b: "y" }],
    { 0: 1 },
    "x",
    null,
  ];
  expect(runQuery("$.list[?(@ == $.same)]", document).matches.map(({ path }: { path: unknown[] }) => path)).toEqual([
    ["list", 0],
  ]);
  expect(runQuery("$.list[?($.list contains @)]", document).matches).toHaveLength(document.list.length);
});
