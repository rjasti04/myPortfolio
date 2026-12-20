/**
 * Quant page entry point (`/quant.html`, ADR-035, R51-R55).
 *
 * The gate is Hunter's, narrowed to the Quant permission: `/auth/me` is asked
 * first, and a signed-out visitor gets the sign-in state. An account without
 * `quant` (js/permissions.js), a 403 "Not permitted." or a 404 (the feature
 * switched off) gets the same plain "Quant is not available" state, with no
 * data and no control. Only when `GET /quant/overview` answers does the shell
 * appear. The server enforces the same rule on every route
 * (`require_permission(Permission.QUANT)`); this is the presentation of that
 * boundary.
 *
 * The admin gets the whole page. A superuser granted Quant (ADR-037) gets
 * research access: `ctx.research()` is true, a notice says so, and no tab
 * draws a trading control - activate, pause, stop, the kill switch, limits,
 * risk, budgets or an alert's Acknowledge - all of which stay `require_admin`
 * on the server. Step-up never opens for them (step-up.js).
 *
 * Tabs follow the WAI-ARIA tabs pattern (arrow keys, Home and End, roving
 * tabindex) and load lazily on first selection. Each module keeps its state
 * in its own closure; nothing Quant shows is written to web storage. Jobs
 * are polled through api.js, which stops every poll on sign-out and page
 * hide.
 */

import { API_BASE } from "../analytics.js";
import { AUTH_TOKEN_KEY, authenticatedFetch, getAuthToken, getTokenSubject, isRejectedResponse, logoutUser } from "../auth.js";
import { initTheme } from "../theme.js";
import { initThemeCustomizer } from "../theme-customizer.js";
import { loadSiteTheme } from "../site-theme.js";
import { closeAllDropdowns, initHeaderControls } from "../navigation.js";
import { isDenied, send, stopPolls } from "./api.js";
import { dismissStepUp } from "./step-up.js";
import { el, icon, message, revealInStrip, stopLiveAges } from "./dom.js";
import { ADMIN_PAGE_PERMISSIONS, holds, holdsAny } from "../permissions.js";
import { createOverview } from "./overview.js";
import { createWizard } from "./wizard.js";
import { createDeployments } from "./deployments.js";
import { createBacktests } from "./backtests.js";
import { createValidation } from "./validation.js";
import { createPaper } from "./paper.js";
import { createData } from "./data.js";
import { createLimits } from "./limits.js";
import { createAlerts } from "./alerts.js";

export const TABS = ["overview", "new", "deployments", "backtests", "validation", "paper", "data", "limits", "alerts"];

let booted = false;
let gateSeq = 0;
let admitted = false;
let activeTab = "overview";
let currentUser = null;
let refusedByApi = false;
let gatedSubject = null;
let tabs = null;
let menuListeners = null;
let catalogPromise = null;
// The catalog's last good answer: the reports' default thresholds.
let catalogData = null;
let pendingRun = null;
let pendingDeployment = null;
const loaded = new Set();

function $(id) {
  return document.getElementById(id);
}

function showState(id) {
  for (const node of document.querySelectorAll(".admin-state, .admin-shell")) node.hidden = node.id !== id;
}

/** The context every tab shares. Exported for the tests. */
export const ctx = {
  user: () => currentUser,
  current: () => admitted,
  /** True for a superuser's research access: no trading control is drawn. */
  research: () => Boolean(currentUser) && currentUser.role !== "admin",
  isDenied,
  onDenied: () => {
    refusedByApi = true;
    initQuantPage();
  },
  loadCatalog: () => {
    if (!catalogPromise) {
      catalogPromise = send("/catalog").then((result) => {
        if (result.ok) catalogData = result.data;
        else catalogPromise = null;
        return result;
      });
    }
    return catalogPromise;
  },
  catalog: () => catalogData,
  jobStatus: (text) => {
    const region = $("quant-jobs");
    if (region) region.textContent = String(text || "");
  },
  invalidate: (...names) => {
    for (const name of names) loaded.delete(name);
  },
  openTab: (name) => selectTab(name, { history: "push" }),
  openDeployment: (id) => {
    pendingDeployment = id;
    loaded.delete("deployments");
    return selectTab("deployments", { history: "push" });
  },
  openRun: (id) => {
    pendingRun = id;
    loaded.delete("validation");
    return selectTab("validation", { history: "push" });
  },
  resumeWizard: (id) => {
    loaded.add("new");
    selectTab("new", { history: "push" });
    return getTabs().new.resume(id);
  },
  takeRun: () => {
    const id = pendingRun;
    pendingRun = null;
    return id;
  },
  takeDeployment: () => {
    const id = pendingDeployment;
    pendingDeployment = null;
    return id;
  },
  setTabBadge: (name, count) => {
    const tab = $(`quant-tab-${name}`);
    if (!tab) return;
    const num = Number(count) || 0;
    if (num > 0) tab.dataset.badge = String(num);
    else delete tab.dataset.badge;
  },
};

