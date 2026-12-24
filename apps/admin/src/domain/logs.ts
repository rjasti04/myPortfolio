/**
 * Logs' rules without React, ported from `frontend/js/admin-logs.js`: the owner's view of the
 * Valkey buffer that Vector fills from journald (FastAPI, httpd, the Hunter worker) and the
 * httpd and Alembic log files. Admin only: the server asks the same (`require_admin`).
 *
 * Every string here came from a log line: message, host, request id, metadata. The tab writes
 * each one as React text, and nothing builds a link, an attribute that runs, or markup from one.
 */
import { formatNumber, toDate } from "./format";
import { LOG_LEVELS, LOG_SERVICES } from "./labels/logs";

export type LogService = "fastapi" | "httpd" | "alembic" | "worker" | "system";
export type LogLevel = "DEBUG" | "INFO" | "WARNING" | "ERROR" | "CRITICAL";
export type LogStoreStatus = "connected" | "empty" | "unconfigured" | "error";

/** `LogItem` (`server/schemas/admin_logs.py`). */
export interface LogEntry {
  id: string;
  timestamp: string | null;
  service: LogService;
  level: LogLevel;
  message: string;
  host: string | null;
  request_id: string | null;
  raw: Record<string, unknown> | null;
}

/** `ServiceSummary`. `errors` counts ERROR and CRITICAL. */
export interface ServiceSummary {
  service: LogService;
  warnings: number;
  errors: number;
}

/** `AdminLogsResponse`. */
export interface LogsPage {
  status: LogStoreStatus;
  detail: string | null;
  key: string;
  total_buffered: number;
  scanned: number;
  oldest_scanned_at: string | null;
  has_more: boolean;
  next_cursor: string | null;
  gap: boolean;
  summary: ServiceSummary[] | null;
  summary_scanned: number;
  logs: LogEntry[];
}

/** What the toolbar asks for. `query` and `requestId` are empty when unset. */
export interface LogFilters {
  service: string;
  level: string;
  query: string;
  requestId: string;
}

/**
 * What the list shows for one set of filters: the newest page's answer without its rows, the
 * rows newest first, and the newer rows held back while the owner reads.
 */
export interface LogsView {
  page: Omit<LogsPage, "logs">;
  entries: LogEntry[];
  pending: LogEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  /** Rows past the cap were dropped, and with them the place to page on from. */
  isTruncated: boolean;
  scannedTotal: number;
  oldestScannedAt: string | null;
}

export const PAGE_SIZE = 100;
export const MAX_ROWS = 1000;
export const LIVE_MS = 3000;
export const BACKOFF_MS = [3000, 6000, 12000, 30000] as const;
export const SEARCH_DEBOUNCE_MS = 300;
/** Scrolled further than this from the top counts as reading: new entries wait. */
export const READING_OFFSET_PX = 8;
export const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
export const QUERY_MAX = 200;

export const DEFAULT_FILTERS: Readonly<LogFilters> = Object.freeze({
  service: "all",
  level: "ALL",
  query: "",
  requestId: "",
});

const SERVICE_KEYS = new Set(LOG_SERVICES.map(([key]) => key));
const LEVEL_KEYS = new Set(LOG_LEVELS.map(([key]) => key));
const SERVICE_LABELS: Record<string, string> = Object.fromEntries(LOG_SERVICES.slice(1));

/**
 * The filters an address's query names: `?service=httpd&level=ERROR&q=timeout&rid=…`, the
 * names the live page put after `#logs?`. A value that is not one of the choices, or a
 * request id that fails its check, is left out.
 */
export function filtersFrom(search: string | URLSearchParams): LogFilters {
  const query = typeof search === "string" ? new URLSearchParams(search) : search;
  const service = query.get("service") ?? "";
  const level = query.get("level") ?? "";
  const rid = query.get("rid") ?? "";
  return {
    service: SERVICE_KEYS.has(service) ? service : DEFAULT_FILTERS.service,
    level: LEVEL_KEYS.has(level) ? level : DEFAULT_FILTERS.level,
    query: (query.get("q") ?? "").trim().slice(0, QUERY_MAX),
    requestId: REQUEST_ID.test(rid) ? rid : "",
  };
}

/** The address's query for a set of filters, without its `?`: empty for the defaults. */
export function filtersQuery(filters: LogFilters): string {
  const query = new URLSearchParams();
  if (filters.service !== DEFAULT_FILTERS.service) query.set("service", filters.service);
  if (filters.level !== DEFAULT_FILTERS.level) query.set("level", filters.level);
  if (filters.query) query.set("q", filters.query);
  if (filters.requestId) query.set("rid", filters.requestId);
  return query.toString();
}

