/**
 * The admin page's Visitors tab: one row per IP address that opened a
 * session in the reporting window. For the admin and superusers granted
 * visitor IP activity (ADR-037) - the server refuses anyone else
 * (`require_permission`), and admin.js shows the tab to no one else.
 *
 * Addresses are shown in full; that is the owner's recorded decision, and the
 * privacy note says so. Nothing here links an address to an account.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import {
  badge,
  card,
  dataTable,
  el,
  emptyState,
  failureCard,
  formatNumber,
  formatPercent,
  icon,
  pager,
  searchField,
  selectField,
  skeleton,
  timeCell,
} from "./admin-ui.js";

const PAGE_SIZE = 25;
const SORTS = [
  ["last_seen", "Latest activity"],
  ["first_seen", "Newest addresses"],
  ["sessions", "Most sessions"],
  ["events", "Most events"],
];
const COLUMNS = [
  { key: "ip", label: "IP address", className: "admin-cell-ip" },
  { key: "location", label: "Location" },
  { key: "first", label: "First seen" },
  { key: "last", label: "Last seen" },
  { key: "sessions", label: "Sessions", align: "end" },
  { key: "events", label: "Events", align: "end" },
  { key: "signins", label: "Sign-ins", align: "end" },
  { key: "devices", label: "Devices" },
];

function caveats() {
  const details = el("details", "admin-caveats");
  const summary = el("summary", "");
  summary.append(icon("circle-info"), el("span", "", "How to read these figures"));
  const list = el("ul", "");
  [
    "One address is not one person: an office or a phone network can put many people behind one, and one phone roams across several.",
    "Only browsers that run JavaScript open a session, so crawlers and link previews mostly do not appear.",
    "Sessions recorded before the trusted-proxy fix carry the proxy's loopback address rather than the visitor's; those rows are marked Proxy.",
    "Sign-ins are counted from the day sign-in auditing shipped, and a sign-in is never tied to the session it came from.",
    "Locations are approximate, looked up from GeoJS the first time an address appears here; private and proxy addresses have none.",
  ].forEach((text) => list.appendChild(el("li", "", text)));
  details.append(summary, list);
  return details;
}

function ipCell(row) {
  const wrap = el("div", "admin-ip");
  wrap.appendChild(el("span", "admin-ip-address", row.ip_address));
  const badges = el("span", "admin-ip-badges");
  if (row.live) badges.appendChild(badge("Live", "live", "circle"));
  if (row.is_new) badges.appendChild(badge("New", "new"));
  if (row.is_loopback) badges.appendChild(badge("Proxy", "muted"));
  if (badges.childElementCount) wrap.appendChild(badges);
  return wrap;
}

function locationCell(row) {
  const loc = row.location;
  const text = loc ? [loc.city, loc.region, loc.country].filter(Boolean).join(", ") : "";
  if (!text) return el("span", "admin-muted", "—");
  return el("span", "", text);
}

function eventsCell(row) {
  const wrap = el("div", "admin-share");
  wrap.appendChild(el("span", "admin-share-value", formatNumber(row.events)));
  wrap.appendChild(el("span", "admin-share-ratio", formatPercent(row.share)));
  return wrap;
}

function signInsCell(row) {
  if (!row.sign_ins && !row.last_sign_in_at) return el("span", "admin-muted", "—");
  const wrap = el("div", "admin-stack");
  wrap.appendChild(el("span", "", formatNumber(row.sign_ins)));
  if (row.last_sign_in_at) {
    const last = el("span", "admin-muted admin-small");
    last.append("last ", timeCell(row.last_sign_in_at));
    wrap.appendChild(last);
  }
  return wrap;
}

function devicesCell(row) {
  if (!row.devices?.length) return el("span", "admin-muted", "—");
  const list = el("span", "admin-chips");
  row.devices.forEach((device) => {
    list.appendChild(el("span", "admin-chip", `${device.device} ×${formatNumber(device.count)}`));
  });
  return list;
}

export function createVisitors(root, { onDenied = () => {} } = {}) {
  let q = "";
  let sort = "last_seen";
  let offset = 0;
  let loadSeq = 0;
  let resultsHost = null;

  function clear() {
    loadSeq += 1;
    root.replaceChildren();
    resultsHost = null;
    q = "";
    sort = "last_seen";
    offset = 0;
  }

  function build() {
    root.replaceChildren();
    root.appendChild(caveats());
    const toolbar = el("div", "admin-toolbar");
    toolbar.append(
      searchField({
        id: "admin-visitors-search",
        label: "Filter by IP address prefix",
        placeholder: "IP prefix, e.g. 203.0.113",
        value: q,
        maxLength: 64,
        pattern: "[0-9A-Fa-f:.]+",
        onSubmit: (value) => {
          q = value;
          offset = 0;
          fetchPage();
        },
      }),
      selectField({
        id: "admin-visitors-sort",
        label: "Sort by",
        options: SORTS,
        value: sort,
        onChange: (value) => {
          sort = value;
          offset = 0;
          fetchPage();
        },
      }),
    );
    root.appendChild(toolbar);
    resultsHost = el("div", "admin-results");
    resultsHost.setAttribute("aria-live", "polite");
    root.appendChild(resultsHost);
  }

  let currentWindow = 30;

  function url() {
    const params = new URLSearchParams({ sort, offset: String(offset), limit: String(PAGE_SIZE) });
    if (currentWindow && typeof currentWindow === "object" && (currentWindow.startDate || currentWindow.start_date)) {
      params.set("start_date", currentWindow.startDate || currentWindow.start_date);
      params.set("end_date", currentWindow.endDate || currentWindow.end_date);
    } else {
      params.set("days", String(typeof currentWindow === "number" ? currentWindow : 30));
    }
    if (q) params.set("q", q);
    return `${API_BASE}/admin/analytics/ip-activity?${params}`;
  }

  async function fetchPage() {
    const seq = ++loadSeq;
    if (!resultsHost) build();
    if (!resultsHost.childElementCount) resultsHost.appendChild(skeleton(5));
    root.dataset.busy = "true";
    let result;
    try {
      const response = await authenticatedFetch(url());
      result = response.ok ? { data: await response.json() } : { error: response.status };
    } catch {
      result = { error: "network" };
    }
    if (seq !== loadSeq) return false;
    root.dataset.busy = "false";
    if (result.error === 401 || result.error === 403) {
      clear();
      onDenied();
      return false;
    }
    paint(result);
    return true;
  }

  function paint({ data, error }) {
    resultsHost.replaceChildren();
    if (error || !data) {
      resultsHost.appendChild(failureCard("Visitor addresses", "network-wired", () => fetchPage()));
      return;
    }
    // "Anonymous sessions only" names this table's population: the Overview's
    // Distinct IPs tile counts every session, so its figure is the larger one.
    const meta = `${formatNumber(data.total_ips)} address${data.total_ips === 1 ? "" : "es"} · anonymous sessions only · ${formatNumber(data.total_events)} events`;
    const { node, body } = card({
      title: q ? `Addresses starting ${q}` : "Visitor addresses",
      iconName: "network-wired",
      meta,
      className: "admin-card--table",
    });
    if (!data.items?.length) {
      body.appendChild(
        emptyState(q ? "No address with that prefix opened a session in this window." : "No sessions in this window."),
      );
    } else {
      body.appendChild(
        dataTable({
          caption: `Visitor IP addresses, last ${data.window_days} days`,
          columns: COLUMNS,
          rows: data.items,
          rowKey: (row) => row.ip_address,
          cell: (row, column) => {
            switch (column.key) {
              case "ip":
                return ipCell(row);
              case "location":
                return locationCell(row);
              case "first":
                return timeCell(row.first_seen_at);
              case "last":
                return timeCell(row.last_seen_at);
              case "sessions":
                return formatNumber(row.sessions);
              case "events":
                return eventsCell(row);
              case "signins":
                return signInsCell(row);
              default:
                return devicesCell(row);
            }
          },
        }),
      );
      if (data.total_ips > data.limit) {
        body.appendChild(
          pager({
            offset: data.offset,
            limit: data.limit,
            total: data.total_ips,
            noun: "addresses",
            onChange: (next) => {
              offset = next;
              fetchPage();
            },
          }),
        );
      }
    }
    resultsHost.appendChild(node);
  }

  return {
    /** Load for a window; a new window starts again from the first page. */
    load(nextWindow) {
      const changed =
        typeof nextWindow === "object"
          ? nextWindow?.startDate !== currentWindow?.startDate || nextWindow?.endDate !== currentWindow?.endDate
          : nextWindow !== currentWindow;
      if (changed) offset = 0;
      currentWindow = nextWindow;
      return fetchPage();
    },
    clear,
  };
}
