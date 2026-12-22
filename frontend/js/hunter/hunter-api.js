/**
 * Plumbing shared by the Hunter page's modules: one request helper, the
 * readable form of every coded refusal the API sends, and a few DOM helpers
 * the admin page's `admin-ui.js` does not carry (form fields, busy state,
 * the confirm wrapper, a Blob download).
 *
 * It exists so the tab modules need not import each other. Every URL is still
 * written as a template literal that starts with API_BASE and then the
 * /hunter/ path - at the call site, or in one of the few named helpers below
 * (the AI keys, ADR-030) - because
 * `tests/backend/integration/test_frontend_api_contract.py` greps the modules
 * for exactly that form (and would read an example in prose as a real call).
 *
 * Text from the server or the user reaches the document through `textContent`
 * or a safe attribute setter, never through markup - the rule `admin-ui.js`
 * states, kept here.
 */

import { API_BASE } from "../analytics.js";
import { authenticatedFetch } from "../auth.js";
import { el, icon } from "../admin-ui.js";
import { confirmAction } from "../confirm-dialog.js";

export { confirmAction };
// One fallback for unknown codes, kept where the tab modules import it from.
export { humanize } from "./hunter-labels.js";
import { AI_KEY_ERRORS } from "./hunter-labels.js";

/* Every coded refusal the server raises (`server/services/hunter/*.py`,
   `server/routes/hunter_routes.py`), each worded as what to do next. Each is
   sent as the bare code in `detail`. Status-only failures fall through to
   `describeError()`'s per-status sentences. */
export const MESSAGES = {
  // Step-up, mode and versioning
  step_up_required: "Confirm it is you to continue.",
  totp_required_for_step_up: "Two-factor authentication (2FA) is required. Set up 2FA in Account Settings first.",
  code_required: "Enter the 6-digit code from your authenticator app.",
  export_rate_limited: "Too many vault downloads this hour. Try again later.",
  phase_unavailable: "That mode arrives in Phase 2. Choose another mode for now.",
  version_conflict: "This application changed since it was loaded. It has been reloaded; try again.",
  snapshot_mismatch:
    "The package changed after this card was opened. It has been reloaded: review it again before approving.",
  l3_claims_unacknowledged: "Tick every unverified claim before approving.",
  not_found: "That is no longer here. Refresh the tab.",
  enrich_failed: "Could not auto-fill job details. Try again later.",
  // Documents and parsing
  document_in_use: "This resume is kept as an application's record. Delete its draft copies instead, or keep it.",
  document_locked: "This copy was approved or sent, so it can no longer change.",
  document_not_structured: "This resume must be parsed before its headline can be edited.",
  not_a_master: "Only a base resume can be renamed or made the default.",
  not_a_tailored_resume: "Only tailored resume copies have a target headline.",
  docx_too_large_uncompressed: "That Word file expands too large. Save it again as a smaller .docx or as a PDF.",
  docx_too_many_entries: "That Word file has too many parts. Save it again as a fresh .docx or as a PDF.",
  empty_file: "That file is empty. Choose the resume file again.",
  file_too_large: "That file is too large. Upload a smaller PDF or .docx.",
  master_document_not_found: "That base resume is gone. Choose another in Resumes.",
  no_master_resume: "Choose a default resume in Resumes first.",
  not_an_active_master_candidate: "Choose a base resume that is not archived.",
  parse_failed: "Hunter could not read that resume. Upload it again as a PDF or .docx.",
  unsupported_file_type: "Upload a PDF or a Word document (.docx).",
  // Answers
  answers_vault_not_configured:
    "Sensitive answers cannot be saved until the server's key is set up. Leave this one for now.",
  question_text_required: "Enter the question's text.",
  // Mail
  forwarding_not_configured: "Forwarding is not set up on this server. Connect Gmail or an IMAP mailbox instead.",
  gmail_not_configured: "Gmail is not set up on this server. Use IMAP or forwarding instead.",
  imap_host_not_allowed: "Choose one of the listed mail servers.",
  imap_login_failed: "The mail server refused that login. Check the address and app password.",
  imap_port_not_allowed: "Use port 993.",
  link_rate_limited: "Too many links this hour. Try again later.",
  mail_vault_not_configured: "Mail cannot be connected until the server's key is set up.",
  // Vault
  password_reuse_refused: "Choose a password you have not used for another portal.",
  portal_account_exists: "That portal account is already in the Vault. Rotate it there instead.",
  reveal_rate_limited: "Too many reveals this hour. Try again later.",
  unsupported_portal: "Hunter cannot save accounts for that portal yet. Keep it in your own password manager.",
  vault_not_configured: "The Vault cannot be used until the server's key is set up.",
  // Pipeline and searches
  invalid_transition: "That step is not available from the application's current status. Refresh the tab.",
  unknown_status: "Choose a status from the list.",
  pace_window_empty: "Make the active hours end after they start.",
  search_name_taken: "Choose another name: a saved search already uses that one.",
  suggestion_decided: "This suggestion was already decided. Refresh the tab.",
  // AI
  ai_budget_exhausted: "Hunter couldn't record this AI call. Try again.",
  ai_busy: "The AI is busy with another job. Try again in a minute.",
  ai_budget_above_ceiling: "Choose a daily AI budget at or under the ceiling shown.",
  tailoring_failed: "Tailoring failed. Try again, or lower the rewrite level.",
  outreach_generation_failed: "Outreach generation failed. Try again.",
  // Phase 2: automatic submission
  profile_incomplete: "Finish your profile before turning on automatic submission.",
  no_active_resume: "Choose a default resume in Resumes before turning on automatic submission.",
  terms_not_acknowledged: "Tick the box to accept the terms of automatic submission.",
  not_scheduled: "This application is no longer scheduled. Refresh the tab.",
  not_uncertain: "This submission was already resolved. Refresh the tab.",
  move_not_allowed: "That move is not available from the application's current status. Refresh the tab.",
  undo_not_available: "That can no longer be undone. Use Move to on the board instead.",
  worker_unavailable: "Automatic submission is not running on this server right now. Try again later.",
  lease_invalid: "Hunter stopped this submission because it changed in the meantime. Refresh the tab.",
  paused: "Hunter is paused. Resume it in Profile first.",
  not_staff: "This account may no longer use automatic submission.",
  // Phase 2: portals, mail, discovery and export
  portal_automation_disabled: "Portal automation is turned off on this server, so Hunter cannot use this portal.",
  portal_consent_required: "Read and accept this portal's terms in Vault before turning this on.",
  portal_automation_off: "Turn on automation for this portal in Vault first, then allow Autonomous accounts.",
  employer_unreadable: "The employer's site could not be read just now. Try the switch again later.",
  bot_access_disabled: "Hunter may not sign in to this portal account. Allow it in Vault first.",
  code_host_mismatch: "The verification link pointed somewhere other than the portal, so Hunter ignored it.",
  microsoft_not_configured: "Outlook is not set up on this server. Connect Gmail, IMAP or forwarding instead.",
  poll_too_soon: "This search was checked a few minutes ago. Try again in 10 minutes.",
  job_checking_disabled: "Automatic job checking is turned off in your Profile. Turn it on to check for new jobs.",
  unknown_board: "Hunter cannot follow that link. Paste a Greenhouse, Lever, Ashby or Workday careers or job link.",
  boards_limit: "You already follow 500 companies, the most Hunter allows.",
  too_many_boards: "Too many companies added this hour. Try again later.",
  export_limit: "Too many downloads this hour. Try again later.",
  // Phase 3: portal vendors, experiments, contacts, prep, sponsors and translation
  unknown_vendor: "Hunter does not automate that portal.",
  experiment_active: "You already have an experiment running. Stop it before starting another.",
  invalid_variant: "Choose two or three of your own resumes that are not archived.",
  no_winner: "No resume has won yet, so there is nothing to adopt. Stop the experiment without adopting.",
  variant_in_experiment: "This resume is part of a running experiment. Stop the experiment first.",
  contacts_limit: "You have reached the limit of 2,000 contacts. Archive or delete some first.",
  invalid_csv: "That file is not a CSV Hunter can read. Check the header row.",
  import_too_large: "That file is too large. Import at most 1 MB or 2,000 rows at a time.",
  prep_limit: "You have started the most practice sessions allowed today. Try again tomorrow.",
  brief_limit: "You have built the most company briefs allowed today. Try again tomorrow.",
  translation_limit: "You have made the most translations allowed today. Try again tomorrow.",
  unsupported_language: "Hunter does not translate into that language.",
  no_structured_resume: "Hunter could not read the sections of this resume. Open it in Resumes first.",
  unknown_layout: "The sponsor file's columns were not recognised, so nothing was imported.",
  jd_text_required: "Paste the job description for this application first.",
  prep_failed: "Hunter could not prepare this just now. Try again in a minute.",
  translation_failed: "Hunter could not translate this just now. Try again in a minute.",
  docx_unavailable: "Only a translated resume can be downloaded as a Word file.",
  // Your own Bedrock API keys (ADR-030): the label, as a sentence.
  ai_key_refused: `${AI_KEY_ERRORS.ai_key_refused}.`,
  ai_key_throttled: `${AI_KEY_ERRORS.ai_key_throttled}.`,
  ai_key_model_unavailable: `${AI_KEY_ERRORS.ai_key_model_unavailable}.`,
  ai_key_unreadable: `${AI_KEY_ERRORS.ai_key_unreadable}.`,
  ai_key_no_documents: `${AI_KEY_ERRORS.ai_key_no_documents}.`,
  ai_key_limit: `${AI_KEY_ERRORS.ai_key_limit}.`,
  ai_key_label_taken: `${AI_KEY_ERRORS.ai_key_label_taken}.`,
  ai_key_rate_limited: `${AI_KEY_ERRORS.ai_key_rate_limited}.`,
  ai_keys_not_configured: `${AI_KEY_ERRORS.ai_keys_not_configured}.`,
};

