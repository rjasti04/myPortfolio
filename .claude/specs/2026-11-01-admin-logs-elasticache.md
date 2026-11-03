# Technical Specification: Admin Logs Tab over a Valkey Buffer (Revision 2)

**Related Intent**: [.claude/intents/2026-11-01-admin-logs-elasticache.md](../intents/2026-11-01-admin-logs-elasticache.md)
**Status**: Revision 2 (2026-11-03). It replaces revision 1's requirements; revision 1 shipped in #350.
**Target Audience**: Owner

---

## Requirements & Acceptance Criteria

### Backend: `server/services/log_service.py`, `server/schemas/admin_logs.py`, `server/routes/admin_log_routes.py`

- **R1 Admin only.** `GET /admin/logs` → 401 anonymous, 403 for a non-admin, 200 for an admin (`require_admin`).
- **R2 Query contract.** The §2 parameters are validated. An unknown `service` or `level`, a `request_id` outside `^[A-Za-z0-9-]{1,64}$`, `limit` outside 1–200, or `before` and `after` together → 422.
- **R3 Redaction.** Bearer tokens, `Authorization` values, password/token/secret/cookie values and AWS key ids are redacted in `message` and recursively in `raw`, including fields lifted from a structlog JSON line (R8).
- **R4 Honest status.** Unreachable store, timeout, rejected AUTH or a protocol error → `status: "error"` with one of the fixed `detail` strings in §2. `detail` never contains the URL, host or a credential. `LOGS_REDIS_URL=off` → `status: "unconfigured"`. An empty list → `status: "empty"`. Otherwise `"connected"`.
- **R5 Newest first from an RPUSH list.** On a list built by `RPUSH`, a request without a cursor returns the newest `limit` entries, newest first.
- **R6 Per-record fault isolation.** A record that is a JSON scalar or array, non-UTF-8 junk, or has a µs/ns epoch timestamp never fails the request. It becomes an entry whose `message` is the raw text, or it is skipped, and the response is 200.
- **R7 Stable ids.** `id` is the first 16 hex digits of the SHA-1 of the raw entry. It is identical across two reads and after new entries arrive. Byte-identical duplicates within one response get suffixes `-2`, `-3`, … in newest-first order.
- **R8 Normalization.**
  - **Service**: `_SYSTEMD_UNIT` wins over `service`: `fastapi.service`→`fastapi`, `httpd.service`→`httpd`, `hunter-worker.service`→`worker`. Otherwise the `service` field, then a `file` path containing `httpd`/`alembic`. Anything else is `system`.
  - **structlog**: a `message` holding a JSON object is merged into the record: its `event` becomes `message`, its `level`, `timestamp` and `request_id` are used, and the rest goes to `raw`.
  - **Level**, first match wins:
    1. explicit `level`/`severity` (`warn`→WARNING; `err`/`error`→ERROR; `critical`/`fatal`/`crit`/`alert`/`emerg`→CRITICAL; `trace`/`debug`→DEBUG);
    2. journald `PRIORITY` (0–2 CRITICAL, 3 ERROR, 4 WARNING, 5–6 INFO, 7 DEBUG);
    3. an httpd access line's status (≥500 ERROR, ≥400 WARNING, else INFO);
    4. an httpd error-log `[module:level]` tag (the same word map, plus `notice`/`info`→INFO);
    5. an Alembic line's leading `INFO`/`WARNI`/`WARNING`/`ERROR` prefix;
    6. otherwise INFO.
  - **CRITICAL** stays distinct from ERROR.
  - **`raw`** excludes the journald bookkeeping in §3 and the fields already promoted (`message`, `level`, `service`, `timestamp`, `host`, `request_id`).
