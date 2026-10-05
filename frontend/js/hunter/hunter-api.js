/**
 * Plumbing shared by the Hunter page's modules: one request helper, the
 * readable form of every coded refusal the API sends, and a few DOM helpers
 * the admin page's `admin-ui.js` does not carry (form fields, an armed
 * confirm, a Blob download).
 *
 * It exists so the tab modules need not import each other. Every URL is still
 * written at the call site, as a template literal that starts with API_BASE
 * and then the /hunter/ path, because
 * `tests/backend/integration/test_frontend_api_contract.py` greps the modules
 * for exactly that form (and would read an example here as a real call).
 *
 * Text from the server or the user reaches the document through `textContent`
 * or a safe attribute setter, never through markup - the rule `admin-ui.js`
 * states, kept here.
 */

import { authenticatedFetch } from "../auth.js";
import { el, icon } from "../admin-ui.js";

/* The coded refusals the UI branches on. Each carries the code itself as
   `detail` (server/schemas/hunter.py). */
const MESSAGES = {
  step_up_required: "Confirm it is you to continue.",
  phase_unavailable: "That mode arrives in Phase 2 and cannot be switched on yet.",
  snapshot_mismatch:
    "The package changed after this card was opened. It has been reloaded: review it again before approving.",
  l3_claims_unacknowledged: "Tick every unverified claim before approving.",
  ai_budget_exhausted: "Today's AI budget is spent. Raise it under Profile, or try again tomorrow.",
  ai_busy: "The AI is busy with another job. Try again in a minute.",
  version_conflict: "This application changed since it was loaded. It has been reloaded; try again.",
  stale_version: "This application changed since it was loaded. It has been reloaded; try again.",
  invalid_transition: "That step is not available from the application's current status.",
  step_up_failed: "That password or code was not accepted.",
  invalid_credentials: "That password or code was not accepted.",
  totp_required: "Enter the 6-digit code from your authenticator app.",
  link_rate_limited: "Too many links this hour. Try again later.",
  reveal_rate_limited: "Too many reveals this hour. Try again later.",
};

/** The 409 codes that mean "someone else moved this first". */
export const CONFLICT_CODES = new Set(["version_conflict", "stale_version", "snapshot_mismatch"]);

function validationMessage(detail) {
  if (Array.isArray(detail) && detail.length) {
    const first = detail[0] || {};
    const where = Array.isArray(first.loc) ? first.loc.filter((part) => part !== "body").join(".") : "";
    const what = typeof first.msg === "string" ? first.msg : "is not valid";
    return where ? `Check ${where}: ${what}.` : `Check the form: ${what}.`;
  }
  return "Some fields are not valid. Check the form and try again.";
}

/** A sentence for a failed response. Unknown string details are shown as
 *  sent - they reach the page through textContent - so a new server code is
 *  still readable before this table learns it. */
export function describeError(status, detail) {
  const code = typeof detail === "string" ? detail : null;
  if (code && MESSAGES[code]) return MESSAGES[code];
  if (status === 0) return "Could not reach the API. Check the connection and try again.";
  if (status === 401 || status === 403) return "This account no longer has access.";
  if (status === 404) return "Not found. It may have been removed.";
  if (status === 409) return "This changed since it was loaded. Reload and try again.";
  if (status === 413) return "That is too large to upload.";
  if (status === 415) return "That file type is not supported. Upload a PDF or a Word document.";
  if (status === 422) return validationMessage(detail);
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
 * "text" or "blob"). Never throws: a network failure is `status: 0`.
 */
export async function send(url, { json, as = "json", ...options } = {}) {
  const init = { ...options };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers = { ...(init.headers || {}), "Content-Type": "application/json" };
  }
  let response;
  try {
    response = await authenticatedFetch(url, init);
  } catch {
    return { ok: false, status: 0, data: null, code: null, message: describeError(0, null) };
  }
  const data = await readBody(response, as);
  const detail = data && typeof data === "object" && !Array.isArray(data) && !(data instanceof Blob) ? data.detail : null;
  return {
    ok: response.ok,
    status: response.status,
    data,
    code: typeof detail === "string" ? detail : null,
    message: response.ok ? "" : describeError(response.status, detail),
  };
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

/** A labelled control: the label is a real <label for>, the hint is wired
 *  through aria-describedby. */
export function field(labelText, control, { hint = null, className = "" } = {}) {
  if (!control.id) control.id = nextId("hunter-field");
  const wrap = el("div", `hunter-field${className ? ` ${className}` : ""}`);
  const label = el("label", "hunter-label", labelText);
  label.htmlFor = control.id;
  wrap.append(label, control);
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
  return node;
}

export function select(options, value, { name = "" } = {}) {
  const node = el("select", "hunter-input");
  if (name) node.name = name;
  for (const [optionValue, text] of options) {
    const option = el("option", "", text);
    option.value = String(optionValue);
    option.selected = String(optionValue) === String(value ?? "");
    node.appendChild(option);
  }
  return node;
}

/** An inline message. Errors are `role="alert"`, so they are read at once. */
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

/** The page's shared live region. */
export function announce(text, tone = "info") {
  const node = document.getElementById("hunter-status");
  if (!node) return;
  node.dataset.tone = tone;
  node.textContent = text;
}

/** A destructive button that asks twice: the first press re-labels it, the
 *  second, within four seconds, runs `action`. */
export function armedButton(text, confirmText, action, { label = null } = {}) {
  const node = button(text, { variant: "danger", iconName: "trash-can", label });
  const span = node.querySelector("span");
  let timer = null;
  node.addEventListener("click", () => {
    if (node.dataset.armed === "true") {
      clearTimeout(timer);
      node.dataset.armed = "false";
      span.textContent = text;
      action();
      return;
    }
    node.dataset.armed = "true";
    span.textContent = confirmText;
    timer = setTimeout(() => {
      node.dataset.armed = "false";
      span.textContent = text;
    }, 4000);
  });
  return node;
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

/** "needs_input" -> "Needs input". */
export function humanize(code) {
  const text = String(code ?? "").replace(/[_:]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "—";
}

/** A comma- or line-separated list, trimmed, empties dropped. */
export function splitList(text) {
  return String(text || "")
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}
