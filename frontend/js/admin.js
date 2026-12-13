/**
 * Admin page entry point.
 *
 * Asks `/auth/me` before requesting or showing anything. A signed-out visitor
 * gets the sign-in state and a signed-in user the denied state; only the admin
 * and superusers get past it, and each tab is built for the permissions that
 * may see it (ADR-037, js/permissions.js): Overview for owner analytics or the
 * client error report, Visitors for visitor IP activity, the rest for the
 * admin alone. A superuser holding none of those three gets a short "nothing
 * here" state linking to the pages they do hold. The server enforces the same
 * rule on every admin route - this is the presentation of that boundary, not
 * the boundary itself.
 *
 * The page wears a copy of the SPA header (see admin.html), driven by the same
 * modules: theme, theme customiser and the header controls from navigation.js.
 * Only the account menu is rendered here, because the SPA's one lives inside
 * auth-ui.js alongside dialogs this page does not carry.
 */

import { API_BASE } from "./analytics.js";
import {
  AUTH_TOKEN_KEY,
  authenticatedFetch,
  getAuthToken,
  getTokenSubject,
  isRejectedResponse,
  logoutUser,
} from "./auth.js";
import { initTheme } from "./theme.js";
import { initThemeCustomizer } from "./theme-customizer.js";
import { loadSiteTheme } from "./site-theme.js";
import { closeAllDropdowns, initHeaderControls } from "./navigation.js";
import { PullToRefresh } from "./swipe-handler.js";
import { createOverview } from "./admin-overview.js";
import { createVisitors } from "./admin-visitors.js";
import { createUsers } from "./admin-users.js";
import { createInbox } from "./admin-inbox.js";
import { createTheme } from "./admin-theme.js";
import { createLogs } from "./admin-logs.js";
import { el, icon } from "./admin-ui.js";
import { ADMIN_PAGE_PERMISSIONS, holds, holdsAny } from "./permissions.js";
import { createDateRangePicker, formatRangeLabel } from "./date-range-picker.js";

const TABS = ["overview", "visitors", "users", "inbox", "theme", "logs"];
// The Inbox holds what anonymous visitors typed into the contact form, so it
// is the admin's alone, like the account list.
const ADMIN_ONLY_TABS = new Set(["users", "inbox", "theme", "logs"]);
// Tabs whose figures depend on the reporting window.
const WINDOWED_TABS = new Set(["overview", "visitors"]);

let booted = false;
let gateSeq = 0;
let role = null;
// The gated account: its role and permissions decide every tab and link.
let account = null;
let activeTab = "overview";
let days = 30;
let customRange = null;
let datePicker = null;
let tabs = null;
// The window each tab last loaded for; null means "not loaded since reset".
const loadedFor = { overview: null, visitors: null, users: null, inbox: null, theme: null, logs: null };
// When each tab last painted, for the "Updated" line beside the refresh.
const loadedAt = { overview: null, visitors: null, users: null, inbox: null, theme: null, logs: null };
let menuListeners = null;
// Set when a tab's own request was refused. The gate then asks /auth/me again:
// a revoked role reads as denied, and a role the API still reports but the
// data routes refuse is shown as denied too, rather than reloaded forever.
let refusedByApi = false;
// Whose token the gate last checked, so a storage event can tell a routine
// refresh in another tab (same account) from a sign-out or a different account.
let gatedSubject = null;

function $(id) {
  return document.getElementById(id);
}

function showState(id) {
  for (const node of document.querySelectorAll(".admin-state, .admin-shell")) {
    node.hidden = node.id !== id;
  }
}

