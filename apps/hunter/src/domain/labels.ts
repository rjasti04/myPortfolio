/**
 * The one map from the server's codes to words.
 *
 * Every map is the old page's, word for word (ported from `frontend/js/hunter/hunter-labels.js`),
 * and every key is a value the server sends.
 * `tests/backend/unit/test_hunter_labels_contract.py` holds them to the server.
 */

export type Tone = "muted" | "info" | "new" | "ok" | "warn" | "danger";
export type StatusGroup = "progress" | "employer" | "closed";
export type ColumnId = "discovered" | "prepare" | "review" | "applying" | "applied" | "responded" | "offer" | "closed";

interface Toned {
  label: string;
  tone: Tone;
}

interface StatusInfo extends Toned {
  group: StatusGroup;
  nextStep: string;
}

interface ApplyMode {
  label: string;
  description: string;
  /** 2: needs the browser worker. */
  phase?: number;
}

export const STATUSES: Record<string, StatusInfo> = {
  discovered: { label: "Found", tone: "muted", group: "progress", nextStep: "Queue it to start tailoring." },
  filtered_out: {
    label: "Filtered out",
    tone: "muted",
    group: "closed",
    nextStep: "It did not match your searches. Queue it if you still want it.",
  },
  queued: { label: "Queued", tone: "info", group: "progress", nextStep: "Tailor your resume for this job." },
  tailoring: { label: "Tailoring", tone: "info", group: "progress", nextStep: "Hunter is tailoring your resume." },
  ready_for_review: {
    label: "Ready for review",
    tone: "warn",
    group: "progress",
    nextStep: "Review the resume changes and approve them.",
  },
  needs_input: {
    label: "Needs your input",
    tone: "warn",
    group: "progress",
    nextStep: "Hunter needs something from you before it can continue.",
  },
  awaiting_submission: {
    label: "Ready to apply",
    tone: "new",
    group: "progress",
    nextStep: "Apply on the employer's site, then mark it applied.",
  },
  scheduled: {
    label: "Scheduled",
    tone: "info",
    group: "progress",
    nextStep: "Hunter will submit it at the scheduled time.",
  },
  submitting: { label: "Submitting", tone: "info", group: "progress", nextStep: "Hunter is submitting it now." },
  submit_uncertain: {
    label: "Submission unconfirmed",
    tone: "warn",
    group: "progress",
    nextStep:
      "Hunter clicked submit but saw no confirmation. Check the employer's site or your email, then say whether it went through.",
  },
  awaiting_verification: {
    label: "Awaiting verification",
    tone: "warn",
    group: "progress",
    nextStep: "Hunter is waiting for the portal account's verification email before it applies.",
  },
  submitted: {
    label: "Submitted",
    tone: "ok",
    group: "employer",
    nextStep: "Wait to hear back. Record the outcome when you do.",
  },
  responded: {
    label: "Responded",
    tone: "new",
    group: "employer",
    nextStep: "The employer replied. Record what happens next.",
  },
  interviewing: {
    label: "Interviewing",
    tone: "new",
    group: "employer",
    nextStep: "Record the outcome when you hear back.",
  },
  offer: { label: "Offer", tone: "ok", group: "employer", nextStep: "Record whether you accept or withdraw." },
  rejected: {
    label: "Rejected",
    tone: "muted",
    group: "closed",
    nextStep: "Nothing more to do. Recorded by mistake? Move it back.",
  },
  withdrawn: {
    label: "Withdrawn",
    tone: "muted",
    group: "closed",
    nextStep: "Nothing more to do. Recorded by mistake? Move it back.",
  },
  skipped: {
    label: "Skipped",
    tone: "muted",
    group: "closed",
    nextStep: "Changed your mind? Reopen it to prepare it again.",
  },
  failed: {
    label: "Failed",
    tone: "danger",
    group: "closed",
    nextStep: "Hunter could not finish this one. Reopen it to try again.",
  },
};

