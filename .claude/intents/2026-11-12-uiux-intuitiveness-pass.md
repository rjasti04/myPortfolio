# Intent: Multi-Surface UI/UX Intuitiveness & Ergonomics Pass

**Status**: Approved by the owner (2026-11-12) after structured design review and plan approval.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  Across `rjWebApp`'s three interactive surfaces — the **Portfolio SPA** (`frontend/index.html`), the **Standalone Dev Tools** (`/cron`, `/crypto`, `/json`, `/diff`, `/arcade`), and the **Staff Consoles** (`/admin`, `/hunter`) — several high-value capabilities are either invisible without guessing keyboard shortcuts, visually unlabeled, or harder to traverse cleanly:
  1. **Mobile & Section Wayfinding**: Mobile bottom nav (`--mobile-bottom-nav`) was turned off, and content sections ended without a bridge to the next section. *(Reverted from this pass per follow-up: header `#cmd-palette-btn` / drawer extras, multi-word palette tokenization, and expanded `search-index.js`.)*
  2. **`#activity` Onboarding Clarity**: `#activity` tabs (`#act-panel-app`, `#act-panel-session`) lacked quick onboarding context. *(Reverted from this pass per follow-up: `.exp-toggle-all` label, interactive skill pills, and `#about` mobile carousel buttons / `role="tab"` roving tabindex.)*
  3. **AI & Theme Customizer Feedback**: Floating chat widget lacks starter prompts, an expand-to-`#ai` action, and `#ai` parity for live status and menu arrow-key nav (`A11Y-7`); the theme customizer gives no unsaved preview badge, one-step undo, or hex AA contrast feedback and overrides `prefers-contrast: more` (`A11Y-6`).
  4. **Dev Tools & Staff Ergonomics**: Dev Tools implement a `?` shortcut sheet with no visible `?` trigger, `theme-prepaint.js` defaults to dark while the SPA defaults to light (`APP-7`), four Dev Tool stylesheets omit `prefers-reduced-motion` (`APP-2`), and `cron.css`/`json.css` reference undefined tokens (`APP-5`). Staff drawers still say `"Explore portfolio sections"`, and Hunter's 3 KPI tiles are read-only instead of acting as board quick-filters.

## Goal
Make discovery, cross-section flow, interactive exploration, accessibility, and multi-surface consistency feel effortless across the Portfolio SPA, Standalone Dev Tools, and Staff Consoles using pure frontend ES modules, semantic markup, CSS design tokens, and comprehensive automated tests.

## Scope
**In scope**:
- **Phase 1 (Kept subset)**: Mobile bottom nav restoration (icon-only links with `aria-label` and `title`, omitting labels below icons), subtle first-visit mobile wayfinding hint, and `.section-next-bridge` footers on scrolled sections (`#about`..`#activity`, leaving `#home` untouched). *(Header `#cmd-palette-btn`, `.nav-menu-extras`, `palette.js` tokenization, and expanded `search-index.js` reverted.)*
- **Phase 2 (Kept subset)**: `#activity` tab `.act-panel-intro` explainer subtitles. *(`.exp-toggle-all` label, interactive skill filters, and `#about` carousel buttons/`A11Y-7` reverted.)*
- **Phase 3**: `.chat-widget` starter chips + `#widget-expand-ai-btn`, `#ai-topbar-status`, `.session-dropdown-menu` arrow keys (`A11Y-7`), local thumbs feedback confirmation; Theme Customizer unsaved preview badge + Undo button + live WCAG AA hex contrast indicator + `A11Y-6` fix.
- **Phase 4**: Auto-injected `?` Shortcuts button in Dev Tools `.header-actions` via `app-shortcuts.js`, `theme-prepaint.js` `"light"` fallback (`APP-7`), reduced-motion rules (`APP-2`), `cron.css`/`json.css` token fixes (`APP-5`); Staff drawer subtitle (`"Staff navigation"`), header test parity updates, Hunter interactive KPI quick-filter buttons, and subtle `j`/`k` keyboard hint.

**Explicit Non-Goals** (see §2): Backend changes, database migrations, inline script edits, and predictor pages (`/ucl`, `/worldcup`).

