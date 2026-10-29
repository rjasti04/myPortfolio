# Technical Specification: Design System Alignment, Token Reconciliation & Webapp UI/UX Polish

**Related Intent**: `.claude/intents/2026-10-28-design-system-and-uiux-polish.md`
**Target Audience**: Visitor / Recruiter, Work Sample, Owner

---

## Requirements & Acceptance Criteria

- **R1 (Rule & Agent Alignment)**: `.claude/rules/design-system.md`, `.agents/rules/design-system.md` (byte-identical mirror), and `.claude/agents/frontend-implementer.md` must reference only canonical tokens defined in `frontend/styles.css` (`--card-bg`, `--glass-dense`, `--glass-fill`, `--glass-solid`, `--border`, `--sheen-edge-strong`, `--control-border`, `--space-3xs`..`--space-2xl`, `--color-error`), state the valid `box-shadow: var(--glass-rim), var(--elev-N)` syntax, accurately distinguish content cards (`isolation: isolate`, no `backdrop-filter`, `R15`), modal sheets (no `backdrop-filter`, `R5`), and floating functional glass surfaces (`backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter)`, `R3`/`A4`/`A7`), state the single-line pill rule (no `--glass-sheen`, `A5`), state the always-dark surface tokens (`--glass-rim-dark`, `--glass-sheen-dark`, `--glass-dark-bg`, `--terminal-*`, `A2`), fix the `--radius-md` (`12px`) vs `--radius-sm` (`8px`) table, use actual button class names (`.btn`, `.btn.btn-outline`, `.home-btn--solid`, `.home-btn--outline`, `.admin-btn`, `.hunter-btn`), and remove the stale `Z-1`/`Z-2` z-index claims.
- **R2 (Eliminate Undefined CSS Variables in `admin.css` & `hunter.css`)**: Zero undefined `var(--*)` references may remain across `frontend/styles.css`, `frontend/auth-modal.css`, `frontend/admin.css`, and `frontend/hunter.css`. Specifically:
  - Replace `--surface-overlay` in `admin.css:316, 1850` with `var(--glass-sheen), var(--glass-dense)` and `backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter)`.
  - Replace `--surface-hover` in `admin.css:355, 408, 489, 500` and `hunter.css:477, 2272, 2418` with `var(--wash-raise)`, and add `outline: 2px solid var(--focus-ring); outline-offset: -2px` on `.hunter-select-item:focus-visible` (`hunter.css:477`) and `.hunter-section-item:focus-visible` (`hunter.css:2418`).
  - Replace `--weight-normal` in `admin.css:398` with `var(--weight-regular)`.
  - Replace `--accent-subtle` in `admin.css:418` with `var(--accent-soft)`.
  - Replace `--control-error-border` in `hunter.css:514` with `var(--color-error)`.
  - Replace `--bg-elevated` in `hunter.css:1283` with `var(--wash-raise)`.
  - Replace `--trans-fast` in `hunter.css:1522, 1752, 2011, 2624, 2671` with `var(--motion-fast) var(--ease-standard)`.
  - Replace `--border-hover` in `hunter.css:1526, 1756, 2015, 2628` with `var(--accent-mild)`.
  - Replace `--amber` in `hunter.css:1783` (`.hunter-countdown` color) with `var(--accent-text)`, and in `hunter.css:1785, 2056, 2531, 2533, 2675` (borders/shadows) with `var(--accent-fill)`.
  - Replace `--leading-normal` in `hunter.css:2779` with `var(--leading-snug)`.
- **R3 (Fix Invalid `box-shadow` & Dark-Mode Selector in `hunter.css` & `admin.css`)**:
  - Replace `box-shadow: var(--elev-2), var(--glass-sheen)` in `frontend/hunter.css:384, 594, 2283` with `box-shadow: var(--glass-rim), var(--elev-2)`.
  - Replace `[data-theme="dark"] .admin-select, [data-theme="dark"] select.hunter-input` in `frontend/admin.css:1371` with `body.dark-theme .admin-select, body.dark-theme select.hunter-input`.
