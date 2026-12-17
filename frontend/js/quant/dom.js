/**
 * DOM helpers for the Quant page's modules.
 *
 * The rule admin-ui.js states, kept here: every string from the owner or the
 * server - names, hypotheses, notes, reasons, tickers, alert titles and
 * details, diagnostics keys and values - reaches the document through
 * `textContent` or `createElement`, never through markup (R53). There is no
 * `innerHTML` anywhere under js/quant/, and frontend/tests/quant-sanitize.test.js
 * fails if one appears.
 */

import { badge, card, el, emptyState, icon } from "../admin-ui.js";
import { droppedSentence } from "./api.js";

export { badge, card, el, emptyState, icon };

/* A server time as a Date: the SQLite dev backend sends naive UTC, so say so. */
function toDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value);
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A time in New York, the market's clock, marked "ET" when it shows the time (R147). A date-only
 * `YYYY-MM-DD` (a session) is that calendar day, never shifted by a time zone. "—" for nothing.
 */
export function formatDate(value, { time = true, short = false } = {}) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ""));
  const date = toDate(day ? `${value}T00:00:00Z` : value);
  if (!date) return "—";
  const shown = time && !day;
  const options = short && shown ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : shown ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" };
  const text = date.toLocaleString("en-US", { ...options, timeZone: day ? "UTC" : "America/New_York" }).replace(/\u202f/g, " ");
  return shown ? `${text} ET` : text;
}

/** A config hash: 12 characters, the whole hash on hover (R147). */
export function hashText(hash) {
  if (!hash) return "—";
  const node = el("abbr", "quant-hash", String(hash).slice(0, 12));
  node.title = String(hash);
  return node;
}

/**
 * A label with a WAI-ARIA tooltip (R145): the label is a button that describes itself by a
 * `role="tooltip"` bubble, shown on hover, focus and press, hidden on blur, mouse-out and Escape.
 * The bubble sits in the top layer where the browser has popovers, so no table clips it.
 */
export function tip(labelText, explanation) {
  const wrap = el("span", "quant-tip");
  const trigger = el("button", "quant-tip-btn");
  trigger.type = "button";
  trigger.append(el("span", "", labelText), icon("circle-info"));
  const bubble = el("span", "quant-tip-bubble", explanation);
  bubble.id = nextId("quant-tip");
  bubble.setAttribute("role", "tooltip");
  bubble.hidden = true;
  trigger.setAttribute("aria-describedby", bubble.id);
  const popover = typeof bubble.showPopover === "function";
  if (popover) bubble.popover = "manual";
  const onKey = (event) => {
    // A redraw can remove the tip while its bubble shows; the next key press lets go of the page.
    if (!wrap.isConnected) {
      document.removeEventListener("keydown", onKey);
      return;
    }
    if (event.key === "Escape") hide();
  };
  function hide() {
    if (bubble.hidden) return;
    if (popover) bubble.hidePopover();
    bubble.hidden = true;
    document.removeEventListener("keydown", onKey);
  }
  function show() {
    if (!bubble.hidden) return;
    bubble.hidden = false;
    if (popover) bubble.showPopover();
    const box = trigger.getBoundingClientRect();
    const below = box.bottom + 4 + bubble.offsetHeight <= window.innerHeight;
    bubble.style.left = `${Math.max(4, Math.min(box.left, window.innerWidth - bubble.offsetWidth - 4))}px`;
    bubble.style.top = `${below ? box.bottom + 4 : Math.max(4, box.top - bubble.offsetHeight - 4)}px`;
    document.addEventListener("keydown", onKey);
  }
  trigger.addEventListener("focus", show);
  trigger.addEventListener("click", show);
  trigger.addEventListener("blur", hide);
  wrap.addEventListener("mouseenter", show);
  wrap.addEventListener("mouseleave", hide);
  wrap.append(trigger, bubble);
  return wrap;
}

let seq = 0;
/** A page-unique id. */
export function nextId(prefix) {
  seq += 1;
  return `${prefix}-${seq}`;
}

/** A button. `variant` is an admin.css modifier: primary, accent, danger, quiet.
 *  `note` is a visible second line, e.g. "needs re-authentication". */
export function button(text, { variant = "quiet", iconName = null, type = "button", label = null, note = null } = {}) {
  const node = el("button", `admin-btn admin-btn--${variant}${note ? " quant-btn--noted" : ""}`);
  node.type = type;
  if (iconName) node.appendChild(icon(iconName));
  node.appendChild(el("span", "", text));
  if (note) node.appendChild(el("span", "quant-btn-note", note));
  if (label) node.setAttribute("aria-label", label);
  return node;
}

