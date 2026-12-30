/**
 * CSV by RFC 4180, both ways.
 *
 * The header is every row's keys together, in the order they first appear: taking the
 * first row's alone would move the later columns of a ragged list. A cell becomes a number
 * only if it reads back exactly as written, so `00123` and `+15551234567` stay as they are.
 * CSV cannot tell null from an empty text: both are an empty cell.
 */

import { hasOwn, isObject, setOwn, type Json, type JsonObject } from "./value.ts";

export type CsvResult =
  | { ok: true; text: string; error: null; columns: string[]; rows: number; sourceKey: string | null }
  | { ok: false; text: ""; error: string; columns: []; rows: 0; sourceKey: null };

interface Cell {
  text: string;
  /** The author quoted it, so it is a text. */
  quoted: boolean;
}

class CsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvError";
  }
}

/**
 * Flatten nested objects to dotted paths (`address.city`). Arrays of scalars
 * join with `arrayJoin`; arrays of objects have no sane flat representation and
 * are refused by name rather than stringified into an unreadable cell.
 */
function flattenRow(source: JsonObject, prefix: string, out: JsonObject, arrayJoin: string) {
  for (const key of Object.keys(source)) {
    const value = source[key]!;
    const path = prefix ? `${prefix}.${key}` : key;
    if (isObject(value)) {
      flattenRow(value, path, out, arrayJoin);
      continue;
    }
    if (Array.isArray(value)) {
      if (value.some((item) => item !== null && typeof item === "object")) {
        throw new CsvError(
          `Column "${path}" holds an array of objects, which has no flat CSV form. Query it into a flat array first.`,
        );
      }
      setOwn(out, path, value.map((item) => (item === null ? "" : String(item))).join(arrayJoin));
      continue;
    }
    setOwn(out, path, value);
  }
}

function cellToText(value: Json): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function quoteCell(text: string, delimiter: string): string {
  if (text === "") return "";
  const mustQuote = text.includes(delimiter) || text.includes('"') || text.includes("\n") || text.includes("\r");
  if (!mustQuote) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Serialise an array of objects as CSV.
 */
export function toCsv(
  value: Json,
  options: { delimiter?: string; newline?: string; arrayJoin?: string } = {},
): CsvResult {
  const { delimiter = ",", newline = "\n", arrayJoin = "; " } = options;
  try {
    let records: Json[];
    let sourceKey: string | null = null;
    if (Array.isArray(value)) {
      records = value;
    } else if (isObject(value)) {
      // `{ "data": [ ... ] }` is the shape most API responses arrive in, and the
      // envelope is not the table. When exactly one property holds an array of
      // objects there is no ambiguity about which one was meant — so use it, and
      // report which key it came from rather than doing it silently. Two such
      // properties is ambiguous, and falls through to the one-row path.
      const candidates = Object.keys(value).filter((key) => {
        const held = value[key];
        return Array.isArray(held) && held.length > 0 && held.every(isObject);
      });
      if (candidates.length === 1) {
        sourceKey = candidates[0]!;
        records = value[sourceKey] as Json[];
      } else {
        records = [value];
      }
    } else {
      throw new CsvError("CSV needs an array of objects, or a single object for a one-row table.");
    }

    if (records.length === 0) return { ok: true, text: "", error: null, columns: [], rows: 0, sourceKey };

    // Scalar arrays become a single-column table rather than an error.
    if (records.every((row) => !isObject(row))) {
      const header = quoteCell("value", delimiter);
      const body = records.map((row) => quoteCell(cellToText(row), delimiter));
      return {
        ok: true,
        text: [header, ...body].join(newline) + newline,
        error: null,
        columns: ["value"],
        rows: records.length,
        sourceKey,
      };
    }

    const flat: JsonObject[] = [];
    const columns: string[] = [];
    const seen = new Set<string>();
    for (const row of records) {
      if (!isObject(row)) throw new CsvError("Every element must be an object to become a CSV row.");
      const out: JsonObject = {};
      flattenRow(row, "", out, arrayJoin);
      flat.push(out);
      for (const key of Object.keys(out)) {
        if (!seen.has(key)) {
          seen.add(key);
          columns.push(key);
        }
      }
    }

    const lines = [columns.map((c) => quoteCell(c, delimiter)).join(delimiter)];
    for (const row of flat) {
      lines.push(
        columns
          .map((column) => quoteCell(cellToText(hasOwn(row, column) ? row[column]! : ""), delimiter))
          .join(delimiter),
      );
    }
    return { ok: true, text: lines.join(newline) + newline, error: null, columns, rows: flat.length, sourceKey };
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    return { ok: false, text: "", error: error.message, columns: [], rows: 0, sourceKey: null };
  }
}

/** Split CSV text into rows of raw string cells, honouring quotes. */
function splitRows(text: string, delimiter: string): Cell[][] {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  let cellWasQuoted = false;

  const endCell = () => {
    row.push({ text: cell, quoted: cellWasQuoted });
    cell = "";
    cellWasQuoted = false;
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += c;
      i += 1;
      continue;
    }
    if (c === '"' && cell === "") {
      quoted = true;
      cellWasQuoted = true;
      i += 1;
      continue;
    }
    if (c === delimiter) {
      endCell();
      i += 1;
      continue;
    }
    if (c === "\r" && text[i + 1] === "\n") {
      endRow();
      i += 2;
      continue;
    }
    if (c === "\n" || c === "\r") {
      endRow();
      i += 1;
      continue;
    }
    cell += c;
    i += 1;
  }
  if (quoted) throw new CsvError("Unterminated quoted field — a closing '\"' is missing.");
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}

