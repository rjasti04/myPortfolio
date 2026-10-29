# Intent: Design System Alignment, Token Reconciliation & Webapp UI/UX Polish

## Goal
Reconcile `.claude/rules/design-system.md` (and its `.agents/rules/design-system.md` mirror and `.claude/agents/frontend-implementer.md`) with the actual Liquid Glass architecture (`docs/DESIGN.md`, `frontend/tests/liquid-glass.test.js`, and `frontend/styles.css`), eliminate every undefined CSS custom property and invalid `box-shadow` across `frontend/admin.css` and `frontend/hunter.css`, fix the open token/contrast/accessibility defects in `frontend/styles.css`, `frontend/styles/tokens.css`, and `frontend/auth-modal.css`, upgrade `selectField()` in `frontend/js/admin-ui.js` to a Liquid Glass `.admin-combo` combobox, polish the Keyboard Shortcuts (`?`) dialog and floating chat entrance, and extend `scripts/check_ui_standards.py` to enforce token and glass-recipe correctness in CI.

## Scope
- **In Scope**:
  - **Rule & Agent Alignment**: Fix phantom token names (`--bg-card`, `--surface-overlay`, `--border-soft`, `--space-4`, `--space-6`, `--control-error-border`), invalid `box-shadow: inset 0 0 0 1px var(--glass-rim)` recipe, contradictory `backdrop-filter` guidance on cards/modal sheets vs. floating glass surfaces, inaccurate `--radius-md` scale, non-existent button class names (`.btn-primary`, `.btn-ghost`), and stale `Z-1`/`Z-2` z-index claims in `.claude/rules/design-system.md`, `.agents/rules/design-system.md`, and `.claude/agents/frontend-implementer.md`.
  - **Category A (Broken/Undefined CSS Rules)**:
    - Replace all 10 undefined CSS custom properties in `frontend/admin.css` and `frontend/hunter.css` (`--surface-hover`, `--surface-overlay`, `--amber`, `--trans-fast`, `--border-hover`, `--bg-elevated`, `--weight-normal`, `--leading-normal`, `--accent-subtle`, `--control-error-border`) with canonical tokens from `frontend/styles.css`.
    - Restore visible keyboard focus rings (`outline: 2px solid var(--focus-ring); outline-offset: -2px`) on `.hunter-select-item:focus-visible` and `.hunter-section-item:focus-visible`.
    - Fix the 3 invalid `box-shadow: var(--elev-2), var(--glass-sheen)` rules in `frontend/hunter.css` (`--glass-sheen` is a `linear-gradient`, invalid in `box-shadow`) to `box-shadow: var(--glass-rim), var(--elev-2)`.
    - Fix the wrong dark-mode selector `[data-theme="dark"]` in `frontend/admin.css:1371` to `body.dark-theme`.
    - Remove the duplicate `.code-copy-btn` rule block in `frontend/styles.css:13934-13953` that clobbers the frosted glass pill at `1681-1714`, and replace hardcoded `#ffffff` with `var(--on-accent)` / `var(--on-error)`.
  - **Category B (Token Layer, Contrast & Accessibility)**:
    - Fix `.update-refresh-btn` dark-mode contrast (`COL-1` in `frontend/styles.css:9807`) by using `background: var(--on-accent); color: var(--accent-fill)`.
    - Move the 7 `:root`-only tokens (`--accent`, `--shadow-sm`, `--shadow-md`, `--shadow-xl`, `--glass-light-shadow`, `--glass-dark-shadow`, `--backdrop-tint`) onto `body` in `frontend/styles.css` and mirror in Part 1 of `frontend/styles/tokens.css` (`TOK-1`, `TOK-2`).
    - Fix the shadowed phone `--header-height: 52px` (`TOK-3`) in `frontend/styles.css` and `frontend/styles/tokens.css` so `@media (width <=640px)` applies `52px` instead of being overridden by `@media (width <=1150px)`.
    - Add `outline: 2px solid transparent` to `.act-search input:focus-visible`, `.ai-input-form:focus-within`, and `.auth-form .floating-label-group input:focus` for `forced-colors: active` (`A11Y-3`).
    - Add `body.dark-theme` SVG data-URI overrides (`#34d399` valid, `#fb7185` invalid) for `.input-wrapper input:not(:placeholder-shown):valid` / `:invalid` in `frontend/styles.css`.
  - **Category C (Interactive UX & Micro-Interaction Polish)**:
    - Upgrade `selectField()` in `frontend/js/admin-ui.js` from a raw `<select class="admin-select">` to a bespoke `.admin-combo` Liquid Glass combobox (with `<select class="admin-select sr-only">` and two-way `change` event sync), and drop `"admin-select"` from `ALLOWED_JS_SELECT_CLASSES` in `scripts/check_ui_standards.py`.
    - Upgrade the Keyboard Shortcuts (`?`) modal in `frontend/index.html` and `frontend/styles.css`: add `type="button"` and `dropdown-panel-close` class to `#close-overlay-btn`, add `Ctrl K` / `⌘ K` and `Esc` rows to `.shortcut-list`, and style `.shortcut-key` as tactile monospace keycaps with `var(--glass-rim)`.
    - Guard `.btn:not(.btn-outline):hover` with `:not(:disabled):not([aria-disabled="true"])`, set `cursor: not-allowed` on `.auth-form button[type="submit"][aria-disabled="true"]`, add `:focus-visible` outline to `.auth-tab`, and raise `.nav-dropdown-item` and `.session-dropdown-menu .dropdown-item` `min-height` to `var(--min-touch-target)` under `@media (pointer: coarse)`.
    - Add `animation: slide-fade-in var(--motion-medium) var(--ease-enter)` to `.chat-dialog:not(.hidden)` (`MOT-3`).
  - **Static Quality Gate & Docs Synchronization**:
    - Extend `scripts/check_ui_standards.py` (and `tests/tooling/test_ui_standards.py`) to fail on undefined `var(--*)` references across `frontend/styles.css`, `frontend/auth-modal.css`, `frontend/admin.css`, and `frontend/hunter.css`, on `--glass-sheen` inside `box-shadow`, on `inset 0 0 0 1px var(--glass-rim)`, and on `[data-theme=` selectors in CSS.
    - Update `docs/design-system.md` so resolved audit entries (`COL-1`, `TOK-1`, `TOK-2`, `TOK-3`, `A11Y-3`, `MOT-3`) and token counts stay synchronized.
