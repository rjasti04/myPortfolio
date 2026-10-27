/**
 * Hunter page entry point (`/hunter.html`).
 *
 * The gate is admin.js's, cloned: `/auth/me` is asked before anything else,
 * and only the `admin` and `superuser` roles get past it. A signed-out
 * visitor gets the sign-in state, any other role the denied state - and in
 * neither case is a single `/hunter` URL requested. Links shared to the page
 * before the answer arrives wait in hunter-share.js and are dropped on a
 * refusal. The server enforces the same rule on every route
 * (`require_superuser`); this is the presentation of that boundary.
 *
 * The tabs are built lazily, each loading when first opened. Every module
 * keeps its state in its own closure: nothing Hunter shows is written to
 * localStorage or sessionStorage. The one key in web storage is
 * hunter-ui.js's list of explanatory notes the user dismissed - note names,
 * never data.
 *
 * History: a click or a change of the phone select pushes an entry; arrow
 * keys, the gate's first selection and the mail return replace the current
 * one. The one `hashchange` listener follows Back and Forward without writing
 * history, and there is no `popstate` listener, so Back selects a tab once.
 */

import { API_BASE } from "../analytics.js";
import {
  AUTH_TOKEN_KEY,
  authenticatedFetch,
  getAuthToken,
  getTokenSubject,
  isRejectedResponse,
  logoutUser,
} from "../auth.js";
import { initTheme } from "../theme.js";
import { initThemeCustomizer } from "../theme-customizer.js";
import { loadSiteTheme } from "../site-theme.js";
import { closeAllDropdowns, initHeaderControls } from "../navigation.js";
import { hunterSidebarViewport } from "../config.js";
import { el, icon } from "../admin-ui.js";
import { announce, busy, clearAnnounce, dismissConfirm, guardInvalidSubmits } from "./hunter-api.js";
import { createShare } from "./hunter-share.js";
import { createPipeline } from "./hunter-pipeline.js";
import { createProfile } from "./hunter-profile.js";
import { createAnswers } from "./hunter-answers.js";
import { createResumes } from "./hunter-resumes.js";
import { createSearches } from "./hunter-searches.js";
import { createVault } from "./hunter-vault.js";
import { consumeMailReturn, createMail } from "./hunter-mail.js";
import { createDashboard } from "./hunter-dashboard.js";
import { createNetwork } from "./hunter-network.js";
import { createPrep } from "./hunter-prep.js";

/* Tab order, which the arrow keys follow: the daily tabs, then the setup
   ones (hunter.html marks Resumes `data-group-start="setup"`, and the
   phone select groups them under two <optgroup>s). The ids are the URL
   fragments and never change: Home is still #pipeline, Insights #dashboard. */
export const TABS = [
  "pipeline",
  "dashboard",
  "network",
  "prep",
  "resumes",
  "profile",
  "answers",
  "searches",
  "mail",
  "vault",
];
export const STAFF_ROLES = new Set(["admin", "superuser"]);

const TAB_ICONS = {
  pipeline: "table-list",
  dashboard: "chart-line",
  network: "share-nodes",
  prep: "dumbbell",
  resumes: "file-lines",
  profile: "sliders",
  answers: "pen",
  searches: "magnifying-glass",
  mail: "envelope",
  vault: "key",
};

const TAB_LABELS = {
  pipeline: "Home",
  dashboard: "Insights",
  network: "Network",
  prep: "Prep",
  resumes: "Resumes",
  profile: "Profile",
  answers: "Answers",
  searches: "Searches",
  mail: "Email",
  vault: "Vault",
};

let booted = false;
let gateSeq = 0;
let admitted = false;
let activeTab = "pipeline";
let tabs = null;
let share = null;
let menuListeners = null;
let refusedByApi = false;
let gatedSubject = null;
let profileRegions = [];
let beforeRefresh = null;
const loaded = new Set();

