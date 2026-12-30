/** Works out what a pasted text is. Only its first lines are read. */

export const FORMATS = ["json", "yaml", "csv"] as const;
export type DataFormat = (typeof FORMATS)[number];

export const DELIMITERS = [",", ";", "\t", "|"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

const LOOKED_AT = 20_000;
const ROWS_LOOKED_AT = 20;

/** How many cells a row has, a delimiter inside quotes left out. */
function cellsIn(row: string, delimiter: Delimiter): number {
  return row.replace(/"(?:[^"]|"")*"/g, "").split(delimiter).length;
}

/** The delimiter that gives every row as many cells as the first, and at least two. */
export function delimiterOf(text: string): Delimiter | null {
  const lines = text.slice(0, LOOKED_AT).split(/\r?\n/);
  // The last line may have been cut short.
  if (text.length > LOOKED_AT && lines.length > 2) lines.pop();
  const rows = lines.filter((line) => line.trim() !== "").slice(0, ROWS_LOOKED_AT);
  if (rows.length < 2) return null;
  for (const delimiter of DELIMITERS) {
    const cells = cellsIn(rows[0]!, delimiter);
    if (cells > 1 && rows.every((row) => cellsIn(row, delimiter) === cells)) return delimiter;
  }
  return null;
}

/** `- item`, `key:` or `key: value`, the way a line of YAML begins. A quoted key counts. */
const YAML_LINE = /^\s*(-(\s|$)|---|%YAML|("[^"]*"|'[^']*'|[^\s"'[\]{}#,;|][^,;\t|]*?):(\s|$))/;

export function recognise(text: string): DataFormat {
  const start = text.slice(0, LOOKED_AT).trimStart();
  if (start === "" || /^([[{"“”]|\/[/*])/.test(start) || /^(-?\d[\d.eE+-]*|true|false|null)\s*$/.test(start)) {
    return "json";
  }
  const first = start.split("\n").find((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));
  if (first !== undefined && YAML_LINE.test(first)) return "yaml";
  return delimiterOf(text) ? "csv" : "json";
}
