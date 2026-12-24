/** Made-up answers of the API, in its own shapes. No name here is of a real person or job. */
import type {
  AIKey,
  AIKeys,
  Answer,
  Application,
  Applications,
  AutomationStatus,
  CatalogQuestion,
  Change,
  DiscoveryStatus,
  Experiment,
  FollowUp,
  JobDetail,
  JobEvent,
  KnownBoard,
  LinkedInText,
  MailMessage,
  MailStatus,
  Metrics,
  OutreachDrafts,
  Package,
  PlannedAnswer,
  PortalAccount,
  PortalAccounts,
  PortalVendorStatus,
  Posting,
  Profile,
  ResumeFile,
  RetargetReport,
  Search,
  SearchDiscovery,
  Setup,
  Sponsors,
  SponsorStatus,
  StoredAnswer,
  Suggestion,
  Translation,
  Variant,
} from "@/api/types";
import type { User } from "@shared/types/auth.ts";

export const NOW = Date.parse("2026-12-23T09:00:00Z");
export const daysAgo = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();

export const user = (patch: Partial<User> = {}): User => ({
  id: "11111111-1111-4111-8111-111111111111",
  email: "sam@example.com",
  username: "sam",
  created_at: "2026-01-01T00:00:00Z",
  is_active: true,
  is_totp_enabled: false,
  email_verified_at: "2026-01-01T00:00:00Z",
  role: "admin",
  permissions: [],
  ...patch,
});

/** A token whose payload names the account. Nothing checks its signature on this side. */
export const tokenFor = (id: string): string => `head.${btoa(JSON.stringify({ sub: id }))}.signature`;

/** What the server lets a user do from each status (`services/hunter/applications.py`). */
const MOVES: Record<string, string[]> = {
  discovered: ["skipped"],
  queued: ["skipped"],
  needs_input: ["queued", "skipped"],
  ready_for_review: ["queued", "skipped"],
  awaiting_submission: ["skipped", "ready_for_review"],
  submit_uncertain: ["submitted", "skipped", "ready_for_review"],
  submitted: ["responded", "interviewing", "offer", "rejected", "withdrawn", "awaiting_submission"],
  responded: ["interviewing", "offer", "rejected", "withdrawn", "submitted"],
  interviewing: ["offer", "rejected", "withdrawn", "submitted", "responded"],
  offer: ["rejected", "withdrawn", "interviewing"],
  rejected: ["submitted", "responded", "interviewing"],
  skipped: ["queued"],
};

let made = 0;
export function job(patch: Partial<Application> = {}): Application {
  made += 1;
  const status = patch.status ?? "queued";
  return {
    id: `job-${made}`,
    posting_id: `posting-${made}`,
    status,
    status_changed_at: daysAgo(3),
    block_reason: null,
    target: "greenhouse",
    title: "Data Engineer",
    company: "Northwind",
    company_key: null,
    source: "link",
    source_kind: "paste",
    employer_match_state: null,
    employer_target: null,
    found_on: null,
    apply_url: "https://boards.greenhouse.io/northwind/jobs/1",
    fit_score: null,
    rewrite_level: null,
    apply_mode_at_decision: null,
    submitted_at: null,
    ghosted: false,
    version: 1,
    allowed_moves: MOVES[status] ?? [],
    ...patch,
  };
}

export function applications(items: Application[], counts?: Record<string, number>): Applications {
  const counted: Record<string, number> = {};
  for (const { status } of items) counted[status] = (counted[status] ?? 0) + 1;
  return { items, counts: counts ?? counted };
}

export const suggestion = (patch: Partial<Suggestion> = {}): Suggestion => ({
  id: "suggestion-1",
  application_id: "job-9",
  title: "Platform Engineer",
  company: "Fabrikam",
  source: "mail",
  from_state: "submitted",
  to_state: "interviewing",
  confidence: "0.92",
  status: "pending",
  ...patch,
});

export const followUp = (patch: Partial<FollowUp> = {}): FollowUp => ({
  application_id: "job-8",
  title: "Analytics Engineer",
  company: "Contoso",
  submitted_at: daysAgo(12),
  follow_up_count: 0,
  draft: {
    subject: "Following up on the Analytics Engineer role",
    body: "Hello,\n\nI applied for the Analytics Engineer role two weeks ago and am still very interested.\n\nKind regards\nSam",
    mailto: "mailto:?subject=Following%20up&body=Hello",
  },
  ...patch,
});

export const setup = (patch: Partial<Setup> = {}): Setup => ({
  profile_ready: true,
  profile_missing: [],
  active_resume: { id: "resume-1", name: "Data roles 2026" },
  resumes: 2,
  core_answers: { answered: 9, total: 12, missing: ["notice_period"] },
  mail: { connected: false, state: null, provider: null },
  applications: 20,
  complete: false,
  ...patch,
});