/** A labelled field; `hint` is tied to the control with aria-describedby. */
export function field(labelText, control, { hint = null, className = "" } = {}) {
  if (!control.id) control.id = nextId("quant-field");
  const wrap = el("div", `quant-field${className ? ` ${className}` : ""}`);
  const label = el("label", "quant-label", labelText);
  label.htmlFor = control.id;
  wrap.append(label, control);
  if (hint) {
    const note = el("p", "quant-hint", hint);
    note.id = `${control.id}-hint`;
    control.setAttribute("aria-describedby", note.id);
    wrap.appendChild(note);
  }
  return wrap;
}

/** An <input>; `attrs` are set as properties or attributes. */
export function input(type, attrs = {}) {
  const node = el("input", "quant-input");
  node.type = type;
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key in node && typeof value !== "object") node[key] = value;
    else node.setAttribute(key, String(value));
  }
  return node;
}

export function textarea(attrs = {}) {
  const node = el("textarea", "quant-input quant-textarea");
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    if (key in node) node[key] = value;
    else node.setAttribute(key, String(value));
  }
  return node;
}

/** A labelled checkbox. Returns { wrap, box }. */
export function checkbox(labelText, checked, { hint = null, name = "" } = {}) {
  const box = el("input", "quant-check-input");
  box.type = "checkbox";
  box.id = nextId("quant-check");
  box.checked = Boolean(checked);
  if (name) box.name = name;
  const wrap = el("div", "quant-check");
  const text = el("label", "quant-check-label");
  text.htmlFor = box.id;
  text.appendChild(el("span", "", labelText));
  if (hint) {
    const note = el("span", "quant-hint", hint);
    note.id = `${box.id}-hint`;
    box.setAttribute("aria-describedby", note.id);
    text.appendChild(note);
  }
  wrap.append(box, text);
  return { wrap, box };
}

/** An inline message. Errors are alerts; the rest are status lines. */
export function message(text, tone = "info") {
  const node = el("div", `quant-msg quant-msg--${tone}`);
  node.setAttribute("role", tone === "error" ? "alert" : "status");
  const glyph = { error: "triangle-exclamation", warn: "circle-exclamation", ok: "circle-check" }[tone] || "circle-info";
  node.append(icon(glyph), el("span", "", text));
  return node;
}

export function showMessage(slot, text, tone = "info") {
  slot.replaceChildren(text ? message(text, tone) : "");
}

/**
 * Scrolls a horizontal strip (the tab list, the wizard's steps) just far
 * enough to show `node`, without moving the page: scrollIntoView would
 * scroll the window too. A no-op when the strip does not overflow.
 */
export function revealInStrip(node) {
  const strip = node?.parentElement;
  if (!strip || strip.scrollWidth <= strip.clientWidth) return;
  const outer = strip.getBoundingClientRect();
  const inner = node.getBoundingClientRect();
  if (inner.left < outer.left) strip.scrollLeft -= outer.left - inner.left;
  else if (inner.right > outer.right) strip.scrollLeft += inner.right - outer.right;
}

/** Speaks `text` in the page's polite region. */
export function announce(text) {
  const region = document.getElementById("quant-status");
  if (!region) return;
  region.textContent = "";
  // A fresh node each time, so the same sentence twice is read twice.
  region.appendChild(document.createTextNode(String(text || "")));
}

/** Runs `fn` with `btn` busy; a second press meanwhile does nothing. */
export async function busy(btn, fn) {
  if (btn.getAttribute("aria-busy") === "true") return undefined;
  btn.setAttribute("aria-busy", "true");
  btn.classList.add("is-busy");
  try {
    return await fn();
  } finally {
    btn.removeAttribute("aria-busy");
    btn.classList.remove("is-busy");
  }
}

// --- Labels: status is never colour alone, every badge carries its word ---------------

const STAGE = {
  draft: ["Draft", "muted", "pen"],
  backtested: ["Backtested", "new", "diagram-project"],
  shadow: ["Shadow", "new", "eye"],
  paper: ["Paper", "ok", "paper-plane"],
  paused: ["Paused", "warn", "pause"],
  stopped: ["Stopped", "danger", "stop-circle"],
};

