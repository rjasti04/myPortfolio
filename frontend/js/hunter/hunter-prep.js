/**
 * The Prep tab (R123, `#prep`): interview practice and cited company briefs
 * for one of the user's applications.
 *
 * Choose an application (`GET /hunter/applications`), then:
 *
 * - **Practice sessions** (`/hunter/prep/sessions`): start one of a kind and
 *   length, answer one question at a time in a labelled textarea, read the
 *   feedback (strengths, what to improve, a 1-5 score and an outline hint),
 *   and finish for the summary. The answers are the user's own; Hunter never
 *   writes one, and nothing here listens or streams (R114).
 * - **Company brief** (`/hunter/prep/briefs`): build one from the job
 *   description, up to five notes the user pastes (a note's link is a label,
 *   never fetched) and, if ticked, the company's Wikipedia summary. Each point
 *   names its source ("[S1] Job description"); activating the citation shows
 *   the quoted words highlighted in that source's stored text.
 *
 * `choose(applicationId)` opens the tab with that application chosen. Every
 * value the user or the server wrote reaches the page through `textContent`.
 * Nothing is stored in the browser.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, formatDate, icon, skeleton } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  field,
  input,
  isDenied,
  nextId,
  safeHref,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import { dismissibleNote } from "./hunter-ui.js";
import { BRIEF_SOURCE_KINDS, PREP_KINDS, label } from "./hunter-labels.js";

export const NOTE =
  "Practice for an interview: Hunter asks questions from the job posting and gives feedback on answers you write yourself. It never writes an answer for you, and it is not for use during a real interview.";

const MAX_NOTES = 5;
const COUNTS = [3, 4, 5, 6, 7, 8];
const SLOW = "This asks the AI and can take up to a minute.";

function appName(app) {
  const title = (app.title || "").trim();
  const company = (app.company || "").trim();
  if (title && company) return `${title} · ${company}`;
  return title || (company ? `Job at ${company}` : "Untitled job");
}

function scoreText(score) {
  return score === null || score === undefined ? "—" : `${Number(score).toFixed(1).replace(/\.0$/, "")} of 5`;
}

/** "[S1] Job description", "[S2] Your note: Glassdoor", "[S3] Wikipedia". */
export function sourceLabel(source, id = source?.id) {
  if (!source) return `[${id}]`;
  const kind = label(BRIEF_SOURCE_KINDS, source.kind);
  const title = (source.title || "").trim();
  return source.kind === "note" && title ? `[${source.id}] ${kind}: ${title}` : `[${source.id}] ${kind}`;
}

/**
 * Where `quote` sits in `text`, matched as the server's citation check does
 * (case and runs of whitespace folded), with up to `radius` characters each
 * side. `{ before, match, after }`, or null when it is not there.
 */
export function quoteWindow(text, quote, radius = 240) {
  const words = String(quote || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length || !text) return null;
  const pattern = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "i");
  const found = pattern.exec(text);
  if (!found) return null;
  const at = found.index;
  const end = at + found[0].length;
  const from = Math.max(0, at - radius);
  const to = Math.min(text.length, end + radius);
  return {
    before: `${from > 0 ? "…" : ""}${text.slice(from, at)}`,
    match: found[0],
    after: `${text.slice(end, to)}${to < text.length ? "…" : ""}`,
  };
}