const ROLES: [title: string, company: string, target: string, status: string, patch?: Partial<Application>][] = [
  ["Senior Data Engineer", "Northwind Logistics", "greenhouse", "submit_uncertain", { fit_score: 84 }],
  ["Data Platform Engineer", "Fabrikam", "lever", "needs_input", { block_reason: "captcha_present", fit_score: 77 }],
  ["Analytics Engineer", "Contoso Retail", "linkedin", "needs_input", { block_reason: "jd_text_required" }],
  ["Staff Data Engineer", "Tailspin Energy", "ashby", "ready_for_review", { fit_score: 88, rewrite_level: 1 }],
  ["Machine Learning Engineer", "Wide World Importers", "greenhouse", "ready_for_review", { fit_score: 71 }],
  ["Data Engineer, Payments", "Woodgrove Bank", "workday", "awaiting_submission", { fit_score: 66 }],
  ["Backend Engineer, Python", "Adventure Works", "greenhouse", "queued", { fit_score: 58 }],
  ["Data Architect", "Proseware", "lever", "tailoring", { fit_score: 63 }],
  ["Senior Analytics Engineer", "Litware", "ashby", "discovered", { source: "search", source_kind: null }],
  ["Data Engineer II", "Lucerne Publishing", "greenhouse", "submitted", { fit_score: 74, ghosted: true }],
  ["Data Engineer, Growth", "Alpine Ski House", "lever", "submitted", { fit_score: 69 }],
  ["Business Intelligence Engineer", "Trey Research", "greenhouse", "responded", { fit_score: 52 }],
  ["Principal Data Engineer", "Graphic Design Institute", "ashby", "interviewing", { fit_score: 81 }],
  ["Data Engineering Lead", "Coho Winery", "lever", "interviewing", { fit_score: 79 }],
  ["Senior Data Engineer, Remote", "VanArsdel", "greenhouse", "offer", { fit_score: 90 }],
  ["ETL Developer", "Humongous Insurance", "workday", "rejected", { fit_score: 41 }],
  ["Database Administrator", "Blue Yonder Airlines", "greenhouse", "skipped", { fit_score: 28 }],
  ["Junior Data Analyst", "Margie's Travel", "linkedin", "skipped", { fit_score: 22 }],
];

/** A search that is well on its way. */
export const manyJobs = (): Application[] =>
  ROLES.map(([title, company, target, status, patch], at) => {
    const isOut = ["submitted", "responded", "interviewing", "offer", "rejected"].includes(status);
    return job({
      id: `job-${at + 1}`,
      title,
      company,
      target,
      status,
      status_changed_at: daysAgo((at * 7) % 23),
      submitted_at: isOut ? daysAgo(24 + at) : null,
      ...patch,
    });
  });

/** What the server offers on the job page, by status. */
const ACTIONS: Record<string, string[]> = {
  queued: ["tailor", "skip"],
  needs_input: ["tailor", "skip"],
  ready_for_review: ["tailor", "approve", "skip"],
  awaiting_submission: ["tailor", "applied", "skip"],
  scheduled: ["unschedule"],
  submit_uncertain: ["resolve_uncertain"],
  submitted: ["outcome"],
  responded: ["outcome"],
  interviewing: ["outcome"],
  offer: ["outcome"],
  rejected: ["reopen"],
  skipped: ["reopen"],
};
const OUTCOMES: Record<string, string[]> = {
  submitted: ["responded", "interviewing", "offer", "rejected", "withdrawn"],
  responded: ["interviewing", "offer", "rejected", "withdrawn"],
  interviewing: ["offer", "rejected", "withdrawn"],
  offer: ["rejected", "withdrawn"],
};

export const change = (patch: Partial<Change> = {}): Change => ({
  section: "e1",
  section_label: "Senior Engineer · Northwind",
  bullet_id: "e1-b1",
  kind: "reworded",
  text: "Built a streaming pipeline on Kafka that feeds 40 dashboards.",
  master_text: "Built a data pipeline that feeds 40 dashboards.",
  flags: [],
  ...patch,
});

