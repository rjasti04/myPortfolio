/**
 * JSONPath, dot paths and `filter(...)` over a document.
 *
 * A filter is read into a tree and walked by a `switch`. Nothing here evaluates text as
 * code: the page's policy forbids it, and a query can come out of a link. Members are
 * looked up on the object itself, so `@.constructor` is missing, as it should be.
 *
 * Read: `$`, `.name`, `['name']`, `[n]`, `[-n]`, `[start:end:step]`, `[*]`, `..name`, `..*`
 * and `[?(…)]` with `||`, `&&`, `!`, the comparisons, `contains`, `startsWith` and
 * `endsWith`. Left out: `[(…)]`, which needs an evaluator, and RFC 9535's functions.
 */

import { hasOwn, isObject, type Json } from "./value.ts";

const MISSING = Symbol("missing");
type Found = Json | typeof MISSING;

type Step = string | number;
export type JsonPath = Step[];

export interface Match {
  path: JsonPath;
  value: Json;
}

export interface QueryError {
  message: string;
  column: number;
}

type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=" | "contains" | "startsWith" | "endsWith";

type Expression =
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "path"; root: "root" | "current"; steps: Step[] }
  | { type: "not"; operand: Expression }
  | { type: "and" | "or"; left: Expression; right: Expression }
  | { type: "compare"; op: CompareOp; left: Expression; right: Expression };

type Segment =
  | { type: "child"; name: string }
  | { type: "index"; index: number }
  | { type: "slice"; start: number | null; end: number | null; step: number | null }
  | { type: "wildcard" }
  | { type: "descendant"; name: string | null }
  | { type: "filter"; expr: Expression };

export type ParsedQuery = { ok: true; ast: Segment[]; error: null } | { ok: false; ast: null; error: QueryError };

/** Own enumerable properties only — never the prototype chain. */
function getMember(node: Found, key: string): Found {
  if (node === MISSING || node === null || typeof node !== "object" || !hasOwn(node, key)) return MISSING;
  // An array has its indexes, and `length`, as members of its own.
  return (node as Record<string, Json>)[key]!;
}

/** Normalise a possibly-negative array index; returns -1 when out of range. */
function resolveIndex(length: number, raw: number): number {
  const index = raw < 0 ? length + raw : raw;
  return index >= 0 && index < length ? index : -1;
}

class QuerySyntaxError extends Error {
  readonly column: number;

  constructor(message: string, column: number) {
    super(message);
    this.name = "QuerySyntaxError";
    this.column = column;
  }
}

/* -------------------------------------------------------------------------
   Expression parser (filters)
   ------------------------------------------------------------------------- */

const WORD_OPERATORS = ["contains", "startsWith", "endsWith"] as const;

/**
 */
