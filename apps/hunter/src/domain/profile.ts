/**
 * Profile's fields and the rules each one keeps, as the old page had them
 * (ported from `frontend/js/hunter/hunter-profile.js`, and `constraintMessage` in `hunter-api.js`, which
 * says what is wrong with a field while it is typed). The limits are the server's
 * (`ProfileFields` in `server/schemas/hunter.py`).
 */
import type { LinkItem, Profile, SkillItem } from "@/api/types";

// --- what a field may hold, and what is said when it does not ---------------------------

export interface Rule {
  type?: "text" | "email" | "tel" | "url" | "number" | "time" | "date" | "password";
  isRequired?: boolean;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  /** For a number. Absent is HTML's 1; "any" checks no step. */
  step?: number | "any";
  /** Matches the whole value, as HTML's `pattern` does. */
  pattern?: string;
  /** Said when the pattern does not match. */
  patternText?: string;
}

// The WHATWG "valid e-mail address", the rule type=email applies.
const EMAIL =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** The first rule `value` breaks, in words, or "" when it keeps them all. */
export function problemOf(value: string, rule: Rule): string {
  const { type = "text" } = rule;
  if (!value.trim()) return rule.isRequired ? "This field is required." : "";
  if (rule.minLength !== undefined && value.length < rule.minLength)
    return `Use at least ${rule.minLength} characters.`;
  if (rule.maxLength !== undefined && value.length > rule.maxLength) return `Use at most ${rule.maxLength} characters.`;
  if (type === "number") {
    const number = Number(value.trim());
    if (!Number.isFinite(number)) return "Enter a number.";
    if (rule.min !== undefined && number < rule.min) return `Must be at least ${rule.min}.`;
    if (rule.max !== undefined && number > rule.max) return `Must be at most ${rule.max}.`;
    const step = rule.step === undefined ? 1 : rule.step === "any" ? null : rule.step;
    if (step && step > 0) {
      const offset = (number - (rule.min ?? 0)) / step;
      if (Math.abs(offset - Math.round(offset)) > 1e-9) {
        return step === 1 && Number.isInteger(rule.min ?? 0) ? "Use a whole number." : `Use steps of ${step}.`;
      }
    }
  }
  if (type === "email" && !EMAIL.test(value.trim())) return "Enter a full email address.";
  if (type === "url") {
    try {
      new URL(value.trim());
    } catch {
      return "Enter a full web address, including its scheme.";
    }
  }
  if (rule.pattern && !matchesPattern(rule.pattern, value))
    return rule.patternText || "Check the format of this field.";
  return "";
}

/** A pattern the browser could not read checks nothing, as the browser does. */
function matchesPattern(pattern: string, value: string): boolean {
  try {
    return new RegExp(`^(?:${pattern})$`, "v").test(value);
  } catch {
    return true;
  }
}

/** The about-you fields: name, label, kind and what the browser may fill in. */
export const ABOUT_FIELDS = [
  ["legal_first_name", "Legal first name", "text", "given-name"],
  ["legal_middle_name", "Legal middle name", "text", "additional-name"],
  ["legal_last_name", "Legal last name", "text", "family-name"],
  ["preferred_name", "Preferred name", "text", "nickname"],
  ["contact_email", "Contact email", "email", "email"],
  ["phone_e164", "Phone", "tel", "tel"],
  ["city", "City", "text", "address-level2"],
  ["region", "State or province", "text", "address-level1"],
  ["postal_code", "Postal code", "text", "postal-code"],
  ["current_employer", "Current employer", "text", "organization"],
  ["current_title", "Current title", "text", "organization-title"],
] as const;

export type AboutField = (typeof ABOUT_FIELDS)[number][0];

export const HINTS: Partial<Record<AboutField, string>> = {
  phone_e164: 'e.g. "+1 617 555 0100".',
};

/** The number fields of the form, with the old page's limits. */
export const NUMBER_RULES = {
  auto_min_fit_score: { type: "number", min: 0, max: 100 },
  jobs_per_day_searches: { type: "number", min: 1, max: 50 },
  jobs_per_day_alerts: { type: "number", min: 0, max: 50 },
  enrich_batch_size: { type: "number", min: 1, max: 50 },
  ghost_after_days: { type: "number", min: 7, max: 180 },
  follow_up_after_days: { type: "number", min: 1, max: 60 },
  pace_max_per_day: { type: "number", min: 1, max: 25 },
  pace_min_interval_minutes: { type: "number", min: 15, max: 1440 },
  per_company_cap_30d: { type: "number", min: 1, max: 5 },
  max_open_per_company: { type: "number", min: 1, max: 10 },
  max_ready_backlog: { type: "number", min: 1, max: 100 },
} satisfies Record<string, Rule>;

