import { describe, expect, it, vi } from "vitest";
import {
  addStep,
  labelOf,
  NEW_STEPS,
  runRecipe,
  type Recipe,
  type Step,
  type StepResult,
} from "@/engines/json/recipe.ts";
import { delimiterOf, recognise } from "@/engines/json/recognise.ts";
import { isSameRecipe, LONGEST_QUERY, MAX_STEPS, readRecipe, writeRecipe } from "@/engines/json/share.ts";

const recipe = (...steps: Step[]): Recipe => ({ reads: "auto", delimiter: "auto", infersTypes: true, steps });
const { repair, sort, format, minify, yaml, csv, typescript, compare } = NEW_STEPS;
const query = (expression: string): Step => ({ kind: "query", expression });

const BROKEN = `{ team: 'Platform', active: true,
  "members": [
    { "id": 1, "name": "Ada", "price": 120, },
    { "id": 2, "name": "Alan", "price": 80 },
    { "id": 3, "name": "Grace", "price": 45 }
  ] }`;
const GOOD = '{"b":2,"a":[{"z":1,"y":null}]}';

const texts = (steps: StepResult[]) => steps.map((step) => (step.status === "done" ? step.output.text() : step.status));
const last = (text: string, ...steps: Step[]) => runRecipe(text, recipe(...steps)).output?.text();