/* Your own Bedrock API keys (ADR-030): every `ai_key_*` code in
   `server/services/hunter/common.py`, as `AIKeyOut.last_error` shows it in
   Profile, as a blocked tailoring job's reason (`BLOCK_REASONS`) and, with a
   full stop, as `MESSAGES` in `api/messages.ts`. */
export const AI_KEY_ERRORS = {
  ai_key_refused: "AWS refused your AI key: check it in Profile or switch to the System key",
  ai_key_throttled: "AWS is limiting your AI key right now: try again in a few minutes or switch to the System key",
  ai_key_model_unavailable:
    "Your AI key can't use that model in that region: check the model ID or switch to the System key",
  ai_key_unreadable: "Hunter could not unlock your saved AI key: add it again or switch to the System key",
  ai_key_no_documents: "Your active AI model can't read resume files: switch keys to parse a new resume",
  ai_key_limit: "You have saved the most AI keys allowed: delete one first",
  ai_key_label_taken: "Choose another name: one of your AI keys already uses that one",
  ai_key_rate_limited: "Too many AI key checks this hour: try again later",
  ai_keys_not_configured: "Personal keys are not set up on this server yet",
} satisfies Record<string, string>;

/* What an application in `needs_input` (or handed over) is waiting on. The
   tailoring path also parks the detail of an HTTP error it hit, so the
   codes `ensure_parsed()` and the budget raise appear here too. */
export const BLOCK_REASONS: Record<string, string> = {
  jd_text_required: "Paste the job description",
  ai_budget_exhausted: "Hunter couldn't record this AI call: try again",
  ai_busy: "The AI was busy: tailor it again",
  tailoring_failed: "Tailoring failed: tailor it again",
  tailoring_rejected: "The tailored resume failed its checks: tailor it again",
  document_too_large: "The tailored resume came out too large: try a lower rewrite level",
  parse_failed: "Hunter could not read your base resume: upload it again",
  user_mode_copilot: "Copilot mode: submit it yourself",
  adapter_not_available: "Submit it on the employer's site",
  // Phase 2: scheduling, the browser worker and discovery filters.
  consent_expired: "Your consent to automatic submission expired: confirm it again in Profile",
  company_cap: "You have reached your limit of applications to this company for now",
  attempts_exhausted: "Hunter tried several times and could not submit it: submit it yourself",
  captcha_present: "The employer's form asks for a CAPTCHA: submit it yourself",
  posting_closed: "The employer has closed this job",
  form_changed: "The employer's form changed: submit it yourself",
  form_question_unanswered: "The form asked something your plan does not cover: answer it, then approve again",
  form_validation: "The employer's form refused an answer: check it and submit it yourself",
  verification_timeout: "The portal's verification email never arrived: submit it yourself",
  portal_login_failed: "Hunter could not sign in to the portal: check the account in Vault",
  portal_account_pending: "Hunter is creating your portal account",
  consent_text_unrecognised: "The portal asked to agree to terms Hunter does not recognise: finish it yourself",
  login_wall: "The employer's site asks you to sign in: submit it yourself",
  adapter_error: "Something went wrong on the employer's form: submit it yourself",
  package_changed: "The resume or answers changed after you approved them: review and approve again",
  document_mismatch: "The approved resume could not be verified: review it and approve again",
  page_timeout: "The employer's site took too long to respond: submit it yourself",
  navigation_blocked: "The form tried to open a site Hunter does not visit: submit it yourself",
  confirmation_missing: "The employer showed no confirmation: check whether it went through",
  ghost_suspected: "This looks like a job that is not really open",
  salary_below_min: "The pay is below your minimum",
  salary_missing: "The posting shows no pay range",
  sponsor_unknown: "No H-1B sponsorship record for this employer",
  duplicate_posting: "Already on your board from the employer's site",
  // Your own Bedrock API key failed the tailoring call (ADR-030).
  ai_key_refused: AI_KEY_ERRORS.ai_key_refused,
  ai_key_throttled: AI_KEY_ERRORS.ai_key_throttled,
  ai_key_model_unavailable: AI_KEY_ERRORS.ai_key_model_unavailable,
  ai_key_unreadable: AI_KEY_ERRORS.ai_key_unreadable,
  ai_key_no_documents: AI_KEY_ERRORS.ai_key_no_documents,
};

