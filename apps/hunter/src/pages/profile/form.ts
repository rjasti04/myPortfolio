/**
 * The profile form as it is typed: what the saved profile looks like in it, what each field
 * may hold, and what `PUT /profile` is sent. Ported from `payload()` in `hunter-profile.js`.
 * The AI model part is not in it, nor any key or password.
 */
import type { Problem } from "@/api/client";
import type { Profile, ProfileChange } from "@/api/types";
import {
  ABOUT_FIELDS,
  type AboutField,
  endClock,
  fromClock,
  fromEndClock,
  linksText,
  NUMBER_RULES,
  type NumberField,
  parseLinks,
  phoneValue,
  problemOf,
  type Rule,
  SKILL_RULES,
  skillNameProblem,
  skillRow,
  type SkillRow,
  skillsPayload,
  toClock,
} from "@/domain/profile";

export type TextField =
  | AboutField
  | NumberField
  | "country"
  | "links"
  | "default_rewrite_level"
  | "preferred_format"
  | "cover_letter_mode"
  | "pace_active_start_min"
  | "pace_active_end_min"
  | "pace_timezone";

/** A row of the skills editor. `key` tells React which row is which. */
export interface Skill extends SkillRow {
  key: number;
}

export interface ProfileForm {
  text: Record<TextField, string>;
  regions: string[];
  skills: Skill[];
  apply_mode: string;
  job_checking_enabled: boolean;
  auto_enrich_enabled: boolean;
  pace_active_days: number;
}

let keys = 0;
export const newSkill = (item?: Parameters<typeof skillRow>[0]): Skill => ({ key: ++keys, ...skillRow(item) });

const NUMBER_FIELDS = Object.keys(NUMBER_RULES) as NumberField[];

/** What the form shows for a saved profile, before anything is typed. */
export function formOf(profile: Profile): ProfileForm {
  const text = {} as Record<TextField, string>;
  for (const [name] of ABOUT_FIELDS) text[name] = profile[name] ?? "";
  for (const name of NUMBER_FIELDS) {
    const value = profile[name] as number | null | undefined;
    text[name] = value === null || value === undefined ? "" : String(value);
  }
  text.country = (profile.country || "").toUpperCase();
  text.links = linksText(profile.links);
  text.default_rewrite_level = String(profile.default_rewrite_level);
  text.preferred_format = profile.preferred_format || "pdf";
  text.cover_letter_mode = profile.cover_letter_mode;
  text.pace_active_start_min = toClock(profile.pace_active_start_min);
  text.pace_active_end_min = endClock(profile.pace_active_end_min);
  text.pace_timezone = profile.pace_timezone || "UTC";
  return {
    text,
    regions: (profile.regions ?? []).map((code) => String(code).toUpperCase()),
    skills: (profile.skills_inventory ?? []).slice(0, 200).map(newSkill),
    apply_mode: profile.apply_mode,
    job_checking_enabled: profile.job_checking_enabled !== false,
    auto_enrich_enabled: Boolean(profile.auto_enrich_enabled),
    pace_active_days: Number(profile.pace_active_days),
  };
}

/** The same edits, whichever rows they are in. */
export const sameForm = (a: ProfileForm, b: ProfileForm): boolean => {
  const plain = ({ skills, ...rest }: ProfileForm) => ({
    ...rest,
    skills: skills.map(({ name, years, level }) => ({ name, years, level })),
  });
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
};

const RULES: Partial<Record<TextField, Rule>> = {
  contact_email: { type: "email" },
  ...NUMBER_RULES,
};

/** What is wrong with each field, by its name, and with each skill by `skill:{key}:name|years`. */
export function problemsOf(form: ProfileForm): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [name, rule] of Object.entries(RULES) as [TextField, Rule][]) {
    const problem = problemOf(form.text[name], rule);
    if (problem) found[name] = problem;
  }
  for (const row of form.skills) {
    const name = skillNameProblem(row);
    if (name) found[`skill:${row.key}:name`] = name;
    const years = problemOf(row.years, SKILL_RULES.years);
    if (years) found[`skill:${row.key}:years`] = years;
  }
  return found;
}

/** What `PUT /profile` is sent. Times the field cannot read keep what was saved. */
export function changeOf(form: ProfileForm, saved: Profile): ProfileChange {
  const { text } = form;
  const data: Record<string, unknown> = {};
  for (const [name] of ABOUT_FIELDS) {
    const value = name === "phone_e164" ? phoneValue(text[name]) : text[name].trim();
    data[name] = value || null;
  }
  if (!data.contact_email) delete data.contact_email;
  data.country = text.country || null;
  data.links = parseLinks(text.links);
  data.regions = form.regions;
  data.skills_inventory = skillsPayload(form.skills);
  data.apply_mode = form.apply_mode;
  data.job_checking_enabled = form.job_checking_enabled;
  data.auto_enrich_enabled = form.auto_enrich_enabled;
  data.default_rewrite_level = Number(text.default_rewrite_level);
  data.preferred_format = text.preferred_format;
  data.cover_letter_mode = text.cover_letter_mode;
  for (const name of NUMBER_FIELDS) {
    if (text[name] !== "") data[name] = Number(text[name]);
  }
  data.pace_active_start_min = fromClock(text.pace_active_start_min, saved.pace_active_start_min);
  data.pace_active_end_min = fromEndClock(text.pace_active_end_min, saved.pace_active_end_min);
  data.pace_timezone = text.pace_timezone.trim();
  data.pace_active_days = form.pace_active_days;
  return data as ProfileChange;
}

/** The names a person reads, for "Check Phone: …". */
export const LABELS: Record<string, string> = {
  ...Object.fromEntries(ABOUT_FIELDS.map(([name, text]) => [name, text])),
  country: "Country",
  links: "Links",
  regions: "Where you apply",
  skills_inventory: "Skills inventory",
  apply_mode: "Mode",
  job_checking_enabled: "Check for new jobs",
  default_rewrite_level: "Rewrite level",
  preferred_format: "Preferred resume format",
  cover_letter_mode: "Cover letters",
  auto_min_fit_score: "Minimum fit score for Auto (strong fits)",
  jobs_per_day_searches: "Jobs per day from searches",
  jobs_per_day_alerts: "Jobs per day from email alerts",
  enrich_batch_size: "Auto-fill batch size",
  auto_enrich_enabled: "Auto-fill details automatically",
  ghost_after_days: "Mark as no reply after (days)",
  follow_up_after_days: "Suggest a follow-up after (days)",
  pace_max_per_day: "Applications per day",
  pace_min_interval_minutes: "Minutes between applications",
  pace_active_start_min: "Active from",
  pace_active_end_min: "Active until",
  pace_timezone: "Time zone",
  per_company_cap_30d: "Applications per company in 30 days",
  max_open_per_company: "Open applications per company",
  max_ready_backlog: "Ready-to-submit backlog",
  pace_active_days: "Active days",
};

/**
 * The fields a 422 names, each with the server's words, and the sentence for the form: the
 * deepest part of each path that is a field here, as the old page found it.
 */
export function refusedFields(problems: Problem[]): { fields: Record<string, string>; text: string | null } {
  const fields: Record<string, string> = {};
  let text: string | null = null;
  for (const { path, message } of problems) {
    const name = [...path].reverse().find((part) => Object.hasOwn(LABELS, part));
    if (!name) continue;
    fields[name] ??= message;
    text ??= `Check ${LABELS[name]}: ${message}.`;
  }
  return { fields, text };
}
