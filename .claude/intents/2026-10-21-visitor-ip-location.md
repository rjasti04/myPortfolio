# Intent: Location Column on the Admin Visitors Tab

Status: Approved 2026-10-21 — in implementation

## Goal
Each row of the admin Visitors tab (`GET /admin/analytics/ip-activity`, `admin-visitors.js`)
shows the approximate location (city, region, country) of its IP address. The location is
looked up server-side from GeoJS (`get.geojs.io`, free, open source, HTTPS, no key) the first
time the address appears on a page the owner views, and is saved in a new `ip_locations` table
so the same address is never looked up twice.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (the Visitors tab is staff-only; `require_superuser`)
- **Problem Statement**:
  The Visitors tab lists raw IP addresses. Without a location the owner cannot tell a
  recruiter in another city from a crawler in a data centre, or spot a run of visits from one
  region, without copying each address into an outside lookup tool.

## Scope
- **In**: a `public.ip_locations` cache table plus its Alembic revision; a server-side GeoJS
  batch lookup service; a `location` object on each `IpActivityItem`; a "Location" column in
  the Visitors table; an `IP_GEOLOCATION_ENABLED` kill switch; disclosure in `/privacy`; doc
  updates.
- **Out**: see Non-Goals.

## Decisions
| Decision | Chosen | Rejected | Why |
| :--- | :--- | :--- | :--- |
| Provider | GeoJS batch endpoint `GET https://get.geojs.io/v1/ip/geo.json?ip=a,b,c` | ipwho.is (monthly cap), ip-api.com (free tier is plain HTTP), offline DB-IP Lite (needs an operator download and monthly refresh) | Owner's choice: free, open source, HTTPS, no key, and one request covers a whole page |
| When to look up | On admin view, for the page's addresses only (≤ `limit`, max 100) | On session start | Owner's choice: egress only for addresses the owner actually looks at, and no new work on the anonymous `POST /sessions` path |
| Where to store | New table `ip_locations` keyed by `ip_address` | A column on `user_sessions` | Location belongs to an address, not a session; one row per address means one lookup per address, and no backfill across a table that never shrinks |
| Non-public addresses | Never sent, never stored, shown as "—" | Send everything | Private, loopback and reserved addresses (the Proxy rows) have no location, and sending them leaks nothing useful |
| Failure handling | A failed or timed-out lookup stores nothing and the page renders without locations | Blocking or erroring the page | The Visitors table must never fail because a third party did; the next view retries |
| Unknown result | An address GeoJS answers with no country is stored with null fields, so it is not re-queried | Re-query every view | Keeps egress bounded |
| ADR-016 | Unaffected: the lookup is server-side egress, like HIBP. The SPA's CSP, `connect-src` and service worker are untouched | Browser-side lookup from the admin page | A browser call would add a third-party origin to the SPA, which ADR-016 forbids |

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules; the column is built with `admin-ui.js` helpers (`el`, text nodes), no `innerHTML`.
  - ADR-016: no new browser-side origin; the lookup runs only on the server.
  - ADR-014: the table arrives through an Alembic revision; CI's `alembic check` stays clean.
  - ADR-015: still only anonymous sessions; location is never joined to an account.
  - The route stays `require_superuser` with no `/analytics/app` twin.
- **Explicit Non-Goals**:
  - No lookup on session start, no background job, no bulk backfill.
  - No refresh or expiry of stored locations.
  - No map, no lat/long, ASN or organisation stored or shown.
  - No filtering or sorting by location.
  - No location anywhere outside the admin Visitors tab (not on the Overview, not on `/analytics/app`).
    *Amended 2026-11-14, at the owner's request (`.claude/intents/2026-11-14-visitor-city-stats.md`):
    stored locations are now counted per city on the Overview and at `/analytics/app/locations`.
    Counts only; the address, and the lookup, stay on the Visitors tab.*

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [x] **Database**: new revision; `alembic check` in CI against PostgreSQL
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py --fix --show-tokens`; `check_csp_hashes.py` unaffected (no `index.html` edit) but run once

## 4. Risks & Mitigations
- **Performance**: a cold page adds one HTTPS round trip. *Mitigation*: one batch request per page, hard 3 s timeout, cached forever after.
- **API Cost / Rate Limits**: GeoJS is free and keyless; at most one request per admin page view, and only for unseen public addresses.
- **Security / Privacy**: visitor IPs now leave the server to a third party. *Mitigation*: only when staff view them, over HTTPS, and `/privacy`'s "Who else receives anything" names GeoJS. The response is untrusted: fields are type-checked, length-capped and matched to addresses we asked about, and the frontend renders them as text only.

## Assumptions
- `httpx` (already pinned for HIBP) is the HTTP client; no new dependency.
- GeoJS's batch response shape is as observed on 2026-10-21: a JSON array of objects with `ip`, and optionally `city`, `region`, `country`, `country_code`.
