/**
 * The approval card for one application (`GET /hunter/applications/{id}`).
 *
 * It shows what Hunter would send and why: the tailored resume as a diff
 * against the master (kept, reworded with the master wording beside it, added,
 * removed), every claim the verifier could not trace to the master - each
 * needing its own tick before Approve unlocks - and the planned answers, each
 * with a badge naming where it came from. Special-category answers are never
 * in the plan's payload; a click fetches them from `GET /hunter/answers`.
 *
 * The buttons are the card's `allowed_actions` and nothing else. Every write
 * carries the application's `version`, so a change made elsewhere is a 409
 * here rather than a silent overwrite; on one the card reloads.
 */

import { API_BASE } from "../analytics.js";
import { el, icon, badge, card, timeCell } from "../admin-ui.js";
import { confirmAction } from "../confirm-dialog.js";
import {
  CONFLICT_CODES,
  button,
  downloadBlob,
  field,
  formatValue,
  humanize,
  isDenied,
  safeHref,
  select,
  send,
  showMessage,
  message,
} from "./hunter-api.js";
import { blockReasonLabel, statusLabel } from "./hunter-labels.js";

const DIFF_VARIANT = { kept: "muted", reworded: "warn", added: "ok", removed: "danger" };
const SOURCE_LABEL = {
  saved: "Saved answer",
  company: "Company answer",
  catalog_default: "Catalog default",
  ask: "Ask me",
  ai_draft: "AI draft",
};
const SOURCE_VARIANT = { saved: "ok", company: "ok", catalog_default: "info", ask: "warn", ai_draft: "new" };
const OUTCOMES = [
  ["responded", "Responded"],
  ["interviewing", "Interviewing"],
  ["offer", "Offer"],
  ["rejected", "Rejected"],
  ["withdrawn", "Withdrawn"],
];
const REWRITE_LEVELS = [
  ["", "Profile default"],
  ["0", "L0 - original resume"],
  ["1", "L1 - reorder only"],
  ["2", "L2 - reword"],
  ["3", "L3 - reword and infer"],
];