/** The 409 codes that mean "someone else moved this first" - or, for an
 *  undo, that the move is no longer the last thing that happened. */
export const CONFLICT_CODES = new Set(["version_conflict", "snapshot_mismatch", "undo_not_available"]);

const cssEscape = (value) =>
  typeof globalThis.CSS?.escape === "function"
    ? globalThis.CSS.escape(value)
    : String(value).replace(/[^\w-]/g, (char) => `\\${char}`);

/** The form control a 422 `loc` names: the deepest path part that matches a
 *  field's name (or id) in `form`. */
function fieldFor(form, loc) {
  if (!form || !Array.isArray(loc)) return null;
  for (const part of [...loc].reverse()) {
    if (typeof part !== "string" || part === "body") continue;
    const byName = form.querySelector(`[name="${cssEscape(part)}"]`);
    if (byName) return byName;
    const byId = form.ownerDocument.getElementById(part);
    if (byId && form.contains(byId)) return byId;
  }
  return null;
}

/** What a person sees for a control: a custom select's hidden native <select>
 *  is the form control, but its trigger is what is named, marked and focused
 *  (weekly audit 20261122-U2). */
function visibleControl(control) {
  return control.closest?.(".hunter-select-wrap")?.querySelector(".hunter-select-trigger") || control;
}

function labelOf(control) {
  const id = control.id;
  const text = id ? control.ownerDocument.querySelector(`label[for="${cssEscape(id)}"]`)?.textContent : null;
  return (text || control.getAttribute("aria-label") || control.name || "").trim();
}

/** Pydantic's list of problems: each named field in `form` is marked
 *  `aria-invalid` and the first one takes focus. */