- **R9 Real timestamps.** The source `timestamp`/`@timestamp`/`time` is used. A journald `_SOURCE_REALTIME_TIMESTAMP`/`__REALTIME_TIMESTAMP` (µs) is the fallback. With none of them, `timestamp` is `null`, never "now".
- **R10 Bounded scans and paging.**
  - A request examines entries newest to oldest, in chunks of 200, until `limit` match or 5,000 have been examined.
  - `scanned` is the number examined. `has_more` is true when older entries exist beyond the oldest one examined, and `next_cursor` then lets the next request start just past it.
  - `before=<next_cursor>` returns only entries older than every entry already returned, with no overlap. That holds even after the head was trimmed by `k` ≤ 2,000 entries in between. If the anchor is gone, the response has `logs: []` and `has_more: false`.
  - `after=<id>` returns only entries newer than `id`. If `id` is not found within 5,000 entries, `gap: true`.
- **R11 Summary.** A request with neither cursor includes `summary`: for each service with at least one warning or error, `{service, warnings, errors}` (`errors` = ERROR + CRITICAL), counted over the newest `summary_scanned` = min(1,000, list length) entries regardless of filters. Requests with `before` or `after` return `summary: null`.
- **R12 RESP client.**
  - The URL's password (and username) produce `AUTH`; a non-zero db path produces `SELECT n`; `rediss://` connects over TLS with certificate verification.
  - One deadline of `LOGS_REDIS_TIMEOUT_SECONDS` (2.0) covers connect, AUTH and every read, so a server that accepts and never answers yields `status: "error"` within it.
  - A request makes at most one connection for a newest page, which reads the length and the tail atomically (`MULTI`/`EXEC`), and reuses it for further chunks.
- **R13 Bounded buffer.** `run_log_trimmer()` sends `LTRIM logs:list -N -1` with N = `LOGS_MAX_ENTRIES` (default 50,000, floor 1,000) every `LOGS_TRIM_INTERVAL_SECONDS` (default 60). It is started from the `server/main.py` lifespan when not `TESTING` and the URL is not `off`. It logs one warning per outage, not one per attempt.
- **R14 Rate limit.** `/admin/logs` and `/api/admin/logs` get their own per-IP budget of 120 requests/minute → 429 `{"detail": "Too many log requests. Try again in a minute."}`, outside the general 1,000/min bucket.

### Deploy

- **R15 Vector only.** `deploy/vector/vector.yaml`:
  - states `list_option.method: rpush`;
  - adds `hunter-worker.service` to `include_units`, mapped to `.service = "worker"`;
  - no longer overwrites `.timestamp` (`if !exists(.timestamp) { .timestamp = now() }`).

  `deploy/fluent-bit/` is deleted, and so is the reader's `logs:stream` code path.

### Frontend: `frontend/js/admin-logs.js`, `frontend/admin.css`, `frontend/js/admin.js`

- **R16 No CSS leak.** `frontend/admin.css` has exactly one top-level rule set whose selector is `.admin-chip` and exactly one whose selector is `.admin-search-input`. Every Logs rule starts with `.admin-log`, or with `.log-level-` for the level stripes.
- **R17 Controls persist.** The header and toolbar are built once per `createLogs`. After a search debounce, a filter click, a row expand, a live-tail merge and a load-older, the same search `<input>` node is still in the DOM. Focus stays on whichever control was used.
- **R18 Latest request wins.** A response for a superseded request is never rendered. A filter click made while a live-tail poll is in flight is applied: the rendered entries match the pressed filter.
- **R19 Live-tail lifecycle.**
  - Polls every 3 s with `after=<newest id>` and prepends new entries.
  - Sends no request while the panel is `hidden` or `document.hidden`.
  - After a failed poll, keeps the list, shows an inline notice, and backs off (3 s → 6 s → 12 s → 30 s, reset on success). On `gap: true` it reloads the newest page.
  - `clear()` stops the timer and resets live tail, filters, search, request filter, rows and pending entries.