function getTabs() {
  if (!tabs) {
    tabs = {
      overview: createOverview($("quant-panel-overview"), ctx),
      new: createWizard($("quant-panel-new"), ctx),
      deployments: createDeployments($("quant-panel-deployments"), ctx),
      backtests: createBacktests($("quant-panel-backtests"), ctx),
      validation: createValidation($("quant-panel-validation"), ctx),
      paper: createPaper($("quant-panel-paper"), ctx),
      data: createData($("quant-panel-data"), ctx),
      limits: createLimits($("quant-panel-limits"), ctx),
      alerts: createAlerts($("quant-panel-alerts"), ctx),
    };
  }
  return tabs;
}

/** Everything a previous caller could have seen goes, before anything else. */
function clearPrivateContent() {
  admitted = false;
  currentUser = null;
  catalogPromise = null;
  catalogData = null;
  pendingRun = null;
  pendingDeployment = null;
  stopPolls();
  stopLiveAges();
  dismissStepUp();
  loaded.clear();
  for (const name of TABS) {
    getTabs()[name].clear();
    const tab = $(`quant-tab-${name}`);
    if (tab) delete tab.dataset.badge;
  }
  for (const id of ["quant-status", "quant-jobs", "quant-who"]) {
    const node = $(id);
    if (node) node.textContent = "";
  }
  $("quant-role-badge")?.replaceChildren();
  const note = $("quant-research-note");
  if (note) {
    note.hidden = true;
    note.replaceChildren();
  }
  const hunterNav = $("nav-menu-hunter");
  if (hunterNav) hunterNav.hidden = true;
}

// --- Account menu -------------------------------------------------------------------------

function renderSignedOutAccount() {
  menuListeners?.abort();
  menuListeners = null;
  const container = $("nav-auth-container");
  if (!container) return;
  const link = el("a", "header-icon-btn nav-auth-btn");
  link.id = "nav-login-btn";
  link.href = "/";
  link.title = "Log In";
  link.setAttribute("aria-label", "Log in on the portfolio");
  link.appendChild(icon("right-to-bracket"));
  container.replaceChildren(link);
}