export const tailored = (patch: Partial<Package> = {}): Package => ({
  document_id: "copy-1",
  filename: "Sam-Example-Tailspin-Energy.pdf",
  rewrite_level: 2,
  package_sha256: "a".repeat(64),
  diff: [
    change({
      section: "summary",
      section_label: "Summary",
      bullet_id: "s-b1",
      text: "Data engineer who builds and runs streaming platforms for energy trading.",
      master_text: "Data engineer who builds and runs data platforms.",
    }),
    change({ flags: ["technology:Kafka"] }),
    change({
      bullet_id: "e1-b2",
      kind: "added",
      text: "Cut the cost of the warehouse by a third by moving cold data to object storage.",
      master_text: null,
      flags: ["number:third"],
    }),
    change({ bullet_id: "e1-b3", kind: "kept", text: "Led a team of four engineers.", master_text: null }),
    change({
      section: "e2",
      section_label: "Engineer · Contoso",
      bullet_id: "e2-b1",
      kind: "removed",
      text: "Maintained the internal wiki.",
      master_text: null,
    }),
    change({
      section: "e2",
      section_label: "Engineer · Contoso",
      bullet_id: "e2-b2",
      kind: "kept",
      text: "Wrote the ingestion service that loads 2 TB a day.",
      master_text: null,
    }),
  ],
  unverified_claims: [],
  verification: {
    coverage: {
      supported: ["airflow", "kafka", "python", "terraform"],
      covered: ["kafka", "python", "airflow"],
      missing: ["terraform"],
      score: 0.75,
    },
    tailoring: { requested_level: 2, applied_level: 2, fallback_reason: null, jd_truncated: false },
  },
  target_title: "Staff Data Engineer",
  ...patch,
});

export const CLAIMS = [
  { id: "claim-1", text: "Built a streaming pipeline on Kafka that feeds 40 dashboards.", reason: "new_technology" },
  {
    id: "claim-2",
    text: "Cut the cost of the warehouse by a third by moving cold data to object storage.",
    reason: "new_number_scope_verb;not_in_source",
  },
];

export const plannedAnswer = (patch: Partial<PlannedAnswer> = {}): PlannedAnswer => ({
  question_key: "work_authorization",
  question_text: "Are you authorised to work in this country?",
  source: "saved",
  answer_mode: "saved",
  sensitivity: "normal",
  value: "Yes",
  masked: false,
  required: true,
  ...patch,
});

/** A private answer that the user has saved. */
export const savedAnswer = (patch: Partial<Answer> = {}): Answer => ({
  question_key: "gender",
  scope: "global",
  question_text: null,
  answer_mode: "saved",
  value: "Rather not say",
  ...patch,
});

export const PLAN: PlannedAnswer[] = [
  plannedAnswer(),
  plannedAnswer({
    question_key: "notice",
    question_text: "How much notice do you have to give?",
    source: "ask",
    answer_mode: "ask",
    value: null,
  }),
  plannedAnswer({
    question_key: "gender",
    question_text: "Gender",
    sensitivity: "special",
    masked: true,
    value: null,
    required: false,
  }),
  plannedAnswer({
    question_key: "veteran",
    question_text: "Veteran status",
    source: "catalog_default",
    answer_mode: "decline",
    value: null,
    required: false,
  }),
];

export const outreach = (patch: Partial<OutreachDrafts> = {}): OutreachDrafts => ({
  application_note: {
    text: "Your team moves energy data in real time, which is what I have built for six years.",
    char_count: 84,
  },
  linkedin_dm: {
    text: "Hello, I applied for the Staff Data Engineer role and would like to hear what the team works on.",
    word_count: 18,
  },
  cold_email: {
    subject: "Staff Data Engineer: six years of streaming data",
    body: "Hello,\n\nI applied for the role & would like to show you what I built.\n\nKind regards\nSam",
    word_count: 17,
  },
  ...patch,
});

export const event = (patch: Partial<JobEvent> = {}): JobEvent => {
  made += 1;
  return {
    id: made,
    event_type: "transition",
    from_status: null,
    to_status: null,
    actor: "system",
    reason_code: null,
    created_at: daysAgo(5),
    details: null,
    ...patch,
  };
};

export const posting = (patch: Partial<Posting> = {}): Posting => ({
  title: "Staff Data Engineer",
  company: "Tailspin Energy",
  target: "ashby",
  source: "search",
  source_kind: "job_alert",
  locations: ["Austin, TX", "Denver, CO"],
  workplace_type: "hybrid",
  employment_type: "FULL_TIME",
  salary_min: "170000.00",
  salary_max: "205000.00",
  salary_currency: "USD",
  shared_url: null,
  canonical_url: "https://jobs.ashbyhq.com/tailspin/1",
  apply_url: "https://jobs.ashbyhq.com/tailspin/1/application",
  fit_score: 88,
  fit_detail: {
    title: { points: 40, max: 40 },
    skills: { points: 31, max: 40, missing: ["flink", "scala"] },
    seniority: { points: 10, max: 10 },
    location: { points: 7, max: 10 },
  },
  employer_match_state: null,
  employer_target: null,
  found_on: null,
  ...patch,
});

