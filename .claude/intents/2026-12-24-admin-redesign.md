# Intent: Admin React Visual Redesign ("Broadcast Control / Signal Desk")

**Date**: 2026-12-24
**Status**: Superseded by `.claude/intents/2026-12-29-admin-instrument.md`
**Companion spec**: `.claude/specs/2026-12-24-admin-redesign.md`

## 1. Problem & Persona Context

- **Persona**: the Owner, and superusers granted owner analytics, client error report, or visitor IP activity (ADR-037); second, visitors and recruiters reviewing the codebase as a work sample (ADR-001).
- **Problem**: `apps/admin/` was built under `.claude/specs/2026-12-24-admin-react.md` §5 as a deliberately plain "operator console" — system UI fonts, flat hairline borders, zero shadows, no motion, and a double-row top bar. Next to `apps/hunter/` (park-signage visual concept, dark green rail, two self-hosted variable typefaces, trail blazes) and `apps/quant/` (dark institutional trading desk), Admin looks unfinished: flat panels and KPI tiles, dull charts, cramped header, hard-to-scan tables, and crowded 375 px phone layouts.

## 2. Goal

Give `apps/admin/` a visual design concept of its own — **Broadcast Control / Signal Desk** — as considered as Hunter's while keeping every feature, tab, ADR-037 permission rule, label, session contract, and API call unchanged. Verify the rendered UI across every tab, both themes, and phone (`375 px`) / desktop (`1280 px`) viewports with a repeatable Playwright `test:visual` script.

## 3. Scope

- **In**:
  - New Broadcast Control / Signal Desk design tokens (`src/styles/tokens.css`) and base styles (`src/styles/app.css`) in light and dark themes (WCAG 2.2 AA).
  - Self-hosted latin-subset `.woff2` font pair (**IBM Plex Sans** 400/500/600/700 + **IBM Plex Mono** 400/500) under `apps/admin/src/assets/fonts/`.
  - Redesigned app shell (`Shell.tsx`, `window.tsx`, `Gate.tsx`, `notices.tsx`): dark matte instrument left rail (`≥1024 px`), slim top utility bar, and mobile top bar + fixed bottom navigation bar + `"More"` dialog (`<1024 px`).
  - Redesigned UI primitives (`src/ui/*`) and tab presentations (`src/tabs/*`): raised panels, telemetry-bezel KPI tiles with live heartbeat dot and pill deltas, recessed DOM charts with dashed reference lines and hover crosshairs, scannable tables, and severity-striped Log/Inbox streams.
  - Budget update in `apps/admin/scripts/check-budget.mjs` (CSS `32 → 40 KiB`, new `FONTS` ceiling `160 KiB`, JS stays `360 KiB`).
  - Permanent `npm --prefix apps/admin run test:visual` Playwright screenshot & visual-invariant script (`apps/admin/scripts/visual-capture.mjs`).
  - Targeted updates to the 3 tests asserting the removed "no font" or mobile-dropdown markup, plus `apps/admin/README.md` and `docs/TESTING.md`.
- **Out**:
  - Changing any feature, tab route, permission rule, API path, session key, or label wording.
  - Touching `frontend/`, `server/`, `shared/`, `apps/hunter/`, `apps/quant/`, `apps/portfolio/`, or `deploy.yml`.
  - Adding chart libraries, canvas charts, third-party asset origins, or new npm runtime dependencies.

## 4. Constraints

- **ADR-016**: Zero third-party asset origins; fonts and icons are self-hosted (`font-src 'self'`, `style-src 'self'`, zero `<style>` elements).
- **ADR-039 & `.claude/rules/apps-migration.md`**: `apps/admin/` imports only its own files, `shared/`, and npm packages; `shared/` stays UI-free.
- **DOM-drawn charts**: `Columns`, `Bars`, and `Split` stay pure DOM with text/assistive equivalents.
- **Explicit budgets**: JS first-load stays ≤ 360 KiB; CSS raised explicitly to 40 KiB; fonts tracked explicitly at ≤ 160 KiB; per-tab ≤ 40 KiB.
- **Motion**: Purposeful only, disabled under `prefers-reduced-motion: reduce`.
- **Tests**: Existing tests stay passing; change only the 3 assertions tied to replaced font/mobile-menu markup and list each explicitly.

## 5. Decisions

| Decision | Rejected alternative | Why |
| :--- | :--- | :--- |
| **Broadcast Control / Signal Desk** (warm stone / matte charcoal, dark rail, Signal Teal accent, IBM Plex Sans + Mono) | Editorial Broadsheet serif; Graphite SaaS cobalt | Distinct from Portfolio's warm editorial, Hunter's forest-green park signage, and Quant's navy/cyan desk while suiting high-clarity telemetry and dense tables |
| Dark instrument left rail (`≥1024 px`) + bottom nav & `"More"` dialog (`<1024 px`) | Double-row top bar; horizontal pill scroll bar | Eliminates header crowding, gives all 6 tabs breathing room on desktop, and provides thumb-friendly navigation at 375 px |
| Vendor latin-subset `.woff2` files in `apps/admin/src/assets/fonts/` | Installing `@fontsource/*` npm packages; system fonts only | Matches owner's preference for subsetted `.woff2` under `apps/admin/`, avoids lockfile churn, keeps font bytes minimal, and gives unmistakable instrument typography |
| Permanent `test:visual` script outputting to untracked `test-results/visual/` with automated layout/overflow/font/axe checks | Committed golden PNG baselines; one-off script | Gives repeatable 24-view visual checks without bloating Git history with binary PNG churn |

## 6. Impacted Layer Matrix & Quality Gates

| Layer | Impact | Gates |
| :--- | :--- | :--- |
| `apps/admin/` | Styles, fonts, shell, UI primitives, tab styling, budget, 3 tests, `test:visual`, README | `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e`, `test:visual` |
| Backend contract tests | Unchanged; re-verified to guarantee zero label/API drift | `PYTHONPATH=. pytest tests/backend/unit/test_admin_app_labels_contract.py tests/backend/integration/test_frontend_api_contract.py` |
| Repo formatting, UI standards & docs | `docs/TESTING.md`, `.claude/` specs | `npm run format:check`, `check_ui_standards.py`, `check_docs.py --fix --show-tokens`, `check_agent_config.py` |
| `frontend/`, `server/`, `shared/`, `deploy.yml` | None | Empty diff |