- **R20 Hold new entries while reading.** If the console is scrolled more than 8 px from the top or a drawer is open, new entries are held and a button "N new entries" is shown. Activating it merges them, scrolls the console to the top and hides the button.
- **R21 Rows.**
  - Rows are `<li>` in an `<ol>` and are not focusable. The row is not a button.
  - Only rows with `raw` or a `host` get an expand `<button>` with `aria-expanded` and `aria-controls`. Toggling it adds or removes only that row's drawer, in place.
  - The drawer has the host, pretty-printed `raw`, and "Copy JSON". Every row has "Copy line".
  - An expanded row stays expanded, by id, after live-tail merges.
  - On-screen rows are capped at 1,000. Beyond that the oldest are dropped and the footer says so.
- **R22 States.**
  - The first load shows `skeleton(3)` (three lines) under the intact toolbar; later loads set `aria-busy="true"` on the console.
  - A failed request renders `failureCard("Logs unavailable", "triangle-exclamation", retry)` plus a `<p>` with the reason. Its Retry refetches.
  - `status` `error`/`unconfigured` renders a notice naming `detail`.
  - `empty` says the buffer has no entries yet.
  - A filtered request with no matches says how many entries were searched, and offers "Load older" when `has_more`.
- **R23 Load older.** When `has_more`, a "Load older" button requests `before=<next_cursor>` with the current filters and appends the result.
- **R24 Request drill-down.** A row with `request_id` shows a button that filters to it (`request_id=` sent). The active request filter appears as a removable pill in the toolbar.
- **R25 Summary bar.** It shows the store status, `total_buffered` and `summary_scanned`. Each service in `summary` gets a button that applies that service plus ERROR (when it has errors) or WARNING. *(Amended 2026-11-03: §2 has no field for the oldest summarised entry's time, so the bar shows none. The footer shows how far the page's search reached instead: "searched the newest N of M back to <`oldest_scanned_at`>".)*
- **R26 Filters in the URL.**
  - Filter changes write `#logs?service=…&level=…&q=…&rid=…` (defaults omitted) with `history.replaceState`.
  - The first `load()` reads them from the hash.
  - `admin.js` `tabFromHash()` ignores everything from `?` on. `selectTab("logs")` keeps the query: it compares tab names, not raw hashes, and writes `#logs` plus the tab's `hashSuffix()`.
- **R27 Layout and accessibility.**
  - At `width <= 640px` the message wraps onto its own line, using `overflow-wrap: anywhere`; the Logs block contains no `word-break: break-all`.
  - Filter groups use `.admin-window`/`.admin-window-btn` with `aria-pressed`, and scroll horizontally rather than clip.
  - The search input is at least 16px under `(pointer: coarse)`.
  - The Logs block contains no `outline: none`.
  - `.log-level-debug` and `.log-level-critical` are defined.
  - The console has `max-height` and `overflow-y: auto`.
  - At 390 px: `scrollWidth` is 390 and each `.admin-log-msg` is at least 300 px wide.
- **R28 Header.**
  - The live toggle is an `.admin-btn` with the static label "Live tail", carries its state in `aria-pressed` only, and has a single indicator, a dot animated with `admin-pulse`.
  - There is no in-tab Refresh; the page's `#admin-refresh` reloads the tab.
  - `createLogs(panel, { onUpdate })` calls `onUpdate()` after every successful paint, live-tail merges included, and `admin.js` uses it to refresh the "Updated" stamp.
- **R29 No XSS.** Every log-derived string (message, service, host, request id, drawer JSON, copied text) reaches the DOM through `textContent` or a property. `admin-logs.js` contains no `innerHTML`.

### Docs and gates

- **R30 Docs.** The contract change makes these wrong or missing, so they are updated:
  - `docs/API.md` gets a `GET /admin/logs` section.
  - `docs/CONFIGURATION.md` documents `LOGS_REDIS_URL`, `LOGS_MAX_ENTRIES`, `LOGS_TRIM_INTERVAL_SECONDS` and `LOGS_REDIS_TIMEOUT_SECONDS`.
  - `docs/OPERATIONS.md` gets the Vector deploy step, including `vector validate`.
  - `docs/JAVASCRIPT.md` and `docs/TESTING.md` match the new module and tests.
