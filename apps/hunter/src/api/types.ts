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

/** A resume, or a copy of one, as `GET /hunter/documents` lists it. */
export interface ResumeFile {
  id: string;
  /** `master_resume` for one of the user's own, else `tailored_resume` or `cover_letter`. */
  kind: string;
  filename: string;
  label: string | null;
  /** The base resume a copy was made from. */
  parent_id: string | null;
  size_bytes: number;
  rewrite_level: number | null;
  /** The default: Hunter tailors from it. */
  active: boolean;
  archived_at: string | null;
  /** False when Hunter could not read its sections. */
  parsed: boolean;
  created_at: string | null;
  /** Of a tailored copy: the job that sent it, else the one that uses it. */
  application: { id: string; title: string | null; company: string | null; status: string } | null;
  /** Of a tailored copy. Only a draft can still change. */
  state: "draft" | "approved" | "sent" | null;
  /** Of a base resume. */
  tailored_count: number;
  deletable: boolean;
  /** Why it cannot be deleted. */
  delete_blocked: string | null;
}

/** A saved search, as far as a name for it goes. */
export interface SearchName {
  id: string;
  name: string;
}

/** One resume of an experiment, and how it did. Rates are 0 to 1. */
export interface Variant {
  document_id: string;
  label: string;
  assigned: number;
  submitted: number;
  responded: number;
  response_rate: number | null;
  /** The 95% range. */
  ci_low: number | null;
  ci_high: number | null;
  p_value: number | null;
}

export interface Experiment {
  id: string;
  name: string;
  status: "active" | "stopped";
  /** Null: applications from every search take part. */
  search_id: string | null;
  min_per_variant: number;
  started_at: string | null;
  stopped_at: string | null;
  winner_document_id: string | null;
  verdict: "collecting" | "leader" | "no_clear_winner";
  leader_document_id: string | null;
  p_value: number | null;
  variants: Variant[];
  created_at: string | null;
}

export interface NewExperiment {
  name: string;
  variant_document_ids: string[];
  search_id: string | null;
  min_per_variant: number;
}

/** What a translation's check found. Every part may be missing. */
export interface TranslationCheck {
  passed?: boolean;
  numbers?: { missing?: string[]; extra?: string[] };
  entities?: { missing?: string[] };
  length_ratio?: number;
  untranslated?: string[];
}

/** What the check of a LinkedIn text found. */
export interface LinkedInCheck {
  passed?: boolean;
  numbers?: { invented?: string[] };
  entities?: { invented?: string[] };
  length?: { limit: number; original?: number; truncated?: boolean };
  consistency?: TranslationCheck | null;
}

/** A translation, or one LinkedIn text. What the model wrote is in `output`. */
export interface Translation {
  id: string;
  kind: string;
  source_kind: string;
  source_document_id: string | null;
  target_lang: string;
  passed: boolean;
  check_result: TranslationCheck & LinkedInCheck;
  created_at: string | null;
  /** `text` for pasted text, `resume` for a resume; `text` and `english` for LinkedIn. */
  output: { text?: unknown; english?: unknown; resume?: unknown };
}

export interface NewTranslation {
  source: "document" | "text";
  target_lang: string;
  document_id?: string;
  text?: string;
}

export interface LinkedInText {
  headline: Translation;
  about: Translation;
}

export interface NewLinkedInText {
  target_lang: string;
  tone: string;
  /** Without it, the default resume. */
  document_id?: string;
}

/** Of one part of a split. `key` of a base resume is its id: it is never shown. */
export interface RateRow {
  key: string;
  submitted: number;
  responded: number;
  response_rate: number;
  label: string | null;
}

export type Funnel = Record<
  "tailored" | "submitted" | "responded" | "interviewing" | "offer" | "rejected" | "ghosted",
  number
>;

export interface Metrics {
  days: number;
  start_date: string | null;
  end_date: string | null;
  funnel: Funnel;
  response_rate: number;
  by_apply_mode: RateRow[];
  by_rewrite_level: RateRow[];
  by_source: RateRow[];
  by_master_variant: RateRow[];
}

export interface RetargetSuggestion {
  /** `{rule}:{subject}`. */
  id: string;
  rule: string;
  title: string;
  detail: string;
  /** Counts only. */
  evidence: Record<string, number>;
  action: { kind: string; target_id: string | null; value: number | string | null };
}

/** The latest two weeks, and what Hunter suggests from them. */
export interface RetargetReport {
  id: string;
  period_start: string;
  period_end: string;
  created_at: string | null;
  /** Without the dismissed ones. */
  suggestions: RetargetSuggestion[];
  dismissed_count: number;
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
