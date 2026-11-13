# Technical Specification: Multi-Surface UI/UX Intuitiveness & Ergonomics Pass

**Related Intent**: `.claude/intents/2026-11-12-uiux-intuitiveness-pass.md`
**Target Audience**: Visitor / Recruiter (Portfolio SPA & Dev Tools); Work Sample; Owner (Admin & Hunter consoles)
**Status**: Approved 2026-11-12

---

## Requirements & Acceptance Criteria

| ID | Observable outcome | Deterministic check |
| :--- | :--- | :--- |
| **R1** | *(Reverted)* Header Search Trigger & Declutter reverted back to `HEAD`; `#worldcup-link` and `#ucl-link` stay in `.header-actions` across `index.html`, `admin.html`, and `hunter.html`, and `#cmd-palette-btn` / `.nav-menu-extras` are removed. | `admin.test.js` & `hunter-gate.test.js` header parity passes; `theme-toggle.test.js` passes. |
| **R2** | *(Reverted)* Multi-word Palette Search & Expanded Content Index reverted back to `HEAD` (`terminal/palette.js`, `terminal/index.js`, `scripts/generate_resume.py`, `frontend/js/search-index.js`). | `palette-search.test.js`, `apps-experience.test.js`, and `npm run check:resume` pass against `HEAD` behavior. |
| **R3** | **Icon-Only Mobile Bottom Nav, Discovery Hint, Section Bridges & Home AI Icon CTA.** `styles.css` re-enables `--mobile-bottom-nav: 1`, `--mobile-bottom-nav-height: 56px` inside `@media (width <=1150px)`, and `.mobile-bottom-nav { display: flex; }`. `navigation.js` `initMobileBottomNav()` renders icon-only links (`<i aria-hidden="true">` with `aria-label` and `title`, omitting `.mobile-bottom-nav-label` description text below icons), shows a dismissible `.mobile-wayfinding-hint` on mobile (persisted via `try/catch` storage flag, never adding height to `#home`), and appends `.section-next-bridge` footers linking linearly across `#about`..`#activity` (`data-target="..."`). `#home` remains free of added vertical blocks, and `#home .home-socials a[href="#ai"]` renders as an icon-only `.home-social.nav-cta` link (no `home-social--labeled` class or `.home-social-label` text, keeping `aria-label="Ask my AI"` and `title="Ask my AI"`). | `uiux-flows.test.js` verifies icon-only `.mobile-bottom-nav a` (`aria-label`, `title`, empty text, zero `.mobile-bottom-nav-label`), icon-only `#home .home-socials a[href="#ai"]`, `.section-next-bridge` routing across `#about..#activity`, hint dismissal tolerance when storage throws; `liquid-glass.test.js` + CSS checks confirm mobile bottom nav tokens and zero added `#home` blocks. |
| **R4** | *(Reverted)* Interactive `#resume` Experience Toolbar, `.exp-toggle-all` label, `.exp-filter-trigger` pills, and `#about` `.skill-tag` palette jumps reverted back to `HEAD` (`experience-groups.js`, `<span class="skill-tag">`). | `apps-experience.test.js` passes `HEAD` behavior. |
| **R5** | *(Reverted)* `#about` Mobile Skills Carousel Prev/Next buttons, slide counter, and dot `role="tab"` roving tabindex (`A11Y-7`) reverted back to `HEAD` (`skills-carousel.js`, `index.html`). | `skills-carousel` stays at `HEAD` behavior (dot `A11Y-7` remains open in `docs/design-system.md`). |
| **R6** | **`#activity` Tab Explainer Onboarding.** `#act-panel-app` and `#act-panel-session` in `index.html` include concise single-line `.act-panel-intro` explainer text distinguishing aggregate site metrics from the live Browser → FastAPI → Kafka → PostgreSQL session trace. | `uiux-flows.test.js` verifies both `.act-panel-intro` elements exist cleanly under `#act-panel-app` and `#act-panel-session`. |
| **R7** | **AI Chat Widget vs `#ai` Parity & `A11Y-7` Menu Keys.** On empty thread, `.chat-widget` renders 3 compact curated starter prompt chips calling the widget submit flow; `.chat-header-actions` adds `#widget-expand-ai-btn` (`.fa-arrow-up-right-from-square`) to close the dialog and navigate to `#ai` on the active session. `#ai` topbar renders `#ai-topbar-status` kept in sync with `#chat-status` by `syncChatStatus()` in `chat.js`. `.session-dropdown-menu` (`role="menu"`) implements `ArrowDown`/`ArrowUp`/`Home`/`End`/`Escape` roving focus across `[role="menuitem"]` children (`A11Y-7`). Thumbs-up/down buttons update `aria-pressed` and announce a local confirmation (`"Feedback noted for this session."`). | `uiux-flows.test.js` tests widget starter chips, `#widget-expand-ai-btn` transition to `#ai`, `syncChatStatus()` updating `#ai-topbar-status`, `.session-dropdown-menu` keyboard nav, and thumbs `aria-pressed`. |
| **R8** | **Theme Customizer Preview Pill, Undo, Contrast Check & `A11Y-6`.** `index.html`, `admin.html`, and `hunter.html` mirror a compact `#theme-preview-badge` (`Previewing — click Apply to keep`, `hidden` when saved), a `#theme-customizer-undo` button (`.fa-rotate-left`), and `#color-contrast-status` inside `#theme-color-popover`. `theme-customizer.js` pushes states onto an in-session undo stack, shows live WCAG AA ratio (`>=4.5:1` vs `<4.5:1`) against active light/dark surfaces, and skips inline `body.style.setProperty('--accent-text', ...)` when `prefers-contrast: more` matches (`A11Y-6`). | `uiux-flows.test.js` + `theme-panel-cancel.test.js` / `theme-library-update.test.js` verify preview badge visibility, Undo restoration, AA contrast indicator math, and skipped `--accent-text` inline write under `prefers-contrast: more`. |
| **R9** | **Standalone Dev Tools Shortcuts Button, Motion, Tokens & Default Theme (`APP-2`, `APP-5`, `APP-7`).** `app-shortcuts.js` injects `#shortcuts-trigger-btn` (`? Shortcuts`, `>=44px` hit target) before `#theme-toggle-btn` in `.header-actions` and opens `#shortcuts-sheet` returning focus on close. `theme-prepaint.js` checks `(prefers-color-scheme: dark)` so no-preference resolves to `"light"` (`APP-7`). `app-shared.css` (shared across all 5 standalone apps) and `cron.css` add `@media (prefers-reduced-motion: reduce)` parity (`APP-2`). `cron.css` and `json.css` resolve undefined token references (`APP-5`). | `uiux-flows.test.js` verifies `#shortcuts-trigger-btn` opens/closes sheet across Dev Tool header structure and `theme-prepaint.js` defaults no-preference to `"light"`; CSS checks confirm `prefers-reduced-motion` presence and zero broken token fallbacks. |
| **R10** | **Staff Consoles Clarity & Hunter Quick-Filters.** `admin.html` and `hunter.html` update `.nav-menu-subtitle` to `"Staff navigation"`. Hunter's `#hunter-kpi-bar` converts the 3 `.hunter-kpi-tile` cards into `<button type="button">` quick-filters (`active`, `attention`, `interviews`) toggling `group:progress`, `attention`, and `group:employer` filters in `hunter-pipeline.js` with synced `aria-pressed`. `.hunter-board-tools` includes a subtle `j / k` keyboard navigation hint. | `hunter-gate.test.js` & `uiux-flows.test.js` test Hunter KPI click toggling board filters + `aria-pressed` + `Clear filters` sync; `admin.test.js` passes updated header/subtitle contract. |
| **R11** | **Security, CSP & UI Standards Parity.** Zero inline `<script>` edits (`check_csp_hashes.py` passes with identical script hashes); zero unstyled `<select>` or undefined custom properties (`check_ui_standards.py` passes); `DOMPurify` / safe `textContent` construction for all dynamic DOM output; `frontend-reviewer` & `security-reviewer` clear all Critical/High issues. | `python3 scripts/check_csp_hashes.py`, `python3 scripts/check_ui_standards.py`, `security-reviewer` & `frontend-reviewer` audits. |
| **R12** | **Documentation & Full Gate Verification.** `docs/FRONTEND.md`, `docs/design-system.md` (marking `APP-2`, `APP-5`, `APP-7`, `A11Y-6` fixed and `A11Y-7` partly fixed for `.session-dropdown-menu`), `docs/JAVASCRIPT.md`, `docs/TESTING.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, and `README.md` match the implementation; `python3 scripts/check_docs.py --fix --show-tokens` exits 0; `npm run lint` and `npm test` (including `esbuild` bundle size gate) exit 0; `verifier` returns `Final status: PASS`. | `npm run lint`, `npm test`, `npm run check:resume`, `python3 scripts/check_csp_hashes.py`, `python3 scripts/check_docs.py --fix --show-tokens`, `verifier`. |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] **Portfolio SPA**: `frontend/index.html` (`#activity` `.act-panel-intro`, `.section-next-bridge`, Phase 3 `#widget-expand-ai-btn`/`#ai-topbar-status`/customizer controls), `frontend/styles.css` (mobile bottom nav, wayfinding hint, section bridge, `.act-panel-intro`, Phase 3 styles), `frontend/js/navigation.js` (icon-only `.mobile-bottom-nav`, `.mobile-wayfinding-hint`, `.section-next-bridge`, Promise return on `navigateToSection`), `frontend/js/chat.js`, `frontend/js/theme-customizer.js`, `frontend/js/theme-bootstrap.js`. *(`terminal/palette.js`, `terminal/index.js`, `experience-groups.js`, `skills-carousel.js`, `search-index.js`, and `scripts/generate_resume.py` were reverted back to `HEAD`.)*
  - [x] **Dev Tools**: `frontend/js/app-shared/app-shortcuts.js`, `frontend/js/app-shared/theme-prepaint.js`, `frontend/app-shared.css`, `frontend/app-chrome.css`, `frontend/crypto.css`, `frontend/json.css`, `frontend/diff.css`, `frontend/cron.css`.
  - [x] **Staff Consoles**: `frontend/admin.html`, `frontend/hunter.html`, `frontend/hunter.css`, `frontend/js/hunter/hunter-pipeline.js`.
  - [x] **Tests & Docs**: `frontend/tests/admin.test.js`, `frontend/tests/hunter-home.test.js`, `frontend/tests/uiux-flows.test.js`, `scripts/build.mjs` (`BUDGETS_KIB`), `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, `docs/FRONTEND.md`, `docs/design-system.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md`, `README.md`.
  - [ ] **Backend / Database / CI**: None.

### Fixed Interfaces (Parallel steps code against these contracts)
```js
// app-shortcuts.js
// Injects #shortcuts-trigger-btn inside .header-actions before #theme-toggle-btn (if .header-actions exists)

