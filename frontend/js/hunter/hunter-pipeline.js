/**
 * The Home tab: the intake form (drawn by hunter-share.js), the "Get set up"
 * checklist, "Your next steps", the suggestions inbox and the status board,
 * with the approval card (hunter-review.js) opening above them.
 *
 * The opening requests - applications, suggestions and setup - go out in one
 * `Promise.all` behind one denial check. The column counts are the server's
 * `counts`, which cover more than the page of items it returns. Suggestions
 * are the status changes Hunter inferred from mail, waiting for a yes or no.
 * Every code on screen goes through hunter-labels.js.
 *
 * Phase 2 (R86): the status board has a List / Board toggle (List by default,
 * held in this module only, never in storage). List is the grouped board
 * below; Board is hunter-board.js's eight columns with "Move to". The board
 * card carries the CSV and XLSX downloads, and "Follow-ups due"
 * (hunter-followups.js) sits after the inboxes.
 *
 * Corrections (R14): after a board move, a message slot above the columns
 * says what moved and, while the server offers `undo`, carries an Undo button
 * (`POST /hunter/applications/{id}/undo`). The slot is one node kept across
 * reloads; any other load empties it.
 *
 * Filters (spec 2026-10-29): hunter-filters.js's bar sits under the toolbar
 * and narrows both views in memory. Like the view, the filters live in this
 * module only. A change repaints the results under the bar, never the bar,
 * and while a filter is on every count is the filtered items'.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, dataTable, failureCard, icon, pager, skeleton } from "../admin-ui.js";
import {
  busy,
  button,
  confirmFirst,
  enrichJobs,
  humanize,
  isDenied,
  message,
  send,
  showMessage,
} from "./hunter-api.js";
import { createReview } from "./hunter-review.js";
import { exportRow, renderKanban, resetColumnOffsets } from "./hunter-board.js";
import {
  ATTENTION_STATUSES,
  emptyFilters,
  filterBar,
  filterItems,
  hostOf,
  isFiltering,
  visibleCounts,
  visibleItems,
} from "./hunter-filters.js";
import { createFollowups } from "./hunter-followups.js";
import { fitBadge } from "./hunter-ui.js";
import {
  blockReasonLabel,
  employerLabel,
  mailProviderLabel,
  provenanceLabel,
  statusGroup,
  statusLabel,
  statusNextStep,
  statusTone,
} from "./hunter-labels.js";

/* Board order inside each group: work first, then what is out with
   employers, then the ends. Any status the server adds later goes last. */
export const STATUS_ORDER = [
  "needs_input",
  "ready_for_review",
  "awaiting_submission",
  "awaiting_verification",
  "submit_uncertain",
  "scheduled",
  "submitting",
  "discovered",
  "queued",
  "tailoring",
  "submitted",
  "responded",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
  "skipped",
  "failed",
  "filtered_out",
];

/* "Your next steps", most urgent first. */
const NEXT_STEP_ORDER = ["submit_uncertain", "needs_input", "ready_for_review", "awaiting_submission", "queued"];

/* The status board's two views. */
const VIEWS = [
  { id: "list", label: "List", iconName: "table-list" },
  { id: "board", label: "Board", iconName: "layer-group" },
];

export const BOARD_GROUPS = [
  { id: "progress", title: "In progress" },
  { id: "employer", title: "With employer" },
  { id: "closed", title: "Closed" },
];

/* `SetupOut.profile_missing`, in words. */
const PROFILE_FIELDS = {
  legal_first_name: "legal first name",
  legal_last_name: "legal last name",
  contact_email: "contact email",
  phone_e164: "phone",
  country: "country",
  regions: "regions",
};

/* Marking these confirms first. Applied is final but harmless, so it is not
   styled as destructive. */
const CONFIRM_ON = {
  submitted: () => ({
    title: "Mark as applied?",
    body: "This records the application as sent and keeps its resume as the record.",
    confirmLabel: "Mark as applied",
    destructive: false,
  }),
  rejected: (name) => ({
    title: `Mark ${name} as rejected?`,
    body: "This closes the application. It stays on the board under Closed.",
    confirmLabel: "Mark as rejected",
  }),
  withdrawn: (name) => ({
    title: `Mark ${name} as withdrawn?`,
    body: "This closes the application. It stays on the board under Closed.",
    confirmLabel: "Mark as withdrawn",
  }),
};

/** "Title · Company", else "Job at {host}" (from `apply_url`), else the
 *  company. Never the raw `target`. */
export function jobName(item) {
  const title = (item?.title || "").trim();
  const company = (item?.company || "").trim();
  if (title) return company ? `${title} · ${company}` : title;
  const host = hostOf(item?.apply_url);
  if (host) return `Job at ${host}`;
  return company ? `Job at ${company}` : "Untitled job";
}

/** The tile's age, "3d", from `status_changed_at` (else `submitted_at`). */
export function ageOf(item, now = Date.now()) {
  const stamp = item?.status_changed_at || item?.submitted_at;
  const time = stamp ? Date.parse(stamp) : NaN;
  if (Number.isNaN(time)) return null;
  const hours = Math.max(0, Math.floor((now - time) / 3_600_000));
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return { short: `${days}d`, long: `${days} ${days === 1 ? "day" : "days"} in this status`, iso: stamp };
  }
  return hours >= 1
    ? { short: `${hours}h`, long: `${hours} ${hours === 1 ? "hour" : "hours"} in this status`, iso: stamp }
    : { short: "now", long: "Changed just now", iso: stamp };
}

/** Items grouped by status, in board order; unknown statuses go last. A
 *  status with no items on this page still shows when the server counts it. */
export function groupByStatus(items, counts = {}) {
  const groups = new Map();
  for (const status of STATUS_ORDER) groups.set(status, []);
  for (const item of items) {
    if (!groups.has(item.status)) groups.set(item.status, []);
    groups.get(item.status).push(item);
  }
  for (const status of Object.keys(counts)) if (!groups.has(status)) groups.set(status, []);
  return [...groups.entries()]
    .filter(([status, list]) => list.length || counts[status])
    .map(([status, list]) => ({ status, items: list, count: counts[status] ?? list.length }));
}

