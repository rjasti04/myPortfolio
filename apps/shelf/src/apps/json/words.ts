/** What the page calls things. */
import { count, sizeOf } from "@/code/files.ts";
import type { OutputFormat, Run, Source, Step, StepKind, StepResult } from "@/engines/json/recipe.ts";
import type { Delimiter } from "@/engines/json/recognise.ts";

export const TITLES: Record<StepKind, string> = {
  repair: "Repair",
  query: "Query",
  sort: "Sort keys",
  format: "Format",
  minify: "Minify",
  yaml: "To YAML",
  csv: "To CSV",
  typescript: "To TypeScript",
  compare: "Compare with",
};

export const FORMAT_NAMES: Record<OutputFormat, string> = {
  json: "JSON",
  yaml: "YAML",
  csv: "CSV",
  typescript: "TypeScript",
};

export const DELIMITER_NAMES: Record<Delimiter, string> = {
  ",": "Commas",
  ";": "Semicolons",
  "\t": "Tabs",
  "|": "Bars",
};

export const FILES: Record<OutputFormat, { name: string; type: string }> = {
  json: { name: "result.json", type: "application/json" },
  yaml: { name: "result.yaml", type: "text/yaml" },
  csv: { name: "result.csv", type: "text/csv" },
  typescript: { name: "result.ts", type: "text/plain" },
};

const MADE: Record<StepKind, string> = {
  repair: "clean JSON",
  query: "the part you need",
  sort: "sorted JSON",
  format: "tidy JSON",
  minify: "one line",
  yaml: "YAML",
  csv: "CSV",
  typescript: "TypeScript",
  compare: "differences",
};

/** The page's own headline: what goes in and what comes out. */
export function headline({ source, steps }: Run, recipe: readonly Step[]): string {
  const [first] = steps;
  const isRepaired = first?.status === "done" && first.detail?.kind === "repair" && first.detail.repairs.length > 0;
  const from = `${source.fault || isRepaired ? "Broken " : ""}${FORMAT_NAMES[source.format]}`;
  const last = recipe.at(-1);
  // The little words stay on the line of what they belong to.
  return `${from}\u00a0in, ${last ? MADE[last.kind] : "nothing changed"}\u00a0out`;
}

const number = (n: number) => n.toLocaleString("en");

export const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);

export function sourceNote({ format, fault }: Source, text: string): string {
  if (text.trim() === "") return "";
  return `${fault ? "Not valid " : ""}${FORMAT_NAMES[format]}, ${sizeOf(text)}`;
}

export function statsNote({ stats }: Source): string {
  if (!stats) return "";
  const { objects, arrays, scalars, depth } = stats;
  return [
    objects > 0 && count(objects, "object"),
    arrays > 0 && count(arrays, "list"),
    count(scalars, "value"),
    count(depth, "level deep", "levels deep"),
  ]
    .filter(Boolean)
    .join(", ");
}

/** What came of a step, in a few words. `failedAt` is the number of the card the others wait for. */
export function stepNote(step: Step, result: StepResult, inputSize: () => number, failedAt: number | null): string {
  if (result.status === "failed") return "Stopped here";
  if (result.status === "waiting") return failedAt === null ? "Waits for a document" : `Waits for step ${failedAt}`;
  const { detail, output } = result;
  switch (detail?.kind) {
    case "repair":
      return detail.repairs.length ? `${count(detail.repairs.length, "change")} made` : "Nothing to repair";
    case "query": {
      const { matches, dropped } = detail;
      if (step.kind === "query" && step.expression.trim() === "") return "Everything goes on";
      if (dropped.length) return `${number(matches.length)} of ${number(matches.length + dropped.length)} kept`;
      return count(matches.length, "match", "matches");
    }
    case "csv": {
      const from = detail.sourceKey ? ` from “${detail.sourceKey}”` : "";
      return `${count(detail.rows, "row")}, ${count(detail.columns, "column")}${from}`;
    }
    case "compare": {
      if (!detail.comparison) return "Waits for the other document";
      if (detail.comparison.identical) return "They say the same";
      const { modifications, additions, deletions } = detail.comparison.stats;
      const parts = [modifications && `${number(modifications)} changed`, additions && `${number(additions)} added`];
      return [...parts, deletions && `${number(deletions)} removed`].filter(Boolean).join(", ");
    }
  }
  if (step.kind === "sort") return "In order at every level";
  if (step.kind === "minify") {
    const size = output.text().length;
    const saved = Math.round((1 - size / Math.max(inputSize(), 1)) * 100);
    return saved > 0 ? `${sizeOf(output.text())}, ${saved}% smaller` : sizeOf(output.text());
  }
  return count(lineCount(output.text()), "line");
}