const VERDICT = {
  validated: ["Validated", "ok", "circle-check"],
  unvalidated: ["Unvalidated", "warn", "circle-exclamation"],
  rejected: ["Rejected", "danger", "times-circle"],
};

export function stageBadge(stage) {
  const [text, tone, glyph] = STAGE[stage] || [String(stage || "Unknown"), "muted", "circle-info"];
  return badge(text, tone, glyph);
}

/** A verdict badge; null reads "Pending", never an empty space. */
export function verdictBadge(verdict, prefix = "") {
  const [text, tone, glyph] = VERDICT[verdict] || ["Pending", "muted", "circle-notch"];
  return badge(prefix ? `${prefix}: ${text}` : text, tone, glyph);
}

export function passBadge(passed, applicable = true) {
  if (applicable === false) return badge("Not applicable", "muted", "circle-info");
  if (passed === true) return badge("Passed", "ok", "circle-check");
  if (passed === false) return badge("Failed", "danger", "times-circle");
  return badge("Pending", "muted", "circle-notch");
}

/**
 * A latest verdict by its state (`verdict_state`, R139): the verdict once judged, "Pending" only
 * while one can still come, "Not judged" when none ever will, "No backtest yet" before any run.
 * With no state (an older API) it reads the verdict as before.
 */
export function stateVerdictBadge(state, verdict, prefix = "") {
  const text = (word) => (prefix ? `${prefix}: ${word.charAt(0).toLowerCase()}${word.slice(1)}` : word);
  if (state === "not_judged") return badge(text("Not judged"), "muted", "circle-info");
  if (state === "none") return badge(text("No backtest yet"), "muted", "circle-info");
  return verdictBadge(verdict, prefix);
}

/** Why a run is not judged (`verdict_note`), as a line of its own; null when there is nothing to say. */
export function notJudgedNote(state, note) {
  return state === "not_judged" && note ? el("p", "quant-hint", `Not judged: ${note}.`) : null;
}

/**
 * What a deployment runs (R139): "running vN" only while it trades (`shadow`, `paper`);
 * "paused (vN)", "stopped (last ran vN)"; otherwise "not running".
 */
export function runningLabel(stage, activeVersion) {
  if (!activeVersion) return "not running";
  if (stage === "shadow" || stage === "paper") return `running v${activeVersion}`;
  if (stage === "paused") return `paused (v${activeVersion})`;
  if (stage === "stopped") return `stopped (last ran v${activeVersion})`;
  return "not running";
}

/* A gate's state (`GateResult.status`, R133); "Not run" is a pending gate no grid will ever fill. */
const GATE_STATE = {
  passed: ["Passed", "ok", "circle-check"],
  failed: ["Failed", "danger", "times-circle"],
  pending: ["Pending", "muted", "circle-notch"],
  not_run: ["Not run", "muted", "circle-info"],
  not_applicable: ["Not applicable", "muted", "circle-info"],
};

export function gateBadge(state) {
  const [text, tone, glyph] = GATE_STATE[state] || GATE_STATE.pending;
  return badge(text, tone, glyph);
}

export function hindsightBadge() {
  const node = badge("Hindsight-selected", "warn", "eye");
  node.title = "A custom ticker list chosen with knowledge of the past: its backtest flatters it.";
  return node;
}

// --- Numbers ----------------------------------------------------------------------------

const isNum = (value) => typeof value === "number" && Number.isFinite(value);

