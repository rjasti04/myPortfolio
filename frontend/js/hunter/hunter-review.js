/**
 * The approval card for one application (`GET /hunter/applications/{id}`),
 * spec R35.
 *
 * Top to bottom: the job title as the heading, the company and status under
 * it, then the next-step panel - what to do now, "Waiting on ..." when the
 * application is parked in `needs_input`, and the actions for this status with
 * its main one first. Below that, what Hunter would send and why: the changed
 * bullets of the tailored resume, each labelled by its resume section, with
 * the unchanged ones folded into a closed <details>; every claim the verifier
 * could not trace to the master, each needing its own tick before Approve
 * unlocks ("x of y claims confirmed"); and the planned answers, each badged by
 * its source. Special-category answers are never in the plan's payload; a
 * click fetches them from `GET /hunter/answers`.
 *
 * The buttons are the card's `allowed_actions` and nothing else, and the
 * outcome list is its `allowed_outcomes`. A closed job's "Reopen as" list is
 * its `allowed_moves`, and "Undo last move" reverses a board move or a skip
 * made in the last ten minutes. Every write carries the
 * application's `version`, so a change made elsewhere is a 409 here rather
 * than a silent overwrite; on one the card reloads. A failed tailoring reloads
 * too, because the server parks the application in `needs_input`.
 *
 * Phase 2 (R85): a `scheduled` card says when ("Scheduled for {local time}")
 * and offers Unschedule; a `submit_uncertain` one explains itself and offers
 * "It was submitted" and "It was not submitted", each behind a confirm; and
 * until submission the card says who submits, from `executor`.
 *
 * Phase 3 (R117, R122, R123, R125): under the facts, a slot holds
 * "You know N people at {company}" (`GET /hunter/contacts?company_key=`, only when N > 0;
 * opens Network filtered to that company) and the sponsor chip from
 * `GET /hunter/sponsors/lookup?application_id=` with its source and fiscal
 * year and the server's disclaimer. The lookups start after the card's first
 * render and fill the slot when they answer; a failed one shows nothing, as
 * does a lookup with no sponsor data loaded. The contacts lookup uses the
 * application's own `company_key`, so it never waits on the sponsor lookup.
 *
 * The root is a modal dialog (`role="dialog"`, `aria-modal`, named by the
 * title): while it is open every sibling up to <body> is `inert`, live regions
 * and body-level layers (confirm, toasts) excepted, and close gives them back.
 *
 * Esc is handled on the card itself, never on `document`, so it does not
 * fight the page's other Esc handlers, and focus goes back to the tile or
 * next-step button for this application, looked up afresh by its
 * `data-application-id` because the board has re-rendered since.
 */