/** A job as its own page gets it. `status` decides what can be done, unless told. */
export function detail(status: string, patch: Partial<JobDetail> = {}, own: Partial<Application> = {}): JobDetail {
  return {
    application: job({
      id: "job-4",
      title: "Staff Data Engineer",
      company: "Tailspin Energy",
      target: "ashby",
      status,
      fit_score: 88,
      rewrite_level: 2,
      ...own,
    }),
    posting: posting(),
    package: tailored(),
    answers_plan: PLAN,
    outreach_drafts: null,
    events: [
      event({ event_type: "created", created_at: daysAgo(9), actor: "user" }),
      event({ from_status: "queued", to_status: "tailoring", created_at: daysAgo(8), actor: "user" }),
      event({ from_status: "tailoring", to_status: "ready_for_review", created_at: daysAgo(8) }),
    ],
    allowed_actions: ACTIONS[status] ?? [],
    allowed_outcomes: OUTCOMES[status] ?? [],
    executor: "user",
    scheduled_at: null,
    ...patch,
  };
}

export const resumeFile = (patch: Partial<ResumeFile> = {}): ResumeFile => ({
  id: "resume-1",
  kind: "master_resume",
  filename: "Sam-Example.docx",
  label: "Data roles 2026",
  parent_id: null,
  size_bytes: 48_213,
  rewrite_level: null,
  active: true,
  archived_at: null,
  parsed: true,
  created_at: "2026-11-02T10:00:00Z",
  application: null,
  state: null,
  tailored_count: 0,
  deletable: true,
  delete_blocked: null,
  ...patch,
});

/** A copy made of the first resume for a job. */
export const copyFile = (patch: Partial<ResumeFile> = {}): ResumeFile =>
  resumeFile({
    id: "copy-1",
    kind: "tailored_resume",
    filename: "Sam-Example-Tailspin-Energy.pdf",
    label: "Staff Data Engineer",
    parent_id: "resume-1",
    size_bytes: 61_440,
    rewrite_level: 2,
    active: false,
    created_at: "2026-12-15T10:00:00Z",
    application: { id: "job-4", title: "Staff Data Engineer", company: "Tailspin Energy", status: "ready_for_review" },
    state: "draft",
    ...patch,
  });

/** Two resumes of the user's own, and the copy that `tailored()` shows. */
export const DOCUMENTS = {
  items: [
    resumeFile({ tailored_count: 1 }),
    resumeFile({ id: "resume-2", label: null, filename: "Platform.docx", active: false, size_bytes: 2_400_000 }),
    copyFile(),
  ],
};

export const variant = (patch: Partial<Variant> = {}): Variant => ({
  document_id: "resume-1",
  label: "Data roles 2026",
  assigned: 30,
  submitted: 25,
  responded: 3,
  response_rate: 0.12,
  ci_low: 0.05,
  ci_high: 0.24,
  p_value: null,
  ...patch,
});

export const experiment = (patch: Partial<Experiment> = {}): Experiment => ({
  id: "experiment-1",
  name: "Data vs platform",
  status: "active",
  search_id: "search-1",
  min_per_variant: 20,
  started_at: "2026-11-10T10:00:00Z",
  stopped_at: null,
  winner_document_id: null,
  verdict: "collecting",
  leader_document_id: null,
  p_value: null,
  created_at: "2026-11-10T10:00:00Z",
  variants: [
    variant(),
    variant({
      document_id: "resume-2",
      label: "Platform.docx",
      submitted: 0,
      responded: 0,
      response_rate: null,
      ci_low: null,
      ci_high: null,
    }),
  ],
  ...patch,
});

export const SEARCHES = { items: [{ id: "search-1", name: "Data roles in Texas" }] };

const CHECK_OK = { passed: true, numbers: { missing: [], extra: [] }, entities: { missing: [] }, length_ratio: 1.1 };

export const translation = (patch: Partial<Translation> = {}): Translation => ({
  id: "translation-1",
  kind: "translation",
  source_kind: "text",
  source_document_id: null,
  target_lang: "es",
  passed: true,
  check_result: { ...CHECK_OK, untranslated: [] },
  created_at: "2026-12-20T10:00:00Z",
  output: { text: "Ingeniera de datos con seis años de experiencia." },
  ...patch,
});

export const linkedInText = (): LinkedInText => {
  const check = { passed: true, numbers: { invented: [] }, entities: { invented: [] }, consistency: null };
  return {
    headline: translation({
      id: "headline-1",
      kind: "linkedin_headline",
      target_lang: "fr",
      check_result: { ...check, length: { limit: 220, original: 17, truncated: false } },
      output: { text: "Ingénieur données", english: "Data engineer" },
    }),
    about: translation({
      id: "about-1",
      kind: "linkedin_about",
      target_lang: "fr",
      passed: false,
      check_result: {
        ...check,
        passed: false,
        numbers: { invented: ["15"] },
        length: { limit: 2600, original: 8, truncated: false },
      },
      output: { text: "À propos", english: "About me" },
    }),
  };
};