function getTabs() {
  if (!tabs) {
    const onDenied = () => {
      refusedByApi = true;
      initAdminPage();
    };
    tabs = {
      overview: createOverview($("admin-panel-overview"), {
        onDenied,
        // The Distinct IPs tile drills down to Visitors, but only for a role
        // that tab is shown to; for anyone else it stays a plain figure.
        canOpenVisitors: () => Boolean(role) && allowedTabs().includes("visitors"),
        onOpenVisitors: () => selectTab("visitors", { focus: true }),
        // Only the panels this account holds are requested at all: the four
        // aggregates with owner analytics, the errors with the error report.
        includePanel: (key) =>
          holds(account, key === "errors" ? "client_errors" : "owner_analytics"),
      }),
      visitors: createVisitors($("admin-panel-visitors"), { onDenied }),
      users: createUsers($("admin-panel-users"), { onDenied }),
      inbox: createInbox($("admin-panel-inbox"), { onDenied }),
      theme: createTheme($("admin-panel-theme"), { onDenied }),
      logs: createLogs($("admin-panel-logs"), {
        onDenied,
        // Live tail repaints without going through loadTab, so it stamps
        // "Updated" itself.
        onUpdate: () => {
          loadedAt.logs = new Date();
          if (activeTab === "logs") showUpdated();
        },
      }),
    };
  }
  return tabs;
}

/** Everything a previous caller could have seen goes, before anything else. */
function clearPrivateContent() {
  const refreshBtn = $("admin-refresh");
  const controls = $("admin-controls") || document.querySelector(".admin-controls");
  if (refreshBtn && controls && !controls.contains(refreshBtn)) {
    controls.appendChild(refreshBtn);
  }
  for (const name of TABS) {
    getTabs()[name].clear();
    loadedFor[name] = null;
    loadedAt[name] = null;
  }
  role = null;
  account = null;
  showUpdated();
  const badge = $("admin-role-badge");
  if (badge) badge.replaceChildren();
  const who = $("admin-who");
  if (who) who.textContent = "";
  for (const id of ["nav-menu-quant", "nav-menu-hunter"]) {
    const link = $(id);
    if (link) link.hidden = true;
  }
  $("admin-state-empty-links")?.replaceChildren();
}

// --- Account menu -----------------------------------------------------------

function renderSignedOutAccount() {
  menuListeners?.abort();
  menuListeners = null;
  const container = $("nav-auth-container");
  if (!container) return;
  // The SPA's own control opens its sign-in dialog; this page has none, so it
  // is a link to the portfolio, where signing in happens.
  const link = el("a", "header-icon-btn nav-auth-btn");
  link.id = "nav-login-btn";
  link.href = "/";
  link.title = "Log In";
  link.setAttribute("aria-label", "Log in on the portfolio");
  link.appendChild(icon("right-to-bracket"));
  container.replaceChildren(link);
}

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
  const adminLink = el("a", "nav-dropdown-item");
  adminLink.id = "nav-admin-btn";
  adminLink.href = "/admin";
  adminLink.setAttribute("aria-current", "page");
  adminLink.append(icon("chart-line"), " Admin Panel");
  const hunterLink = el("a", "nav-dropdown-item");
  hunterLink.id = "nav-hunter-btn";
  hunterLink.href = "/hunter.html";
  hunterLink.append(icon("briefcase"), " Hunter");
  const home = el("a", "nav-dropdown-item");
  home.href = "/";
  home.append(icon("home"), " Back to portfolio");
  const logout = el("button", "nav-dropdown-item");
  logout.type = "button";
  logout.id = "nav-logout-btn";
  logout.append(icon("right-from-bracket"), " Logout");
  // Hunter and Quant are each offered only to an account holding that
  // permission (ADR-037), as hunter.html's and quant.html's own menus do.
  const quantLink = el("a", "nav-dropdown-item");
  quantLink.id = "nav-quant-btn";
  quantLink.href = "/quant.html";
  quantLink.append(icon("scale-balanced"), " Quant");
  dropdownContainer.append(
    head,
    adminLink,
    ...(holds(user, "hunter") ? [hunterLink] : []),
    ...(holds(user, "quant") ? [quantLink] : []),
    home,
    logout
  );
  dropdown.appendChild(dropdownContainer);
  container.replaceChildren(button, dropdown);

  // The same disclosure pattern as the SPA's menu in auth-ui.js.
  const items = () => [...dropdown.querySelectorAll(".nav-dropdown-item")];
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
    requestAnimationFrame(() => items()[0]?.focus());
  });
  dropdown.addEventListener("keydown", (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);
    let next = null;
    if (event.key === "ArrowDown") next = list[(index + 1) % list.length];
    else if (event.key === "ArrowUp") next = list[(index - 1 + list.length) % list.length];
    else if (event.key === "Home") next = list[0];
    else if (event.key === "End") next = list[list.length - 1];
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
    showState("admin-state-signin");
    await logoutUser();
    window.location.assign("/");
  });
}