- **R31 Gates.** These all pass:
  - `npm run lint`
  - `npm test`, including the bundle size budget
  - `python3 scripts/check_ui_standards.py`
  - `ruff check server tests`
  - `PYTHONPATH=. pytest`
  - `python3 scripts/check_docs.py`
  - `python3 scripts/check_csp_hashes.py`

---

## 1. Architectural Impact & Component Overview

- [x] Frontend admin (`frontend/js/admin-logs.js`, `frontend/admin.css`, `frontend/js/admin.js`)
- [x] Backend API (`server/services/log_service.py`, `server/schemas/admin_logs.py`, `server/routes/admin_log_routes.py`, `server/middlewares/rate_limit.py`, `server/config/settings.py`, `server/main.py`)
- [x] Deploy (`deploy/vector/vector.yaml`; `deploy/fluent-bit/` deleted)
- [ ] Database schema: none

## 2. API Contract & Schemas

### `GET /admin/logs`: guard tier 1 (admin only, `require_admin`)

| Param | Type | Default | Notes |
| :--- | :--- | :--- | :--- |
| `service` | `fastapi` \| `httpd` \| `alembic` \| `worker` \| `system` \| `all` | all | |
| `level` | `DEBUG` \| `INFO` \| `WARNING` \| `ERROR` \| `CRITICAL` \| `ALL` | ALL | minimum severity |
| `query` | str ≤ 200 | – | case-insensitive substring of message, host, request id or `raw` JSON |
| `request_id` | str, `^[A-Za-z0-9-]{1,64}$` | – | exact match |
| `limit` | int 1–200 | 100 | |
| `before` | str ≤ 128 | – | opaque, from `next_cursor`; older page |
| `after` | str ≤ 64 | – | an entry `id`; only newer entries (live tail) |

`before` and `after` together → 422. The cursor is `"<head index>.<id>"`, internal to the server.

```python
LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
LogService = Literal["fastapi", "httpd", "alembic", "worker", "system"]

class LogItem(BaseModel):
    id: str                      # sha1(raw)[:16], "-n" suffix for in-response duplicates
    timestamp: Optional[datetime] = None
    service: LogService
    level: LogLevel
    message: str                 # redacted
    host: Optional[str] = None
    request_id: Optional[str] = None
    raw: Optional[Dict[str, Any]] = None   # redacted, noise fields removed

class ServiceSummary(BaseModel):
    service: LogService
    warnings: int
    errors: int                  # ERROR + CRITICAL

class AdminLogsResponse(BaseModel):
    status: Literal["connected", "empty", "unconfigured", "error"]
    detail: Optional[str] = None
    key: str = "logs:list"
    total_buffered: int = 0
    scanned: int = 0
    oldest_scanned_at: Optional[datetime] = None
    has_more: bool = False
    next_cursor: Optional[str] = None
    gap: bool = False
    summary: Optional[List[ServiceSummary]] = None
    summary_scanned: int = 0
    logs: List[LogItem] = []     # newest first
```

**Fixed `detail` strings:**
- `"Log store unreachable."`
- `"Log store timed out."`
- `"Log store rejected the credentials."`
- `"Log store returned an error."`
- `"Log store is switched off (LOGS_REDIS_URL=off)."`

**Errors:** 401, 403, 422 (as above), 429 (R14).

## 3. Data & Storage
- **PostgreSQL**: no change, no migration.
- **Valkey key `logs:list`**: a list, appended with `RPUSH` by Vector, so the newest entry is at the tail. Each entry is a JSON object from Vector's `json` codec.
- **Retention**: `LTRIM logs:list -N -1` every 60 s (R13).
- **Journald noise excluded from `raw`**: `__CURSOR`, `__MONOTONIC_TIMESTAMP`, `__REALTIME_TIMESTAMP`, `_SOURCE_REALTIME_TIMESTAMP`, `_BOOT_ID`, `_MACHINE_ID`, `_CAP_EFFECTIVE`, `_STREAM_ID`, `_SYSTEMD_CGROUP`, `_SYSTEMD_SLICE`, `_SYSTEMD_INVOCATION_ID`, `_SELINUX_CONTEXT`, `_TRANSPORT`, `SYSLOG_FACILITY`, `source_type`, `MESSAGE` (when it duplicates `message`).
- **Settings** (`server/config/settings.py`):

  | Setting | Value |
  | :--- | :--- |
  | `LOGS_REDIS_URL` | existing; `off` disables the feature |
  | `LOGS_MAX_ENTRIES` | 50000, minimum 1000 |
  | `LOGS_TRIM_INTERVAL_SECONDS` | 60, minimum 10 |
  | `LOGS_REDIS_TIMEOUT_SECONDS` | 2.0 |

