/**
 * Small patterns more than one Hunter tab draws the same way.
 *
 * - `dismissibleNote(node, key)`: an explanatory note (Resumes, Searches,
 *   Network, Prep) gets a Dismiss button, and a dismissed note stays hidden.
 *   The dismissed keys are the one thing Hunter keeps in web storage
 *   (`localStorage["hunter.notes.dismissed"]`, a JSON list of note names -
 *   never data). Every access is in try/catch: with storage blocked or
 *   throwing the note still renders, and a dismissal lasts for the session.
 *   The Email and Vault operator-access notices never use this: they stay
 *   visible (docs/SECURITY.md).
 * - `fitBadge(score)`: "Fit N/100", toned by band, with the meaning spelled
 *   out in `title` and for a screen reader. Home's table and the board
 *   cards share it.
 * - `emptyWithAdd()`: the empty state's "Add ..." button, which opens the
 *   tab's closed add <details> (placed after its list card) and focuses its
 *   first field (Searches, Network, Vault).
 */

import { el, emptyState, icon } from "../admin-ui.js";
import { announce, button } from "./hunter-api.js";

export const NOTES_KEY = "hunter.notes.dismissed";

/* Dismissals seen this session, so a note stays hidden on the next render
   even when storage refused the write. */
const dismissedHere = new Set();

function readDismissed() {
  try {
    const raw = window.localStorage.getItem(NOTES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** True once `key`'s note has been dismissed. */
export function isNoteDismissed(key) {
  return dismissedHere.has(key) || readDismissed().includes(key);
}

/** Remembers `key` as dismissed; a storage failure only loses the memory. */
export function dismissNote(key) {
  dismissedHere.add(key);
  try {
    const list = readDismissed();
    if (!list.includes(key)) list.push(key);
    window.localStorage.setItem(NOTES_KEY, JSON.stringify(list));
  } catch {
    // Blocked or full storage: hidden for this session only.
  }
}

/**
 * Gives `node` (a note already built by its tab) a Dismiss button, or hides
 * it when `key` was dismissed before. Focus goes to the tab panel once the
 * note is gone, so it is not dropped on the page body.
 */
export function dismissibleNote(node, key) {
  node.classList.add("hunter-note");
  node.dataset.noteKey = key;
  if (isNoteDismissed(key)) {
    node.hidden = true;
    return node;
  }
  const close = el("button", "admin-btn admin-btn--quiet admin-btn--icon hunter-note-dismiss");
  close.type = "button";
  close.title = "Dismiss";
  close.setAttribute("aria-label", "Hide this note");
  close.appendChild(icon("times"));
  close.addEventListener("click", () => {
    const panel = node.closest('[role="tabpanel"]');
    dismissNote(key);
    node.hidden = true;
    close.remove();
    if (panel) panel.focus();
    announce("Note hidden.");
  });
  node.appendChild(close);
  return node;
}

/* --- Fit score ------------------------------------------------------------ */

/** "ok" at 70 and up, "info" from 40, "muted" below. */
export function fitTone(score) {
  const value = Number(score);
  if (value >= 70) return "ok";
  if (value >= 40) return "info";
  return "muted";
}

/** The fit badge, or null when there is no score. */
export function fitBadge(score) {
  if (score === null || score === undefined || score === "" || !Number.isFinite(Number(score))) return null;
  const value = Math.round(Number(score));
  const meaning = `Fit score ${value} out of 100 - how closely the posting matches your profile`;
  const node = el("span", `admin-badge admin-badge--${fitTone(value)} hunter-fit`);
  node.title = meaning;
  const shown = el("span", "", `Fit ${value}/100`);
  shown.setAttribute("aria-hidden", "true");
  node.append(shown, el("span", "sr-only", meaning));
  return node;
}

/* --- The add pattern -------------------------------------------------------- */

/** Opens `details` and focuses its first field (else its summary). */
export function openAndFocus(details) {
  details.open = true;
  const first = details.querySelector(
    "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])",
  );
  (first || details.querySelector("summary"))?.focus();
}

/** An empty state with an "Add ..." button that opens `details`. */
export function emptyWithAdd(text, iconName, addText, details) {
  const wrap = el("div", "hunter-empty-add");
  const add = button(addText, { variant: "outline", iconName: "plus" });
  add.addEventListener("click", () => openAndFocus(details));
  wrap.append(emptyState(text, iconName), add);
  return wrap;
}