// hunter-filters.js -> hunter-pipeline.js
// Metric key -> filter patch:
//   "active"     => toggle { status: "group:progress", attention: false }
//   "attention"  => toggle { attention: true, status: "" }
//   "interviews" => toggle { status: "group:employer", attention: false }
```

## 2. API Contract & Schemas
None. Zero endpoints added or modified.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- **Module Structure**: Pure vanilla ES modules (`ADR-001`), zero third-party origins (`ADR-016`), zero inline `<script>` edits or `on*` handlers.
- **DOM Sanitization**: Any dynamic markup uses `document.createElement` + `textContent`; no raw user/API string interpolation into `innerHTML`.
- **Styling & Tokens**:
  - `.mobile-bottom-nav` retains Liquid Glass Tier C (`var(--glass-sheen), var(--glass-fill)` + `var(--glass-filter)`) and renders icon-only links (`aria-label` + `title`, zero `.mobile-bottom-nav-label` spans).
  - All interactive controls meet `min-width` / `min-height: var(--min-touch-target)` (`44px`, `48px` on `<=640px`), except `.header-actions` icon buttons pinned to `var(--header-action-size)` (`44px`).
  - Dev Tool `?` keycap button uses typography `?` rather than an external/unbundled icon class.
  - Hunter `.hunter-kpi-tile` buttons preserve existing compact horizontal/mobile flex layout, add focus-visible ring tokens, and show pressed fill + border contrast when active (`aria-pressed="true"`).

## 5. Security & Rate Limiting Review
- [x] Rate limits: n/a (zero backend edits; local thumbs confirmation triggers no backend request).
- [x] Secrets/XSS: Dynamic strings written via `textContent`; no new `localStorage` sensitive keys (only benign boolean `rj-mobile-hint-seen` for first-visit tip dismissal under `try/catch`).
- [x] CSP hashes: Zero inline `<script>` changes in `frontend/index.html`; verified by `python3 scripts/check_csp_hashes.py`.
- `security-reviewer` runs after Phase 4 before verification.

## 6. Verification & Test Plan

| R-ID | Proven by |
| :--- | :--- |
| R1, R2, R4, R5 (reverted) | `frontend/tests/palette-search.test.js` + `apps-experience.test.js` + `theme-toggle.test.js` + `npm run check:resume` |
| R3, R6 | `frontend/tests/uiux-flows.test.js` + `liquid-glass.test.js` |
| R7, R8 | `frontend/tests/uiux-flows.test.js` + `theme-panel-cancel.test.js` + `theme-library-update.test.js` + `theme-color-meta.test.js` |
| R9 | `frontend/tests/uiux-flows.test.js` + `npm run lint` + `apps-experience.test.js` |
| R10 | `frontend/tests/uiux-flows.test.js` + `admin.test.js` + `hunter-gate.test.js` + `hunter-home.test.js` |
| R11 | `python3 scripts/check_csp_hashes.py` + `python3 scripts/check_ui_standards.py` + `security-reviewer` + `frontend-reviewer` |
| R12 | `npm run lint` + `npm test` + `python3 scripts/check_docs.py --fix --show-tokens` + `verifier` (`Final status: PASS`) |

```bash
python3 scripts/generate_resume.py
npm run check:resume
npm run lint
npm test
python3 scripts/check_ui_standards.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