## 4. Frontend Implementation & DOM Contract
- **Module API**:
  - `createLogs(panelNode, { onDenied, onUpdate })` → `{ load, clear, hashSuffix }`.
  - `load()` resolves `true` when it painted entries or a store status, and `false` on denial or failure.
- **Persistent structure, built once**:
  - Header: title, subtitle, and the live toggle `.admin-btn.admin-btn--sm.admin-log-live[aria-pressed]`.
  - Toolbar `.admin-log-toolbar`:
    - two `.admin-window.admin-log-filter` groups (`role="group"`), whose buttons are `.admin-window-btn[aria-pressed][data-service|data-level]`;
    - the search `input.admin-log-search-input[type=search]`, with a `<label class="sr-only">`;
    - the request pill `.admin-log-rid`;
    - a Reset button, shown only while any filter is active.
  - `.admin-log-summary`.
  - Console `.admin-log-console`, containing:
    - the new-entries button `.admin-log-pending`;
    - `ol.admin-log-list`;
    - a notice slot.
  - Footer `.admin-log-footer`: the "Load older" button and the scope text.
  - A `role="status"` `.sr-only` live region.
- **Row**: `li.admin-log-row.log-level-<level>[data-id]`, with:
  - `.admin-log-line`, holding:
    - `time.admin-log-time[datetime][title]` — `HH:MM:SS` today, `MMM D HH:MM:SS` otherwise, `—` when null;
    - `span.admin-log-service`;
    - a level badge: muted for DEBUG/INFO, `warn` for WARNING, `danger` for ERROR/CRITICAL;
    - `span.admin-log-msg`;
    - `.admin-log-actions`, holding `button.admin-log-rid-btn` (when `request_id` is set), `button.admin-log-copy`, and `button.admin-log-expand` (when there is metadata);
  - `div.admin-log-drawer[id]`, holding host, a `<pre>`, and the Copy JSON button.
- **Request ordering**: a monotonically increasing `seq` per request. Foreground requests abort the previous one (`AbortController`), and any response whose `seq` is not the latest is dropped.
- **Labels**:
  - Services: All · FastAPI · httpd · Alembic · Worker · System.
  - Levels: All · Info+ · Warn+ · Error+, where Error+ sends `level=ERROR`.

## 5. Security & Rate Limiting Review
- **Guard**: tier 1 `require_admin`, unchanged.
- **Redaction**: server side, before serialization (R3); `detail` strings are fixed (R4).
- **Rate limit**: dedicated 120/min per IP (R14), single-instance (ADR-012).
- **CSP**: no inline script; `admin-logs.js` has no `innerHTML` (R29); `check_csp_hashes.py` is unaffected.
- **Clipboard**: write only, on a user click; nothing is read from it.
- **`security-reviewer`** runs because user-controlled log output and a rate limit change.

## 6. Verification & Test Plan