function parseExpression(src: string, base: number, bareNames: boolean): Expression {
  let i = 0;

  const fail: (message: string) => never = (message) => {
    throw new QuerySyntaxError(message, base + i + 1);
  };
  const ws = () => {
    while (i < src.length && /\s/.test(src[i]!)) i += 1;
  };
  const eat = (token: string) => {
    ws();
    if (src.startsWith(token, i)) {
      i += token.length;
      return true;
    }
    return false;
  };

  function readQuoted() {
    const quote = src[i];
    i += 1;
    let out = "";
    while (i < src.length && src[i] !== quote) {
      if (src[i] === "\\" && i + 1 < src.length) {
        out += src[i + 1];
        i += 2;
        continue;
      }
      out += src[i];
      i += 1;
    }
    if (src[i] !== quote) fail("Unterminated string in filter expression");
    i += 1;
    return out;
  }

  /** A path operand: `@`, `$`, or (in sugar mode) a bare name. */
  function readPathOperand(): Expression | null {
    ws();
    let root: "root" | "current";
    if (src[i] === "@") {
      root = "current";
      i += 1;
    } else if (src[i] === "$") {
      root = "root";
      i += 1;
    } else if (bareNames && /[A-Za-z_]/.test(src[i] ?? "")) {
      root = "current";
    } else {
      return null;
    }
    const steps: Step[] = [];
    for (;;) {
      if (src[i] === ".") {
        i += 1;
        const start = i;
        while (i < src.length && /[A-Za-z0-9_$-]/.test(src[i]!)) i += 1;
        if (i === start) fail("Expected a property name after '.'");
        steps.push(src.slice(start, i));
        continue;
      }
      if (src[i] === "[") {
        i += 1;
        ws();
        if (src[i] === '"' || src[i] === "'") {
          steps.push(readQuoted());
        } else {
          const start = i;
          if (src[i] === "-") i += 1;
          while (i < src.length && /[0-9]/.test(src[i]!)) i += 1;
          if (i === start) fail("Expected an index or quoted key inside '[' ']'");
          steps.push(Number(src.slice(start, i)));
        }
        ws();
        if (src[i] !== "]") fail("Expected ']'");
        i += 1;
        continue;
      }
      // Bare-name sugar consumes its first identifier here.
      if (steps.length === 0 && bareNames && root === "current" && /[A-Za-z_]/.test(src[i] ?? "")) {
        const start = i;
        while (i < src.length && /[A-Za-z0-9_$-]/.test(src[i]!)) i += 1;
        steps.push(src.slice(start, i));
        continue;
      }
      break;
    }
    return { type: "path", root, steps };
  }

  function primary(): Expression {
    ws();
    if (eat("(")) {
      const inner = orExpr();
      if (!eat(")")) fail("Expected ')'");
      return inner;
    }
    if (src[i] === '"' || src[i] === "'") return { type: "literal", value: readQuoted() };

    // Keywords before paths, so `true` is not read as a bare name.
    for (const [word, value] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (src.startsWith(word, i) && !/[A-Za-z0-9_$]/.test(src[i + word.length] ?? "")) {
        i += word.length;
        return { type: "literal", value };
      }
    }
    if (/[-0-9]/.test(src[i] ?? "") && !(src[i] === "-" && !/[0-9.]/.test(src[i + 1] ?? ""))) {
      const start = i;
      if (src[i] === "-") i += 1;
      while (i < src.length && /[0-9.eE+-]/.test(src[i]!)) i += 1;
      const value = Number(src.slice(start, i));
      if (Number.isNaN(value)) fail(`Invalid number ${src.slice(start, i)}`);
      return { type: "literal", value };
    }
    const path = readPathOperand();
    if (path) return path;
    return fail(
      src[i] === undefined
        ? "Unexpected end of filter expression"
        : `Unexpected ${JSON.stringify(src[i])} in filter expression`,
    );
  }

  function unary(): Expression {
    ws();
    if (src[i] === "!" && src[i + 1] !== "=") {
      i += 1;
      return { type: "not", operand: unary() };
    }
    return primary();
  }

  function comparison(): Expression {
    const left = unary();
    ws();
    for (const op of ["==", "!=", "<=", ">=", "<", ">"] as const) {
      if (src.startsWith(op, i)) {
        i += op.length;
        return { type: "compare", op, left, right: unary() };
      }
    }
    for (const op of WORD_OPERATORS) {
      if (src.startsWith(op, i) && !/[A-Za-z0-9_$]/.test(src[i + op.length] ?? "")) {
        i += op.length;
        return { type: "compare", op, left, right: unary() };
      }
    }
    return left;
  }

  function andExpr(): Expression {
    let node = comparison();
    for (;;) {
      ws();
      if (src.startsWith("&&", i)) {
        i += 2;
        node = { type: "and", left: node, right: comparison() };
        continue;
      }
      return node;
    }
  }

  function orExpr(): Expression {
    let node = andExpr();
    for (;;) {
      ws();
      if (src.startsWith("||", i)) {
        i += 2;
        node = { type: "or", left: node, right: andExpr() };
        continue;
      }
      return node;
    }
  }

  const ast = orExpr();
  ws();
  if (i < src.length) fail(`Unexpected ${JSON.stringify(src[i])} after the filter expression`);
  return ast;
}

