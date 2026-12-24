/**
 * The Activity section's App activity tab: the old admin page's Overview,
 * open to every visitor without requiring sign-in.
 *
 * Session activity answers "what has this site recorded about my visit?".
 * This tab answers "how is the site used?", in totals only: the report the
 * old admin page's Overview tab drew, drawn by the same module, from the
 * `/analytics/app` routes. The Admin's other tabs - visitor addresses and
 * accounts, now in the React Admin at /admin/ - have no twin in the SPA.
 *
 * activity.js imports this the first time the tab opens, so a visitor who
 * never opens it downloads neither this nor the overview's renderer. The
 * report's stylesheet, admin.css, is linked from index.html `disabled`, which
 * a browser does not fetch until the attribute comes off - here, before the
 * first paint - so the render-blocking styles.css carries none of it.
 */

import { API_BASE } from "./analytics.js";
import { createOverview, toWindowQuery } from "./admin-overview.js";
import { createDateRangePicker, formatRangeLabel } from "./date-range-picker.js";

// The public city report answers only rolling windows of whole weeks
// (`APP_LOCATIONS_MIN_DAYS` in server/routes/analytics_routes.py; weekly audit
// 20261122-S1), so its panel asks for the nearest one: 30 days reads as 28,
// 90 as 91, a year as 364, and the card names the window it shows. A custom
// range goes as it is, and the card explains the refusal.
const PLACE_WEEK_DAYS = 7;

export function placeWindow(query) {
  if (query && typeof query === "object") return query;
  const days = Number(query) || 30;
  const weeks = Math.min(52, Math.max(1, Math.round(days / PLACE_WEEK_DAYS)));
  return weeks * PLACE_WEEK_DAYS;
}

/* Each URL written out in full, for test_frontend_api_contract.py (see the
   same note in admin-overview.js). */
const PANELS = [
  { key: "overview", url: (query) => `${API_BASE}/analytics/app/overview?${toWindowQuery(query)}` },
  { key: "funnel", url: (query) => `${API_BASE}/analytics/app/funnel?${toWindowQuery(query)}` },
  { key: "locations", url: (query) => `${API_BASE}/analytics/app/locations?${toWindowQuery(placeWindow(query))}` },
  { key: "llm", url: (query) => `${API_BASE}/analytics/app/llm?${toWindowQuery(query)}` },
];

// A stylesheet that never reports back must not hold the tab on a blank.
const STYLES_TIMEOUT_MS = 4000;

let overview = null;
let currentWindow = 30;
// The window the figures on screen were loaded for; null when there are none.
let loadedFor = null;
let stylesReady = null;
let datePicker = null;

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
    link.addEventListener(
      "load",
      () => {
        try {
          if (link.sheet) link.sheet.disabled = false;
        } catch {}
        done();
      },
      { once: true },
    );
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
  node.textContent = at ? `Updated ${at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : "";
}

function windowMatches(a, b) {
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (a && b && typeof a === "object" && typeof b === "object") {
    return a.startDate === b.startDate && a.endDate === b.endDate;
  }
  return false;
}

let loadSeq = 0;

/** `force` reloads a window already on screen - the refresh button. */
async function load({ force = false } = {}) {
  await loadStyles();
  const controls = $("app-act-controls");
  if (controls) controls.hidden = false;
  if (!force && windowMatches(loadedFor, currentWindow)) return false;
  loadedFor = typeof currentWindow === "object" ? { ...currentWindow } : currentWindow;
  const seq = ++loadSeq;
  const painted = await overview.load(currentWindow);
  // A load overtaken by a newer one leaves the stamp to that one. One where
  // every panel failed clears it rather than dating the failure cards.
  if (seq === loadSeq) showUpdated(painted ? new Date() : null);
  return painted;
}

function bind() {
  const mount = $("app-act-overview");
  overview = createOverview(mount, { panels: PANELS });

  const picker = $("app-act-window");
  const customBtn = $("app-act-custom-btn");

  picker?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-days]");
    if (!button) return;
    const next = Number(button.dataset.days);
    if (typeof currentWindow === "number" && next === currentWindow) return;
    currentWindow = next;
    for (const option of picker.querySelectorAll("button[data-days]")) {
      option.setAttribute("aria-pressed", String(Number(option.dataset.days) === currentWindow));
    }
    if (customBtn) {
      customBtn.setAttribute("aria-pressed", "false");
      const span = customBtn.querySelector("span");
      if (span) span.textContent = "Custom";
    }
    datePicker?.clearRange();
    load();
  });

  if (customBtn) {
    datePicker = createDateRangePicker({
      anchor: customBtn,
      onApply: ({ startDate, endDate }) => {
        currentWindow = { startDate, endDate };
        for (const option of picker.querySelectorAll("button[data-days]")) {
          option.setAttribute("aria-pressed", "false");
        }
        customBtn.setAttribute("aria-pressed", "true");
        const span = customBtn.querySelector("span");
        if (span) span.textContent = formatRangeLabel(startDate, endDate);
        load();
      },
      onReset: () => {
        currentWindow = 30;
        customBtn.setAttribute("aria-pressed", "false");
        const span = customBtn.querySelector("span");
        if (span) span.textContent = "Custom";
        for (const option of picker.querySelectorAll("button[data-days]")) {
          option.setAttribute("aria-pressed", String(Number(option.dataset.days) === 30));
        }
        load();
      },
    });
  }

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