/** The route's query, in the live module's order, with `before` or `after` last. */
export function logsQuery(filters: LogFilters, extra: Record<string, string> = {}): string {
  const search = new URLSearchParams();
  if (filters.service !== DEFAULT_FILTERS.service) search.set("service", filters.service);
  if (filters.level !== DEFAULT_FILTERS.level) search.set("level", filters.level);
  if (filters.query) search.set("query", filters.query);
  if (filters.requestId) search.set("request_id", filters.requestId);
  search.set("limit", String(PAGE_SIZE));
  for (const [key, value] of Object.entries(extra)) search.set(key, value);
  return search.toString();
}

export const filtersActive = (filters: LogFilters): boolean =>
  filters.service !== DEFAULT_FILTERS.service ||
  filters.level !== DEFAULT_FILTERS.level ||
  Boolean(filters.query) ||
  Boolean(filters.requestId);

/** How long the live tail waits after its `failures`-th failure in a row (0 for the first). */
export const backoffDelay = (failures: number): number =>
  BACKOFF_MS[Math.min(Math.max(failures, 0), BACKOFF_MS.length - 1)] as number;

/** The store answered, and said it cannot be read. */
export const isStoreDown = (page: Pick<LogsPage, "status">): boolean =>
  page.status === "error" || page.status === "unconfigured";

const rowsOf = (page: Pick<LogsPage, "logs">): LogEntry[] => (Array.isArray(page.logs) ? page.logs : []);

/** The newest page, painted afresh: nothing held back, nothing paged on. */
export function viewFrom(page: LogsPage): LogsView {
  const { logs: _rows, ...rest } = page;
  return {
    page: rest,
    entries: rowsOf(page).slice(0, MAX_ROWS),
    pending: [],
    nextCursor: page.next_cursor || null,
    hasMore: Boolean(page.has_more),
    isTruncated: false,
    scannedTotal: Number(page.scanned || 0),
    oldestScannedAt: page.oldest_scanned_at || null,
  };
}

/** At most 1,000 rows. The dropped tail had the paging position: it cannot be resumed honestly. */
function capped(view: LogsView): LogsView {
  if (view.entries.length <= MAX_ROWS) return view;
  return { ...view, entries: view.entries.slice(0, MAX_ROWS), isTruncated: true, hasMore: false, nextCursor: null };
}

/**
 * A live-tail answer: the entries not already shown or held, on top of the list, or held back
 * while the owner reads (`isReading`). Always a new view, so the paint counts as one.
 */
export function mergeNewer(view: LogsView, fresh: LogEntry[], isReading: boolean): LogsView {
  const known = new Set([...view.pending, ...view.entries].map((entry) => entry.id));
  const incoming = fresh.filter((entry) => !known.has(entry.id));
  if (!incoming.length) return { ...view };
  if (isReading) return { ...view, pending: [...incoming, ...view.pending] };
  return capped({ ...view, entries: [...incoming, ...view.entries] });
}

/** The held entries, on top of the list. */
export function releasePending(view: LogsView): LogsView {
  if (!view.pending.length) return view;
  return capped({ ...view, entries: [...view.pending, ...view.entries], pending: [] });
}

/** "Load older": the next page under the list, as far as the cap allows. */
export function appendOlder(view: LogsView, page: LogsPage): { view: LogsView; added: number } {
  const known = new Set(view.entries.map((entry) => entry.id));
  const older = rowsOf(page).filter((entry) => !known.has(entry.id));
  const added = older.slice(0, Math.max(0, MAX_ROWS - view.entries.length));
  return {
    added: added.length,
    view: {
      ...view,
      entries: [...view.entries, ...added],
      nextCursor: page.next_cursor || null,
      hasMore: Boolean(page.has_more),
      scannedTotal: view.scannedTotal + Number(page.scanned || 0),
      oldestScannedAt: page.oldest_scanned_at || view.oldestScannedAt,
    },
  };
}

export const canLoadOlder = (view: LogsView): boolean =>
  view.hasMore && Boolean(view.nextCursor) && view.entries.length < MAX_ROWS;

/** A row has a drawer only when there is something in it beyond the line. */
export const hasDetails = (entry: LogEntry): boolean =>
  Boolean(entry.host) || Boolean(entry.raw && Object.keys(entry.raw).length);

/** What "Copy this line" copies. */
export const lineText = (entry: LogEntry): string =>
  [entry.timestamp || "-", entry.service, entry.level, entry.message].join(" ");

export const serviceLabel = (service: unknown): string => SERVICE_LABELS[String(service)] || String(service ?? "");

/** A row's time: the date and a 24-hour clock, the whole time on hover. Null for none. */
export function logTime(value: unknown): { label: string; iso: string; title: string } | null {
  const date = toDate(value);
  if (!date) return null;
  const clock = date.toLocaleTimeString(undefined, {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return {
    label: `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${clock}`,
    iso: date.toISOString(),
    title: date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }),
  };
}

