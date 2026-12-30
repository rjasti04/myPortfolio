/**
 * A recipe: what is pasted, then steps that each work on what the one above hands on.
 *
 * A step that fails says where, and those under it wait. A recipe holds settings only,
 * never a document, which is what lets it be saved and shared.
 */

import { compareValues, type Comparison } from "./compare.ts";
import { fromCsv, toCsv } from "./csv.ts";
import {
  describeValue,
  excerptAt,
  formatJson,
  minifyJson,
  parseJson,
  repairJson,
  type Excerpt,
  type Repair,
} from "./parser.ts";
import { childrenOf, evaluate, parseQuery, runQuery, type JsonPath, type Match, type ParsedQuery } from "./query.ts";
import { delimiterOf, recognise, type DataFormat, type Delimiter } from "./recognise.ts";
import { toTypeScript } from "./typescript.ts";
import { fitsIn, isObject, sortKeys, type Json } from "./value.ts";
import { fromYaml, toYaml } from "./yaml.ts";

export const INDENTS = ["2", "4", "tab"] as const;
export type IndentName = (typeof INDENTS)[number];

export type Step =
  | { kind: "repair" }
  | { kind: "query"; expression: string }
  | { kind: "sort" }
  | { kind: "format"; indent: IndentName }
  | { kind: "minify" }
  | { kind: "yaml" }
  | { kind: "csv"; delimiter: Delimiter }
  /** No name leaves it to the page, which takes it from the query above. */
  | { kind: "typescript"; name: string }
  | { kind: "compare"; ignoresKeyOrder: boolean };

export type StepKind = Step["kind"];

export interface Recipe {
  /** How the document is read; "auto" recognises it. */
  reads: DataFormat | "auto";
  delimiter: Delimiter | "auto";
  /** CSV cells that are numbers, true or false become so. */
  infersTypes: boolean;
  steps: Step[];
}

export const NEW_STEPS: { [Kind in StepKind]: Extract<Step, { kind: Kind }> } = {
  repair: { kind: "repair" },
  query: { kind: "query", expression: "" },
  sort: { kind: "sort" },
  format: { kind: "format", indent: "2" },
  minify: { kind: "minify" },
  yaml: { kind: "yaml" },
  csv: { kind: "csv", delimiter: "," },
  typescript: { kind: "typescript", name: "" },
  compare: { kind: "compare", ignoresKeyOrder: true },
};

/** The steps that write a text out. The others hand on data. */
const WRITES: ReadonlySet<StepKind> = new Set(["format", "minify", "yaml", "csv", "typescript"]);

/**
 * Where a new step goes. Repairing comes first, since the rest cannot read a broken document.
 * Something that writes a text takes the place of one at the end that does, and the
 * others go in above it.
 */
export function addStep(steps: readonly Step[], step: Step): { steps: Step[]; at: number; replaced: StepKind | null } {
  const last = steps.at(-1);
  const isWritten = last !== undefined && WRITES.has(last.kind);
  const at = step.kind === "repair" ? 0 : isWritten ? steps.length - 1 : steps.length;
  const replaced = isWritten && WRITES.has(step.kind) ? last.kind : null;
  return { steps: steps.toSpliced(at, replaced ? 1 : 0, step), at, replaced };
}

export type OutputFormat = DataFormat | "typescript";

export interface Fault {
  message: string;
  line: number | null;
  column: number | null;
  excerpt: Excerpt | null;
}

/** What one step hands to the next: a text, and the data in it where it has been read. */
export interface Output {
  format: OutputFormat;
  /** Written when it is first asked for: most are only passed on. */
  text: () => string;
  value?: Json;
  delimiter?: Delimiter;
}

export interface Source {
  format: DataFormat;
  /** Set for CSV. */
  delimiter: Delimiter | null;
  output: Output;
  /** Null for an empty page, and for one that cannot be read. */
  stats: ReturnType<typeof describeValue> | null;
  fault: Fault | null;
}

