/**
 * The one map from the server's codes to words (spec R36).
 *
 * Every key below is a value the server sends, read from its own constants -
 * never guessed - so `tests/backend/unit/test_hunter_labels_contract.py` can
 * hold the two sides together:
 *
 * - statuses: `APPLICATION_STATUSES` in `server/models/hunter/_base.py`,
 *   Phase-2 states included;
 * - block reasons: the `block_reason=` values in
 *   `server/services/hunter/applications.py` and `postings.py`;
 * - apply modes: `APPLY_MODES`; rewrite levels: `RewriteLevel` (0-3);
 * - answer modes: `AnswerMode` (`server/schemas/hunter.py`); answer sources:
 *   `answers.plan()` and the stored row's `source`;
 * - vendors: `TARGETS` plus the vault's `PortalVendor`;
 * - mail: `MAIL_PROVIDERS`, the connection states and `MAIL_CLASSES`
 *   (`server/models/hunter/mail.py`), and the 8 OAuth return reasons in
 *   `server/services/hunter/mail_connect.py`.
 *
 * A tone is an `admin-badge--*` modifier (`muted`, `info`, `new`, `ok`,
 * `warn`, `danger`); a board group is `progress`, `employer` or `closed`.
 * `humanize()` is only the fallback for a value this file has not learnt yet.
 */

export const STATUSES = {
  discovered: { label: "Found", tone: "muted", group: "progress", nextStep: "Queue it to start tailoring." },
  filtered_out: { label: "Filtered out", tone: "muted", group: "closed", nextStep: "It did not match your searches. Queue it if you still want it." },
  queued: { label: "Queued", tone: "info", group: "progress", nextStep: "Tailor your resume for this job." },
  tailoring: { label: "Tailoring", tone: "info", group: "progress", nextStep: "Hunter is tailoring your resume." },
  ready_for_review: { label: "Ready for review", tone: "warn", group: "progress", nextStep: "Review the resume changes and approve them." },
  needs_input: { label: "Needs your input", tone: "warn", group: "progress", nextStep: "Hunter needs something from you before it can continue." },
  awaiting_submission: { label: "Ready to apply", tone: "new", group: "progress", nextStep: "Apply on the employer's site, then mark it applied." },
  scheduled: { label: "Scheduled", tone: "info", group: "progress", nextStep: "Hunter will submit it at the scheduled time." },
  submitting: { label: "Submitting", tone: "info", group: "progress", nextStep: "Hunter is submitting it now." },
  submit_uncertain: { label: "Submission unconfirmed", tone: "warn", group: "progress", nextStep: "Check the employer's site to see whether it went through." },
  awaiting_verification: { label: "Awaiting verification", tone: "warn", group: "progress", nextStep: "Confirm the employer's verification email or code." },
  submitted: { label: "Submitted", tone: "ok", group: "employer", nextStep: "Wait to hear back. Record the outcome when you do." },
  responded: { label: "Responded", tone: "new", group: "employer", nextStep: "The employer replied. Record what happens next." },
  interviewing: { label: "Interviewing", tone: "new", group: "employer", nextStep: "Record the outcome when you hear back." },
  offer: { label: "Offer", tone: "ok", group: "employer", nextStep: "Record whether you accept or withdraw." },
  rejected: { label: "Rejected", tone: "muted", group: "closed", nextStep: "Nothing more to do." },
  withdrawn: { label: "Withdrawn", tone: "muted", group: "closed", nextStep: "Nothing more to do." },
  skipped: { label: "Skipped", tone: "muted", group: "closed", nextStep: "Nothing more to do." },
  failed: { label: "Failed", tone: "danger", group: "closed", nextStep: "Hunter could not finish this one." },
};

/* What an application in `needs_input` (or handed over) is waiting on. The
   tailoring path also parks the detail of an HTTP error it hit, so the
   codes `ensure_parsed()` and the budget raise appear here too. */
export const BLOCK_REASONS = {
  jd_text_required: "Paste the job description",
  ai_budget_exhausted: "Today's AI budget is spent: raise it in Profile or try tomorrow",
  ai_busy: "The AI was busy: tailor it again",
  tailoring_failed: "Tailoring failed: tailor it again",
  tailoring_rejected: "The tailored resume failed its checks: tailor it again",
  document_too_large: "The tailored resume came out too large: try a lower rewrite level",
  parse_failed: "Hunter could not read your base resume: upload it again",
  user_mode_copilot: "Copilot mode: submit it yourself",
  adapter_not_available: "Submit it on the employer's site",
};

