# Intent: Visitors by City Replaces the Terminal Commands Card

Status: Approved 2026-11-14 — in implementation

## Goal
The shared Overview report (`createOverview`, drawn by the admin Overview tab and by the
SPA's public App activity tab) drops its **Terminal commands** card and shows **Visitors by
city** in its place: how many distinct visitor addresses each stored city accounts for in the
chosen window, read from the `ip_locations` rows the Visitors tab has already stored.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (the card is on the public App activity tab)
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (the same card on the admin Overview)
- **Problem Statement**:
  The Terminal commands card answers a question the owner no longer asks. The location data
  the Visitors tab collects is only readable one address at a time; there is no rolled-up
  view of where the site's visitors are.

## Scope
- **In**: a `locations` aggregate route with its public twin; the card in the shared report;
  removal of the `commands` route, its twin and the card; privacy-page and doc updates.
- **In, CI follow-up**: the `dnspython` pin, raised to 2.9.2. Unrelated to the feature: an advisory published against 2.9.0 fails CI's dependency audit on every branch until the lock moves, so this branch carries the bump.
- **In, CI follow-up**: one poll at a time in `discovery.run_pass` under the SQLite test harness. Unrelated to the feature: the harness shares one connection between concurrent sessions, so a concurrent poll could lose a board update and fail a Hunter sweep test in CI. Tests only; production concurrency is untouched.
- **Out**: see Non-Goals.

## Decisions
| Decision | Chosen | Rejected | Why |
| :--- | :--- | :--- | :--- |
| Visibility | Public App activity tab and admin Overview | Staff-only; public with cities under 3 visitors merged | Owner's choice, 2026-11-14. **Reverses** the 2026-10-21 visitor-ip-location non-goal "no location anywhere outside the admin Visitors tab". City-level counts only; no address leaves the staff roles |
| Public window | The anonymous twin answers only for a window of 7 days or more; the admin route keeps every window | Any window publicly, disclosed; a 7-day minimum with the session counts also dropped publicly | Owner's choice, 2026-11-14, after the security review: over one quiet day a place with a single visitor is that visitor's visit record (city, date, session count). The tab's 7/30/90/365-day presets are unaffected; only a short Custom range loses the card |
| Coverage | Stored `ip_locations` rows only; the card states how many visitors are located | Looking up unlocated addresses on staff Overview loads; a lookup on every session start | Owner's choice: no new GeoJS request, so when an address is sent stays exactly as `/privacy` describes |
| Count unit | Distinct IP addresses per place, sessions as a secondary figure | Sessions as the headline | Owner's choice: one person opening the site five times is one visitor |
| Population | Anonymous sessions only (`user_id IS NULL`) | Every session | ADR-015 and the Visitors tab: an account is never joined to its browsing or to a place, and only anonymous sessions' addresses are ever located |
| Grouping | `(city, region, country, country_code)`; the card labels a row by city, else region, else country | City name alone | Two cities share a name across regions, and GeoJS often returns a region with no city |
| The `commands` route | Removed, with its public twin | Left in place unused | With the card gone nothing calls it; an anonymous aggregate route with no consumer is dead attack surface. `terminal_command` events are still collected and still counted in Event mix |

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules; the card is built with `admin-ui.js` helpers and `textContent`.
  - ADR-016: no browser-side origin added; nothing in the SPA talks to GeoJS.
  - ADR-014: no schema change, so no revision; `alembic check` stays clean.
  - ADR-015: anonymous sessions only.
  - `ip-activity` keeps `require_superuser` and has no `/analytics/app` twin.
- **Explicit Non-Goals**:
  - No GeoJS request from the new route, public or staff; no backfill, no background lookup.
  - No IP address, account or per-session row in the payload.
  - No map, no country flag, no filtering or drill-down by place.
  - No change to what the terminal records or to the Event mix card.
  - No small-count suppression (the owner chose the un-merged option).
  - No day-snapping of the public window and no hiding of session counts: a returning visitor's arrival can still be inferred by polling the rolling window. Accepted, and disclosed in `docs/SECURITY.md`.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database**: none (no model change)
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py --fix --show-tokens`; `python3 scripts/check_csp_hashes.py` (no `index.html` edit, run once)

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: one card's code swapped for another of the same size. The query joins the window's sessions to `ip_locations` by primary key; the public twin answers from the existing one-minute cache.
- **API Cost / Rate Limits**: no Bedrock or GeoJS call. The twin sits on the general per-IP budget like the other three.
- **Security / Authentication**: city-level visitor counts become public, including a city with a single visitor. *Mitigation*: aggregates only, no address, and never over less than a week publicly; `/privacy` and `docs/SECURITY.md` say so. GeoJS strings are third-party text: the response model is an allowlist and the card sets them with `textContent`.

## Assumptions
- Card title "Visitors by city"; up to 25 places per response (`limit` 1-100), five per card page.
- Counts cover only addresses already shown on a Visitors page, so the card reports "X of Y located" rather than implying completeness.