export const APPLY_MODES: Record<string, ApplyMode> = {
  copilot: { label: "Copilot", description: "Hunter prepares; you review and submit everything yourself." },
  review_each: { label: "Review each", description: "Every application waits for your approval." },
  review_documents: { label: "Review documents", description: "Approve the resume and answers once per application." },
  auto_strong: { label: "Auto (strong fits)", description: "Submits strong matches without asking.", phase: 2 },
  auto_all: { label: "Auto (everything)", description: "Submits every match without asking.", phase: 2 },
  autonomous: {
    label: "Autonomous (even unconfirmed claims)",
    description:
      "Submits fits at or above your auto minimum, even with unconfirmed L3 claims. Every claim sent is logged on the application.",
    phase: 2,
  },
  paused: { label: "Paused", description: "Hunter does nothing until you resume." },
};

export const REWRITE_LEVELS: Record<string, string> = {
  0: "L0 · Send your base resume unchanged",
  1: "L1 · Reorder and select bullets",
  2: "L2 · Reword to the posting",
  3: "L3 · Reword and infer (you confirm each new claim)",
};

export const ANSWER_MODES: Record<string, string> = {
  saved: "Use this answer",
  ask: "Ask me each time",
  decline: "Decline to answer",
};

/* Planned answers (`answers.plan()`) carry the first five; a stored answer
   row carries one of the last four. */
export const ANSWER_SOURCES: Record<string, Toned> = {
  saved: { label: "Saved answer", tone: "ok" },
  company: { label: "Company answer", tone: "ok" },
  catalog_default: { label: "Catalog default", tone: "info" },
  ask: { label: "Ask me", tone: "warn" },
  ai_draft: { label: "AI draft", tone: "new" },
  user: { label: "Entered by you", tone: "ok" },
  catalog: { label: "From the catalog", tone: "info" },
  form: { label: "From a form", tone: "info" },
  import: { label: "Imported", tone: "muted" },
};

export const VENDORS: Record<string, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workday: "Workday",
  linkedin: "LinkedIn",
  indeed: "Indeed",
  icims: "iCIMS",
  taleo: "Oracle Taleo",
  smartrecruiters: "SmartRecruiters",
  successfactors: "SAP SuccessFactors",
  oracle: "Oracle Recruiting Cloud",
  mygreenhouse: "MyGreenhouse",
  other: "Other site",
};

export const POSTING_SOURCES: Record<string, string> = {
  link: "A link you added",
  board: "Job board",
  search: "Saved search",
  mail_alert: "Job alert email",
};

export const POSTING_VIAS: Record<string, string> = {
  paste: "Pasted link",
  share_target: "Shared to Hunter",
  bookmarklet: "Bookmarklet",
  extension: "Browser extension",
  job_alert: "Job alert email",
  board_poll: "Watched job board",
  employer_match: "Found on the employer's site",
  search_api: "Job search",
};

/* `postings.employer_match_state` (spec 2026-10-28, R11/R12): what the
   employer match found for a LinkedIn or Indeed job. */
export const EMPLOYER_MATCH_STATES: Record<string, string> = {
  unchecked: "Not checked yet",
  matched: "On the employer's site",
  duplicate: "Already on your board from the employer's site",
  late: "Also on the employer's site",
  no_board: "No employer board found",
  no_match: "Not found on the employer's board",
  ambiguous: "Several possible matches",
};

/* `user_boards.origin` (spec 2026-10-28): how a watched board came in. */
export const BOARD_ORIGINS: Record<string, string> = {
  search: "From a search",
  harvested: "From a job you saw",
  resolved: "Found from the company name",
  manual: "Added by you",
  directory_match: "From the board directory",
  search_api: "From job search",
};