| Req | Proof |
| :--- | :--- |
| R1 | `tests/backend/test_admin_logs.py::test_admin_logs_auth_guards` |
| R2 | `test_admin_logs.py::test_query_validation` (422 cases) |
| R3 | `test_admin_logs.py::test_sanitize_*`, `::test_structlog_fields_redacted` |
| R4 | `test_admin_logs.py::test_status_error_on_closed_port`, `::test_status_unconfigured_when_off`, `::test_status_empty`, `::test_detail_never_echoes_url` |
| R5 | `test_admin_logs.py::test_newest_first_from_rpush_list` (fake RESP server) |
| R6 | `test_admin_logs.py::test_bad_records_never_fail_request` |
| R7 | `test_admin_logs.py::test_ids_stable_across_reads_and_arrivals`, `::test_duplicate_ids_suffixed` |
| R8 | `test_admin_logs.py::test_normalization_table` (parametrized) |
| R9 | `test_admin_logs.py::test_timestamps_source_or_null` |
| R10 | `test_admin_logs.py::test_scan_budget_and_cursor`, `::test_before_after_head_trim`, `::test_after_returns_only_newer`, `::test_after_gap` |
| R11 | `test_admin_logs.py::test_summary_counts` |
| R12 | `test_admin_logs.py::test_client_auth_select`, `::test_client_deadline_on_silent_server` |
| R13 | `test_admin_logs.py::test_trimmer_sends_ltrim`; `tests/backend/unit/test_security_wiring.py` or `test_admin_logs.py` asserts the lifespan names `log-trimmer` |
| R14 | `tests/backend/unit/test_security_wiring.py::test_admin_logs_budget` |
| R15 | `test_admin_logs.py::test_vector_config` (YAML parsed: `list_option.method == "rpush"`, unit list, no unconditional `.timestamp = now()`); `deploy/fluent-bit` absent |
| R16 | `frontend/tests/admin-logs.test.js` › CSS isolation (parses `admin.css`) |
| R17 | `admin-logs.test.js` › controls persist / focus |
| R18 | `admin-logs.test.js` › superseded response dropped; click during poll applied |
| R19 | `admin-logs.test.js` › polls with `after`, paused when hidden, backoff, gap reload, clear resets |
| R20 | `admin-logs.test.js` › holds entries while reading |
| R21 | `admin-logs.test.js` › row structure, expand in place, expansion survives merge, copy, cap |
| R22 | `admin-logs.test.js` › skeleton, failure card, status notices, empty vs no-match |
| R23 | `admin-logs.test.js` › load older |
| R24 | `admin-logs.test.js` › request drill-down |
| R25 | `admin-logs.test.js` › summary buttons |
| R26 | `admin-logs.test.js` › hash read/write; `frontend/tests/admin.test.js` › `#logs?…` selects Logs and is not overwritten |
| R27 | `admin-logs.test.js` › CSS assertions; one Playwright render at 390 px (orchestrator) |
| R28 | `admin-logs.test.js` › header, `onUpdate` |
| R29 | `admin-logs.test.js` › XSS; `grep -c innerHTML frontend/js/admin-logs.js` = 0 |
| R30 | `docs-implementer` diff; `python3 scripts/check_docs.py` |
| R31 | the commands in R31 |

## 7. Delivery Plan

| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1. Backend: service, schemas, route, settings, lifespan trimmer, rate limit, Vector config, delete Fluent Bit, backend tests | `backend-implementer` | `server/services/log_service.py`, `server/schemas/admin_logs.py`, `server/routes/admin_log_routes.py`, `server/config/settings.py`, `server/main.py`, `server/middlewares/rate_limit.py`, `deploy/vector/vector.yaml`, `deploy/fluent-bit/**` (delete), `tests/backend/test_admin_logs.py`, `tests/backend/unit/test_security_wiring.py` | R1–R15 |
| 2. Frontend: module, CSS, admin.js hooks, frontend tests, size budget if needed (parallel with step 1; the interface is §2) | orchestrator | `frontend/js/admin-logs.js`, `frontend/admin.css`, `frontend/js/admin.js`, `frontend/tests/admin-logs.test.js`, `frontend/tests/admin.test.js`, `scripts/build.mjs` | R16–R29 |
| 3. Docs | `docs-implementer` | `docs/API.md`, `docs/CONFIGURATION.md`, `docs/OPERATIONS.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md`, `docs/BACKEND.md` | R30 |
| 4. Gates, then `security-reviewer`, then `verify` | orchestrator | none | R31 |