/** admin.js's account menu, with Quant as the current page. */
function renderAccountMenu(user) {
  menuListeners?.abort();
  menuListeners = new AbortController();
  const { signal } = menuListeners;
  const container = $("nav-auth-container");
  if (!container) return;
  const name = user.username || user.email;
  const button = el("button", "nav-user-profile");
  button.type = "button";
  button.id = "nav-user-btn";
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "nav-user-dropdown");
  button.setAttribute("aria-label", `Account menu for ${name}`);
  button.title = `Account menu for ${name}`;
  const initial = el("span", "nav-user-icon", (name || "?").charAt(0).toUpperCase());
  initial.setAttribute("aria-hidden", "true");
  button.appendChild(initial);

  const dropdown = el("div", "nav-user-dropdown");
  dropdown.id = "nav-user-dropdown";
  const inner = el("div", "nav-user-dropdown-container");
  const head = el("p", "nav-dropdown-head", "Signed in as ");
  head.appendChild(el("strong", "", name));
  const items = [];
  // Each link for an account holding what it opens (ADR-037).
  if (holds(user, "quant")) {
    if (user.role === "admin" || holdsAny(user, ADMIN_PAGE_PERMISSIONS)) {
      const admin = el("a", "nav-dropdown-item");
      admin.id = "nav-admin-btn";
      admin.href = "/admin";
      admin.append(icon("chart-line"), " Admin Panel");
      items.push(admin);
    }
    if (holds(user, "hunter")) {
      const hunter = el("a", "nav-dropdown-item");
      hunter.id = "nav-hunter-btn";
      hunter.href = "/hunter.html";
      hunter.append(icon("briefcase"), " Hunter");
      items.push(hunter);
    }
    const quant = el("a", "nav-dropdown-item");
    quant.id = "nav-quant-btn";
    quant.href = "/quant.html";
    quant.setAttribute("aria-current", "page");
    quant.append(icon("scale-balanced"), " Quant");
    items.push(quant);
  }
  const home = el("a", "nav-dropdown-item");
  home.href = "/";
  home.append(icon("home"), " Back to portfolio");
  const logout = el("button", "nav-dropdown-item");
  logout.type = "button";
  logout.id = "nav-logout-btn";
  logout.append(icon("right-from-bracket"), " Logout");
  inner.append(head, ...items, home, logout);
  dropdown.appendChild(inner);
  container.replaceChildren(button, dropdown);

  const list = () => [...dropdown.querySelectorAll(".nav-dropdown-item")];
  const close = ({ restoreFocus = false } = {}) => {
    dropdown.classList.remove("show");
    button.setAttribute("aria-expanded", "false");
    container.classList.remove("is-open");
    document.body.classList.remove("dropdown-open");
    if (restoreFocus) button.focus();
  };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (dropdown.classList.contains("show")) {
      close();
      return;
    }
    closeAllDropdowns();
    dropdown.classList.add("show");
    button.setAttribute("aria-expanded", "true");
    container.classList.add("is-open");
    document.body.classList.add("dropdown-open");
    requestAnimationFrame(() => list()[0]?.focus());
  });
  dropdown.addEventListener("keydown", (event) => {
    const nodes = list();
    const index = nodes.indexOf(document.activeElement);
    let next = null;
    if (event.key === "ArrowDown") next = nodes[(index + 1) % nodes.length];
    else if (event.key === "ArrowUp") next = nodes[(index - 1 + nodes.length) % nodes.length];
    else if (event.key === "Home") next = nodes[0];
    else if (event.key === "End") next = nodes[nodes.length - 1];
    else if (event.key === "Escape") {
      close({ restoreFocus: true });
      return;
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
  dropdown.addEventListener("focusout", (event) => {
    const to = event.relatedTarget;
    if (!to || dropdown.contains(to) || to === button) return;
    close();
  });
  document.addEventListener(
    "click",
    (event) => {
      if (!dropdown.contains(event.target) && !button.contains(event.target)) close();
    },
    { signal }
  );
  logout.addEventListener("click", async () => {
    close();
    clearPrivateContent();
    showState("quant-state-signin");
    await logoutUser();
    window.location.assign("/");
  });
}

// --- Tabs -------------------------------------------------------------------------------

function tabFromHash() {
  const name = window.location.hash.replace(/^#/, "");
  return TABS.includes(name) ? name : "overview";
}

function loadTab(name, { force = false } = {}) {
  if (!admitted || !TABS.includes(name)) return Promise.resolve(false);
  if (!force && loaded.has(name)) return Promise.resolve(true);
  loaded.add(name);
  return Promise.resolve(getTabs()[name].load());
}

/** Shows `name`'s tab and panel and loads it the first time. `history`:
 *  "push" (a click), "replace" (arrow keys, the gate) or "none" (hashchange). */
export function selectTab(name, { history = "push", focus = false } = {}) {
  if (!TABS.includes(name)) name = "overview";
  activeTab = name;
  for (const tabName of TABS) {
    const tab = $(`quant-tab-${tabName}`);
    const panel = $(`quant-panel-${tabName}`);
    const selected = tabName === name;
    if (tab) {
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    if (panel) panel.hidden = !selected;
  }
  // On a phone the nine tabs scroll sideways; keep the selected one in view.
  // A hidden panel measures nothing, so the wizard's step strip, drawn while
  // its panel was hidden (a resumed draft) or reset by hiding, is revealed
  // here too, once its panel shows.
  revealInStrip($(`quant-tab-${name}`));
  revealInStrip($(`quant-panel-${name}`)?.querySelector(".quant-steps .is-current"));
  if (focus) $(`quant-tab-${name}`)?.focus();
  if (history !== "none") {
    const base = `${window.location.pathname}${window.location.search}`;
    const target = name === "overview" ? base : `${base}#${name}`;
    if (target !== `${base}${window.location.hash}`) {
      if (history === "replace") window.history.replaceState(null, "", target);
      else window.history.pushState(null, "", target);
    }
  }
  return loadTab(name);
}

function bindTabs() {
  const list = $("quant-tabs");
  list.addEventListener("click", (event) => {
    const tab = event.target.closest("[role=tab]");
    if (tab) selectTab(tab.dataset.tab, { history: "push" });
  });
  list.addEventListener("keydown", (event) => {
    const index = TABS.indexOf(activeTab);
    let next = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = TABS[(index + 1) % TABS.length];
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = TABS[(index - 1 + TABS.length) % TABS.length];
    else if (event.key === "Home") next = TABS[0];
    else if (event.key === "End") next = TABS[TABS.length - 1];
    if (!next) return;
    event.preventDefault();
    selectTab(next, { history: "replace", focus: true });
  });
  window.addEventListener("hashchange", () => {
    if (admitted) selectTab(tabFromHash(), { history: "none" });
  });
  // `pagehide` stops every poll (api.js); a page restored from the back/forward cache reads its
  // tab again, so its lists start following again rather than showing what was cached (R135).
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && admitted) loadTab(activeTab, { force: true });
  });
  const refresh = $("quant-refresh");
  refresh.addEventListener("click", async () => {
    if (refresh.getAttribute("aria-busy") === "true") return;
    refresh.setAttribute("aria-busy", "true");
    try {
      await loadTab(activeTab, { force: true });
    } finally {
      refresh.removeAttribute("aria-busy");
    }
  });
}

// --- The gate ---------------------------------------------------------------------------

function applyRole(user) {
  const admin = user.role === "admin";
  const badgeNode = $("quant-role-badge");
  badgeNode.className = `admin-badge admin-badge--${admin ? "admin" : "superuser"}`;
  badgeNode.replaceChildren(icon(admin ? "crown" : "shield-halved"), el("span", "", admin ? "Admin" : "Superuser"));
  $("quant-who").textContent = `Signed in as ${user.username || user.email}`;
  const hunterNav = $("nav-menu-hunter");
  if (hunterNav) hunterNav.hidden = !holds(user, "hunter");
  const note = $("quant-research-note");
  if (note) {
    note.replaceChildren(
      ...(admin
        ? []
        : [
            message(
              "Research access: you can build deployments, run backtests and start shadow runs. Activating, pausing, stopping, the kill switch, limits, risk, budgets and alerts stay with the site owner.",
              "info"
            ),
          ])
    );
    note.hidden = admin;
  }
}

export async function initQuantPage() {
  const seq = ++gateSeq;
  clearPrivateContent();
  gatedSubject = getTokenSubject();

  if (!getAuthToken()) {
    renderSignedOutAccount();
    showState("quant-state-signin");
    return false;
  }

  showState("quant-state-loading");
  let user;
  try {
    const response = await authenticatedFetch(`${API_BASE}/auth/me`);
    if (seq !== gateSeq) return false;
    if (!response.ok) {
      renderSignedOutAccount();
      showState(isRejectedResponse(response) ? "quant-state-signin" : "quant-state-error");
      return false;
    }
    user = await response.json();
  } catch {
    if (seq !== gateSeq) return false;
    showState("quant-state-error");
    return false;
  }
  if (seq !== gateSeq) return false;

  renderAccountMenu(user);
  const refused = refusedByApi;
  refusedByApi = false;
  // The admin, or a superuser granted Quant: anyone else is refused here as
  // the server refuses them.
  if (!holds(user, "quant") || refused) {
    showState("quant-state-unavailable");
    return false;
  }

  // The feature's own answer: 404 when QUANT_ENABLED is off, 403 when the
  // role is gone. Either reads as "not available", with nothing shown.
  const probe = await send("/overview");
  if (seq !== gateSeq) return false;
  if (!probe.ok) {
    if (probe.status === 401) {
      renderSignedOutAccount();
      showState("quant-state-signin");
    } else if (probe.status === 403 || probe.status === 404) {
      showState("quant-state-unavailable");
    } else {
      showState("quant-state-error");
    }
    return false;
  }

  admitted = true;
  currentUser = user;
  applyRole(user);
  showState("quant-state-content");
  getTabs().overview.render(probe.data);
  loaded.add("overview");
  await selectTab(tabFromHash(), { history: "replace" });
  return true;
}

function boot() {
  if (booted) return;
  booted = true;
  initTheme();
  initHeaderControls();
  initThemeCustomizer();
  loadSiteTheme();
  bindTabs();
  window.addEventListener("auth-changed", () => initQuantPage());
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== AUTH_TOKEN_KEY) return;
    if (!getAuthToken() || getTokenSubject() !== gatedSubject) initQuantPage();
  });
  initQuantPage();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
