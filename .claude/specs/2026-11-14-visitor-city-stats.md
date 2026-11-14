# Technical Specification: Visitors by City Replaces the Terminal Commands Card

**Related Intent**: `.claude/intents/2026-11-14-visitor-city-stats.md`
**Target Audience**: Visitor / Owner
Status: Approved 2026-11-14 — in implementation

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | `GET /admin/analytics/locations` takes `require_superuser`; `GET /analytics/app/locations` is anonymous and, for a window it accepts (R17), returns the same payload | `PATHS` in `test_owner_analytics.py` carries `/locations` through the 401 / 403 / fail-closed / public / same-payload matrices (the same-payload case seeds a located visitor, so the lists compared are not empty); `SUPERUSER_ROUTES` in `test_admin_management.py` lists it |
| R2 | Each row is one `(city, region, country, country_code)` with `visitors` = distinct addresses and `sessions` = sessions, ordered by `visitors` descending | `test_locations_count_distinct_addresses_per_place` |
| R3 | Only anonymous sessions count (`user_id IS NULL`), for `visitors` and for `sessions` | `test_locations_ignore_signed_in_sessions`: an address seen only signed in is absent, and a signed-in session from an anonymous visitor's address is not counted |
| R4 | An address with no `ip_locations` row, or a row with no country, is in `total_visitors` but in no row and not in `located_visitors` | `test_locations_report_how_many_visitors_are_located` |
| R5 | A row with a region and no city is its own group | `test_locations_group_a_cityless_row_by_region` |
| R6 | `limit` (1-100, default 25) cuts the rows, never the two totals; the window is honoured | `test_locations_limit_cuts_rows_not_totals`; `test_a_narrow_window_excludes_older_sessions` |
| R7 | The payload carries no IP address | `test_locations_carry_no_address` asserts no seeded address appears in the response text |
| R8 | Neither route makes a GeoJS request | `test_locations_never_ask_geojs`: `IP_GEOLOCATION_ENABLED` on, a recording transport, an unlocated public address in the window; `ip-activity` over the same day records one request (the trap is live), both `locations` routes record none |
| R9 | `GET /admin/analytics/commands` and `GET /analytics/app/commands` no longer exist | `test_the_commands_report_is_gone` → 404 on both |
| R10 | The report's third behaviour card is "Visitors by city": label = city, else region, else country; value = `visitors`; detail = the rest of the place and the session count; header meta "X of Y located" | `admin-overview.test.js`: title list, row text |
| R11 | When some visitors are unlocated the card says how many; when none are located, or the window has no visitors, it shows an empty state instead of bars | `admin-overview.test.js`: note text, both empty states |
| R12 | Place names reach the DOM as text, never markup | `admin-overview.test.js`: an HTML string in `city` appears literally and creates no element |
| R13 | A failed `locations` panel is a `role="alert"` card titled "Visitors by city" with Retry | `admin-overview.test.js` |
| R14 | The App activity tab asks for `/analytics/app/locations`, not `commands` | `app-activity.test.js` expected call list |
| R15 | `/privacy` says the App activity tab is open to anyone and shows approximate visitor and visit counts per place over a week or longer, never an address | `grep -n "city" frontend/privacy.html` hits inside `#access` and `#third-parties`; `test_privacy_note.py` stays green |
| R16 | Docs match: `API.md`, `SECURITY.md`, `JAVASCRIPT.md`, `TESTING.md`, `DATABASE.md`, `BACKEND.md` | `python3 scripts/check_docs.py` passes; verifier greps each for `locations` and for a stale `commands` route |
| R17 | The anonymous twin answers only for a window of 7 days or more (`APP_LOCATIONS_MIN_DAYS`): a shorter rolling or custom window → 422, uncached, with no place in the body; the admin route takes any window | `test_the_public_city_report_needs_a_week` |
| R19 | CI's "Audit Python Dependencies" step passes on this branch: `dnspython` is pinned at 2.9.2 or later (CVE-2026-128089, published against 2.9.0 after the branch was cut) in `server/requirements.in` and both locks, and no other pin moves | `pip-audit -r server/requirements.txt --require-hashes --disable-pip --progress-spinner off` exits 0; `git diff HEAD -- server/requirements*.txt` shows only the `dnspython` block; `test_dependency_locks.py` passes |
| R20 | Discovery passes are deterministic on the SQLite test harness: under SQLite `discovery.run_pass` polls one board at a time, so no session's flushed write is rolled back by another task's session close on the shared `StaticPool` connection (CI run 43548104622: `test_directory_sweep_rate_and_promotion`, `{'directory_polled': 1} == {}`). `POLL_CONCURRENCY` is unchanged in production and on a PostgreSQL test run, and R25's concurrency test still runs at the real bound | `test_polls_run_one_at_a_time_on_the_shared_sqlite_connection` (peak in-flight polls is 1); `test_pass_polls_concurrently_with_bound` (peak ≥ 2 at the restored bound); `git diff HEAD -- server` is empty |
| R18 | When the twin refuses a short window the card says "City counts are shown for windows of 7 days or more." as an empty state, not a `role="alert"` failure with Retry; a 422 over a window of 7 days or more is still a failure card | `admin-overview.test.js`: "explains a window too short for the public city report instead of failing it" |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/admin-overview.js`, `frontend/js/app-activity.js`, `frontend/privacy.html`, their tests)
  - [x] Backend API (`server/routes/analytics_routes.py`, `server/schemas/admin.py`, their tests)
  - [ ] Database Schema
  - [ ] CI/CD & Deploy

## 2. API Contract & Schemas
- **Route**: `GET /api/admin/analytics/locations` and `GET /api/analytics/app/locations`
- **Authentication**: `require_superuser` on the first; the second deliberately anonymous, like its three siblings (`docs/SECURITY.md`, "Owner analytics"), behind `_cached_for_app`. The twin is its own thin handler (`app_locations`, as `app_overview` is for `overview`): it refuses a window under `APP_LOCATIONS_MIN_DAYS = 7` with 422, then calls `locations`.
- **Query**: `days` (1-365, default 30) or `start_date` + `end_date`; `limit` (1-100, default 25).
- **Response Model**:
  ```python
  class LocationCount(BaseModel):
      city: str | None
      region: str | None
      country: str
      country_code: str | None
      visitors: int
      sessions: int

  class VisitorLocationsResponse(BaseModel):
      window_days: int
      start_date: str | None
      end_date: str | None
      total_visitors: int      # distinct anonymous addresses in the window
      located_visitors: int    # those with a stored country
      locations: list[LocationCount]
  ```
- **Error Responses**: `401`/`403` on the admin route; `422` for a bad window or `limit`, and on the twin for a window shorter than 7 days.

## 3. Database Schema & Migration Plan
None. Reads `user_sessions` joined to `ip_locations` on `ip_address` (its primary key), narrowed by `ix_user_sessions_started_at`.

## 4. Frontend Implementation & DOM Contract
- `admin-overview.js`: the `commands` panel becomes `locations`; the card is built from `card`, `renderPaginatedBars`, `emptyState`, `failureCard` and an `.admin-note`. Icon `location-dot` (already in the vendored subset). No new class, no CSS.
- `app-activity.js`: the `commands` panel URL becomes `/analytics/app/locations`.
- Text only (`el()` sets `textContent`); no `innerHTML`.

## 5. Security & Rate Limiting Review
- [x] Guard tiers named (R1). The twin is cached for a minute per `(window, limit)` and sits on the general per-IP budget.
- [x] No secret and no address in the payload (R7); the response model is an allowlist.
- [x] Third-party (GeoJS) strings rendered as text (R12).
- [x] No egress (R8).
- [x] No inline-script change; CSP hashes unaffected.
- `security-reviewer` ran (2026-11-14). Medium: over a single-day window a one-visitor place on the public twin is that visitor's visit record. Owner's decision: the 7-day minimum (R17, R18). Residual, disclosed in `docs/SECURITY.md`: a returning visitor's arrival can still be inferred by polling the rolling window, and the totals expose two coarse side channels. Its test findings are folded into R1, R3 and R8.

## 6. Verification & Test Plan
| R-ID | Proven by |
| :--- | :--- |
| R1-R9, R17 | `tests/backend/integration/test_owner_analytics.py`, `tests/backend/integration/test_admin_management.py` |
| R10-R13, R18 | `frontend/tests/admin-overview.test.js` |
| R14 | `frontend/tests/app-activity.test.js` |
| R15 | grep of `frontend/privacy.html`; `tests/backend/unit/test_privacy_note.py` |
| R16 | `python3 scripts/check_docs.py`; verifier greps |
| R19 | `pip-audit` as CI runs it; `tests/backend/unit/test_dependency_locks.py` |
| R20 | `tests/backend/integration/test_hunter_discovery.py` |

```bash
ruff check server tests && PYTHONPATH=. pytest
npm run lint && npm test
python3 scripts/check_ui_standards.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