/** What a step has to say besides what it hands on. */
export type Detail =
  | { kind: "repair"; repairs: Repair[] }
  | { kind: "query"; input: Json; matches: Match[]; dropped: Match[]; fields: string[] }
  | { kind: "csv"; rows: number; columns: number; sourceKey: string | null }
  | { kind: "typescript"; name: string }
  | { kind: "compare"; comparison: Extract<Comparison, { ok: true }> | null };

export type StepResult =
  | { status: "done"; output: Output; detail: Detail | null }
  | { status: "failed"; fault: Fault }
  | { status: "waiting" };

export interface Run {
  source: Source;
  steps: StepResult[];
  /** What the last step hands over. Null while something above it fails, or with nothing pasted. */
  output: Output | null;
}

class StepError extends Error {
  readonly fault: Fault;

  constructor(fault: Partial<Fault> & { message: string }) {
    super(fault.message);
    this.fault = { line: null, column: null, excerpt: null, ...fault };
  }
}

function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

const data = (value: Json): Output => ({ format: "json", value, text: once(() => formatJson(value)) });

/** The data in a text, or the reason why it cannot be read. */
function read(text: string, format: DataFormat, delimiter: Delimiter, infersTypes: boolean): Json {
  if (format === "json") {
    const parsed = parseJson(text);
    if (!parsed.ok) throw new StepError(parsed.error);
    return parsed.value;
  }
  if (format === "yaml") {
    const parsed = fromYaml(text);
    if (parsed.ok) return parsed.value;
    const { line } = parsed.error;
    const offset = line === null ? 0 : text.split("\n", line - 1).join("\n").length + (line > 1 ? 1 : 0);
    // The engine ends its sentence with the line, which is shown on its own.
    const message = parsed.error.message.replace(/ \(line \d+\)$/, "");
    throw new StepError({ message, line, excerpt: line === null ? null : excerptAt(text, offset) });
  }
  const parsed = fromCsv(text, { delimiter, inferTypes: infersTypes });
  if (!parsed.ok) throw new StepError({ message: parsed.error });
  return parsed.value;
}

function valueOf(input: Output): Json {
  if (input.value !== undefined) return input.value;
  if (input.format === "typescript") {
    throw new StepError({ message: "The step above writes TypeScript, which holds no data. Move this step above it" });
  }
  return read(input.text(), input.format, input.delimiter ?? ",", true);
}

/** A query that can match one place at most, so that its answer is that value and not a list of one. */
const isSinglePath = (ast: NonNullable<ParsedQuery["ast"]>) =>
  ast.every(({ type }) => type === "child" || type === "index");

/** The members a filter looks at, as in `price` for `filter(price > 50)`. */
function fieldsIn(node: unknown): string[] {
  if (typeof node !== "object" || node === null) return [];
  const { type, root, steps } = node as { type?: string; root?: string; steps?: JsonPath };
  if (type === "path") return root === "current" && typeof steps?.[0] === "string" ? [steps[0]] : [];
  return Object.values(node).flatMap(fieldsIn);
}

/** Characters. A file holds 5 MB at most, and `$..*` finds each value again under all it lies in. */
const LONGEST_FOUND = 25_000_000;