- **R4 (Fix Clobbered `.code-copy-btn` & `.update-refresh-btn` Contrast in `styles.css`)**:
  - Remove the duplicate `.code-copy-btn` and `.code-copy-btn:hover` blocks at `frontend/styles.css:13934-13953` that override the frosted glass pill at `1681-1714`, and use `color: var(--on-accent)` on `.code-copy-btn:hover` (`1707`) and `color: var(--on-error)` on `.code-copy-btn.copied` (`1713`) instead of hardcoded `#ffffff`.
  - Fix `.update-refresh-btn` (`frontend/styles.css:9807`, `COL-1`) to use `background: var(--on-accent); color: var(--accent-fill)` so dark-mode contrast meets WCAG 2.2 AA (>= 7:1).
- **R5 (Token Layer Fixes `TOK-1`, `TOK-2`, `TOK-3` in `styles.css` & `tokens.css`)**:
  - Move `--accent`, `--shadow-sm`, `--shadow-md`, `--shadow-xl`, `--glass-light-shadow`, `--glass-dark-shadow`, and `--backdrop-tint` from `:root` onto `body` in `frontend/styles.css` (`TOK-1`, `TOK-2`) so they resolve against `body.dark-theme` and the runtime theme customizer.
  - Fix the shadowed phone `--header-height: 52px` (`TOK-3`) in `frontend/styles.css` so `@media (width <=640px)` sets `--header-height: 52px` after (or overriding) the `@media (width <=1150px)` `56px` rule.
  - Mirror both changes in Part 1 of `frontend/styles/tokens.css` in exact source order.
- **R6 (Accessibility & Dark-Mode Form Polish `A11Y-3`)**:
  - Add `outline: 2px solid transparent` to `.act-search input:focus-visible` (`frontend/styles.css:10878`), `.ai-input-form:focus-within` (`frontend/styles.css:13002`), and `.auth-form .floating-label-group input:focus` (`frontend/auth-modal.css:438`) for Windows High Contrast (`forced-colors: active`).
  - Add `body.dark-theme .input-wrapper input:not(:placeholder-shown):valid` (`#34d399` stroke) and `:invalid` (`#fb7185` stroke) SVG data-URI overrides in `frontend/styles.css`.
- **R7 (Auth Modal, Button Disabled Guard, Coarse Touch Targets & Chat Entrance `MOT-3`)**:
  - Scope `.btn:not(.btn-outline):hover` in `frontend/styles.css:6295` to `.btn:not(.btn-outline):not(:disabled):not([aria-disabled="true"]):hover`, and add `cursor: not-allowed` on `.auth-form button[type="submit"][aria-disabled="true"]` in `frontend/auth-modal.css`.
  - Add `:focus-visible` ring (`outline: 2px solid var(--focus-ring); outline-offset: -2px`) on `.auth-tab` in `frontend/auth-modal.css`.
  - Under `@media (pointer: coarse)`, set `min-height: var(--min-touch-target)` on `.nav-dropdown-item` and `.session-dropdown-menu .dropdown-item` in `frontend/styles.css`.
  - Add `animation: slide-fade-in var(--motion-medium) var(--ease-enter)` on `.chat-dialog:not(.hidden)` in `frontend/styles.css` (`MOT-3`).
- **R8 (Keyboard Shortcuts `?` Modal Polish in `index.html` & `styles.css`)**:
  - In `frontend/index.html:2689`, add `type="button"` and `dropdown-panel-close` class to `#close-overlay-btn` (`class="close-overlay-btn dropdown-panel-close"`).
  - In `frontend/index.html:2691-2701`, add `Ctrl K` ("Open command palette") and `Esc` ("Close dialog or menu") items to `.shortcut-list`.
  - In `frontend/styles.css:13913-13922`, style `.shortcut-key` with `font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`, `box-shadow: var(--glass-rim)`, `min-width: 2rem`, and `text-align: center`, and align `.close-overlay-btn` with the 44x44 touch target.
- **R9 (Admin Combobox Upgrade in `admin-ui.js` & `check_ui_standards.py`)**:
  - Upgrade `selectField()` in `frontend/js/admin-ui.js:290-306` from a raw `<select class="admin-select">` to a bespoke `.admin-combo` Liquid Glass combobox containing `<select id="${id}" class="admin-select sr-only">`, a `.admin-combo-trigger` button (`aria-haspopup="listbox"`, `aria-expanded="false"`), and a `.admin-combo-menu` (`role="listbox"`) with `.admin-combo-option` (`role="option"`) items, wired for keyboard navigation (`ArrowDown`, `ArrowUp`, `Enter`, `Space`, `Escape`), outside-click dismissal, and two-way synchronization with the hidden `<select>`'s `.value` and `change` events.
  - Remove `"admin-select"` from `ALLOWED_JS_SELECT_CLASSES` in `scripts/check_ui_standards.py` so `"sr-only"` is the sole permitted class on `<select>` elements in `frontend/js/*.js`.
