/**
 * The Pipeline tab: the intake form (drawn by hunter-share.js), the
 * needs-input inbox, the suggestions inbox and the status board, with the
 * approval card (hunter-review.js) opening above the board.
 *
 * `GET /hunter/applications` is read once and grouped by `status` here; the
 * column counts are the server's `counts`, which cover more than the page of
 * items it returns. Suggestions are the status changes Hunter inferred from
 * mail, waiting for a yes or no.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, skeleton } from "../admin-ui.js";
import { button, humanize, isDenied, send } from "./hunter-api.js";
import { createReview } from "./hunter-review.js";
import { blockReasonLabel, statusLabel, statusNextStep, statusTone } from "./hunter-labels.js";

/* Board order: work first, then what is out with employers, then the ends. */
export const STATUS_ORDER = [
  "needs_input",
  "ready_for_review",
  "awaiting_submission",
  "discovered",
  "queued",
  "tailoring",
  "filtered_out",
  "submitted",
  "responded",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
  "skipped",
  "failed",
];

const ACTIONABLE_STATUSES = new Set([
  "needs_input",
  "queued",
  "ready_for_review",
  "awaiting_submission",
]);

/** Items grouped by status, in board order; unknown statuses go last. */
export function groupByStatus(items, counts = {}) {
  const groups = new Map();
  for (const status of STATUS_ORDER) groups.set(status, []);
  for (const item of items) {
    if (!groups.has(item.status)) groups.set(item.status, []);
    groups.get(item.status).push(item);
  }
  return [...groups.entries()]
    .filter(([status, list]) => list.length || counts[status])
    .map(([status, list]) => ({ status, items: list, count: counts[status] ?? list.length }));
}

