/**
 * Single source of human-readable labels, tones, groups, and next-step copy
 * for all Hunter enums and status codes (R36).
 *
 * Replaces ad-hoc string formatting and raw error codes across all Hunter modules.
 */

export const STATUSES = {
  discovered: { label: "Discovered", tone: "info", group: "in_progress", nextStep: "Queue or review this job posting." },
  filtered_out: { label: "Filtered out", tone: "neutral", group: "closed", nextStep: "Posting did not match your search criteria." },
  queued: { label: "Queued", tone: "info", group: "in_progress", nextStep: "Ready to tailor your resume." },
  tailoring: { label: "Tailoring", tone: "warning", group: "in_progress", nextStep: "AI is tailoring your resume..." },
  ready_for_review: { label: "Ready for review", tone: "warning", group: "in_progress", nextStep: "Review resume differences and approve." },
  needs_input: { label: "Needs input", tone: "danger", group: "in_progress", nextStep: "Missing job description or answers needed." },
  awaiting_submission: { label: "Awaiting submission", tone: "warning", group: "in_progress", nextStep: "Approved. Ready to apply on employer site." },
  submitted: { label: "Submitted", tone: "success", group: "employer", nextStep: "Application submitted. Awaiting response." },
  responded: { label: "Responded", tone: "info", group: "employer", nextStep: "Employer reached out." },
  interviewing: { label: "Interviewing", tone: "success", group: "employer", nextStep: "Interview process active." },
  offer: { label: "Offer", tone: "success", group: "employer", nextStep: "Job offer received!" },
  rejected: { label: "Rejected", tone: "neutral", group: "closed", nextStep: "Application not selected." },
  withdrawn: { label: "Withdrawn", tone: "neutral", group: "closed", nextStep: "Application withdrawn by you." },
  skipped: { label: "Skipped", tone: "neutral", group: "closed", nextStep: "Skipped." },
  failed: { label: "Failed", tone: "danger", group: "closed", nextStep: "Tailoring failed. Retry tailoring." },
};

export const BLOCK_REASONS = {
  jd_text_required: "Paste the job description",
  answers_required: "Answer the open questions",
  master_required: "Upload a base resume",
  login_required: "Add a portal account",
  adapter_not_available: "Direct employer apply required (no automated adapter)",
  missing_auth: "Portal credentials required",
  no_master_resume: "Active base resume required",
  captcha: "CAPTCHA detected on employer application",
  form_schema_changed: "Application form layout has changed",
  field_mapping_failed: "Could not automatically fill required fields",
  unsupported_question: "Form contains questions requiring your input",
  rate_limited: "Portal rate limit reached",
  network_error: "Network error connecting to employer portal",
  account_locked: "Portal account is temporarily locked",
  session_expired: "Portal session expired",
};

export const APPLY_MODES = {
  review_each: "Review each (Tailor, review package, approve before applying)",
  copilot: "Copilot (Pre-fills and prompts you on each step)",
  auto_strong: "Auto-apply (strong matches) · Phase 2",
  auto_all: "Auto-apply (all matches) · Phase 2",
};

export const REWRITE_LEVELS = {
  0: "L0 · Light cleanup (Align contact & formatting only)",
  1: "L1 · Tailored bullets (Highlight relevant achievements)",
  2: "L2 · Deep rewrite (Restructure experience for role fit)",
  3: "L3 · Maximum alignment (Targeted terminology & comprehensive phrasing)",
};

export const ANSWER_MODES = {
  saved: "Saved answer",
  decline: "Decline to state",
  ask: "Ask me each time",
};

export const ANSWER_SOURCES = {
  manual: "Manually entered",
  inferred: "Inferred from resume",
  vault: "From saved credentials",
};

export const VENDORS = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  workday: "Workday",
  ashby: "Ashby",
  taleo: "Oracle Taleo",
  icims: "iCIMS",
  jobvite: "Jobvite",
  custom: "Direct / Other",
};

export const MAIL_PROVIDERS = {
  google: "Google Workspace / Gmail",
  imap: "Custom IMAP Mailbox",
  forward: "Inbound Forwarding Address",
};

export const MAIL_STATES = {
  active: { label: "Connected", tone: "success" },
  error: { label: "Error / Reconnect required", tone: "danger" },
  disconnected: { label: "Disconnected", tone: "neutral" },
  unconfigured: { label: "Not connected", tone: "neutral" },
};

export const MAIL_CLASSES = {
  rejection: "Rejection",
  interview_invitation: "Interview Invitation",
  offer: "Offer Letter",
  assessment: "Assessment / Test",
  receipt: "Application Confirmation",
  other: "General Update",
};

export const OAUTH_REASONS = {
  success: "Mailbox connected successfully.",
  access_denied: "Google permission was denied. Please grant read-only access to messages.",
  invalid_state: "Authentication session expired or security token mismatched. Try again.",
  missing_code: "Google did not return an authorization code.",
  token_exchange_failed: "Failed to exchange authorization code with Google.",
  scope_missing: "Required read-only Gmail permission was not granted.",
  already_connected: "This Google mailbox is already connected.",
  user_cancelled: "Google sign-in was cancelled.",
};

export const WORKPLACE_TYPES = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
};

export function humanize(code) {
  const text = String(code ?? "").replace(/[_:]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "—";
}

export function statusLabel(status) {
  return STATUSES[status]?.label ?? humanize(status);
}

export function statusTone(status) {
  return STATUSES[status]?.tone ?? "neutral";
}

export function statusNextStep(status) {
  return STATUSES[status]?.nextStep ?? "";
}

export function statusGroup(status) {
  return STATUSES[status]?.group ?? "in_progress";
}

export function blockReasonLabel(code) {
  return BLOCK_REASONS[code] ?? humanize(code);
}

export function vendorLabel(vendor) {
  return VENDORS[vendor] ?? humanize(vendor);
}

export function rewriteLevelLabel(level) {
  return REWRITE_LEVELS[level] ?? `Rewrite Level ${level}`;
}

export function applyModeLabel(mode) {
  return APPLY_MODES[mode] ?? humanize(mode);
}

export function mailProviderLabel(provider) {
  return MAIL_PROVIDERS[provider] ?? humanize(provider);
}

export function mailStateLabel(state) {
  return MAIL_STATES[state]?.label ?? humanize(state);
}

export function mailStateTone(state) {
  return MAIL_STATES[state]?.tone ?? "neutral";
}

export function mailClassLabel(cls) {
  return MAIL_CLASSES[cls] ?? humanize(cls);
}

export function oauthReasonLabel(reason) {
  return OAUTH_REASONS[reason] ?? humanize(reason);
}

export function workplaceLabel(type) {
  return WORKPLACE_TYPES[type] ?? humanize(type);
}