export const APPLY_MODES = {
  copilot: { label: "Copilot", description: "Hunter prepares; you review and submit everything yourself." },
  review_each: { label: "Review each", description: "Every application waits for your approval." },
  review_documents: { label: "Review documents", description: "Approve the resume and answers once per application." },
  auto_strong: { label: "Auto (strong fits)", description: "Submits strong matches without asking.", phase: 2 },
  auto_all: { label: "Auto (everything)", description: "Submits every match without asking.", phase: 2 },
  paused: { label: "Paused", description: "Hunter does nothing until you resume." },
};

export const REWRITE_LEVELS = {
  0: "L0 · Send your base resume unchanged",
  1: "L1 · Reorder and select bullets",
  2: "L2 · Reword to the posting",
  3: "L3 · Reword and infer (you confirm each new claim)",
};

export const ANSWER_MODES = {
  saved: "Use this answer",
  ask: "Ask me each time",
  decline: "Decline to answer",
};

/* Planned answers (`answers.plan()`) carry the first five; a stored answer
   row carries one of the last four. */
export const ANSWER_SOURCES = {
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

export const VENDORS = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workday: "Workday",
  linkedin: "LinkedIn",
  indeed: "Indeed",
  icims: "iCIMS",
  taleo: "Taleo",
  smartrecruiters: "SmartRecruiters",
  successfactors: "SuccessFactors",
  other: "Other site",
};

export const MAIL_PROVIDERS = {
  gmail_oauth: "Gmail",
  ms_graph_oauth: "Outlook",
  imap_app_password: "IMAP mailbox",
  fastmail_jmap: "Fastmail",
  forward_inbound: "Forwarding address",
};

export const MAIL_STATES = {
  pending: { label: "Setup not finished", tone: "warn" },
  active: { label: "Connected", tone: "ok" },
  error: { label: "Needs reconnecting", tone: "danger" },
  revoked: { label: "Disconnected", tone: "muted" },
};

export const MAIL_CLASSES = {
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

/* `?mail=error&reason=` from `google_callback()`. */
export const OAUTH_REASONS = {
  missing_state: "The sign-in link was incomplete. Start again from Email.",
  invalid_state: "The sign-in expired or came from another tab. Start again from Email.",
  denied: "Google access was denied. Allow read-only access to connect.",
  not_permitted: "This account may not connect a mailbox.",
  token_exchange_failed: "Google did not finish the sign-in. Try again in a minute.",
  email_mismatch: "Google signed in a different address than the one you chose. Try again with the right account.",
  scope_mismatch: "Read-only Gmail access was not granted. Try again and tick the Gmail permission.",
  no_refresh_token: "Google did not grant lasting access. Remove Hunter in your Google account's third-party access, then connect again.",
};

export const WORKPLACE_TYPES = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
};

/* Why a resume cannot be deleted (`DocumentListItem.delete_blocked`). */
export const DELETE_BLOCKED = {
  kept_as_record: "Kept as the record of an application",
  has_kept_copies: "Its tailored copies are kept as records",
};

/* A Vault account's `PortalAccountOut.state` (`PORTAL_STATES` in
   server/models/hunter/vault.py). */
export const PORTAL_STATES = {
  pending_creation: { label: "Being set up", tone: "info" },
  awaiting_verification: { label: "Waiting for email verification", tone: "warn" },
  active: { label: "Active", tone: "ok" },
  needs_attention: { label: "Needs attention", tone: "warn" },
  locked_out: { label: "Locked out", tone: "danger" },
  user_managed: { label: "Managed by you", tone: "muted" },
  deletion_requested: { label: "Deletion requested", tone: "muted" },
  purged: { label: "Removed", tone: "muted" },
};

/* A tailored copy's `DocumentListItem.state`; a cover letter's is null. */
export const COPY_STATES = {
  draft: { label: "Draft", tone: "muted" },
  approved: { label: "Approved", tone: "info" },
  sent: { label: "Sent (kept as a record)", tone: "ok" },
};

