import type {
  Answer,
  Change,
  Claim,
  JobDetail,
  JobEvent,
  PlannedAnswer,
  Posting,
  Sponsors,
  SponsorYear,
} from "@/api/types";
import type { Step } from "@/api/steps";
import { dayOf } from "@/lib/dates";
import { titleOf, TRAIL, trailStep } from "./jobs";
import { EVENT_TYPES, humanize, label, sourceLabel, SPONSOR_SOURCES, statusLabel } from "./labels";
import { webUrl } from "./share";

/** The posting on the web: where to apply, else where it was found. */
export function postingLink({ application, posting }: JobDetail): string | null {
  const links = [posting.apply_url, application.apply_url, posting.canonical_url, posting.shared_url];
  for (const link of links) {
    const url = webUrl(link);
    if (url) return url.href;
  }
  return null;
}

export const titleOfDetail = (detail: JobDetail): string =>
  titleOf({
    title: detail.posting.title?.trim() || detail.application.title,
    company: detail.posting.company || detail.application.company,
    apply_url: postingLink(detail),
  });

/** "Via job alert email", or "". */
export function viaLabel(posting: Posting): string {
  const via = sourceLabel(posting);
  return via && `Via ${via.charAt(0).toLowerCase()}${via.slice(1)}`;
}

/** "$150,000 to $180,000", or null. */
export function payOf({ salary_min, salary_max, salary_currency }: Posting): string | null {
  const money = (amount: string | number | null): string | null => {
    const value = Number(amount);
    if (amount === null || !Number.isFinite(value) || value <= 0) return null;
    const style = { maximumFractionDigits: 0 };
    if (!salary_currency) return value.toLocaleString(undefined, style);
    try {
      return value.toLocaleString(undefined, { ...style, style: "currency", currency: salary_currency });
    } catch {
      // Not a currency that the browser knows.
      return `${value.toLocaleString(undefined, style)} ${salary_currency}`;
    }
  };
  const [from, to] = [money(salary_min), money(salary_max)];
  if (from && to && from !== to) return `${from} to ${to}`;
  if (from) return to ? from : `From ${from}`;
  return to && `Up to ${to}`;
}

type StepName = Step["is"];

/** Every step in the order it is offered. */
const STEPS: StepName[] = [
  "resolve_uncertain",
  "approve",
  "unschedule",
  "tailor",
  "applied",
  "outcome",
  "reopen",
  "undo",
  "skip",
];

const FIRST: Record<string, StepName> = {
  submit_uncertain: "resolve_uncertain",
  ready_for_review: "approve",
  awaiting_submission: "applied",
  submitted: "outcome",
  responded: "outcome",
  interviewing: "outcome",
  offer: "outcome",
};

/** What the server allows now, and which of it the job is waiting for. */
export function stepsOf({ application, allowed_actions, package: resume }: JobDetail) {
  const steps = STEPS.filter((step) => allowed_actions.includes(step) && (step !== "approve" || resume));
  const wanted = FIRST[application.status];
  const first = wanted && steps.includes(wanted) ? wanted : steps.includes("tailor") ? "tailor" : null;
  return { steps, first };
}

/** Found on the employer's own site after it was tailored for another one. */
export const canSwitch = ({ application, posting }: JobDetail): boolean =>
  application.status === "ready_for_review" &&
  (posting.employer_match_state === "late" || application.employer_match_state === "late");

/** The statuses in which it is still to be sent. */
const BEFORE_SUBMIT = new Set([
  "queued",
  "tailoring",
  "needs_input",
  "ready_for_review",
  "awaiting_submission",
  "scheduled",
  "submitting",
  "awaiting_verification",
]);

export const isByHunter = ({ executor }: JobDetail): boolean => executor === "form_bot" || executor === "portal_bot";

/** Who will submit it, or null once that is past. `at` is the time it is scheduled for. */
export function submitterOf(detail: JobDetail, at: string | null): string | null {
  const { status } = detail.application;
  if (!BEFORE_SUBMIT.has(status)) return null;
  if (!isByHunter(detail)) return "You submit this on the employer's site.";
  if (at) return `Hunter will submit this at ${at}.`;
  return status === "ready_for_review" ? "Hunter will submit this once you approve it." : "Hunter will submit this.";
}

export interface Stage {
  name: string;
  /** "3 Dec 2026", where it is known. */
  day: string | null;
  is: "done" | "here" | "ahead";
}

