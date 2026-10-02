/**
 * The Activity section's App activity tab: the admin page's Overview, open
 * to every visitor without requiring sign-in.
 *
 * Session activity answers "what has this site recorded about my visit?".
 * This tab answers "how is the site used?", in totals only: the report the
 * admin page's Overview tab draws, drawn by the same module, from the
 * `/analytics/app` routes. The admin page's other two tabs - visitor addresses
 * and accounts - have no twin anywhere.
 *
 * activity.js imports this the first time the tab opens, so a visitor who
 * never opens it downloads neither this nor the overview's renderer. The
 * report's stylesheet, admin.css, is linked from index.html `disabled`, which
 * a browser does not fetch until the attribute comes off - here, before the
 * first paint - so the render-blocking styles.css carries none of it.
 */

import { API_BASE } from "./analytics.js";
import { createOverview } from "./admin-overview.js";

/* Each URL written out in full, for test_frontend_api_contract.py (see the
   same note in admin-overview.js). */
const PANELS = [
  { key: "overview", url: (days) => `${API_BASE}/analytics/app/overview?days=${days}` },
  { key: "funnel", url: (days) => `${API_BASE}/analytics/app/funnel?days=${days}` },
  { key: "commands", url: (days) => `${API_BASE}/analytics/app/commands?days=${days}` },
  { key: "llm", url: (days) => `${API_BASE}/analytics/app/llm?days=${days}` },
];

// A stylesheet that never reports back must not hold the tab on a blank.
const STYLES_TIMEOUT_MS = 4000;

let overview = null;
let days = 30;
// The window the figures on screen were loaded for; null when there are none.
let loadedFor = null;
let stylesReady = null;

function $(id) {
  return document.getElementById(id);
}

function loadStyles() {
  if (stylesReady) return stylesReady;
  const link = $("admin-css");
  stylesReady = new Promise((resolve) => {
    if (!link?.hasAttribute("disabled") && !link?.disabled) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, STYLES_TIMEOUT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    link.addEventListener("load", () => {
      try {
        if (link.sheet) link.sheet.disabled = false;
      } catch {}
      done();
    }, { once: true });
    link.addEventListener("error", done, { once: true });
    link.removeAttribute("disabled");
    link.disabled = false;
    // A browser that fetched the sheet despite `disabled` only switches it on,
    // and fires no load event for that.
    if (link.sheet) {
      try {
        link.sheet.disabled = false;
      } catch {}
      done();
    }
  });
  return stylesReady;
}

function showUpdated(at) {
  const node = $("app-act-updated");
  if (!node) return;
  node.textContent = at
    ? `Updated ${at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
    : "";
}

/** `force` reloads a window already on screen - the refresh button. */
async function load({ force = false } = {}) {
  await loadStyles();
  const controls = $("app-act-controls");
  if (controls) controls.hidden = false;
  if (!force && loadedFor === days) return false;
  loadedFor = days;
  const painted = await overview.load(days);
  if (painted) showUpdated(new Date());
  return painted;
}

function bind() {
  const mount = $("app-act-overview");
  overview = createOverview(mount, { panels: PANELS });

  const picker = $("app-act-window");
  picker?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-days]");
    if (!button) return;
    const next = Number(button.dataset.days);
    if (next === days) return;
    days = next;
    for (const option of picker.querySelectorAll("button[data-days]")) {
      option.setAttribute("aria-pressed", String(Number(option.dataset.days) === days));
    }
    load();
  });

  const refresh = $("app-act-refresh");
  refresh?.addEventListener("click", async () => {
    // aria-busy rather than `disabled`, which would drop the focus it holds.
    if (refresh.getAttribute("aria-busy") === "true") return;
    refresh.setAttribute("aria-busy", "true");
    try {
      await load({ force: true });
    } finally {
      refresh.removeAttribute("aria-busy");
    }
  });
}

/** Called by activity.js each time the tab is selected. */
export function showAppActivity() {
  if (!overview) bind();
  return load();
}
