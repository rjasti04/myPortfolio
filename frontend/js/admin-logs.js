/**
 * The admin page's Logs tab: the owner's view of the Valkey buffer that Vector
 * fills from journald (FastAPI, httpd, the Hunter worker) and the httpd and
 * Alembic log files, read through `GET /admin/logs`.
 *
 * Admin only. Every string that came from a log line - message, host, request
 * id, metadata - reaches the document through `textContent`, never markup.
 *
 * The header and toolbar are built once per sign-in and never rebuilt.
 * Rebuilding them on every response used to drop focus out of the search box
 * mid-word. Only the rows, the summary and the footer repaint, and the rows
 * repaint in place: live tail prepends, "Load older" appends, and an expand
 * toggles one drawer.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import { badge, el, emptyState, failureCard, formatNumber, icon, skeleton } from "./admin-ui.js";

const SERVICES = [
  ["all", "All"],
  ["fastapi", "FastAPI"],
  ["httpd", "httpd"],
  ["alembic", "Alembic"],
  ["worker", "Worker"],
  ["system", "System"],
];
const LEVELS = [
  ["ALL", "All"],
  ["INFO", "Info+"],
  ["WARNING", "Warn+"],
  ["ERROR", "Error+"],
];
const SERVICE_LABELS = Object.fromEntries(SERVICES.slice(1));
// Colour only where it means something: warnings and worse. DEBUG and INFO
// read from their label, and services carry no colour at all.
const LEVEL_BADGE = { DEBUG: "muted", INFO: "muted", WARNING: "warn", ERROR: "danger", CRITICAL: "danger" };

const PAGE_SIZE = 100;
const MAX_ROWS = 1000;
const LIVE_MS = 3000;
const BACKOFF_MS = [3000, 6000, 12000, 30000];
const SEARCH_DEBOUNCE_MS = 300;
// Scrolled further than this from the top counts as reading: new entries wait.
const READING_OFFSET_PX = 8;
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
const QUERY_MAX = 200;

const DEFAULT_FILTERS = Object.freeze({ service: "all", level: "ALL", query: "", requestId: "" });

export function createLogs(panelNode, { onDenied, onUpdate } = {}) {
  let filters = { ...DEFAULT_FILTERS };
  let entries = []; // newest first, exactly what the list shows
  let pending = []; // newer entries held back while the owner reads
  let response = null; // the last newest-page answer, without its rows
  let nextCursor = null;
  let hasMore = false;
  let truncated = false;
  let scannedTotal = 0;
  let oldestScannedAt = null;
  const expanded = new Set();

  let live = false;
  let liveTimer = null;
  let failures = 0;
  let searchTimer = null;
  let olderBusy = false;
  let foregroundBusy = false;
  // Every newest-page request takes the next number. A response that comes
  // back under an older number - a filter changed, or the tab was cleared,
  // while it was in flight - is dropped unpainted.
  let seq = 0;
  let controller = null;
  let hashRead = false;
  let ui = null;

  // --- Small helpers ------------------------------------------------------

  function filtersActive() {
    return (
      filters.service !== DEFAULT_FILTERS.service ||
      filters.level !== DEFAULT_FILTERS.level ||
      Boolean(filters.query) ||
      Boolean(filters.requestId)
    );
  }

  function params(extra = {}) {
    const search = new URLSearchParams();
    if (filters.service !== "all") search.set("service", filters.service);
    if (filters.level !== "ALL") search.set("level", filters.level);
    if (filters.query) search.set("query", filters.query);
    if (filters.requestId) search.set("request_id", filters.requestId);
    search.set("limit", String(PAGE_SIZE));
    for (const [key, value] of Object.entries(extra)) search.set(key, value);
    return search;
  }

  async function request(search, { signal } = {}) {
    const res = await authenticatedFetch(`${API_BASE}/admin/logs?${search.toString()}`, signal ? { signal } : {});
    if (res.status === 401 || res.status === 403) {
      const error = new Error("denied");
      error.denied = true;
      throw error;
    }
    if (!res.ok) {
      throw new Error(
        res.status === 429 ? "Too many log requests right now." : `The logs request failed (${res.status}).`,
      );
    }
    return res.json();
  }

  function announce(text) {
    if (!ui) return;
    // Cleared first so the same words twice ("Copied") are still read out.
    ui.status.textContent = "";
    ui.status.textContent = text;
  }

  function painted() {
    if (typeof onUpdate === "function") onUpdate();
  }

  function denied() {
    // Off, not just stopped: a poll in flight must not reschedule itself.
    live = false;
    stopLive();
    if (typeof onDenied === "function") onDenied();
  }

  function isReading() {
    return Boolean(ui) && (ui.console.scrollTop > READING_OFFSET_PX || expanded.size > 0);
  }

  // --- URL hash: #logs?service=httpd&level=ERROR&q=timeout&rid=... --------

  function readHashOnce() {
    if (hashRead) return;
    hashRead = true;
    const hash = window.location.hash || "";
    if (!hash.startsWith("#logs?")) return;
    const query = new URLSearchParams(hash.slice("#logs?".length));
    const service = query.get("service");
    const level = query.get("level");
    const text = (query.get("q") || "").trim().slice(0, QUERY_MAX);
    const rid = query.get("rid") || "";
    if (SERVICES.some(([key]) => key === service)) filters.service = service;
    if (LEVELS.some(([key]) => key === level)) filters.level = level;
    filters.query = text;
    filters.requestId = REQUEST_ID.test(rid) ? rid : "";
  }

  function hashSuffix() {
    readHashOnce();
    const query = new URLSearchParams();
    if (filters.service !== "all") query.set("service", filters.service);
    if (filters.level !== "ALL") query.set("level", filters.level);
    if (filters.query) query.set("q", filters.query);
    if (filters.requestId) query.set("rid", filters.requestId);
    const text = query.toString();
    return text ? `?${text}` : "";
  }

  function writeHash() {
    // Only while Logs is the open tab: the hash names the tab first.
    if (panelNode.hidden) return;
    const wanted = `#logs${hashSuffix()}`;
    if (window.location.hash !== wanted) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${wanted}`);
    }
  }

  // --- Building the persistent structure ----------------------------------

  function filterGroup(label, options, key, dataName) {
    const group = el("div", "admin-window admin-log-filter");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    for (const [value, text] of options) {
      const button = el("button", "admin-window-btn", text);
      button.type = "button";
      button.dataset[dataName] = value;
      button.setAttribute("aria-pressed", String(filters[key] === value));
      button.addEventListener("click", () => {
        if (filters[key] === value) return;
        filters[key] = value;
        applyFilters();
      });
      group.appendChild(button);
    }
    return group;
  }

  function build() {
    if (ui) return;
    const root = el("div", "admin-log");

    const header = el("div", "admin-log-header");
    const titles = el("div", "admin-log-titles");
    titles.append(
      el("h2", "admin-log-title", "Service logs"),
      el(
        "p",
        "admin-log-subtitle",
        "Newest first, from the Valkey buffer Vector fills from journald and the httpd and Alembic logs.",
      ),
    );
    const liveBtn = el("button", "admin-btn admin-btn--sm admin-log-live");
    liveBtn.type = "button";
    liveBtn.setAttribute("aria-pressed", "false");
    liveBtn.title = "Start live tail";
    const dot = el("span", "admin-log-live-dot");
    dot.setAttribute("aria-hidden", "true");
    liveBtn.append(dot, el("span", "", "Live tail"));
    liveBtn.addEventListener("click", () => setLive(!live));
    header.append(titles, liveBtn);

    const toolbar = el("div", "admin-log-toolbar");
    const serviceGroup = filterGroup("Filter by service", SERVICES, "service", "service");
    const levelGroup = filterGroup("Filter by minimum level", LEVELS, "level", "level");

    const search = el("div", "admin-log-search");
    const searchId = `admin-log-search-${Math.random().toString(36).slice(2, 8)}`;
    const searchLabel = el("label", "sr-only", "Search logs");
    searchLabel.htmlFor = searchId;
    const input = el("input", "admin-log-search-input");
    input.id = searchId;
    input.type = "search";
    input.placeholder = "Search logs";
    input.maxLength = QUERY_MAX;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = filters.query;
    const commitSearch = () => {
      clearTimeout(searchTimer);
      const value = input.value.trim();
      if (value === filters.query) return;
      filters.query = value;
      applyFilters();
    };
    input.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
    });
    // The native clear button and Enter both mean "now", not in 300 ms.
    input.addEventListener("search", commitSearch);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        commitSearch();
      }
    });
    search.append(icon("magnifying-glass", "admin-log-search-icon"), searchLabel, input);

    const ridPill = el("span", "admin-log-rid");
    ridPill.hidden = true;
    const ridText = el("span", "admin-log-rid-text");
    const ridClear = el("button", "admin-log-rid-clear");
    ridClear.type = "button";
    ridClear.setAttribute("aria-label", "Clear the request filter");
    ridClear.title = "Clear the request filter";
    ridClear.appendChild(icon("times"));
    ridClear.addEventListener("click", () => {
      filters.requestId = "";
      applyFilters();
      ui.input.focus();
    });
    ridPill.append(icon("filter"), ridText, ridClear);

    const reset = el("button", "admin-btn admin-btn--sm admin-btn--quiet admin-log-reset", "Reset");
    reset.type = "button";
    reset.hidden = true;
    reset.addEventListener("click", () => {
      filters = { ...DEFAULT_FILTERS };
      ui.input.value = "";
      applyFilters();
      // Reset hides itself; land on the first filter rather than the page.
      ui.serviceGroup.querySelector("button")?.focus();
    });

    toolbar.append(serviceGroup, levelGroup, search, ridPill, reset);

    const summary = el("div", "admin-log-summary");

    const consoleNode = el("div", "admin-log-console");
    consoleNode.setAttribute("role", "region");
    consoleNode.setAttribute("aria-label", "Log entries");
    // A scrolling region has to be reachable by keyboard to be scrolled.
    consoleNode.tabIndex = 0;
    const pendingBtn = el("button", "admin-btn admin-btn--sm admin-log-pending");
    pendingBtn.type = "button";
    pendingBtn.hidden = true;
    pendingBtn.addEventListener("click", showPending);
    const notice = el("div", "admin-log-notice");
    const list = el("ol", "admin-log-list");
    consoleNode.append(pendingBtn, notice, list);
    consoleNode.addEventListener("scroll", () => {
      if (pending.length && !isReading()) showPending({ scroll: false });
    });

    const footer = el("div", "admin-log-footer");
    const scope = el("span", "admin-log-scope");
    const olderBtn = el("button", "admin-btn admin-btn--sm admin-log-older");
    olderBtn.type = "button";
    olderBtn.hidden = true;
    olderBtn.append(icon("chevron-down"), el("span", "", "Load older"));
    olderBtn.addEventListener("click", loadOlder);
    footer.append(scope, olderBtn);

    const status = el("div", "sr-only");
    status.setAttribute("role", "status");

    root.append(header, toolbar, summary, consoleNode, footer, status);
    panelNode.replaceChildren(root);
    ui = {
      liveBtn,
      serviceGroup,
      levelGroup,
      input,
      ridPill,
      ridText,
      reset,
      summary,
      console: consoleNode,
      pendingBtn,
      notice,
      list,
      scope,
      olderBtn,
      status,
    };
  }

  function syncControls() {
    for (const button of ui.serviceGroup.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.service === filters.service));
    }
    for (const button of ui.levelGroup.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.level === filters.level));
    }
    // Never under the owner's fingers: a refresh mid-word must not wipe it.
    if (document.activeElement !== ui.input && ui.input.value.trim() !== filters.query) {
      ui.input.value = filters.query;
    }
    ui.ridPill.hidden = !filters.requestId;
    ui.ridText.textContent = filters.requestId ? `Request ${filters.requestId.slice(0, 8)}…` : "";
    ui.ridPill.title = filters.requestId;
    ui.reset.hidden = !filtersActive();
  }

  // --- Rows ---------------------------------------------------------------

  function hasDetails(entry) {
    return Boolean(entry.host) || Boolean(entry.raw && Object.keys(entry.raw).length);
  }

  function timeNode(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return el("span", "admin-log-time", "—");
    const clock = date.toLocaleTimeString(undefined, {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const label = `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${clock}`;
    const node = el("time", "admin-log-time", label);
    node.dateTime = date.toISOString();
    node.title = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
    return node;
  }

  function iconButton(name, label, className) {
    const button = el("button", `admin-btn admin-btn--icon admin-btn--quiet ${className}`);
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.appendChild(icon(name));
    return button;
  }

  function drawerId(entry) {
    return `admin-log-drawer-${entry.id}`;
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      announce("Copied");
    } catch {
      announce("Could not copy - the browser refused clipboard access.");
    }
  }

  function lineText(entry) {
    return [entry.timestamp || "-", entry.service, entry.level, entry.message].join(" ");
  }

  function buildDrawer(entry) {
    const drawer = el("div", "admin-log-drawer");
    drawer.id = drawerId(entry);
    const facts = el("p", "admin-log-facts");
    if (entry.host) facts.appendChild(el("span", "", `Host ${entry.host}`));
    if (entry.request_id) facts.appendChild(el("span", "", `Request ${entry.request_id}`));
    if (facts.childElementCount) drawer.appendChild(facts);
    if (entry.raw && Object.keys(entry.raw).length) {
      drawer.appendChild(el("pre", "admin-log-json", JSON.stringify(entry.raw, null, 2)));
    }
    const copyJson = el("button", "admin-btn admin-btn--sm admin-btn--quiet admin-log-copy-json");
    copyJson.type = "button";
    copyJson.append(icon("copy"), el("span", "", "Copy JSON"));
    copyJson.addEventListener("click", () => copy(JSON.stringify(entry, null, 2)));
    drawer.appendChild(copyJson);
    return drawer;
  }

  function toggle(entry, row, button) {
    const open = !expanded.has(entry.id);
    if (open) {
      expanded.add(entry.id);
      row.appendChild(buildDrawer(entry));
    } else {
      expanded.delete(entry.id);
      row.querySelector(".admin-log-drawer")?.remove();
      // Closing the last drawer ends "reading": release what was held.
      if (pending.length && !isReading()) showPending({ scroll: false });
    }
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-label", open ? "Hide details" : "Show details");
    button.title = button.getAttribute("aria-label");
    button.replaceChildren(icon(open ? "chevron-down" : "chevron-right"));
  }

  function buildRow(entry) {
    const row = el("li", `admin-log-row log-level-${String(entry.level || "INFO").toLowerCase()}`);
    row.dataset.id = entry.id;

    const line = el("div", "admin-log-line");
    const meta = el("div", "admin-log-meta");
    meta.append(
      timeNode(entry.timestamp),
      el("span", "admin-log-service", SERVICE_LABELS[entry.service] || String(entry.service || "")),
      badge(String(entry.level || "INFO"), LEVEL_BADGE[entry.level] || "muted"),
    );
    const message = el("span", "admin-log-msg", entry.message || "—");

    const actions = el("div", "admin-log-actions");
    if (entry.request_id) {
      const rid = iconButton("filter", `Show only request ${entry.request_id}`, "admin-log-rid-btn");
      rid.addEventListener("click", () => {
        filters.requestId = entry.request_id;
        applyFilters();
        ui.ridPill.querySelector("button")?.focus();
      });
      actions.appendChild(rid);
    }
    const copyLine = iconButton("copy", "Copy this line", "admin-log-copy");
    copyLine.addEventListener("click", () => copy(lineText(entry)));
    actions.appendChild(copyLine);

    if (hasDetails(entry)) {
      const open = expanded.has(entry.id);
      const expand = iconButton(
        open ? "chevron-down" : "chevron-right",
        open ? "Hide details" : "Show details",
        "admin-log-expand",
      );
      expand.setAttribute("aria-expanded", String(open));
      expand.setAttribute("aria-controls", drawerId(entry));
      expand.addEventListener("click", () => toggle(entry, row, expand));
      actions.appendChild(expand);
    }

    line.append(meta, message, actions);
    row.appendChild(line);
    if (expanded.has(entry.id) && hasDetails(entry)) row.appendChild(buildDrawer(entry));
    return row;
  }

  function renderRows() {
    ui.list.replaceChildren(...entries.map(buildRow));
  }

  function enforceCap() {
    if (entries.length <= MAX_ROWS) return;
    const dropped = new Set(entries.splice(MAX_ROWS).map((entry) => entry.id));
    for (const id of dropped) expanded.delete(id);
    for (const row of [...ui.list.children]) {
      if (dropped.has(row.dataset.id)) row.remove();
    }
    // The dropped tail had the paging position; it cannot be resumed honestly.
    truncated = true;
    hasMore = false;
    nextCursor = null;
  }

  // --- Painting the answers -----------------------------------------------

  function setBusy(busy) {
    if (!ui) return;
    if (busy) ui.console.setAttribute("aria-busy", "true");
    else ui.console.removeAttribute("aria-busy");
  }

  function clearNotice() {
    ui.notice.replaceChildren();
  }

  function showNotice(text, kind = "warn") {
    const node = el("p", `admin-log-alert admin-log-alert--${kind}`);
    node.setAttribute("role", kind === "error" ? "alert" : "status");
    node.append(icon(kind === "error" ? "triangle-exclamation" : "circle-info"), el("span", "", text));
    ui.notice.replaceChildren(node);
  }

  function renderSummary() {
    const node = ui.summary;
    node.replaceChildren();
    if (!response) return;
    const statusText =
      response.status === "connected"
        ? `Valkey connected · ${formatNumber(response.total_buffered)} buffered`
        : response.status === "empty"
          ? "Valkey connected · buffer empty"
          : "Log store unavailable";
    const status = el("span", "admin-log-store");
    status.append(
      icon(response.status === "connected" || response.status === "empty" ? "circle-info" : "triangle-exclamation"),
      el("span", "", statusText),
    );
    node.appendChild(status);

    const counts = Array.isArray(response.summary) ? response.summary : null;
    if (!counts || !response.summary_scanned) return;
    const group = el("div", "admin-log-health");
    group.appendChild(el("span", "admin-log-health-label", `Newest ${formatNumber(response.summary_scanned)}:`));
    if (!counts.length) {
      group.appendChild(el("span", "admin-log-health-clear", "no warnings or errors"));
    }
    for (const item of counts) {
      const parts = [];
      if (item.errors) parts.push(`${formatNumber(item.errors)} ${item.errors === 1 ? "error" : "errors"}`);
      if (item.warnings) parts.push(`${formatNumber(item.warnings)} ${item.warnings === 1 ? "warning" : "warnings"}`);
      const label = `${SERVICE_LABELS[item.service] || item.service} · ${parts.join(", ")}`;
      const button = el("button", `admin-log-health-btn${item.errors ? " admin-log-health-btn--error" : ""}`, label);
      button.type = "button";
      button.title = `Show ${SERVICE_LABELS[item.service] || item.service} ${item.errors ? "errors" : "warnings"}`;
      button.addEventListener("click", () => {
        filters = { ...filters, service: item.service, level: item.errors ? "ERROR" : "WARNING" };
        applyFilters();
      });
      group.appendChild(button);
    }
    node.appendChild(group);
  }

  function renderFooter() {
    if (!response || response.status !== "connected") {
      ui.scope.textContent = "";
      ui.olderBtn.hidden = true;
      return;
    }
    const since = oldestScannedAt ? new Date(oldestScannedAt) : null;
    const back =
      since && !Number.isNaN(since.getTime())
        ? ` back to ${since.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
        : "";
    // Say how far the search reached: a miss in the newest few hundred is not
    // a miss in the whole buffer.
    ui.scope.textContent = truncated
      ? `Showing the newest ${formatNumber(MAX_ROWS)} entries. Reload to page further back.`
      : `${formatNumber(entries.length)} shown · searched the newest ${formatNumber(scannedTotal)} of ${formatNumber(response.total_buffered)}${back}`;
    ui.olderBtn.hidden = !(hasMore && nextCursor) || entries.length >= MAX_ROWS;
  }

  function renderEmpty() {
    if (entries.length || !response) return;
    if (response.status === "empty") {
      ui.list.replaceChildren(el("li", "admin-log-empty-row", ""));
      ui.list.firstChild.appendChild(
        emptyState("The buffer is empty: nothing has been logged since Vector started writing to it.", "file-lines"),
      );
      return;
    }
    if (response.status !== "connected") return;
    const text = filtersActive()
      ? `No entries match in the newest ${formatNumber(scannedTotal)} searched.${hasMore ? " Load older to search further back." : ""}`
      : "No entries to show.";
    ui.list.replaceChildren(el("li", "admin-log-empty-row"));
    ui.list.firstChild.appendChild(emptyState(text, "magnifying-glass"));
  }

  function paintNewest(data) {
    response = { ...data, logs: undefined };
    nextCursor = data.next_cursor || null;
    hasMore = Boolean(data.has_more);
    truncated = false;
    scannedTotal = Number(data.scanned || 0);
    oldestScannedAt = data.oldest_scanned_at || null;
    pending = [];
    ui.pendingBtn.hidden = true;
    entries = Array.isArray(data.logs) ? data.logs.slice(0, MAX_ROWS) : [];
    // Keep a drawer open across a reload only if its entry is still here.
    const ids = new Set(entries.map((entry) => entry.id));
    for (const id of [...expanded]) if (!ids.has(id)) expanded.delete(id);

    clearNotice();
    if (data.status === "error" || data.status === "unconfigured") {
      ui.list.replaceChildren();
      const card = failureCard("Log store unavailable", "triangle-exclamation", () => loadNewest());
      card
        .querySelector(".admin-card-body")
        ?.appendChild(el("p", "admin-log-detail", data.detail || "The API could not read the log buffer."));
      ui.notice.appendChild(card);
    } else {
      renderRows();
      renderEmpty();
    }
    renderSummary();
    renderFooter();
    painted();
  }

  function paintFailure(error) {
    ui.list.replaceChildren();
    response = null;
    renderSummary();
    const card = failureCard("Logs unavailable", "triangle-exclamation", () => loadNewest());
    card
      .querySelector(".admin-card-body")
      ?.appendChild(el("p", "admin-log-detail", error.message || "The logs request failed."));
    ui.notice.replaceChildren(card);
    ui.scope.textContent = "";
    ui.olderBtn.hidden = true;
  }

  // --- Requests -------------------------------------------------------------

  async function loadNewest() {
    build();
    syncControls();
    const mine = ++seq;
    controller?.abort();
    controller = typeof AbortController === "function" ? new AbortController() : null;
    foregroundBusy = true;
    if (!response && !entries.length) {
      // First paint: placeholder rows under a toolbar that is already usable.
      ui.notice.replaceChildren();
      ui.list.replaceChildren(el("li", "admin-log-skeleton-row"));
      ui.list.firstChild.appendChild(skeleton(3));
    }
    setBusy(true);
    try {
      const data = await request(params(), { signal: controller?.signal });
      if (mine !== seq) return false;
      paintNewest(data);
      return true;
    } catch (error) {
      if (mine !== seq) return false;
      if (error.denied) {
        denied();
        return false;
      }
      paintFailure(error);
      return false;
    } finally {
      if (mine === seq) {
        foregroundBusy = false;
        controller = null;
        setBusy(false);
      }
    }
  }

  function applyFilters() {
    clearTimeout(searchTimer);
    // Text typed but not yet debounced goes with the click that interrupted it.
    if (ui) filters.query = ui.input.value.trim().slice(0, QUERY_MAX);
    expanded.clear();
    pending = [];
    entries = [];
    // The cursor belonged to the old filters; never page them on.
    nextCursor = null;
    hasMore = false;
    if (ui) {
      ui.pendingBtn.hidden = true;
      ui.olderBtn.hidden = true;
    }
    syncControls();
    writeHash();
    loadNewest();
  }

  function merge(fresh) {
    const known = new Set([...pending, ...entries].map((entry) => entry.id));
    const incoming = fresh.filter((entry) => !known.has(entry.id));
    if (!incoming.length) return;
    if (isReading()) {
      pending = [...incoming, ...pending];
      ui.pendingBtn.replaceChildren(
        icon("arrow-up"),
        el("span", "", `${formatNumber(pending.length)} new ${pending.length === 1 ? "entry" : "entries"}`),
      );
      ui.pendingBtn.hidden = false;
      return;
    }
    if (!entries.length) ui.list.replaceChildren();
    entries = [...incoming, ...entries];
    ui.list.prepend(...incoming.map(buildRow));
    enforceCap();
    renderFooter();
  }

  function showPending({ scroll = true } = {}) {
    if (!pending.length) return;
    const hadFocus = document.activeElement === ui.pendingBtn;
    const count = pending.length;
    if (!entries.length) ui.list.replaceChildren();
    entries = [...pending, ...entries];
    ui.list.prepend(...pending.map(buildRow));
    pending = [];
    ui.pendingBtn.hidden = true;
    enforceCap();
    renderFooter();
    if (scroll) ui.console.scrollTop = 0;
    // The button just hid itself; keep the keyboard in the list it revealed.
    if (hadFocus) ui.console.focus();
    announce(`Showing ${formatNumber(count)} new ${count === 1 ? "entry" : "entries"}`);
  }

  async function loadOlder() {
    if (!nextCursor || olderBusy) return;
    const mine = seq;
    olderBusy = true;
    ui.olderBtn.setAttribute("aria-busy", "true");
    try {
      const data = await request(params({ before: nextCursor }));
      if (mine !== seq) return;
      const known = new Set(entries.map((entry) => entry.id));
      const older = (Array.isArray(data.logs) ? data.logs : []).filter((entry) => !known.has(entry.id));
      const room = Math.max(0, MAX_ROWS - entries.length);
      const added = older.slice(0, room);
      if (added.length && !entries.length) ui.list.replaceChildren();
      entries.push(...added);
      ui.list.append(...added.map(buildRow));
      nextCursor = data.next_cursor || null;
      hasMore = Boolean(data.has_more);
      scannedTotal += Number(data.scanned || 0);
      if (data.oldest_scanned_at) oldestScannedAt = data.oldest_scanned_at;
      const hadFocus = document.activeElement === ui.olderBtn;
      renderFooter();
      if (!entries.length) renderEmpty();
      if (hadFocus && ui.olderBtn.hidden) ui.console.focus();
      announce(added.length ? `Loaded ${formatNumber(added.length)} older entries` : "No older entries match");
      painted();
    } catch (error) {
      if (mine !== seq) return;
      if (error.denied) {
        denied();
        return;
      }
      showNotice(`Could not load older entries: ${error.message}`, "error");
    } finally {
      olderBusy = false;
      ui?.olderBtn.removeAttribute("aria-busy");
    }
  }

  // --- Live tail ------------------------------------------------------------

  function schedule(ms) {
    clearTimeout(liveTimer);
    liveTimer = live ? setTimeout(tick, ms) : null;
  }

  function stopLive() {
    clearTimeout(liveTimer);
    liveTimer = null;
  }

  function setLive(on) {
    live = on;
    failures = 0;
    if (ui) {
      ui.liveBtn.setAttribute("aria-pressed", String(on));
      ui.liveBtn.title = on ? "Pause live tail" : "Start live tail";
    }
    if (on) {
      schedule(LIVE_MS);
      announce("Live tail on");
    } else {
      stopLive();
      if (ui) clearNotice();
      announce("Live tail paused");
    }
  }

  async function tick() {
    liveTimer = null;
    if (!live || !ui) return;
    // Hidden behind another admin tab, or the browser tab is in the
    // background: ask for nothing, look again on the next beat.
    if (panelNode.hidden || document.hidden || foregroundBusy || !response) {
      schedule(LIVE_MS);
      return;
    }
    const mine = seq;
    const newest = pending[0]?.id || entries[0]?.id || null;
    let delay = LIVE_MS;
    try {
      const data = await request(params(newest ? { after: newest } : {}));
      if (mine !== seq || !live) return;
      if (data.status === "error" || data.status === "unconfigured") {
        throw new Error(data.detail || "The log store is unavailable.");
      }
      if (failures) clearNotice();
      failures = 0;
      if (data.gap) {
        // More arrived than the server would scan to bridge: start over.
        await loadNewest();
      } else if (!newest) {
        // Nothing on screen to anchor on, so this was a newest-page read.
        if (Array.isArray(data.logs) && data.logs.length) paintNewest(data);
        else painted();
      } else {
        merge(Array.isArray(data.logs) ? data.logs : []);
        painted();
      }
    } catch (error) {
      if (mine !== seq || !live) return;
      if (error.denied) {
        denied();
        return;
      }
      delay = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)];
      failures += 1;
      // Keep the rows the owner was reading; say what happened above them.
      showNotice(`Live tail could not refresh: ${error.message} Retrying in ${Math.round(delay / 1000)} s.`);
    } finally {
      // Whatever happened to this poll - superseded by a filter click, a gap
      // reload - live tail carries on until it is switched off or cleared.
      if (live) schedule(delay);
    }
  }

  // --- Public ---------------------------------------------------------------

  function clear() {
    seq += 1;
    controller?.abort();
    controller = null;
    live = false;
    stopLive();
    clearTimeout(searchTimer);
    filters = { ...DEFAULT_FILTERS };
    entries = [];
    pending = [];
    response = null;
    nextCursor = null;
    hasMore = false;
    truncated = false;
    scannedTotal = 0;
    oldestScannedAt = null;
    failures = 0;
    olderBusy = false;
    foregroundBusy = false;
    expanded.clear();
    // The next sign-in reads the hash afresh rather than inheriting state.
    hashRead = false;
    ui = null;
    panelNode.replaceChildren();
  }

  return {
    load: () => {
      readHashOnce();
      build();
      return loadNewest();
    },
    clear,
    hashSuffix,
  };
}