export const MAIL_PROVIDERS: Record<string, string> = {
  gmail_oauth: "Gmail",
  ms_graph_oauth: "Outlook",
  imap_app_password: "IMAP mailbox",
  fastmail_jmap: "Fastmail",
  forward_inbound: "Forwarding address",
};

export const MAIL_STATES: Record<string, Toned> = {
  pending: { label: "Setup not finished", tone: "warn" },
  active: { label: "Connected", tone: "ok" },
  error: { label: "Needs reconnecting", tone: "danger" },
  revoked: { label: "Disconnected", tone: "muted" },
};

export const MAIL_CLASSES: Record<string, string> = {
  verification: "Verification code or link",
  application_received: "Application received",
  rejection: "Rejection",
  interview_invite: "Interview invitation",
  assessment_invite: "Assessment invitation",
  offer: "Offer",
  recruiter_human_reply: "Reply from a recruiter",
  job_alert: "Job alert",
  not_job: "Not about a job",
};

/* `?mail=error&reason=` from `google_callback()` and `microsoft_callback()`:
   the return carries no provider, so each reads for either. */
export const OAUTH_REASONS: Record<string, string> = {
  missing_state: "The sign-in link was incomplete. Start again from Email.",
  invalid_state: "The sign-in expired or came from another tab. Start again from Email.",
  denied: "Access was denied at sign-in. Allow read-only mail access to connect.",
  not_permitted: "This account may not connect a mailbox.",
  token_exchange_failed: "Your mail provider did not finish the sign-in. Try again in a minute.",
  email_mismatch: "The sign-in used a different address than the one you chose. Try again with the right account.",
  scope_mismatch: "Read-only mail access was not granted. Try again and allow the mail permission.",
  no_refresh_token:
    "Your mail provider did not grant lasting access. Remove Hunter from your account's connected apps, then connect again.",
};

export const WORKPLACE_TYPES: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
};

/* Why a resume cannot be deleted (`DocumentListItem.delete_blocked`). */
export const DELETE_BLOCKED: Record<string, string> = {
  kept_as_record: "Kept as the record of an application",
  has_kept_copies: "Its tailored copies are kept as records",
};

/* A Vault account's `PortalAccountOut.state` (`PORTAL_STATES` in
   server/models/hunter/vault.py). */
export const PORTAL_STATES: Record<string, Toned> = {
  pending_creation: { label: "Hunter is creating this account", tone: "info" },
  awaiting_verification: { label: "Waiting for the verification email", tone: "warn" },
  active: { label: "Active", tone: "ok" },
  needs_attention: { label: "Hunter needs you to check this account", tone: "warn" },
  locked_out: { label: "Locked out: sign in on the portal yourself", tone: "danger" },
  user_managed: { label: "You manage this account", tone: "muted" },
  deletion_requested: { label: "Deletion requested", tone: "muted" },
  purged: { label: "Removed", tone: "muted" },
};

/* A tailored copy's `DocumentListItem.state`; a cover letter's is null. */
export const COPY_STATES: Record<string, Toned> = {
  draft: { label: "Draft", tone: "muted" },
  approved: { label: "Approved", tone: "info" },
  sent: { label: "Sent (kept as a record)", tone: "ok" },
};

/* `HunterProfile.paused_reason`. */
export const PAUSE_REASONS: Record<string, string> = {
  account_inactive: "this account lost its staff role",
  user: "you paused Hunter",
  auto_anomaly: "several automatic submissions in a row went wrong",
};

/* `application_events.event_type` (`EVENT_TYPES` in
   server/services/hunter/states.py). A `transition` row also names its
   statuses, which read better than this label. */