export function fmtMoney(value) {
  if (!isNum(value)) return "—";
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export function fmtPct(value, digits = 1) {
  return isNum(value) ? `${(value * 100).toFixed(digits)}%` : "—";
}

export function fmtNum(value, digits = 2) {
  if (!isNum(value)) return value === null || value === undefined ? "—" : String(value);
  return Number.isInteger(value) ? value.toLocaleString("en-US") : value.toFixed(digits);
}

export function fmtAge(seconds) {
  if (!isNum(seconds)) return "—";
  if (seconds < 90) return `${Math.round(seconds)} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

/** How long something has run: "45 s", "12 min", "2 h 5 min" (R149). */
export function fmtElapsed(seconds) {
  if (!isNum(seconds)) return "—";
  if (seconds < 90) return `${Math.max(0, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/* Relative times that keep counting (R135): each `liveAge` node holds the moment it
   stands for, and one shared one-second ticker rewrites the visible ones. The ticker
   skips while the page is hidden and stops itself once no such node is on the page.
   An elapsed time (`liveElapsed`, R149) rides the same ticker. */
let ageTicker = null;

function tickAges() {
  if (typeof document === "undefined") return stopLiveAges();
  if (document.visibilityState === "hidden") return undefined;
  const nodes = document.querySelectorAll(".quant-age[data-since]");
  if (!nodes.length) return stopLiveAges();
  const now = Date.now();
  for (const node of nodes) {
    const text = (node.dataset.elapsed ? fmtElapsed : fmtAge)((now - Number(node.dataset.since)) / 1000);
    if (node.textContent !== text) node.textContent = text;
  }
  return undefined;
}

/** "12 s ago" that reads "13 s ago" a second later: `seconds` old as of now. */
export function liveAge(seconds, elapsed = false) {
  const node = el("span", "quant-age", (elapsed ? fmtElapsed : fmtAge)(seconds));
  if (!isNum(seconds)) return node;
  node.dataset.since = String(Date.now() - seconds * 1000);
  if (elapsed) node.dataset.elapsed = "1";
  if (!ageTicker) ageTicker = setInterval(tickAges, 1000);
  return node;
}

/** "3 min" that reads "4 min" later: the time since `startedAt` (R149). */
export function liveElapsed(startedAt) {
  const date = toDate(startedAt);
  return liveAge(date ? (Date.now() - date.getTime()) / 1000 : null, true);
}

/**
 * The jobs the worker reported running at its last beat (`heartbeat.running`, R149): each one's
 * deployment ("Account-wide" for none), its kind in words and how long it has run, counting.
 */
export function runningJobs(running) {
  const jobs = Array.isArray(running) ? running : [];
  if (!jobs.length) return el("span", "", "Idle: no job running");
  const list = el("ul", "quant-running");
  for (const job of jobs) {
    const item = el("li");
    const kind = job?.kind === "ingest" ? "Data ingest" : humanize(job?.kind);
    item.append(`${String(job?.deployment_name ?? "Account-wide")} · ${kind} · `);
    item.append(job?.started_at ? liveElapsed(job.started_at) : "start not reported");
    list.appendChild(item);
  }
  return list;
}

/** Stops the relative-time ticker (sign-out; tests' teardown). */
export function stopLiveAges() {
  if (ageTicker) clearInterval(ageTicker);
  ageTicker = null;
}

/* Words the server's keys spell in lower case that read as acronyms (R91). */
const ACRONYMS = new Set(["adv", "api", "atr", "cagr", "dsr", "etf", "nav", "oat", "pbo", "psr"]);

/** "a_key_name" -> "A key name": labels for keys the server names; "dsr_min" -> "DSR min". */
export function humanize(key) {
  const text = String(key ?? "")
    .replace(/[_.]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((word) => (ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : word))
    .join(" ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

/* A run's mode (`BacktestSummary.mode`), as the reports name it. */
const MODE_LABELS = { single: "Single run", walk_forward: "Walk-forward run", combined: "Combined run" };

export function modeLabel(mode) {
  return MODE_LABELS[mode] || "";
}

/** A run that will never get a verdict: no grid follows it (`none`, R88) or its grid failed (R122). */
export function notJudged(run) {
  return !run?.verdict && (run?.sensitivity_status === "none" || run?.sensitivity_status === "failed");
}

/** `sensitivity_status` as a table cell reads it: `none` is "Not run", not "None". */
export function sensitivityLabel(status) {
  return status === "none" ? "Not run" : humanize(status);
}

// --- Generic structures -------------------------------------------------------------------

/**
 * Replaces `oldNode` with `newNode` - a list a poll redrew (R135) - and puts keyboard focus
 * back on the matching control: the same row (`data-key`) and the same accessible name. With
 * no match it lands on `newNode` itself, never on <body>.
 */
export function swapKeepingFocus(oldNode, newNode) {
  const active = typeof document === "undefined" ? null : document.activeElement;
  if (!active || active === document.body || !oldNode.contains(active)) {
    oldNode.replaceWith(newNode);
    return;
  }
  const key = active.closest("[data-key]")?.dataset.key ?? null;
  const name = (control) => control.getAttribute("aria-label") || control.textContent;
  const label = name(active);
  oldNode.replaceWith(newNode);
  const scope = key === null ? newNode : [...newNode.querySelectorAll("[data-key]")].find((node) => node.dataset.key === key);
  const match = scope && [...scope.querySelectorAll(active.tagName)].find((node) => name(node) === label);
  if (match) {
    match.focus();
    return;
  }
  if (!newNode.hasAttribute("tabindex")) newNode.tabIndex = -1;
  newNode.focus();
}

/** A label/value list. `rows`: [[label, value | Node], ...]. */
export function facts(rows, className = "") {
  const list = el("dl", `quant-facts${className ? ` ${className}` : ""}`);
  for (const [label, value] of rows) {
    const item = el("div", "quant-fact");
    item.appendChild(el("dt", "", label));
    const dd = el("dd");
    if (value && typeof value === "object" && value.nodeType) dd.appendChild(value);
    else dd.textContent = value === null || value === undefined || value === "" ? "—" : String(value);
    item.appendChild(dd);
    list.appendChild(item);
  }
  return list;
}

const MAX_DEPTH = 6;
const MAX_ITEMS = 200;

function leaf(value) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return fmtNum(value, 4);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

/**
 * Any JSON value as nested definition lists - the generic rendering of the
 * backtest's `diagnostics` (B2) and of an event's `detail`. Keys and values
 * are text, whatever they contain.
 */
export function keyValue(value, depth = 0) {
  if (value === null || typeof value !== "object") return el("span", "quant-kv-leaf", leaf(value));
  if (depth >= MAX_DEPTH) return el("span", "quant-kv-leaf", "…");
  if (Array.isArray(value)) {
    if (value.every((item) => item === null || typeof item !== "object")) {
      const shown = value.slice(0, MAX_ITEMS).map(leaf).join(", ");
      return el("span", "quant-kv-leaf", value.length > MAX_ITEMS ? `${shown}, …` : shown || "—");
    }
    const list = el("ol", "quant-kv-list");
    for (const item of value.slice(0, MAX_ITEMS)) {
      const li = el("li");
      li.appendChild(keyValue(item, depth + 1));
      list.appendChild(li);
    }
    return list;
  }
  const list = el("dl", "quant-kv");
  for (const [key, item] of Object.entries(value).slice(0, MAX_ITEMS)) {
    const row = el("div", "quant-kv-row");
    row.appendChild(el("dt", "", humanize(key)));
    const dd = el("dd");
    dd.appendChild(keyValue(item, depth + 1));
    row.appendChild(dd);
    list.appendChild(row);
  }
  if (!list.childElementCount) return el("span", "quant-kv-leaf", "—");
  return list;
}

/** A plain list of sentences (readiness, issues). */
export function sentenceList(items, className = "") {
  const list = el("ul", `quant-sentences${className ? ` ${className}` : ""}`);
  for (const text of items) list.appendChild(el("li", "", text));
  return list;
}

/** The tickers a list derived from a preset dropped (R137): each with the rule that dropped it
 *  and the reference's figures for it then. Text only - a ticker or a message is never markup. */
export function droppedList(dropped) {
  const items = (Array.isArray(dropped) ? dropped : []).map((item) => {
    const figures = [];
    if (isNum(item?.median_dollar_volume)) figures.push(`${fmtMoney(item.median_dollar_volume)} a day (63-day median)`);
    if (isNum(item?.sessions)) figures.push(`${fmtNum(item.sessions, 0)} sessions of history`);
    return figures.length ? `${droppedSentence(item)} Reference figures: ${figures.join(", ")}.` : droppedSentence(item);
  });
  return sentenceList(items, "quant-issues-refuse quant-dropped");
}

/** R141: the one-time holdout this version's trial family has used - when, and by which
 *  deployment - on every report and deployment view in the family. Null when none has. */
export function familyHoldoutNotice(holdout) {
  if (!holdout || typeof holdout !== "object" || !holdout.used_at) return null;
  const when = formatDate(holdout.used_at);
  const by = holdout.own ? "this version" : `${String(holdout.deployment_name ?? "another deployment")} (version ${holdout.version ?? "?"})`;
  const more = Number(holdout.count) > 1 ? ` The family has ${holdout.count} holdout runs.` : "";
  const node = message(
    `Holdout used on ${when} by ${by}. Its window is no longer out-of-sample for any version in this trial family.${more}`,
    "warn"
  );
  node.classList.add("quant-family-holdout");
  return node;
}

/** R137 (the owner's D10 b): a list derived from a preset keeps its own trial family and holdout,
 *  and says when the preset's family used its holdout - display only. Null when it has not. */
export function sourceHoldoutNotice(holdout) {
  if (!holdout || typeof holdout !== "object" || !holdout.used_at) return null;
  const preset = String(holdout.preset ?? "The source preset");
  const by = `${String(holdout.deployment_name ?? "another deployment")} (version ${holdout.version ?? "?"})`;
  const node = message(
    `${preset}'s family used its holdout on ${formatDate(holdout.used_at)} by ${by}. This list keeps its own trial family and its own holdout; that window is no longer out-of-sample for ${preset} itself.`,
    "info"
  );
  node.classList.add("quant-source-holdout");
  return node;
}

/** Where a derived universe came from (R137), as the version records it: the preset, its frozen
 *  date and each dropped ticker's rule. Nothing for a preset or a typed list. */
export function provenanceBlock(provenance, presetName) {
  if (!provenance || typeof provenance !== "object" || !Array.isArray(provenance.dropped)) return null;
  const wrap = el("div", "quant-provenance");
  const name = presetName || provenance.preset || "a preset";
  const asOf = provenance.reference_as_of ? `, judged on the instrument reference as of ${provenance.reference_as_of}` : "";
  wrap.appendChild(
    el(
      "p",
      "quant-hint",
      `Derived from the preset ${name} (frozen ${provenance.preset_created || "on an unrecorded date"}) without the tickers its rules refused${asOf}. Dropped by a rule, not for performance.`
    )
  );
  wrap.appendChild(droppedList(provenance.dropped));
  return wrap;
}

/** A loading line while the first answer is in flight. */
export function loading(text = "Loading…") {
  const node = el("p", "quant-loading", text);
  node.setAttribute("role", "status");
  return node;
}

/** A panel's failure, with a retry. */
export function failure(text, onRetry) {
  const wrap = el("div", "quant-failure");
  wrap.appendChild(message(text, "error"));
  if (onRetry) {
    const retry = button("Retry", { iconName: "rotate-right" });
    retry.addEventListener("click", onRetry);
    wrap.appendChild(retry);
  }
  return wrap;
}

// --- Number fields ------------------------------------------------------------------------

/**
 * Reads a number control against its rule. Returns `{value}` (null for an
 * empty optional field) or `{error}`, a sentence naming the field.
 * `decimals` caps the places the server's Numeric column takes.
 */
export function readNumber(control, { label, required = true, integer = false, min = null, max = null, above = null, below = null, decimals = null } = {}) {
  const raw = String(control.value ?? "").trim();
  if (raw === "") return required ? { error: `Enter ${label}.` } : { value: null };
  const value = Number(raw);
  if (!Number.isFinite(value)) return { error: `${label} must be a number.` };
  if (integer && !Number.isInteger(value)) return { error: `${label} must be a whole number.` };
  if (decimals !== null && !new RegExp(`^-?\\d*(\\.\\d{0,${decimals}})?$`).test(raw)) {
    return { error: `${label} takes at most ${decimals} decimal places.` };
  }
  if (min !== null && value < min) return { error: `${label} must be at least ${min}.` };
  if (above !== null && value <= above) return { error: `${label} must be above ${above}.` };
  if (max !== null && value > max) return { error: `${label} must be at most ${max}.` };
  if (below !== null && value >= below) return { error: `${label} must be below ${below}.` };
  return { value };
}

/** Marks `control` invalid, says why in `slot` and moves focus to it. */
export function flagInvalid(control, slot, text) {
  control.setAttribute("aria-invalid", "true");
  showMessage(slot, text, "error");
  control.focus();
}

export function clearInvalid(form) {
  for (const node of form.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute("aria-invalid");
}

/**
 * Reads every `[control, rule]` pair; on the first failure flags it and
 * returns null, else returns the values in order.
 */
export function readAll(pairs, form, slot) {
  clearInvalid(form);
  const values = [];
  for (const [control, rule] of pairs) {
    const result = readNumber(control, rule);
    if (result.error) {
      flagInvalid(control, slot, result.error);
      return null;
    }
    values.push(result.value);
  }
  return values;
}

/** A labelled number input; `rule` (readNumber's) also sets min/max/step. */
export function numberField(labelText, value, rule = {}, { hint = null, name = "" } = {}) {
  const control = input("number", {
    name,
    value: value === null || value === undefined ? "" : String(value),
    step: rule.integer ? "1" : "any",
    min: rule.min ?? rule.above ?? null,
    max: rule.max ?? rule.below ?? null,
    required: rule.required !== false,
    inputMode: rule.integer ? "numeric" : "decimal",
  });
  return { control, wrap: field(labelText, control, { hint }), rule: { label: labelText, ...rule } };
}