/**
 * Convert a text cell to a JSON value.
 * A quoted cell is always kept as a string: the author quoted it on purpose.
 */
function inferCell(entry: Cell): Json {
  const { text, quoted } = entry;
  if (quoted) return text;
  if (text === "") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null") return null;
  // Only exact round-trips become numbers, so 00123 and +1555... stay strings.
  const asNumber = Number(text);
  if (text.trim() !== "" && Number.isFinite(asNumber) && String(asNumber) === text) return asNumber;
  return text;
}

/** Expand dotted column names back into nested objects. */
function unflatten(target: JsonObject, path: string, value: Json) {
  const parts = path.split(".");
  let node = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]!;
    // Own members only: `__proto__.x` as a column must not reach the prototype of every object.
    const held = hasOwn(node, key) ? node[key] : undefined;
    const next = isObject(held) ? held : {};
    if (next !== held) setOwn(node, key, next);
    node = next;
  }
  setOwn(node, parts[parts.length - 1]!, value);
}

/**
 * Parse CSV into an array of objects.
 */
export function fromCsv(
  text: string,
  options: { delimiter?: string; inferTypes?: boolean; expandDots?: boolean } = {},
): { ok: true; value: Json[]; error: null } | { ok: false; value: null; error: string } {
  const { delimiter = ",", inferTypes = true, expandDots = true } = options;
  try {
    if (text.trim() === "") throw new CsvError("Input is empty");
    const rows = splitRows(text, delimiter);
    if (rows.length === 0) throw new CsvError("Input is empty");

    const header = rows[0]!.map((entry) => entry.text.trim());
    if (header.length === 0 || header.every((h) => h === "")) throw new CsvError("The first row must be a header.");

    const out: Json[] = [];
    for (let r = 1; r < rows.length; r += 1) {
      const row = rows[r]!;
      // A single empty cell is a blank trailing line, not a record.
      if (row.length === 1 && row[0]!.text === "" && !row[0]!.quoted) continue;
      const record: JsonObject = {};
      for (let c = 0; c < header.length; c += 1) {
        const name = header[c] || `column${c + 1}`;
        const entry = row[c] ?? { text: "", quoted: false };
        const value = inferTypes ? inferCell(entry) : entry.text;
        if (expandDots && name.includes(".")) unflatten(record, name, value);
        else setOwn(record, name, value);
      }
      out.push(record);
    }
    return { ok: true, value: out, error: null };
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    return { ok: false, value: null, error: error.message };
  }
}