- **Out of Scope**:
  - Backend API routes, Pydantic schemas, or PostgreSQL/Alembic migrations.
  - Standalone predictor pages (`frontend/ucl.html`, `frontend/worldcup.html`).

## Decisions
- **Q1 (Scope)**: Execute the full 3-part scope in one coordinated COMPLEX delivery: (1) `.claude/rules/design-system.md` + mirror + `frontend-implementer.md`, (2) all Category A, B, and C live UI/UX fixes across SPA, Admin, and Hunter, and (3) extending `scripts/check_ui_standards.py` to enforce undefined-token and glass-recipe checks.
- **Q2 (Token Strategy)**: Use canonical token replacement in `admin.css` and `hunter.css` (`--wash-raise`, `--glass-dense`, `--accent-text`, `--accent-fill`, `--accent-mild`, `--accent-soft`, `--motion-fast`, `--ease-standard`, `--weight-regular`, `--leading-snug`, `--color-error`) rather than polluting `styles.css` with redundant alias tokens.
- **Q3 (Interactive UX & Token Polish)**: Include the `admin-ui.js` `selectField()` `.admin-combo` Liquid Glass combobox upgrade (and remove `"admin-select"` from `check_ui_standards.py`'s exemption list) alongside all Category B and Category C CSS/HTML improvements.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  1. `.claude/rules/design-system.md` (and `.claude/agents/frontend-implementer.md`) drifted from `frontend/styles.css` and `docs/DESIGN.md`, instructing agents to use non-existent CSS variables (`--bg-card`, `--surface-overlay`, `--border-soft`, `--space-4`, `--space-6`, `--control-error-border`), invalid `box-shadow: inset 0 0 0 1px var(--glass-rim)` syntax, and `backdrop-filter` on content cards and modal sheets (which violates `frontend/tests/liquid-glass.test.js` invariants `R5` and `R15`).
  2. Following those drifted rules left 10 undefined custom properties and 3 invalid `box-shadow: var(--elev-2), var(--glass-sheen)` declarations across `frontend/admin.css` and `frontend/hunter.css`, plus a `[data-theme="dark"]` selector where the app uses `body.dark-theme`, resulting in invisible hover/focus states on Hunter dropdown options and Admin calendar cells, unstyled countdown/resume borders, and broken glass rims.
  3. In the main SPA (`frontend/styles.css`, `frontend/auth-modal.css`, `frontend/index.html`, `frontend/js/admin-ui.js`), a duplicate `.code-copy-btn` block at the bottom of `styles.css` wipes out the frosted glass copy button in chat code blocks; `.update-refresh-btn` fails WCAG AA contrast in dark mode (`COL-1`); 7 tokens live on `:root` instead of `body` (`TOK-1`, `TOK-2`); phone `--header-height: 52px` is shadowed by a later tablet media query (`TOK-3`); three custom focus-ring controls lack `outline: 2px solid transparent` for `forced-colors: active` (`A11Y-3`); `admin-ui.js` `selectField()` still emits a native `<select>` instead of `.admin-combo`; and the Keyboard Shortcuts (`?`) modal and chat entrance lack the visual polish of the rest of the SPA.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks (React, Vue, etc.) or component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted, and CSP hashes in `frontend/index.html` must remain valid (`python3 scripts/check_csp_hashes.py`).
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings.
  - Rule Mirror Invariant (`scripts/check_agent_config.py`): `.claude/rules/design-system.md` and `.agents/rules/design-system.md` must remain byte-identical.
  - Token Mirror Invariant (`.claude/rules/design-system.md`): Part 1 of `frontend/styles/tokens.css` must mirror the live token declarations of `frontend/styles.css` in source order.
- **Explicit Non-Goals**:
  - Modifying any backend Python routes, services, or database migrations.
  - Modifying the standalone predictor pages (`frontend/ucl.html`, `frontend/worldcup.html`).
  - Adding alias CSS custom properties for non-canonical token names.

## 3. Impacted Layer Matrix & Quality Gates
Determine impacted layers and execute matching quality gates:

- [x] **Frontend**: `npm run lint` && `npm test` && `npm run build`
- [x] **Backend / Tooling Tests**: `ruff check server tests scripts` && `PYTHONPATH=. server/.venv/bin/pytest`
- [ ] **Database**: `PYTHONPATH=. alembic check` (Not impacted; no schema or model changes)
- [x] **Docs / Hashes / UI & Agent Standards**: `python3 scripts/check_agent_config.py` && `python3 scripts/check_ui_standards.py` && `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: Replacing duplicate CSS blocks and fixing token declarations keeps `dist/` well within the 200 KB total / 65 KB per-asset gzip budgets enforced by `scripts/tests/build.test.js`, and respects `R15` (zero `backdrop-filter` on repeating cards) so scroll compositor cost does not increase.
- **Admin Test Compatibility**: Existing tests (`frontend/tests/admin-visitors.test.js`, `frontend/tests/admin-users.test.js`) interact with `#visitors-Days` and `#users-Status` via `.value` and `dispatchEvent(new Event("change"))`. Upgrading `selectField()` in `frontend/js/admin-ui.js` preserves the `<select id="${id}" class="admin-select sr-only">` element inside `.admin-combo` and synchronizes its `.value` and `change` event bidirectionally with the `.admin-combo-trigger` and `.admin-combo-option` items.
- **Liquid Glass Contract Regressions**: Every CSS change in `styles.css`, `auth-modal.css`, `admin.css`, and `hunter.css` is verified against `frontend/tests/liquid-glass.test.js` (`R1`–`R15` and `A1`–`A8`) and the expanded `scripts/check_ui_standards.py`.