/* One context object, shared by every tab: `user` is filled in when the gate
   admits, so the vault's step-up dialog can tell whether to ask for a code.
   Exported for the gate test, which drives `invalidate` through it.

   - `invalidate(tabId)` drops that tab's lazy-load mark, so its next
     selection loads it again.
   - `openTab(tabId)` selects a tab as a click would (pushes history).
   - `openApplication(id)` selects Home (pushes) and opens that application's
     review card. `openReview` and `selectTab` are the older names for these.
   - `openNetwork({ company_key, company })` selects Network (pushes) showing
     only that company's contacts; `openPrep(applicationId)` selects Prep
     (pushes) with that application chosen. Both are the review card's links.
   - `setBeforeRefresh(fn)`: Refresh awaits `fn(activeTab)` first and does
     nothing when it returns false. `null` removes it; so does sign-out,
     without calling it. */
export const ctx = {
  user: null,
  announce,
  onDenied: () => {
    refusedByApi = true;
    initHunterPage();
  },
  getRegions: () => profileRegions,
  onProfile: (profile) => {
    profileRegions = profile?.regions || [];
  },
  invalidate: (tabId) => {
    loaded.delete(tabId);
  },
  openTab: (tabId) => selectTab(tabId, { history: "push" }),
  openApplication: (id) => openApplication(id),
  openNetwork: (filter) => openWith("network", (tab) => tab.filter(filter || {})),
  openPrep: (applicationId) => openWith("prep", (tab) => tab.choose(applicationId)),
  setBeforeRefresh: (fn) => {
    beforeRefresh = typeof fn === "function" ? fn : null;
  },
  selectTab: (tabId) => selectTab(tabId, { history: "push" }),
  openReview: (id) => openApplication(id),
  setTabBadge: (tabId, count) => {
    const tab = $(`hunter-tab-${tabId}`);
    if (!tab) return;
    const num = Number(count) || 0;
    if (num > 0) tab.dataset.badge = String(num);
    else delete tab.dataset.badge;
  },
};

function $(id) {
  return document.getElementById(id);
}

function showState(id) {
  for (const node of document.querySelectorAll(".admin-state, .admin-shell")) {
    node.hidden = node.id !== id;
  }
}

function getShare() {
  if (!share) {
    share = createShare({
      announce,
      onDenied: ctx.onDenied,
      openReview: (id) => openApplication(id),
      onLinked: () => {
        if (loaded.has("pipeline")) getTabs().pipeline.load();
      },
    });
  }
  return share;
}

function getTabs() {
  if (!tabs) {
    ctx.share = getShare();
    tabs = {
      pipeline: createPipeline($("hunter-panel-pipeline"), { ...ctx, kpiSlot: $("hunter-kpi-bar") }),
      profile: createProfile($("hunter-panel-profile"), ctx),
      answers: createAnswers($("hunter-panel-answers"), ctx),
      resumes: createResumes($("hunter-panel-resumes"), ctx),
      searches: createSearches($("hunter-panel-searches"), ctx),
      vault: createVault($("hunter-panel-vault"), ctx),
      mail: createMail($("hunter-panel-mail"), ctx),
      dashboard: createDashboard($("hunter-panel-dashboard"), { ...ctx, pickerSlot: $("hunter-window") }),
      network: createNetwork($("hunter-panel-network"), ctx),
      prep: createPrep($("hunter-panel-prep"), ctx),
    };
  }
  return tabs;
}

/** Everything a previous caller could have seen goes, before anything else. */
function clearPrivateContent() {
  admitted = false;
  ctx.user = null;
  profileRegions = [];
  beforeRefresh = null;
  dismissConfirm();
  loaded.clear();
  getShare().clear();
  for (const name of TABS) {
    getTabs()[name].clear();
    const tab = $(`hunter-tab-${name}`);
    if (tab) delete tab.dataset.badge;
  }
  const kpiActive = $("kpi-active");
  if (kpiActive) kpiActive.textContent = "—";
  const kpiAttention = $("kpi-attention");
  if (kpiAttention) kpiAttention.textContent = "—";
  const kpiEmployer = $("kpi-employer") || $("kpi-interviews");
  if (kpiEmployer) kpiEmployer.textContent = "—";
  const status = $("hunter-status");
  if (status) status.textContent = "";
  const badgeNode = $("hunter-role-badge");
  if (badgeNode) badgeNode.replaceChildren();
  const who = $("hunter-who");
  if (who) who.textContent = "";
  const windowPicker = $("hunter-window");
  if (windowPicker) windowPicker.hidden = true;
}

