# Specification: Hunter Custom Date Filter, Mobile Popover Alignment & Profile Dropdown Unification

**Date**: 2026-10-25
**Related Intent**: `.claude/intents/2026-10-25-custom-date-filter-and-dropdown-style.md`

## 1. Requirements

### R1: Hunter Dashboard Custom Date Filter
- Add a "Custom" button with `id="hunter-custom-btn"`, `data-custom="true"`, `aria-haspopup="dialog"`, `aria-expanded="false"`, containing `<span>Custom</span>` in `frontend/js/hunter/hunter-dashboard.js`.
- Wire `createDateRangePicker` from `frontend/js/date-range-picker.js` to `#hunter-custom-btn`.
- On apply, set `customRange = { startDate, endDate }`, mark `#hunter-custom-btn` `aria-pressed="true"`, unpress preset buttons, update button label via `formatRangeLabel(startDate, endDate)`, and query `${API_BASE}/hunter/metrics?start_date=${startDate}&end_date=${endDate}`.
- On reset, clear `customRange`, reset to `days = 30`, mark 30-day button pressed, reset custom button text to `Custom`, and reload metrics.

### R2: Backend Hunter Metrics Date Range API
- Update `server/routes/hunter_routes.py` `get_metrics` to take:
  `days: int = Query(default=30, ge=1, le=365)`,
  `start_date: Optional[date] = Query(default=None)`,
  `end_date: Optional[date] = Query(default=None)`.
- Update `server/services/hunter/metrics.py` `metrics()`:
  - If `start_date` and `end_date` are given, validate `start_date <= end_date` and span `<= 366` days.
  - Determine `since` and `until` UTC timestamps.
  - Filter `HunterApplicationEvent` rows in the interval `[since, until]`.

### R3: Mobile Screen Positioning of Custom Date Picker
- In `frontend/admin.css` lines 1863-1871 (mobile media query):
  - Remove `top: auto !important; bottom: var(--space-md) !important; left: var(--space-md) !important; right: var(--space-md) !important;`.
  - Allow `updatePosition()` in `date-range-picker.js` to anchor directly below `anchor.getBoundingClientRect().bottom + 8`.
  - In `frontend/js/date-range-picker.js`: clamp positioning to ensure `left >= 12px`, `left + popoverWidth <= window.innerWidth - 12px`, and vertical clamping to avoid overflow off the screen bottom.

### R4: Profile Dropdown Design Alignment
- In `frontend/auth-modal.css`:
  - Update `.nav-user-dropdown` and `.nav-user-dropdown.show` to maintain Liquid Glass (`var(--glass-sheen), var(--glass-dense)` with `backdrop-filter: var(--glass-filter)` and `-webkit-backdrop-filter: var(--glass-filter)`).
  - Adopt scale-and-slide entry animation:
    `transform: translateY(-12px) scale(0.98)` transitioning to `transform: translateY(0) scale(1)` with `var(--motion-medium)`.
  - Style `.nav-dropdown-head` with title/subtitle header layout matching `.dropdown-panel-header`.
  - Match `.nav-dropdown-item` button styles, borders, hover, and focus rings to `.header-dropdown-container` buttons.
- Update `frontend/js/auth-ui.js`, `frontend/js/admin.js`, and `frontend/js/hunter/hunter.js` to ensure uniform header and item markup.

## 2. Acceptance Criteria & Test Plan
- Unit & integration tests for backend `GET /api/hunter/metrics` with custom date range and days.
- Frontend test runner (`npm test`) passes with 0 failures.
- Linters (`ruff`, `eslint`, `stylelint`) pass with 0 errors.
- CSP inline-script hashes remain valid.
- `scripts/check_docs.py --fix --show-tokens` clean.
