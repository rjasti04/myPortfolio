# Technical Specification: Location Column on the Admin Visitors Tab

**Related Intent**: `.claude/intents/2026-10-21-visitor-ip-location.md`
**Target Audience**: Owner
Status: Approved 2026-10-21 — in implementation

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | A `public.ip_locations` table exists: `ip_address VARCHAR(64)` PK, `city`, `region`, `country` `VARCHAR(128)` nullable, `country_code VARCHAR(2)` nullable, `looked_up_at TIMESTAMPTZ NOT NULL DEFAULT now()` | Model `server/models/ip_location.py`; revision `w6f7a8b9c0d1` (down `v5e6f7a8b9c0`) creates/drops it; single Alembic head; CI `alembic check` |
| R2 | `IpActivityItem` gains `location: IpLocation \| None` where `IpLocation = {city, region, country, country_code}` (all `str \| None`) | `test_ip_activity_includes_stored_location` asserts the field for a seeded `ip_locations` row, and `null` for an address without one |
| R3 | For a page's addresses with no stored row, the server makes **one** GeoJS batch request (`GET https://get.geojs.io/v1/ip/geo.json?ip=<comma list>`) and stores one row per returned address | Unit test with `httpx.MockTransport`: one request, its `ip` query lists exactly the missing public addresses, rows inserted |
| R4 | Already-stored addresses are never re-requested, including stored rows with all-null fields | Unit test: with every address stored, the mock transport records zero requests |
| R5 | Non-global addresses (private, loopback, link-local, reserved, documentation; anything where `ipaddress.ip_address(x).is_global` is false, or unparseable) are never sent and never stored; their `location` is `null` | Unit test: `10.0.0.1`, `127.0.0.1`, `::1`, `not-an-ip` never appear in the request and produce no row |
| R6 | A transport error, timeout (3 s), non-200 status or malformed body stores nothing and the route still returns 200 with `location: null` for the unseen addresses | Unit tests for each of: raised `httpx.ConnectError`, 503, non-JSON body, non-list JSON |
| R7 | Response data is untrusted: only entries whose `ip` was requested are stored; strings are stripped and capped at 128 chars; `country_code` is kept only if it is 2 ASCII letters (upper-cased); an entry with no `country` stores null fields | Unit test feeds an unrequested `ip`, a 300-char city, `country_code: "USA"` and a non-string `region` |
| R8 | A concurrent insert of the same address does not error (dialect-aware insert with `ON CONFLICT DO NOTHING`, via `server/services/hunter/common.py`'s helper or the same construct) | Unit test inserts a row, then runs a lookup whose result includes it → no exception, one row |
| R9 | `IP_GEOLOCATION_ENABLED` (default true) switches lookups off: stored rows are still returned, no request is made. `tests/backend/conftest.py` sets it false so no test reaches the network | Unit test with flag false: zero requests, stored row still returned; conftest `setdefault` |
| R10 | The Visitors table shows a "Location" column directly after "IP address": the non-empty of `city`, `region`, `country` joined with ", "; `—` (muted) when `location` is null or all-empty. Rendered as text nodes only | `frontend/tests/admin-visitors.test.js`: header includes "Location" in position 2; a row renders "Milton Keynes, England, United Kingdom"; a null row renders "—"; an HTML string in `city` appears as literal text |
| R11 | Access is unchanged: `ip-activity` stays `require_superuser`, no `/analytics/app` twin | Existing `test_admin_management.py` matrix and `test_ip_activity_has_no_app_activity_twin` stay green |
| R12 | `/privacy` discloses GeoJS under "Who else receives anything", and the source comment above that card names `geoip_service.py` | `grep -n GeoJS frontend/privacy.html` hits inside `#third-parties` |
| R13 | Docs match: `DATABASE.md` (table section, migrations table → 23 revisions, head `w6f7a8b9c0d1`, retention row), `API.md` ip-activity row, `SECURITY.md` ip-activity paragraph, `CONFIGURATION.md` new variable, `JAVASCRIPT.md` admin-visitors section, `AGENTS.md` key integrations, `README.md` alembic line | `python3 scripts/check_docs.py` passes; verifier greps each |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend (`frontend/js/admin-visitors.js`, `frontend/tests/admin-visitors.test.js`, `frontend/privacy.html`; a small CSS rule only if the cell needs wrapping — use existing `admin-muted`/`admin-small` first)
  - [x] Backend API (`server/routes/analytics_routes.py`, `server/schemas/admin.py`, new `server/services/geoip_service.py`, `server/config/settings.py`)
  - [x] Database (`server/models/ip_location.py`, `server/models/__init__.py`, `server/alembic/versions/w6f7a8b9c0d1_add_ip_locations.py`)
  - [ ] CI/CD

## 2. API Contract & Schemas
- **Route**: `GET /api/admin/analytics/ip-activity` (unchanged query params)
- **Authentication**: `require_superuser` (unchanged)
- **Response Model** (additive only):
  ```python
  class IpLocation(BaseModel):
      city: str | None
      region: str | None
      country: str | None
      country_code: str | None

  class IpActivityItem(BaseModel):
      ...  # existing fields unchanged
      location: IpLocation | None = None
  ```
- **Service** (`server/services/geoip_service.py`):
  ```python
  GEOJS_BATCH_URL = "https://get.geojs.io/v1/ip/geo.json"
  transport: httpx.AsyncBaseTransport | None = None   # tests swap in MockTransport

  async def locations_for(db: AsyncSession, addresses: list[str]) -> dict[str, IpLocationRow]
  ```
  Reads stored rows for `addresses`; if `IP_GEOLOCATION_ENABLED`, sends one batch request for
  the missing global addresses (timeout 3 s, `User-Agent: rjWebApp-GeoIP/1.0`), inserts the
  validated results with on-conflict-do-nothing, commits, and returns stored + new rows keyed
  by address. Every failure is logged (`geoip_lookup_failed`, no addresses in the log) and
  swallowed; `asyncio.CancelledError` is not swallowed.
- **Route change**: after `addresses` is computed, `locations = await geoip_service.locations_for(db, addresses)`, and each item gets `location=...` or `None`.
- **Errors**: none new; a GeoJS failure never changes the status code.

## 3. Database Schema & Migration Plan
- Table `ip_locations` in `server/models/ip_location.py` (columns per R1), registered in `server/models/__init__.py` so `alembic check` sees it.
- Revision `w6f7a8b9c0d1_add_ip_locations.py`, `down_revision = "v5e6f7a8b9c0"`: `create_table` / `drop_table`. New table only, so the previous release runs unchanged against it.

## 4. Frontend Implementation & DOM Contract
- `admin-visitors.js`: add `{ key: "location", label: "Location" }` to `COLUMNS` after `ip`; a `locationCell(row)` built with `el()` text, returning `el("span", "admin-muted", "—")` when empty; add a `case "location"` in the `cell` switch.
- Caveats list: one bullet — "Locations are approximate, looked up from GeoJS the first time an address appears here; private and proxy addresses have none."
- No `index.html`, CSP or service-worker change.

## 5. Security & Rate Limiting Review
- [x] Guard tier unchanged (`require_superuser`), no new endpoint.
- [x] Outbound egress: one new host, HTTPS only, fixed URL, no redirects followed, 3 s timeout, max 100 addresses per request.
- [x] Untrusted response validated (R7); rendered as text (R10).
- [x] No secrets involved; addresses not logged on failure.
- [x] `/privacy` updated (R12).
- [x] No inline script change → CSP hashes unaffected.
- `security-reviewer` runs: user-controlled (third-party) output reaches the admin DOM, and a new egress.

## 6. Verification & Test Plan
| R-ID | Proven by |
| :--- | :--- |
| R1 | `alembic heads` (one head), model import, CI `alembic check` |
| R2 | `tests/backend/integration/test_admin_management.py::test_ip_activity_includes_stored_location` |
| R3–R9 | `tests/backend/unit/test_geoip_service.py` |
| R10 | `frontend/tests/admin-visitors.test.js` |
| R11 | existing auth-matrix and no-twin tests |
| R12 | grep of `frontend/privacy.html`; existing `test_privacy_note.py` |
| R13 | `python3 scripts/check_docs.py`; verifier greps |

```bash
npm run lint && npm test
ruff check server tests && PYTHONPATH=. pytest
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

---

## Delivery plan
1. **backend-implementer** — model, `__init__` registration, revision, settings flag, conftest flag, `geoip_service.py`, schema + route change, `test_geoip_service.py`, integration test. Files: `server/models/ip_location.py`, `server/models/__init__.py`, `server/alembic/versions/w6f7a8b9c0d1_add_ip_locations.py`, `server/config/settings.py`, `server/services/geoip_service.py`, `server/schemas/admin.py`, `server/routes/analytics_routes.py`, `tests/backend/conftest.py`, `tests/backend/unit/test_geoip_service.py`, `tests/backend/integration/test_admin_management.py`. Closes R1–R9, R11.
2. **frontend-implementer** (parallel with 1; interface fixed in §2) — `frontend/js/admin-visitors.js`, `frontend/tests/admin-visitors.test.js`. Closes R10.
3. **orchestrator** — `frontend/privacy.html`, `AGENTS.md`. Closes R12 and part of R13.
4. **docs-implementer** — `docs/DATABASE.md`, `docs/API.md`, `docs/SECURITY.md`, `docs/CONFIGURATION.md`, `docs/JAVASCRIPT.md`. Closes R13.
5. **readme-implementer** — `README.md` repo-map line for `alembic/` (currently says 21 revisions, head `u4d5e6f7a8b9`; becomes 23, head `w6f7a8b9c0d1`) and the new service file if the map lists `server/services/`. Closes R13.
6. **orchestrator** — run gates, `check_docs.py --fix --show-tokens`, `security-reviewer`, then `verify` until PASS.