// --- Account menu -----------------------------------------------------------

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

/** admin.js's account menu, with Hunter as the current page. */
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
  const dropdownContainer = el("div", "nav-user-dropdown-container");
  const head = el("p", "nav-dropdown-head", "Signed in as ");
  const strong = el("strong", "", name);
  head.appendChild(strong);
  const items = [];
  if (STAFF_ROLES.has(user.role)) {
    const hunter = el("a", "nav-dropdown-item");
    hunter.id = "nav-hunter-btn";
    hunter.href = "/hunter.html";
    hunter.setAttribute("aria-current", "page");
    hunter.append(icon("briefcase"), " Hunter");
    const admin = el("a", "nav-dropdown-item");
    admin.id = "nav-admin-btn";
    admin.href = "/admin";
    admin.append(icon("chart-line"), " Admin Panel");
    items.push(admin, hunter);
  }
  const home = el("a", "nav-dropdown-item");
  home.href = "/";
  home.append(icon("home"), " Back to portfolio");
  const logout = el("button", "nav-dropdown-item");
  logout.type = "button";
  logout.id = "nav-logout-btn";
  logout.append(icon("right-from-bracket"), " Logout");
  dropdownContainer.append(head, ...items, home, logout);
  dropdown.appendChild(dropdownContainer);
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
    showState("hunter-state-signin");
    await logoutUser();
    window.location.assign("/");
  });
}

// --- Tabs ---------------------------------------------------------------------