## Delivery Plan

| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| **1–2 (Phase 1 — Reverted R1–R2, kept R3)** | orchestrator | Revert `scripts/generate_resume.py`, `frontend/js/search-index.js`, `frontend/js/terminal/palette.js`, `frontend/js/terminal/index.js`, `frontend/tests/palette-search.test.js`; update `frontend/js/navigation.js` + `frontend/styles.css` + `frontend/tests/uiux-flows.test.js` for icon-only `.mobile-bottom-nav` while keeping `.mobile-wayfinding-hint` & `.section-next-bridge` | R1–R2 revert, R3 |
| **3 (Phase 2 — Reverted R4–R5, kept R6)** | orchestrator | Revert `frontend/js/experience-groups.js`, `frontend/js/skills-carousel.js`, `frontend/tests/apps-experience.test.js`, `#about`/`#resume` Phase 2 HTML/CSS; keep `#activity` `.act-panel-intro` | R4–R5 revert, R6 |
| **4 (Phase 3 — AI Chat & Theme Customizer)** | kept intact | `frontend/index.html` (`#widget-expand-ai-btn`, `#ai-topbar-status`, customizer preview/undo/contrast hooks), `frontend/js/chat.js`, `frontend/js/theme-customizer.js`, `frontend/js/theme-bootstrap.js`, `frontend/styles.css`, `frontend/tests/uiux-flows.test.js` | R7, R8 |
| **5 (Phase 4 — Dev Tools & Staff Consoles)** | kept intact (`.header-actions` restored) | `frontend/js/app-shared/app-shortcuts.js`, `frontend/js/app-shared/theme-prepaint.js`, `frontend/app-shared.css`, `frontend/app-chrome.css`, `frontend/crypto.css`, `frontend/json.css`, `frontend/diff.css`, `frontend/cron.css`, `frontend/admin.html`, `frontend/hunter.html`, `frontend/hunter.css`, `frontend/js/hunter/hunter-pipeline.js`, `frontend/tests/admin.test.js`, `frontend/tests/hunter-home.test.js`, `frontend/tests/uiux-flows.test.js` | R8 (admin/hunter HTML sync), R9, R10 |
| **6 (Docs & Final Gates)** | orchestrator | `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, `docs/FRONTEND.md`, `docs/design-system.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md`, `README.md`, `scripts/build.mjs`, then run all gates + `check_docs.py --fix --show-tokens` | R11, R12 |
| **7 (Verification)** | `verifier` | Independent gate & diff verification until `Final status: PASS` | R11, R12 |