// --- Tabs and the reporting window ------------------------------------------

function allowedTabs() {
  if (!role) return [];
  if (role === "admin") return TABS;
  return TABS.filter((name) => {
    if (ADMIN_ONLY_TABS.has(name)) return false;
    if (name === "overview") return holdsAny(account, ["owner_analytics", "client_errors"]);
    return holds(account, "visitor_ips");
  });
}

/** The first tab this account may open: Visitors for an IP-only superuser. */
function firstTab() {
  return allowedTabs()[0] || "overview";
}

function tabFromHash() {
  // `#logs?service=httpd` names the tab before the `?`; the rest is the tab's own.
  const name = window.location.hash.replace(/^#/, "").split("?")[0];
  return allowedTabs().includes(name) ? name : firstTab();
}

function showUpdated() {
  const node = $("admin-updated");
  if (!node) return;
  const at = loadedAt[activeTab];
  node.textContent = at
    ? `Updated ${at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
    : "";
}

function windowMatches(a, b) {
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (a && b && typeof a === "object" && typeof b === "object") {
    return a.startDate === b.startDate && a.endDate === b.endDate;
  }
  return a === b;
}

/** `force` reloads a tab already loaded for this window - the refresh button. */
function loadTab(name, { force = false } = {}) {
  if (!role || !allowedTabs().includes(name)) return;
  const activeWindow = customRange || days;
  const wanted = WINDOWED_TABS.has(name) ? activeWindow : "all";
  if (!force && windowMatches(loadedFor[name], wanted)) return;
  loadedFor[name] = typeof wanted === "object" ? { ...wanted } : wanted;
  const tab = getTabs()[name];
  const pending = WINDOWED_TABS.has(name) ? tab.load(activeWindow) : tab.load();
  return Promise.resolve(pending).then((painted) => {
    if (painted) {
      loadedAt[name] = new Date();
      if (name === activeTab) showUpdated();
    }
    return painted;
  });
}

function selectTab(name, { focus = false, updateHash = true } = {}) {
  if (!allowedTabs().includes(name)) name = firstTab();
  activeTab = name;
  for (const tabName of TABS) {
    const button = $(`admin-tab-${tabName}`);
    const panel = $(`admin-panel-${tabName}`);
    const selected = tabName === name;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    panel.hidden = !selected;
  }
  if (focus) $(`admin-tab-${name}`).focus();
  // The window picker only means something to the windowed tabs. It is
  // concealed, not removed, so the controls row keeps its width and the tab
  // strip does not jump: visibility:hidden (admin-window--concealed) takes it
  // off screen and out of the accessibility tree, and `inert` out of the
  // tab order.
  const picker = $("admin-window");
  const concealed = !WINDOWED_TABS.has(name);
  picker.classList.toggle("admin-window--concealed", concealed);
  picker.toggleAttribute("inert", concealed);
  const refreshBtn = $("admin-refresh");
  const controls = $("admin-controls") || document.querySelector(".admin-controls");
  if (name !== "users") {
    if (refreshBtn && controls && !controls.contains(refreshBtn)) {
      controls.appendChild(refreshBtn);
    }
  } else {
    const userSearch = $("admin-panel-users")?.querySelector(".admin-search");
    if (refreshBtn && userSearch && refreshBtn.previousElementSibling !== userSearch) {
      userSearch.after(refreshBtn);
    }
  }
  showUpdated();
  if (updateHash) {
    // A tab may keep its own state after the name (Logs keeps its filters),
    // so compare whole hashes built the same way rather than the bare name.
    const suffix = name === "overview" ? "" : getTabs()[name].hashSuffix?.() || "";
    const wanted = name === "overview" ? "" : `#${name}${suffix}`;
    if (window.location.hash !== wanted) {
      window.history.replaceState(null, "", name === "overview" ? window.location.pathname : wanted);
    }
  }
  return loadTab(name);
}