function tabFromHash() {
  const name = window.location.hash.replace(/^#/, "");
  return TABS.includes(name) ? name : "pipeline";
}

function loadTab(name, { force = false } = {}) {
  if (!admitted || !TABS.includes(name)) return Promise.resolve(false);
  if (!force && loaded.has(name)) return Promise.resolve(true);
  loaded.add(name);
  return Promise.resolve(getTabs()[name].load());
}

/** The tab's URL: Home is the bare page, every other tab its `#id`. */
function tabUrl(name) {
  const base = `${window.location.pathname}${window.location.search}`;
  return name === "pipeline" ? base : `${base}#${name}`;
}

/**
 * Shows `name`'s tab and panel and loads it the first time.
 * `history`: "push" (a click or the select), "replace" (arrow keys, the
 * gate's first selection, the mail return) or "none" (`hashchange`, which is
 * history moving already). An unchanged URL writes nothing.
 */
function selectTab(name, { history = "push", focus = false } = {}) {
  if (!TABS.includes(name)) name = "pipeline";
  // The review card lives in Home's panel and makes the rest of the page
  // inert while open; any other tab (a click, or Back through hashchange)
  // closes it first, so the page is never left locked behind a hidden card.
  if (name !== "pipeline") tabs?.pipeline.closeReview();
  activeTab = name;
  clearAnnounce();
  for (const tabName of TABS) {
    const tab = $(`hunter-tab-${tabName}`);
    const panel = $(`hunter-panel-${tabName}`);
    const selected = tabName === name;
    if (tab) {
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    if (panel) {
      panel.hidden = !selected;
    }
  }
  // The pipeline figures describe Home; on any other tab they are noise.
  const kpiBar = $("hunter-kpi-bar");
  if (kpiBar) kpiBar.hidden = name !== "pipeline";
  const windowPicker = $("hunter-window");
  if (windowPicker) windowPicker.hidden = name !== "dashboard";
  const mobileSelect = $("hunter-tab-select");
  if (mobileSelect && mobileSelect.value !== name) {
    mobileSelect.value = name;
  }
  const triggerLabel = $("hunter-section-trigger-label");
  if (triggerLabel && TAB_LABELS[name]) {
    triggerLabel.textContent = TAB_LABELS[name];
  }
  const triggerIcon = $("hunter-section-trigger-icon");
  if (triggerIcon && TAB_ICONS[name]) {
    triggerIcon.className = `fas fa-${TAB_ICONS[name]} hunter-section-trigger-icon`;
  }
  const sectionMenu = $("hunter-section-menu");
  if (sectionMenu) {
    for (const item of sectionMenu.querySelectorAll(".hunter-section-item")) {
      const isSelected = item.dataset.tab === name;
      item.setAttribute("aria-selected", String(isSelected));
    }
  }
  if (focus) $(`hunter-tab-${name}`)?.focus();
  if (history === "push" || history === "replace") {
    const target = tabUrl(name);
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (target !== current) {
      if (history === "replace") window.history.replaceState(null, "", target);
      else window.history.pushState(null, "", target);
    }
  }
  return loadTab(name);
}

/** Home, then the review card for application `id`, once Home has loaded. */
async function openApplication(id) {
  await selectTab("pipeline", { history: "push" });
  if (!admitted || !id) return;
  getTabs().pipeline.openReview(id);
}

/** Sets tab `name`'s state through `prime` (its first load reads it, a
 *  loaded tab reloads with it), then selects the tab (pushes history). */
async function openWith(name, prime) {
  if (!admitted) return false;
  const primed = prime(getTabs()[name]);
  await selectTab(name, { history: "push" });
  return primed;
}

function bindTabs() {
  const list = $("hunter-tabs");
  list.addEventListener("click", (event) => {
    const tab = event.target.closest("[role=tab]");
    if (tab) selectTab(tab.dataset.tab, { history: "push" });
  });
  list.addEventListener("keydown", (event) => {
    const index = TABS.indexOf(activeTab);
    let next = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = TABS[(index + 1) % TABS.length];
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = TABS[(index - 1 + TABS.length) % TABS.length];
    } else if (event.key === "Home") {
      next = TABS[0];
    } else if (event.key === "End") {
      next = TABS[TABS.length - 1];
    }
    if (!next) return;
    event.preventDefault();
    selectTab(next, { history: "replace", focus: true });
  });

  const updateOrientation = () => {
    if (!list) return;
    const isVertical = Boolean(hunterSidebarViewport?.matches);
    list.setAttribute("aria-orientation", isVertical ? "vertical" : "horizontal");
  };
  updateOrientation();
  if (hunterSidebarViewport?.addEventListener) {
    hunterSidebarViewport.addEventListener("change", updateOrientation);
  } else if (hunterSidebarViewport?.addListener) {
    hunterSidebarViewport.addListener(updateOrientation);
  }

  // The phone's labelled select: pushes like a click, and never moves focus.
  const mobileSelect = $("hunter-tab-select");
  if (mobileSelect) {
    mobileSelect.addEventListener("change", (event) => {
      selectTab(event.target.value, { history: "push" });
    });
  }

  // Custom Liquid Glass section dropdown for mobile viewports
  const sectionTrigger = $("hunter-section-trigger");
  const sectionMenu = $("hunter-section-menu");

  function closeSectionMenu() {
    if (!sectionMenu || sectionMenu.hidden) return;
    sectionMenu.hidden = true;
    sectionTrigger?.setAttribute("aria-expanded", "false");
  }

  function openSectionMenu() {
    if (!sectionMenu || !sectionMenu.hidden) return;
    sectionMenu.hidden = false;
    sectionTrigger?.setAttribute("aria-expanded", "true");
    const activeItem = sectionMenu.querySelector('.hunter-section-item[aria-selected="true"]');
    if (activeItem) activeItem.focus();
  }

  if (sectionTrigger && sectionMenu) {
    sectionTrigger.addEventListener("click", () => {
      if (sectionMenu.hidden) openSectionMenu();
      else closeSectionMenu();
    });

    sectionMenu.addEventListener("click", (event) => {
      const item = event.target.closest(".hunter-section-item");
      if (!item) return;
      const tabName = item.dataset.tab;
      if (tabName) {
        closeSectionMenu();
        sectionTrigger.focus();
        if (mobileSelect) mobileSelect.value = tabName;
        selectTab(tabName, { history: "push" });
      }
    });

    sectionMenu.addEventListener("keydown", (event) => {
      const items = [...sectionMenu.querySelectorAll(".hunter-section-item")];
      const currentIndex = items.indexOf(document.activeElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        const nextIndex = (currentIndex + 1) % items.length;
        items[nextIndex]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const prevIndex = (currentIndex - 1 + items.length) % items.length;
        items[prevIndex]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1]?.focus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeSectionMenu();
        sectionTrigger.focus();
      }
    });

    document.addEventListener("pointerdown", (event) => {
      if (sectionMenu.hidden) return;
      if (sectionMenu.contains(event.target) || sectionTrigger.contains(event.target)) return;
      closeSectionMenu();
    });

    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !sectionMenu.hidden) {
        closeSectionMenu();
        sectionTrigger.focus();
      }
    });
  }

  // Back and Forward between tabs change only the fragment, so this one
  // listener sees them. No `popstate` listener: it would select twice.
  window.addEventListener("hashchange", () => {
    if (admitted) selectTab(tabFromHash(), { history: "none" });
  });
  const refresh = $("hunter-refresh");
  refresh.addEventListener("click", async () => {
    if (refresh.getAttribute("aria-busy") === "true") return;
    if (beforeRefresh && (await beforeRefresh(activeTab)) === false) return;
    await busy(refresh, () => loadTab(activeTab, { force: true }));
  });
}

