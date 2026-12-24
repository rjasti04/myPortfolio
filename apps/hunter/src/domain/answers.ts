/**
 * Answers in words, and what each question's control shows and sends, as the old page had
 * them (ported from `frontend/js/hunter/hunter-answers.js`). What a control sends is what the server
 * stores and returns (`canonical_option` in `server/services/hunter/answers.py`): a question
 * with options sends the option's text, so a stored "Yes" comes back ticked, and one that
 * takes several sends a list.
 */
import type { CatalogQuestion, NewAnswer, StoredAnswer } from "@/api/types";
import { ANSWER_MODES, humanize, label } from "./labels";

/* The catalog's categories (`question_catalog.json`), in the order shown. */
export const CATEGORIES: Record<string, string> = {
  identity_contact: "Identity and contact",
  work_authorization: "Work authorization",
  compensation: "Compensation",
  logistics_availability: "Location and availability",
  experience_skills: "Experience and skills",
  education_credentials: "Education and credentials",
  links_documents: "Links and documents",
  consent_attestation: "Consents and acknowledgements",
  compliance_legal: "Background and legal",
  eeo_self_id: "Voluntary self-identification",
  region_specific: "Region-specific",
  company_specific: "Company-specific",
};

export const categoryLabel = (code: string): string =>
  Object.hasOwn(CATEGORIES, code) ? (CATEGORIES[code] as string) : humanize(code);

/* Yes or no. With options, they show the options' text. */
const BOOLEAN_TYPES = new Set([
  "boolean",
  "yes_no",
  "consent_checkbox",
  "boolean_plus_text",
  "boolean_plus_file",
  "boolean_pair",
]);
/* Lists without options: a text area, one a line. */
const LIST_TYPES = new Set(["text_list", "ranked_list", "structured_list"]);
const LONG_TYPES = new Set(["long_text", "textarea", "text_or_audio", "structured_object"]);
const RADIO_LIMIT = 4;

export const YES_NO: [value: string, text: string][] = [
  ["true", "Yes"],
  ["false", "No"],
];

export type Control =
  | "checkboxes"
  | "lines"
  | "radios"
  | "select"
  | "yesno"
  | "textarea"
  | "number"
  | "date"
  | "url"
  | "text";

export type ValueKind = NewAnswer["value_kind"];

/** How a question is answered: what is drawn, and the `value_kind` sent with it. */
export function questionControl(question: Pick<CatalogQuestion, "answer_type" | "options">): {
  control: Control;
  kind: ValueKind;
} {
  const type = String(question.answer_type || "").toLowerCase();
  const options = Array.isArray(question.options) && question.options.length ? question.options : null;
  if (type === "multi_select") return { control: options ? "checkboxes" : "lines", kind: "multi_select" };
  if (options) {
    const isRadios = BOOLEAN_TYPES.has(type) || options.length <= RADIO_LIMIT;
    return { control: isRadios ? "radios" : "select", kind: "select" };
  }
  if (BOOLEAN_TYPES.has(type)) return { control: "yesno", kind: "boolean" };
  if (LIST_TYPES.has(type)) return { control: "lines", kind: "multi_select" };
  if (LONG_TYPES.has(type)) return { control: "textarea", kind: "text" };
  if (type === "number" || type === "integer") return { control: "number", kind: "number" };
  if (type === "date") return { control: "date", kind: "date" };
  if (type === "url") return { control: "url", kind: "text" };
  return { control: "text", kind: "text" };
}

/** The choices of a control that has them. */
export function choicesOf(question: Pick<CatalogQuestion, "answer_type" | "options">): [string, string][] {
  const { control } = questionControl(question);
  if (control === "yesno") return YES_NO;
  return (question.options ?? []).map((option): [string, string] => [option, option]);
}

/** The option a stored value names, folded as the server folds it. */
export function matchOption(value: unknown, options: string[]): string | null {
  if (value === null || value === undefined) return null;
  let wanted = (typeof value === "boolean" ? (value ? "yes" : "no") : String(value)).trim().toLowerCase();
  const exact = options.find((option) => option.toLowerCase() === wanted);
  if (exact) return exact;
  if (wanted === "true") wanted = "yes";
  if (wanted === "false") wanted = "no";
  return options.find((option) => option.toLowerCase().startsWith(wanted)) ?? null;
}

/** A stored yes or no as "true" or "false", else "". */
export function yesNoValue(value: unknown): string {
  const folded = String(value ?? "")
    .trim()
    .toLowerCase();
  if (value === true || folded === "true" || folded === "yes") return "true";
  if (value === false || folded === "false" || folded === "no") return "false";
  return "";
}

/** The lines of a text area, trimmed, empty ones left out. Not split at commas: "Austin, TX" is one. */
export const splitLines = (text: string): string[] =>
  String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.join("\n");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * What a control shows for a stored value: the ticked choices of a group, the chosen option
 * of a select ("" for none), or the text of a field.
 */
export function shownValue(question: Pick<CatalogQuestion, "answer_type" | "options">, value: unknown): string[] {
  const { control } = questionControl(question);
  const options = question.options ?? [];
  const first = Array.isArray(value) ? value[0] : value;
  switch (control) {
    case "yesno": {
      const current = yesNoValue(value);
      return current ? [current] : [];
    }
    case "radios":
    case "select": {
      const current = matchOption(first, options);
      return current ? [current] : [];
    }
    case "checkboxes": {
      const items = Array.isArray(value) ? value : value ? [value] : [];
      return options.filter((option) => items.some((item) => matchOption(item, options) === option));
    }
    default:
      return [asText(value)];
  }
}

