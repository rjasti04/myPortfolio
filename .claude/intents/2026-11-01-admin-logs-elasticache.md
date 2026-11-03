# Intent: Centralized Log Aggregation via Valkey and the Admin Logs Tab

**Status:** Revision 2 (2026-11-03). Revision 1 shipped in #350. A review of it
found 25 defects, and the owner has settled on Vector, not Fluent Bit, as the
shipper. Revision 2 fixes those defects and adds the review's improvements.
Spec: `.claude/specs/2026-11-01-admin-logs-elasticache.md`.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [ ] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Operational observability, security audits, personal utility)
- **Problem Statement**:
  Operational logs from EC2 services (FastAPI, Apache HTTPD access/error logs, Alembic
  migration output, the Hunter browser worker and systemd) live in journald and local
  files on the EC2 host. Revision 1 put a Logs tab in the admin panel, but in practice it
  does not work. The deployed Vector config appends (`RPUSH`, Vector's default) while the
  reader takes the head of the list, so the tab shows the oldest 300 entries forever. An
  outage reads as "no logs yet". Nearly every line is labelled INFO, so the level filters
  hide the errors they exist to find. Every load rebuilds the panel and drops focus, and
  the tab's unscoped CSS restyles the Users and Visitors tabs.

## 2. Goal
The owner can open Admin → Logs on a desktop or a phone and see the newest log lines
first, with their real time and level. They can filter by service, severity, free text
or a single request, page back through the buffer, and leave live tail running without
losing their place, their focus or their text selection. An outage or misconfiguration
is named as such. The buffer stays bounded, and the tab never changes how the other
admin tabs look.

## 3. Scope & Non-Goals
- **In Scope**:
  - Vector (`deploy/vector/vector.yaml`) as the only shipper: journald units
    `fastapi.service`, `httpd.service`, `hunter-worker.service`, plus the httpd and
    Alembic files, written to the Valkey list `logs:list` by `RPUSH`.
  - `server/services/log_service.py`: tail-first reads, stable entry ids, cursor paging,
    live-tail deltas (`after`), per-record fault isolation, level/time/field
    normalization, an honest connection status, AUTH/TLS/db/timeouts in the RESP client,
    a bounded buffer (an `LTRIM` task in the API lifespan), and a summary of warnings
    and errors per service.
  - `GET /admin/logs`: extended query contract, a dedicated rate-limit budget.
  - `frontend/js/admin-logs.js` + `frontend/admin.css`: the review's frontend fixes plus
    request-id drill-down, "N new entries" while reading, filters kept in the URL hash,
    copy actions, the per-service summary, and a Hunter worker filter.
  - Small `frontend/js/admin.js` changes: hash routing that tolerates `#logs?…`, and an
    `onUpdate` hook for the page's "Updated" stamp.
  - Tests for every requirement, and the docs that the contract change makes wrong.
- **Explicit Non-Goals**:
  - Long-term cold storage, OLAP, OpenSearch, or full-text indexing. The buffer is a
    capped sliding window, and search is a bounded scan of it.
  - Access for anyone but admins (`require_admin` stays).
  - WebSockets or SSE for live tail. Polling stays (D3, revision 1).
  - A frontend framework, a virtualized list library, or any third-party asset
    (ADR-001, ADR-016).
  - Changing the colour of the shared `info` badge, which Hunter also uses.
  - Fluent Bit. Its config is deleted, not maintained alongside Vector.
  - Time-range pickers, saved searches, and alerting.

## 4. Decisions
- **D1 (revised): Storage is a Valkey list, not a stream.** Vector's Redis sink supports
  only `list` and `channel` (plus `sortedset` in recent releases). It has no stream type
  and no trimming. The list stays, written by `RPUSH` (stated explicitly in the config).
  *Rejected*: switching Vector to `LPUSH`. The entries already buffered were pushed by
  `RPUSH`, so a switch would interleave two orders in one list. *Rejected*: `sortedset`,
  because it depends on a Vector release the host may not run.
- **D2 (revised): Vector is the only shipper.** That is the owner's choice (2026-11-03).
  `deploy/fluent-bit/` is deleted, and so is the reader's `logs:stream` path.
- **D3: Polling live tail.** Unchanged, but each poll now asks only for entries newer
  than the newest one held (`after=<id>`). A poll therefore scans a handful of entries,
  not 300.
- **D4: Server-side redaction.** Unchanged, and it also covers fields lifted out of
  structlog JSON lines.
- **D5: Normalization lives in Python, not VRL.** Levels, the message, `request_id` and
  noise-field stripping are derived in `log_service.py`. They then apply to entries
  already in the buffer, and changing them needs no manual Vector redeploy. Vector stays
  a thin shipper whose VRL cannot be validated in CI.
- **D6: The buffer is bounded by the API.** Vector cannot trim, so a lifespan task runs
  `LTRIM logs:list -N -1` every minute (N = `LOGS_MAX_ENTRIES`, default 50,000). Under
  `RPUSH`, negative indexes keep the newest entries. *Rejected*: a host systemd timer,
  which would be one more manual deploy step on a host whose app deploys are automated.
- **D7: Keep the zero-dependency RESP client and harden it.** It gains AUTH, `SELECT`,
  TLS for `rediss://`, one deadline covering connect and read, and one connection per
  request. *Rejected*: adding `redis-py`, a new hash-pinned dependency (ADR-021) for
  five commands.
- **D8: Ids and cursors.** An entry's id is a SHA-1 prefix of its raw bytes, so it is
  stable across reads and new arrivals. The `before` cursor is `<head index>.<id>`:
  under `RPUSH`, head indexes move only when the trimmer cuts the head, and the id lets
  the server find the anchor again after such a cut.
- **D9: Reuse the admin's segmented control.** Service and level filters use
  `.admin-window`/`.admin-window-btn`, which already have the compact touch target, the
  shared focus ring and `aria-pressed` styling. *Rejected*: the bespoke `.admin-chip`
  styles, which collided with the Visitors tab.
- **D10: Colour only for WARNING and above.** Services render as neutral text, and
  DEBUG and INFO use the muted badge. This avoids redefining the shared `info` variant
  that Hunter uses.

## 5. Constraints & Compliance
- **ADR-001**: vanilla ES modules, using the `admin-ui.js` helpers.
- **ADR-016**: no third-party asset; icons from the vendored Font Awesome subset only.
- **ADR-021**: no new Python dependency.
- **ADR-012**: rate limiting stays in-memory and single-instance. The trimmer assumes
  one API instance too.
- **`.claude/rules/design-system.md`**: tokens only; `--radius-pill` rather than
  `--radius-full` in new rules; no `outline: none` without a forced-colors-safe
  replacement; touch floors.
- **CSP**: no inline script; every log-derived string is set through `textContent`.

## 6. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (includes the build size budget) &&
  `python3 scripts/check_ui_standards.py`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest` (CI adds coverage ≥55%)
- [x] **Database / Migrations**: none. Valkey is outside PostgreSQL.
- [x] **Deploy**: `deploy/vector/vector.yaml`; `deploy/fluent-bit/` removed.
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` && `python3 scripts/check_csp_hashes.py`

## 7. Risks & Mitigations
- **The VRL edit cannot be validated here**: no `vector` binary in CI. The edit is kept
  minimal, and the owner runs `vector validate` before restarting Vector (in the
  summary and `docs/OPERATIONS.md`).
- **Cursor drift after a trim**: the anchor id is searched for again in a window of
  2,000 entries. If it is gone, the older page is reported as exhausted rather than
  guessed.
- **Scan cost**: each request examines at most 5,000 entries (about 5 MB on loopback),
  and live-tail polls examine only what arrived since the last one.
- **Trimmer noise**: one warning per outage, not one per minute, because the API's own
  warnings feed the same buffer.

## 8. Assumptions (non-interactive run)
- The host Valkey is the local one Vector already writes to (`redis://127.0.0.1:6379`).
  `LOGS_REDIS_URL` defaults to it, and AUTH/TLS support exists for a later move to
  ElastiCache.
- The owner redeploys `deploy/vector/vector.yaml` by hand. Until they do, the API
  changes still fix ordering, levels and timestamps for entries the current config
  writes, except that the source time is lost (Vector overwrites it) and
  `hunter-worker.service` is not collected.
- 50,000 entries is an acceptable cap, the same figure revision 1 planned.
- Live tail stays at 3 seconds, and on-screen rows are capped at 1,000.