/** `ctx`: { announce, onDenied, share, selectTab } */
export function createPipeline(root, ctx) {
  let seq = 0;
  const intakeHost = el("div", "hunter-intake-host");
  const reviewHost = el("div", "hunter-review");
  reviewHost.hidden = true;
  const setupHost = el("div", "hunter-setup-host");
  const inboxHost = el("div", "hunter-inboxes");
  const boardHost = el("div", "hunter-board-host");
  let built = false;

  const review = createReview(reviewHost, {
    announce: ctx.announce,
    onDenied: ctx.onDenied,
    onChanged: () => load(),
  });

  function build() {
    if (built) return;
    built = true;
    ctx.share?.renderIntake(intakeHost);
    root.replaceChildren(intakeHost, reviewHost, setupHost, inboxHost, boardHost);
  }

  function openReview(id) {
    review.open(id);
  }

  function itemLabel(item) {
    return item.title || item.company || item.target || "Untitled posting";
  }

  function renderSetupChecklist(setupData) {
    const { node, body } = card({
      title: "Get set up",
      iconName: "list-check",
      className: "hunter-setup-checklist",
    });
    const list = el("ul", "hunter-list");
    const items = [
      {
        title: "Base resume",
        description: "Upload an active base resume for tailoring.",
        done: Boolean(setupData.active_resume),
        tab: "resumes",
      },
      {
        title: "Profile basics",
        description: "Complete your name and contact details.",
        done: Boolean(setupData.profile_ready),
        tab: "profile",
      },
      {
        title: "Key questions",
        description: `Answer core questions (${setupData.core_answers?.answered || 0} of ${setupData.core_answers?.total || 14} answered).`,
        done: (setupData.core_answers?.answered || 0) >= (setupData.core_answers?.total || 14),
        tab: "answers",
      },
      {
        title: "Email (optional)",
        description: "Connect a mailbox to automatically track employer replies.",
        done: Boolean(setupData.mail?.connected),
        tab: "mail",
      },
      {
        title: "First job",
        description: "Paste a job posting link above to track your first application.",
        done: (setupData.applications || 0) > 0,
        tab: null,
      },
    ];

    for (const item of items) {
      const row = el("li", "hunter-list-item hunter-setup-item");
      const text = el("div", "hunter-list-text");
      const titleRow = el("div", "hunter-list-head");
      titleRow.append(
        el("span", "hunter-list-title", item.title),
        badge(item.done ? "Done" : "Pending", item.done ? "ok" : "muted", item.done ? "circle-check" : "circle")
      );
      text.append(titleRow, el("span", "hunter-hint", item.description));
      row.appendChild(text);
      if (!item.done && item.tab) {
        const btn = button(`Open ${item.title}`, {
          iconName: "arrow-right",
          label: `Open ${item.title}`,
        });
        btn.classList.add("admin-btn--sm");
        btn.addEventListener("click", () => ctx.selectTab?.(item.tab));
        row.appendChild(btn);
      }
      list.appendChild(row);
    }
    body.appendChild(list);
    return node;
  }

  function renderNeedsInput(items) {
    const actionable = items.filter((item) => ACTIONABLE_STATUSES.has(item.status));
    const { node, body } = card({ title: "Your next steps", iconName: "hand-pointer", meta: String(actionable.length) });
    node.id = "hunter-needs-input";
    if (!actionable.length) {
      body.appendChild(emptyState("Nothing is waiting on you.", "circle-check"));
      return node;
    }
    const list = el("ul", "hunter-list");
    for (const item of actionable) {
      const row = el("li", "hunter-list-item");
      const text = el("div", "hunter-list-text");
      const titleRow = el("div", "hunter-list-head");
      titleRow.append(
        el("span", "hunter-list-title", itemLabel(item)),
        badge(statusLabel(item.status), statusTone(item.status))
      );
      const hint =
        item.status === "needs_input" && item.block_reason
          ? blockReasonLabel(item.block_reason)
          : statusNextStep(item.status);
      text.append(titleRow, el("span", "hunter-hint", hint));

      let cta = "Open";
      if (item.status === "needs_input") cta = "Provide input";
      else if (item.status === "queued") cta = "Tailor resume";
      else if (item.status === "ready_for_review") cta = "Review package";
      else if (item.status === "awaiting_submission") cta = "View application";

      const open = button(cta, { iconName: "chevron-right", label: `${cta} for ${itemLabel(item)}` });
      open.addEventListener("click", () => openReview(item.id));
      row.append(text, open);
      list.appendChild(row);
    }
    body.appendChild(list);
    return node;
  }

  async function decide(suggestion, verdict) {
    const url =
      verdict === "approve"
        ? `${API_BASE}/hunter/suggestions/${suggestion.id}/approve`
        : `${API_BASE}/hunter/suggestions/${suggestion.id}/decline`;
    const result = await send(url, { method: "POST" });
    if (isDenied(result)) {
      ctx.onDenied?.();
      return;
    }
    if (!result.ok) {
      ctx.announce?.(result.message, "error");
      return;
    }
    ctx.announce?.(verdict === "approve" ? "Suggestion accepted." : "Suggestion dismissed.", "ok");
    await load();
  }

  function renderSuggestions(result) {
    const { node, body } = card({ title: "Suggestions from mail", iconName: "envelope" });
    node.id = "hunter-suggestions";
    if (!result.ok) {
      body.appendChild(emptyState(result.message, "triangle-exclamation"));
      return node;
    }
    const pending = (result.data?.items || []).filter((item) => !item.status || item.status === "pending");
    node.querySelector(".admin-card-head").appendChild(el("span", "admin-card-meta", String(pending.length)));
    if (!pending.length) {
      body.appendChild(emptyState("No suggestions to review.", "circle-check"));
      return node;
    }
    const list = el("ul", "hunter-list");
    for (const suggestion of pending) {
      const row = el("li", "hunter-list-item");
      const text = el("div", "hunter-list-text");
      const name = suggestion.title || suggestion.company || "An application";
      text.append(
        el("span", "hunter-list-title", name),
        el(
          "span",
          "hunter-hint",
          `${statusLabel(suggestion.from_state || "unknown")} → ${statusLabel(suggestion.to_state)} · from ${humanize(suggestion.source)}` +
            (suggestion.confidence !== null && suggestion.confidence !== undefined
              ? ` · ${Math.round(Number(suggestion.confidence) * 100)}% sure`
              : "")
        )
      );
      const actions = el("div", "hunter-action-row");
      const yes = button("Accept", { variant: "primary", iconName: "check", label: `Accept suggestion for ${name}` });
      yes.addEventListener("click", () => decide(suggestion, "approve"));
      const no = button("Dismiss", { iconName: "times", label: `Dismiss suggestion for ${name}` });
      no.addEventListener("click", () => decide(suggestion, "decline"));
      actions.append(yes, no);
      row.append(text, actions);
      list.appendChild(row);
    }
    body.appendChild(list);
    return node;
  }

  function renderBoard(data) {
    const items = data.items || [];
    const counts = data.counts || {};
    const total = Object.values(counts).reduce((sum, value) => sum + Number(value || 0), 0) || items.length;
    const { node, body } = card({ title: "Status board", iconName: "table-list", meta: `${total} tracked` });
    node.id = "hunter-board";
    const groups = groupByStatus(items, counts);
    if (!groups.length) {
      body.appendChild(emptyState("No applications yet. Add a job link above.", "briefcase"));
      return node;
    }
    const board = el("div", "hunter-board");
    for (const group of groups) {
      const column = el("section", "hunter-column");
      column.dataset.status = group.status;
      const head = el("h3", "hunter-column-title");
      head.append(el("span", "", statusLabel(group.status)), el("span", "hunter-count", String(group.count)));
      column.appendChild(head);
      const list = el("ul", "hunter-column-list");
      for (const item of group.items) {
        const entry = el("li", "hunter-tile");
        const open = el("button", "hunter-tile-btn");
        open.type = "button";
        open.append(el("span", "hunter-tile-title", itemLabel(item)));
        if (item.company && item.title) open.appendChild(el("span", "hunter-tile-meta", item.company));
        const tags = el("span", "hunter-tile-tags");
        tags.appendChild(badge(statusLabel(item.status), statusTone(item.status)));
        if (item.fit_score !== null && item.fit_score !== undefined) tags.appendChild(badge(`Fit ${item.fit_score}`, "info"));
        if (item.ghosted) tags.appendChild(badge("Ghosted", "muted"));
        open.appendChild(tags);
        open.addEventListener("click", () => openReview(item.id));
        entry.appendChild(open);
        list.appendChild(entry);
      }
      column.appendChild(list);
      board.appendChild(column);
    }
    body.appendChild(board);
    return node;
  }

  async function load() {
    build();
    const mine = ++seq;
    if (!boardHost.childNodes.length) boardHost.replaceChildren(skeleton(4));
    const [setup, applications, suggestions] = await Promise.all([
      send(`${API_BASE}/hunter/setup`),
      send(`${API_BASE}/hunter/applications`),
      send(`${API_BASE}/hunter/suggestions`),
    ]);
    if (mine !== seq) return false;
    if (isDenied(setup) || isDenied(applications) || isDenied(suggestions)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!applications.ok) {
      setupHost.replaceChildren();
      inboxHost.replaceChildren();
      boardHost.replaceChildren(failureCard("Status board", "table-list", () => load()));
      return false;
    }
    if (setup.ok && setup.data) {
      const s = setup.data;
      const isComplete =
        Boolean(s.active_resume) &&
        Boolean(s.profile_ready) &&
        (s.core_answers?.answered || 0) >= (s.core_answers?.total || 14) &&
        (s.applications || 0) > 0;
      if (!isComplete) {
        setupHost.replaceChildren(renderSetupChecklist(s));
      } else {
        setupHost.replaceChildren();
      }
    } else {
      setupHost.replaceChildren();
    }
    inboxHost.replaceChildren(renderNeedsInput(applications.data.items || []), renderSuggestions(suggestions));
    boardHost.replaceChildren(renderBoard(applications.data));
    return true;
  }

  function clear() {
    seq += 1;
    review.close();
    intakeHost.replaceChildren();
    setupHost.replaceChildren();
    inboxHost.replaceChildren();
    boardHost.replaceChildren();
    root.replaceChildren();
    built = false;
  }

  return { load, clear, openReview };
}