/** `ctx`: { announce, onDenied } */
export function createPrep(root, ctx = {}) {
  let seq = 0;
  let appSeq = 0;
  let loadedOnce = false;
  let apps = null;
  let appId = "";
  let sessions = [];
  let briefs = [];
  let session = null;
  let questionAt = 0;
  let brief = null;
  let pendingFocus = false;
  const practiceHost = el("div", "hunter-prep-practice");
  const briefHost = el("div", "hunter-prep-brief");
  const say = (text, tone = "ok") => (ctx.announce || announce)(text, tone);

  function denied() {
    clear();
    ctx.onDenied?.();
  }

  async function request(url, options, slot, form = null) {
    const result = await send(url, { ...options, form });
    if (isDenied(result)) {
      denied();
      return null;
    }
    if (!result.ok) {
      showMessage(slot, result.message, "error");
      return null;
    }
    return result;
  }

  function focusHeading(host) {
    const heading = host.querySelector(".admin-card-title, .hunter-prep-heading");
    if (!heading) return;
    if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
    heading.focus();
  }

  // --- Practice sessions --------------------------------------------------------

  function renderFeedback(turn) {
    const box = el("div", "hunter-prep-feedback");
    box.setAttribute("aria-label", "Feedback on your answer");
    box.setAttribute("role", "group");
    const feedback = turn.feedback || {};
    box.appendChild(el("p", "hunter-prep-score", `Score: ${scoreText(feedback.score)}`));
    const list = (title, items) => {
      if (!items?.length) return;
      box.appendChild(el("p", "hunter-label", title));
      const ul = el("ul", "hunter-prep-points");
      for (const item of items) ul.appendChild(el("li", "", item));
      box.appendChild(ul);
    };
    list("Strengths", feedback.strengths);
    list("To improve", feedback.improvements);
    if (feedback.outline_hint) {
      const starHead = el("div", "hunter-prep-star-head");
      starHead.append(el("span", "hunter-label", "Outline to try (STAR)"), badge("STAR Method", "info"));
      box.append(starHead, el("p", "hunter-prep-hint", feedback.outline_hint));
    }
    return box;
  }

  function renderSummary(summary) {
    const box = el("div", "hunter-prep-summary");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Practice summary");
    box.appendChild(el("p", "hunter-list-title", "Practice summary"));
    box.appendChild(
      el(
        "p",
        "",
        `You answered ${summary.answered} of ${summary.question_count} questions. Mean score: ${scoreText(summary.mean_score)}.`,
      ),
    );
    if (summary.weakest_competency) box.appendChild(el("p", "", `Work on next: ${summary.weakest_competency}.`));
    return box;
  }

  function sessionView() {
    const questions = session.questions || [];
    const question = questions[questionAt];
    const turns = new Map((session.turns || []).map((turn) => [turn.question_id, turn]));
    const done = session.status === "completed";
    const { node, body } = card({
      title: `Practice: ${label(PREP_KINDS, session.kind)} interview`,
      iconName: "dumbbell",
      meta: done ? badge("Completed", "ok") : badge("In progress", "info"),
    });
    node.id = "hunter-prep-session";
    if (done && session.summary) body.appendChild(renderSummary(session.summary));
    const slot = el("div", "hunter-msg-slot");

    if (question) {
      const position = el(
        "p",
        "hunter-hint",
        `Question ${questionAt + 1} of ${questions.length} · ${turns.size} answered`,
      );
      const text = el("p", "hunter-prep-question hunter-prep-heading", question.text);
      text.id = nextId("hunter-prep-question");
      body.append(position, text);
      if (question.competency) body.appendChild(el("p", "admin-muted", `Competency: ${question.competency}`));
      const turn = turns.get(question.id);
      if (done) {
        if (turn) body.append(el("p", "hunter-label", "Your answer"), el("p", "hunter-prep-answer", turn.answer));
      } else {
        const form = el("form", "hunter-form hunter-prep-answer-form");
        form.noValidate = true;
        const answer = el("textarea", "hunter-input hunter-textarea");
        answer.name = "answer";
        answer.rows = 8;
        answer.maxLength = 4000;
        answer.value = turn?.answer || "";
        const answerField = field("Your answer", answer, {
          hint: "In your own words, at most 4,000 characters. Answering again replaces the feedback.",
        });
        answer.setAttribute("aria-describedby", `${answer.getAttribute("aria-describedby")} ${text.id}`);
        const submit = button(turn ? "Get new feedback" : "Get feedback", {
          variant: "primary",
          iconName: "check",
          type: "submit",
        });
        form.append(answerField, el("p", "hunter-hint", SLOW), submit);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          showMessage(slot, "");
          answer.removeAttribute("aria-invalid");
          const value = answer.value.trim();
          if (!value) {
            answer.setAttribute("aria-invalid", "true");
            showMessage(slot, "Write your answer first.", "error");
            answer.focus();
            return;
          }
          busy(submit, async () => {
            const result = await request(
              `${API_BASE}/hunter/prep/sessions/${encodeURIComponent(session.id)}/answers`,
              { method: "POST", json: { question_id: question.id, answer: value } },
              slot,
              form,
            );
            if (!result) return;
            const others = (session.turns || []).filter((item) => item.question_id !== question.id);
            session = { ...session, turns: [...others, result.data] };
            say(`Feedback ready: ${scoreText(result.data?.feedback?.score)}.`);
            renderPractice();
            practiceHost.querySelector(".hunter-prep-feedback")?.focus();
          });
        });
        body.appendChild(form);
      }
      body.appendChild(slot);
      if (turn) {
        const feedback = renderFeedback(turn);
        feedback.tabIndex = -1;
        body.appendChild(feedback);
      }
    } else {
      body.append(el("p", "admin-muted", "This session has no questions."), slot);
    }

    const nav = el("div", "hunter-action-row");
    if (questionAt > 0) {
      const prev = button("Previous question", { iconName: "chevron-left" });
      prev.addEventListener("click", () => {
        questionAt -= 1;
        renderPractice();
        focusHeading(practiceHost);
      });
      nav.appendChild(prev);
    }
    if (questionAt < questions.length - 1) {
      const next = button("Next question", { iconName: "chevron-right" });
      next.addEventListener("click", () => {
        questionAt += 1;
        renderPractice();
        focusHeading(practiceHost);
      });
      nav.appendChild(next);
    }
    if (!done) {
      const finish = button("Finish practice", { variant: "accent", iconName: "circle-check" });
      finish.addEventListener("click", () =>
        busy(finish, async () => {
          showMessage(slot, "");
          const result = await request(
            `${API_BASE}/hunter/prep/sessions/${encodeURIComponent(session.id)}/complete`,
            { method: "POST" },
            slot,
          );
          if (!result) return;
          session = { ...session, status: "completed", summary: result.data };
          say("Practice finished. Your summary is shown.");
          await loadLists();
          const summary = practiceHost.querySelector(".hunter-prep-summary");
          if (summary) {
            summary.tabIndex = -1;
            summary.focus();
          }
        }),
      );
      nav.appendChild(finish);
    }
    const back = button("All practice sessions", { iconName: "arrow-left" });
    back.addEventListener("click", () => {
      session = null;
      renderPractice();
      focusHeading(practiceHost);
    });
    nav.appendChild(back);
    body.appendChild(nav);
    return node;
  }

  async function openSession(id, btn, slot) {
    await busy(btn, async () => {
      const result = await request(`${API_BASE}/hunter/prep/sessions/${encodeURIComponent(id)}`, {}, slot);
      if (!result) return;
      session = result.data;
      const answered = new Set((session.turns || []).map((turn) => turn.question_id));
      const next = (session.questions || []).findIndex((question) => !answered.has(question.id));
      questionAt = next < 0 ? 0 : next;
      renderPractice();
      focusHeading(practiceHost);
    });
  }

  function sessionsCard() {
    const { node, body } = card({ title: "Practice sessions", iconName: "dumbbell", meta: String(sessions.length) });
    node.id = "hunter-prep-sessions";
    if (!sessions.length) {
      body.appendChild(emptyState("No practice sessions for this application yet.", "dumbbell"));
    } else {
      const list = el("ul", "hunter-list");
      for (const item of sessions) {
        const row = el("li", "hunter-list-item");
        row.dataset.sessionId = item.id;
        const name = `${label(PREP_KINDS, item.kind)} practice`;
        const text = el("div", "hunter-list-text");
        const title = el("span", "hunter-list-title", name);
        title.appendChild(item.status === "completed" ? badge("Completed", "ok") : badge("In progress", "info"));
        const facts = [`${item.answered} of ${item.question_count} answered`];
        if (item.mean_score !== null && item.mean_score !== undefined)
          facts.push(`mean score ${scoreText(item.mean_score)}`);
        facts.push(formatDate(item.created_at, { time: false }));
        text.append(title, el("span", "hunter-hint", facts.join(" · ")));
        const slot = el("div", "hunter-msg-slot");
        const actions = el("div", "hunter-action-row");
        const open = button(item.status === "completed" ? "Review" : "Continue", {
          iconName: "play",
          label: `${item.status === "completed" ? "Review" : "Continue"} ${name} from ${formatDate(item.created_at, { time: false })}`,
        });
        open.addEventListener("click", () => openSession(item.id, open, slot));
        const del = button("Delete", {
          variant: "danger",
          iconName: "trash-can",
          label: `Delete ${name} from ${formatDate(item.created_at, { time: false })}`,
        });
        del.addEventListener("click", async () => {
          showMessage(slot, "");
          const confirmed = await confirmFirst({
            title: `Delete this ${name.toLowerCase()} session?`,
            body: "Its questions, your answers and the feedback go.",
            confirmLabel: "Delete session",
          });
          if (!confirmed) return;
          await busy(del, async () => {
            const result = await request(
              `${API_BASE}/hunter/prep/sessions/${encodeURIComponent(item.id)}`,
              { method: "DELETE" },
              slot,
            );
            if (!result) return;
            say("Practice session deleted.");
            await loadLists();
            focusHeading(practiceHost);
          });
        });
        actions.append(open, del);
        row.append(text, actions, slot);
        list.appendChild(row);
      }
      body.appendChild(list);
    }

    const form = el("form", "hunter-form hunter-form--inline hunter-prep-start");
    form.noValidate = true;
    const kind = select(Object.entries(PREP_KINDS), "behavioral", { name: "kind" });
    const count = select(
      COUNTS.map((num) => [num, `${num} questions`]),
      5,
      { name: "question_count" },
    );
    const start = button("Start practice", { variant: "primary", iconName: "play", type: "submit" });
    const slot = el("div", "hunter-msg-slot");
    form.append(field("Kind of interview", kind), field("Length", count), start);
    body.append(el("h3", "hunter-subheading", "Start a practice session"), form, el("p", "hunter-hint", SLOW), slot);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      showMessage(slot, "");
      busy(start, async () => {
        const result = await request(
          `${API_BASE}/hunter/prep/sessions`,
          { method: "POST", json: { application_id: appId, kind: kind.value, question_count: Number(count.value) } },
          slot,
          form,
        );
        if (!result) return;
        session = result.data;
        questionAt = 0;
        say("Practice started. The first question is shown.");
        await loadLists();
        focusHeading(practiceHost);
      });
    });
    return node;
  }

  function renderPractice() {
    practiceHost.replaceChildren(session ? sessionView() : sessionsCard());
  }

  // --- Company briefs -------------------------------------------------------------

  function citation(bullet, sources) {
    const source = sources.get(bullet.source_id);
    const wrap = el("span", "hunter-cite");
    const panel = el("div", "hunter-cite-context");
    panel.id = nextId("hunter-cite");
    panel.hidden = true;
    const cite = el("button", "hunter-cite-button", sourceLabel(source, bullet.source_id));
    cite.type = "button";
    cite.setAttribute("aria-expanded", "false");
    cite.setAttribute("aria-controls", panel.id);
    cite.setAttribute("aria-label", `Show the quote in ${sourceLabel(source, bullet.source_id)}`);
    cite.addEventListener("click", () => {
      const open = panel.hidden;
      panel.hidden = !open;
      cite.setAttribute("aria-expanded", String(open));
      if (!open) {
        panel.replaceChildren();
        return;
      }
      const head = el("p", "hunter-hint", `From ${sourceLabel(source, bullet.source_id)}`);
      const href = source?.url ? safeHref(source.url) : null;
      if (href && href.startsWith("https:")) {
        const link = el("a", "hunter-link");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.append(el("span", "", "Open source"), icon("arrow-up-right-from-square"));
        head.append(" ", link);
      }
      const view = quoteWindow(source?.text || "", bullet.quote);
      const text = el("blockquote", "hunter-cite-text");
      if (view) {
        text.append(view.before, el("mark", "hunter-cite-mark", view.match), view.after);
      } else {
        text.appendChild(el("mark", "hunter-cite-mark", bullet.quote || ""));
      }
      panel.replaceChildren(head, text);
      if (!view) panel.appendChild(el("p", "admin-muted", "The surrounding text is not available for this quote."));
    });
    wrap.append(" ", cite);
    return { wrap, panel };
  }

  function briefView() {
    const title = brief.company_name ? `Company brief: ${brief.company_name}` : "Company brief";
    const { node, body } = card({ title, iconName: "file-lines", meta: formatDate(brief.created_at, { time: false }) });
    node.id = "hunter-prep-brief";
    const sources = new Map((brief.sources || []).map((source) => [source.id, source]));
    if (brief.status === "empty" || !(brief.sections || []).length) {
      body.appendChild(
        el(
          "p",
          "hunter-msg hunter-msg--warn",
          "No point in this brief could be traced to its sources, so there is nothing to show. Add a note with what you know about the company and build it again.",
        ),
      );
    }
    if (brief.dropped) {
      body.appendChild(
        el(
          "p",
          "hunter-hint",
          `${brief.dropped} point${brief.dropped === 1 ? " was" : "s were"} left out because the quote could not be found in its source.`,
        ),
      );
    }
    for (const section of brief.sections || []) {
      body.appendChild(el("h3", "hunter-subheading", section.heading));
      const list = el("ul", "hunter-brief-points");
      for (const bullet of section.bullets || []) {
        const item = el("li", "hunter-brief-point");
        const { wrap, panel } = citation(bullet, sources);
        item.append(el("span", "", bullet.text), wrap, panel);
        list.appendChild(item);
      }
      body.appendChild(list);
    }
    if (sources.size) {
      const details = el("details", "hunter-details");
      details.appendChild(el("summary", "", `Sources (${sources.size})`));
      const list = el("ul", "hunter-brief-sources");
      for (const source of sources.values()) list.appendChild(el("li", "", sourceLabel(source)));
      details.appendChild(list);
      body.appendChild(details);
    }
    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const back = button("All briefs", { iconName: "arrow-left" });
    back.addEventListener("click", () => {
      brief = null;
      renderBriefs();
      focusHeading(briefHost);
    });
    const del = button("Delete brief", { variant: "danger", iconName: "trash-can" });
    del.addEventListener("click", () => deleteBrief(brief.id, del, slot));
    actions.append(back, del);
    body.append(actions, slot);
    return node;
  }

  async function deleteBrief(id, btn, slot) {
    showMessage(slot, "");
    const confirmed = await confirmFirst({
      title: "Delete this brief?",
      body: "The brief and its stored sources go.",
      confirmLabel: "Delete brief",
    });
    if (!confirmed) return;
    await busy(btn, async () => {
      const result = await request(
        `${API_BASE}/hunter/prep/briefs/${encodeURIComponent(id)}`,
        { method: "DELETE" },
        slot,
      );
      if (!result) return;
      if (brief?.id === id) brief = null;
      say("Brief deleted.");
      await loadLists();
      focusHeading(briefHost);
    });
  }

  /** Up to five pasted notes: title, text and an optional https link. */
  function notesEditor() {
    const group = el("fieldset", "hunter-fieldset hunter-brief-notes");
    group.appendChild(el("legend", "hunter-label", "Your notes (optional)"));
    group.appendChild(
      el(
        "p",
        "hunter-hint",
        "Paste what you know about the company: an article, the careers page, your own notes. A link is kept as a label; Hunter never opens it.",
      ),
    );
    const list = el("div", "hunter-brief-note-rows");
    const add = button("Add a note", { iconName: "plus" });
    group.append(list, add);
    const rows = [];
    const renumber = () => {
      rows.forEach((row, index) => {
        row.legend.textContent = `Note ${index + 1}`;
        row.remove.setAttribute("aria-label", `Remove note ${index + 1}`);
      });
      add.hidden = rows.length >= MAX_NOTES;
    };
    const addRow = () => {
      if (rows.length >= MAX_NOTES) return null;
      const node = el("fieldset", "hunter-fieldset hunter-brief-note");
      const legend = el("legend", "hunter-label");
      const title = input("text", { name: "note_title", maxlength: 120, autocomplete: "off" });
      const text = el("textarea", "hunter-input hunter-textarea");
      text.name = "note_text";
      text.rows = 4;
      text.maxLength = 8000;
      const url = input("url", { name: "note_url", maxlength: 500, autocomplete: "off", placeholder: "https://" });
      const remove = button("Remove", { iconName: "times" });
      node.append(
        legend,
        field("Title", title),
        field("Text", text, { hint: "At most 8,000 characters." }),
        field("Link", url, { hint: "Optional, https only." }),
        remove,
      );
      const row = { node, legend, title, text, url, remove };
      remove.addEventListener("click", () => {
        const at = rows.indexOf(row);
        rows.splice(at, 1);
        node.remove();
        renumber();
        (rows[at]?.title || rows[at - 1]?.title || add).focus();
      });
      rows.push(row);
      list.appendChild(node);
      renumber();
      return row;
    };
    add.addEventListener("click", () => addRow()?.title.focus());

    /** The notes, or null after marking and focusing the first problem. */
    function read(slot) {
      const notes = [];
      for (const row of rows) {
        for (const control of [row.title, row.text, row.url]) control.removeAttribute("aria-invalid");
        const title = row.title.value.trim();
        const text = row.text.value.trim();
        const url = row.url.value.trim();
        if (!title && !text && !url) continue;
        const bad = (control, why) => {
          control.setAttribute("aria-invalid", "true");
          showMessage(slot, `${row.legend.textContent}: ${why}`, "error");
          control.focus();
          return null;
        };
        if (!title) return bad(row.title, "give it a title.");
        if (!text) return bad(row.text, "paste its text.");
        if (url && !/^https:\/\/[^\s]+$/i.test(url)) return bad(row.url, "use an https link, or leave it empty.");
        notes.push(url ? { title, text, url } : { title, text });
      }
      return notes;
    }
    return { node: group, read };
  }

  function briefsCard() {
    const { node, body } = card({ title: "Company brief", iconName: "file-lines", meta: String(briefs.length) });
    node.id = "hunter-prep-briefs";
    if (!briefs.length) {
      body.appendChild(emptyState("No brief for this application yet.", "file-lines"));
    } else {
      const list = el("ul", "hunter-list");
      for (const item of briefs) {
        const row = el("li", "hunter-list-item");
        const when = formatDate(item.created_at, { time: false });
        const name = item.company_name ? `Brief: ${item.company_name}` : "Brief";
        const text = el("div", "hunter-list-text");
        const facts =
          item.status === "empty"
            ? "Nothing could be cited"
            : `${item.bullets} cited point${item.bullets === 1 ? "" : "s"}`;
        text.append(el("span", "hunter-list-title", name), el("span", "hunter-hint", `${facts} · ${when}`));
        const slot = el("div", "hunter-msg-slot");
        const actions = el("div", "hunter-action-row");
        const open = button("Open", { iconName: "file-lines", label: `Open ${name} from ${when}` });
        open.addEventListener("click", () =>
          busy(open, async () => {
            const result = await request(`${API_BASE}/hunter/prep/briefs/${encodeURIComponent(item.id)}`, {}, slot);
            if (!result) return;
            brief = result.data;
            renderBriefs();
            focusHeading(briefHost);
          }),
        );
        const del = button("Delete", {
          variant: "danger",
          iconName: "trash-can",
          label: `Delete ${name} from ${when}`,
        });
        del.addEventListener("click", () => deleteBrief(item.id, del, slot));
        actions.append(open, del);
        row.append(text, actions, slot);
        list.appendChild(row);
      }
      body.appendChild(list);
    }

    const form = el("form", "hunter-form hunter-brief-form");
    form.noValidate = true;
    const notes = notesEditor();
    const wiki = el("input");
    wiki.type = "checkbox";
    wiki.name = "include_wikipedia";
    wiki.checked = true;
    wiki.id = nextId("hunter-brief-wiki");
    const wikiLabel = el("label", "hunter-check-label", "Include the company's Wikipedia summary");
    wikiLabel.htmlFor = wiki.id;
    const wikiRow = el("span", "hunter-check");
    wikiRow.append(wiki, wikiLabel);
    const slot = el("div", "hunter-msg-slot");
    const build = button("Build brief", { variant: "primary", iconName: "wand-magic-sparkles", type: "submit" });
    form.append(
      notes.node,
      wikiRow,
      el("p", "hunter-hint", `Every point cites the job description, one of your notes or Wikipedia. ${SLOW}`),
      slot,
      build,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      showMessage(slot, "");
      const pasted = notes.read(slot);
      if (!pasted) return;
      busy(build, async () => {
        const json = { application_id: appId, include_wikipedia: wiki.checked };
        if (pasted.length) json.notes = pasted;
        const result = await request(`${API_BASE}/hunter/prep/briefs`, { method: "POST", json }, slot, form);
        if (!result) return;
        brief = result.data;
        say(brief?.status === "empty" ? "The brief is built, but nothing in it could be cited." : "Brief ready.");
        await loadLists();
        focusHeading(briefHost);
      });
    });
    body.append(el("h3", "hunter-subheading", "Build a brief"), form);
    return node;
  }

  function renderBriefs() {
    briefHost.replaceChildren(brief ? briefView() : briefsCard());
  }

  // --- The application, and loading --------------------------------------------

  function chooser() {
    const { node, body } = card({ title: "Prepare for an application", iconName: "briefcase" });
    node.id = "hunter-prep-choose";
    const options = [["", "Choose an application"], ...(apps || []).map((app) => [app.id, appName(app)])];
    if (appId && !(apps || []).some((app) => String(app.id) === String(appId)))
      options.push([appId, "This application"]);
    const picker = select(options, appId, { name: "application_id" });
    picker.id = "hunter-prep-application";
    picker.addEventListener("change", () => choose(picker.value, { focus: false }));
    body.appendChild(field("Application", picker, { hint: "Practice sessions and briefs belong to one application." }));
    if (!(apps || []).length) body.appendChild(el("p", "admin-muted", "No applications yet. Add a job on Home first."));
    return node;
  }

  function render() {
    const note = el("p", "hunter-searches-note");
    note.setAttribute("role", "note");
    note.append(icon("circle-info"), el("span", "hunter-note-text", NOTE));
    dismissibleNote(note, "prep");
    const parts = [note, chooser()];
    if (appId) parts.push(practiceHost, briefHost);
    root.replaceChildren(...parts);
  }

  /** The chosen application's sessions and briefs. */
  async function loadLists() {
    const mine = ++appSeq;
    const id = appId;
    const query = `application_id=${encodeURIComponent(id)}`;
    const [sessionsResult, briefsResult] = await Promise.all([
      send(`${API_BASE}/hunter/prep/sessions?${query}`),
      send(`${API_BASE}/hunter/prep/briefs?${query}`),
    ]);
    if (mine !== appSeq || id !== appId) return false;
    if (isDenied(sessionsResult) || isDenied(briefsResult)) {
      denied();
      return false;
    }
    sessions = sessionsResult.ok ? sessionsResult.data?.items || [] : [];
    briefs = briefsResult.ok ? briefsResult.data?.items || [] : [];
    if (sessionsResult.ok) renderPractice();
    else practiceHost.replaceChildren(failureCard("Practice sessions", "dumbbell", () => loadLists()));
    if (briefsResult.ok) renderBriefs();
    else briefHost.replaceChildren(failureCard("Company brief", "file-lines", () => loadLists()));
    return sessionsResult.ok && briefsResult.ok;
  }

  async function load() {
    const mine = ++seq;
    loadedOnce = true;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const result = await send(`${API_BASE}/hunter/applications`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      denied();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Prep", "dumbbell", () => load()));
      return false;
    }
    apps = result.data?.items || [];
    render();
    if (!appId) return true;
    const loaded = await loadLists();
    if (pendingFocus) {
      pendingFocus = false;
      focusHeading(practiceHost);
    }
    return loaded;
  }

  /** Choose application `id`. Before the first load it is remembered for it. */
  async function choose(id, { focus = true } = {}) {
    const next = id ? String(id) : "";
    if (next !== appId) {
      appId = next;
      session = null;
      brief = null;
      sessions = [];
      briefs = [];
      practiceHost.replaceChildren();
      briefHost.replaceChildren();
    }
    if (!loadedOnce || !apps) {
      pendingFocus = focus && Boolean(next);
      return true;
    }
    render();
    if (focus) root.querySelector("#hunter-prep-application")?.focus();
    if (!appId) return true;
    const loaded = await loadLists();
    if (focus) focusHeading(practiceHost);
    return loaded;
  }

  function clear() {
    seq += 1;
    appSeq += 1;
    loadedOnce = false;
    apps = null;
    appId = "";
    sessions = [];
    briefs = [];
    session = null;
    brief = null;
    questionAt = 0;
    pendingFocus = false;
    practiceHost.replaceChildren();
    briefHost.replaceChildren();
    root.replaceChildren();
  }

  return { load, clear, choose };
}