import { API_BASE } from "../analytics.js";
import { el, icon, badge, card, formatDate, timeCell } from "../admin-ui.js";
import {
  CONFLICT_CODES,
  announce,
  busy,
  button,
  confirmFirst,
  downloadBlob,
  field,
  formatValue,
  isDenied,
  message,
  safeHref,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import {
  ANSWER_SOURCES,
  EVENT_TYPES,
  blockReasonLabel,
  claimReasons,
  fallbackReasonLabel,
  employerLabel,
  flagLabel,
  label,
  rewriteLevelLabel,
  sourceLabel,
  SPONSOR_MATCHES,
  SPONSOR_SOURCES,
  statusLabel,
  statusNextStep,
  statusTone,
  vendorLabel,
} from "./hunter-labels.js";
import { fitBadge } from "./hunter-ui.js";

/* The four kinds `tailor.py` writes into a diff item, and the event types and
   actors `pipeline.record_event()` stores. Local until hunter-labels.js
   carries them; `label()` still falls back to humanize for anything new. */
const DIFF_KINDS = {
  kept: { label: "Kept", tone: "muted" },
  reworded: { label: "Reworded", tone: "warn" },
  added: { label: "Added", tone: "ok" },
  removed: { label: "Removed", tone: "danger" },
};
const ACTORS = { user: "you", system: "Hunter", mail: "your email", worker: "Hunter's browser" };

/* `pipeline.OUTCOMES`: the fallback when a detail carries no allowed_outcomes. */
const OUTCOMES = ["responded", "interviewing", "offer", "rejected", "withdrawn"];
const CONFIRMED_OUTCOMES = new Set(["rejected", "withdrawn"]);
const OUTCOME_STATUSES = new Set(["submitted", "responded", "interviewing", "offer"]);
const ACTION_ORDER = [
  "resolve_uncertain",
  "approve",
  "unschedule",
  "tailor",
  "applied",
  "outcome",
  "reopen",
  "undo",
  "skip",
];
/* `ApplicationDetailOut.executor` values for which Hunter submits (R55). */
const BOT_EXECUTORS = new Set(["form_bot", "portal_bot"]);
/* Statuses where who submits is still ahead. */
const BEFORE_SUBMIT = new Set([
  "queued",
  "tailoring",
  "needs_input",
  "ready_for_review",
  "awaiting_submission",
  "scheduled",
  "submitting",
  "awaiting_verification",
]);
const REWRITE_OPTIONS = [
  ["", "Profile default"],
  ...[0, 1, 2, 3].map((level) => [String(level), rewriteLevelLabel(level)]),
];

/** The posting's host without "www.", or "" for anything that is not http(s). */
function hostOf(url) {
  const href = safeHref(url);
  if (!href) return "";
  return new URL(href).hostname.replace(/^www\./, "");
}

/** ["New number", "Not supported by your resume"] ->
 *  "New number and not supported by your resume". */
function joinWords(parts) {
  const words = parts.map((part, index) => (index ? part.charAt(0).toLowerCase() + part.slice(1) : part));
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The action this status is waiting on, which the panel shows first. */
function primaryAction(status, allowed) {
  if (status === "submit_uncertain" && allowed.includes("resolve_uncertain")) return "resolve_uncertain";
  if (status === "ready_for_review" && allowed.includes("approve")) return "approve";
  if (status === "awaiting_submission" && allowed.includes("applied")) return "applied";
  if (OUTCOME_STATUSES.has(status) && allowed.includes("outcome")) return "outcome";
  if (allowed.includes("tailor")) return "tailor";
  return null;
}

/** `ctx`: { announce, onDenied, onChanged, invalidate } */
export function createReview(root, ctx) {
  let seq = 0;
  let detail = null;
  let currentId = null;
  let documents = [];
  /** The class of the element the card was opened from, so focus goes back
   *  to the same kind of control (tile or next-step button). */
  let originClass = null;
  /** The slot's lookups for one application, kept across the card's
   *  re-renders: `{ id, sponsor, contacts }`. */
  let lookups = { id: null, sponsor: null, contacts: null };
  const messages = el("div", "hunter-msg-slot");
  /** What `holdBackground()` made inert, so close gives back exactly that. */
  let inerted = [];

  // A modal drawer: the page behind it is out of reach while it is open.
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");

  /** Every sibling on the way up to <body> goes inert. Body-level layers (the
   *  confirm dialog, toasts, step-up) stay live, and so do live regions, so an
   *  announcement made while the card is open is still heard. */
  function holdBackground() {
    if (inerted.length) return;
    for (let node = root; node.parentElement && node.parentElement !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling === node || sibling.hasAttribute("inert")) continue;
        if (sibling.matches('[aria-live], [role="status"], [role="alert"]')) continue;
        sibling.setAttribute("inert", "");
        inerted.push(sibling);
      }
    }
  }

  function releaseBackground() {
    for (const node of inerted) node.removeAttribute("inert");
    inerted = [];
  }

  root.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !root.hidden) {
      const approve = root.querySelector("#hunter-approve:not([disabled])");
      if (approve) {
        event.preventDefault();
        approve.click();
        return;
      }
    }
    if (event.key !== "Escape" || event.defaultPrevented || root.hidden) return;
    event.preventDefault();
    const jd = root.querySelector('textarea[name="jd_text"]');
    if (jd && jd.value.trim()) {
      jd.focus();
      return;
    }
    close();
  });

  if (
    typeof HTMLDialogElement === "undefined" ||
    !("closedBy" in HTMLDialogElement.prototype) ||
    root.tagName !== "DIALOG"
  ) {
    root.addEventListener("click", (event) => {
      if (event.target === root) {
        const jd = root.querySelector('textarea[name="jd_text"]');
        if (jd && jd.value.trim()) {
          jd.focus();
          return;
        }
        close();
      }
    });
  }

  function returnFocus(id) {
    const matches = [...document.querySelectorAll("[data-application-id]")].filter(
      (node) => node.dataset.applicationId === id && !node.closest("[hidden]"),
    );
    const target = matches.find((node) => node.className === originClass) || matches[0];
    if (target) {
      target.focus();
      if (document.activeElement === target) return;
    }
    const heading = document.querySelector("#hunter-board .admin-card-title");
    if (!heading) return;
    if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
    heading.focus();
  }

  function close() {
    seq += 1;
    const id = currentId;
    const active = document.activeElement;
    // Only pull focus back when it was in the card (or already lost); a
    // sign-out or a tab switch has put it somewhere on purpose.
    const owned = !root.hidden && (!active || active === document.body || root.contains(active));
    detail = null;
    currentId = null;
    originClass = null;
    lookups = { id: null, sponsor: null, contacts: null };
    root.replaceChildren();
    root.removeAttribute("aria-busy");
    root.removeAttribute("aria-labelledby");
    root.hidden = true;
    // Before the focus return: an inert tile cannot take focus.
    releaseBackground();
    if (owned && id) returnFocus(id);
  }

  function closeButton() {
    const node = button("Close", { iconName: "times", label: "Close the review card" });
    node.addEventListener("click", close);
    return node;
  }

  /** The card's frame: the heading (focusable, so focus can land on it) and
   *  a Close button beside it. */
  function frame(title) {
    const built = card({ title, iconName: "briefcase", meta: closeButton(), className: "hunter-review-card" });
    const heading = built.node.querySelector(".admin-card-title");
    heading.classList.add("hunter-review-title");
    heading.tabIndex = -1;
    heading.id = "hunter-review-title";
    root.setAttribute("aria-labelledby", heading.id);
    const head = built.node.querySelector(".admin-card-head");
    return { ...built, head, heading };
  }

  /** Loading and error both keep Close and offer Retry, which refetches. */
  function renderState(kind, text = "") {
    const id = currentId;
    const { node, body, heading } = frame(
      kind === "loading" ? "Loading the application" : "Could not open this application",
    );
    if (kind === "loading")
      body.appendChild(el("p", "hunter-hint", "Loading the job, its resume changes and its answers."));
    else body.appendChild(message(text, "error"));
    const retry = button("Retry", { iconName: "rotate-right", label: "Retry loading the application" });
    retry.addEventListener("click", () => busy(retry, () => open(id)));
    const row = el("div", "hunter-action-row");
    row.appendChild(retry);
    body.appendChild(row);
    root.replaceChildren(node);
    heading.focus();
  }

  async function open(id, { note = null, tone = "info" } = {}) {
    const mine = ++seq;
    const fresh = id !== currentId || !detail;
    const from = document.activeElement;
    if (fresh && from?.dataset?.applicationId) originClass = from.className;
    currentId = id;
    root.hidden = false;
    holdBackground();
    root.setAttribute("aria-busy", "true");
    if (fresh) {
      detail = null;
      renderState("loading");
    }
    const [result, docsResult] = await Promise.all([
      send(`${API_BASE}/hunter/applications/${id}`),
      send(`${API_BASE}/hunter/documents`),
    ]);
    if (mine !== seq) return false;
    root.removeAttribute("aria-busy");
    if (isDenied(result)) {
      close();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      detail = null;
      renderState("error", result.message);
      return false;
    }
    if (docsResult.ok) documents = docsResult.data?.items || [];
    detail = result.data;
    render();
    if (note) showMessage(messages, note, tone);
    root.querySelector(".hunter-review-title")?.focus();
    return true;
  }

  /** Home's board shows the new status too. */
  function changed() {
    if (ctx.onChanged) ctx.onChanged();
    else ctx.invalidate?.("pipeline");
  }

  /**
   * One write, with `btn` busy while it runs. On success the board and the
   * card reload; on a conflict the card reloads with the reason. With
   * `reload` (tailoring) any other refusal reloads too, because the server
   * has parked the application; a 422 or a network failure stays put so the
   * form keeps what was typed. Anything else is said beside the buttons.
   * With `fromResult`, a success redraws from the `ApplicationDetailOut` the
   * write returned instead of reading the application again.
   */
  function act(url, body, done, { form = null, btn = null, reload = false, fromResult = false } = {}) {
    return busy(btn, async () => {
      const result = await send(url, { method: "POST", json: body, form });
      if (isDenied(result)) {
        close();
        ctx.onDenied?.();
        return result;
      }
      if (result.ok) {
        (ctx.announce || announce)(done, "ok");
        changed();
        if (fromResult && result.data?.application) {
          seq += 1;
          detail = result.data;
          render();
          showMessage(messages, done, "ok");
          root.querySelector(".hunter-review-title")?.focus();
        } else {
          await open(currentId, { note: done, tone: "ok" });
        }
        return result;
      }
      if (result.status === 409 && (CONFLICT_CODES.has(result.code) || !result.code)) {
        await open(currentId, { note: result.message, tone: "error" });
        return result;
      }
      if (reload && result.status !== 422 && result.status !== 0) {
        await open(currentId, { note: result.message, tone: "error" });
        changed();
        return result;
      }
      const errRow = el("div", "hunter-action-row");
      const retry = button("Retry", { iconName: "rotate-right", label: "Retry the last action" });
      retry.addEventListener("click", () => act(url, body, done, { form, btn: retry, reload }));
      errRow.append(message(result.message, "error"), retry);
      messages.replaceChildren(errRow);
      return result;
    });
  }

  function buildDiffList(items) {
    const list = el("ol", "hunter-diff");
    for (const item of items) {
      const kind = DIFF_KINDS[item.kind];
      const row = el("li", `hunter-diff-item hunter-diff-item--${item.kind}`);
      const head = el("div", "hunter-diff-head");
      head.append(
        badge(label(DIFF_KINDS, item.kind), kind?.tone || "muted"),
        el("span", "hunter-diff-section", item.section_label || item.section || ""),
      );
      for (const flag of item.flags || []) head.appendChild(badge(flagLabel(flag), "warn"));
      row.appendChild(head);
      if (item.kind === "reworded" && item.master_text) {
        const was = el("p", "hunter-diff-was");
        was.append(el("span", "sr-only", "Master wording: "), el("del", "", item.master_text));
        row.appendChild(was);
      }
      const now = el("p", "hunter-diff-text");
      if (item.kind === "removed") now.append(el("span", "sr-only", "Removed: "), el("del", "", item.text));
      else if (item.kind === "kept") now.textContent = item.text;
      else
        now.append(
          el("span", "sr-only", item.kind === "added" ? "Added: " : "New wording: "),
          el("ins", "", item.text),
        );
      row.appendChild(now);
      list.appendChild(row);
    }
    return list;
  }

  function renderDiffHead(pkg) {
    const bar = el("div", "hunter-diff-bar");
    const meta = el("div", "hunter-diff-meta");
    meta.append(
      el("h3", "hunter-subtitle", "Resume changes"),
      el("p", "hunter-hint", `${pkg.filename} · ${rewriteLevelLabel(pkg.rewrite_level)}`),
    );

    if (pkg.target_title) {
      const titleRow = el("div", "hunter-target-title-bar");
      const titleBadge = el("span", "hunter-target-title-badge");
      const titleText = el("span", "hunter-target-title-text", pkg.target_title);
      titleBadge.append(el("strong", "", "Target Headline: "), titleText);
      const editBtn = button("Edit", { iconName: "pen", tone: "ghost" });
      editBtn.addEventListener("click", () => {
        const nextTitle = prompt("Edit target professional headline:", pkg.target_title);
        if (nextTitle && nextTitle.trim() && nextTitle.trim() !== pkg.target_title) {
          busy(editBtn, async () => {
            const res = await send(`${API_BASE}/hunter/documents/${pkg.document_id}/target-title`, {
              method: "PATCH",
              body: { target_title: nextTitle.trim() },
            });
            if (res.ok) {
              pkg.target_title = nextTitle.trim();
              titleText.textContent = pkg.target_title;
              showMessage(messages, "Target headline updated", "success");
            } else if (isDenied(res)) {
              ctx.onDenied?.();
            } else {
              showMessage(messages, res.message || "Failed to update headline", "error");
            }
          });
        }
      });
      titleRow.append(titleBadge, editBtn);
      meta.appendChild(titleRow);
    }

    const downloadGroup = el("div", "hunter-download-group");
    const isPdf = (pkg.filename || "").toLowerCase().endsWith(".pdf");
    const primaryLabel = isPdf ? "Download tailored resume (PDF)" : "Download tailored resume (DOCX)";
    const altLabel = isPdf ? "Word (.docx)" : "PDF";
    const altFormat = isPdf ? "docx" : "pdf";
    const altExt = isPdf ? ".docx" : ".pdf";
    const baseName = (pkg.filename || "resume").replace(/\.(pdf|docx)$/i, "");

    const primaryBtn = button(primaryLabel, { iconName: "download" });
    primaryBtn.addEventListener("click", () =>
      busy(primaryBtn, async () => {
        const result = await send(`${API_BASE}/hunter/documents/${pkg.document_id}/file`, { as: "blob" });
        if (result.ok) downloadBlob(result.data, pkg.filename || "resume");
        else if (isDenied(result)) ctx.onDenied?.();
        else showMessage(messages, result.message, "error");
      }),
    );

    const altBtn = button(`as ${altLabel}`, { iconName: "file-lines", tone: "ghost" });
    altBtn.title = `Download alternate format: ${altLabel}`;
    altBtn.addEventListener("click", () =>
      busy(altBtn, async () => {
        const result = await send(`${API_BASE}/hunter/documents/${pkg.document_id}/file?format=${altFormat}`, {
          as: "blob",
        });
        if (result.ok) downloadBlob(result.data, `${baseName}${altExt}`);
        else if (isDenied(result)) ctx.onDenied?.();
        else showMessage(messages, result.message, "error");
      }),
    );

    downloadGroup.append(primaryBtn, altBtn);
    bar.append(meta, downloadGroup);
    return bar;
  }

  /* Why a rewrite the user asked for came back as a plain reorder. Nothing
     renders for a kept draft, or for a package older than this record. */
  function renderFallback(pkg) {
    const tailoring = pkg.verification?.tailoring;
    if (!tailoring?.fallback_reason) return null;
    const { requested_level: requested, applied_level: applied } = tailoring;
    const reason = fallbackReasonLabel(tailoring.fallback_reason);
    return message(
      `You asked for L${requested}, but this resume is L${applied}, a reorder of your own bullets, because ${reason}. Re-tailor to try again.`,
      "warn",
    );
  }

  /* R3: warns when a job description exceeded 30,000 characters and was truncated. */
  function renderJdTruncated(pkg) {
    if (!pkg?.verification?.tailoring?.jd_truncated) return null;
    return message(
      "The job description exceeded 30,000 characters; tailoring used the first 30,000 characters.",
      "warn",
    );
  }

  /* R11: how much of the job's requirements the tailored resume covers. The
     terms come from the job description, so they reach the DOM only as
     textContent. Nothing renders when the package has no coverage or the job
     names nothing the user has. */
  function renderCoverage(pkg) {
    const coverage = pkg.verification?.coverage;
    const supported = Array.isArray(coverage?.supported) ? coverage.supported : [];
    if (!supported.length) return null;
    const covered = Array.isArray(coverage.covered) ? coverage.covered : [];
    const missing = Array.isArray(coverage.missing) ? coverage.missing : [];
    const total = supported.length;
    const section = el("section", "hunter-coverage");
    section.appendChild(el("h4", "hunter-coverage-title", "Job match"));
    if (missing.length) {
      const ratio = Number.isFinite(coverage.score) ? coverage.score : covered.length / total;
      section.appendChild(
        el(
          "p",
          "hunter-coverage-line",
          `Covers ${covered.length} of ${total} job requirements you have (${Math.round(ratio * 100)}%)`,
        ),
      );
      const list = el("ul", "hunter-coverage-missing");
      list.setAttribute("aria-label", "Requirements not in this resume");
      for (const term of missing) list.appendChild(el("li", "", String(term)));
      section.append(list, el("p", "hunter-hint", "Add any you truly have to your skills inventory, then re-tailor."));
    } else {
      section.appendChild(el("p", "hunter-coverage-line", `Covers all ${total} job requirements you have`));
    }
    return section;
  }

  function renderDiff(pkg) {
    const section = el("section", "hunter-review-section");
    const diff = pkg.diff || [];
    if (!diff.length) {
      section.appendChild(el("p", "admin-muted", "No changes from the base resume."));
      return section;
    }
    const changedItems = diff.filter((item) => item.kind !== "kept");
    const kept = diff.filter((item) => item.kind === "kept");
    section.appendChild(
      changedItems.length ? buildDiffList(changedItems) : el("p", "admin-muted", "No bullets changed."),
    );
    if (kept.length) {
      const details = el("details", "hunter-details hunter-diff-kept");
      details.append(el("summary", "", `Show unchanged (${kept.length})`), buildDiffList(kept));
      section.appendChild(details);
    }
    return section;
  }

  function renderClaims(pkg) {
    const boxes = [];
    const claims = pkg.unverified_claims || [];
    if (!claims.length) {
      const shield = el("div", "hunter-claims-shield admin-badge admin-badge--info");
      shield.append(icon("shield-halved"), el("span", "", "Every change traces to your resume"));
      return { node: shield, boxes, countId: null };
    }
    const fieldset = el("fieldset", "hunter-claims");
    fieldset.appendChild(el("legend", "hunter-subtitle", "Unverified claims"));
    fieldset.appendChild(
      el(
        "p",
        "hunter-hint",
        "Hunter could not trace these to your base resume. Tick each one you can stand behind; Approve unlocks when all are ticked.",
      ),
    );
    const count = el("p", "hunter-claims-count");
    count.id = `hunter-claims-count-${detail.application.id}`;
    count.setAttribute("aria-live", "polite");
    const sync = () => {
      count.textContent = `${boxes.filter((box) => box.checked).length} of ${boxes.length} claims confirmed`;
    };
    for (const claim of claims) {
      const row = el("div", "hunter-check");
      const box = el("input");
      box.type = "checkbox";
      box.id = `hunter-claim-${claim.id}`;
      box.value = claim.id;
      box.addEventListener("change", sync);
      const text = el("label", "hunter-check-label");
      text.htmlFor = box.id;
      text.appendChild(el("span", "hunter-claim-text", claim.text));
      const reasons = claimReasons(claim.reason);
      if (reasons.length) text.appendChild(el("span", "hunter-hint", joinWords(reasons)));
      row.append(box, text);
      fieldset.appendChild(row);
      boxes.push(box);
    }
    sync();
    if (claims.length > 1) {
      const verifyAll = button("I've read them all — confirm all", { iconName: "circle-check", variant: "quiet" });
      verifyAll.className = "hunter-claims-all admin-btn admin-btn--quiet";
      verifyAll.addEventListener("click", () => {
        for (const box of boxes) {
          if (!box.checked) {
            box.checked = true;
            box.dispatchEvent(new Event("change"));
          }
        }
      });
      fieldset.appendChild(verifyAll);
    }
    fieldset.appendChild(count);
    return { node: fieldset, boxes, countId: count.id };
  }

  /** Shown, the value sits beside Hide, which takes it out of the DOM again
   *  and puts the masked dots and Show back, as the Answers tab does. */
  function revealButton(row) {
    const reveal = button("Show answer", { iconName: "eye", label: `Show answer: ${row.question_text}` });
    const shown = (value) => {
      const wrap = el("span", "hunter-answer-shown");
      const hide = button("Hide", { iconName: "eye-slash", label: `Hide answer: ${row.question_text}` });
      hide.addEventListener("click", () => {
        const again = revealButton(row);
        wrap.replaceWith(again);
        again.focus();
      });
      wrap.append(el("span", "hunter-answer-value", value), hide);
      return wrap;
    };
    reveal.addEventListener("click", () =>
      busy(reveal, async () => {
        const result = await send(`${API_BASE}/hunter/answers`);
        if (isDenied(result)) {
          ctx.onDenied?.();
          return;
        }
        if (!result.ok) {
          showMessage(messages, result.message, "error");
          return;
        }
        const items = (result.data?.items || []).filter((answer) => answer.question_key === row.question_key);
        const answer = items.find((item) => item.scope === "global") || items[0];
        reveal.replaceWith(shown(answer ? formatValue(answer.value) : "No saved answer"));
      }),
    );
    return reveal;
  }

  function renderAnswers(plan) {
    const section = el("section", "hunter-review-section");
    section.appendChild(el("h3", "hunter-subtitle", "Planned answers"));
    if (!plan.length) {
      section.appendChild(el("p", "admin-muted", "No application questions were found."));
      return section;
    }
    const list = el("ul", "hunter-answers");
    for (const row of plan) {
      const item = el("li", "hunter-answer");
      const head = el("div", "hunter-answer-head");
      head.append(
        el("span", "hunter-answer-question", row.question_text),
        badge(label(ANSWER_SOURCES, row.source), ANSWER_SOURCES[row.source]?.tone || "muted"),
      );
      if (row.required) head.appendChild(badge("Required", "info"));
      item.appendChild(head);
      const body = el("div", "hunter-answer-body");
      if (row.answer_mode === "decline") body.appendChild(el("span", "admin-muted", "Declined to answer"));
      else if (row.sensitivity === "special" || row.masked) {
        const kms = el("span", "hunter-kms-pill admin-badge admin-badge--muted");
        kms.append(icon("lock"), el("span", "", "Private"));
        body.append(el("span", "hunter-masked", "••••••"), kms, revealButton(row));
      } else if (row.answer_mode === "ask") body.appendChild(el("span", "admin-muted", "You answer this on the form"));
      else body.appendChild(el("span", "hunter-answer-value", formatValue(row.value)));
      item.appendChild(body);
      list.appendChild(item);
    }
    section.appendChild(list);
    return section;
  }

  function copyTextToClipboard(text, copyBtn) {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        const orig = copyBtn.textContent;
        copyBtn.textContent = "Copied!";
        copyBtn.disabled = true;
        setTimeout(() => {
          copyBtn.textContent = orig;
          copyBtn.disabled = false;
        }, 2000);
      });
    }
  }

  function renderOutreach(appDetail) {
    const drafts = appDetail.outreach_drafts;
    const section = el("section", "hunter-review-section hunter-outreach-section");
    const head = el("div", "hunter-section-header");
    head.appendChild(el("h3", "hunter-subtitle", "Tailored Outreach & Application Notes"));

    const regenBtn = button("Draft Outreach", "quiet", async () => {
      busy(regenBtn, true);
      try {
        const updated = await send(
          `${API_BASE}/hunter/applications/${encodeURIComponent(appDetail.application.id)}/outreach`,
          { method: "POST" },
        );
        appDetail.outreach_drafts = updated;
        section.replaceWith(renderOutreach(appDetail));
        announce("Outreach messages generated.");
      } catch (err) {
        showMessage(messages, err.message || "Failed to generate outreach drafts.", "error");
      } finally {
        busy(regenBtn, false);
      }
    });
    head.appendChild(regenBtn);
    section.appendChild(head);

    if (!drafts) {
      section.appendChild(
        el(
          "p",
          "admin-muted",
          "No outreach drafts generated yet. Click 'Draft Outreach' to generate tailored notes, LinkedIn DM, and cold email.",
        ),
      );
      return section;
    }

    const grid = el("div", "hunter-outreach-grid");

    if (drafts.application_note) {
      const cardEl = el("div", "hunter-outreach-card");
      const cHead = el("div", "hunter-outreach-card-head");
      const charCount = drafts.application_note.char_count ?? drafts.application_note.text.length;
      cHead.append(
        el("h4", "hunter-outreach-card-title", "Application Note / Why Us"),
        badge(`${charCount} / 400 chars`, charCount <= 400 ? "ok" : "warn"),
      );
      const textP = el("p", "hunter-outreach-text", drafts.application_note.text);
      const cActions = el("div", "hunter-outreach-card-actions");
      const copyBtn = button("Copy Note", "quiet", () => copyTextToClipboard(drafts.application_note.text, copyBtn));
      cActions.appendChild(copyBtn);
      cardEl.append(cHead, textP, cActions);
      grid.appendChild(cardEl);
    }

    if (drafts.linkedin_dm) {
      const cardEl = el("div", "hunter-outreach-card");
      const cHead = el("div", "hunter-outreach-card-head");
      const wordCount = drafts.linkedin_dm.word_count ?? drafts.linkedin_dm.text.split(/\s+/).filter(Boolean).length;
      cHead.append(
        el("h4", "hunter-outreach-card-title", "LinkedIn Recruiter / Hiring Manager DM"),
        badge(`${wordCount} words`, "info"),
      );
      const textP = el("p", "hunter-outreach-text", drafts.linkedin_dm.text);
      const cActions = el("div", "hunter-outreach-card-actions");
      const copyBtn = button("Copy DM", "quiet", () => copyTextToClipboard(drafts.linkedin_dm.text, copyBtn));
      cActions.appendChild(copyBtn);
      cardEl.append(cHead, textP, cActions);
      grid.appendChild(cardEl);
    }

    if (drafts.cold_email) {
      const cardEl = el("div", "hunter-outreach-card");
      const cHead = el("div", "hunter-outreach-card-head");
      const wordCount = drafts.cold_email.word_count ?? drafts.cold_email.body.split(/\s+/).filter(Boolean).length;
      cHead.append(
        el("h4", "hunter-outreach-card-title", "Value-Driven Cold Email"),
        badge(`${wordCount} words`, "info"),
      );
      const subjEl = el("p", "hunter-outreach-subject");
      const subjStrong = el("strong", "", "Subject: ");
      subjEl.append(subjStrong, document.createTextNode(drafts.cold_email.subject || ""));

      const bodyP = el("div", "hunter-outreach-text hunter-outreach-body", drafts.cold_email.body || "");

      const cActions = el("div", "hunter-outreach-card-actions");
      const copyBtn = button("Copy Email", "quiet", () => copyTextToClipboard(drafts.cold_email.body, copyBtn));
      cActions.appendChild(copyBtn);

      const mailtoUrl = `mailto:?subject=${encodeURIComponent(drafts.cold_email.subject || "")}&body=${encodeURIComponent(drafts.cold_email.body || "")}`;
      const mailtoLink = el("a", "admin-btn admin-btn--quiet", "Open in Mail");
      mailtoLink.href = mailtoUrl;
      cActions.appendChild(mailtoLink);

      cardEl.append(cHead, subjEl, bodyP, cActions);
      grid.appendChild(cardEl);
    }

    section.appendChild(grid);
    return section;
  }

  /** The next-step panel: what to do now, then the actions, main one first. */
  function renderNextStep(claims) {
    const { application, posting, package: pkg, allowed_actions: allowed = [] } = detail;
    const { id, version, status } = application;
    const primary = primaryAction(status, allowed);
    const variant = (name) => (name === primary ? "primary" : "quiet");
    const section = el("section", "hunter-review-section hunter-actions hunter-next");
    section.appendChild(el("h3", "hunter-subtitle", "Next step"));
    const bot = BOT_EXECUTORS.has(detail.executor);
    const step =
      status === "scheduled" && detail.scheduled_at
        ? `Scheduled for ${formatDate(detail.scheduled_at)}.`
        : statusNextStep(status);
    if (step) section.appendChild(el("p", "hunter-next-text", step));
    if (BEFORE_SUBMIT.has(status)) {
      let who = "You submit this on the employer's site.";
      if (bot && detail.scheduled_at) who = `Hunter will submit this at ${formatDate(detail.scheduled_at)}.`;
      else if (bot)
        who =
          status === "ready_for_review" ? "Hunter will submit this once you approve it." : "Hunter will submit this.";
      const line = el("p", "hunter-executor", who);
      line.dataset.executor = bot ? "hunter" : "user";
      section.appendChild(line);
    }
    if (status === "needs_input" && application.block_reason) {
      section.appendChild(message(`Waiting on: ${blockReasonLabel(application.block_reason)}`, "warn"));
    }

    const builders = {
      approve() {
        if (!pkg) return null;
        const approve = button("Approve", { variant: variant("approve"), iconName: "check" });
        approve.id = "hunter-approve";
        if (claims.countId) approve.setAttribute("aria-describedby", claims.countId);
        // The claims sit below the diff, so a disabled Approve says why and
        // takes the user to the first claim still unticked.
        const jump = button("", { variant: "quiet", iconName: "arrow-down" });
        jump.classList.add("hunter-claims-jump");
        jump.addEventListener("click", () => {
          const first = claims.boxes.find((box) => !box.checked);
          first?.scrollIntoView?.({ block: "center" });
          first?.focus();
        });
        const sync = () => {
          const left = claims.boxes.filter((box) => !box.checked).length;
          approve.disabled = left > 0;
          jump.hidden = left === 0;
          jump.querySelector("span:last-child").textContent =
            `Confirm ${left} ${left === 1 ? "claim" : "claims"} first`;
        };
        claims.boxes.forEach((box) => box.addEventListener("change", sync));
        sync();
        approve.addEventListener("click", () =>
          act(
            `${API_BASE}/hunter/applications/${id}/approve`,
            {
              package_sha256: pkg.package_sha256,
              accepted_claims: claims.boxes.filter((box) => box.checked).map((box) => box.value),
              version,
            },
            bot
              ? "Approved. Hunter will submit it at the next open slot."
              : "Approved. Submit it on the employer's site, then mark it applied.",
            { btn: approve },
          ),
        );
        if (!claims.boxes.length) return approve;
        const wrap = el("div", "hunter-action-row hunter-approve-row");
        wrap.append(approve, jump);
        return wrap;
      },

      unschedule() {
        const off = button("Unschedule", { variant: variant("unschedule"), iconName: "pause" });
        off.id = "hunter-unschedule";
        off.addEventListener("click", () =>
          act(
            `${API_BASE}/hunter/applications/${id}/unschedule`,
            { version },
            "Taken off the schedule. It is back in Ready for review.",
            { btn: off },
          ),
        );
        return off;
      },

      resolve_uncertain() {
        const wrap = el("div", "hunter-resolve");
        wrap.appendChild(
          el(
            "p",
            "hunter-hint",
            "Look for a confirmation email from the employer, or sign in to their site, then say what happened. Hunter will not try again on its own.",
          ),
        );
        const row = el("div", "hunter-action-row");
        const yes = button("It was submitted", { variant: "primary", iconName: "check" });
        const no = button("It was not submitted", { iconName: "times" });
        const resolve = async (btn, outcome) => {
          const submitted = outcome === "submitted";
          const ok = await confirmFirst(
            submitted
              ? {
                  title: "Mark it as submitted?",
                  body: "This records the application as sent and keeps its resume as the record.",
                  confirmLabel: "It was submitted",
                  destructive: false,
                }
              : {
                  title: "Mark it as not submitted?",
                  body: "It goes back to Ready for review, so you can approve it again or submit it yourself.",
                  confirmLabel: "It was not submitted",
                },
          );
          if (!ok) return;
          act(
            `${API_BASE}/hunter/applications/${id}/resolve-uncertain`,
            { outcome, version },
            submitted ? "Marked as submitted." : "Back in Ready for review.",
            { btn },
          );
        };
        yes.addEventListener("click", () => resolve(yes, "submitted"));
        no.addEventListener("click", () => resolve(no, "not_submitted"));
        row.append(yes, no);
        wrap.appendChild(row);
        return wrap;
      },

      tailor() {
        const form = el("form", "hunter-form hunter-grid hunter-tailor");
        const masters = documents.filter((doc) => doc.kind === "master_resume");
        let base = null;
        if (masters.length) {
          // Always "" by default: the server picks the default resume, and the
          // body carries master_document_id only when the user chose one.
          base = select(
            [
              ["", "Default resume"],
              ...masters.map((doc) => [doc.id, `${doc.label || doc.filename}${doc.active ? " (default)" : ""}`]),
            ],
            "",
            { name: "master_document_id" },
          );
          form.appendChild(field("Base resume", base));
        }
        // After a fallback the stored level is L1; a retry means the one asked for.
        const lastLevel = pkg?.verification?.tailoring?.requested_level ?? application.rewrite_level ?? "";
        const level = select(REWRITE_OPTIONS, lastLevel, { name: "rewrite_level" });
        form.appendChild(field("Rewrite level", level));
        let jd = null;
        if (application.block_reason === "jd_text_required") {
          jd = el("textarea", "hunter-input hunter-textarea");
          jd.name = "jd_text";
          jd.rows = 6;
          jd.minLength = 50;
          jd.maxLength = 200000;
          jd.required = true;
          const isLinkedIn =
            posting?.target === "linkedin" ||
            posting?.canonical_url?.includes("linkedin") ||
            posting?.shared_url?.includes("linkedin");
          const autoBtn = isLinkedIn
            ? button("Auto-fill from LinkedIn", {
                iconName: "rotate-right",
                variant: "quiet",
                label: "Fetch job description and title from LinkedIn",
              })
            : null;
          if (autoBtn) {
            autoBtn.id = "hunter-enrich-single-btn";
            autoBtn.classList.add("hunter-enrich-single-btn");
            autoBtn.addEventListener("click", () => {
              act(`${API_BASE}/hunter/enrich`, { application_id: id }, "Job details fetched from LinkedIn.", {
                btn: autoBtn,
                reload: true,
              });
            });
          }
          const retryBtn = button("Retry Fetch", {
            iconName: "rotate-right",
            variant: "quiet",
            label: "Retry fetching job description from job site",
          });
          retryBtn.id = "hunter-fetch-retry-btn";
          retryBtn.classList.add("hunter-fetch-retry-btn");
          retryBtn.addEventListener("click", async () => {
            await busy(retryBtn, async () => {
              const res = await send(`${API_BASE}/hunter/applications/${encodeURIComponent(id)}/fetch-jd`, {
                method: "POST",
              });
              if (isDenied(res)) {
                close();
                ctx.onDenied?.();
                return;
              }
              if (res.ok && res.data?.status === "ok") {
                if (jd && res.data.jd_text) jd.value = res.data.jd_text;
                (ctx.announce || announce)("Job description fetched.", "ok");
                changed();
                await open(currentId, { note: "Job description fetched.", tone: "ok" });
              } else {
                const msg =
                  res.data?.message ||
                  (res.ok
                    ? "The job site blocked automated retrieval. Please paste the job description below."
                    : res.message);
                showMessage(messages, msg, "warn");
              }
            });
          });
          form.appendChild(
            field("Job description", jd, {
              hint: isLinkedIn
                ? "Hunter could not fetch this posting. Paste its description (50 characters or more), or auto-fill directly from LinkedIn."
                : "Hunter could not fetch this posting. Paste its description (50 characters or more), or retry fetching from the job site.",
            }),
          );
          const actionsRow = el("div", "hunter-action-row");
          actionsRow.appendChild(retryBtn);
          if (autoBtn) actionsRow.appendChild(autoBtn);
          form.appendChild(actionsRow);
        }
        const formId = `hunter-tailor-form-${id}`;
        form.id = formId;
        const submitBtn = button(pkg ? "Re-tailor" : "Tailor resume", {
          variant: variant("tailor"),
          iconName: "wand-magic-sparkles",
          type: "submit",
        });
        submitBtn.setAttribute("form", formId);
        submitBtn.addEventListener("click", () => {
          if (typeof form.requestSubmit === "function") {
            try {
              form.requestSubmit(submitBtn);
            } catch {
              form.requestSubmit();
            }
          } else {
            form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
          }
        });
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const body = { version };
          if (base?.value) body.master_document_id = base.value;
          if (level.value !== "") body.rewrite_level = Number(level.value);
          if (jd) {
            const text = jd.value.trim();
            if (text.length < 50) {
              showMessage(messages, "Paste at least 50 characters of the job description.", "error");
              jd.setAttribute("aria-invalid", "true");
              jd.focus();
              return;
            }
            jd.removeAttribute("aria-invalid");
            body.jd_text = text;
          }
          act(
            `${API_BASE}/hunter/applications/${id}/tailor`,
            body,
            "Tailoring started. The card updates when the package is ready.",
            {
              form,
              btn: submitBtn,
              reload: true,
            },
          );
        });
        section.appendChild(form);
        return submitBtn;
      },

      applied() {
        const applied = button("I applied", { variant: variant("applied"), iconName: "paper-plane" });
        applied.addEventListener("click", async () => {
          const ok = await confirmFirst({
            title: "Mark as applied?",
            body: "This records the application as sent and keeps this resume as the record.",
            confirmLabel: "Mark applied",
            destructive: false,
          });
          if (!ok) return;
          act(`${API_BASE}/hunter/applications/${id}/applied`, { version }, "Marked as applied.", { btn: applied });
        });
        return applied;
      },

      outcome() {
        const values = Array.isArray(detail.allowed_outcomes) ? detail.allowed_outcomes : OUTCOMES;
        if (!values.length) return null;
        const form = el("form", "hunter-form hunter-form--inline hunter-outcome");
        const outcome = select(
          values.map((value) => [value, statusLabel(value)]),
          values[0],
          { name: "outcome" },
        );
        const record = button("Record outcome", { variant: variant("outcome"), iconName: "check", type: "submit" });
        form.append(field("Outcome", outcome), record);
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const value = outcome.value;
          const name = statusLabel(value);
          if (CONFIRMED_OUTCOMES.has(value)) {
            const ok = await confirmFirst({
              title: `Record "${name}"?`,
              body: "This closes the application. It moves to Closed.",
              confirmLabel: `Record ${name}`,
            });
            if (!ok) return;
          }
          act(
            `${API_BASE}/hunter/applications/${id}/outcome`,
            { outcome: value, version },
            `Outcome recorded: ${name}.`,
            {
              form,
              btn: record,
            },
          );
        });
        return form;
      },

      reopen() {
        const moves = Array.isArray(application.allowed_moves) ? application.allowed_moves : [];
        if (!moves.length) return null;
        const form = el("form", "hunter-form hunter-form--inline");
        const target = select(
          moves.map((value) => [value, statusLabel(value)]),
          moves[0],
          { name: "to" },
        );
        const go = button("Reopen", { variant: variant("reopen"), iconName: "rotate-right", type: "submit" });
        form.append(field("Reopen as", target), go);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const to = target.value;
          act(`${API_BASE}/hunter/applications/${id}/move`, { to, version }, `Reopened as ${statusLabel(to)}.`, {
            form,
            btn: go,
          });
        });
        return form;
      },

      undo() {
        const undo = button("Undo last move", { iconName: "rotate-left" });
        undo.addEventListener("click", () =>
          act(`${API_BASE}/hunter/applications/${id}/undo`, { version }, "Move undone.", { btn: undo }),
        );
        return undo;
      },

      skip() {
        const skip = button("Skip", { iconName: "times" });
        skip.addEventListener("click", async () => {
          const ok = await confirmFirst({ title: "Skip this job?", body: "It moves to Closed.", confirmLabel: "Skip" });
          if (!ok) return;
          act(`${API_BASE}/hunter/applications/${id}/skip`, { version }, "Skipped. It is now under Closed.", {
            btn: skip,
          });
        });
        return skip;
      },
    };

    const order = primary ? [primary, ...ACTION_ORDER.filter((name) => name !== primary)] : ACTION_ORDER;
    const row = el("div", "hunter-action-row");
    for (const name of order) {
      if (!allowed.includes(name)) continue;
      const node = builders[name]();
      if (!node) continue;
      if ((name === primary && name !== "tailor") || node.tagName === "FORM" || node.tagName === "DIV")
        section.appendChild(node);
      else row.appendChild(node);
    }
    // R14/R21: a late LinkedIn or Indeed job the employer match found on the
    // employer's own site moves there, to be tailored again.
    const late = posting?.employer_match_state === "late" || application.employer_match_state === "late";
    if (late && status === "ready_for_review") {
      const target = posting?.employer_target || application.employer_target;
      const where = target ? ` (${vendorLabel(target)})` : "";
      section.appendChild(
        el(
          "p",
          "hunter-hint",
          `This job is also on the employer's own site${where}. Switching moves it there and tailors it again.`,
        ),
      );
      const move = button("Switch to employer site", { iconName: "briefcase" });
      move.id = "hunter-employer-switch";
      move.addEventListener("click", () =>
        act(
          `${API_BASE}/hunter/applications/${id}/employer-switch`,
          { version },
          "Switched to the employer's site. Hunter will tailor it again there.",
          { btn: move, fromResult: true },
        ),
      );
      row.appendChild(move);
    }
    if (row.childNodes.length) section.appendChild(row);
    section.appendChild(messages);
    return section;
  }

  /** R13: what an Autonomous approval sent unconfirmed. The claims come from
   *  the newest `auto_approved` event marked `autonomous`, as plain text. */
  function renderSentClaims(events) {
    const sent = [...events]
      .reverse()
      .find((event) => event.event_type === "auto_approved" && event.details?.autonomous === true);
    if (!sent) return null;
    const claims = Array.isArray(sent.details.unconfirmed_claims) ? sent.details.unconfirmed_claims : [];
    const section = el("section", "hunter-review-section hunter-sent-claims");
    const heading = el(
      "h3",
      "hunter-subtitle",
      `Sent with ${claims.length} unconfirmed ${claims.length === 1 ? "claim" : "claims"}`,
    );
    heading.id = `hunter-sent-claims-${detail.application.id}`;
    section.setAttribute("aria-labelledby", heading.id);
    section.appendChild(heading);
    section.appendChild(
      el("p", "hunter-hint", "Autonomous mode submitted these without your tick. Each is logged here as it was sent."),
    );
    if (claims.length) {
      const list = el("ul", "hunter-sent-claims-list");
      for (const claim of claims) {
        const item = el("li", "");
        item.appendChild(el("span", "hunter-claim-text", String(claim?.text ?? "")));
        const reasons = claimReasons(claim?.reason);
        if (reasons.length) item.appendChild(el("span", "hunter-hint", joinWords(reasons)));
        list.appendChild(item);
      }
      section.appendChild(list);
    }
    return section;
  }

  function renderEvents(events) {
    if (!events.length) return null;
    const details = el("details", "hunter-details");
    details.appendChild(el("summary", "", `History (${events.length})`));
    const list = el("ol", "hunter-events");
    for (const event of events) {
      const item = el("li", "");
      let what = label(EVENT_TYPES, event.event_type);
      if (event.to_status) {
        what = event.from_status
          ? `${statusLabel(event.from_status)} → ${statusLabel(event.to_status)}`
          : statusLabel(event.to_status);
      }
      const who = event.actor ? ` · by ${ACTORS[event.actor] || label(null, event.actor)}` : "";
      item.append(timeCell(event.created_at), el("span", "", ` ${what}${who}`));
      if (event.reason_code) item.appendChild(el("span", "admin-muted", ` (${blockReasonLabel(event.reason_code)})`));
      list.appendChild(item);
    }
    details.appendChild(list);
    return details;
  }

  // --- The links and the sponsor chip (Phase 3) -------------------------------

  /** "FY2025: 120 H-1B approvals (USCIS H-1B Employer Data Hub)" and the LCA
   *  line, from the best match's newest year in each source. */
  function sponsorDetail(data) {
    const employer = (data.employers || [])[0];
    if (!employer) {
      const years = (data.imports || []).map((item) => item.fiscal_year);
      const sources = [...new Set((data.imports || []).map((item) => label(SPONSOR_SOURCES, item.source)))];
      if (!years.length) return "";
      const span =
        Math.min(...years) === Math.max(...years) ? `FY${years[0]}` : `FY${Math.min(...years)}-FY${Math.max(...years)}`;
      return `No match for ${data.company || "this company"} in ${sources.join(" and ")}, ${span}.`;
    }
    const parts = [];
    const years = employer.years || [];
    const hub = years.find((year) => year.source === "uscis_hub");
    const lca = years.find((year) => year.source === "dol_lca");
    if (hub) {
      const approvals = Number(hub.initial_approvals || 0) + Number(hub.continuing_approvals || 0);
      parts.push(
        `FY${hub.fiscal_year}: ${approvals.toLocaleString()} H-1B approval${approvals === 1 ? "" : "s"} (${label(SPONSOR_SOURCES, "uscis_hub")})`,
      );
    }
    if (lca) {
      const certified = Number(lca.lca_certified || 0);
      parts.push(
        `FY${lca.fiscal_year}: ${certified.toLocaleString()} LCA${certified === 1 ? "" : "s"} certified (${label(SPONSOR_SOURCES, "dol_lca")})`,
      );
    }
    const name = `${employer.display_name}${employer.state ? ` (${employer.state})` : ""}`;
    return parts.length ? `${name}. ${parts.join("; ")}.` : `${name}.`;
  }

  function sponsorChip(data) {
    const wrap = el("div", "hunter-sponsor");
    const entry = SPONSOR_MATCHES[data.match] || SPONSOR_MATCHES.none;
    wrap.appendChild(badge(entry.label, entry.tone, data.match === "exact" ? "circle-check" : null));
    const text = sponsorDetail(data);
    if (text) wrap.appendChild(el("span", "hunter-sponsor-detail", text));
    if (data.disclaimer) wrap.appendChild(el("small", "hunter-sponsor-note", data.disclaimer));
    return wrap;
  }

  /** Fills `slot` from what has answered so far for the open application. */
  function fillExtras(slot) {
    if (!slot || lookups.id !== currentId) return;
    const nodes = [];
    const links = el("div", "hunter-action-row hunter-review-links");
    const known = lookups.contacts;
    if (known && known.count > 0 && typeof ctx.openNetwork === "function") {
      const who = known.count === 1 ? "1 person" : `${known.count.toLocaleString()} people`;
      const people = button(`You know ${who} at ${known.company || "this company"}`, { iconName: "share-nodes" });
      people.classList.add("hunter-review-people");
      people.addEventListener("click", () => {
        close();
        ctx.openNetwork({ company_key: known.key, company: known.company || "" });
      });
      links.appendChild(people);
    }
    if (links.childNodes.length) nodes.push(links);
    if (lookups.sponsor?.data_loaded) nodes.push(sponsorChip(lookups.sponsor));
    slot.replaceChildren(...nodes);
  }

  const extrasSlot = () => root.querySelector(".hunter-review-extras");

  /** The two lookups, after the card has rendered. Advisory: a failure (or
   *  a denial, which the card's own requests report) leaves the slot as is. */
  async function startLookups(id) {
    const mine = { id, sponsor: null, contacts: null };
    lookups = mine;
    const key = detail?.application?.company_key || null;
    const company = detail?.posting?.company || detail?.application?.company || "";
    const sponsorLookup = send(`${API_BASE}/hunter/sponsors/lookup?application_id=${encodeURIComponent(id)}`).then(
      (sponsor) => {
        if (lookups !== mine || !sponsor.ok || !sponsor.data) return;
        mine.sponsor = sponsor.data;
        fillExtras(extrasSlot());
      },
    );
    // Independent of the sponsor lookup: the application carries its own key.
    const contactsLookup = key
      ? send(`${API_BASE}/hunter/contacts?company_key=${encodeURIComponent(key)}`).then((contacts) => {
          if (lookups !== mine || !contacts.ok) return;
          mine.contacts = { count: (contacts.data?.items || []).length, key, company };
          fillExtras(extrasSlot());
        })
      : Promise.resolve();
    await Promise.all([sponsorLookup, contactsLookup]);
  }

  function render() {
    const { application, posting, package: pkg, answers_plan: plan = [], events = [] } = detail;
    const href =
      safeHref(posting?.apply_url || application.apply_url) ||
      safeHref(posting?.canonical_url) ||
      safeHref(posting?.shared_url);
    const host = hostOf(href);
    const title = posting?.title || application.title || (host ? `Job at ${host}` : "Untitled job");
    const { node, head, body } = frame(title);

    const facts = el("p", "hunter-facts");
    const company = posting?.company || application.company;
    if (company) facts.appendChild(el("span", "hunter-company", company));
    facts.appendChild(badge(statusLabel(application.status), statusTone(application.status)));
    // How the job came in ("Via job alert email"); the vendor stays its own span.
    const via = sourceLabel(posting || application);
    if (via)
      facts.appendChild(el("span", "hunter-source admin-muted", `Via ${via.charAt(0).toLowerCase()}${via.slice(1)}`));
    if (application.target) facts.appendChild(el("span", "admin-muted", vendorLabel(application.target)));
    // Where the employer match took it: "LinkedIn → Greenhouse (employer site)".
    const employer = employerLabel(posting) || employerLabel(application);
    if (employer) facts.appendChild(el("span", "hunter-employer admin-muted", employer));
    const fit = fitBadge(application.fit_score);
    if (fit) facts.appendChild(fit);
    // "No reply", as the status board says it.
    if (application.ghosted) facts.appendChild(badge("No reply", "muted"));
    if (href) {
      const link = el("a", "hunter-link");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(el("span", "", "Open posting"), icon("arrow-up-right-from-square"));
      facts.appendChild(link);
    }
    head.appendChild(facts);
    const extras = el("div", "hunter-review-extras");
    body.appendChild(extras);

    const claims = pkg ? renderClaims(pkg) : { node: null, boxes: [], countId: null };
    // Only the next step stays pinned, and CSS unpins it when it holds a form,
    // so it can never cover the diff on a short screen.
    const sticky = el("div", "hunter-review-sticky");
    sticky.appendChild(renderNextStep(claims));
    if (pkg) {
      body.appendChild(sticky);
      body.appendChild(renderDiffHead(pkg));
      const fallback = renderFallback(pkg);
      if (fallback) body.appendChild(fallback);
      const jdTruncated = renderJdTruncated(pkg);
      if (jdTruncated) body.appendChild(jdTruncated);
      const coverage = renderCoverage(pkg);
      if (coverage) body.appendChild(coverage);
      body.appendChild(renderDiff(pkg));
      if (claims.node) body.appendChild(claims.node);
    } else {
      body.appendChild(sticky);
      body.appendChild(el("p", "admin-muted", "No tailored resume yet."));
    }
    body.appendChild(renderAnswers(plan));
    body.appendChild(renderOutreach(detail));
    const sentClaims = renderSentClaims(events);
    if (sentClaims) body.appendChild(sentClaims);
    const history = renderEvents(events);
    if (history) body.appendChild(history);
    root.replaceChildren(node);
    if (lookups.id === currentId) fillExtras(extras);
    else {
      lookups = { id: currentId, sponsor: null, contacts: null };
      fillExtras(extras);
      startLookups(currentId);
    }
  }

  return {
    open,
    close,
    clear: close,
    get currentId() {
      return currentId;
    },
  };
}