export const EVENT_TYPES: Record<string, string> = {
  created: "Added to Hunter",
  prepared: "Package approved",
  transition: "Status changed",
  lease_claimed: "Hunter started submitting",
  lease_expired: "Submission attempt timed out",
  submit_clicked: "Hunter clicked submit",
  auto_approved: "Approved automatically",
  unscheduled: "Taken off the schedule",
  auto_paused: "Automation paused",
  consent_expired: "Consent to automatic submission expired",
  employer_matched: "Found on the employer's site",
  enrich_attempted: "Checked LinkedIn's job page once",
};

/* The Home board's eight columns (R86) and the column each status sits in.
   A status this map does not know falls back by its group. */
export const BOARD_COLUMNS: { id: ColumnId; title: string }[] = [
  { id: "discovered", title: "Discovered" },
  { id: "prepare", title: "To prepare" },
  { id: "review", title: "Ready for review" },
  { id: "applying", title: "Applying" },
  { id: "applied", title: "Applied" },
  { id: "responded", title: "Responded" },
  { id: "offer", title: "Offer" },
  { id: "closed", title: "Closed" },
];

export const BOARD_COLUMN_OF: Record<string, ColumnId> = {
  discovered: "discovered",
  queued: "prepare",
  tailoring: "prepare",
  needs_input: "prepare",
  ready_for_review: "review",
  awaiting_submission: "applying",
  scheduled: "applying",
  submitting: "applying",
  submit_uncertain: "applying",
  awaiting_verification: "applying",
  submitted: "applied",
  responded: "responded",
  interviewing: "responded",
  offer: "offer",
  rejected: "closed",
  withdrawn: "closed",
  skipped: "closed",
  failed: "closed",
  filtered_out: "closed",
};

/* `GET /automation/status`: the worker, in words (never colour alone). */
export const WORKER_STATES: Record<string, Toned> = {
  online: { label: "Worker online", tone: "ok" },
  offline: { label: "Worker offline", tone: "warn" },
  disabled: { label: "Automatic submission not available", tone: "muted" },
};

export const CONSENT_STATES: Record<string, Toned> = {
  ok: { label: "Consent valid", tone: "ok" },
  expiring: { label: "Consent expiring soon", tone: "warn" },
  expired: { label: "Consent expired", tone: "danger" },
};

/* `SearchDiscoveryOut.last_error` (`GET /discovery/status`, R79): what went
   wrong with a search's boards, and what the user can do about it. */
export const DISCOVERY_ERRORS: Record<string, { label: string; help: string }> = {
  board_disabled: {
    label: "A board was turned off",
    help: "Hunter stopped checking a board after it failed many times in a row. Check its token in Edit: a misspelt company name is the usual cause.",
  },
  board_http_error: {
    label: "A board refused the request",
    help: "The job board answered with an error. Check the board's type and token in Edit; Hunter keeps trying meanwhile.",
  },
  board_unreachable: {
    label: "A board could not be reached",
    help: "Hunter could not reach the job board. Nothing to change: it tries again later on its own.",
  },
};

/* The public boards a search can poll (`SearchBoard.ats`, R77), and the
   regions Greenhouse and Lever run. */
export const BOARD_ATS: Record<string, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
};

export const BOARD_REGIONS: Record<string, string> = {
  global: "Global",
  eu: "EU",
};

/* The kinds `verify.py` flags a tailored bullet with (`kind:token`). */
export const FLAG_KINDS: Record<string, string> = {
  number: "New number",
  technology: "New technology",
  skill_placement: "Only in your skills list",
  scope_verb: "New scope verb",
};

/* `verify.py` claim reasons. `new_<kinds>` joins the sorted flag kinds with
   "_", and `scope_verb` holds an "_" itself, so the kinds are matched by
   name rather than split. */
export const CLAIM_REASONS: Record<string, string> = {
  no_source: "No source in your resume",
  not_in_source: "Not supported by your resume",
  cross_section_source: "Cites a different job or project",
};

/* `tailor.FALLBACK_REASONS`: why an L2 or L3 run ended on the L1 reorder.
   They finish the sentence "... because <reason>". */