## Decisions
1. **Surface scope**: Cover Portfolio SPA + Standalone Dev Tools + Staff consoles together rather than isolating a single surface (rejected SPA-only / staff-only sub-scopes for holistic UX coherence).
2. **Header layout**: Keep existing `.header-actions` (`#worldcup-link`, `#ucl-link`, `#theme-toggle`, `#nav-auth-container`) intact on `index.html`, `admin.html`, and `hunter.html` (reverted Phase 1 header search trigger & drawer extras relocation).
3. **Mobile & section wayfinding**: Restore `--mobile-bottom-nav` as icon-only links (`aria-label`/`title`, no text labels underneath) + `.mobile-wayfinding-hint` + `.section-next-bridge` while keeping `#home` zero vertical slack (updated per follow-up to remove bottom-bar icon descriptions).
4. **Content flow**: Keep `#activity` `.act-panel-intro` explainer subtitles (reverted Phase 2 `#resume` tag filtering/toggle text and `#about` carousel controls/tab roving index).
5. **AI Chat & Customizer**: Keep preview-then-Apply safety in Theme Customizer with a visible unsaved-preview pill, Undo, AA check, and `A11Y-6` fix alongside widget parity (`#ai` expand + starter chips + `A11Y-7`), rejecting instant auto-save without Apply confirmation.
6. **Dev Tools**: Add visible `?` header trigger via `app-shortcuts.js`, fix `APP-2`, `APP-5`, `APP-7`, deferring larger structural CSS refactors (`APP-3`/`APP-4` cross-file deduplication) to avoid risky regressions outside scope.
7. **Staff Consoles**: Fix staff nav subtitle (`"Staff navigation"`), keep header test parity synced consciously across `index.html`/`admin.html`/`hunter.html`, convert Hunter KPI tiles to quick-filter buttons, and add `j`/`k` board hint.
8. **Zero Backend Boundary**: 100% frontend + generators + tests + docs across 4 sequential phases; chat thumbs feedback stays local (rejected widening `server/schemas/event.py` `EventTypeName` for a pure UX pass).

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks (React, Vue, etc.) or component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets remain local/self-hosted. Icons reuse committed classes in `frontend/fonts.css` (`fa-magnifying-glass`, `fa-rotate-left`, `fa-arrow-up-right-from-square`, `fa-chevron-left`, `fa-chevron-right`, `fa-futbol`, `fa-trophy`) or plain text (`?`).
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings.
  - CSP Hash Preservation: Zero modifications to inline `<script>` elements in `frontend/index.html`; `frontend/index.html` must never be reformatted via `npm run format` (`.prettierignore`).
  - Design System Compliance: Adherence to Liquid Glass Tiers A/B/C, `--min-touch-target` (`>=44px`), `prefers-contrast` / `prefers-reduced-motion`, and zero undefined CSS custom properties (`scripts/check_ui_standards.py`).
- **Explicit Non-Goals**:
  - No modifications to `server/` routes, schemas, or `server/alembic/` migrations.
  - No modifications to `/ucl` (`ucl.html`) or `/worldcup` (`worldcup.html`), which stay standalone per `AGENTS.md`.
  - No added vertical elements on `#home` (`768x900` zero-scroll invariant).

## 3. Impacted Layer Matrix & Quality Gates
Determine impacted layers and execute matching quality gates:

- [x] **Frontend**: `npm run lint` && `npm test` && `python3 scripts/check_ui_standards.py`
- [x] **Generator**: `python3 scripts/generate_resume.py` && `npm run check:resume`
- [ ] **Backend**: Not impacted
- [ ] **Database**: Not impacted
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: Re-enabling `.mobile-bottom-nav` and adding UI polish JS/CSS must stay comfortably under `scripts/tests/build.test.js` size ceilings and keep CLS 0 / zero runtime layout thrash; mitigate by keeping helpers minimal, reusing existing tokens/animations, and verifying `npm test` (which builds `dist/` and asserts bundle size budgets).
- **API Cost / Rate Limits**: None; zero new API calls or un-allowlisted telemetry events.
- **Security / Authentication**: Any dynamic HTML strings rendered in search results, tooltips, or chat starter chips must use `textContent` / safe DOM builders or `DOMPurify.sanitize()`; `security-reviewer` will audit user-facing DOM updates before verification.
- **Header Parity Regressions**: `frontend/tests/admin.test.js` and `frontend/tests/hunter-gate.test.js` assert header structure equality across `index.html`, `admin.html`, and `hunter.html`; mitigate by coordinating all three headers together and explicitly updating shared assertions for the `index`-only `#cmd-palette-btn` and staff subtitle.