/**
 * What a control sends for what is on it (`picked` from `shownValue`'s shape), or null when
 * nothing is entered.
 */
export function sentValue(
  question: Pick<CatalogQuestion, "answer_type" | "options">,
  picked: string[],
): string | number | boolean | string[] | null {
  const { control } = questionControl(question);
  switch (control) {
    case "checkboxes":
      return picked.length ? picked : null;
    case "radios":
    case "select":
      return picked[0] || null;
    case "yesno":
      return picked[0] ? picked[0] === "true" : null;
    case "lines": {
      const items = splitLines(picked[0] ?? "");
      return items.length ? items : null;
    }
    case "number": {
      const text = picked[0] ?? "";
      const number = text === "" ? NaN : Number(text);
      return Number.isFinite(number) ? number : null;
    }
    default:
      return (picked[0] ?? "").trim() || null;
  }
}

export const NO_VALUE = "Enter an answer, or choose another way to answer.";

/** The body of a save. Only a saved answer has a value; null when it needs one and has none. */
export function answerBody(
  question: Pick<CatalogQuestion, "answer_type" | "options">,
  mode: NewAnswer["answer_mode"],
  picked: string[],
): NewAnswer | null {
  const body: NewAnswer = { scope: "global", answer_mode: mode, value_kind: questionControl(question).kind };
  if (mode !== "saved") return body;
  const value = sentValue(question, picked);
  if (value === null) return null;
  return { ...body, value };
}

/** The first way of asking it, or the key in words. */
export const questionText = (question: Pick<CatalogQuestion, "typical_phrasings" | "key">): string =>
  question.typical_phrasings?.[0] || humanize(question.key);

export const isSpecial = (question: Pick<CatalogQuestion, "sensitivity">): boolean =>
  question.sensitivity === "special_category";

export const SPECIAL_HINT = "Hunter never sends this answer to the AI.";

/** The answers for every employer, by question. */
export function globalAnswers(items: StoredAnswer[]): Map<string, StoredAnswer> {
  const answers = new Map<string, StoredAnswer>();
  for (const answer of items) if (answer.scope === "global") answers.set(answer.question_key, answer);
  return answers;
}

/** The way it is answered now, or the catalog's, which is what Hunter does until it is saved. */
export const modeText = (question: Pick<CatalogQuestion, "default_mode">, saved: StoredAnswer | undefined): string =>
  saved ? label(ANSWER_MODES, saved.answer_mode) : `${label(ANSWER_MODES, question.default_mode || "ask")} (default)`;

/** The mode a form starts with. */
export const startMode = (
  question: Pick<CatalogQuestion, "default_mode">,
  saved: StoredAnswer | undefined,
): NewAnswer["answer_mode"] => saved?.answer_mode || question.default_mode || "saved";

/** A special-category question before Show: a line, never the value. */
export const sealedText = (question: Pick<CatalogQuestion, "default_mode">, saved: StoredAnswer | undefined): string =>
  `${saved ? "Answered — hidden" : "Not answered"} · ${modeText(question, saved)}`;

/**
 * As `/setup` counts them. A special-category question declines unless told otherwise, so
 * leaving it unanswered is a complete answer.
 */
export const isKeyAnswered = (question: CatalogQuestion, answers: Map<string, StoredAnswer>): boolean =>
  answers.has(question.key) || isSpecial(question);

/** "3 of 5 answered", and whether that is all of them. */
export function keyProgress(questions: CatalogQuestion[], answers: Map<string, StoredAnswer>) {
  const core = questions.filter((question) => question.core);
  const answered = core.filter((question) => isKeyAnswered(question, answers)).length;
  return {
    count: core.length,
    answered,
    text: `${answered} of ${core.length} answered`,
    isDone: answered === core.length,
  };
}

export const KEY_INTRO = "The questions nearly every application asks. Answer these first.";
export const KEY_DONE = "All key questions answered. Hunter can fill these in on every application.";
export const NO_QUESTIONS = "No questions for these regions.";

export interface Category {
  code: string;
  label: string;
  questions: CatalogQuestion[];
  /** "2/5": how many are saved. */
  count: string;
}

/** The questions that are not key ones, by category, in the catalog's order of categories. */
export function categories(questions: CatalogQuestion[], answers: Map<string, StoredAnswer>): Category[] {
  const grouped = new Map<string, CatalogQuestion[]>();
  for (const question of questions) {
    if (question.core) continue;
    const code = question.category || "company_specific";
    grouped.set(code, [...(grouped.get(code) ?? []), question]);
  }
  const order = Object.keys(CATEGORIES);
  const rank = (code: string) => (order.includes(code) ? order.indexOf(code) : order.length);
  return [...grouped.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([code, list]) => ({
      code,
      label: categoryLabel(code),
      questions: list,
      count: `${list.filter((question) => answers.has(question.key)).length}/${list.length}`,
    }));
}

/** The category shown first: the one already chosen, else the first with a question to answer, else the first. */
export function openCategory(
  list: Category[],
  answers: Map<string, StoredAnswer>,
  chosen: string | null = null,
): string | null {
  const kept = list.find(({ code }) => code === chosen);
  const open = list.find(({ questions }) => questions.some((question) => !answers.has(question.key)));
  return (kept ?? open ?? list[0])?.code ?? null;
}
