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

/** A public job board a search polls (`SearchBoard`). Only Lever has a region. */
export interface SearchBoard {
  ats: string;
  token: string;
  region: string;
}

/** Where a search looks (`SearchScope`). */
export type SearchScope = "listed" | "known" | "all";

/** `SearchCriteria`, as the server answers it: every key, with its defaults. */
export interface SearchCriteria {
  roles: string[];
  keywords: string[];
  exclude_keywords: string[];
  locations: string[];
  workplace_types: string[];
  employment_types: string[];
  seniority: string[];
  min_salary: number | null;
  salary_currency: string | null;
  boards: SearchBoard[];
  hide_ghost: boolean;
  require_salary: boolean;
  require_sponsor: boolean;
  scope: SearchScope;
  use_search_api: boolean;
}

/** `SearchOut`. */
export interface Search extends SearchName {
  criteria: SearchCriteria;
  auto_queue: boolean;
  master_document_id: string | null;
  rewrite_level_override: number | null;
  apply_mode_override: string | null;
  poll_interval_minutes: number;
  max_new_per_day: number | null;
  last_matched_at: string | null;
  paused_at: string | null;
  created_at: string | null;
}

/** `SearchIn`, as the live page sends it: no key whose value is null. */
export interface NewSearch {
  name: string;
  criteria: Partial<SearchCriteria>;
  max_new_per_day?: number;
}

/** `SearchPatch`: only what changed. `max_new_per_day: null` takes the limit off. */
export interface SearchChange {
  name?: string;
  criteria?: SearchCriteria;
  max_new_per_day?: number | null;
  auto_queue?: boolean;
  paused?: boolean;
}

/** `PollNowOut`. */
export interface PollNow {
  search_id: string;
  boards: number;
  next_poll_at: string;
}

/** `SponsorStatusOut`: whether the H-1B filter has data to filter by. */
export interface SponsorStatus {
  data_loaded: boolean;
  imports: { source: string; fiscal_year: number; imported_at: string; employers: number }[];
}

/** `MailStatusOut`. `state` is null, `pending`, `active`, `error` or `revoked`. */
export interface MailStatus {
  connected: boolean;
  provider: string | null;
  address: string | null;
  state: string | null;
  inbound_address: string | null;
  scopes_granted: string | null;
  last_sync_at: string | null;
  last_success_at: string | null;
  last_error_code: string | null;
  /** By `google`, `ms_graph_oauth`, `imap` and `forward`, or the provider's own name. */
  providers_available: Record<string, boolean>;
  imap_allowed_hosts: string[];
  operator_access_notice: string;
  /** False where the provider keeps its grant after a disconnect (Microsoft). */
  provider_revoked_on_disconnect?: boolean | null;
  disconnect_notice?: string | null;
}

/** `GoogleStartOut` and `MicrosoftStartOut`: where the browser goes to sign in. */
export interface MailSignIn {
  auth_url: string;
}

/** `ImapIn` without its app password, which goes separately and is emptied once sent. */
export interface ImapDetails {
  host: string;
  username: string;
}

/** `ForwardOut`. */
export interface ForwardAddress {
  inbound_address: string;
}

/** `MailMessageOut`. The subject and excerpt are redacted on the server. */
export interface MailMessage {
  id: string;
  received_at: string | null;
  from_domain: string | null;
  subject_redacted: string | null;
  message_class: string;
  class_source: string;
  confidence: string | number | null;
  application_id: string | null;
  dkim_aligned: boolean;
  excerpt_redacted: string | null;
}

/** `PortalAccountOut`. The password never comes with it. */
export interface PortalAccount {
  id: string;
  vendor: string;
  company_name: string | null;
  tenant_host: string | null;
  login_url: string | null;
  login_email: string;
  username: string | null;
  origin: string;
  state: string;
  auth_kind: string;
  rotation_recommended: boolean;
  has_password: boolean;
  secret_version: number | null;
  created_at: string | null;
  last_login_at: string | null;
  purged_at: string | null;
  bot_access_enabled: boolean;
  status_checks_enabled: boolean;
  last_status_check_at: string | null;
  next_status_check_at: string | null;
}

/** `PortalAccountsOut`. */
export interface PortalAccounts {
  items: PortalAccount[];
  operator_access_notice: string;
}

