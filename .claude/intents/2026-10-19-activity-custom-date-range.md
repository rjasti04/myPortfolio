# Intent: Custom Date Range Filter with Calendar Dropdown for Activity Reporting

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, personal utility, deep dive into specific event windows)
- **Problem Statement**:
  The activity reporting controls currently offer only fixed rolling windows (`7 days`, `30 days`, `90 days`, `1 year`). Users and the site owner cannot inspect arbitrary historical spans (e.g., traffic during a specific launch week, campaign, or conference). Adding a custom date range filter with an interactive calendar popover enables granular historical reporting on both the public App Activity tab and the staff Admin Overview.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No external UI frameworks (React, Vue) or component wrappers.
  - ADR-016: Zero third-party asset requests. The calendar popover must be hand-authored in vanilla JS/CSS matching the site's dark/light design system tokens without npm UI dependencies or CDN widgets.
  - Performance: Date range queries must enforce a maximum span of 365 days (`MAX_WINDOW_DAYS = 365`) and disallow future dates to safeguard database query performance on `UserSession` and `UserActivityEvent` tables.
- **Explicit Non-Goals**:
  - Hourly or second-level granularity picker (all ranges are date-bounded at UTC day boundaries).
  - Multi-year unbounded table scans.
  - URL query parameter synchronization (per design interview, state remains in-memory component state resetting to the 30-day default on reload).

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` && `npm run build`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [x] **Database**: Schema unchanged (uses existing `UserSession.started_at` and `UserActivityEvent.created_at` indexes)
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Database Query Latency**: Arbitrary date spans could scan large volumes of activity events. *Mitigation*: Range queries bounded by `start_date` and `end_date` with `(end_date - start_date).days <= 365` leveraging indexed `created_at` and `started_at` columns.
- **Cache Eviction on Public Routes**: Public `/analytics/app/*` routes use in-process bounded cache (`_cached_for_app`). *Mitigation*: Cache key includes parsed `start_date` and `end_date` tuples, preserving bounded memory footprint and 60-second TTL.
- **Mobile Viewport Overflow**: A desktop-anchored calendar dropdown can easily clip on narrow screens. *Mitigation*: CSS media query switches layout from an anchored popover to a centered/bottom sheet modal with an accessible scrim backdrop on viewports `< 640px`.