export type NumberField = keyof typeof NUMBER_RULES;

// --- the skills -------------------------------------------------------------------------

export const MAX_SKILLS = 200;

export const SKILL_LEVELS: [value: string, text: string][] = [
  ["", "—"],
  ["familiar", "Familiar"],
  ["proficient", "Proficient"],
  ["expert", "Expert"],
];

export const SKILL_RULES = {
  name: { maxLength: 80 },
  years: { type: "number", min: 0, max: 60, step: 0.5 },
} satisfies Record<string, Rule>;

/** A row of the skills editor, as typed. */
export interface SkillRow {
  name: string;
  years: string;
  level: string;
}

export const skillRow = (item: Partial<SkillItem> = {}): SkillRow => ({
  name: item.name ?? "",
  years: item.years === null || item.years === undefined ? "" : String(item.years),
  level: item.level ?? "",
});

/** A row with years or a level needs a name. A wholly blank one is left out, not refused. */
export const skillNeedsName = (row: SkillRow): boolean => Boolean(row.name.trim() || row.years.trim() || row.level);

/** The problem with a row's name, or "". */
export const skillNameProblem = (row: SkillRow): string =>
  problemOf(row.name, { ...SKILL_RULES.name, isRequired: skillNeedsName(row) });

export const skillsCap = (count: number): string =>
  count >= MAX_SKILLS
    ? `You have listed the most skills Hunter keeps (${MAX_SKILLS}). Remove one to add another.`
    : `Up to ${MAX_SKILLS} skills. Rows with no name are not saved.`;

/** `[{name, years?, level?}]`, rows with no name left out. */
export function skillsPayload(rows: SkillRow[]): SkillItem[] {
  const out: SkillItem[] = [];
  for (const { name, years, level } of rows) {
    const text = name.trim();
    if (!text) continue;
    const item: SkillItem = { name: text };
    if (years.trim() !== "") item.years = Number(years);
    if (level) item.level = level as SkillItem["level"];
    out.push(item);
  }
  return out;
}

// --- where the user applies -------------------------------------------------------------

export const MAX_REGIONS = 20;

/* The codes `question_catalog.json` tags questions with, less `GLOBAL`, which applies
   everywhere and so leaves nothing to choose. The groups come first. */
export const REGION_GROUPS: Record<string, string> = {
  REMOTE: "Remote roles",
  EU: "European Union",
  EEA: "European Economic Area",
  LATAM: "Latin America",
};

export const REGION_CODES = [
  ...Object.keys(REGION_GROUPS),
  ..."AE AT AU BE BH BR CA CH CN DE DK ES FI FR GB HK IE IL IN IT JP KR KW LU NL NZ OM PH PL PT QA SA SE SG TR TW US ZA".split(
    " ",
  ),
];

export const REGIONS_HINT = `Decides which application questions Answers asks you. Up to ${MAX_REGIONS}.`;
export const REGIONS_CAP = `You can choose up to ${MAX_REGIONS} places. Remove one to add another.`;

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(undefined, { type: "region" });
  } catch {
    return null;
  }
})();

/** "US" is "United States", a group by its own name, and a code nobody knows itself. */
export function placeName(code: string): string {
  if (Object.hasOwn(REGION_GROUPS, code)) return REGION_GROUPS[code] as string;
  try {
    return regionNames?.of(code) || code;
  } catch {
    return code;
  }
}

/** Codes with their names, by name. */
export const byName = (codes: string[]): [code: string, name: string][] =>
  codes.map((code): [string, string] => [code, placeName(code)]).sort((a, b) => a[1].localeCompare(b[1]));

/** What the picker offers: the groups, then the countries by name, each with what is already chosen. */
export function regionChoices(current: string[]) {
  const chosen = current.map((code) => String(code).toUpperCase());
  const offered = [...REGION_CODES, ...chosen.filter((code) => !REGION_CODES.includes(code))];
  return {
    chosen,
    groups: offered
      .filter((code) => Object.hasOwn(REGION_GROUPS, code))
      .map((code): [string, string] => [code, placeName(code)]),
    countries: byName(offered.filter((code) => !Object.hasOwn(REGION_GROUPS, code))),
  };
}