function bindTabs() {
  const list = $("admin-tabs");
  list.addEventListener("click", (event) => {
    const button = event.target.closest("[role=tab]");
    if (button) selectTab(button.dataset.tab);
  });
  // The ARIA tabs pattern: arrows move between tabs, Home and End jump.
  list.addEventListener("keydown", (event) => {
    const visible = allowedTabs();
    const index = visible.indexOf(activeTab);
    let next = null;
    if (event.key === "ArrowRight") next = visible[(index + 1) % visible.length];
    else if (event.key === "ArrowLeft") next = visible[(index - 1 + visible.length) % visible.length];
    else if (event.key === "Home") next = visible[0];
    else if (event.key === "End") next = visible[visible.length - 1];
    if (!next) return;
    event.preventDefault();
    selectTab(next, { focus: true });
  });
  window.addEventListener("hashchange", () => {
    if (role) selectTab(tabFromHash(), { updateHash: false });
  });
}

function bindWindowPicker() {
  const picker = $("admin-window");
  const customBtn = $("admin-custom-btn");

  picker?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-days]");
    if (!button) return;
    const next = Number(button.dataset.days);
    if (next === days && !customRange) return;
    days = next;
    customRange = null;
    for (const option of picker.querySelectorAll("button[data-days]")) {
      option.setAttribute("aria-pressed", String(Number(option.dataset.days) === days));
    }
    if (customBtn) {
      customBtn.setAttribute("aria-pressed", "false");
      const span = customBtn.querySelector("span");
      if (span) span.textContent = "Custom";
    }
    datePicker?.clearRange();
    // The open tab reloads now; the other windowed tab on its next visit.
    loadTab(activeTab);
  });

  if (customBtn) {
    datePicker = createDateRangePicker({
      anchor: customBtn,
      onApply: ({ startDate, endDate }) => {
        customRange = { startDate, endDate };
        for (const option of picker.querySelectorAll("button[data-days]")) {
          option.setAttribute("aria-pressed", "false");
        }
        customBtn.setAttribute("aria-pressed", "true");
        const span = customBtn.querySelector("span");
        if (span) span.textContent = formatRangeLabel(startDate, endDate);
        loadTab(activeTab);
      },
      onReset: () => {
        customRange = null;
        days = 30;
        customBtn.setAttribute("aria-pressed", "false");
        const span = customBtn.querySelector("span");
        if (span) span.textContent = "Custom";
        for (const option of picker.querySelectorAll("button[data-days]")) {
          option.setAttribute("aria-pressed", String(Number(option.dataset.days) === 30));
        }
        loadTab(activeTab);
      },
    });
  }
}

function bindRefresh() {
  const button = $("admin-refresh");
  button.addEventListener("click", async () => {
    // aria-busy rather than `disabled`: disabling the focused button would
    // drop keyboard focus to the page while the tab reloads.
    if (button.getAttribute("aria-busy") === "true") return;
    button.setAttribute("aria-busy", "true");
    try {
      await loadTab(activeTab, { force: true });
    } finally {
      button.removeAttribute("aria-busy");
    }
  });
}