/* `HunterProfile.paused_reason`. */
export const PAUSE_REASONS = {
  account_inactive: "this account lost its staff role",
};

/* The kinds `verify.py` flags a tailored bullet with (`kind:token`). */
export const FLAG_KINDS = {
  number: "New number",
  technology: "New technology",
  scope_verb: "New scope verb",
};

/* `verify.py` claim reasons. `new_<kinds>` joins the sorted flag kinds with
   "_", and `scope_verb` holds an "_" itself, so the kinds are matched by
   name rather than split. */
export const CLAIM_REASONS = {
  no_source: "No source in your resume",
  not_in_source: "Not supported by your resume",
};

/** "needs_input" -> "Needs input". The fallback for an unknown code. */
export function humanize(code) {
  const text = String(code ?? "").replace(/[_:]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "—";
}

/** The label `map` holds for `value` (a string, or an entry's `label`),
 *  else `humanize(value)`. */
export function label(map, value) {
  // Own keys only, so a value such as "constructor" never resolves up the
  // prototype chain to a function.
  const entry = map && value !== null && value !== undefined && Object.hasOwn(map, value) ? map[value] : undefined;
  if (typeof entry === "string") return entry;
  if (entry && typeof entry.label === "string") return entry.label;
  return humanize(value);
}

/** A diff flag such as "number:40%". The token is model or user text: the
 *  caller writes the result with textContent, never as markup. */
export function flagLabel(flag) {
  const text = String(flag ?? "");
  const at = text.indexOf(":");
  if (at < 0) return humanize(text);
  const kind = text.slice(0, at);
  const token = text.slice(at + 1);
  const name = Object.hasOwn(FLAG_KINDS, kind) ? FLAG_KINDS[kind] : humanize(kind);
  return token ? `${name}: ${token}` : name;
}

const NEW_KINDS = Object.keys(FLAG_KINDS).sort((a, b) => b.length - a.length);

function newKinds(rest) {
  const kinds = [];
  let tail = rest;
  while (tail) {
    const kind = NEW_KINDS.find((name) => tail === name || tail.startsWith(`${name}_`));
    if (!kind) return null;
    kinds.push(kind);
    tail = tail.slice(kind.length + 1);
  }
  return kinds.length ? kinds : null;
}

/** "new_number_scope_verb;not_in_source" -> ["New number", "New scope verb",
 *  "Not supported by your resume"]. Unknown parts fall back to humanize. */
export function claimReasons(reason) {
  const out = [];
  for (const part of String(reason ?? "").split(";").map((piece) => piece.trim()).filter(Boolean)) {
    if (Object.hasOwn(CLAIM_REASONS, part)) {
      out.push(CLAIM_REASONS[part]);
      continue;
    }
    const kinds = part.startsWith("new_") ? newKinds(part.slice(4)) : null;
    if (kinds) out.push(...kinds.map((kind) => FLAG_KINDS[kind]));
    else out.push(humanize(part));
  }
  return out;
}

export function statusLabel(status) {
  return label(STATUSES, status);
}

export function statusTone(status) {
  return STATUSES[status]?.tone ?? "muted";
}

export function statusNextStep(status) {
  return STATUSES[status]?.nextStep ?? "";
}

export function statusGroup(status) {
  return STATUSES[status]?.group ?? "progress";
}

export function blockReasonLabel(code) {
  return label(BLOCK_REASONS, code);
}

export function vendorLabel(vendor) {
  return label(VENDORS, vendor);
}

export function rewriteLevelLabel(level) {
  return label(REWRITE_LEVELS, level);
}

export function applyModeLabel(mode) {
  return label(APPLY_MODES, mode);
}

export function mailProviderLabel(provider) {
  return label(MAIL_PROVIDERS, provider);
}

export function mailStateLabel(state) {
  return label(MAIL_STATES, state);
}

export function mailStateTone(state) {
  return MAIL_STATES[state]?.tone ?? "muted";
}

export function mailClassLabel(cls) {
  return label(MAIL_CLASSES, cls);
}

export function oauthReasonLabel(reason) {
  return label(OAUTH_REASONS, reason);
}

export function workplaceLabel(type) {
  return label(WORKPLACE_TYPES, type);
}