/** The places that match a search, by name or by code. */
export const matchesPlace = ([code, name]: [string, string], search: string): boolean => {
  const wanted = search.trim().toLowerCase();
  return !wanted || code.toLowerCase().includes(wanted) || name.toLowerCase().includes(wanted);
};

// --- the address ------------------------------------------------------------------------

/* ISO 3166-1 alpha-2, the form `ProfileFields.country` takes. */
export const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV " +
  "BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES " +
  "ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE " +
  "IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY " +
  "MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU " +
  "NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM " +
  "SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE " +
  "VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

/** The country list: "Not set", then every country by name, the profile's own among them. */
export function countryChoices(country: string | null | undefined): [code: string, name: string][] {
  const code = (country || "").toUpperCase();
  const codes = COUNTRY_CODES.includes(code) || !code ? COUNTRY_CODES : [...COUNTRY_CODES, code];
  return [["", "Not set"], ...byName(codes)];
}

/** What the API takes for a phone: "+1 (617) 555-0100" is "+16175550100". */
export const phoneValue = (text: string): string => text.trim().replace(/[\s().-]/g, "");

// --- links ------------------------------------------------------------------------------

export const MAX_LINKS = 10;
export const LINKS_HINT = "One per line, a name then the address, e.g. GitHub https://github.com/you. Up to 10.";

/** "GitHub https://github.com/you", one a line. */
export const linksText = (links: LinkItem[] | null | undefined): string =>
  (links ?? []).map((link) => `${link.label} ${link.url}`).join("\n");

/** The last word of a line is the address. Without a name, the address's host names it. */
export function parseLinks(text: string): LinkItem[] {
  const links: LinkItem[] = [];
  for (const line of String(text || "").split("\n")) {
    const match = /^(.*?)\s*(\S+)$/.exec(line.trim());
    if (!match) continue;
    const url = match[2] as string;
    let name = (match[1] as string).trim();
    if (!name) {
      try {
        name = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        name = "Link";
      }
    }
    links.push({ label: name.slice(0, 40), url });
  }
  return links;
}

// --- pace -------------------------------------------------------------------------------

/** Bit i of `pace_active_days` is weekday i: Monday = 1 ... Sunday = 64. */
export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const isActiveDay = (mask: number, day: number): boolean => ((Number(mask) >> day) & 1) === 1;
export const withDay = (mask: number, day: number, isOn: boolean): number =>
  isOn ? Number(mask) | (1 << day) : Number(mask) & ~(1 << day);

export const NO_ACTIVE_DAY = "Choose at least one active day.";

/** 540 is "09:00". */
export function toClock(minutes: number): string {
  const value = Math.max(0, Math.min(1439, Number(minutes) || 0));
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

/** "09:00" is 540, and anything else `fallback`. */
export function fromClock(text: string, fallback: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text || "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : fallback;
}

/** The end of the window: the field shows "23:59" for the end of the day, which the API calls 1440. */
export const endClock = (minutes: number): string => toClock(Math.min(minutes, 1439));
export const fromEndClock = (text: string, fallback: number): number =>
  text === "23:59" ? 1440 : fromClock(text, fallback);

/** The time zones the browser knows, with the profile's own and UTC among them, or null. */
export function timeZones(zone: string): string[] | null {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  if (typeof intl.supportedValuesOf !== "function") return null;
  const zones = intl.supportedValuesOf("timeZone");
  const listed = zones.includes("UTC") ? zones : ["UTC", ...zones];
  return listed.includes(zone) ? listed : [zone, ...listed];
}

export const COVER_LETTERS: [value: string, text: string][] = [
  ["off", "Never"],
  ["when_required", "Only when the form requires one"],
  ["always", "Always"],
];

export const FORMATS: [value: string, text: string][] = [
  ["pdf", "PDF (ATS-friendly, recommended)"],
  ["docx", "Word (.docx)"],
];

/** The no-reply window says what it does with the saved number. */
export const ghostHint = (profile: Pick<Profile, "ghost_after_days">): string =>
  `An application with no answer after ${profile.ghost_after_days} days is marked as no reply. 7 to 180.`;

export const SAVE_BLOCKED = "Fix the highlighted fields before saving.";
export const DISCARD_QUESTION = {
  title: "Discard changes?",
  body: "Discard your unsaved changes?",
  confirm: "Discard changes",
};