/** The suggestions still waiting for a yes or no. */
function pendingOf(data) {
  return (data?.items || []).filter((item) => !item.status || item.status === "pending");
}

const kpiCleanups = new WeakMap();

const KPI_QUICK_FILTERS = {
  active: { key: "status", value: "group:progress", off: "" },
  attention: { key: "attention", value: true, off: false },
  interviews: { key: "status", value: "group:employer", off: "" },
};

/** `ctx`: { announce, onDenied, share, openTab, openApplication, setTabBadge, kpiSlot } */
export function createPipeline(root, ctx = {}) {
  let seq = 0;
  const kpiHost = ctx?.kpiSlot || root.querySelector("#hunter-kpi-bar");
  const intakeHost = el("div", "hunter-intake-host");
  const reviewHost = el("div", "hunter-review");
  reviewHost.hidden = true;
  const setupHost = el("div", "hunter-setup-host");
  const inboxHost = el("div", "hunter-inboxes");
  const boardHost = el("div", "hunter-board-host");
  const followupsHost = el("div", "hunter-followups-host");
  let built = false;
  let buildController = null;
  let view = "list";
  let filters = emptyFilters();
  let moreOpen = false;
  let lastData = null;
  let activeBoardBar = null;
  let activeBoardResults = null;
  let suggestionNotice = null;
  const NEXT_STEPS_LIMIT = 10;
  const BOARD_LIST_LIMIT = 10;
  let nextStepsOffset = 0;
  let openOffset = 0;
  let closedOffset = 0;
  const selectedIds = new Set();

  const review = createReview(reviewHost, {
    announce: ctx.announce,
    onDenied: ctx.onDenied,
    onChanged: () => load(),
  });
  /* "Needs attention" = waiting applications + pending suggestions + due
     follow-ups (R12). The first two come from Home's load; the follow-ups
     card reports its own count, also after a Mark as sent or Dismiss. */
  let attentionBase = null;
  let followupsDue = 0;
  function paintAttention() {
    if (attentionBase === null) return;
    const total = attentionBase + followupsDue;
    ctx.setTabBadge?.("pipeline", total);
    const kpiAttention = document.getElementById("kpi-attention");
    if (kpiAttention) kpiAttention.textContent = String(total);
  }
  const followups = createFollowups(followupsHost, {
    announce: ctx.announce,
    onDenied: ctx.onDenied,
    onDue: (count) => {
      followupsDue = Number(count) || 0;
      paintAttention();
    },
  });

  /* R14: the board's message slot. One node, re-attached by every
     renderBoard, so it is the same live region before and after a reload;
     load() empties it, and a move or an undo fills it once the board is back. */
  const undoSlot = el("div", "hunter-msg-slot");
  undoSlot.setAttribute("role", "status");

  /** A note for the slot. The slot is the live region, so an error here does
   *  not alert as well. */
  function slotNote(text, tone) {
    const note = message(text, tone);
    note.removeAttribute("role");
    return note;
  }

  let activeIndex = -1;

  function handleKeydown(event) {
    if (root.hidden) return;
    if (reviewHost && !reviewHost.hidden) return;
    const tag = (event.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || event.target?.isContentEditable) return;
    // A filter's combobox or its open menu takes letters as its own.
    if (event.target?.closest?.('[role="combobox"], [role="listbox"]')) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key !== "j" && event.key !== "J" && event.key !== "k" && event.key !== "K") return;

    const cards = [...root.querySelectorAll(".hunter-tile-btn, .hunter-app-open, .hunter-next-step button")];
    if (!cards.length) return;

    if (event.key === "j" || event.key === "J") {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % cards.length;
      cards[activeIndex]?.focus();
      cards[activeIndex]?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    } else {
      event.preventDefault();
      activeIndex = (activeIndex - 1 + cards.length) % cards.length;
      cards[activeIndex]?.focus();
      cards[activeIndex]?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
  }

  function syncKpiButtons() {
    const bar = kpiHost || document.getElementById("hunter-kpi-bar");
    if (!bar) return;
    for (const btn of bar.querySelectorAll(".hunter-kpi-tile[data-metric]")) {
      const spec = KPI_QUICK_FILTERS[btn.dataset.metric];
      const on = Boolean(spec && filters[spec.key] === spec.value);
      btn.setAttribute("aria-pressed", String(on));
      btn.classList.toggle("is-active", on);
    }
  }

  function syncFilterBarControls(barNode) {
    if (!barNode) return;
    const statusWrap = barNode.querySelector('select[name="status"]')?.closest(".hunter-select-wrap");
    if (statusWrap && statusWrap.value !== filters.status) {
      statusWrap.value = filters.status;
    }
    const attentionChip = barNode.querySelector('.hunter-chip[data-filter="attention"]');
    if (attentionChip) {
      const on = Boolean(filters.attention);
      attentionChip.setAttribute("aria-pressed", String(on));
      attentionChip.classList.toggle("is-active", on);
    }
  }

  function handleKpiClick(event) {
    const btn = event.target.closest(".hunter-kpi-tile[data-metric]");
    if (!btn || !kpiHost?.contains(btn) || !lastData) return;
    const spec = KPI_QUICK_FILTERS[btn.dataset.metric];
    if (!spec) return;
    const nextVal = filters[spec.key] === spec.value ? spec.off : spec.value;
    filters = { ...filters, [spec.key]: nextVal };
    resetPages();

    const items = lastData.items || [];
    const statusSelect = activeBoardBar?.node?.querySelector('select[name="status"]');
    const hasStatusChoice =
      !filters.status || Boolean(statusSelect && [...statusSelect.options].some((opt) => opt.value === filters.status));

    if (activeBoardBar && activeBoardResults?.isConnected && hasStatusChoice && items.length) {
      syncFilterBarControls(activeBoardBar.node);
      paintResults(activeBoardResults, lastData, activeBoardBar);
    } else {
      boardHost.replaceChildren(renderBoard(lastData));
    }
  }

  function build() {
    if (built) return;
    built = true;
    buildController?.abort();
    buildController = new AbortController();
    ctx.share?.renderIntake(intakeHost);
    root.addEventListener("keydown", handleKeydown, { signal: buildController.signal });
    if (kpiHost) {
      kpiCleanups.get(kpiHost)?.abort();
      const kpiController = new AbortController();
      kpiCleanups.set(kpiHost, kpiController);
      kpiHost.addEventListener("click", handleKpiClick, { signal: kpiController.signal });
      root.replaceChildren(kpiHost, intakeHost, reviewHost, setupHost, inboxHost, followupsHost, boardHost);
    } else {
      root.replaceChildren(intakeHost, reviewHost, setupHost, inboxHost, followupsHost, boardHost);
    }
    syncKpiButtons();
  }

  function openReview(id) {
    review.open(id);
  }

  function openTab(tabId) {
    (ctx.openTab || ctx.selectTab)?.(tabId);
  }

  function focusAddJob() {
    const field = intakeHost.querySelector('input[name="url"]');
    if (!field) return;
    field.scrollIntoView?.({ block: "center" });
    field.focus();
  }

  // --- Get set up ---------------------------------------------------------------

  function setupItems(s) {
    const core = s.core_answers || {};
    const answered = Number(core.answered || 0);
    const total = Number(core.total || 0);
    const missing = (s.profile_missing || []).map((key) => PROFILE_FIELDS[key] || humanize(key));
    let resumeText = "Upload your resume.";
    if (s.active_resume) resumeText = `Default: ${s.active_resume.name || "your resume"}`;
    else if (Number(s.resumes || 0) > 0) resumeText = "Choose a default resume.";
    const mail = s.mail || {};
    return [
      {
        key: "resume",
        title: "Resume",
        detail: resumeText,
        done: Boolean(s.active_resume),
        action: "Open Resumes",
        run: () => openTab("resumes"),
      },
      {
        key: "profile",
        title: "Profile basics",
        detail: s.profile_ready
          ? "Your name and contact details are in."
          : `Missing: ${missing.join(", ") || "your details"}.`,
        done: Boolean(s.profile_ready),
        action: "Open Profile",
        run: () => openTab("profile"),
      },
      {
        key: "answers",
        title: "Key answers",
        detail: `${answered} of ${total} answered`,
        done: answered >= total,
        action: "Open Answers",
        run: () => openTab("answers"),
      },
      {
        key: "mail",
        title: "Email (optional)",
        detail: mail.connected
          ? `Connected${mail.provider ? ` through ${mailProviderLabel(mail.provider)}` : ""}.`
          : "Connect a mailbox so Hunter can spot employer replies.",
        done: Boolean(mail.connected),
        action: "Open Email",
        run: () => openTab("mail"),
      },
      {
        key: "job",
        title: "First job",
        detail: Number(s.applications || 0) > 0 ? "Your first job is on the board." : "Paste a job link in Add a job.",
        done: Number(s.applications || 0) > 0,
        action: "Add a job",
        run: focusAddJob,
      },
    ];
  }

  function renderSetup(s) {
    const items = setupItems(s);
    const doneCount = items.filter((item) => item.done).length;
    const { node, body } = card({
      title: "Get set up",
      iconName: "circle-check",
      meta: `${doneCount} of ${items.length} done`,
      className: "hunter-setup-checklist",
    });
    node.id = "hunter-setup";
    const list = el("ul", "hunter-setup-items");
    for (const item of items) {
      const row = el("li", `hunter-setup-item${item.done ? " is-done" : ""}`);
      row.dataset.item = item.key;
      const text = el("div", "hunter-setup-item-text");
      const head = el("div", "hunter-list-head");
      head.append(
        el("span", "hunter-list-title", item.title),
        item.done ? badge("Done", "ok", "circle-check") : badge("To do", "muted", "circle"),
      );
      text.append(head, el("span", "hunter-hint", item.detail));
      const go = button(item.action, { iconName: "chevron-right" });
      go.addEventListener("click", item.run);
      row.append(text, go);
      list.appendChild(row);
    }
    const progress = el("div", "hunter-setup-progress-bar");
    const fill = el("div", "hunter-setup-progress-fill");
    fill.style.width = `${Math.round((doneCount / items.length) * 100)}%`;
    progress.appendChild(fill);
    body.append(progress, list);
    return node;
  }

  // --- Your next steps --------------------------------------------------------------

  function renderNextSteps(items) {
    const waiting = items
      .filter((item) => NEXT_STEP_ORDER.includes(item.status))
      .sort((a, b) => NEXT_STEP_ORDER.indexOf(a.status) - NEXT_STEP_ORDER.indexOf(b.status));
    const { node, body } = card({ title: "Your next steps", iconName: "hand-pointer", meta: String(waiting.length) });
    node.id = "hunter-needs-input";
    if (!waiting.length) {
      body.appendChild(el("p", "hunter-hint", "Nothing needs you right now."));
      return node;
    }
    const counts = {};
    for (const item of waiting) counts[item.status] = (counts[item.status] || 0) + 1;
    const triage = el("div", "hunter-triage-summary");
    if (counts.submit_uncertain) {
      triage.appendChild(badge(`${counts.submit_uncertain} Uncertain submit`, "danger", "triangle-exclamation"));
    }
    if (counts.ready_for_review) {
      triage.appendChild(badge(`${counts.ready_for_review} For review`, "ok", "check"));
    }
    if (counts.needs_input) {
      triage.appendChild(badge(`${counts.needs_input} Needs input`, "warn", "pen"));
      const enrichSlot = el("span", "hunter-enrich-slot");
      const enrichBtn = button("Auto-fill details", {
        iconName: "rotate-right",
        variant: "quiet",
        label: "Auto-fill job titles and descriptions from LinkedIn",
      });
      enrichBtn.id = "hunter-enrich-all-btn";
      enrichBtn.classList.add("hunter-enrich-btn");
      enrichBtn.addEventListener("click", async () => {
        enrichBtn.disabled = true;
        const textSpan = enrichBtn.querySelector("span:last-child");
        const origText = textSpan ? textSpan.textContent : "Auto-fill details";
        if (textSpan) textSpan.textContent = "Auto-filling...";
        enrichBtn.classList.add("is-busy");
        enrichSlot.replaceChildren();
        try {
          const res = await enrichJobs();
          if (res.ok && res.data) {
            if (res.data.throttled) {
              showMessage(enrichSlot, res.data.message || "LinkedIn is throttling — try again later.", "warn");
            }
            await load();
          } else {
            showMessage(enrichSlot, res.message || "Auto-fill failed.", "error");
          }
        } catch {
          showMessage(enrichSlot, "Auto-fill failed.", "error");
        } finally {
          enrichBtn.disabled = false;
          enrichBtn.classList.remove("is-busy");
          if (textSpan) textSpan.textContent = origText;
        }
      });
      triage.append(enrichBtn, enrichSlot);
    }
    if (triage.children.length) body.appendChild(triage);
    if (nextStepsOffset >= waiting.length) {
      nextStepsOffset = Math.max(0, Math.floor((waiting.length - 1) / NEXT_STEPS_LIMIT) * NEXT_STEPS_LIMIT);
    }
    const pagedWaiting = waiting.slice(nextStepsOffset, nextStepsOffset + NEXT_STEPS_LIMIT);
    const list = el("ul", "hunter-list");
    for (const item of pagedWaiting) {
      const name = jobName(item);
      const row = el("li", "hunter-list-item hunter-next-step");
      row.dataset.status = item.status;
      const text = el("div", "hunter-list-text");
      const head = el("div", "hunter-list-head");
      head.append(el("span", "hunter-list-title", name), badge(statusLabel(item.status), statusTone(item.status)));
      const action =
        item.status === "needs_input" && item.block_reason
          ? blockReasonLabel(item.block_reason)
          : statusNextStep(item.status);
      text.append(head, el("span", "hunter-hint", action));
      const open = button("Open", { iconName: "chevron-right", label: `Open ${name}` });
      open.dataset.applicationId = item.id;
      open.addEventListener("click", () => openReview(item.id));
      row.append(text, open);
      list.appendChild(row);
    }
    body.appendChild(list);

    if (waiting.length > NEXT_STEPS_LIMIT) {
      body.appendChild(
        pager({
          offset: nextStepsOffset,
          limit: NEXT_STEPS_LIMIT,
          total: waiting.length,
          noun: "next steps",
          onChange: (next) => {
            nextStepsOffset = next;
            node.replaceWith(renderNextSteps(items));
          },
        }),
      );
    }

    return node;
  }

  /** Both inbox cards, or one line when neither has anything (R18). A failed
   *  suggestions request keeps the cards, so its error still shows. */
  function renderInbox(items, suggestions) {
    const waiting = items.some((item) => NEXT_STEP_ORDER.includes(item.status));
    const pending = suggestions.ok ? pendingOf(suggestions.data) : [];
    if (!waiting && suggestions.ok && !pending.length && !suggestionNotice) {
      const line = el("p", "hunter-caught-up");
      line.id = "hunter-caught-up";
      line.append(icon("circle-check"), el("span", "", "You're all caught up."));
      return [line];
    }
    return [renderNextSteps(items), renderSuggestions(suggestions)];
  }

  // --- Suggestions --------------------------------------------------------------------

  async function decide(suggestion, verdict, trigger, slot) {
    const name = suggestion.title || suggestion.company || "this application";
    if (verdict === "approve") {
      const ask = CONFIRM_ON[suggestion.to_state];
      if (ask && !(await confirmFirst(ask(name)))) return;
    }
    const url =
      verdict === "approve"
        ? `${API_BASE}/hunter/suggestions/${suggestion.id}/approve`
        : `${API_BASE}/hunter/suggestions/${suggestion.id}/decline`;
    const result = await busy(trigger, () => send(url, { method: "POST" }));
    if (isDenied(result)) {
      ctx.onDenied?.();
      return;
    }
    if (!result.ok) {
      if (result.status === 409 && result.code === "suggestion_decided") {
        suggestionNotice = result.message;
        await load();
        return;
      }
      showMessage(slot, result.message, "error");
      return;
    }
    ctx.announce?.(
      verdict === "approve" ? `Marked ${name} as ${statusLabel(suggestion.to_state)}.` : "Suggestion dismissed.",
      "ok",
    );
    await load();
  }

  function renderSuggestions(result) {
    const { node, body } = card({ title: "Suggestions from mail", iconName: "envelope" });
    node.id = "hunter-suggestions";
    if (suggestionNotice) {
      const slot = el("div", "hunter-msg-slot");
      showMessage(slot, suggestionNotice, "error");
      body.appendChild(slot);
      suggestionNotice = null;
    }
    if (!result.ok) {
      const slot = el("div", "hunter-msg-slot");
      showMessage(slot, result.message, "error");
      body.appendChild(slot);
      return node;
    }
    const pending = pendingOf(result.data);
    node.querySelector(".admin-card-head").appendChild(el("span", "admin-card-meta", String(pending.length)));
    if (!pending.length) {
      body.appendChild(el("p", "hunter-hint", "No suggestions to review."));
      return node;
    }
    const list = el("ul", "hunter-list");
    for (const suggestion of pending) {
      const name = suggestion.title || suggestion.company || "An application";
      const to = statusLabel(suggestion.to_state);
      const row = el("li", "hunter-list-item");
      const text = el("div", "hunter-list-text");
      // The card says these come from mail; any other source is named.
      const via = suggestion.source && suggestion.source !== "mail" ? ` · from ${humanize(suggestion.source)}` : "";
      const sure =
        suggestion.confidence !== null && suggestion.confidence !== undefined
          ? ` · ${Math.round(Number(suggestion.confidence) * 100)}% sure`
          : "";
      const from = suggestion.from_state ? `${statusLabel(suggestion.from_state)} → ` : "";
      text.append(el("span", "hunter-list-title", name), el("span", "hunter-hint", `${from}${to}${via}${sure}`));
      const slot = el("div", "hunter-msg-slot");
      const actions = el("div", "hunter-action-row");
      const yes = button(`Mark as ${to}`, { variant: "primary", iconName: "check", label: `Mark ${name} as ${to}` });
      yes.addEventListener("click", () => decide(suggestion, "approve", yes, slot));
      const no = button("Dismiss", { iconName: "times", label: `Dismiss suggestion for ${name}` });
      no.addEventListener("click", () => decide(suggestion, "decline", no, slot));
      actions.append(yes, no);
      row.append(text, actions, slot);
      list.appendChild(row);
    }
    body.appendChild(list);
    return node;
  }

  // --- Board ------------------------------------------------------------------------------

  /** One table row's cells: the Role cell is the button that opens the
   *  review, and keeps `data-application-id` for `moved()`. */
  function applicationCell(item, column) {
    if (column.key === "select") {
      const skippable = Array.isArray(item.allowed_moves) && item.allowed_moves.includes("skipped");
      if (!skippable) return "";
      const input = el("input", "hunter-app-select");
      input.type = "checkbox";
      input.dataset.id = item.id;
      const title = (item.title || "").trim() || jobName({ ...item, company: null });
      input.setAttribute("aria-label", `Select ${title}`);
      input.checked = selectedIds.has(item.id);
      input.addEventListener("change", () => {
        if (input.checked) {
          selectedIds.add(item.id);
        } else {
          selectedIds.delete(item.id);
        }
        updateSelectionUI();
      });
      return input;
    }
    if (column.key === "role") {
      const open = el("button", "hunter-app-open");
      open.type = "button";
      open.dataset.applicationId = item.id;
      open.textContent = (item.title || "").trim() || jobName({ ...item, company: null });
      open.addEventListener("click", () => openReview(item.id));
      return open;
    }
    if (column.key === "company") return (item.company || "").trim() || "—";
    if (column.key === "source") {
      const provenance = provenanceLabel(item);
      const employer = employerLabel(item);
      if (!employer) return provenance || "—";
      // The employer match's move, on its own line after the source.
      const wrap = el("span", "hunter-source-cell");
      if (provenance) wrap.appendChild(el("span", "", provenance));
      wrap.appendChild(el("span", "hunter-tile-meta hunter-tile-employer", employer));
      return wrap;
    }
    if (column.key === "status") {
      const wrap = el("span", "hunter-tile-tags");
      wrap.appendChild(badge(statusLabel(item.status), statusTone(item.status)));
      if (item.ghosted) wrap.appendChild(badge("No reply", "muted"));
      return wrap;
    }
    if (column.key === "age") {
      const age = ageOf(item);
      if (!age) return "—";
      const when = el("time", "hunter-tile-age");
      when.dateTime = age.iso;
      const short = el("span", "", age.short);
      short.setAttribute("aria-hidden", "true");
      when.append(short, el("span", "sr-only", age.long));
      return when;
    }
    if (column.key === "action") return quickButton(item) || "";
    return fitBadge(item.fit_score) || "—";
  }

  const TABLE_COLUMNS = [
    { key: "select", label: "Select", className: "hunter-cell-select" },
    { key: "role", label: "Role", className: "hunter-app-role" },
    { key: "company", label: "Company" },
    { key: "source", label: "Source" },
    { key: "status", label: "Status" },
    { key: "age", label: "Age" },
    { key: "fit", label: "Fit" },
    { key: "action", label: "Action", className: "admin-cell-action" },
  ];

  // --- Quick Skip / Reopen (spec 2026-10-29-hunter-quick-skip) ---------------

  /** A row's or card's one-click Skip, or Reopen on a skipped job, when the
   *  server's `allowed_moves` permits it; else null. */
  function quickButton(item) {
    const to = item.status === "skipped" ? "queued" : "skipped";
    if (!(Array.isArray(item.allowed_moves) && item.allowed_moves.includes(to))) return null;
    const title = (item.title || "").trim() || jobName({ ...item, title: null, company: null });
    const btn =
      to === "skipped"
        ? button("Skip", { iconName: "times", label: `Skip ${title}` })
        : button("Reopen", { iconName: "rotate-right", label: `Reopen ${title}` });
    btn.classList.add("hunter-quick");
    btn.dataset.quickId = item.id;
    btn.addEventListener("click", () => quickMove(item, to, title, btn));
    return btn;
  }

  /** Where focus goes once `trigger`'s job has moved: the next quick button
   *  in its List group or Board column, else the previous, as a selector the
   *  reloaded board answers; null when it was the only one. */
  function nextQuickTarget(trigger) {
    const scope = trigger.closest("[data-column], [data-group]");
    if (!scope) return null;
    const peers = [...scope.querySelectorAll("[data-quick-id]")];
    const at = peers.indexOf(trigger);
    const next = peers[at + 1] || peers[at - 1];
    if (!next) return null;
    const key = scope.dataset.column
      ? `[data-column="${scope.dataset.column}"]`
      : `[data-group="${scope.dataset.group}"]`;
    return `${key} [data-quick-id="${next.dataset.quickId}"]`;
  }

  /** No confirm: the answer offers Undo for ten minutes, in the slot. */
  async function quickMove(item, to, title, trigger) {
    const after = nextQuickTarget(trigger);
    const result = await busy(trigger, () =>
      send(`${API_BASE}/hunter/applications/${item.id}/move`, { method: "POST", json: { to, version: item.version } }),
    );
    if (isDenied(result)) {
      ctx.onDenied?.();
      return;
    }
    if (!result.ok) {
      if (result.status === 409) {
        // The job changed elsewhere: show it as it is now, then say why.
        await load();
        undoSlot.replaceChildren(slotNote(result.message, "error"));
        focusCard(item.id);
        return;
      }
      undoSlot.replaceChildren(slotNote(result.message, "error"));
      trigger.focus();
      return;
    }
    const text = to === "skipped" ? `Skipped ${title}.` : `Reopened ${title} as ${statusLabel(to)}.`;
    await moved(text, item.id, result.data, after);
  }

  async function bulkSkip(trigger) {
    if (!selectedIds.size) return;
    const ids = Array.from(selectedIds);
    const result = await busy(trigger, () =>
      send(`${API_BASE}/hunter/applications/bulk-skip`, {
        method: "POST",
        json: { application_ids: ids },
      }),
    );
    if (isDenied(result)) {
      ctx.onDenied?.();
      return;
    }
    if (!result.ok) {
      undoSlot.replaceChildren(slotNote(result.message, "error"));
      return;
    }
    selectedIds.clear();
    const count = result.data?.count ?? ids.length;
    await load();
    const text = `Skipped ${count} ${count === 1 ? "job" : "jobs"}.`;
    ctx.announce?.(text, "ok");
    undoSlot.replaceChildren(slotNote(text, "ok"));
  }

  function updateSelectionUI() {
    const main = boardHost.querySelector('.hunter-board-group[data-group="open"]');
    if (!main) return;
    const table = main.querySelector(".hunter-app-table");
    if (!table) return;

    const rowCheckboxes = [...table.querySelectorAll(".hunter-app-select")];
    rowCheckboxes.forEach((cb) => {
      cb.checked = selectedIds.has(cb.dataset.id);
    });

    const selectAll = table.querySelector(".hunter-select-all");
    if (selectAll) {
      const total = rowCheckboxes.length;
      const checkedCount = rowCheckboxes.filter((cb) => cb.checked).length;
      if (total === 0 || checkedCount === 0) {
        selectAll.checked = false;
        selectAll.indeterminate = false;
      } else if (checkedCount === total) {
        selectAll.checked = true;
        selectAll.indeterminate = false;
      } else {
        selectAll.checked = false;
        selectAll.indeterminate = true;
      }
    }

    let bar = main.querySelector(".hunter-selection-bar");
    if (selectedIds.size > 0) {
      if (!bar) {
        bar = el("div", "hunter-selection-bar");
        const countSpan = el("span", "hunter-selection-count");
        const skipBtn = button("Skip selected", { variant: "primary", iconName: "times" });
        skipBtn.classList.add("hunter-bulk-skip");
        skipBtn.addEventListener("click", () => bulkSkip(skipBtn));
        const clearBtn = button("Deselect all", { variant: "quiet" });
        clearBtn.classList.add("hunter-bulk-clear");
        clearBtn.addEventListener("click", () => {
          selectedIds.clear();
          updateSelectionUI();
        });
        bar.append(countSpan, skipBtn, clearBtn);
        main.insertBefore(bar, table.closest(".admin-table-wrap") || table);
      }
      const countSpan = bar.querySelector(".hunter-selection-count");
      if (countSpan) {
        countSpan.textContent = `${selectedIds.size} selected`;
      }
    } else if (bar) {
      bar.remove();
    }
  }

  function applicationTable(caption, items) {
    const wrap = dataTable({
      caption,
      columns: TABLE_COLUMNS,
      rows: items,
      cell: applicationCell,
      rowKey: (item) => String(item.id),
    });
    const table = wrap.querySelector("table");
    table.classList.add("hunter-app-table");
    const selectTh = table.querySelector("thead th");
    if (selectTh && TABLE_COLUMNS[0]?.key === "select") {
      selectTh.classList.add("hunter-cell-select");
      const selectAll = el("input", "hunter-select-all");
      selectAll.type = "checkbox";
      selectAll.setAttribute("aria-label", "Select all applications");
      const label = el("span", "sr-only", "Select");
      selectAll.addEventListener("change", () => {
        const checked = selectAll.checked;
        const rowCheckboxes = [...table.querySelectorAll(".hunter-app-select")];
        rowCheckboxes.forEach((cb) => {
          cb.checked = checked;
          if (checked) {
            selectedIds.add(cb.dataset.id);
          } else {
            selectedIds.delete(cb.dataset.id);
          }
        });
        selectAll.indeterminate = false;
        updateSelectionUI();
      });
      selectTh.replaceChildren(selectAll, label);
    }
    return wrap;
  }

  function viewToggle() {
    const group = el("div", "hunter-view-toggle");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Show the jobs as");
    for (const option of VIEWS) {
      const btn = button(option.label, {
        iconName: option.iconName,
        variant: option.id === view ? "primary" : "quiet",
      });
      btn.dataset.view = option.id;
      btn.setAttribute("aria-pressed", String(option.id === view));
      btn.addEventListener("click", () => {
        if (view === option.id || !lastData) return;
        view = option.id;
        boardHost.replaceChildren(renderBoard(lastData));
        boardHost.querySelector(`[data-view="${option.id}"]`)?.focus();
      });
      group.appendChild(btn);
    }
    return group;
  }

  function focusCard(id) {
    const target = boardHost.querySelector(`button[data-application-id="${id}"]`);
    if (target) target.focus();
    else {
      const heading = boardHost.querySelector(".admin-card-title");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
  }

  /** "Moved {title} to {status}." in the slot, with Undo when `detail` (the
   *  move's answer) offers it; otherwise said through the live region. Focus
   *  goes to `focusTo` (a selector) when the reloaded board has it, else to
   *  the job's own card. */
  async function moved(text, id, detail = null, focusTo = null) {
    const application = detail?.application;
    const undoable = Array.isArray(detail?.allowed_actions) && detail.allowed_actions.includes("undo") && application;
    if (!undoable) ctx.announce?.(text, "ok");
    const loaded = await load();
    if (undoable && loaded) {
      const title = (application.title || "").trim() || jobName({ ...application, title: null, company: null });
      const undo = button("Undo", { iconName: "rotate-left", label: `Undo: move ${title} back` });
      undo.addEventListener("click", () => undoMove(id, application.version ?? null, undo));
      const row = el("div", "hunter-action-row");
      row.append(slotNote(text, "ok"), undo);
      undoSlot.replaceChildren(row);
    } else if (undoable) {
      ctx.announce?.(text, "ok");
    }
    const next = focusTo ? boardHost.querySelector(focusTo) : null;
    if (next) next.focus();
    else focusCard(id);
  }

  async function undoMove(id, version, trigger) {
    const result = await busy(trigger, () =>
      send(`${API_BASE}/hunter/applications/${id}/undo`, { method: "POST", json: { version } }),
    );
    if (isDenied(result)) {
      ctx.onDenied?.();
      return;
    }
    if (result.ok) {
      ctx.announce?.("Move undone.", "ok");
      await load();
      focusCard(id);
      return;
    }
    if (result.status === 409) {
      // Too late, or the card changed: reload, then say why where Undo was.
      await load();
      undoSlot.replaceChildren(slotNote(result.message, "error"));
      focusCard(id);
      return;
    }
    // A network or server failure keeps Undo, to try again.
    const row = el("div", "hunter-action-row");
    row.append(slotNote(result.message, "error"), trigger);
    undoSlot.replaceChildren(row);
    trigger.focus();
  }

  /** The sum of the server's `counts`, else the items on the page. */
  function trackedOf(data) {
    return (
      Object.values(data.counts || {}).reduce((sum, value) => sum + Number(value || 0), 0) || (data.items || []).length
    );
  }

  function resetPages() {
    openOffset = 0;
    closedOffset = 0;
    activeIndex = -1;
    resetColumnOffsets();
  }

  function renderBoard(data) {
    const items = data.items || [];
    const { node, body } = card({ title: "Status board", iconName: "table-list", meta: `${trackedOf(data)} tracked` });
    node.id = "hunter-board";
    node.dataset.layout = view;
    const tools = el("div", "hunter-board-tools");
    tools.append(
      viewToggle(),
      exportRow({ onDenied: ctx.onDenied }),
      el("span", "hunter-kbd-hint", "j / k: move · Enter: open"),
    );
    body.appendChild(tools);
    const results = el("div", "hunter-board-results");
    // No jobs and no filter: nothing to filter, so no bar.
    let bar = null;
    if (items.length || isFiltering(filters)) {
      bar = filterBar({
        items,
        filters,
        statusOrder: STATUS_ORDER,
        moreOpen,
        onChange: (patch) => {
          // Ignore a change that leaves the filters as they are.
          if (Object.entries(patch).every(([key, value]) => filters[key] === value)) return;
          filters = { ...filters, ...patch };
          resetPages();
          paintResults(results, data, bar);
        },
        onClear: () => {
          filters = emptyFilters();
          resetPages();
          boardHost.replaceChildren(renderBoard(data));
          const search = boardHost.querySelector('.hunter-board-filters input[name="q"]');
          if (search) search.focus();
          else focusCard(null);
          ctx.announce?.("Filters cleared.");
        },
        onMore: (open) => {
          moreOpen = open;
        },
      });
      body.appendChild(bar.node);
    }
    activeBoardBar = bar;
    activeBoardResults = results;
    body.append(undoSlot, results);
    paintResults(results, data, bar);
    return node;
  }

  /** The tables or columns under the bar: `data` narrowed by the filters.
   *  While a filter is on, every count is the filtered items', not the
   *  server's `counts`, which cover every application. */
  function paintResults(host, data, bar) {
    syncKpiButtons();
    const all = data.items || [];
    const filtering = isFiltering(filters);
    // Skipped jobs stay off the board until asked for, counts included.
    const shown = visibleItems(all, filters);
    const items = filtering ? filterItems(shown, filters) : shown;
    const counts = filtering ? {} : visibleCounts(data.counts, filters);
    bar?.update(filters, { shown: items.length, loaded: all.length, total: trackedOf(data) });
    const wasClosedOpen = Boolean(host.querySelector("details.hunter-closed")?.open);
    host.replaceChildren();
    const columns = groupByStatus(items, counts);
    if (!columns.length) {
      let text = "No jobs yet. Add a job link above.";
      if (filtering) text = "No jobs match these filters.";
      else if (all.length && !shown.length) text = "Only skipped jobs here. Choose Show skipped to see them.";
      host.appendChild(el("p", "hunter-hint", text));
      return;
    }
    if (view === "board") {
      host.appendChild(
        renderKanban(
          { ...data, items, counts },
          { name: jobName, age: ageOf, onOpen: openReview, onMoved: moved, onDenied: ctx.onDenied, quick: quickButton },
        ),
      );
      return;
    }
    // List: one full-width table of the open applications, in board order,
    // then Closed folded in a <details> (R16).
    const board = el("div", "hunter-board hunter-board--list");
    const rowsOf = (wanted) =>
      columns.filter((column) => wanted(statusGroup(column.status))).flatMap((column) => column.items);
    const open = rowsOf((group) => group !== "closed");
    const closedColumns = columns.filter((column) => statusGroup(column.status) === "closed");
    const main = el("section", "hunter-board-group");
    main.dataset.group = "open";
    if (open.length) {
      if (openOffset >= open.length) {
        openOffset = Math.max(0, Math.floor((open.length - 1) / BOARD_LIST_LIMIT) * BOARD_LIST_LIMIT);
      }
      const pagedOpen = open.slice(openOffset, openOffset + BOARD_LIST_LIMIT);
      main.appendChild(applicationTable("Applications", pagedOpen));
      if (open.length > BOARD_LIST_LIMIT) {
        main.appendChild(
          pager({
            offset: openOffset,
            limit: BOARD_LIST_LIMIT,
            total: open.length,
            noun: "applications",
            onChange: (next) => {
              openOffset = next;
              paintResults(host, data, bar);
            },
          }),
        );
      }
    } else {
      main.appendChild(el("p", "hunter-hint", "Nothing in progress."));
    }
    board.appendChild(main);
    if (closedColumns.length) {
      const count = closedColumns.reduce((sum, column) => sum + Number(column.count || 0), 0);
      const closed = el("details", "hunter-board-group hunter-details hunter-closed");
      closed.dataset.group = "closed";
      const summary = el("summary", "hunter-board-group-title");
      summary.append(
        icon("chevron-right", "hunter-chevron"),
        el("span", "", "Closed"),
        el("span", "hunter-count", String(count)),
      );
      const closedItems = rowsOf((group) => group === "closed");
      closed.appendChild(summary);
      if (closedItems.length) {
        if (closedOffset >= closedItems.length) {
          closedOffset = Math.max(0, Math.floor((closedItems.length - 1) / BOARD_LIST_LIMIT) * BOARD_LIST_LIMIT);
        }
        const pagedClosed = closedItems.slice(closedOffset, closedOffset + BOARD_LIST_LIMIT);
        closed.appendChild(applicationTable("Closed applications", pagedClosed));
        if (closedItems.length > BOARD_LIST_LIMIT) {
          closed.appendChild(
            pager({
              offset: closedOffset,
              limit: BOARD_LIST_LIMIT,
              total: closedItems.length,
              noun: "closed applications",
              onChange: (next) => {
                closedOffset = next;
                paintResults(host, data, bar);
              },
            }),
          );
        }
      } else {
        closed.appendChild(el("p", "hunter-hint", "None on this page."));
      }
      // A filter that leaves only closed jobs shows them, rather than a fold.
      closed.open = wasClosedOpen || (filtering && !open.length);
      board.appendChild(closed);
    }
    host.appendChild(board);
    updateSelectionUI();
  }

  // --- Load ---------------------------------------------------------------------------------

  async function load() {
    build();
    const mine = ++seq;
    undoSlot.replaceChildren();
    if (!boardHost.childNodes.length) boardHost.replaceChildren(skeleton(4));
    const [applications, suggestions, setup, due] = await Promise.all([
      send(`${API_BASE}/hunter/applications`),
      send(`${API_BASE}/hunter/suggestions`),
      send(`${API_BASE}/hunter/setup`),
      followups.load(),
    ]);
    if (mine !== seq) return false;
    if (isDenied(applications) || isDenied(suggestions) || isDenied(setup)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    // A failed /setup only hides the checklist: it is help, not the page.
    if (setup.ok && setup.data && setup.data.complete !== true) setupHost.replaceChildren(renderSetup(setup.data));
    else setupHost.replaceChildren();
    if (!applications.ok) {
      activeBoardBar = null;
      activeBoardResults = null;
      inboxHost.replaceChildren();
      boardHost.replaceChildren(failureCard("Status board", "table-list", () => load()));
      syncKpiButtons();
      return false;
    }
    inboxHost.replaceChildren(...renderInbox(applications.data.items || [], suggestions));
    lastData = applications.data;
    boardHost.replaceChildren(renderBoard(applications.data));

    const items = applications.data.items || [];
    const counts = applications.data.counts || {};
    const pendingSuggestions = suggestions.ok ? pendingOf(suggestions.data).length : 0;
    const attentionApps =
      Object.entries(counts).reduce(
        (sum, [st, cnt]) => (ATTENTION_STATUSES.has(st) ? sum + Number(cnt || 0) : sum),
        0,
      ) || items.filter((i) => ATTENTION_STATUSES.has(i.status)).length;
    // `due` is the follow-ups count, or false when that request failed.
    followupsDue = typeof due === "number" ? due : 0;
    attentionBase = attentionApps + pendingSuggestions;
    paintAttention();

    const kpiActive = document.getElementById("kpi-active");
    const kpiEmployer = document.getElementById("kpi-employer") || document.getElementById("kpi-interviews");

    const closedStatuses = new Set(["rejected", "withdrawn", "skipped", "failed", "filtered_out"]);
    const activeTotal =
      Object.entries(counts).reduce((sum, [st, cnt]) => (!closedStatuses.has(st) ? sum + Number(cnt || 0) : sum), 0) ||
      items.filter((i) => !closedStatuses.has(i.status)).length;
    const employerStatuses = new Set(["submitted", "responded", "interviewing", "offer"]);
    const employerTotal =
      Object.entries(counts).reduce((sum, [st, cnt]) => (employerStatuses.has(st) ? sum + Number(cnt || 0) : sum), 0) ||
      items.filter((i) => employerStatuses.has(i.status)).length;

    if (kpiActive) kpiActive.textContent = String(activeTotal);
    if (kpiEmployer) kpiEmployer.textContent = String(employerTotal);

    return true;
  }

  function clear() {
    seq += 1;
    buildController?.abort();
    buildController = null;
    kpiCleanups.get(kpiHost)?.abort();
    kpiCleanups.delete(kpiHost);
    activeBoardBar = null;
    activeBoardResults = null;
    activeIndex = -1;
    suggestionNotice = null;
    selectedIds.clear();
    nextStepsOffset = 0;
    openOffset = 0;
    closedOffset = 0;
    review.close();
    followups.clear();
    view = "list";
    filters = emptyFilters();
    moreOpen = false;
    lastData = null;
    undoSlot.replaceChildren();
    attentionBase = null;
    followupsDue = 0;
    intakeHost.replaceChildren();
    setupHost.replaceChildren();
    inboxHost.replaceChildren();
    boardHost.replaceChildren();
    syncKpiButtons();
    if (kpiHost) root.replaceChildren(kpiHost);
    else root.replaceChildren();
    built = false;
  }

  /** Leaving Home closes the card: a hidden card would keep the page inert. */
  function closeReview() {
    review.close();
  }

  return { load, clear, openReview, closeReview };
}