export const metrics = (patch: Partial<Metrics> = {}): Metrics => ({
  days: 30,
  start_date: null,
  end_date: null,
  response_rate: 0.25,
  funnel: { tailored: 4, submitted: 4, responded: 1, interviewing: 1, offer: 0, rejected: 1, ghosted: 1 },
  by_apply_mode: [{ key: "copilot", submitted: 4, responded: 1, response_rate: 0.25, label: null }],
  by_rewrite_level: [
    { key: "1", submitted: 3, responded: 1, response_rate: 0.3333, label: null },
    { key: "3", submitted: 1, responded: 0, response_rate: 0, label: null },
  ],
  by_source: [
    { key: "link", submitted: 3, responded: 1, response_rate: 0.3333, label: null },
    { key: "unknown", submitted: 1, responded: 0, response_rate: 0, label: null },
  ],
  by_master_variant: [
    {
      key: "7d9f0c1e-0000-4000-8000-000000000001",
      submitted: 3,
      responded: 1,
      response_rate: 0.3333,
      label: "Platform resume",
    },
    {
      key: "7d9f0c1e-0000-4000-8000-000000000002",
      submitted: 1,
      responded: 0,
      response_rate: 0,
      label: "Deleted resume",
    },
  ],
  ...patch,
});

/** Nothing sent in the window. */
export const noMetrics = (patch: Partial<Metrics> = {}): Metrics =>
  metrics({
    response_rate: 0,
    funnel: { tailored: 2, submitted: 0, responded: 0, interviewing: 0, offer: 0, rejected: 0, ghosted: 0 },
    by_apply_mode: [],
    by_rewrite_level: [],
    by_source: [],
    by_master_variant: [],
    ...patch,
  });

export const report = (patch: Partial<RetargetReport> = {}): RetargetReport => ({
  id: "report-1",
  period_start: "2026-12-07T00:00:00Z",
  period_end: "2026-12-21T00:00:00Z",
  created_at: "2026-12-21T00:00:00Z",
  dismissed_count: 0,
  suggestions: [
    {
      id: "search_no_response:search-1",
      rule: "search_no_response",
      title: "A search is not getting responses",
      detail: 'Nothing you applied to from "<b>Data</b>" has answered. Edit its criteria.',
      evidence: { submitted: 8, responded: 0 },
      action: { kind: "edit_search", target_id: "search-1", value: null },
    },
    {
      id: "fit_threshold:80",
      rule: "fit_threshold",
      title: "Low-fit applications are not answering",
      detail: "Raise the lowest fit Hunter applies to.",
      evidence: { responses: 5 },
      action: { kind: "set_auto_min_fit_score", target_id: null, value: 80 },
    },
    {
      id: "experiment_leader:experiment-1",
      rule: "experiment_leader",
      title: "A resume variant is winning",
      detail: "Adopt it.",
      evidence: {},
      action: { kind: "adopt_winner", target_id: "experiment-1", value: "resume-1" },
    },
  ],
  ...patch,
});

export const sponsors = (patch: Partial<Sponsors> = {}): Sponsors => ({
  data_loaded: true,
  imports: [{ source: "uscis_hub", fiscal_year: 2025 }],
  company: "Tailspin Energy",
  match: "exact",
  employers: [
    {
      display_name: "TAILSPIN ENERGY LLC",
      state: "TX",
      years: [
        {
          source: "uscis_hub",
          fiscal_year: 2025,
          initial_approvals: 80,
          continuing_approvals: 1040,
          lca_certified: null,
        },
        { source: "dol_lca", fiscal_year: 2025, initial_approvals: null, continuing_approvals: null, lca_certified: 1 },
      ],
    },
  ],
  disclaimer: "Public records of past filings. They do not say whether this role is sponsored.",
  ...patch,
});

/** A profile with every field the server sends, in Copilot. */
export const profile = (patch: Partial<Profile> = {}): Profile => ({
  legal_first_name: "Sam",
  legal_middle_name: null,
  legal_last_name: "Rivera",
  preferred_name: null,
  contact_email: "sam@example.com",
  phone_e164: "+16175550100",
  city: "Austin",
  region: "TX",
  postal_code: "78701",
  country: "US",
  links: [{ label: "GitHub", url: "https://github.com/example" }],
  current_employer: "Northwind",
  current_title: "Data Engineer",
  apply_mode: "copilot",
  auto_min_fit_score: 70,
  default_rewrite_level: 1,
  cover_letter_mode: "when_required",
  pace_max_per_day: 5,
  pace_min_interval_minutes: 60,
  pace_active_start_min: 540,
  pace_active_end_min: 1020,
  pace_timezone: "America/Chicago",
  pace_active_days: 31,
  per_company_cap_30d: 2,
  max_open_per_company: 3,
  max_ready_backlog: 20,
  ai_daily_budget_usd: "10.00",
  ai_daily_budget_ceiling_usd: "25.00",
  ghost_after_days: 21,
  regions: ["US"],
  skills_inventory: [{ name: "SQL", years: 6, level: "expert" }],
  narrative_anchors: null,
  use_plus_alias: false,
  job_checking_enabled: true,
  jobs_per_day_searches: 10,
  jobs_per_day_alerts: 10,
  auto_enrich_enabled: false,
  enrich_batch_size: 20,
  enrich_retry_minutes: 60,
  paused_at: null,
  paused_reason: null,
  follow_up_after_days: 7,
  auto_mode_confirmed_at: null,
  warmup_remaining: 0,
  parse_max_tokens: null,
  tailor_max_tokens: null,
  preferred_format: "pdf",
  available_modes: ["copilot", "review_each", "review_documents", "paused"],
  ...patch,
});