/* -------------------------------------------------------------------------
   Expression evaluation
   ------------------------------------------------------------------------- */

function resolvePath(node: Extract<Expression, { type: "path" }>, root: Json, current: Json): Found {
  let value: Found = node.root === "root" ? root : current;
  for (const step of node.steps) {
    if (value === MISSING) return MISSING;
    if (typeof step === "number") {
      if (!Array.isArray(value)) return MISSING;
      const index = resolveIndex(value.length, step);
      if (index === -1) return MISSING;
      value = value[index]!;
      continue;
    }
    value = getMember(value, step);
  }
  return value;
}

/** Counts what a filter goes through, and stops one that goes through too much. */
type Charge = (steps: number) => void;

/** Characters looked at for one step. */
const PER_STEP = 16;

/** Two values are equal when they are written the same, so the order of an object's keys counts. */
function looseEquals(a: Found, b: Found, charge: Charge): boolean {
  charge(1);
  if (a === MISSING || b === MISSING) return a === b;
  if (typeof a === "string" && typeof b === "string") {
    if (a.length !== b.length) return false;
    charge(a.length / PER_STEP);
  }
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => looseEquals(item, b[index]!, charge));
  }
  const [keys, others] = [Object.keys(a), Object.keys(b)];
  charge(keys.length + others.length);
  if (keys.length !== others.length) return false;
  return keys.every((key, index) => key === others[index] && looseEquals(a[key]!, b[key]!, charge));
}

function evaluateExpression(node: Expression, root: Json, current: Json, charge: Charge): Found {
  charge(1);
  switch (node.type) {
    case "literal":
      return node.value;
    case "path":
      return resolvePath(node, root, current);
    case "not":
      return !truthy(evaluateExpression(node.operand, root, current, charge));
    case "and":
      return (
        truthy(evaluateExpression(node.left, root, current, charge)) &&
        truthy(evaluateExpression(node.right, root, current, charge))
      );
    case "or":
      return (
        truthy(evaluateExpression(node.left, root, current, charge)) ||
        truthy(evaluateExpression(node.right, root, current, charge))
      );
    case "compare": {
      const left = evaluateExpression(node.left, root, current, charge);
      const right = evaluateExpression(node.right, root, current, charge);
      switch (node.op) {
        case "==":
          return looseEquals(left, right, charge);
        case "!=":
          return !looseEquals(left, right, charge);
        case "contains":
          if (typeof left === "string") {
            charge(left.length / PER_STEP);
            return typeof right === "string" && left.includes(right);
          }
          if (Array.isArray(left)) return left.some((item) => looseEquals(item, right, charge));
          return false;
        case "startsWith":
          return typeof left === "string" && typeof right === "string" && left.startsWith(right);
        case "endsWith":
          return typeof left === "string" && typeof right === "string" && left.endsWith(right);
        default: {
          // Ordering comparisons are only meaningful between two numbers or
          // two strings; a missing operand is never ordered.
          if (left === MISSING || right === MISSING) return false;
          const comparable =
            (typeof left === "number" && typeof right === "number") ||
            (typeof left === "string" && typeof right === "string");
          if (!comparable) return false;
          if (node.op === "<") return left < right;
          if (node.op === "<=") return left <= right;
          if (node.op === ">") return left > right;
          return left >= right;
        }
      }
    }
  }
}

function truthy(value: Found): boolean {
  if (value === MISSING || value === null || value === false) return false;
  if (value === "") return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  return true;
}

/* -------------------------------------------------------------------------
   Path parser
   ------------------------------------------------------------------------- */

