/**
 * Dashboard's "Retargeting suggestions" card (R108, R124):
 * `GET /hunter/insights/retargeting` returns the newest two-week report. The
 * card shows its period, then each suggestion's title, detail and evidence as
 * a sentence of counts, with an action and Dismiss
 * (`POST .../{report_id}/dismiss {suggestion_id}`, which answers with the
 * report). Most actions open the tab where the change is made; "Make the
 * winner active" stops the experiment and adopts its leader, after a confirm.
 *
 * Suggestion text comes from deterministic server rules and is written as
 * text, never markup.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, formatDate } from "../admin-ui.js";
import { announce, busy, button, confirmFirst, isDenied, message, send, showMessage } from "./hunter-api.js";
import { RETARGET_ACTIONS, RETARGET_EVIDENCE, RETARGET_RULES, label } from "./hunter-labels.js";

/** Where each action kind is carried out. `adopt_winner` acts in place. */
const ACTION_TABS = {
  edit_search: "searches",
  enable_hide_ghost: "searches",
  favour_title: "searches",
  add_searches: "searches",
  set_rewrite_level: "profile",
  set_auto_min_fit_score: "profile",
};

/** `{submitted: 8, responded: 0}` -> "Based on 8 sent and 0 answered." */
export function evidenceText(evidence) {
  const parts = Object.entries(evidence || {})
    .filter(([, count]) => Number.isFinite(Number(count)))
    .map(([key, count]) => {
      const words = Object.hasOwn(RETARGET_EVIDENCE, key) ? RETARGET_EVIDENCE[key] : label({}, key).toLowerCase();
      return `${Number(count).toLocaleString("en-US")} ${words}`;
    });
  if (!parts.length) return "";
  const joined = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Based on ${joined}.`;
}

/** `ctx`: { onDenied, openTab(tabId), invalidate(tabId) } */
export function createInsights(ctx = {}) {
  let seq = 0;
  const { node, body } = card({
    title: "Retargeting suggestions",
    iconName: "compass",
    className: "hunter-retarget-card",
  });
  const heading = node.querySelector(".admin-card-title");
  heading?.setAttribute("tabindex", "-1");
  const period = el("p", "hunter-hint hunter-retarget-period");
  node.hidden = true;

  function denied() {
    clear();
    ctx.onDenied?.();
  }

  async function dismiss(report, suggestion, slot, btn) {
    const result = await busy(
      btn,
      send(`${API_BASE}/hunter/insights/retargeting/${report.id}/dismiss`, {
        method: "POST",
        json: { suggestion_id: suggestion.id },
      }),
    );
    if (isDenied(result)) return denied();
    if (!result.ok) return showMessage(slot, result.message, "error");
    render(result.data || { ...report, suggestions: [] });
    announce("Suggestion dismissed.", "ok");
    const next = body.querySelector(".hunter-retarget-action, .hunter-retarget-dismiss");
    (next || heading)?.focus();
  }

  async function adopt(suggestion, slot, btn) {
    const confirmed = await confirmFirst({
      destructive: false,
      title: "Stop the experiment and make the winner active?",
      body: "The winning resume becomes your default, and new applications stop alternating between resumes.",
      confirmLabel: "Stop and make active",
    });
    if (!confirmed) return;
    const result = await busy(
      btn,
      send(`${API_BASE}/hunter/experiments/${suggestion.action.target_id}/stop`, {
        method: "POST",
        json: { adopt_winner: true },
      }),
    );
    if (isDenied(result)) return denied();
    if (!result.ok) return showMessage(slot, result.message, "error");
    ctx.invalidate?.("resumes");
    ctx.invalidate?.("pipeline");
    announce("Experiment stopped. The winning resume is now your default.", "ok");
    showMessage(slot, "Done: the winning resume is now your default.", "ok");
  }

  function item(report, suggestion) {
    const row = el("li", "hunter-retarget");
    row.dataset.suggestionId = suggestion.id;
    row.dataset.rule = suggestion.rule;
    const head = el("div", "hunter-retarget-head");
    head.append(el("h3", "hunter-retarget-title", suggestion.title || label(RETARGET_RULES, suggestion.rule)));
    head.appendChild(badge(label(RETARGET_RULES, suggestion.rule), "info"));
    row.appendChild(head);
    if (suggestion.detail) row.appendChild(el("p", "hunter-retarget-detail", suggestion.detail));
    const evidence = evidenceText(suggestion.evidence);
    if (evidence) row.appendChild(el("p", "hunter-hint hunter-retarget-evidence", evidence));

    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const kind = suggestion.action?.kind;
    const title = suggestion.title || "this suggestion";
    if (kind === "adopt_winner" && suggestion.action.target_id) {
      const go = button(label(RETARGET_ACTIONS, kind), { variant: "primary", iconName: "check" });
      go.classList.add("hunter-retarget-action");
      go.addEventListener("click", () => adopt(suggestion, slot, go));
      actions.appendChild(go);
    } else if (kind && Object.hasOwn(ACTION_TABS, kind)) {
      const tab = ACTION_TABS[kind];
      const go = button(label(RETARGET_ACTIONS, kind), {
        variant: "primary",
        iconName: "arrow-up-right-from-square",
        label: `${label(RETARGET_ACTIONS, kind)}: opens ${tab === "profile" ? "Profile" : "Searches"}`,
      });
      go.classList.add("hunter-retarget-action");
      go.addEventListener("click", () => ctx.openTab?.(tab));
      actions.appendChild(go);
    }
    const drop = button("Dismiss", { iconName: "times", label: `Dismiss: ${title}` });
    drop.classList.add("hunter-retarget-dismiss");
    drop.addEventListener("click", () => dismiss(report, suggestion, slot, drop));
    actions.appendChild(drop);
    row.append(actions, slot);
    return row;
  }

  function render(report) {
    node.hidden = false;
    const from = report.period_start ? formatDate(report.period_start, { time: false }) : "";
    const to = report.period_end ? formatDate(report.period_end, { time: false }) : "";
    period.textContent = from && to ? `From ${from} to ${to}. Hunter looks again every two weeks.` : "";
    const suggestions = Array.isArray(report.suggestions) ? report.suggestions : [];
    const parts = [period];
    if (suggestions.length) {
      const list = el("ul", "hunter-list hunter-retarget-list");
      for (const suggestion of suggestions) list.appendChild(item(report, suggestion));
      parts.push(list);
    } else {
      parts.push(emptyState("No suggestions for this period: nothing in your last two weeks stands out.", "compass"));
    }
    const dismissed = Number(report.dismissed_count) || 0;
    if (dismissed) {
      parts.push(el("p", "hunter-hint", `${dismissed} ${dismissed === 1 ? "suggestion" : "suggestions"} dismissed.`));
    }
    body.replaceChildren(...parts);
  }

  async function load() {
    const mine = ++seq;
    const result = await send(`${API_BASE}/hunter/insights/retargeting`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      denied();
      return false;
    }
    if (result.status === 404) {
      // No report route on this server: the card stays out of the way.
      node.hidden = true;
      return false;
    }
    if (!result.ok) {
      node.hidden = false;
      const retry = button("Retry", { iconName: "rotate-right" });
      retry.addEventListener("click", () => load());
      body.replaceChildren(message("Could not load the suggestions.", "error"), retry);
      return false;
    }
    render(result.data || {});
    return true;
  }

  function clear() {
    seq += 1;
    node.hidden = true;
    body.replaceChildren();
  }

  return { node, load, clear };
}
