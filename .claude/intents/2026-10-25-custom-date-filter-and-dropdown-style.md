# Intent: Hunter Custom Date Filter, Mobile Popover Alignment & Profile Dropdown Unification

**Date**: 2026-10-25
**Classification**: COMPLEX
**Status**: In Progress

## 1. Problem Statement
1. In the Hunter Dashboard, the reporting window picker (`#hunter-window`) only offers static preset options (`7 days`, `30 days`, `90 days`, `1 year`), lacking the interactive "Custom" date range picker present in the Admin Panel (`#admin-window`) and Activity Page (`#app-act-window`).
2. On mobile screens (< 768px), `.admin-calendar-popover` in `frontend/admin.css` is forced to `top: auto !important; bottom: var(--space-md) !important;`, pinning the date picker to the bottom of the viewport rather than anchoring cleanly beneath the "Custom" button.
3. The user profile menu in the header (`#nav-user-dropdown`) does not match the styling of the theme customizer palette dropdown (`#theme-customizer-menu`), reverting to flat opaque surfaces on open (`background: var(--glass-solid); backdrop-filter: none;`) and lacking the scale-and-slide entry motion and structured typography of the palette dropdown.

## 2. Intended Outcomes
- Hunter Dashboard includes a "Custom" date filter that opens `createDateRangePicker`, reloads metrics on apply, and supports custom date range queries in `GET /api/hunter/metrics`.
- Mobile custom date range picker popover anchors beneath the trigger button with viewport edge-clamping, eliminating the bottom-docked sheet style.
- Profile dropdown reflects identical Liquid Glass aesthetics, backdrop blur, elevation, border sheen, and smooth scale-and-slide transition as the theme customizer palette dropdown.

## 3. Constraints & Non-Goals
- Zero third-party asset origins (ADR-016).
- Vanilla ES modules; no component frameworks (ADR-001).
- Maintain backward compatibility for `GET /api/hunter/metrics?days=...`.
- Preserve existing accessibility and keyboard navigation contracts (ARIA tablists, dialog roles, focus restoration).