/** `/automation/status` of a server whose worker runs. */
export const automationStatus = (patch: Partial<AutomationStatus> = {}): AutomationStatus => ({
  worker_enabled: true,
  worker_online: true,
  last_ping_at: "2026-12-23T08:59:00Z",
  consent_state: "ok",
  consent_expires_at: null,
  paused_at: null,
  paused_reason: null,
  warmup_remaining: 0,
  effective_mode: "copilot",
  next_slot: "2026-12-23T14:00:00Z",
  clicks_today: 2,
  portal_automation_available: false,
  portal_automation_offered: false,
  portal_automation_enabled: false,
  portal_consent_text: "",
  portal_consent_version: "",
  portal_consent_expires_at: null,
  portal_vendors: [],
  ...patch,
});

export const portalVendor = (patch: Partial<PortalVendorStatus> = {}): PortalVendorStatus => ({
  vendor: "workday",
  label: "Workday",
  applies: true,
  experimental: false,
  enabled: true,
  available: true,
  consent_text: "Hunter signs in for you.",
  consent_version: "v1",
  consent_expires_at: new Date(NOW + 20 * 86_400_000).toISOString(),
  autonomous_enabled: false,
  autonomous_consent_text: "Hunter creates accounts.",
  autonomous_consent_version: "a1",
  autonomous_expires_at: null,
  ...patch,
});

export const aiKey = (patch: Partial<AIKey> = {}): AIKey => ({
  id: "33333333-3333-4333-8333-333333333333",
  label: "Personal",
  region: "us-east-1",
  model_id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
  key_hint: "WXYZ",
  reads_documents: true,
  active: false,
  created_at: "2026-12-01T10:00:00Z",
  last_used_at: null,
  last_checked_at: null,
  last_error: null,
  calls: 3,
  input_tokens: 1200,
  output_tokens: 340,
  ...patch,
});

export const aiKeys = (patch: Partial<AIKeys> = {}): AIKeys => ({
  configured: true,
  active_key_id: null,
  system_model_id: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  max_keys: 10,
  regions: ["us-east-1", "us-west-2", "eu-west-1"],
  model_suggestions: ["us.anthropic.claude-sonnet-4-5-20250929-v1:0"],
  keys: [],
  ...patch,
});

/** A catalog question. The notes are for the catalog's keepers, and never on the page. */
export const question = (patch: Partial<CatalogQuestion> & Pick<CatalogQuestion, "key">): CatalogQuestion => ({
  category: "work_authorization",
  typical_phrasings: [],
  answer_type: "text",
  sensitivity: "standard",
  voluntary: false,
  truth_critical: false,
  ai_may_draft: false,
  default_mode: "ask",
  options: null,
  regions: [],
  notes: "Only for the catalog's keepers.",
  core: false,
  ...patch,
});

/** A saved answer as `/answers` lists it. */
export const storedAnswer = (patch: Partial<StoredAnswer> & Pick<StoredAnswer, "question_key">): StoredAnswer => ({
  scope: "global",
  answer_mode: "saved",
  sensitivity: "normal",
  value_kind: "text",
  value: null,
  question_text: null,
  source: "user",
  use_count: 0,
  last_used_at: null,
  updated_at: "2026-12-20T10:00:00Z",
  ...patch,
});

// --- Searches, Email and Vault (step E) -------------------------------------------------------

export const SEARCH_ID = "44444444-4444-4444-8444-444444444444";

/** A saved search as `/searches` lists it: every criterion the server sends, two listed boards. */
export const search = (patch: Partial<Search> = {}): Search => ({
  id: SEARCH_ID,
  name: "Data roles",
  criteria: {
    roles: ["Data engineer"],
    keywords: ["Spark", "Kafka"],
    exclude_keywords: ["Perl"],
    locations: ["London"],
    workplace_types: ["onsite", "remote"],
    employment_types: [],
    seniority: [],
    min_salary: 120000,
    salary_currency: "USD",
    boards: [
      { ats: "lever", token: "acme", region: "eu" },
      { ats: "ashby", token: "beta", region: "global" },
    ],
    hide_ghost: true,
    require_salary: false,
    require_sponsor: false,
    scope: "listed",
    use_search_api: false,
  },
  auto_queue: false,
  master_document_id: null,
  rewrite_level_override: null,
  apply_mode_override: null,
  poll_interval_minutes: 360,
  max_new_per_day: null,
  last_matched_at: "2026-12-20T12:00:00Z",
  paused_at: null,
  created_at: "2026-12-01T00:00:00Z",
  ...patch,
});

