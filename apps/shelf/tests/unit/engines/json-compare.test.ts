// The replaced page's tests (frontend/tests/json-compare.test.js, until 2026-12-30), then what this one adds.
// Cover for /json's Compare tab.
//
// The point of it is the one thing /diff documents as its own limitation:
// "two JSON documents that differ just in key order are reported as
// different." That is correct for a text diff and wrong for JSON, so the
// first test here is the whole reason the tab exists.

import * as compare from "@/engines/json/compare.ts";
import { loose } from "./ported.ts";

const canonicalise = loose(compare.canonicalise);
const compareDocuments = loose(compare.compareDocuments);
const compareRows = loose(compare.compareRows);

test("key order is not a difference", () => {
  const left = '{"b":2,"a":1,"nested":{"z":1,"y":2}}';
  const right = '{"a":1,"nested":{"y":2,"z":1},"b":2}';
  const result = compareDocuments(left, right);
  expect(result.ok).toBe(true);
  expect(result.identical, "the whole reason this tab exists").toBe(true);
});

test("with the switch off, key order is reported", () => {
  const result = compareDocuments('{"b":2,"a":1}', '{"a":1,"b":2}', { ignoreKeyOrder: false });
  expect(result.identical).toBe(false);
});

test("array order IS a difference - it means something in JSON", () => {
  const result = compareDocuments('{"xs":[1,2,3]}', '{"xs":[3,2,1]}');
  expect(result.identical).toBe(false);
});

test("a real difference is still reported, with counts", () => {
  const result = compareDocuments('{"a":1,"b":2}', '{"a":1,"b":3}');
  expect(result.identical).toBe(false);
  expect(result.stats.modifications).toBe(1);
});

test("an added key counts as an addition, not a modification", () => {
  const result = compareDocuments('{"a":1}', '{"a":1,"b":2}');
  expect(result.stats.additions >= 1).toBe(true);
});

test("whitespace and indentation are never a difference", () => {
  const left = '{"a":1,"b":[1,2]}';
  const right = '{\n  "a" : 1,\n\n  "b" : [ 1,\n 2 ]\n}';
  expect(compareDocuments(left, right).identical).toBe(true);
  // And with key order honoured, formatting alone still is not a difference.
  expect(compareDocuments(left, right, { ignoreKeyOrder: false }).identical).toBe(true);
});

test("a document that does not parse is reported, not thrown", () => {
  const badLeft = compareDocuments("{not json", "{}");
  expect(badLeft.ok).toBe(false);
  expect(badLeft.leftError).toBeTruthy();
  expect(badLeft.rightError).toBe(null);

  const badRight = compareDocuments("{}", "[1,2,");
  expect(badRight.ok).toBe(false);
  expect(badRight.rightError).toBeTruthy();
});

test("canonical text sorts keys at every depth and leaves arrays alone", () => {
  const text = canonicalise({ b: 1, a: { d: 4, c: [{ f: 6, e: 5 }] } });
  expect(text.indexOf('"a"') < text.indexOf('"b"')).toBe(true);
  expect(text.indexOf('"c"') < text.indexOf('"d"')).toBe(true);
  expect(text.indexOf('"e"') < text.indexOf('"f"')).toBe(true);
  expect(JSON.parse(canonicalise([3, 1, 2]))).toEqual([3, 1, 2]);
});

test("null survives canonicalisation as null, not as an empty object", () => {
  expect(canonicalise({ a: null })).toBe('{\n  "a": null\n}');
});

test("rows carry a hunk header, both line numbers, and the line text", () => {
  const result = compareDocuments('{"a":1,"b":2}', '{"a":9,"b":2}');
  const rows = compareRows(result.result);

  expect(rows[0].type).toBe("hunk");
  expect(rows[0].text).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@$/);

  const removed = rows.find((r: compare.CompareRow) => r.type === "delete");
  const added = rows.find((r: compare.CompareRow) => r.type === "insert");
  expect(removed.text).toMatch(/"a": 1/);
  expect(added.text).toMatch(/"a": 9/);
  expect(removed.right, "a removed line has no right-hand number").toBe(null);
  expect(added.left).toBe(null);
});

test("identical documents produce no rows at all", () => {
  const result = compareDocuments('{"a":1}', '{"a":1}');
  expect(compareRows(result.result)).toEqual([]);
});

test("the row cap is honoured, so a huge pair cannot freeze the tab", () => {
  const left = JSON.stringify(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, i])));
  const right = JSON.stringify(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, i + 1])));
  const result = compareDocuments(left, right);
  expect(compareRows(result.result, { maxRows: 25 }).length <= 25).toBe(true);
});

test("a member called __proto__ is compared like any other", () => {
  const compared = compareDocuments('{"__proto__":1}', '{"__proto__":2}');
  expect(compared.identical).toBe(false);
  expect(compared.stats).toEqual({ additions: 0, deletions: 0, modifications: 1 });
});