function query(expression: string, input: Json): { value: Json; detail: Detail } {
  const parsed = parseQuery(expression);
  if (!parsed.ok) throw new StepError(parsed.error);
  const result = runQuery(expression, input);
  if (!result.ok) throw new StepError(result.error);
  const { matches } = result;

  const last = parsed.ast.at(-1);
  let dropped: Match[] = [];
  let fields: string[] = [];
  if (last?.type === "filter") {
    const kept = new Set(matches.map(({ path }) => JSON.stringify(path)));
    dropped = evaluate(parsed.ast.slice(0, -1), input)
      .flatMap(({ path, value }) => childrenOf(value).map(([key, child]) => ({ path: [...path, key], value: child })))
      .filter(({ path }) => !kept.has(JSON.stringify(path)));
    fields = [...new Set(fieldsIn(last.expr))];
  }
  if (isSinglePath(parsed.ast)) {
    if (!matches.length) throw new StepError({ message: `There is nothing at ${expression.trim()}` });
    return { value: matches[0]!.value, detail: { kind: "query", input, matches, dropped, fields } };
  }
  const found = matches.map(({ value }) => value);
  // `$..*..*` names a value once for every one it lies in.
  if (!fitsIn(found, LONGEST_FOUND)) throw new StepError({ message: "This query finds more than the page can hold" });
  return { value: found, detail: { kind: "query", input, matches, dropped, fields } };
}

/** `Member` for `$.team.members[0]`: the last name in the query above, as one of its kind. */
function nameFrom(steps: readonly Step[]): string {
  const expression = steps.findLast((step) => step.kind === "query")?.expression ?? "";
  const parsed = parseQuery(expression);
  const names = parsed.ok ? parsed.ast.flatMap((part) => ("name" in part && part.name ? [part.name] : [])) : [];
  const name = names.at(-1);
  if (!name) return "Root";
  const words = name
    .replace(/ies$/, "y")
    .replace(/([^s])s$/, "$1")
    .match(/[A-Za-z0-9]+/g) ?? ["Root"];
  const joined = words.map((word) => word[0]!.toUpperCase() + word.slice(1)).join("");
  return /^\d/.test(joined) ? `N${joined}` : joined;
}

function perform(step: Step, input: Output, above: readonly Step[], other: string): StepResult & { status: "done" } {
  const done = (output: Output, detail: Detail | null = null) => ({ status: "done", output, detail }) as const;
  switch (step.kind) {
    case "repair": {
      if (input.value !== undefined) return done(input, { kind: "repair", repairs: [] });
      if (input.format !== "json") return done(data(valueOf(input)), { kind: "repair", repairs: [] });
      const repaired = repairJson(input.text());
      if (!repaired.ok) throw new StepError(repaired.error);
      return done(data(repaired.value), { kind: "repair", repairs: repaired.repairs });
    }
    case "query": {
      const { value, detail } = query(step.expression, valueOf(input));
      return done(data(value), detail);
    }
    case "sort":
      return done(data(sortKeys(valueOf(input))));
    case "format": {
      const value = valueOf(input);
      const text = formatJson(value, { indent: step.indent === "tab" ? "tab" : Number(step.indent) });
      return done({ format: "json", value, text: () => text });
    }
    case "minify": {
      const value = valueOf(input);
      const text = minifyJson(value);
      return done({ format: "json", value, text: () => text });
    }
    case "yaml": {
      const value = valueOf(input);
      const text = toYaml(value);
      return done({ format: "yaml", value, text: () => text });
    }
    case "csv": {
      const written = toCsv(valueOf(input), { delimiter: step.delimiter });
      if (!written.ok) throw new StepError({ message: written.error });
      const { text, rows, columns, sourceKey } = written;
      // Without its value: what CSV cannot hold is gone, and the next step has to see that.
      return done(
        { format: "csv", text: () => text, delimiter: step.delimiter },
        { kind: "csv", rows, columns: columns.length, sourceKey },
      );
    }
    case "typescript": {
      const value = valueOf(input);
      const name = step.name.trim() || nameFrom(above);
      const text = toTypeScript(value, name);
      return done({ format: "typescript", text: () => text }, { kind: "typescript", name });
    }
    case "compare": {
      const value = valueOf(input);
      if (other.trim() === "") return done(data(value), { kind: "compare", comparison: null });
      let otherValue: Json;
      try {
        otherValue = read(other, recognise(other), delimiterOf(other) ?? ",", true);
      } catch (error) {
        if (!(error instanceof StepError)) throw error;
        throw new StepError({ ...error.fault, message: `The other document cannot be read: ${error.message}` });
      }
      const comparison = compareValues(value, otherValue, { ignoreKeyOrder: step.ignoresKeyOrder });
      return done(data(value), { kind: "compare", comparison });
    }
  }
}