/** A search that looks at the companies Hunter watches, and lists no board of its own. */
export const watchingSearch = (patch: Partial<Search> = {}): Search =>
  search({
    id: "55555555-5555-4555-8555-555555555555",
    name: "Platform roles",
    criteria: { ...search().criteria, boards: [], scope: "known" },
    ...patch,
  });

/** One search's polling, as `/discovery/status` has it. */
export const searchDiscovery = (patch: Partial<SearchDiscovery> = {}): SearchDiscovery => ({
  search_id: SEARCH_ID,
  name: "Data roles",
  paused: false,
  boards: 2,
  last_polled_at: "2026-12-23T06:00:00Z",
  next_poll_at: "2026-12-23T12:00:00Z",
  last_error: null,
  found_last_24h: 3,
  found_today: 2,
  daily_cap: 10,
  last_matched_at: null,
  ...patch,
});

/** A company Hunter watches. */
export const knownBoard = (patch: Partial<KnownBoard> = {}): KnownBoard => ({
  id: "66666666-6666-4666-8666-666666666666",
  ats: "greenhouse",
  token: "acme",
  site: null,
  company_name: "Acme Analytics",
  origin: "manual",
  muted: false,
  ...patch,
});

/** Two watched companies, newest first: one added by hand, one muted from a job seen, with no name. */
export const KNOWN_BOARDS: KnownBoard[] = [
  knownBoard(),
  knownBoard({
    id: "77777777-7777-4777-8777-777777777777",
    ats: "workday",
    token: "globex",
    site: "External",
    company_name: null,
    origin: "harvested",
    muted: true,
  }),
];

/** `/discovery/status`: the search's polling, the watched companies, and the job search off. */
export const discoveryStatus = (patch: Partial<DiscoveryStatus> = {}): DiscoveryStatus => ({
  items: [searchDiscovery()],
  employer_match: null,
  known_boards: KNOWN_BOARDS,
  search_api: { enabled: false, calls_today: 0, cap: 0 },
  ...patch,
});

export const sponsorStatus = (patch: Partial<SponsorStatus> = {}): SponsorStatus => ({
  data_loaded: true,
  imports: [{ source: "uscis", fiscal_year: 2026, imported_at: "2026-12-01T00:00:00Z", employers: 1200 }],
  ...patch,
});

/** `/mail` with nothing connected: Gmail and IMAP offered, forwarding and Outlook not. */
export const mailStatus = (patch: Partial<MailStatus> = {}): MailStatus => ({
  connected: false,
  provider: null,
  address: null,
  state: null,
  inbound_address: null,
  scopes_granted: null,
  last_sync_at: null,
  last_success_at: null,
  last_error_code: null,
  providers_available: { google: true, imap: true, forward: false, ms_graph_oauth: false },
  imap_allowed_hosts: ["imap.gmail.com", "outlook.office365.com"],
  operator_access_notice: "The operator can technically read connected mail.",
  provider_revoked_on_disconnect: null,
  disconnect_notice: null,
  ...patch,
});

/** The mailbox in each of the four states, and two more ways of being connected. */
export const MAIL = {
  none: mailStatus(),
  pending: mailStatus({ provider: "gmail_oauth", state: "pending" }),
  active: mailStatus({
    connected: true,
    provider: "gmail_oauth",
    address: "sam@example.com",
    state: "active",
    last_sync_at: "2026-12-23T08:00:00Z",
    last_success_at: "2026-12-23T08:00:00Z",
    provider_revoked_on_disconnect: true,
  }),
  error: mailStatus({
    provider: "gmail_oauth",
    address: "sam@example.com",
    state: "error",
    last_error_code: "grant_revoked",
    last_sync_at: "2026-12-22T08:00:00Z",
    last_success_at: "2026-12-21T08:00:00Z",
  }),
  /** Outlook keeps its grant after a disconnect, and the server says what is left to do there. */
  outlook: mailStatus({
    connected: true,
    provider: "ms_graph_oauth",
    address: "sam@example.org",
    state: "active",
    providers_available: { google: true, imap: true, forward: false, ms_graph_oauth: true },
    provider_revoked_on_disconnect: false,
    disconnect_notice: "Remove Hunter in your Microsoft account under Apps and services.",
  }),
  forwarding: mailStatus({
    connected: true,
    provider: "forward_inbound",
    state: "active",
    inbound_address: "jobs-1a2b3c@in.example.com",
    providers_available: { google: true, imap: true, forward: true, ms_graph_oauth: false },
  }),
} satisfies Record<string, MailStatus>;