- **R10 (Static Quality Gate Expansion in `scripts/check_ui_standards.py` & `tests/tooling/test_ui_standards.py`)**:
  - Extend `scripts/check_ui_standards.py` to scan `frontend/styles.css`, `frontend/auth-modal.css`, `frontend/admin.css`, and `frontend/hunter.css` and fail if:
    1. Any `var(--token)` references a custom property not defined across those CSS files.
    2. Any `box-shadow` declaration references `var(--glass-sheen)` or `var(--glass-sheen-dark)`, or wraps `var(--glass-rim)` inside `inset 0 0 0 1px var(--glass-rim)`.
    3. Any selector uses `[data-theme=` instead of `body.dark-theme`.
  - Add unit tests in `tests/tooling/test_ui_standards.py` covering each new check.
- **R11 (Documentation Synchronization)**:
  - Update `docs/design-system.md` to reflect the resolved audit items (`COL-1`, `TOK-1`, `TOK-2`, `TOK-3`, `A11Y-3`, `MOT-3`) and run `python3 scripts/check_docs.py --fix --show-tokens`.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA & Staff Consoles (`frontend/styles.css`, `frontend/styles/tokens.css`, `frontend/auth-modal.css`, `frontend/admin.css`, `frontend/hunter.css`, `frontend/index.html`, `frontend/js/admin-ui.js`, `frontend/tests/`)
  - [x] AI Agent Rules & Tooling (`scripts/check_ui_standards.py`, `tests/tooling/test_ui_standards.py`, `.claude/rules/design-system.md`, `.agents/rules/design-system.md`, `.claude/agents/frontend-implementer.md`, `docs/design-system.md`)
  - [ ] Backend API (`server/routers/`, `server/services/`)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`)
  - [ ] CI/CD & Deploy (`.github/workflows/deploy.yml`)

---

## 2. API Contract & Schemas
No backend API routes or Pydantic schemas are modified by this specification.

---

## 3. Database Schema & Migration Plan
No SQLAlchemy models or Alembic migrations are modified by this specification.

---

## 4. Frontend Implementation & DOM Contract
- **Module Structure**:
  - `frontend/js/admin-ui.js`: `selectField(id, label, options, current)` returns a `<label class="admin-field">` wrapping `<span class="admin-field-label">`, `<div class="admin-combo">`, `<select class="admin-select sr-only" id="${id}">`, `<button type="button" class="admin-combo-trigger" aria-haspopup="listbox" aria-expanded="false">`, and `<div class="admin-combo-menu" role="listbox" hidden>` with `<div class="admin-combo-option" role="option">` items. Listening to `change` on the hidden `<select>` updates the trigger label and `.is-selected` option state so programmatic `select.value = ...; select.dispatchEvent(new Event("change"))` in tests and callers works seamlessly.
- **State Management**: Component-local closure state inside `selectField()` (`open`/`close` listbox state); no global state added.
- **DOM Sanitization**: `selectField()` continues to build all nodes via `el()` (`document.createElement` + `textContent`), never `innerHTML`.
- **Styling**: Canonical CSS custom properties in `frontend/styles.css` (mirrored in `frontend/styles/tokens.css`), consumed across `frontend/auth-modal.css`, `frontend/admin.css`, and `frontend/hunter.css` per `docs/DESIGN.md#liquid-glass`.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits configured on endpoints (N/A — no backend route changes).
- [x] No secrets logged or returned in payload.
- [x] Inline script modifications accounted for in CSP hashes (`scripts/check_csp_hashes.py` — no inline `<script>` in `frontend/index.html` is touched; only `#keyboard-overlay` HTML markup is updated).

---

## 6. Verification & Test Plan