describe("runRecipe", () => {
  it("hands each step what the one above it made", () => {
    const run = runRecipe(BROKEN, recipe(repair, query("members.filter(price > 50)"), typescript));
    expect(run.steps.map(({ status }) => status)).toEqual(["done", "done", "done"]);
    expect(run.output!.format).toBe("typescript");
    expect(run.output!.text()).toContain(
      "export interface Member {\n  id: number;\n  name: string;\n  price: number;\n}",
    );
  });

  it("says what each step did", () => {
    const [repaired, asked, typed] = runRecipe(
      BROKEN,
      recipe(repair, query("members.filter(price > 50)"), typescript),
    ).steps.map((step) => (step.status === "done" ? step.detail : null));
    expect(repaired?.kind === "repair" && repaired.repairs.map(({ rule, line }) => [rule, line])).toEqual([
      ["unquoted-key", 1],
      ["single-quoted", 1],
      ["unquoted-key", 1],
      ["trailing-comma", 3],
    ]);
    if (asked?.kind !== "query") throw new Error("no query");
    expect(asked.matches.map(({ value }) => labelOf(value, asked.fields))).toEqual(["Ada, 120", "Alan, 80"]);
    expect(asked.dropped.map(({ value }) => labelOf(value, asked.fields))).toEqual(["Grace, 45"]);
    expect(typed).toEqual({ kind: "typescript", name: "Member" });
  });

  it("stops at a document it cannot read, unless the first step repairs it", () => {
    const run = runRecipe(BROKEN, recipe(sort, repair, yaml));
    expect(run.source.fault).toMatchObject({ line: 1, column: 3 });
    expect(run.source.fault!.excerpt!.caret).toMatch(/^ {2}\^$/);
    expect(texts(run.steps)).toEqual(["waiting", "waiting", "waiting"]);
    expect(run.output).toBeNull();
    expect(runRecipe(BROKEN, recipe(repair, sort)).output).not.toBeNull();
  });

  it("names what fails and pauses the steps under it", () => {
    const run = runRecipe(GOOD, recipe(sort, query("a["), yaml, minify));
    expect(run.steps.map(({ status }) => status)).toEqual(["done", "failed", "waiting", "waiting"]);
    expect(run.steps[1]).toMatchObject({ fault: { column: expect.any(Number) } });
    expect(run.output).toBeNull();

    const nothing = runRecipe(GOOD, recipe(query("a[0].nowhere"), yaml));
    expect(nothing.steps[0]).toMatchObject({
      status: "failed",
      fault: { message: "There is nothing at a[0].nowhere" },
    });
  });

  it("gives one place its value, and anything wider a list, also of none", () => {
    expect(last(GOOD, query("a[0].z"), minify)).toBe("1");
    expect(last(GOOD, query("a[*].z"), minify)).toBe("[1]");
    expect(last(GOOD, query("$..nowhere"), minify)).toBe("[]");
    expect(last(GOOD, query(""), minify)).toBe(GOOD);
  });

  it("writes every format, and reads it again where it holds data", () => {
    expect(last(GOOD, sort, minify)).toBe('{"a":[{"y":null,"z":1}],"b":2}');
    expect(last(GOOD, { ...format, indent: "tab" })).toBe(
      '{\n\t"b": 2,\n\t"a": [\n\t\t{\n\t\t\t"z": 1,\n\t\t\t"y": null\n\t\t}\n\t]\n}',
    );
    expect(last(GOOD, yaml)).toBe('b: 2\na:\n  - z: 1\n    "y": null\n');
    expect(last(GOOD, yaml, minify)).toBe(GOOD);
    expect(last(GOOD, { ...csv, delimiter: ";" })).toBe("z;y\n1;\n");
    // CSV has no lists, and the step after it works on what CSV holds.
    const list = '[{"id":1,"tags":["x","y"]}]';
    expect(JSON.parse(last(list, { ...csv, delimiter: ";" }, minify)!)).toEqual([{ id: 1, tags: expect.any(String) }]);
    const run = runRecipe(GOOD, recipe(typescript, sort));
    expect(run.steps[1]).toMatchObject({ fault: { message: expect.stringMatching(/holds no data/) } });
  });

  it("reads YAML and CSV as they are pasted", () => {
    const fromYaml = runRecipe("name: Ada\nroles:\n  - staff\n", recipe(minify));
    expect(fromYaml.source.format).toBe("yaml");
    expect(fromYaml.output!.text()).toBe('{"name":"Ada","roles":["staff"]}');
    const fromCsv = runRecipe("id;zip\n1;00123\n", recipe(minify));
    expect(fromCsv.source).toMatchObject({ format: "csv", delimiter: ";" });
    expect(fromCsv.output!.text()).toBe('[{"id":1,"zip":"00123"}]');
    const asText = runRecipe("id;zip\n1;00123\n", { ...recipe(minify), infersTypes: false });
    expect(asText.output!.text()).toBe('[{"id":"1","zip":"00123"}]');

    const broken = runRecipe("a: 1\nb: &x 2\n", recipe(minify)).source.fault!;
    expect(broken).toMatchObject({ line: 2, excerpt: { text: "b: &x 2" } });
    expect(broken.message).not.toMatch(/line \d/);
  });

  it("sets another document against this one, whatever that is written in", () => {
    const run = runRecipe(GOOD, recipe(compare), "a:\n  - y: null\n    z: 1\nb: 3\n");
    const [step] = run.steps;
    expect(step?.status === "done" && step.detail?.kind === "compare" && step.detail.comparison?.stats).toEqual({
      additions: 0,
      deletions: 0,
      modifications: 1,
    });
    // What it was given goes on, so that a step can follow.
    expect(last(GOOD, compare, minify)).toBe(GOOD);
    const other = runRecipe(GOOD, recipe(compare), '{"a": }').steps[0];
    expect(other).toMatchObject({
      fault: { message: expect.stringMatching(/^The other document cannot be read/), line: 1 },
    });
  });

  it("outlives a document nested deeper than the stack", () => {
    const deep = "[".repeat(200_000) + "]".repeat(200_000);
    expect(runRecipe(deep, recipe(sort)).source.fault!.message).toMatch(/nested too deeply/);
    expect(runRecipe(deep, recipe(repair)).output).toBeNull();
  });

  it("has nothing to say about an empty page", () => {
    const run = runRecipe("  \n", recipe(repair, minify));
    expect(run.source.fault).toBeNull();
    expect(texts(run.steps)).toEqual(["waiting", "waiting"]);
  });
});

describe("addStep", () => {
  const kinds = (steps: Step[], step: Step) => addStep(steps, step).steps.map(({ kind }) => kind);

  it("puts a step where it can work", () => {
    expect(kinds([], yaml)).toEqual(["yaml"]);
    expect(kinds([sort, yaml], repair)).toEqual(["repair", "sort", "yaml"]);
    expect(kinds([repair, yaml], query(""))).toEqual(["repair", "query", "yaml"]);
    expect(kinds([repair, sort], compare)).toEqual(["repair", "sort", "compare"]);
  });

  it("lets a step that writes a text take the place of the one at the end that did", () => {
    expect(addStep([repair, typescript], yaml)).toEqual({ steps: [repair, yaml], at: 1, replaced: "typescript" });
    expect(addStep([repair], yaml).replaced).toBeNull();
  });
});