function validationMessage(detail, form = null) {
  if (!Array.isArray(detail) || !detail.length) return "Some fields are not valid. Check the form and try again.";
  if (form) {
    for (const node of form.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute("aria-invalid");
  }
  let first = null;
  let firstLabel = "";
  for (const problem of detail) {
    const control = fieldFor(form, problem?.loc);
    if (!control) continue;
    control.setAttribute("aria-invalid", "true");
    visibleControl(control).setAttribute("aria-invalid", "true");
    if (!first) {
      first = control;
      firstLabel = labelOf(control);
    }
  }
  const what = typeof detail[0]?.msg === "string" ? detail[0].msg : "is not valid";
  if (first) {
    visibleControl(first).focus();
    return firstLabel ? `Check ${firstLabel}: ${what}.` : `Check the highlighted field: ${what}.`;
  }
  const where = Array.isArray(detail[0]?.loc) ? detail[0].loc.filter((part) => part !== "body").join(".") : "";
  return where ? `Check ${where}: ${what}.` : `Check the form: ${what}.`;
}

/**
 * A sentence for a failed response. `error` is `{status, detail}` (a `send()`
 * result carries both). Pass the `form` that was submitted, so a 422 marks
 * and focuses the fields it names. Unknown string details are shown as sent -
 * through textContent - so a new server code is readable before this table
 * learns it.
 */
export function describeError(error, form = null) {
  const status = error?.status ?? 0;
  const detail = error?.detail ?? null;
  const code = typeof detail === "string" ? detail : null;
  if (code && MESSAGES[code]) return MESSAGES[code];
  if (status === 0) return "Could not reach the API. Check the connection and try again.";
  if (status === 401 || status === 403) return "This account no longer has access.";
  if (status === 404) return "Not found. It may have been removed.";
  if (status === 409) return "This changed since it was loaded. Reload and try again.";
  if (status === 413) return "That is too large to upload.";
  if (status === 415) return "That file type is not supported. Upload a PDF or a Word document.";
  if (status === 422 && !code) return validationMessage(detail, form);
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (code && code.length <= 200) return code;
  return "Something went wrong. Try again.";
}

async function readBody(response, as) {
  try {
    if (response.ok && as === "blob") return await response.blob();
    if (response.ok && as === "text") return await response.text();
    if (response.status === 204) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * One request through `authenticatedFetch`. `json` is sent as the body with
 * its content type; `as` picks how a successful body is read ("json",
 * "text" or "blob"). `form`, when the call submits one, lets a 422 mark and
 * focus the fields it names. Never throws: a network failure is `status: 0`.
 */
export async function send(url, { json, as = "json", form = null, ...options } = {}) {
  const init = { ...options };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers = { ...(init.headers || {}), "Content-Type": "application/json" };
  }
  let response;
  try {
    response = await authenticatedFetch(url, init);
  } catch {
    return { ok: false, status: 0, data: null, detail: null, code: null, message: describeError({ status: 0 }) };
  }
  const data = await readBody(response, as);
  const detail =
    data && typeof data === "object" && !Array.isArray(data) && !(data instanceof Blob) ? data.detail : null;
  return {
    ok: response.ok,
    status: response.status,
    data,
    detail: detail ?? null,
    code: typeof detail === "string" ? detail : null,
    message: response.ok ? "" : describeError({ status: response.status, detail }, form),
  };
}

// --- Your own Bedrock API keys (ADR-030) ---------------------------------------
// Each resolves to a `send()` result. The key itself only ever travels in
// `createAIKey`'s body; no answer carries it back.

/** `GET /hunter/ai-keys`: `AIKeysOut`. */
export function listAIKeys() {
  return send(`${API_BASE}/hunter/ai-keys`);
}

/** `POST /hunter/ai-keys` (needs a fresh step-up): `AIKeyOut`. `form` lets a
 *  422 mark the fields it names. */
export function createAIKey(body, form = null) {
  return send(`${API_BASE}/hunter/ai-keys`, { method: "POST", json: body, form });
}

/** `PUT /hunter/ai-keys/active`; `null` makes the System key active. */
export function setActiveAIKey(keyId) {
  return send(`${API_BASE}/hunter/ai-keys/active`, { method: "PUT", json: { key_id: keyId ?? null } });
}

/** `POST /hunter/ai-keys/{id}/test`: the re-probed `AIKeyOut`. */
export function testAIKey(id) {
  return send(`${API_BASE}/hunter/ai-keys/${encodeURIComponent(id)}/test`, { method: "POST" });
}

/** `DELETE /hunter/ai-keys/{id}`: 204. */
export function deleteAIKey(id) {
  return send(`${API_BASE}/hunter/ai-keys/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** `POST /hunter/enrich`: `EnrichOut`. */
export function enrichJobs({ applicationId = null, limit = null } = {}) {
  const json = {};
  if (applicationId) json.application_id = applicationId;
  if (limit) json.limit = limit;
  return send(`${API_BASE}/hunter/enrich`, { method: "POST", json });
}

/** A refusal that means the role is gone, as opposed to a step-up prompt. */
export function isDenied(result) {
  return result.status === 401 || (result.status === 403 && result.code !== "step_up_required");
}

// --- DOM helpers ----------------------------------------------------------------

let fieldSeq = 0;
export function nextId(prefix) {
  fieldSeq += 1;
  return `${prefix}-${fieldSeq}`;
}

/** A button. `variant` is an admin.css modifier: primary, accent, danger, quiet. */
export function button(text, { variant = "quiet", iconName = null, type = "button", label = null } = {}) {
  const node = el("button", `admin-btn admin-btn--${variant}`);
  node.type = type;
  if (iconName) node.appendChild(icon(iconName));
  node.appendChild(el("span", "", text));
  if (label) node.setAttribute("aria-label", label);
  return node;
}

// --- Inline validation (R15) -------------------------------------------------------
// One behaviour for every Hunter text, number and textarea control, driven by
// the control's own constraint attributes. The messages are written here
// rather than read from `validationMessage`, so they are the same words in
// every browser (and in jsdom, which leaves it empty).

const VALIDATED = new WeakSet();
/** Controls this helper marked: it clears only what it set, so a 422's
 *  marking (validationMessage) stays until that form is sent again. */
const MARKED = new WeakSet();
const SKIPPED_TYPES = new Set(["checkbox", "radio", "hidden", "file", "button", "submit", "reset", "image"]);
// The WHATWG "valid e-mail address", the rule type=email applies.
const EMAIL =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

const attrNumber = (control, attr) => {
  const raw = control.getAttribute(attr);
  if (raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

/** The first constraint `control` breaks, in words, or "" when it keeps them all. */
export function constraintMessage(control) {
  if (control.disabled) return "";
  const type = (control.getAttribute("type") || "").toLowerCase();
  const value = String(control.value ?? "");
  if (control.validity?.badInput) return "Enter a number.";
  if (!value.trim()) return control.required ? "This field is required." : "";
  const minLength = attrNumber(control, "minlength");
  const maxLength = attrNumber(control, "maxlength");
  if (minLength !== null && value.length < minLength) return `Use at least ${minLength} characters.`;
  if (maxLength !== null && value.length > maxLength) return `Use at most ${maxLength} characters.`;
  if (type === "number") {
    const number = Number(value.trim());
    if (!Number.isFinite(number)) return "Enter a number.";
    const min = attrNumber(control, "min");
    const max = attrNumber(control, "max");
    if (min !== null && number < min) return `Must be at least ${min}.`;
    if (max !== null && number > max) return `Must be at most ${max}.`;
    // An absent step is HTML's default of 1; "any" turns the check off.
    const stepAttr = control.getAttribute("step");
    const step = stepAttr === null || stepAttr === "" ? 1 : stepAttr === "any" ? null : Number(stepAttr);
    if (step && step > 0) {
      const offset = (number - (min ?? 0)) / step;
      if (Math.abs(offset - Math.round(offset)) > 1e-9) {
        return step === 1 && Number.isInteger(min ?? 0) ? "Use a whole number." : `Use steps of ${step}.`;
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
  const pattern = control.getAttribute("pattern");
  if (pattern) {
    let matches = true;
    try {
      matches = new RegExp(`^(?:${pattern})$`, "v").test(value);
    } catch {
      matches = true;
    }
    if (!matches) return control.getAttribute("title") || "Check the format of this field.";
  }
  return "";
}

function describedBy(control, id, on) {
  const ids = (control.getAttribute("aria-describedby") || "").split(/\s+/).filter((token) => token && token !== id);
  if (on) ids.push(id);
  if (ids.length) control.setAttribute("aria-describedby", ids.join(" "));
  else control.removeAttribute("aria-describedby");
}

/** Checks `control` now: when it breaks a constraint it is marked
 *  `aria-invalid`, painted with the error border (CSS keys on the attribute)
 *  and described by a message under it; all three go once it is valid. True
 *  when valid. */
export function checkControl(control) {
  const text = constraintMessage(control);
  if (!control.id) control.id = nextId("hunter-field");
  const errorId = `${control.id}-error`;
  let note = control.ownerDocument.getElementById(errorId);
  if (text) {
    if (!note) {
      note = el("p", "hunter-field-error");
      note.id = errorId;
      const host = control.closest(".hunter-field");
      if (host) host.appendChild(note);
      else control.after(note);
    }
    note.textContent = text;
    control.setAttribute("aria-invalid", "true");
    describedBy(control, errorId, true);
    MARKED.add(control);
    return false;
  }
  if (MARKED.has(control)) {
    MARKED.delete(control);
    control.removeAttribute("aria-invalid");
    note?.remove();
    describedBy(control, errorId, false);
  }
  return true;
}

/** Wires `control` to check itself on `input` and `blur`. Idempotent;
 *  checkboxes, radios, files and the custom select are left alone. */
export function validated(control) {
  if (!control || VALIDATED.has(control)) return control;
  const tag = control.tagName;
  const type = (control.getAttribute?.("type") || "").toLowerCase();
  if (!(tag === "INPUT" && !SKIPPED_TYPES.has(type)) && tag !== "TEXTAREA") return control;
  VALIDATED.add(control);
  const check = () => checkControl(control);
  control.addEventListener("input", check);
  control.addEventListener("blur", check);
  return control;
}

/** Checks every wired control in `form`. Returns the first invalid one,
 *  focused, or null when the form may be saved. */
export function validateForm(form) {
  let first = null;
  for (const control of form.querySelectorAll("input, textarea")) {
    if (!VALIDATED.has(control)) continue;
    if (!checkControl(control) && !first) first = control;
  }
  first?.focus();
  return first;
}

/** Blocks the submit of any Hunter form while one of its fields fails its own
 *  check (R15): one capture listener, so it runs before every form's handler.
 *  A form that checks itself and says why (`data-validates="self"`) is left
 *  to do so. */
export function guardInvalidSubmits(target = document) {
  target.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (form?.tagName !== "FORM" || form.dataset.validates === "self") return;
      if (validateForm(form)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
}

/** A labelled control: the label is a real <label for>, the hint is wired
 *  through aria-describedby, and the control validates itself inline (R15). */
export function field(labelText, control, { hint = null, className = "", action = null } = {}) {
  validated(control);
  if (!control.id) control.id = nextId("hunter-field");
  const wrap = el("div", `hunter-field${className ? ` ${className}` : ""}`);
  const label = el("label", "hunter-label", labelText);
  label.htmlFor = control.id;
  // A custom select's trigger names itself by this id (see select()), so a
  // screen reader hears the label, not only the current value (20261122-U1).
  label.id = `${control.id}-label`;
  if (action) {
    const row = el("div", "hunter-field-row");
    if (Array.isArray(action)) row.append(control, ...action);
    else row.append(control, action);
    wrap.append(label, row);
  } else {
    wrap.append(label, control);
  }
  if (hint) {
    const note = el("p", "hunter-hint", hint);
    note.id = `${control.id}-hint`;
    control.setAttribute("aria-describedby", note.id);
    wrap.appendChild(note);
  }
  return wrap;
}

export function input(type, { name = "", value = "", required = false, ...attrs } = {}) {
  const node = el("input", "hunter-input");
  node.type = type;
  if (name) node.name = name;
  if (value !== null && value !== undefined) node.value = String(value);
  node.required = required;
  for (const [key, attr] of Object.entries(attrs)) {
    if (attr !== null && attr !== undefined) node.setAttribute(key, String(attr));
  }
  return validated(node);
}

export function select(options, value, { name = "" } = {}) {
  const wrap = el("div", "hunter-select-wrap");
  const nativeSelect = el("select", "hunter-input sr-only");
  nativeSelect.tabIndex = -1;
  nativeSelect.setAttribute("aria-hidden", "true");
  if (name) nativeSelect.name = name;

  const trigger = el("div", "hunter-select-trigger");
  trigger.tabIndex = 0;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");

  const triggerLabel = el("span", "hunter-select-label");
  const triggerArrow = el("i", "fas fa-chevron-down hunter-select-arrow");
  triggerArrow.setAttribute("aria-hidden", "true");
  trigger.append(triggerLabel, triggerArrow);

  const menu = el("div", "hunter-select-menu");
  menu.setAttribute("role", "listbox");
  menu.hidden = true;

  wrap.append(nativeSelect, trigger, menu);

  const itemsMap = new Map();

  function syncUI() {
    const curVal = String(nativeSelect.value ?? "");
    let selectedText = "";
    for (const [val, { item, text }] of itemsMap) {
      const isSel = val === curVal;
      item.setAttribute("aria-selected", String(isSel));
      if (isSel) selectedText = text;
    }
    if (!selectedText && nativeSelect.options.length) {
      selectedText = nativeSelect.options[nativeSelect.selectedIndex]?.textContent || "";
    }
    triggerLabel.textContent = selectedText || "Choose…";
  }

  function setOptions(opts, initVal) {
    nativeSelect.replaceChildren();
    menu.replaceChildren();
    itemsMap.clear();

    const targetVal = String(initVal ?? "");
    let hasMatch = false;

    for (const opt of opts) {
      const [optVal, text] = Array.isArray(opt) ? opt : [opt, opt];
      const sVal = String(optVal);
      const sText = String(text ?? optVal);

      const option = el("option", "", sText);
      option.value = sVal;
      if (sVal === targetVal) {
        option.selected = true;
        hasMatch = true;
      }
      nativeSelect.appendChild(option);

      const item = el("div", "hunter-select-item");
      item.tabIndex = -1;
      item.setAttribute("role", "option");
      item.dataset.value = sVal;

      const itemText = el("span", "hunter-select-item-text", sText);
      const itemCheck = el("i", "fas fa-check hunter-select-check");
      itemCheck.setAttribute("aria-hidden", "true");
      item.append(itemText, itemCheck);
      menu.appendChild(item);

      itemsMap.set(sVal, { item, text: sText });
    }

    if (!hasMatch && nativeSelect.options.length && initVal === undefined) {
      nativeSelect.selectedIndex = 0;
    }

    syncUI();
  }

  setOptions(options, value);

  // Listening only while open: an always-on document listener per widget piled
  // up across re-renders and kept every detached menu alive.
  function onOutsidePointerDown(event) {
    if (!menu.hidden && !wrap.contains(event.target)) closeMenu();
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    wrap.classList.remove("is-open");
    document.removeEventListener("pointerdown", onOutsidePointerDown);
    if (restoreFocus) trigger.focus();
  }

  function openMenu() {
    if (!menu.hidden || nativeSelect.disabled) return;
    document.querySelectorAll(".hunter-select-wrap.is-open").forEach((other) => {
      if (other !== wrap) other.closeMenu?.();
    });
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    wrap.classList.add("is-open");
    document.addEventListener("pointerdown", onOutsidePointerDown);
    const selectedItem =
      menu.querySelector('.hunter-select-item[aria-selected="true"]') || menu.querySelector(".hunter-select-item");
    if (selectedItem) selectedItem.focus();
  }

  wrap.closeMenu = closeMenu;

  trigger.addEventListener("click", () => {
    if (menu.hidden) openMenu();
    else closeMenu();
  });

  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openMenu();
    }
  });

  menu.addEventListener("click", (event) => {
    const item = event.target.closest(".hunter-select-item");
    if (!item) return;
    const newVal = item.dataset.value;
    if (newVal !== undefined && newVal !== nativeSelect.value) {
      nativeSelect.value = newVal;
      syncUI();
      closeMenu({ restoreFocus: true });
      // One event: it bubbles from the native select through `wrap`, so a
      // second dispatch on `wrap` ran every wrap listener twice.
      nativeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      closeMenu({ restoreFocus: true });
    }
  });

  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll(".hunter-select-item")];
    const currentIndex = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeMenu({ restoreFocus: true });
    } else if (event.key === "Tab") {
      closeMenu();
    } else if ((event.key === "Enter" || event.key === " ") && currentIndex >= 0) {
      // The options are divs, so nothing activates them natively: choose the
      // focused one the way a click does (WCAG 2.2 SC 2.1.1).
      event.preventDefault();
      items[currentIndex].click();
    }
  });

  nativeSelect.addEventListener("change", () => {
    syncUI();
  });

  nativeSelect.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openMenu();
    }
  });

  Object.defineProperty(wrap, "value", {
    get() {
      return nativeSelect.value;
    },
    set(val) {
      nativeSelect.value = String(val ?? "");
      syncUI();
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(wrap, "name", {
    get() {
      return nativeSelect.name;
    },
    set(val) {
      nativeSelect.name = String(val ?? "");
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(wrap, "disabled", {
    get() {
      return nativeSelect.disabled;
    },
    set(val) {
      const d = Boolean(val);
      nativeSelect.disabled = d;
      trigger.setAttribute("aria-disabled", String(d));
      trigger.tabIndex = d ? -1 : 0;
      wrap.classList.toggle("is-disabled", d);
      if (d) closeMenu();
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(wrap, "options", {
    get() {
      return nativeSelect.options;
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(wrap, "selectedIndex", {
    get() {
      return nativeSelect.selectedIndex;
    },
    set(val) {
      nativeSelect.selectedIndex = val;
      syncUI();
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(wrap, "selectedOptions", {
    get() {
      return nativeSelect.selectedOptions;
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(wrap, "id", {
    get() {
      return nativeSelect.id || trigger.id || wrap.getAttribute("id") || "";
    },
    set(val) {
      nativeSelect.id = val;
      trigger.id = `${val}-trigger`;
      // The field's label (field() gives it `<id>-label`), then the trigger's
      // own text, the current value. Never the native select's id: it is
      // aria-hidden, and naming the trigger by it read out only the value
      // (weekly audit 20261122-U1).
      trigger.setAttribute("aria-labelledby", `${val}-label ${val}-trigger`);
    },
    configurable: true,
    enumerable: true,
  });

  // The trigger, not the hidden native select: focus on an aria-hidden,
  // tabindex=-1 control is lost to a keyboard user (weekly audit 20261122-U2).
  wrap.focus = function focus(opts) {
    trigger.focus(opts);
  };

  // A listener on `wrap` is also forwarded to the native select, for the events
  // that do not bubble out of it (focus, blur, invalid). A bubbling event such as
  // change already reaches `wrap` on its own, so forwarding it too ran the
  // listener twice for one choice.
  const forwards = new WeakMap();
  const forwardFor = (type, listener) => {
    let byType = forwards.get(listener);
    if (!byType) forwards.set(listener, (byType = new Map()));
    if (!byType.has(type)) {
      byType.set(type, function forwarded(event) {
        if (event.bubbles) return;
        return typeof listener === "function" ? listener.call(this, event) : listener.handleEvent(event);
      });
    }
    return byType.get(type);
  };

  const origAddEventListener = wrap.addEventListener.bind(wrap);
  // A capture listener on `wrap` already sees the native select's events on the
  // way down, so it is not forwarded.
  const isCapture = (options) => options === true || Boolean(options?.capture);
  wrap.addEventListener = function addEventListener(type, listener, options) {
    origAddEventListener(type, listener, options);
    if (!listener || isCapture(options)) return;
    nativeSelect.addEventListener(type, forwardFor(type, listener), options);
  };

  const origRemoveEventListener = wrap.removeEventListener.bind(wrap);
  wrap.removeEventListener = function removeEventListener(type, listener, options) {
    origRemoveEventListener(type, listener, options);
    const forwarded = listener && forwards.get(listener)?.get(type);
    if (forwarded) nativeSelect.removeEventListener(type, forwarded, options);
  };

  const origSetAttribute = wrap.setAttribute.bind(wrap);
  wrap.setAttribute = function setAttribute(attrName, attrVal) {
    origSetAttribute(attrName, attrVal);
    if (attrName.startsWith("aria-")) {
      trigger.setAttribute(attrName, attrVal);
      nativeSelect.setAttribute(attrName, attrVal);
    }
  };

  const origRemoveAttribute = wrap.removeAttribute.bind(wrap);
  wrap.removeAttribute = function removeAttribute(attrName) {
    origRemoveAttribute(attrName);
    if (attrName.startsWith("aria-")) {
      trigger.removeAttribute(attrName);
      nativeSelect.removeAttribute(attrName);
    }
  };

  wrap.updateOptions = setOptions;

  return wrap;
}

/**
 * A searchable multi-select (R12). Chips for the chosen values, each with
 * its own remove button, sit beside a combobox trigger; the trigger opens an
 * opaque popover with a search box (it filters by text or value) over an
 * `aria-multiselectable` listbox. `groups` is `[{label, options: [[value,
 * text]]}]`, shown in that order. At `max` the unchosen options are
 * `aria-disabled` and a hint says why. A hidden `<select multiple>` carries
 * `name` and the value, as `select()`'s does; `wrap.values` reads it.
 *
 * Keys: Enter, Space or an arrow on the trigger opens it on the search box;
 * an arrow moves into the list, where arrows cycle, Home and End jump, Enter
 * and Space toggle, and typing goes back to the search. Escape closes and
 * returns focus to the trigger; Tab or a click outside closes.
 */
export function multiSelect(
  groups,
  values = [],
  { name = "", max = Infinity, labelledBy = "", placeholder = "Choose…", searchLabel = "Search", capHint = "" } = {},
) {
  const baseId = nextId("hunter-multi");
  const wrap = el("div", "hunter-multi");
  const nativeSelect = el("select", "hunter-input sr-only");
  nativeSelect.multiple = true;
  nativeSelect.tabIndex = -1;
  nativeSelect.setAttribute("aria-hidden", "true");
  if (name) nativeSelect.name = name;

  const box = el("div", "hunter-multi-box");
  const chips = el("ul", "hunter-multi-chips");
  chips.setAttribute("aria-label", "Chosen");
  const trigger = el("div", "hunter-select-trigger hunter-multi-trigger");
  trigger.tabIndex = 0;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `${baseId}-list`);
  const summary = el("span", "hunter-select-label");
  summary.id = `${baseId}-summary`;
  trigger.setAttribute("aria-labelledby", `${labelledBy} ${summary.id}`.trim());
  const arrow = el("i", "fas fa-chevron-down hunter-select-arrow");
  arrow.setAttribute("aria-hidden", "true");
  trigger.append(summary, arrow);
  box.append(chips, trigger);

  const menu = el("div", "hunter-select-menu hunter-multi-menu");
  menu.hidden = true;
  const search = el("input", "hunter-input hunter-multi-search");
  search.type = "search";
  search.autocomplete = "off";
  search.setAttribute("aria-label", searchLabel);
  search.setAttribute("aria-controls", `${baseId}-list`);
  const list = el("div", "hunter-multi-list");
  list.id = `${baseId}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-multiselectable", "true");
  if (labelledBy) list.setAttribute("aria-labelledby", labelledBy);
  const empty = el("p", "hunter-hint hunter-multi-empty", "No matches.");
  empty.hidden = true;
  const cap = el(
    "p",
    "hunter-hint hunter-multi-cap",
    capHint || `You can choose up to ${max}. Remove one to add another.`,
  );
  cap.id = `${baseId}-cap`;
  cap.hidden = true;
  menu.append(search, list, empty, cap);
  wrap.append(nativeSelect, box, menu);

  const order = [];
  const texts = new Map();
  const items = new Map();
  const sections = [];
  groups.forEach((group, index) => {
    const section = el("div", "hunter-multi-group");
    section.setAttribute("role", "group");
    if (group.label) {
      const head = el("div", "hunter-multi-group-label", group.label);
      head.id = `${baseId}-group-${index}`;
      head.setAttribute("role", "presentation");
      section.setAttribute("aria-labelledby", head.id);
      section.appendChild(head);
    }
    for (const [rawValue, rawText] of group.options) {
      const value = String(rawValue);
      const text = String(rawText ?? rawValue);
      if (texts.has(value)) continue;
      order.push(value);
      texts.set(value, text);
      const item = el("div", "hunter-select-item");
      item.tabIndex = -1;
      item.setAttribute("role", "option");
      item.dataset.value = value;
      const check = el("i", "fas fa-check hunter-select-check");
      check.setAttribute("aria-hidden", "true");
      item.append(el("span", "hunter-select-item-text", text), check);
      section.appendChild(item);
      items.set(value, item);
      const option = el("option", "", text);
      option.value = value;
      nativeSelect.appendChild(option);
    }
    sections.push(section);
    list.appendChild(section);
  });

  const chosen = new Set();
  const setChosen = (next) => {
    chosen.clear();
    for (const value of next || []) {
      if (texts.has(String(value)) && chosen.size < max) chosen.add(String(value));
    }
  };
  setChosen(values);

  function sync() {
    const full = chosen.size >= max;
    for (const [value, item] of items) {
      const on = chosen.has(value);
      item.setAttribute("aria-selected", String(on));
      if (full && !on) item.setAttribute("aria-disabled", "true");
      else item.removeAttribute("aria-disabled");
    }
    for (const option of nativeSelect.options) option.selected = chosen.has(option.value);
    chips.replaceChildren();
    for (const value of order) {
      if (!chosen.has(value)) continue;
      const chip = el("li", "hunter-multi-chip");
      const remove = el("button", "hunter-multi-chip-remove");
      remove.type = "button";
      remove.dataset.value = value;
      remove.setAttribute("aria-label", `Remove ${texts.get(value)}`);
      const glyph = el("i", "fas fa-times");
      glyph.setAttribute("aria-hidden", "true");
      remove.appendChild(glyph);
      chip.append(el("span", "hunter-multi-chip-text", texts.get(value)), remove);
      chips.appendChild(chip);
    }
    chips.hidden = !chosen.size;
    const limit = Number.isFinite(max) ? ` of ${max}` : "";
    summary.textContent = chosen.size ? `${chosen.size}${limit} chosen` : placeholder;
    cap.hidden = !full;
    if (full) list.setAttribute("aria-describedby", cap.id);
    else list.removeAttribute("aria-describedby");
  }

  function filter(query) {
    const needle = query.trim().toLowerCase();
    let any = false;
    for (const [value, item] of items) {
      const hit = !needle || texts.get(value).toLowerCase().includes(needle) || value.toLowerCase().includes(needle);
      item.hidden = !hit;
      any ||= hit;
    }
    for (const section of sections) section.hidden = !section.querySelector('[role="option"]:not([hidden])');
    empty.hidden = any;
  }

  const visible = () => [...list.querySelectorAll('[role="option"]')].filter((item) => !item.hidden);
  const changed = () => nativeSelect.dispatchEvent(new Event("change", { bubbles: true }));

  function toggle(value) {
    if (chosen.has(value)) chosen.delete(value);
    else if (chosen.size >= max) return;
    else chosen.add(value);
    sync();
    changed();
  }

  // Listening only while open: an always-on document listener per widget piled
  // up across re-renders and kept every detached menu alive.
  function onOutsidePointerDown(event) {
    if (!menu.hidden && !wrap.contains(event.target)) closeMenu();
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    wrap.classList.remove("is-open");
    document.removeEventListener("pointerdown", onOutsidePointerDown);
    if (restoreFocus) trigger.focus();
  }

  function openMenu() {
    if (!menu.hidden || nativeSelect.disabled) return;
    document.querySelectorAll(".hunter-select-wrap.is-open, .hunter-multi.is-open").forEach((other) => {
      if (other !== wrap) other.closeMenu?.();
    });
    search.value = "";
    filter("");
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    wrap.classList.add("is-open");
    document.addEventListener("pointerdown", onOutsidePointerDown);
    search.focus();
  }
  wrap.closeMenu = closeMenu;

  trigger.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu()));
  box.addEventListener("click", (event) => {
    if (event.target === box || event.target === chips) openMenu();
  });
  trigger.addEventListener("keydown", (event) => {
    if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      openMenu();
    }
  });

  search.addEventListener("input", () => filter(search.value));
  search.addEventListener("keydown", (event) => {
    const shown = visible();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      (event.key === "ArrowDown" ? shown[0] : shown[shown.length - 1])?.focus();
    } else if (event.key === "Enter") {
      // Never submits the form: Enter picks the first match.
      event.preventDefault();
      const first = shown.find(
        (item) => item.getAttribute("aria-disabled") !== "true" || chosen.has(item.dataset.value),
      );
      if (first) toggle(first.dataset.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu({ restoreFocus: true });
    } else if (event.key === "Tab") {
      closeMenu();
    }
  });

  list.addEventListener("click", (event) => {
    const item = event.target.closest('[role="option"]');
    if (!item) return;
    toggle(item.dataset.value);
    item.focus();
  });
  list.addEventListener("keydown", (event) => {
    const shown = visible();
    const at = shown.indexOf(document.activeElement);
    const go = (index) => shown[(index + shown.length) % shown.length]?.focus();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      go(at + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      go(at - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      go(0);
    } else if (event.key === "End") {
      event.preventDefault();
      go(shown.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (at >= 0) toggle(shown[at].dataset.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu({ restoreFocus: true });
    } else if (event.key === "Tab") {
      closeMenu();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      search.value += event.key;
      filter(search.value);
      search.focus();
    }
  });

  chips.addEventListener("click", (event) => {
    const remove = event.target.closest(".hunter-multi-chip-remove");
    if (!remove) return;
    const buttons = [...chips.querySelectorAll(".hunter-multi-chip-remove")];
    const at = buttons.indexOf(remove);
    toggle(remove.dataset.value);
    const rest = [...chips.querySelectorAll(".hunter-multi-chip-remove")];
    (rest[Math.min(at, rest.length - 1)] || trigger).focus();
  });

  Object.defineProperty(wrap, "values", {
    get: () => order.filter((value) => chosen.has(value)),
    set(next) {
      setChosen(next);
      sync();
    },
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(wrap, "name", { get: () => nativeSelect.name, configurable: true, enumerable: true });
  wrap.focus = (opts) => trigger.focus(opts);

  sync();
  return wrap;
}

/**
 * An inline message, placed next to the action it answers. Only an error is
 * `role="alert"`, read at once; it is never also written to the live region.
 * Info and warnings are plain text here (a warning never alerts) - info the
 * screen-reader user needs goes through `announce()` as well.
 */
export function message(text, tone = "info") {
  const node = el("p", `hunter-msg hunter-msg--${tone}`, text);
  if (tone === "error") node.setAttribute("role", "alert");
  return node;
}

/** Writes `text` into the slot `host` keeps for messages, replacing the last. */
export function showMessage(host, text, tone = "info") {
  if (!host) return;
  host.replaceChildren(text ? message(text, tone) : "");
}

/** The page's polite live region, `#hunter-status` (visually hidden): info
 *  only. An error belongs inline, through `message(text, "error")`. */
export function announce(text, tone = "info") {
  const node = document.getElementById("hunter-status");
  if (!node) return;
  node.dataset.tone = tone;
  node.textContent = text || "";
}

/** Clears the live region announcement. */
export function clearAnnounce() {
  announce("");
}

/** Swallows activation of a button `busy()` holds, before any other listener. */
function guardBusy(event) {
  if (event.currentTarget.getAttribute("aria-busy") !== "true") return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

/**
 * Runs `promise` (or a function returning one) with `btn` busy. The button
 * keeps focus and stays in the tab order: `aria-disabled="true"`,
 * `aria-busy="true"` and a click guard, never `disabled`. All three are
 * restored in `finally`. A submit button is guarded on its form's submit too.
 */
export async function busy(btn, promise) {
  const run = () => (typeof promise === "function" ? promise() : promise);
  if (!btn) return await run();
  const hadDisabled = btn.getAttribute("aria-disabled");
  const form = btn.type === "submit" ? btn.form : null;
  btn.setAttribute("aria-disabled", "true");
  btn.setAttribute("aria-busy", "true");
  btn.classList.add("is-busy");
  btn.addEventListener("click", guardBusy, true);
  const guardSubmit = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  form?.addEventListener("submit", guardSubmit, true);
  try {
    return await run();
  } finally {
    btn.removeEventListener("click", guardBusy, true);
    form?.removeEventListener("submit", guardSubmit, true);
    btn.classList.remove("is-busy");
    btn.removeAttribute("aria-busy");
    if (hadDisabled === null) btn.removeAttribute("aria-disabled");
    else btn.setAttribute("aria-disabled", hadDisabled);
  }
}

/**
 * The site's `confirmAction()`, for Hunter: resolves false without opening
 * while any `<dialog open>` is up (the step-up dialog), so a confirm never
 * stacks over it. `destructive` defaults to true; pass false for a final but
 * harmless step such as "I applied". Opens synchronously.
 */
export function confirmFirst({ destructive = true, ...options } = {}) {
  if (document.querySelector("dialog[open]")) return Promise.resolve(false);
  return confirmAction({ ...options, destructive });
}

/** Closes an open confirm through its Cancel path, so its promise resolves
 *  false. `clearPrivateContent` calls it on sign-out or a lost role. */
export function dismissConfirm() {
  document.querySelector(".confirm-modal.active .confirm-modal-cancel")?.click();
}

/** Saves a Blob under `filename` without navigating the page. */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = el("a", "sr-only");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } catch {
    // jsdom does not navigate; a browser has already started the download.
  }
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** A server-provided link, only if it is http(s): never `javascript:`. */
export function safeHref(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** An answer value as one line of text, whatever shape it was stored in. */
export function formatValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** A comma- or line-separated list, trimmed, empties dropped. */
export function splitList(text) {
  return String(text || "")
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}