---

## Delivery plan
1. **orchestrator** — `server/schemas/admin.py`, `server/routes/analytics_routes.py`, `tests/backend/integration/test_owner_analytics.py`, `tests/backend/integration/test_admin_management.py`. Closes R1-R9, R17.
2. **orchestrator** — `frontend/js/admin-overview.js`, `frontend/js/app-activity.js`, `frontend/tests/admin-overview.test.js`, `frontend/tests/app-activity.test.js`, `frontend/privacy.html`. Closes R10-R15, R18.
3. **docs-implementer** — `docs/API.md`, `docs/SECURITY.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md`, `docs/DATABASE.md`, `docs/BACKEND.md`. Closes R16.
4. **orchestrator** — amendment line in `.claude/intents/2026-10-21-visitor-ip-location.md`; gates; `check_docs.py --fix --show-tokens`; `security-reviewer`; `verify` until PASS.
6. **orchestrator** (CI follow-up) — `tests/backend/conftest.py` (autouse `serial_discovery_polls`), `tests/backend/integration/test_hunter_discovery.py`; **docs-implementer** — `docs/TESTING.md`. Closes R20.
5. **orchestrator** (CI follow-up) — `server/requirements.in`, then both locks regenerated with the documented `uv pip compile` commands (`docs/OPERATIONS.md`, "Add or upgrade a Python dependency"). Closes R19.
