/**
 * The admin page's Logs tab: centralized log monitoring, searching, and live tail
 * across FastAPI, HTTPD, Alembic, and OS services streamed through Valkey/Redis.
 *
 * Admin only. Strict CSP compliance: all strings (log lines, stack traces, headers)
 * reach the DOM through `textContent` and `el(...)`, strictly zero `innerHTML`.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import { badge, card, el, emptyState, failureCard, icon, skeleton } from "./admin-ui.js";

const SERVICES = [
  ["all", "All Services"],
  ["fastapi", "FastAPI"],
  ["httpd", "HTTPD"],
  ["alembic", "Alembic"],
  ["system", "System"],
];

const LEVELS = [
  ["ALL", "All Levels"],
  ["INFO", "INFO+"],
  ["WARNING", "WARN+"],
  ["ERROR", "ERROR"],
];

const SERVICE_COLORS = {
  fastapi: "ok",
  httpd: "admin",
  alembic: "superuser",
  system: "muted",
};

const LEVEL_COLORS = {
  DEBUG: "muted",
  INFO: "ok",
  WARNING: "warn",
  ERROR: "danger",
  CRITICAL: "danger",
};

export function createLogs(panelNode, { onDenied } = {}) {
  let activeService = "all";
  let activeLevel = "ALL";
  let searchQuery = "";
  let liveTail = false;
  let liveTimer = null;
  let loading = false;
  let logsData = null;
  let expandedRows = new Set();
  let searchDebounce = null;

  function denied() {
    clearTimer();
    if (typeof onDenied === "function") onDenied();
  }

  function clearTimer() {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
  }

  function setLiveTail(enabled, btn = null) {
    liveTail = enabled;
    clearTimer();
    if (liveTail) {
      liveTimer = setInterval(() => {
        fetchLogs({ background: true });
      }, 3000);
    }
    const button = btn || panelNode.querySelector(".admin-live-toggle");
    if (button) {
      button.className = `btn btn-sm admin-live-toggle ${liveTail ? "btn-live-active" : "btn-outline"}`;
      button.setAttribute("aria-pressed", String(liveTail));
      const dot = button.querySelector(".live-indicator-dot");
      if (dot) dot.className = `live-indicator-dot ${liveTail ? "pulsing" : ""}`;
      const icn = button.querySelector(".live-toggle-icon");
      if (icn) icn.className = `fas fa-${liveTail ? "pause" : "play"} live-toggle-icon`;
      const txt = button.querySelector(".live-toggle-text");
      if (txt) txt.textContent = liveTail ? "Live Tail: ON" : "Live Tail: OFF";
    }
  }

  async function fetchLogs({ background = false } = {}) {
    if (loading && !background) return;
    loading = true;

    if (!background) {
      renderLoading();
    }

    const params = new URLSearchParams();
    if (activeService && activeService !== "all") params.set("service", activeService);
    if (activeLevel && activeLevel !== "ALL") params.set("level", activeLevel);
    if (searchQuery.trim()) params.set("query", searchQuery.trim());
    params.set("limit", "100");

    try {
      const url = `${API_BASE}/admin/logs?${params.toString()}`;
      const response = await authenticatedFetch(url);

      if (response.status === 401 || response.status === 403) {
        denied();
        return false;
      }

      if (!response.ok) {
        throw new Error(`Failed to load logs: ${response.status} ${response.statusText}`);
      }

      logsData = await response.json();
      renderContent();
      return true;
    } catch (err) {
      renderError(err.message || "Could not retrieve logs from Valkey server.");
      return false;
    } finally {
      loading = false;
    }
  }

  function renderLoading() {
    panelNode.replaceChildren();
    const wrapper = el("div", "admin-logs-container");
    const header = buildHeader();
    const { node, body } = card({ title: "Loading logs…" });
    body.append(
      skeleton({ width: "100%", height: "40px" }),
      skeleton({ width: "100%", height: "40px" }),
      skeleton({ width: "100%", height: "40px" })
    );
    wrapper.append(header, node);
    panelNode.appendChild(wrapper);
  }

  function renderError(message) {
    panelNode.replaceChildren();
    const wrapper = el("div", "admin-logs-container");
    const header = buildHeader();
    const failure = failureCard({
      title: "Logs Unavailable",
      body: message,
      onRetry: () => fetchLogs(),
    });
    wrapper.append(header, failure);
    panelNode.appendChild(wrapper);
  }

  function buildHeader() {
    const header = el("div", "admin-logs-header");
    const titles = el("div", "admin-logs-titles");
    const h2 = el("h2", "admin-logs-title", "Operational Service Logs");
    const p = el(
      "p",
      "admin-logs-subtitle",
      "Aggregated systemd and service events streamed via Valkey/Redis"
    );
    titles.append(h2, p);

    const actions = el("div", "admin-logs-actions");

    // Live tail toggle button
    const liveBtn = el("button", `btn btn-sm admin-live-toggle ${liveTail ? "btn-live-active" : "btn-outline"}`);
    liveBtn.type = "button";
    liveBtn.setAttribute("aria-pressed", String(liveTail));

    const liveDot = el("span", `live-indicator-dot ${liveTail ? "pulsing" : ""}`);
    const liveIcon = icon(liveTail ? "pause" : "play", "live-toggle-icon");
    const liveText = el("span", "live-toggle-text", liveTail ? "Live Tail: ON" : "Live Tail: OFF");

    liveBtn.append(liveDot, liveIcon, liveText);
    liveBtn.addEventListener("click", () => {
      setLiveTail(!liveTail, liveBtn);
    });

    // Refresh button
    const refreshBtn = el("button", "btn btn-sm btn-outline");
    refreshBtn.type = "button";
    refreshBtn.title = "Refresh logs now";
    refreshBtn.append(icon("rotate-right"), el("span", "", "Refresh"));
    refreshBtn.addEventListener("click", () => {
      fetchLogs();
    });

    actions.append(liveBtn, refreshBtn);
    header.append(titles, actions);
    return header;
  }

  function buildToolbar() {
    const toolbar = el("div", "admin-logs-toolbar");

    // 1. Service Filter Chips
    const serviceGroup = el("div", "admin-filter-group", "");
    serviceGroup.setAttribute("role", "group");
    serviceGroup.setAttribute("aria-label", "Filter by service");

    for (const [key, label] of SERVICES) {
      const btn = el(
        "button",
        `admin-chip ${activeService === key ? "active" : ""}`,
        label
      );
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (activeService === key) return;
        activeService = key;
        expandedRows.clear();
        fetchLogs();
      });
      serviceGroup.appendChild(btn);
    }

    // 2. Level Filter Chips
    const levelGroup = el("div", "admin-filter-group", "");
    levelGroup.setAttribute("role", "group");
    levelGroup.setAttribute("aria-label", "Filter by severity level");

    for (const [key, label] of LEVELS) {
      const btn = el(
        "button",
        `admin-chip ${activeLevel === key ? "active" : ""}`,
        label
      );
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (activeLevel === key) return;
        activeLevel = key;
        expandedRows.clear();
        fetchLogs();
      });
      levelGroup.appendChild(btn);
    }

    // 3. Search Field
    const searchWrapper = el("div", "admin-logs-search");
    const searchIcon = icon("search", "search-icon");
    const input = el("input", "admin-search-input");
    input.type = "search";
    input.placeholder = "Search log messages or metadata…";
    input.value = searchQuery;
    input.setAttribute("aria-label", "Search logs");

    input.addEventListener("input", (e) => {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        searchQuery = e.target.value;
        expandedRows.clear();
        fetchLogs();
      }, 300);
    });

    searchWrapper.append(searchIcon, input);
    toolbar.append(serviceGroup, levelGroup, searchWrapper);
    return toolbar;
  }

  function buildMetaBar(data) {
    const metaBar = el("div", "admin-logs-metabar");

    const statusPill = el("div", "admin-logs-status-pill");
    const isConnected = data.status === "connected";
    const statusIcon = icon(isConnected ? "circle-info" : "triangle-exclamation");
    const statusText = el(
      "span",
      "",
      isConnected
        ? `Connected to ${data.key} (${data.total_buffered} buffered)`
        : `Log store: ${data.status}`
    );
    statusPill.append(statusIcon, statusText);

    const countPill = el(
      "div",
      "admin-logs-count-pill",
      `Showing ${data.logs.length} entries`
    );

    metaBar.append(statusPill, countPill);
    return metaBar;
  }

  function renderContent() {
    panelNode.replaceChildren();
    const wrapper = el("div", "admin-logs-container");

    const header = buildHeader();
    const toolbar = buildToolbar();
    wrapper.append(header, toolbar);

    if (!logsData || !logsData.logs || logsData.logs.length === 0) {
      const msg = searchQuery || activeService !== "all" || activeLevel !== "ALL"
        ? "No log entries match your active filter criteria."
        : "No logs have been received in Valkey yet.";
      const empty = emptyState(msg, "file-lines");
      wrapper.appendChild(empty);
      panelNode.appendChild(wrapper);
      return;
    }

    const metaBar = buildMetaBar(logsData);
    wrapper.appendChild(metaBar);

    // Monospace Console Viewport
    const consoleBox = el("div", "admin-logs-console");
    consoleBox.setAttribute("role", "region");
    consoleBox.setAttribute("aria-label", "Log stream entries");

    for (const log of logsData.logs) {
      const row = el("div", `admin-log-row log-level-${log.level.toLowerCase()}`);
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-expanded", String(expandedRows.has(log.id)));

      // Time
      const dt = new Date(log.timestamp);
      const timeStr = !isNaN(dt.getTime())
        ? dt.toLocaleTimeString(undefined, { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })
        : "—";
      const timeEl = el("span", "admin-log-time", timeStr);
      timeEl.title = log.timestamp;

      // Badges
      const serviceColor = SERVICE_COLORS[log.service] || "muted";
      const serviceBadge = badge(log.service, serviceColor);

      const levelColor = LEVEL_COLORS[log.level] || "muted";
      const levelBadge = badge(log.level, levelColor);

      // Message
      const msgEl = el("span", "admin-log-msg", log.message);

      // Caret / Expand Icon
      const hasMeta = Boolean(log.raw && Object.keys(log.raw).length > 0);
      const caret = hasMeta ? icon(expandedRows.has(log.id) ? "chevron-down" : "chevron-right", "admin-log-caret") : el("span");

      const mainLine = el("div", "admin-log-line");
      mainLine.append(timeEl, serviceBadge, levelBadge, msgEl, caret);
      row.appendChild(mainLine);

      // Collapsible Metadata Drawer
      if (hasMeta && expandedRows.has(log.id)) {
        const drawer = el("pre", "admin-log-drawer");
        drawer.textContent = JSON.stringify(log.raw, null, 2);
        row.appendChild(drawer);
      }

      const toggleExpand = () => {
        if (!hasMeta) return;
        if (expandedRows.has(log.id)) {
          expandedRows.delete(log.id);
        } else {
          expandedRows.add(log.id);
        }
        renderContent();
      };

      row.addEventListener("click", toggleExpand);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleExpand();
        }
      });

      consoleBox.appendChild(row);
    }

    wrapper.appendChild(consoleBox);
    panelNode.appendChild(wrapper);
  }

  function clear() {
    clearTimer();
    expandedRows.clear();
    logsData = null;
    panelNode.replaceChildren();
  }

  return {
    load: () => fetchLogs(),
    clear,
  };
}