describe("a recipe in a link", () => {
  const full: Recipe = {
    reads: "csv",
    delimiter: "\t",
    infersTypes: false,
    steps: [
      repair,
      query("a.filter(b > 1 && c == ':&=')"),
      sort,
      { ...format, indent: "4" },
      minify,
      yaml,
      { ...csv, delimiter: "|" },
      { ...typescript, name: "Row" },
      { ...compare, ignoresKeyOrder: false },
    ],
  };

  it("comes back as it was, and says what it does", () => {
    expect(readRecipe(writeRecipe(full))).toEqual(full);
    expect(writeRecipe(recipe(repair, query("members"), csv))).toBe("do=repair&do=query%3Amembers&do=csv");
    expect(isSameRecipe(full, { ...full })).toBe(true);
    expect(isSameRecipe(full, { ...full, infersTypes: true })).toBe(false);
  });

  it("holds nothing of the document", () => {
    const run = runRecipe(BROKEN, recipe(repair, query("members.filter(price > 50)"), typescript));
    expect(run.output).not.toBeNull();
    expect(writeRecipe(recipe(repair, query("members.filter(price > 50)"), typescript))).not.toMatch(
      /Ada|Platform|Member\b/,
    );
  });

  it("takes only what it knows from a link", () => {
    expect(readRecipe("?x=1")).toBeNull();
    expect(readRecipe("?do=__proto__&do=toString&do=eval:1&do=sort&do=format:9&do=csv:x&read=exe&cells=9")).toEqual(
      recipe(sort, format, csv),
    );
    expect(readRecipe(`?do=query:${"a".repeat(LONGEST_QUERY + 1)}`)).toBeNull();
    expect(readRecipe(`?${"do=sort&".repeat(500)}`)!.steps).toHaveLength(MAX_STEPS);
  });
});

describe("recognise", () => {
  it.each([
    [
      "json",
      '{"a":1}',
      "[1, 2]",
      "  {a: 1}",
      '"text"',
      "42",
      "-1.5e3",
      "true",
      "null",
      "// note\n{}",
      "/* note */ []",
      "",
    ],
    ["yaml", "a: 1", "- 1\n- 2", "# note\nname: Ada, the first\nage: 3", "---\na: 1", "a:\n  b: 1"],
    ["csv", "id,name\n1,Ada\n", "a;b\r\n1;2\r\n", "a\tb\n1\t2", 'id,"a, b"\n1,"c, d"\n', "a|b|c\n1|2|3\n\n"],
  ])("%s", (format, ...examples) => {
    for (const example of examples) expect(recognise(example), example).toBe(format);
  });

  it("finds a delimiter only where every row has as many cells", () => {
    expect(delimiterOf("a,b;c\n1,2;3")).toBe(",");
    expect(delimiterOf("a,b;c\n1;3")).toBe(";");
    expect(delimiterOf("Dear all, this\nis a letter")).toBeNull();
    const long = `id,name\n${"1,Ada\n".repeat(10_000)}`;
    expect(delimiterOf(long)).toBe(",");
  });
});

describe("labelOf", () => {
  it("names a value in a few words", () => {
    expect(labelOf({ id: 7, title: "Dune", pages: 412 }, ["pages"])).toBe("Dune, 412");
    expect(labelOf({ a: { b: 1 } })).toBe("1 member");
    expect(labelOf([1, 2])).toBe("2 items");
    expect(labelOf("x".repeat(60))).toHaveLength(40);
    expect(labelOf(null)).toBe("null");
  });
});

describe("a document that is too much", () => {
  const recipe = (...steps: Step[]): Recipe => ({ reads: "auto", delimiter: "auto", infersTypes: true, steps });
  const faultOf = (document: string, ...steps: Step[]) => {
    const last = runRecipe(document, recipe(...steps)).steps.at(-1)!;
    return last.status === "failed" ? last.fault.message : last.status;
  };

  it("stops a query whose answer holds the same values over and over", () => {
    const nested = (depth: number, inside: unknown): unknown =>
      depth === 0 ? inside : { next: nested(depth - 1, inside) };
    const document = JSON.stringify(nested(60, "x".repeat(500_000)));
    expect(faultOf(document, { kind: "query", expression: "$..*" })).toBe(
      "This query finds more than the page can hold",
    );
    expect(faultOf(document, { kind: "query", expression: "$" })).toBe("done");
  });

  it("says so when its result cannot be written, in the words of any browser", () => {
    const spy = vi.spyOn(JSON, "stringify").mockImplementation(() => {
      throw new RangeError("Invalid string length");
    });
    expect(faultOf('{"a": "b"}', NEW_STEPS.sort)).toBe("What this writes is too long for the page");
    spy.mockImplementation(() => {
      throw Object.assign(new Error("too much recursion"), { name: "InternalError" });
    });
    expect(faultOf('{"a": "b"}', NEW_STEPS.sort)).toBe("This document is nested too deeply to work with");
    spy.mockRestore();
  });
});
