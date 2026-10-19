# Technical Specification: Custom Date Range Filter with Calendar Dropdown

**Related Intent**: [.claude/intents/2026-10-19-activity-custom-date-range.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-10-19-activity-custom-date-range.md)
**Target Audience**: Visitor / Recruiter / Portfolio as a Work Sample / Owner

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/date-range-picker.js`, `frontend/js/app-activity.js`, `frontend/js/admin-overview.js`, `frontend/js/admin.js`, `frontend/index.html`, `frontend/admin.html`, `frontend/admin.css`)
  - [x] Backend API (`server/routes/analytics_routes.py`)
  - [ ] Database Schema (Unchanged; existing indexes `ix_events_created_type` and `ix_user_sessions_started_at` cover the date filtering)
  - [x] Test Suites (`frontend/tests/`, `tests/backend/integration/test_owner_analytics.py`, `tests/backend/unit/test_app_activity_cache.py`)
  - [x] Documentation & Line Counts (`docs/*.md`, `scripts/check_docs.py`)

---

## 2. API Contract & Schemas
- **Routes**:
  - `GET /api/analytics/app/overview`
  - `GET /api/analytics/app/funnel`
  - `GET /api/analytics/app/commands`
  - `GET /api/analytics/app/llm`
  - `GET /api/admin/analytics/overview`
  - `GET /api/admin/analytics/funnel`
  - `GET /api/admin/analytics/commands`
  - `GET /api/admin/analytics/llm`
- **Authentication**:
  - `/analytics/app/*`: Deliberately anonymous public twin
  - `/admin/analytics/*`: `STAFF` dependency (`require_superuser`)
- **Query Parameters**:
  - `days: int = Query(default=30, ge=1, le=365)`: Fallback/preset rolling window.
  - `start_date: date | None = Query(default=None)`: ISO `YYYY-MM-DD` start date.
  - `end_date: date | None = Query(default=None)`: ISO `YYYY-MM-DD` end date.
- **Validation Rules**:
  - If either `start_date` or `end_date` is supplied, both must be provided; if only one is given, respond with `422 Unprocessable Entity`.
  - `start_date <= end_date`, else `422 Unprocessable Entity` ("start_date must be before or equal to end_date").
  - `end_date <= current_date_utc`, else `422 Unprocessable Entity` ("end_date cannot be in the future").
  - `(end_date - start_date).days <= 365`, else `422 Unprocessable Entity` ("Date range cannot exceed 365 days").
- **Database Query Scope**:
  - With dates: `since = datetime.combine(start_date, time.min, tzinfo=timezone.utc)`, `until = datetime.combine(end_date, time.max, tzinfo=timezone.utc)`
  - With days: `until = datetime.now(timezone.utc)`, `since = until - timedelta(days=days)`
  - Filter: `created_at >= since` and `created_at <= until` (and similarly for `started_at`).
- **Response Shape**:
  Retains existing fields (`window_days`, `sessions`, `devices`, etc.) with `window_days` returning the computed span in days (`(end_date - start_date).days + 1`).

---

## 3. Frontend Implementation & DOM Contract
- **Module Structure**:
  - New module `frontend/js/date-range-picker.js` exporting `createDateRangePicker({ container, anchor, onApply, onReset })`.
  - Pure vanilla ES module, zero dependencies.
  - Manages calendar month grid state, month navigation (<kbd>&larr;</kbd>/<kbd>&rarr;</kbd>), range hover highlights, range selection (first click = start, second click = end).
  - Constrains date selection to `date <= today` and range span `<= 365 days`.
  - Controls: "Apply" (submits selection), "Reset" (clears custom selection), "Cancel" (closes popover).
- **DOM Integration**:
  - In `frontend/index.html` (`#app-act-window`) and `frontend/admin.html` (`#admin-window`), add the Custom button:
    ```html
    <button type="button" class="admin-window-btn" id="app-act-custom-btn" data-custom="true" aria-pressed="false" aria-haspopup="dialog" aria-expanded="false">
      <i class="fas fa-calendar-alt" aria-hidden="true"></i> <span>Custom</span>
    </button>
    ```
  - Popover injected as sibling or child of control bar, with `role="dialog"`, `aria-label="Reporting date range"`.
  - Custom button updates text to e.g. `Oct 1 – Oct 15` with `aria-pressed="true"` when range is active.
  - Clicking any preset (`7 days`, `30 days`, etc.) clears custom selection and resets the Custom button label to `Custom`.
- **CSS Styling (`frontend/admin.css`)**:
  - Styled with liquid-glass design system tokens (`--surface-soft`, `--glass-rim`, `--accent-fill`, `--text-sm`, etc.).
  - Responsive: Desktop/tablet anchors as floating popover; mobile screens (`< 640px`) render as a centered/bottom sheet modal with an accessible scrim backdrop.

---

## 4. Verification & Test Plan
```bash
# Frontend linting, tests and bundle check
npm run lint
npm test
npm run build

# Backend linting and unit/integration tests
ruff check server tests
PYTHONPATH=. pytest tests/backend/integration/test_owner_analytics.py tests/backend/unit/test_app_activity_cache.py tests/backend/integration/test_frontend_api_contract.py

# Full test suite
PYTHONPATH=. pytest

# Non-mutating docs and CSP checks
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```