/** `ctx`: { announce, onDenied, onChanged } */
export function createReview(root, ctx) {
  let seq = 0;
  let detail = null;
  let currentId = null;
  let documents = [];
  let previousFocus = null;
  const messages = el("div", "hunter-msg-slot");

  function onKeyDown(event) {
    if (event.key === "Escape" && !root.hidden) {
      event.preventDefault();
      close();
    }
  }

  function close() {
    seq += 1;
    detail = null;
    currentId = null;
    document.removeEventListener("keydown", onKeyDown);
    root.replaceChildren();
    root.hidden = true;
    if (previousFocus && typeof previousFocus.focus === "function") {
      previousFocus.focus();
    }
    previousFocus = null;
  }

  async function open(id, { note = null, tone = "info" } = {}) {
    const mine = ++seq;
    currentId = id;
    previousFocus = document.activeElement;
    document.addEventListener("keydown", onKeyDown);
    root.hidden = false;
    root.setAttribute("aria-busy", "true");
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
      root.replaceChildren(messages);
      showMessage(messages, result.message, "error");
      return false;
    }
    if (docsResult.ok) {
      documents = docsResult.data?.items || [];
    }
    detail = result.data;
    render();
    if (note) showMessage(messages, note, tone);
    root.querySelector(".hunter-review-title")?.focus();
    return true;
  }

  /** One write. On success the board and the card reload; on a conflict the
   *  card reloads with the reason; anything else is said beside the buttons. */
  async function act(url, body, done) {
    const result = await send(url, { method: "POST", json: body });
    if (isDenied(result)) {
      close();
      ctx.onDenied?.();
      return result;
    }
    if (result.ok) {
      ctx.announce?.(done, "ok");
      ctx.onChanged?.();
      await open(currentId, { note: done, tone: "ok" });
      return result;
    }
    if (result.status === 409 && (CONFLICT_CODES.has(result.code) || !result.code)) {
      await open(currentId, { note: result.message, tone: "error" });
      return result;
    }
    const errRow = el("div", "hunter-action-row");
    const retry = button("Retry", { variant: "secondary", iconName: "rotate-right", label: "Retry action" });
    retry.classList.add("admin-btn--sm");
    retry.addEventListener("click", () => act(url, body, done));
    const msg = message(result.message, "error");
    errRow.append(msg, retry);
    messages.replaceChildren(errRow);
    return result;
  }

  function renderDiff(pkg) {
    const section = el("section", "hunter-review-section");
    const heading = el("h3", "hunter-subtitle", "Resume changes");
    const meta = el("p", "hunter-hint", `${pkg.filename} · rewrite level L${pkg.rewrite_level}`);
    section.append(heading, meta);
    const download = button("Download tailored resume", { iconName: "download" });
    download.addEventListener("click", async () => {
      const result = await send(`${API_BASE}/hunter/documents/${pkg.document_id}/file`, { as: "blob" });
      if (result.ok) downloadBlob(result.data, pkg.filename || "resume");
      else if (isDenied(result)) ctx.onDenied?.();
      else showMessage(messages, result.message, "error");
    });
    section.appendChild(download);
    if (!pkg.diff.length) {
      section.appendChild(el("p", "admin-muted", "No changes from the master resume."));
      return section;
    }

    const changed = pkg.diff.filter((item) => item.kind !== "kept");
    const kept = pkg.diff.filter((item) => item.kind === "kept");

    function buildDiffList(items) {
      const list = el("ol", "hunter-diff");
      for (const item of items) {
        const row = el("li", `hunter-diff-item hunter-diff-item--${item.kind}`);
        const head = el("div", "hunter-diff-head");
        head.append(
          badge(humanize(item.kind), DIFF_VARIANT[item.kind] || "muted"),
          el("span", "hunter-diff-section", item.section_label || item.section || "")
        );
        for (const flag of item.flags || []) head.appendChild(badge(humanize(flag), "warn"));
        row.appendChild(head);
        if (item.kind === "reworded" && item.master_text) {
          const was = el("p", "hunter-diff-was");
          was.append(el("span", "sr-only", "Master wording: "), el("del", "", item.master_text));
          row.appendChild(was);
        }
        const now = el("p", "hunter-diff-text");
        if (item.kind === "removed") now.append(el("span", "sr-only", "Removed: "), el("del", "", item.text));
        else if (item.kind === "kept") now.textContent = item.text;
        else now.append(el("span", "sr-only", item.kind === "added" ? "Added: " : "New wording: "), el("ins", "", item.text));
        row.appendChild(now);
        list.appendChild(row);
      }
      return list;
    }

    if (changed.length) {
      section.appendChild(buildDiffList(changed));
    } else {
      section.appendChild(el("p", "admin-muted", "No modified bullets."));
    }

    if (kept.length) {
      const details = el("details", "hunter-details");
      details.appendChild(el("summary", "", `Show unchanged (${kept.length})`));
      details.appendChild(buildDiffList(kept));
      section.appendChild(details);
    }
    return section;
  }

  function renderClaims(pkg) {
    const boxes = [];
    if (!pkg.unverified_claims.length) return { node: null, boxes };
    const fieldset = el("fieldset", "hunter-claims");
    const legend = el("legend", "hunter-subtitle", "Unverified claims");
    fieldset.appendChild(legend);
    const countNote = el(
      "p",
      "hunter-hint",
      "Hunter could not trace these to your master resume. Tick each one you can stand behind; Approve unlocks when all are ticked."
    );
    fieldset.appendChild(countNote);
    for (const claim of pkg.unverified_claims) {
      const row = el("div", "hunter-check");
      const box = el("input");
      box.type = "checkbox";
      box.id = `hunter-claim-${claim.id}`;
      box.value = claim.id;
      const label = el("label", "hunter-check-label");
      label.htmlFor = box.id;
      label.append(el("span", "hunter-claim-text", claim.text), el("span", "hunter-hint", humanize(claim.reason)));
      row.append(box, label);
      fieldset.appendChild(row);
      boxes.push(box);
    }
    return { node: fieldset, boxes };
  }

  function revealButton(row) {
    const reveal = button("Show answer", { iconName: "eye", label: `Show answer: ${row.question_text}` });
    reveal.classList.add("admin-btn--sm");
    reveal.addEventListener("click", async () => {
      reveal.disabled = true;
      const result = await send(`${API_BASE}/hunter/answers`);
      if (isDenied(result)) {
        ctx.onDenied?.();
        return;
      }
      if (!result.ok) {
        reveal.disabled = false;
        showMessage(messages, result.message, "error");
        return;
      }
      const items = (result.data?.items || []).filter((answer) => answer.question_key === row.question_key);
      const answer = items.find((item) => item.scope === "global") || items[0];
      const value = el("span", "hunter-answer-value", answer ? formatValue(answer.value) : "No saved answer");
      reveal.replaceWith(value);
    });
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
        badge(SOURCE_LABEL[row.source] || humanize(row.source), SOURCE_VARIANT[row.source] || "muted")
      );
      if (row.required) head.appendChild(badge("Required", "info"));
      item.appendChild(head);
      const body = el("div", "hunter-answer-body");
      if (row.answer_mode === "decline") body.appendChild(el("span", "admin-muted", "Declined to answer"));
      else if (row.sensitivity === "special" || row.masked) {
        body.append(el("span", "hunter-masked", "••••••"), revealButton(row));
      } else if (row.answer_mode === "ask") body.appendChild(el("span", "admin-muted", "You answer this on the form"));
      else body.appendChild(el("span", "hunter-answer-value", formatValue(row.value)));
      item.appendChild(body);
      list.appendChild(item);
    }
    section.appendChild(list);
    return section;
  }

  function renderActions(boxes) {
    const { application, package: pkg, allowed_actions: allowed = [] } = detail;
    const version = application.version;
    const section = el("section", "hunter-review-section hunter-actions");
    section.appendChild(el("h3", "hunter-subtitle", "Next step"));

    if (allowed.includes("approve") && pkg) {
      const approve = button("Approve", { variant: "primary", iconName: "check" });
      approve.id = "hunter-approve";
      const sync = () => {
        approve.disabled = boxes.some((box) => !box.checked);
      };
      boxes.forEach((box) => box.addEventListener("change", sync));
      sync();
      approve.addEventListener("click", () =>
        act(
          `${API_BASE}/hunter/applications/${application.id}/approve`,
          {
            package_sha256: pkg.package_sha256,
            accepted_claims: boxes.filter((box) => box.checked).map((box) => box.value),
            version,
          },
          "Approved. Submit it on the employer's site, then mark it applied."
        )
      );
      section.appendChild(approve);
    }

    if (allowed.includes("tailor")) {
      const form = el("form", "hunter-form hunter-grid");
      const masterDocs = documents.filter((d) => d.kind === "master_resume");
      let masterSelect = null;
      if (masterDocs.length > 0) {
        const defaultMaster =
          application.master_document_id ||
          masterDocs.find((d) => d.active)?.id ||
          masterDocs[0].id;
        masterSelect = select(
          masterDocs.map((d) => [d.id, `${d.label || d.filename}${d.active ? " (Active)" : ""}`]),
          defaultMaster,
          { name: "master_document_id" }
        );
        form.appendChild(field("Base resume", masterSelect));
      }
      const level = select(REWRITE_LEVELS, application.rewrite_level ?? "", { name: "rewrite_level" });
      form.appendChild(field("Rewrite level", level));
      let jd = null;
      if (application.block_reason === "jd_text_required") {
        jd = el("textarea", "hunter-input hunter-textarea");
        jd.name = "jd_text";
        jd.rows = 6;
        jd.minLength = 50;
        jd.maxLength = 200000;
        jd.required = true;
        form.appendChild(
          field("Job description", jd, { hint: "Hunter could not fetch this posting. Paste its description (50 characters or more)." })
        );
      }
      form.appendChild(button(pkg ? "Re-tailor" : "Tailor resume", { variant: pkg ? "quiet" : "primary", iconName: "wand-magic-sparkles", type: "submit" }));
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const body = { version };
        if (masterSelect?.value) body.master_document_id = masterSelect.value;
        if (level.value !== "") body.rewrite_level = Number(level.value);
        if (jd) {
          const text = jd.value.trim();
          if (text.length < 50) {
            showMessage(messages, "Paste at least 50 characters of the job description.", "error");
            jd.focus();
            return;
          }
          body.jd_text = text;
        }
        act(`${API_BASE}/hunter/applications/${application.id}/tailor`, body, "Tailoring started. The card updates when the package is ready.");
      });
      section.appendChild(form);
    }

    const row = el("div", "hunter-action-row");
    if (allowed.includes("applied")) {
      const applied = button("I applied", { variant: "accent", iconName: "paper-plane" });
      applied.addEventListener("click", async () => {
        const ok = await confirmAction({
          title: "Mark as applied?",
          body: "Confirm that you submitted this application on the employer's portal.",
          confirmLabel: "Mark applied",
        });
        if (!ok) return;
        act(`${API_BASE}/hunter/applications/${application.id}/applied`, { version }, "Marked as submitted.");
      });
      row.appendChild(applied);
    }
    if (allowed.includes("outcome")) {
      const available = Array.isArray(detail.allowed_outcomes) && detail.allowed_outcomes.length
        ? OUTCOMES.filter(([val]) => detail.allowed_outcomes.includes(val))
        : OUTCOMES;
      const outcome = select(available.length ? available : OUTCOMES, "responded", { name: "outcome" });
      const record = button("Record outcome", { iconName: "check" });
      record.addEventListener("click", async () => {
        const isFinal = ["rejected", "withdrawn", "offer"].includes(outcome.value);
        if (isFinal) {
          const ok = await confirmAction({
            title: `Record outcome as ${humanize(outcome.value)}?`,
            body: "This moves the application to a closed state.",
            confirmLabel: "Record outcome",
          });
          if (!ok) return;
        }
        act(`${API_BASE}/hunter/applications/${application.id}/outcome`, { outcome: outcome.value, version }, `Outcome recorded: ${humanize(outcome.value)}.`);
      });
      row.append(field("Outcome", outcome, { className: "hunter-field--inline" }), record);
    }
    if (allowed.includes("skip")) {
      const skip = button("Skip", { iconName: "times" });
      skip.addEventListener("click", async () => {
        const ok = await confirmAction({
          title: "Skip this application?",
          body: "Skipped applications are archived and moved to the closed list.",
          confirmLabel: "Skip",
          destructive: true,
        });
        if (!ok) return;
        act(`${API_BASE}/hunter/applications/${application.id}/skip`, { version }, "Skipped.");
      });
      row.appendChild(skip);
    }
    if (row.childNodes.length) section.appendChild(row);
    section.appendChild(messages);
    return section;
  }

  function renderEvents(events) {
    if (!events.length) return null;
    const details = el("details", "hunter-details");
    details.appendChild(el("summary", "", `History (${events.length})`));
    const list = el("ol", "hunter-events");
    for (const event of events) {
      const item = el("li", "");
      const what = event.to_status
        ? `${statusLabel(event.from_status || "new")} → ${statusLabel(event.to_status)}`
        : humanize(event.event_type);
      item.append(timeCell(event.created_at), el("span", "", ` ${what} · ${event.actor}`));
      if (event.reason_code) item.appendChild(el("span", "admin-muted", ` (${blockReasonLabel(event.reason_code)})`));
      list.appendChild(item);
    }
    details.appendChild(list);
    return details;
  }

  function render() {
    const { application, posting, package: pkg, answers_plan: plan = [], events = [] } = detail;
    const title = posting?.title || application.title || "Untitled posting";
    const close_ = button("Close", { iconName: "times", label: "Close the review card" });
    close_.addEventListener("click", close);
    const { node, body } = card({ title, iconName: "briefcase", meta: close_, className: "hunter-review-card" });
    const heading = node.querySelector(".admin-card-title");
    heading.classList.add("hunter-review-title");
    heading.tabIndex = -1;

    const facts = el("p", "hunter-facts");
    facts.append(badge(statusLabel(application.status), application.status === "needs_input" ? "warn" : "info"));
    const company = posting?.company || application.company;
    if (company) facts.appendChild(el("span", "", company));
    facts.appendChild(el("span", "admin-muted", application.target));
    if (application.fit_score !== null && application.fit_score !== undefined) {
      facts.appendChild(el("span", "", `Fit ${application.fit_score}`));
    }
    if (application.ghosted) facts.appendChild(badge("Ghosted", "muted"));
    const href = safeHref(posting?.apply_url || application.apply_url || posting?.canonical_url);
    if (href) {
      const link = el("a", "hunter-link");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(el("span", "", "Open posting"), icon("arrow-up-right-from-square"));
      facts.appendChild(link);
    }
    body.appendChild(facts);
    if (application.status === "needs_input" && application.block_reason) {
      body.appendChild(el("p", "hunter-msg hunter-msg--warn", `Waiting on: ${blockReasonLabel(application.block_reason)}`));
    }

    let claims = { node: null, boxes: [] };
    if (pkg) {
      claims = renderClaims(pkg);
    }
    body.appendChild(renderActions(claims.boxes));
    if (pkg) {
      body.appendChild(renderDiff(pkg));
      if (claims.node) body.appendChild(claims.node);
    } else {
      body.appendChild(el("p", "admin-muted", "No tailored package yet."));
    }
    body.appendChild(renderAnswers(plan));
    const history = renderEvents(events);
    if (history) body.appendChild(history);
    root.replaceChildren(node);
  }

  return { open, close, clear: close, get currentId() { return currentId; } };
}