/** What Chrome and Safari throw when they run out of stack or a text grows too long, and what Firefox does. */
const isOutOfRoom = (error: unknown): error is Error =>
  error instanceof RangeError || (error instanceof Error && error.name === "InternalError");

/** A document nested thousands of levels deep runs out of stack somewhere. The page has to outlive it. */
function guarded<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (!isOutOfRoom(error)) throw error;
    const isText = /string length|allocation size|out of memory/i.test(error.message);
    throw new StepError({
      message: isText ? "What this writes is too long for the page" : "This document is nested too deeply to work with",
    });
  }
}

const faultOf = (error: unknown): Fault => {
  if (error instanceof StepError) return error.fault;
  throw error;
};

function readSource(text: string, recipe: Recipe): Source {
  const format = recipe.reads === "auto" ? recognise(text) : recipe.reads;
  const delimiter =
    format !== "csv" ? null : recipe.delimiter === "auto" ? (delimiterOf(text) ?? ",") : recipe.delimiter;
  const output: Output = { format, text: () => text, ...(delimiter && { delimiter }) };
  if (text.trim() === "") return { format, delimiter, output, stats: null, fault: null };
  try {
    return guarded(() => {
      const value = read(text, format, delimiter ?? ",", recipe.infersTypes);
      return { format, delimiter, output: { ...output, value }, stats: describeValue(value), fault: null };
    });
  } catch (error) {
    return { format, delimiter, output, stats: null, fault: faultOf(error) };
  }
}

/** Runs the steps on a document. `other` is the document a Compare step sets against it. */
export function runRecipe(text: string, recipe: Recipe, other = ""): Run {
  const source = readSource(text, recipe);
  const steps: StepResult[] = [];
  // A broken document can still go into a step that repairs it.
  const isReadable = source.fault === null || (recipe.steps[0]?.kind === "repair" && source.format === "json");
  let output: Output | null = text.trim() !== "" && isReadable ? source.output : null;
  for (const [index, step] of recipe.steps.entries()) {
    if (!output) {
      steps.push({ status: "waiting" });
      continue;
    }
    const input = output;
    try {
      const result = guarded(() => {
        const result = perform(step, input, recipe.steps.slice(0, index), other);
        // The last step is shown written out, and writing can fail as well.
        if (index === recipe.steps.length - 1 && step.kind !== "compare") result.output.text();
        return result;
      });
      steps.push(result);
      output = result.output;
    } catch (error) {
      steps.push({ status: "failed", fault: faultOf(error) });
      output = null;
    }
  }
  return { source, steps, output };
}

/** A few words for a value, as `Ada, 120`: what it is called, then the members the query asked about. */
export function labelOf(value: Json, fields: readonly string[] = []): string {
  const short = (part: Json) => {
    const text = typeof part === "string" ? part : JSON.stringify(part);
    return text.length > 40 ? `${text.slice(0, 39)}…` : text;
  };
  if (Array.isArray(value)) return value.length === 1 ? "1 item" : `${value.length} items`;
  if (!isObject(value)) return short(value);
  const isPlain = (key: string) => Object.hasOwn(value, key) && (typeof value[key] !== "object" || value[key] === null);
  const name = ["name", "title", "label", "id", "key", ...Object.keys(value)].find(isPlain);
  const shown = [...new Set([...(name === undefined ? [] : [name]), ...fields.filter(isPlain)])];
  const size = Object.keys(value).length;
  if (!shown.length) return size === 1 ? "1 member" : `${size} members`;
  return shown.map((key) => short(value[key]!)).join(", ");
}
