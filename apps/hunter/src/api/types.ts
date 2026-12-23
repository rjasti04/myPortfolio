/** Wire types for `/hunter/*`. Source: `server/schemas/hunter*.py`. */

export interface Application {
  id: string;
  posting_id: string;
  status: string;
  status_changed_at: string | null;
  block_reason: string | null;
  target: string;
  title: string | null;
  company: string | null;
  company_key: string | null;
  source: string | null;
  source_kind: string | null;
  employer_match_state: string | null;
  employer_target: string | null;
  found_on: string | null;
  apply_url: string | null;
  fit_score: number | null;
  rewrite_level: number | null;
  apply_mode_at_decision: string | null;
  submitted_at: string | null;
  /** Sent long ago without a reply. */
  ghosted: boolean;
  /** Goes back with a change, so that nobody overwrites a newer one. */
  version: number;
  allowed_moves: string[];
}

export interface Applications {
  /** The 500 that changed last. */
  items: Application[];
  /** Per status, of all of them. */
  counts: Record<string, number>;
}

/** What a move answers, as far as a list needs it. */
export interface MovedApplication {
  application: Application;
  allowed_actions: string[];
}

export interface Suggestion {
  id: string;
  application_id: string;
  title: string | null;
  company: string | null;
  source: string;
  from_state: string | null;
  to_state: string;
  /** 0 to 1. The API sends a decimal as text. */
  confidence: string | number | null;
  status: string;
}

export interface Setup {
  profile_ready: boolean;
  profile_missing: string[];
  active_resume: { id: string; name: string } | null;
  resumes: number;
  core_answers: { answered: number; total: number; missing: string[] };
  mail: { connected: boolean; state: string | null; provider: string | null };
  applications: number;
  complete: boolean;
}

export interface FollowUp {
  application_id: string;
  title: string | null;
  company: string | null;
  submitted_at: string | null;
  follow_up_count: number;
  draft: { subject: string; body: string; mailto: string };
}

export interface NewLink {
  url: string;
  via: "paste" | "share_target" | "bookmarklet" | "extension";
  title?: string;
  text?: string;
  apply_href?: string;
}

export interface LinkResult {
  created: boolean;
  application_id: string;
  status: string;
  block_reason: string | null;
}

export interface EnrichResult {
  processed: number;
  enriched: number;
  failed: number;
  message: string;
  throttled: boolean;
}

export interface Posting {
  title: string | null;
  company: string | null;
  target: string;
  source: string;
  source_kind: string | null;
  locations: string[];
  workplace_type: string | null;
  employment_type: string | null;
  /** The API sends a decimal as text. */
  salary_min: string | number | null;
  salary_max: string | number | null;
  salary_currency: string | null;
  shared_url: string | null;
  canonical_url: string | null;
  apply_url: string | null;
  fit_score: number | null;
  fit_detail: FitDetail | null;
  employer_match_state: string | null;
  employer_target: string | null;
  found_on: string | null;
}

/** Points per part, as `services/hunter/fit.py` gives them. */
export type FitDetail = Partial<
  Record<"title" | "skills" | "seniority" | "location", { points: number; max: number; missing?: string[] }>
>;

/** One bullet of the tailored resume, next to the one it came from. */
export interface Change {
  section: string;
  section_label: string | null;
  bullet_id: string | null;
  kind: "kept" | "reworded" | "added" | "removed";
  text: string;
  master_text?: string | null;
  flags?: string[];
}

export interface Claim {
  id: string;
  text: string;
  reason: string;
}

export interface Package {
  document_id: string;
  filename: string;
  rewrite_level: number;
  /** What an approval names, so that nobody approves what they have not seen. */
  package_sha256: string;
  diff: Change[];
  unverified_claims: Claim[];
  verification: {
    coverage?: { supported: string[]; covered: string[]; missing: string[]; score: number } | null;
    tailoring?: {
      requested_level: number;
      applied_level: number;
      fallback_reason: string | null;
      jd_truncated: boolean;
    } | null;
  };
  target_title: string | null;
}

export interface PlannedAnswer {
  question_key: string;
  question_text: string;
  source: string;
  answer_mode: string;
  sensitivity: string;
  /** Never there for a sensitive one. */
  value: unknown;
  masked: boolean;
  required: boolean;
}

export interface JobEvent {
  id: number;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  actor: string;
  reason_code: string | null;
  created_at: string | null;
  details: { autonomous?: boolean; unconfirmed_claims?: Claim[] } | null;
}

export interface OutreachDrafts {
  application_note: { text: string; char_count: number };
  linkedin_dm: { text: string; word_count: number };
  cold_email: { subject: string; body: string; word_count: number };
}

/** Everything about one job. A change to it answers the whole of it again. */
export interface JobDetail extends MovedApplication {
  posting: Posting;
  package: Package | null;
  answers_plan: PlannedAnswer[];
  outreach_drafts: OutreachDrafts | null;
  events: JobEvent[];
  allowed_outcomes: string[];
  /** Who submits: `user`, or `form_bot` and `portal_bot` for Hunter. */
  executor: string;
  scheduled_at: string | null;
}

export interface FetchedDescription {
  status: "ok" | "blocked";
  message: string | null;
}

export interface ResumeFile {
  id: string;
  kind: string;
  filename: string;
  label: string | null;
  active: boolean;
  /** Of a tailored copy. Only a draft can still change. */
  state: "draft" | "approved" | "sent" | null;
}

export interface Answer {
  question_key: string;
  /** "global", or "company:" and the employer's key. */
  scope: string;
  question_text: string | null;
  answer_mode: string;
  value: unknown;
}

export interface SponsorYear {
  source: string;
  fiscal_year: number;
  initial_approvals: number | null;
  continuing_approvals: number | null;
  lca_certified: number | null;
}

export interface Sponsors {
  data_loaded: boolean;
  imports: { source: string; fiscal_year: number }[];
  company: string | null;
  match: string;
  employers: { display_name: string; state: string | null; years: SponsorYear[] }[];
  disclaimer: string;
}