/** The job's way so far: the six stages of its trail, with the day it came to each. */
export function stagesOf({ application, events }: JobDetail): Stage[] {
  const moves = events.filter(({ to_status }) => to_status);
  const step = trailStep(application.status);
  // One that is closed got as far as where it was before that.
  const last = moves.findLast(({ to_status }) => trailStep(to_status as string) >= 0);
  const reached = step >= 0 ? step : last ? trailStep(last.to_status as string) : 0;
  return TRAIL.map((name, at) => {
    if (at > reached) return { name, day: null, is: "ahead" };
    const came =
      at === 0
        ? (events[0]?.created_at ?? null)
        : name === "Applied"
          ? application.submitted_at
          : (moves.findLast(({ to_status }) => trailStep(to_status as string) === at)?.created_at ?? null);
    return { name, day: dayOf(came), is: at === step ? "here" : "done" };
  });
}

const ACTORS: Record<string, string> = {
  user: "you",
  system: "Hunter",
  mail: "your email",
  worker: "Hunter's browser",
};

/** "Queued → Tailoring", and who did it. */
export function describeEvent({ event_type, from_status, to_status, actor }: JobEvent): { what: string; by: string } {
  const what = !to_status
    ? label(EVENT_TYPES, event_type)
    : from_status
      ? `${statusLabel(from_status)} → ${statusLabel(to_status)}`
      : statusLabel(to_status);
  return { what, by: actor && `by ${label(ACTORS, actor)}` };
}

/** The claims that Autonomous mode sent without a tick, or null when it did not send this one. */
export function sentClaims(events: JobEvent[]): Claim[] | null {
  const sent = events.findLast(({ event_type, details }) => event_type === "auto_approved" && details?.autonomous);
  return sent ? (sent.details?.unconfirmed_claims ?? []) : null;
}

/** Changes under the part of the resume they are in, in its order. */
export function bySection(changes: Change[]): { name: string; changes: Change[] }[] {
  const sections = new Map<string, Change[]>();
  for (const change of changes) {
    const name = change.section_label || humanize(change.section);
    sections.set(name, [...(sections.get(name) ?? []), change]);
  }
  return [...sections].map(([name, own]) => ({ name, changes: own }));
}

/** The words of a question, as the server compares them. */
const wordsOf = (question: string): string =>
  question
    .normalize("NFKC")
    // Both ways, so that "ß" is "ss" there as well.
    .toUpperCase()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, " ")
    .trim();

/**
 * The saved answer that would be sent for a planned one, found as the server finds it: the one
 * for this employer, then the one for all, then one to a question in the same words, where the
 * last of several counts.
 */
export function savedFor(planned: PlannedAnswer, saved: Answer[], company: string | null): Answer | null {
  const scopes = [...(company ? [`company:${company}`] : []), "global"];
  const question = wordsOf(planned.question_text);
  const matches: ((answer: Answer) => boolean)[] = [
    ({ question_key }) => question_key === planned.question_key,
    ({ question_text }) => Boolean(question && question_text) && wordsOf(question_text as string) === question,
  ];
  for (const isMatch of matches) {
    for (const scope of scopes) {
      const found = saved.filter((answer) => answer.scope === scope && isMatch(answer)).at(-1);
      if (found) return found;
    }
  }
  return null;
}

/** What an answer says, in words. */
export function answerText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.map(answerText).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** What the public H-1B records say about the employer: the newest year of each source. */
export function sponsorText({ employers, imports, company }: Sponsors): string {
  const [employer] = employers;
  if (!employer) {
    const years = imports.map(({ fiscal_year }) => fiscal_year);
    if (!years.length) return "";
    const [from, to] = [Math.min(...years), Math.max(...years)];
    const sources = [...new Set(imports.map(({ source }) => label(SPONSOR_SOURCES, source)))].join(" and ");
    return `No match for ${company || "this company"} in ${sources}, FY${from}${from === to ? "" : `-FY${to}`}.`;
  }
  const name = employer.state ? `${employer.display_name} (${employer.state})` : employer.display_name;
  const counted = (source: string, one: string, many: string, count: (year: SponsorYear) => number) => {
    const year = employer.years.find((item) => item.source === source);
    if (!year) return [];
    const total = count(year);
    const words = total === 1 ? one : many;
    return [`FY${year.fiscal_year}: ${total.toLocaleString()} ${words} (${label(SPONSOR_SOURCES, source)})`];
  };
  const facts = [
    ...counted(
      "uscis_hub",
      "H-1B approval",
      "H-1B approvals",
      (year) => Number(year.initial_approvals ?? 0) + Number(year.continuing_approvals ?? 0),
    ),
    ...counted("dol_lca", "LCA certified", "LCAs certified", (year) => Number(year.lca_certified ?? 0)),
  ];
  return facts.length ? `${name}. ${facts.join("; ")}.` : `${name}.`;
}