| Requirement | Verification Gate / Test |
| :--- | :--- |
| **R1** | `python3 scripts/check_agent_config.py` && `python3 scripts/check_docs.py` |
| **R2, R3, R10** | `python3 scripts/check_ui_standards.py` && `PYTHONPATH=. server/.venv/bin/pytest tests/tooling/test_ui_standards.py` |
| **R4, R5, R6, R7, R8** | `npm run lint` && `npm test` (including `frontend/tests/liquid-glass.test.js` and new assertions for tokens, `.code-copy-btn`, `.update-refresh-btn`, and `#keyboard-overlay`) |
| **R9** | `npm test` (`frontend/tests/admin-visitors.test.js`, `frontend/tests/admin-users.test.js`) && `python3 scripts/check_ui_standards.py` |
| **R11** | `python3 scripts/check_docs.py --fix --show-tokens` |

```bash
# Agent & UI Standards Gates
python3 scripts/check_agent_config.py
python3 scripts/check_ui_standards.py
PYTHONPATH=. server/.venv/bin/pytest tests/tooling/test_ui_standards.py

# Frontend Lint, Unit Tests & Bundle Size Gate
npm run lint
npm test

# Full Backend / Tooling Test Suite
PYTHONPATH=. server/.venv/bin/pytest

# CSP Hashes & Docs Synchronization
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

---

## Delivery plan

Each step owns a disjoint set of files:

1. **Step 1 — Rule & Agent Synchronization (`R1`)**:
   - Files: `.claude/rules/design-system.md`, `.agents/rules/design-system.md`, `.claude/agents/frontend-implementer.md`.
   - Action: Reconcile token names, `box-shadow: var(--glass-rim)` syntax, card vs. modal vs. floating glass `backdrop-filter` rules (`R3`, `R5`, `R15`, `A2`–`A7`), radius scale, button class names, and z-index status; copy `.claude/rules/design-system.md` byte-for-byte to `.agents/rules/design-system.md`.
2. **Step 2 — Staff Console CSS Fixes (`R2`, `R3`)**:
   - Files: `frontend/admin.css`, `frontend/hunter.css`.
   - Action: Replace all 10 undefined CSS variables with canonical tokens from `frontend/styles.css`, add visible `:focus-visible` rings on `.hunter-select-item` and `.hunter-section-item`, replace `box-shadow: var(--elev-2), var(--glass-sheen)` with `box-shadow: var(--glass-rim), var(--elev-2)`, and change `[data-theme="dark"]` to `body.dark-theme`.
3. **Step 3 — SPA Token, Contrast, Accessibility & UX Polish (`R4`, `R5`, `R6`, `R7`, `R8`)**:
   - Files: `frontend/styles.css`, `frontend/styles/tokens.css`, `frontend/auth-modal.css`, `frontend/index.html`.
   - Action: Remove duplicate `.code-copy-btn` block (`13934-13953`) and use token inks (`--on-accent`, `--on-error`); fix `.update-refresh-btn` contrast (`COL-1`); move the 7 `:root`-only tokens onto `body` (`TOK-1`, `TOK-2`) and fix phone `--header-height: 52px` (`TOK-3`) in `styles.css` and `tokens.css`; add `forced-colors` focus outlines (`A11Y-3`) and dark-mode input validation icons; guard `.btn:not(.btn-outline):hover` against disabled states, add `.auth-tab:focus-visible`, raise coarse-pointer dropdown item touch targets, and add `.chat-dialog:not(.hidden)` entrance animation (`MOT-3`); polish `#keyboard-overlay` in `index.html` and `styles.css`.
4. **Step 4 — Admin Combobox Upgrade & Static Quality Gate (`R9`, `R10`, `R11`)**:
   - Files: `frontend/js/admin-ui.js`, `scripts/check_ui_standards.py`, `tests/tooling/test_ui_standards.py`, `frontend/tests/liquid-glass.test.js`, `docs/design-system.md`.
   - Action: Upgrade `selectField()` in `frontend/js/admin-ui.js` to `.admin-combo` and drop `"admin-select"` from `ALLOWED_JS_SELECT_CLASSES`; extend `scripts/check_ui_standards.py` and `tests/tooling/test_ui_standards.py` with undefined-token, `box-shadow` glass-sheen/glass-rim, and `[data-theme=` checks; add frontend test coverage in `frontend/tests/liquid-glass.test.js`; update `docs/design-system.md` and run `python3 scripts/check_docs.py --fix --show-tokens`.

