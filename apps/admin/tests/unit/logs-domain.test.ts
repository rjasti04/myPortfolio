/**
 * Logs' rules without React (R20), ported from `frontend/js/admin-logs.js` and the cases of
 * `frontend/tests/admin-logs.test.js`, and held to the server's route where it sets a value:
 * the filters and their checks, the address's query and the route's, the back-off, the merge
 * of a live-tail answer, the cap, Load older, and the sentences each state says.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendOlder,
  BACKOFF_MS,
  backoffDelay,
  canLoadOlder,
  DEFAULT_FILTERS,
  emptyText,
  failureText,
  filtersActive,
  filtersFrom,
  filtersQuery,
  hasDetails,
  isStoreDown,
  LIVE_MS,
  lineText,
  type LogEntry,
  type LogsPage,
  LOGS_WORDS,
  logsQuery,
  logTime,
  MAX_ROWS,
  mergeNewer,
  PAGE_SIZE,
  QUERY_MAX,
  READING_OFFSET_PX,
  releasePending,
  REQUEST_ID,
  SEARCH_DEBOUNCE_MS,
  scopeText,
  storeText,
  summaryFilters,
  summaryLabel,
  summaryTitle,
  viewFrom,
} from "@/domain/logs";

const route = readFileSync(join(import.meta.dirname, "../../../../server/routes/admin_log_routes.py"), "utf8");

const entry = (id: string, patch: Partial<LogEntry> = {}): LogEntry => ({
  id,
  timestamp: "2026-11-03T12:00:00Z",
  service: "fastapi",
  level: "INFO",
  message: `message ${id}`,
  host: null,
  request_id: null,
  raw: null,
  ...patch,
});

const page = (logs: LogEntry[], patch: Partial<LogsPage> = {}): LogsPage => ({
  status: "connected",
  detail: null,
  key: "logs:list",
  total_buffered: 48211,
  scanned: logs.length,
  oldest_scanned_at: null,
  has_more: false,
  next_cursor: null,
  gap: false,
  summary: [],
  summary_scanned: 1000,
  logs,
  ...patch,
});

const ids = (entries: LogEntry[]) => entries.map((item) => item.id);

describe("the limits", () => {
  // The old module's, number for number (`frontend/js/admin-logs.js`).
  it("are the old page's, number for number", () => {
    expect([PAGE_SIZE, QUERY_MAX, SEARCH_DEBOUNCE_MS, LIVE_MS]).toEqual([100, 200, 300, 3000]);
    expect(MAX_ROWS).toBe(1000);
    expect(BACKOFF_MS).toEqual([3000, 6000, 12000, 30000]);
    expect(READING_OFFSET_PX).toBe(8);
    expect([REQUEST_ID.source, REQUEST_ID.flags]).toEqual(["^[A-Za-z0-9-]{1,64}$", ""]);
  });

  it("are the ones the server's route takes", () => {
    const limit = route.match(/limit: int = Query\(default=(\d+), ge=1, le=(\d+)/);
    expect(limit?.[1]).toBe(String(PAGE_SIZE));
    expect(PAGE_SIZE).toBeLessThanOrEqual(Number(limit?.[2]));
    expect(route).toMatch(new RegExp(`query: Optional\\[str\\] = Query\\(\\s*default=None, max_length=${QUERY_MAX},`));
    expect(route).toContain(`pattern=r"${REQUEST_ID.source}", description="Only entries from this API request"`);
  });

  it("check a request id as the server does", () => {
    for (const good of ["abc-1", "9f2c1a7e-55b1", "A".repeat(64)]) expect(REQUEST_ID.test(good)).toBe(true);
    for (const bad of ["", "A".repeat(65), "<script>", "a b", "a_b", "a/b"]) expect(REQUEST_ID.test(bad)).toBe(false);
  });

  it("back off 3, 6, 12 and then 30 s for good", () => {
    expect([0, 1, 2, 3, 4, 9].map(backoffDelay)).toEqual([3000, 6000, 12000, 30000, 30000, 30000]);
  });
});

describe("the filters in the address", () => {
  it("are read from the old page's names, and an unknown value is left out", () => {
    expect(filtersFrom("service=httpd&level=ERROR&q=timeout&rid=abc-1")).toEqual({
      service: "httpd",
      level: "ERROR",
      query: "timeout",
      requestId: "abc-1",
    });
    expect(filtersFrom("service=evil&level=LOUD&rid=%3Cscript%3E")).toEqual(DEFAULT_FILTERS);
    expect(filtersFrom("")).toEqual(DEFAULT_FILTERS);
    expect(filtersFrom(new URLSearchParams({ q: `  ${"x".repeat(250)}  ` })).query).toBe("x".repeat(200));
  });

  it("are written back in the old page's order, the defaults left out", () => {
    expect(filtersQuery({ service: "alembic", level: "ERROR", query: "time out", requestId: "abc-1" })).toBe(
      "service=alembic&level=ERROR&q=time+out&rid=abc-1",
    );
    expect(filtersQuery(DEFAULT_FILTERS)).toBe("");
    expect(filtersQuery({ ...DEFAULT_FILTERS, level: "WARNING" })).toBe("level=WARNING");
  });

  it("round-trip through the address", () => {
    const filters = { service: "worker", level: "INFO", query: "a&b=c?d", requestId: "r-1" };
    expect(filtersFrom(filtersQuery(filters))).toEqual(filters);
  });

  it("count as active when any differs from the default", () => {
    expect(filtersActive(DEFAULT_FILTERS)).toBe(false);
    expect(filtersActive({ ...DEFAULT_FILTERS, service: "httpd" })).toBe(true);
    expect(filtersActive({ ...DEFAULT_FILTERS, level: "ERROR" })).toBe(true);
    expect(filtersActive({ ...DEFAULT_FILTERS, query: "x" })).toBe(true);
    expect(filtersActive({ ...DEFAULT_FILTERS, requestId: "x" })).toBe(true);
  });
});

describe("the route's query", () => {
  it("names only the filters that are set, then 100 a page, then the cursor", () => {
    expect(logsQuery(DEFAULT_FILTERS)).toBe("limit=100");
    expect(
      logsQuery(
        { service: "httpd", level: "ERROR", query: "boom", requestId: "abc-1" },
        { before: "12.0123456789abcdef" },
      ),
    ).toBe("service=httpd&level=ERROR&query=boom&request_id=abc-1&limit=100&before=12.0123456789abcdef");
    expect(logsQuery(DEFAULT_FILTERS, { after: "e3" })).toBe("limit=100&after=e3");
  });
});

describe("a view of the newest page", () => {
  it("keeps the answer without its rows, and at most 1,000 rows", () => {
    const many = Array.from({ length: 1200 }, (_, i) => entry(`r${i}`));
    const view = viewFrom(page(many, { has_more: true, next_cursor: "c", scanned: 1200 }));
    expect(view.entries).toHaveLength(1000);
    expect(view.page).not.toHaveProperty("logs");
    expect(view).toMatchObject({ nextCursor: "c", hasMore: true, isTruncated: false, scannedTotal: 1200 });
    expect(canLoadOlder(view)).toBe(false);
  });

  it("names the store's state", () => {
    expect(storeText({ status: "connected", total_buffered: 48211 })).toBe("Valkey connected · 48,211 buffered");
    expect(storeText({ status: "empty", total_buffered: 0 })).toBe("Valkey connected · buffer empty");
    expect(storeText({ status: "error", total_buffered: 0 })).toBe("Log store unavailable");
    expect(isStoreDown({ status: "error" })).toBe(true);
    expect(isStoreDown({ status: "unconfigured" })).toBe(true);
    expect(isStoreDown({ status: "empty" })).toBe(false);
  });
});

describe("a live-tail answer", () => {
  const start = () => viewFrom(page([entry("e3"), entry("e2"), entry("e1")]));

  it("goes on top, without the entries already shown", () => {
    const view = mergeNewer(start(), [entry("e5"), entry("e4"), entry("e3")], false);
    expect(ids(view.entries)).toEqual(["e5", "e4", "e3", "e2", "e1"]);
    expect(view.pending).toEqual([]);
  });

  it("is held back while the owner reads, and comes in on request", () => {
    const held = mergeNewer(start(), [entry("e4")], true);
    expect(ids(held.entries)).toEqual(["e3", "e2", "e1"]);
    expect(ids(held.pending)).toEqual(["e4"]);
    const again = mergeNewer(held, [entry("e5"), entry("e4")], true);
    expect(ids(again.pending)).toEqual(["e5", "e4"]);
    const shown = releasePending(again);
    expect(ids(shown.entries)).toEqual(["e5", "e4", "e3", "e2", "e1"]);
    expect(shown.pending).toEqual([]);
  });

  it("with nothing new is still a new view, so the paint counts", () => {
    const view = start();
    const after = mergeNewer(view, [entry("e3")], false);
    expect(after).not.toBe(view);
    expect(after).toEqual(view);
  });

  it("caps the list at 1,000 rows and stops paging, as it cannot resume honestly", () => {
    const many = Array.from({ length: 1000 }, (_, i) => entry(`r${1000 - i}`));
    const view = viewFrom(page(many, { has_more: true, next_cursor: "c" }));
    expect(canLoadOlder(view)).toBe(false);
    const after = mergeNewer(view, [entry("r1002"), entry("r1001")], false);
    expect(after.entries).toHaveLength(1000);
    expect(after.entries[0]?.id).toBe("r1002");
    expect(after).toMatchObject({ isTruncated: true, hasMore: false, nextCursor: null });
    expect(scopeText(after)).toBe("Showing the newest 1,000 entries. Reload to page further back.");
  });
});

describe("Load older", () => {
  it("appends the next page, without repeats, and carries its cursor and scan on", () => {
    const view = viewFrom(page([entry("e2"), entry("e1")], { has_more: true, next_cursor: "cur-1", scanned: 300 }));
    expect(canLoadOlder(view)).toBe(true);
    const { view: after, added } = appendOlder(
      view,
      page([entry("e1"), entry("e0")], { scanned: 200, oldest_scanned_at: "2026-11-03T09:00:00Z" }),
    );
    expect(added).toBe(1);
    expect(ids(after.entries)).toEqual(["e2", "e1", "e0"]);
    expect(after).toMatchObject({ hasMore: false, nextCursor: null, scannedTotal: 500 });
    expect(after.oldestScannedAt).toBe("2026-11-03T09:00:00Z");
    expect(canLoadOlder(after)).toBe(false);
  });

  it("stops at the cap", () => {
    const many = Array.from({ length: 990 }, (_, i) => entry(`r${i}`));
    const view = viewFrom(page(many, { has_more: true, next_cursor: "c" }));
    const older = Array.from({ length: 50 }, (_, i) => entry(`o${i}`));
    const { view: after, added } = appendOlder(view, page(older, { has_more: true, next_cursor: "d" }));
    expect(added).toBe(10);
    expect(after.entries).toHaveLength(1000);
    expect(canLoadOlder(after)).toBe(false);
  });
});

describe("what the list says", () => {
  it("says how far a filtered miss searched, and offers to look further", () => {
    const view = viewFrom(page([], { scanned: 5000, has_more: true, next_cursor: "c1" }));
    expect(emptyText(view, { ...DEFAULT_FILTERS, service: "httpd" })).toBe(
      "No entries match in the newest 5,000 searched. Load older to search further back.",
    );
    expect(emptyText(viewFrom(page([], { scanned: 40 })), { ...DEFAULT_FILTERS, query: "x" })).toBe(
      "No entries match in the newest 40 searched.",
    );
    expect(emptyText(viewFrom(page([])), DEFAULT_FILTERS)).toBe("No entries to show.");
    expect(emptyText(viewFrom(page([], { status: "empty" })), DEFAULT_FILTERS)).toBe(
      "The buffer is empty: nothing has been logged since Vector started writing to it.",
    );
    expect(emptyText(viewFrom(page([], { status: "error" })), DEFAULT_FILTERS)).toBeNull();
    expect(emptyText(viewFrom(page([entry("e1")])), DEFAULT_FILTERS)).toBeNull();
  });

  it("counts what is shown against what was searched", () => {
    const view = viewFrom(page([entry("e1"), entry("e0")], { scanned: 1234, total_buffered: 48211 }));
    expect(scopeText(view)).toBe("2 shown · searched the newest 1,234 of 48,211");
    const dated = viewFrom(page([entry("e1")], { oldest_scanned_at: "2026-11-03T11:00:00Z" }));
    expect(scopeText(dated)).toMatch(/^1 shown · searched the newest 1 of 48,211 back to .+/);
  });

  it("turns each service's warnings and errors into a filter", () => {
    const httpd = { service: "httpd", warnings: 2, errors: 3 } as const;
    const fastapi = { service: "fastapi", warnings: 1, errors: 0 } as const;
    expect(summaryLabel(httpd)).toBe("httpd · 3 errors, 2 warnings");
    expect(summaryLabel({ service: "worker", warnings: 0, errors: 1 })).toBe("Worker · 1 error");
    expect(summaryLabel(fastapi)).toBe("FastAPI · 1 warning");
    expect(summaryTitle(httpd)).toBe("Show httpd errors");
    expect(summaryTitle(fastapi)).toBe("Show FastAPI warnings");
    expect(summaryFilters(httpd)).toEqual({ service: "httpd", level: "ERROR" });
    expect(summaryFilters(fastapi)).toEqual({ service: "fastapi", level: "WARNING" });
  });

  it("names a failed request with the old page's sentence", () => {
    expect(failureText({ status: 500, message: "Something went wrong." })).toBe("The logs request failed (500).");
    expect(failureText({ status: 429, message: "Too many." })).toBe("Too many log requests right now.");
    expect(failureText({ status: 0, message: "Couldn't reach the server." })).toBe("Couldn't reach the server.");
    expect(failureText(new Error("Log store unreachable."))).toBe("Log store unreachable.");
    expect(failureText(null)).toBe("The logs request failed.");
  });

  it("keeps the old module's words", () => {
    const { title, subtitle, copyFailed, bufferEmpty, storeDetail, clearRequest, serviceGroup, levelGroup } =
      LOGS_WORDS;
    expect({ title, subtitle, copyFailed, bufferEmpty, storeDetail, clearRequest, serviceGroup, levelGroup }).toEqual({
      title: "Service logs",
      subtitle: "Newest first, from the Valkey buffer Vector fills from journald and the httpd and Alembic logs.",
      copyFailed: "Could not copy - the browser refused clipboard access.",
      bufferEmpty: "The buffer is empty: nothing has been logged since Vector started writing to it.",
      storeDetail: "The API could not read the log buffer.",
      clearRequest: "Clear the request filter",
      serviceGroup: "Filter by service",
      levelGroup: "Filter by minimum level",
    });
    expect(LOGS_WORDS.tailFailed("The logs request failed (500).", 6000)).toBe(
      "Live tail could not refresh: The logs request failed (500). Retrying in 6 s.",
    );
    expect(LOGS_WORDS.requestPill("9f2c1a7e-55b1")).toBe("Request 9f2c1a7e…");
    expect(LOGS_WORDS.newEntries(1)).toBe("1 new entry");
    expect(LOGS_WORDS.newEntries(2)).toBe("2 new entries");
  });
});

describe("a row", () => {
  it("has a drawer only when there is a host or metadata", () => {
    expect(hasDetails(entry("a"))).toBe(false);
    expect(hasDetails(entry("a", { raw: {} }))).toBe(false);
    expect(hasDetails(entry("a", { host: "ip-10-0-0-1" }))).toBe(true);
    expect(hasDetails(entry("a", { raw: { pid: 7 } }))).toBe(true);
  });

  it("copies as one line", () => {
    expect(lineText(entry("e1"))).toBe("2026-11-03T12:00:00Z fastapi INFO message e1");
    expect(lineText(entry("e1", { timestamp: null }))).toBe("- fastapi INFO message e1");
  });

  it("writes the date and a 24-hour clock for today and for days before", () => {
    for (const iso of [new Date().toISOString(), new Date(Date.now() - 86_400_000 * 5).toISOString()]) {
      const date = new Date(iso);
      const clock = date.toLocaleTimeString(undefined, {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const day = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      expect(logTime(iso)).toMatchObject({ label: `${day} ${clock}`, iso: date.toISOString() });
    }
    expect(logTime(null)).toBeNull();
    expect(logTime("not a time")).toBeNull();
  });
});