// --- The gate -------------------------------------------------------------------

function applyRole(user) {
  const badgeNode = $("hunter-role-badge");
  badgeNode.className = `admin-badge admin-badge--${user.role}`;
  badgeNode.replaceChildren(
    icon(user.role === "admin" ? "crown" : "shield-halved"),
    el("span", "", user.role === "admin" ? "Admin" : "Superuser")
  );
  $("hunter-who").textContent = `Signed in as ${user.username || user.email}`;
}

export async function initHunterPage() {
  const seq = ++gateSeq;
  clearPrivateContent();
  gatedSubject = getTokenSubject();

  if (!getAuthToken()) {
    renderSignedOutAccount();
    showState("hunter-state-signin");
    return false;
  }

  showState("hunter-state-loading");
  let user;
  try {
    const response = await authenticatedFetch(`${API_BASE}/auth/me`);
    if (seq !== gateSeq) return false;
    if (!response.ok) {
      renderSignedOutAccount();
      showState(isRejectedResponse(response) ? "hunter-state-signin" : "hunter-state-error");
      return false;
    }
    user = await response.json();
  } catch {
    if (seq !== gateSeq) return false;
    showState("hunter-state-error");
    return false;
  }
  if (seq !== gateSeq) return false;

  renderAccountMenu(user);
  const refused = refusedByApi;
  refusedByApi = false;
  if (!STAFF_ROLES.has(user.role) || refused) {
    showState("hunter-state-denied");
    return false;
  }

  admitted = true;
  ctx.user = user;
  applyRole(user);
  showState("hunter-state-content");

  const mailReturn = consumeMailReturn();
  const first = mailReturn ? "mail" : tabFromHash();
  await selectTab(first, { history: "replace" });
  if (seq !== gateSeq) return false;
  // A failed sign-in is already shown inline in the Email tab as an alert;
  // announcing it too would read it twice (R44).
  if (mailReturn && mailReturn.tone !== "error") announce(mailReturn.text, mailReturn.tone);
  await getShare().admit();
  return true;
}

function boot() {
  if (booted) return;
  booted = true;
  initTheme();
  initHeaderControls();
  initThemeCustomizer();
  loadSiteTheme();
  guardInvalidSubmits(document);
  bindTabs();
  // Read the share-target params and start listening for the bookmarklet
  // before the gate's round trip, so nothing sent meanwhile is lost.
  getShare().capture();
  window.addEventListener("auth-changed", () => initHunterPage());
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== AUTH_TOKEN_KEY) return;
    if (!getAuthToken() || getTokenSubject() !== gatedSubject) initHunterPage();
  });
  initHunterPage();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