// --- The gate ---------------------------------------------------------------

function applyRole(user) {
  role = user.role;
  account = user;
  const badge = $("admin-role-badge");
  badge.className = `admin-badge admin-badge--${role}`;
  badge.replaceChildren(
    icon(role === "admin" ? "crown" : "shield-halved"),
    el("span", "", role === "admin" ? "Admin" : "Superuser")
  );
  $("admin-who").textContent = `Signed in as ${user.username || user.email}`;
  // Hunter and Quant each show for an account holding that permission.
  const quant = $("nav-menu-quant");
  if (quant) quant.hidden = !holds(user, "quant");
  const hunter = $("nav-menu-hunter");
  if (hunter) hunter.hidden = !holds(user, "hunter");
  for (const name of TABS) {
    $(`admin-tab-${name}`).hidden = !allowedTabs().includes(name);
  }
  // A tab list of one is noise.
  $("admin-tabs").hidden = allowedTabs().length < 2;
}

/** A superuser whose access is all elsewhere: say so, and link to it. */
function showNothingHere(user) {
  const links = $("admin-state-empty-links");
  const items = [];
  if (holds(user, "hunter")) items.push(["/hunter.html", "briefcase", "Open Hunter"]);
  if (holds(user, "quant")) items.push(["/quant.html", "scale-balanced", "Open Quant"]);
  items.push(["/", "home", "Back to portfolio"]);
  links?.replaceChildren(
    ...items.map(([href, glyph, text], index) => {
      const link = el("a", index === 0 ? "btn" : "btn btn-outline");
      link.href = href;
      link.append(icon(glyph), el("span", "", text));
      return link;
    })
  );
  showState("admin-state-empty");
}

export async function initAdminPage() {
  const seq = ++gateSeq;
  clearPrivateContent();
  gatedSubject = getTokenSubject();

  if (!getAuthToken()) {
    renderSignedOutAccount();
    showState("admin-state-signin");
    return;
  }

  showState("admin-state-loading");
  let user;
  try {
    const response = await authenticatedFetch(`${API_BASE}/auth/me`);
    if (seq !== gateSeq) return;
    if (!response.ok) {
      renderSignedOutAccount();
      showState(isRejectedResponse(response) ? "admin-state-signin" : "admin-state-error");
      return;
    }
    user = await response.json();
  } catch {
    if (seq !== gateSeq) return;
    showState("admin-state-error");
    return;
  }
  if (seq !== gateSeq) return;

  renderAccountMenu(user);
  const refused = refusedByApi;
  refusedByApi = false;
  if ((user.role !== "admin" && user.role !== "superuser") || refused) {
    showState("admin-state-denied");
    return;
  }

  applyRole(user);
  if (user.role !== "admin" && !holdsAny(user, ADMIN_PAGE_PERMISSIONS)) {
    showNothingHere(user);
    return;
  }
  showState("admin-state-content");
  await selectTab(tabFromHash(), { updateHash: false });
}

function boot() {
  if (booted) return;
  booted = true;
  initTheme();
  initHeaderControls();
  initThemeCustomizer();
  loadSiteTheme();
  bindTabs();
  bindWindowPicker();
  bindRefresh();
  // The same pull-to-refresh the SPA uses; `.js-enabled` switches the
  // browser's own off, so without this there would be none.
  new PullToRefresh(document.scrollingElement || document.documentElement, () => window.location.reload());

  // Signing out - here, in another tab, or by a refresh the server refused -
  // must take every figure with it. The gate runs again and decides.
  window.addEventListener("auth-changed", () => initAdminPage());
  // Another tab refreshing the same account's token rotates it every half
  // hour; that must not wipe this page. A removed token, or one for another
  // account, must.
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== AUTH_TOKEN_KEY) return;
    if (!getAuthToken() || getTokenSubject() !== gatedSubject) initAdminPage();
  });
  initAdminPage();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