/** The store's line above the list. */
export function storeText(page: Pick<LogsPage, "status" | "total_buffered">): string {
  if (page.status === "connected") return `Valkey connected · ${formatNumber(page.total_buffered)} buffered`;
  if (page.status === "empty") return "Valkey connected · buffer empty";
  return LOGS_WORDS.storeUnavailable;
}

/** "httpd · 3 errors, 2 warnings": a summary button. */
export function summaryLabel(item: ServiceSummary): string {
  const parts: string[] = [];
  if (item.errors) parts.push(`${formatNumber(item.errors)} ${item.errors === 1 ? "error" : "errors"}`);
  if (item.warnings) parts.push(`${formatNumber(item.warnings)} ${item.warnings === 1 ? "warning" : "warnings"}`);
  return `${serviceLabel(item.service)} · ${parts.join(", ")}`;
}

export const summaryTitle = (item: ServiceSummary): string =>
  `Show ${serviceLabel(item.service)} ${item.errors ? "errors" : "warnings"}`;

/** The filters a summary button sets: its service, at errors if it has any, else warnings. */
export const summaryFilters = (item: ServiceSummary): Partial<LogFilters> => ({
  service: item.service,
  level: item.errors ? "ERROR" : "WARNING",
});

/**
 * How far the search reached, under the list: a miss in the newest few hundred is not a miss
 * in the whole buffer.
 */
export function scopeText(view: LogsView): string {
  if (view.isTruncated) return `Showing the newest ${formatNumber(MAX_ROWS)} entries. Reload to page further back.`;
  const since = toDate(view.oldestScannedAt);
  const back = since
    ? ` back to ${since.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
    : "";
  return `${formatNumber(view.entries.length)} shown · searched the newest ${formatNumber(view.scannedTotal)} of ${formatNumber(view.page.total_buffered)}${back}`;
}

/** The sentence for a list with no rows, or null when there are rows or nothing to say. */
export function emptyText(view: LogsView, filters: LogFilters): string | null {
  if (view.entries.length) return null;
  if (view.page.status === "empty") return LOGS_WORDS.bufferEmpty;
  if (view.page.status !== "connected") return null;
  if (!filtersActive(filters)) return "No entries to show.";
  return `No entries match in the newest ${formatNumber(view.scannedTotal)} searched.${view.hasMore ? " Load older to search further back." : ""}`;
}

/**
 * The live module's sentence for a request that failed: its own for a 429 and for a status,
 * the app's for no answer at all or a session that could not be renewed.
 */
export function failureText(error: unknown): string {
  const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown };
  if (typeof status === "number" && status > 0 && status !== 401 && status !== 403) {
    return status === 429 ? "Too many log requests right now." : `The logs request failed (${status}).`;
  }
  return typeof message === "string" && message ? message : "The logs request failed.";
}

/** The live module's sentences, word for word. */
export const LOGS_WORDS = {
  title: "Service logs",
  subtitle: "Newest first, from the Valkey buffer Vector fills from journald and the httpd and Alembic logs.",
  liveTail: "Live tail",
  startLive: "Start live tail",
  pauseLive: "Pause live tail",
  liveOn: "Live tail on",
  livePaused: "Live tail paused",
  serviceGroup: "Filter by service",
  levelGroup: "Filter by minimum level",
  search: "Search logs",
  clearRequest: "Clear the request filter",
  reset: "Reset",
  region: "Log entries",
  loadOlder: "Load older",
  copied: "Copied",
  copyFailed: "Could not copy - the browser refused clipboard access.",
  copyLine: "Copy this line",
  copyJson: "Copy JSON",
  showDetails: "Show details",
  hideDetails: "Hide details",
  logsUnavailable: "Logs unavailable",
  storeUnavailable: "Log store unavailable",
  storeDetail: "The API could not read the log buffer.",
  storeDown: "The log store is unavailable.",
  bufferEmpty: "The buffer is empty: nothing has been logged since Vector started writing to it.",
  noWarnings: "no warnings or errors",
  noOlder: "No older entries match",
  onlyRequest: (id: string) => `Show only request ${id}`,
  requestPill: (id: string) => `Request ${id.slice(0, 8)}…`,
  host: (host: string) => `Host ${host}`,
  request: (id: string) => `Request ${id}`,
  newest: (count: number) => `Newest ${formatNumber(count)}:`,
  newEntries: (count: number) => `${formatNumber(count)} new ${count === 1 ? "entry" : "entries"}`,
  showingNew: (count: number) => `Showing ${formatNumber(count)} new ${count === 1 ? "entry" : "entries"}`,
  loadedOlder: (count: number) => `Loaded ${formatNumber(count)} older entries`,
  olderFailed: (message: string) => `Could not load older entries: ${message}`,
  tailFailed: (message: string, delay: number) =>
    `Live tail could not refresh: ${message} Retrying in ${Math.round(delay / 1000)} s.`,
} as const;
