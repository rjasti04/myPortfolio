/** A recipe as a link and as something to keep. Neither has a place for a document. */

import { INDENTS, NEW_STEPS, type IndentName, type Recipe, type Step, type StepKind } from "./recipe.ts";
import { DELIMITERS, FORMATS, type Delimiter } from "./recognise.ts";

/** What a link can put on the page. A recipe is short, and a link comes from anyone. */
export const MAX_STEPS = 20;
export const LONGEST_QUERY = 2000;

const DELIMITER_NAMES: Record<Delimiter, string> = { ",": "comma", ";": "semicolon", "\t": "tab", "|": "pipe" };

const oneOf = <T extends string>(options: readonly T[], value: unknown): T | undefined =>
  options.find((option) => option === value);
const delimiterNamed = (name: unknown) => DELIMITERS.find((delimiter) => DELIMITER_NAMES[delimiter] === name);

/** A step's one setting, or nothing where it is the usual one. */
function settingOf(step: Step): string {
  switch (step.kind) {
    case "query":
      return step.expression;
    case "format":
      return step.indent === NEW_STEPS.format.indent ? "" : step.indent;
    case "csv":
      return step.delimiter === NEW_STEPS.csv.delimiter ? "" : DELIMITER_NAMES[step.delimiter];
    case "typescript":
      return step.name;
    case "compare":
      return step.ignoresKeyOrder ? "" : "ordered";
    default:
      return "";
  }
}

const isKind = (kind: string): kind is StepKind => Object.hasOwn(NEW_STEPS, kind);

function stepFrom(kind: string, setting: string): Step | null {
  if (!isKind(kind) || setting.length > LONGEST_QUERY) return null;
  switch (kind) {
    case "query":
      return { kind, expression: setting };
    case "format":
      return { kind, indent: oneOf<IndentName>(INDENTS, setting) ?? NEW_STEPS.format.indent };
    case "csv":
      return { kind, delimiter: delimiterNamed(setting) ?? NEW_STEPS.csv.delimiter };
    case "typescript":
      return { kind, name: setting };
    case "compare":
      return { kind, ignoresKeyOrder: setting !== "ordered" };
    default:
      return NEW_STEPS[kind];
  }
}

/** `?do=repair&do=query:members&do=csv:tab&read=yaml` */
export function writeRecipe(recipe: Recipe): string {
  const search = new URLSearchParams();
  for (const step of recipe.steps) {
    const setting = settingOf(step);
    search.append("do", setting ? `${step.kind}:${setting}` : step.kind);
  }
  if (recipe.reads !== "auto") search.set("read", recipe.reads);
  if (recipe.delimiter !== "auto") search.set("cells", DELIMITER_NAMES[recipe.delimiter]);
  if (!recipe.infersTypes) search.set("types", "text");
  return search.toString();
}

/** The recipe in a link, or null where there is none to follow. A step this page does not know is left out. */
export function readRecipe(search: string): Recipe | null {
  const params = new URLSearchParams(search);
  const parts = params.getAll("do");
  if (!parts.length) return null;
  const steps = parts.slice(0, MAX_STEPS).flatMap((part) => {
    const colon = part.indexOf(":");
    const step = stepFrom(colon === -1 ? part : part.slice(0, colon), colon === -1 ? "" : part.slice(colon + 1));
    return step ? [step] : [];
  });
  if (!steps.length) return null;
  return {
    reads: oneOf(FORMATS, params.get("read")) ?? "auto",
    delimiter: delimiterNamed(params.get("cells")) ?? "auto",
    infersTypes: params.get("types") !== "text",
    steps,
  };
}

/** Whether two recipes do the same. */
export const isSameRecipe = (a: Recipe, b: Recipe) => writeRecipe(a) === writeRecipe(b);