export const FALLBACK_REASONS: Record<string, string> = {
  model_failed: "the AI model could not write a draft",
  invalid_answer: "the AI model's answer could not be read",
  failed_verification: "no draft passed verification against your resume",
  coverage_floor: "the draft covered fewer job requirements than reordering your bullets",
};

export const SPONSOR_SOURCES: Record<string, string> = {
  uscis_hub: "USCIS H-1B Employer Data Hub",
  dol_lca: "DOL LCA disclosure data",
};

export const SPONSOR_MATCHES: Record<string, Toned> = {
  exact: { label: "H-1B sponsor", tone: "ok" },
  likely: { label: "Likely H-1B sponsor", tone: "info" },
  none: { label: "No sponsor record", tone: "muted" },
};

/* Phase 3 (R105-R108, R119-R121): `LANGUAGES` in `schemas/hunter_language.py`,
   the LinkedIn tones, the experiment states, and the retargeting rules, action
   kinds and evidence keys in `services/hunter/retarget.py`. */
export const LANGUAGES: Record<string, string> = {
  es: "Spanish",
  fr: "French",
  de: "German",
  pt: "Portuguese",
  it: "Italian",
  nl: "Dutch",
  pl: "Polish",
  sv: "Swedish",
  hi: "Hindi",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese (Simplified)",
};

export const LINKEDIN_TONES: Record<string, string> = {
  neutral: "Neutral",
  confident: "Confident",
  warm: "Warm",
};

export const EXPERIMENT_STATES: Record<string, Toned> = {
  active: { label: "Running", tone: "ok" },
  stopped: { label: "Stopped", tone: "muted" },
};

export const RETARGET_RULES: Record<string, string> = {
  experiment_leader: "Resume experiment",
  search_no_response: "Search with no replies",
  title_family: "Job titles",
  rewrite_level: "Rewrite level",
  fit_threshold: "Fit score",
  low_volume: "Volume",
  ghosting: "Ghost jobs",
};

export const RETARGET_ACTIONS: Record<string, string> = {
  adopt_winner: "Make the winner active",
  edit_search: "Edit the search",
  enable_hide_ghost: "Turn on Hide ghost jobs",
  set_rewrite_level: "Change the rewrite level",
  set_auto_min_fit_score: "Raise the minimum fit score",
  favour_title: "Adjust your searches",
  add_searches: "Add searches",
};

/* Each evidence count reads "{n} {words}". */
export const RETARGET_EVIDENCE: Record<string, string> = {
  submitted: "sent",
  responded: "answered",
  overall_submitted: "sent overall",
  overall_responded: "answered overall",
  compared_submitted: "sent at the other level",
  compared_responded: "answered at the other level",
  responses: "responses",
  submitted_below: "sent below that score",
  responded_below: "answered below that score",
  discovered: "listings found",
  ghost_suspected: "looked stale",
};

/** "needs_input" -> "Needs input". For a value this file has not learnt yet. */
export function humanize(code: unknown): string {
  const text = String(code ?? "")
    .replace(/[_:]+/g, " ")
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "—";
}

type Code = string | number | null | undefined;

/** The words `map` holds for `value`, else `humanize(value)`. */
export function label(map: Record<string, string | { label: string }>, value: Code): string {
  // Own keys only: "constructor" must not find the one every object has.
  const entry = value !== null && value !== undefined && Object.hasOwn(map, value) ? map[value] : undefined;
  if (entry === undefined) return humanize(value);
  return typeof entry === "string" ? entry : entry.label;
}

const info = (status: string): StatusInfo | undefined =>
  Object.hasOwn(STATUSES, status) ? STATUSES[status] : undefined;

export const statusLabel = (status: Code): string => label(STATUSES, status);
export const statusNextStep = (status: string): string => info(status)?.nextStep ?? "";
export const statusGroup = (status: string): StatusGroup => info(status)?.group ?? "progress";