/**
 * Parse a query into a segment list.
 *
 * Accepts `$`-rooted JSONPath, bare dot-notation (`items[0].id`), and
 * `filter(expr)` sugar, which is exactly `$[?(expr)]` with bare names allowed.
 */
export function parseQuery(expression: string): ParsedQuery {
  const src = expression.trim();
  if (src === "" || src === "$") return { ok: true, ast: [], error: null };

  try {
    const sugar = /^filter\s*\(/i.exec(src);
    if (sugar) {
      if (!src.endsWith(")")) throw new QuerySyntaxError("Expected ')' to close filter(...)", src.length);
      const inner = src.slice(sugar[0].length, -1);
      const expr = parseExpression(inner, sugar[0].length, true);
      return { ok: true, ast: [{ type: "filter", expr }], error: null };
    }
    return { ok: true, ast: parseSegments(src), error: null };
  } catch (error) {
    if (!(error instanceof QuerySyntaxError)) throw error;
    return { ok: false, ast: null, error: { message: error.message, column: error.column } };
  }
}

function parseSegments(src: string): Segment[] {
  let i = 0;
  const segments: Segment[] = [];
  const fail: (message: string) => never = (message) => {
    throw new QuerySyntaxError(message, i + 1);
  };

  if (src[i] === "$") i += 1;

  const readName = () => {
    const start = i;
    while (i < src.length && /[A-Za-z0-9_$-]/.test(src[i]!)) i += 1;
    if (i === start) fail("Expected a property name");
    return src.slice(start, i);
  };

  /**
   * `filter(...)` as a chained segment, so `items.filter(price > 50)` reads the
   * way people expect rather than forcing `$.items[?(@.price > 50)]`. A document
   * with a property genuinely named `filter` reaches it as `['filter']`.
   */
  const readFilterCall = (): Segment => {
    const start = i + 1;
    let depth = 1;
    let quote: string | null = null;
    i += 1;
    while (i < src.length) {
      const c = src[i];
      if (quote) {
        if (c === "\\") i += 1;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === "(") {
        depth += 1;
      } else if (c === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
      i += 1;
    }
    if (src[i] !== ")") fail("Expected ')' to close filter(...)");
    const inner = src.slice(start, i);
    i += 1;
    return { type: "filter", expr: parseExpression(inner, start, true) };
  };

  // A leading bare name: `items[0].id` means `$.items[0].id`.
  if (/[A-Za-z_$]/.test(src[i] ?? "")) {
    const name = readName();
    segments.push(name === "filter" && src[i] === "(" ? readFilterCall() : { type: "child", name });
  }

  while (i < src.length) {
    if (src.startsWith("..", i)) {
      i += 2;
      if (src[i] === "*") {
        i += 1;
        segments.push({ type: "descendant", name: null });
        continue;
      }
      if (src[i] === "[") continue; // `..[0]` — the bracket handler picks it up
      segments.push({ type: "descendant", name: readName() });
      continue;
    }
    if (src[i] === ".") {
      i += 1;
      if (src[i] === "*") {
        i += 1;
        segments.push({ type: "wildcard" });
        continue;
      }
      const name = readName();
      segments.push(name === "filter" && src[i] === "(" ? readFilterCall() : { type: "child", name });
      continue;
    }
    if (src[i] === "[") {
      i += 1;
      while (i < src.length && /\s/.test(src[i]!)) i += 1;

      if (src[i] === "*") {
        i += 1;
        if (src[i] !== "]") fail("Expected ']' after '*'");
        i += 1;
        segments.push({ type: "wildcard" });
        continue;
      }
      if (src[i] === "?") {
        i += 1;
        const wrapped = src[i] === "(";
        if (wrapped) i += 1;
        const depth0 = i;
        let depth = wrapped ? 1 : 0;
        // Find the matching close, ignoring brackets inside quotes.
        let quote: string | null = null;
        while (i < src.length) {
          const c = src[i];
          if (quote) {
            if (c === "\\") i += 1;
            else if (c === quote) quote = null;
          } else if (c === '"' || c === "'") {
            quote = c;
          } else if (c === "(") {
            depth += 1;
          } else if (c === ")") {
            depth -= 1;
            if (wrapped && depth === 0) break;
          } else if (c === "]" && depth === 0) {
            break;
          }
          i += 1;
        }
        const inner = src.slice(depth0, i);
        if (wrapped) {
          if (src[i] !== ")") fail("Expected ')' to close the filter");
          i += 1;
        }
        if (src[i] !== "]") fail("Expected ']' to close the filter");
        i += 1;
        segments.push({ type: "filter", expr: parseExpression(inner, depth0, false) });
        continue;
      }
      if (src[i] === '"' || src[i] === "'") {
        const quote = src[i];
        i += 1;
        let name = "";
        while (i < src.length && src[i] !== quote) {
          if (src[i] === "\\" && i + 1 < src.length) {
            name += src[i + 1];
            i += 2;
            continue;
          }
          name += src[i];
          i += 1;
        }
        if (src[i] !== quote) fail("Unterminated quoted key");
        i += 1;
        while (i < src.length && /\s/.test(src[i]!)) i += 1;
        if (src[i] !== "]") fail("Expected ']'");
        i += 1;
        segments.push({ type: "child", name });
        continue;
      }

      // Index or slice.
      const readInt = () => {
        const start = i;
        if (src[i] === "-") i += 1;
        while (i < src.length && /[0-9]/.test(src[i]!)) i += 1;
        return i === start ? null : Number(src.slice(start, i));
      };
      const first = readInt();
      while (i < src.length && /\s/.test(src[i]!)) i += 1;
      if (src[i] === ":") {
        i += 1;
        while (i < src.length && /\s/.test(src[i]!)) i += 1;
        const end = readInt();
        let step: number | null = null;
        while (i < src.length && /\s/.test(src[i]!)) i += 1;
        if (src[i] === ":") {
          i += 1;
          while (i < src.length && /\s/.test(src[i]!)) i += 1;
          step = readInt();
        }
        while (i < src.length && /\s/.test(src[i]!)) i += 1;
        if (src[i] !== "]") fail("Expected ']' to close the slice");
        i += 1;
        segments.push({ type: "slice", start: first, end, step });
        continue;
      }
      if (first === null) fail("Expected an index, slice, '*', quoted key or filter inside '[' ']'");
      while (i < src.length && /\s/.test(src[i]!)) i += 1;
      if (src[i] !== "]") fail("Expected ']'");
      i += 1;
      segments.push({ type: "index", index: first });
      continue;
    }
    fail(`Unexpected ${JSON.stringify(src[i])} in the query`);
  }
  return segments;
}

/* -------------------------------------------------------------------------
   Evaluation
   ------------------------------------------------------------------------- */

/** An object's or a list's members, each with its key. */
export function childrenOf(node: Json): [Step, Json][] {
  if (Array.isArray(node)) return node.map((value, index) => [index, value]);
  if (isObject(node)) return Object.keys(node).map((key) => [key, node[key]!]);
  return [];
}

function collectDescendants(node: Json, path: JsonPath, collect: Collect) {
  for (const [key, child] of childrenOf(node)) {
    const childPath = [...path, key];
    collect(childPath, child);
    collectDescendants(child, childPath, collect);
  }
}

type Collect = (path: JsonPath, value: Json) => void;

/**
 * How much one query may go through, counted in steps of the paths it makes. `$..*` over 5 MB
 * stays under it. Three `..*` in a row over a small nested document would fill the memory,
 * and a query can come out of somebody else's link.
 */
const MAX_STEPS = 12_000_000;
/** The same for what its filters compare: `$..*[?(@ == $)]` sets every value against the whole document. */
const MAX_COMPARED = 25_000_000;

/** Thrown when a query goes through more than that. */
class QueryTooLargeError extends Error {}

/**
 * Run a parsed query against a document.
 */
export function evaluate(ast: Segment[], root: Json): Match[] {
  let matches: Match[] = [{ path: [], value: root }];
  let steps = 0;
  let compared = 0;
  let next: Match[] = [];
  const stop = () => {
    throw new QueryTooLargeError("This query goes through more than the page can hold");
  };
  const visit = (path: JsonPath) => {
    steps += path.length + 1;
    if (steps > MAX_STEPS) stop();
  };
  const charge: Charge = (steps) => {
    compared += steps;
    if (compared > MAX_COMPARED) stop();
  };
  const collect: Collect = (path, value) => {
    visit(path);
    next.push({ path, value });
  };

  for (const segment of ast) {
    next = [];
    for (const { path, value } of matches) {
      switch (segment.type) {
        case "child": {
          const child = getMember(value, segment.name);
          if (child !== MISSING) collect([...path, segment.name], child);
          break;
        }
        case "index": {
          if (!Array.isArray(value)) break;
          const index = resolveIndex(value.length, segment.index);
          if (index !== -1) collect([...path, index], value[index]!);
          break;
        }
        case "slice": {
          if (!Array.isArray(value)) break;
          const length = value.length;
          const step = segment.step ?? 1;
          if (step === 0) break;
          if (step > 0) {
            const from =
              segment.start === null ? 0 : Math.max(0, segment.start < 0 ? length + segment.start : segment.start);
            const to =
              segment.end === null ? length : Math.min(length, segment.end < 0 ? length + segment.end : segment.end);
            for (let k = from; k < to; k += step) collect([...path, k], value[k]!);
          } else {
            const from =
              segment.start === null
                ? length - 1
                : Math.min(length - 1, segment.start < 0 ? length + segment.start : segment.start);
            const to = segment.end === null ? -1 : Math.max(-1, segment.end < 0 ? length + segment.end : segment.end);
            for (let k = from; k > to; k += step) collect([...path, k], value[k]!);
          }
          break;
        }
        case "wildcard": {
          for (const [key, child] of childrenOf(value)) collect([...path, key], child);
          break;
        }
        case "descendant": {
          const { name } = segment;
          collectDescendants(value, path, (childPath, child) => {
            if (name === null || childPath[childPath.length - 1] === name) collect(childPath, child);
            else visit(childPath);
          });
          break;
        }
        case "filter": {
          for (const [key, child] of childrenOf(value)) {
            if (truthy(evaluateExpression(segment.expr, root, child, charge))) collect([...path, key], child);
          }
          break;
        }
      }
    }
    matches = next;
  }
  return matches;
}

/** Parse and evaluate in one step. */
export function runQuery(
  expression: string,
  root: Json,
): { ok: true; matches: Match[]; error: null } | { ok: false; matches: []; error: QueryError } {
  const parsed = parseQuery(expression);
  if (!parsed.ok) return { ok: false, matches: [], error: parsed.error };
  try {
    return { ok: true, matches: evaluate(parsed.ast, root), error: null };
  } catch (error) {
    if (!(error instanceof QueryTooLargeError)) throw error;
    return { ok: false, matches: [], error: { message: error.message, column: 1 } };
  }
}

/** JavaScript identifiers can use dot notation; everything else needs brackets. */
const SAFE_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Write a path: `$.items[0].id`, or `items[0].id` as `dot`. */
export function formatPath(segments: JsonPath, dialect: "jsonpath" | "dot" = "jsonpath"): string {
  let out = "";
  for (const segment of segments) {
    if (typeof segment === "number") {
      out += `[${segment}]`;
    } else if (SAFE_IDENTIFIER.test(segment)) {
      out += out === "" && dialect === "dot" ? segment : `.${segment}`;
    } else {
      out += `[${JSON.stringify(segment)}]`;
    }
  }
  if (dialect === "dot") return out.replace(/^\./, "");
  return `$${out}`;
}