/** A reply from an employer, matched to the first job. */
export const mailMessage = (patch: Partial<MailMessage> = {}): MailMessage => ({
  id: "88888888-8888-4888-8888-888888888888",
  received_at: "2026-12-22T15:30:00Z",
  from_domain: "acme.example",
  subject_redacted: "Your application to Acme Analytics",
  message_class: "interview_invite",
  class_source: "rules",
  confidence: "0.92",
  application_id: job().id,
  dkim_aligned: true,
  excerpt_redacted: "We would like to set up a call next week.",
  ...patch,
});

export const MAIL_MESSAGES = {
  items: [
    mailMessage(),
    mailMessage({
      id: "99999999-9999-4999-8999-999999999999",
      from_domain: null,
      subject_redacted: null,
      message_class: "job_alert",
      application_id: null,
      dkim_aligned: false,
      excerpt_redacted: null,
    }),
  ],
};

/** A Workday account with a password, Hunter's sign-in off and daily checks on. */
export const portalAccount = (patch: Partial<PortalAccount> = {}): PortalAccount => ({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  vendor: "workday",
  company_name: "Acme Analytics",
  tenant_host: "acme.wd5.myworkdayjobs.com",
  login_url: "https://acme.wd5.myworkdayjobs.com/en-US/careers/login",
  login_email: "sam@example.com",
  username: null,
  origin: "imported",
  state: "active",
  auth_kind: "password",
  rotation_recommended: false,
  has_password: true,
  secret_version: 1,
  created_at: "2026-12-01T00:00:00Z",
  last_login_at: null,
  purged_at: null,
  bot_access_enabled: false,
  status_checks_enabled: true,
  last_status_check_at: "2026-12-23T06:00:00Z",
  next_status_check_at: "2026-12-23T18:00:00Z",
  ...patch,
});

/** One account of each kind: Workday, a form vendor, an emailed-code portal with no password, and one removed. */
export const ACCOUNTS: PortalAccount[] = [
  portalAccount(),
  portalAccount({
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    vendor: "greenhouse",
    company_name: "Globex",
    tenant_host: null,
    login_url: "https://boards.greenhouse.io/globex",
    username: "sam-g",
    origin: "generated",
    rotation_recommended: true,
    last_login_at: "2026-12-10T09:00:00Z",
    status_checks_enabled: false,
    last_status_check_at: null,
    next_status_check_at: null,
  }),
  portalAccount({
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    vendor: "oracle",
    company_name: null,
    tenant_host: "initech.fa.oraclecloud.com",
    login_url: "https://initech.fa.oraclecloud.com/sign-in",
    auth_kind: "email_code",
    has_password: false,
    secret_version: null,
    state: "needs_attention",
    status_checks_enabled: false,
    last_status_check_at: null,
    next_status_check_at: null,
  }),
  portalAccount({
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    vendor: "lever",
    company_name: "Gone Ltd",
    state: "purged",
    has_password: false,
    purged_at: "2026-12-15T00:00:00Z",
  }),
];

export const portalAccounts = (items: PortalAccount[] = ACCOUNTS): PortalAccounts => ({
  items,
  operator_access_notice: "The site operator can technically decrypt stored passwords.",
});

/** `/automation/status` with portal automation offered: Workday on, iCIMS off and experimental, MyGreenhouse reading statuses. */
export const portalStatus = (patch: Partial<AutomationStatus> = {}): AutomationStatus =>
  automationStatus({
    effective_mode: "autonomous",
    portal_automation_available: true,
    portal_automation_offered: true,
    portal_automation_enabled: true,
    portal_consent_text: "Workday terms restrict automated use.\nHunter creates an account in your name.",
    portal_consent_version: "wd-2026-10",
    portal_consent_expires_at: new Date(NOW + 20 * 86_400_000).toISOString(),
    portal_vendors: [
      portalVendor({ autonomous_consent_text: "Workday: Hunter creates accounts on its own." }),
      portalVendor({
        vendor: "icims",
        label: "iCIMS",
        experimental: true,
        enabled: false,
        available: false,
        consent_text: "iCIMS terms.",
        consent_version: "icims-v1",
        consent_expires_at: null,
        autonomous_consent_text: "iCIMS: Hunter creates accounts on its own.",
        autonomous_consent_version: "icims-auto-v1",
      }),
      portalVendor({
        vendor: "mygreenhouse",
        label: "MyGreenhouse",
        applies: false,
        experimental: true,
        enabled: false,
        available: false,
        consent_text: "MyGreenhouse terms.",
        consent_version: "mygreenhouse-v1",
        consent_expires_at: null,
        autonomous_consent_text: "",
        autonomous_consent_version: null,
      }),
    ],
    ...patch,
  });