/** `PortalAccountIn` without its password, which goes separately and is emptied once sent. */
export interface NewPortalAccount {
  mode: "import" | "generate";
  vendor: string;
  login_url: string;
  login_email: string;
  username?: string;
  company_name?: string;
}

/** `PortalAccountCreatedOut`. The generated password is taken out before anything keeps it. */
export interface PortalAccountCreated {
  account: PortalAccount;
  generated_password: string | null;
}

/** `RevealOut`. */
export interface Revealed {
  login_url: string;
  login_email: string;
  username: string | null;
  password: string;
}

/** `PortalAutomationIn` and `PortalAutonomousIn`. The version is the one the status served. */
export interface PortalSwitch {
  vendor: string;
  enabled: boolean;
  consent_version?: string | null;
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

/** A saved answer as `/answers` lists it (`AnswerOut`). */
export interface StoredAnswer extends Answer {
  answer_mode: "saved" | "ask" | "decline";
  /** "special" for a special-category question, whose value the page keeps out of sight. */
  sensitivity: "normal" | "special";
  value_kind: string;
  source: string;
  use_count: number;
  last_used_at: string | null;
  updated_at: string | null;
}

/** `AnswerIn`: what `PUT /answers/{question_key}` takes. */
export interface NewAnswer {
  scope: "global";
  answer_mode: "saved" | "ask" | "decline";
  value_kind: "text" | "boolean" | "select" | "multi_select" | "number" | "date";
  /** Only with `answer_mode` "saved". */
  value?: string | number | boolean | string[];
}

/** One question of the catalog (`CatalogQuestion`). */
export interface CatalogQuestion {
  key: string;
  category: string;
  typical_phrasings: string[];
  answer_type: string;
  sensitivity: "standard" | "personal" | "special_category";
  voluntary: boolean;
  truth_critical: boolean;
  ai_may_draft: boolean;
  default_mode: "saved" | "ask" | "decline";
  options: string[] | null;
  regions: string[];
  /** For the people who keep the catalog. The page never shows it. */
  notes: string | null;
  /** One of the questions nearly every application asks. */
  core: boolean;
}

export interface Catalog {
  version: string;
  count: number;
  regions: string[];
  questions: CatalogQuestion[];
}

export interface SkillItem {
  name: string;
  years?: number | null;
  level?: "familiar" | "proficient" | "expert" | null;
}

export interface LinkItem {
  label: string;
  url: string;
}

/** `ProfileOut`. */
export interface Profile {
  legal_first_name: string | null;
  legal_middle_name: string | null;
  legal_last_name: string | null;
  preferred_name: string | null;
  contact_email: string;
  phone_e164: string | null;
  city: string | null;
  region: string | null;
  postal_code: string | null;
  country: string | null;
  links: LinkItem[];
  current_employer: string | null;
  current_title: string | null;
  apply_mode: string;
  auto_min_fit_score: number;
  default_rewrite_level: number;
  cover_letter_mode: string;
  pace_max_per_day: number;
  pace_min_interval_minutes: number;
  /** Minutes after midnight. */
  pace_active_start_min: number;
  /** Minutes after midnight, 1440 for the end of the day. */
  pace_active_end_min: number;
  pace_timezone: string;
  /** Bit i is weekday i, Monday = 1 ... Sunday = 64. */
  pace_active_days: number;
  per_company_cap_30d: number;
  max_open_per_company: number;
  max_ready_backlog: number;
  /** The API sends a decimal as text. */
  ai_daily_budget_usd: string;
  ai_daily_budget_ceiling_usd: string;
  ghost_after_days: number;
  regions: string[];
  skills_inventory: SkillItem[];
  narrative_anchors?: { domain_trigger: string; pain_point: string; proof_points: string }[] | null;
  use_plus_alias: boolean;
  job_checking_enabled: boolean;
  jobs_per_day_searches: number;
  jobs_per_day_alerts: number;
  auto_enrich_enabled: boolean;
  enrich_batch_size: number;
  enrich_retry_minutes: number;
  paused_at: string | null;
  paused_reason: string | null;
  follow_up_after_days: number;
  auto_mode_confirmed_at: string | null;
  warmup_remaining: number;
  parse_max_tokens: number | null;
  tailor_max_tokens: number | null;
  preferred_format: "pdf" | "docx";
  /** The modes this server can run. Without its worker, the automatic ones are not among them. */
  available_modes: string[];
}

/** `ProfileIn`: any part of the profile, as `PUT /profile` takes it. */
export type ProfileChange = Partial<
  Omit<
    Profile,
    | "contact_email"
    | "ai_daily_budget_ceiling_usd"
    | "paused_at"
    | "paused_reason"
    | "auto_mode_confirmed_at"
    | "warmup_remaining"
    | "available_modes"
  >
> & {
  contact_email?: string;
};

/** One portal an account may let Hunter use (`PortalVendorStatusOut`). */
export interface PortalVendorStatus {
  vendor: string;
  label: string;
  /** False for one that only reads statuses. */
  applies: boolean;
  experimental: boolean;
  enabled: boolean;
  available: boolean;
  consent_text: string;
  consent_version: string;
  consent_expires_at: string | null;
  autonomous_enabled: boolean;
  autonomous_consent_text: string;
  autonomous_consent_version: string | null;
  autonomous_expires_at: string | null;
}

/** `AutomationStatusOut`: what `/automation/status` and its three changes answer. */
export interface AutomationStatus {
  worker_enabled: boolean;
  worker_online: boolean;
  last_ping_at: string | null;
  consent_state: "ok" | "expiring" | "expired";
  consent_expires_at: string | null;
  paused_at: string | null;
  paused_reason: string | null;
  warmup_remaining: number;
  effective_mode: string;
  /** The next moment the pace allows a submission, or null when it allows none. */
  next_slot: string | null;
  clicks_today: number;
  portal_automation_available: boolean;
  portal_automation_offered: boolean;
  portal_automation_enabled: boolean;
  portal_consent_text: string;
  portal_consent_version: string;
  portal_consent_expires_at: string | null;
  portal_vendors: PortalVendorStatus[];
}

/** `SearchDiscoveryOut`. */
export interface SearchDiscovery {
  search_id: string;
  name: string;
  paused: boolean;
  boards: number;
  last_polled_at: string | null;
  next_poll_at: string | null;
  last_error: string | null;
  found_last_24h: number;
  found_today: number;
  daily_cap: number | null;
  last_matched_at: string | null;
}

/** How the employer match is doing with the LinkedIn and Indeed jobs (`EmployerMatchStatusOut`). */
export interface EmployerMatchStatus {
  enabled: boolean;
  matched_7d: number;
  pending: number;
  late: number;
  unmatched: number;
}

export interface KnownBoard {
  id: string;
  ats: string;
  token: string;
  site: string | null;
  company_name: string | null;
  origin: string;
  muted: boolean;
}

/** `DiscoveryStatusOut`. */
export interface DiscoveryStatus {
  items: SearchDiscovery[];
  employer_match: EmployerMatchStatus | null;
  known_boards: KnownBoard[];
  search_api: { enabled: boolean; calls_today: number; cap: number } | null;
}

/** One of the user's own Bedrock API keys (`AIKeyOut`). The key itself never comes back. */
export interface AIKey {
  id: string;
  label: string;
  region: string;
  model_id: string;
  /** The key's last four characters. */
  key_hint: string;
  reads_documents: boolean;
  active: boolean;
  created_at: string;
  last_used_at: string | null;
  last_checked_at: string | null;
  /** One of the `ai_key_*` codes. */
  last_error: string | null;
  calls: number;
  input_tokens: number;
  output_tokens: number;
}

/** `AIKeysOut`. */
export interface AIKeys {
  /** False while the server has no key to seal them with. */
  configured: boolean;
  /** Null for the System key. */
  active_key_id: string | null;
  system_model_id: string;
  max_keys: number;
  regions: string[];
  model_suggestions: string[];
  /** Oldest first. */
  keys: AIKey[];
}

/** `AIKeyIn`. `api_key` is emptied as soon as it has been sent. */
export interface NewAIKey {
  label: string;
  region: string;
  model_id: string;
  api_key: string;
  activate: boolean;
}

/** `StepUpOut`. */
export interface StepUpGrant {
  step_up_expires_at: string;
  max_age_seconds: number;
}