/** The board column of a status. One this map does not know goes by its group. */
export function boardColumn(status: string): ColumnId {
  const column = Object.hasOwn(BOARD_COLUMN_OF, status) ? BOARD_COLUMN_OF[status] : undefined;
  if (column) return column;
  return { closed: "closed", employer: "responded", progress: "prepare" }[statusGroup(status)] as ColumnId;
}

export const blockReasonLabel = (code: Code): string => label(BLOCK_REASONS, code);
export const vendorLabel = (vendor: Code): string => label(VENDORS, vendor);
export const rewriteLevelLabel = (level: Code): string => label(REWRITE_LEVELS, level);
export const applyModeLabel = (mode: Code): string => label(APPLY_MODES, mode);
export const fallbackReasonLabel = (reason: Code): string => label(FALLBACK_REASONS, reason);
export const mailProviderLabel = (provider: Code): string => label(MAIL_PROVIDERS, provider);
export const mailStateLabel = (state: Code): string => label(MAIL_STATES, state);
export const mailStateTone = (state: Code): Tone =>
  state !== null && state !== undefined && Object.hasOwn(MAIL_STATES, state)
    ? (MAIL_STATES[state] as Toned).tone
    : "muted";
export const mailClassLabel = (cls: Code): string => label(MAIL_CLASSES, cls);
export const workplaceLabel = (type: Code): string => label(WORKPLACE_TYPES, type);

/** A flag on a tailored bullet, such as "number:40%". */
export function flagLabel(flag: string): string {
  const at = flag.indexOf(":");
  if (at < 0) return humanize(flag);
  const name = label(FLAG_KINDS, flag.slice(0, at));
  const token = flag.slice(at + 1);
  return token ? `${name}: ${token}` : name;
}

const NEW_KINDS = Object.keys(FLAG_KINDS).sort((a, b) => b.length - a.length);

/** "number_scope_verb" -> its two kinds, or null for words that are none. */
function newKinds(text: string): string[] | null {
  const kinds: string[] = [];
  for (let rest = text; rest; ) {
    const kind = NEW_KINDS.find((name) => rest === name || rest.startsWith(`${name}_`));
    if (!kind) return null;
    kinds.push(kind);
    rest = rest.slice(kind.length + 1);
  }
  return kinds.length ? kinds : null;
}

/** "new_number_scope_verb;not_in_source" -> "New number, new scope verb and not supported by your resume". */
export function claimReasons(reason: string): string {
  const parts = reason
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => {
      const kinds = part.startsWith("new_") ? newKinds(part.slice(4)) : null;
      return kinds?.map((kind) => label(FLAG_KINDS, kind)) ?? [label(CLAIM_REASONS, part)];
    })
    .map((words, at) => (at ? words.charAt(0).toLowerCase() + words.slice(1) : words));
  const last = parts.pop() ?? "";
  return parts.length ? `${parts.join(", ")} and ${last}` : last;
}

interface Provenance {
  source?: string | null;
  source_kind?: string | null;
  target?: string | null;
  found_on?: string | null;
  employer_target?: string | null;
}

/** How a job came in, or "". */
export function sourceLabel(item: Provenance): string {
  if (item.source_kind) return label(POSTING_VIAS, item.source_kind);
  return item.source ? label(POSTING_SOURCES, item.source) : "";
}

/** "Job alert email · LinkedIn"; a part that is missing is dropped. */
export const provenanceLabel = (item: Provenance): string =>
  [sourceLabel(item), item.target ? vendorLabel(item.target) : ""].filter(Boolean).join(" · ");

/**
 * Where the employer match took a job: "LinkedIn → Greenhouse (employer site)".
 * A job that moved has `found_on`; one that was found too late to move has
 * `employer_target`.
 */
export function employerLabel({ found_on, target, employer_target }: Provenance): string {
  const [from, to] = found_on ? [found_on, target] : [target, employer_target];
  return from && to ? `${vendorLabel(from)} → ${vendorLabel(to)} (employer site)` : "";
}
