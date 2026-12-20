# Technical Specification: Complete Quant Application UI/UX Redesign and Product Separation

**Date**: 2026-12-19
**Status**: Implemented (PRs 1–4 complete)
**Related Intent**: `.claude/intents/2026-12-19-quant-ui-redesign.md`
**Target Audience**: Owner (primary), Work Sample (secondary), ADR-037 Quant Research Superusers

---

## Requirements & Acceptance Criteria

### PR 1 — Governance, `quant/` Foundation, Design System, Auth, Shell & CI

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | ADR-038 amends ADR-001 and ADR-035 to authorize React + TypeScript + Vite exclusively for `quant/` while keeping `frontend/` vanilla ES modules | `docs/ADR.md` contains `## ADR-038:` and status table row `038`; `python3 scripts/check_docs.py` exits 0 |
| R2 | Path-scoped Quant rules live in `.claude/rules/quant-frontend.md` with byte-identical mirror in `.agents/rules/quant-frontend.md` and pass repo agent validation | `python3 scripts/check_agent_config.py` exits 0 |
| R3 | Lockfile and ADR-016 egress hooks cover `quant/package-lock.json`, `quant/index.html`, and `quant/src/**/*.{ts,tsx,css}` | `PYTHONPATH=. server/.venv/bin/pytest tests/tooling/` passes including Quant hook test cases |
| R4 | `quant/` builds cleanly as a standalone React 19 + TypeScript (strict) + Vite 6 + Tailwind v4 app (`base: '/quant/'`) with self-hosted fonts (`@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`), zero inline `<script>` tags, strict CSP, `noindex, nofollow`, and `public/.htaccess` SPA fallback | `npm --prefix quant run typecheck && npm --prefix quant run lint && npm --prefix quant run build` exits 0; `quant/dist/index.html` has strict CSP and no inline `<script>` |
| R5 | Product separation boundary holds statically and at build time: zero imports between `quant/` and `frontend/`, zero portfolio tokens (`--glass-sheen`, `--card-bg`, `.admin-`, `.hunter-`) in `quant/`, zero third-party asset origins (ADR-016), and zero unsafe DOM sinks (`dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval`) | `npm --prefix quant run check:boundaries` exits 0 |
| R6 | Bundle size budget holds: initial JS shell `<= 120 KiB` gzipped, CSS `<= 25 KiB` gzipped, ECharts excluded from initial entry chunk | `npm --prefix quant run check:budget` exits 0 |
| R7 | Dark-default Institutional Modern (`--q-*`) design system with independent Light Mode toggle (`[data-quant-theme="dark"\|"light"]`, `localStorage.quant_theme`, prepaint script preventing FOUC) and zero coupling to Portfolio `body.dark-theme` | Vitest `theme.test.tsx` + Playwright `e2e/shell.spec.ts` assert theme toggle persistence and `data-quant-theme` attribute |
| R8 | Reusable accessible UI primitives (Button, Badge, Card, MetricCard, DataTable with sort/filter/search/column visibility/density/CSV export, Dialog, ConfirmDialog, Drawer, Tabs, Select, Tooltip, Toast, Switch, Empty/Loading/Error states, ReadinessList, LifecycleStepper) pass WCAG 2.2 AA (`vitest-axe`) in both dark and light modes | Vitest `ui-primitives.test.tsx` + `a11y.test.tsx` pass with zero axe violations |
| R9 | Typed API client mirrors `server/schemas/quant.py`, resolves API base at runtime (ADR-008), handles `localStorage` SSO tokens (`rj_access_token`/`rj_refresh_token`) with Web Locks refresh deduplication, cross-tab `storage` logout sync, and maps every refusal/readiness/ticker code to a human sentence (never raw JSON) | Vitest `api-client.test.ts` + `auth.test.ts` pass |
| R10 | Native Quant Login + 2FA (TOTP/recovery code) flow works end-to-end; `401` renders sign-in, `403`/`404` (`QUANT_ENABLED=false`) renders neutral "Quant is not available" screen without leaking details; Admin vs. ADR-037 Research Superuser context (`isResearchOnly`) is enforced and visibly badged | Vitest `access-gate.test.tsx` + Playwright `e2e/auth.spec.ts` pass |
| R11 | Step-Up re-authentication modal (`POST /quant/step-up`) prompts for password + 6-digit TOTP on `403 step_up_required` for admins, retries once on grant, clears inputs on close/cancel, and never opens for research-only superusers | Vitest `step-up.test.tsx` passes |
| R12 | AppShell renders collapsible sidebar, mobile drawer, persistent `PAPER TRADING ONLY` badge, Kill Switch status pill, Worker Heartbeat indicator, global persistent topbar Job Tracker, `Cmd+K` Command Palette (routes, deployments, runs, ticker lookup), Account menu (permission-aware Admin/Hunter/Portfolio links + Sign Out), and ADR-037 Research-Access banner | Vitest `shell.test.tsx` + Playwright `e2e/shell.spec.ts` pass (desktop `1440px`, laptop `1280px`, tablet `768px`, mobile `390px`) with zero console/CSP errors and zero third-party network requests |
| R13 | CI runs `quant-frontend-check` in `.github/workflows/ci.yml` (typecheck, lint, Vitest, build, budget, boundaries, cached Playwright Chromium E2E) while existing `frontend-check`, `agent-config-check`, and legacy `frontend/quant.html` stay 100% green and untouched | `npm run lint && npm test && python3 scripts/check_csp_hashes.py && python3 scripts/check_ui_standards.py && python3 scripts/check_docs.py && python3 scripts/check_agent_config.py` all exit 0 |

### PR 2 — Desk Core (Planned)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R14 | Overview screen renders Kill Switch (confirm engage / step-up release / read-only in research mode), Status/Heartbeat/Snapshot strip, 5 KPI tiles, Deployment cards, and Recent Risk Events | PR 2 Vitest + Playwright E2E |
| R15 | Deployments table + Deployment Workspace render guided Lifecycle Rail, Readiness blockers, in-place Configuration editing (`PATCH /deployments/{id}`), Limits & Risk editing (`PUT .../limits`, `.../risk`), Pre-registration (`PUT .../preregistration`), Holdout, and Lifecycle actions | PR 2 Vitest + Playwright E2E |
| R16 | Modular 4-step Creation Wizard (`Template -> Params -> Universe -> Review & Create`) drives parameters dynamically from `params_schema`, validates custom tickers via `/tickers/search` & `/tickers/validate`, creates draft via `POST /deployments`, and redirects to `/deployments/:id` | PR 2 Vitest + Playwright E2E |

### PR 3 — Research, Charts & Analytics (Planned)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R17 | Tree-shaken ECharts suite (lazy async chunk) renders Equity/Frictionless NAV, Underwater Drawdown, 2D Sensitivity Heatmaps (cell labels + threshold outlines), Tornado Bars, Rolling 36m Sharpe, and Monthly/Annual Returns Grid with theme reactivity, PNG export, and `<details>` data-table fallbacks | PR 3 Vitest + Playwright E2E + `check:budget` |
| R18 | Backtests screen queues Single / Walk-Forward / Combined runs into the persistent Job Tracker and lists runs history | PR 3 Vitest + Playwright E2E |
| R19 | 5-tab Validation & Analytics Tearsheet promotes all 60+ B2 diagnostics out of JSON dumps into structured cards/tables/charts, polls pending sensitivity grids, and runs one-time holdouts | PR 3 Vitest + Playwright E2E |
| R20 | Compare Runs screen overlays normalized equity curves and diffs metrics/B2 diagnostics across 2–4 selected runs | PR 3 Vitest + Playwright E2E |

### PR 4 — Execution, Ops, Cutover & Cleanup (Planned)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R21 | Paper Trading screen renders Account Equity/Drawdown, Allocations by Deployment, Netted Exposure by Ticker, Orders, Fills, and Per-Deployment NAV | PR 4 Vitest + Playwright E2E |
| R22 | Risk & Limits screen renders Account Dollar Limits, 25-row C2 Portfolio Matrix (directional & soft/hard client validation + step-up), Risk Budgets, and full 200-row Risk Events ledger (`GET /quant/risk-events`) | PR 4 Vitest + Playwright E2E |
| R23 | Data & Instruments screen renders Latest Snapshot + Issues, Worker Heartbeat, Recent 20 Snapshots, and standalone Instrument Reference Explorer (`GET /quant/tickers/search`) | PR 4 Vitest + Playwright E2E |
| R24 | Alerts screen filters Open/All P1–P3 alerts, renders details as inert text, and supports Admin Acknowledge with note updating live badge count | PR 4 Vitest + Playwright E2E |
| R25 | Cutover & separation complete: `frontend/sw.js` bypasses `/quant` and `/quant/*`; legacy `frontend/quant.*` and `frontend/tests/quant-*.js` removed; `scripts/build.mjs`, `scripts/tests/build.test.js`, `scripts/check_ui_standards.py`, `scripts/check_docs.py`, and `.github/workflows/deploy.yml` updated; `docs/QUANT_DESIGN.md` & `docs/QUANT_FRONTEND.md` added and all repo docs synced | Full root + Quant + backend CI gates pass; `verifier` returns `Final status: PASS` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers (PR 1)**:
  - [x] Quant Frontend (`quant/` — new isolated React 19 + TypeScript + Vite 6 + Tailwind v4 app)
  - [ ] Frontend SPA (`frontend/` — **untouched in PR 1**; `sw.js` 1-line bypass + legacy cleanup deferred to PR 4)
  - [ ] Backend API (`server/` — **unchanged**)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/` — **unchanged**)
  - [x] CI/CD (`.github/workflows/ci.yml` — new `quant-frontend-check` job)
  - [x] Docs (`docs/ADR.md`, `AGENTS.md`, `docs/README.md`)
  - [x] Agent config (`.claude/rules/quant-frontend.md`, `.agents/rules/quant-frontend.md`, `.claude/hooks/`, `.agents/hooks/`, `scripts/check_agent_config.py`, `tests/tooling/`)
- **Components (PR 1)**:
  - `quant/src/styles/`: `--q-*` dark/light semantic tokens and Tailwind v4 `@theme` mapping.
  - `quant/src/api/`: Strict TypeScript models matching `server/schemas/quant.py`, ADR-008 API base resolver, Web-Lock JWT refresh client, error/readiness/ticker message catalog, TanStack Query client, and global `JobTrackerProvider`.
  - `quant/src/auth/`: `AuthProvider` (manages `/auth/me`, `/quant/overview` probe, `isResearchOnly`, cross-tab `storage` logout sync, and `StepUpProvider`).
  - `quant/src/components/ui/`: Owned Radix UI + TanStack Table primitives.
  - `quant/src/layout/`: `AppShell`, `Sidebar`, `TopBar`, `CommandPalette`, `AccountMenu`, `JobTrackerPopover`.
  - `quant/src/pages/`: `LoginPage`, `AccessGate`, and routed workspace shell placeholders for PR 2–PR 4 views (keeping PR 1 testable end-to-end while legacy `/quant.html` stays live in production).

---

## 2. API Contract & Schemas
- **No backend API routes or schemas are added or modified.**
- Consumed existing endpoints (all in `server/routes/auth_routes.py` and `server/routes/quant_routes.py`):
  - `POST /api/auth/login`, `POST /api/auth/2fa/verify`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET /api/auth/me`
  - All 30 routes under `/api/quant/*` (guard tier: `quant_enabled` 404-when-off → `require_permission(Permission.QUANT)`, plus route-level `require_admin` and `require_step_up` on trading/limit/kill-switch/ack controls).

---

## 3. Database Schema & Migration Plan
None — zero model or schema changes.

---

## 4. Frontend Implementation & DOM Contract (Quant — ADR-038)
- **Module Structure**: TypeScript ES modules under `quant/src/` with strict compiler flags (`strict: true`, `noUncheckedIndexedAccess: true`), completely isolated from `frontend/`.
- **State Management**: TanStack Query v5 for server state and visibility-aware background polling (`refetchIntervalInBackground: false`); React Context for Auth, Theme (`quant_theme`), Step-Up modal queue, Density (`quant_density`), and global Job Tracker; React Router v7 URL state (`basename="/quant"`).
- **DOM Sanitization**: React JSX text interpolation only. Zero `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval` (statically verified by `quant/scripts/check-boundaries.mjs` and dynamically tested with hostile XSS payloads).
- **Styling**: Tailwind CSS v4 compiled to a static stylesheet + `--q-*` CSS custom properties in `quant/src/styles/tokens.css`. Dark default + `[data-quant-theme="light"]`. Zero runtime `<style>` injection.
- **Accessibility**: WCAG 2.2 AA verified with `vitest-axe` in both dark and light modes, Radix focus traps and keyboard patterns, visible focus rings surviving `forced-colors: active`, `prefers-reduced-motion`, tabular numerals, and non-color-only financial indicators.

---

## 5. Security & Rate Limiting Review
- [x] No backend rate limits weakened; debounced ticker search (`>= 250ms`) respects server `Cache-Control: private, max-age=3600`.
- [x] No secrets logged, hardcoded, or stored beyond existing `rj_access_token` / `rj_refresh_token` SSO contract; Step-Up password/TOTP fields are cleared on close/cancel.
- [x] Strict CSP in `quant/index.html` with zero inline scripts (`script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `object-src 'none'`, `form-action 'none'`); dev-only loopback origins injected only during `vite serve` and absent from `quant/dist/index.html`.
- [x] `security-reviewer` dispatched before final PR 1 verification (auth/token refresh, Step-Up modal, strict CSP, XSS/inert DOM, ADR-016 egress, ADR-037 RBAC).

---

## 6. Verification Map (PR 1)

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | ADR-038 & doc counts | `python3 scripts/check_docs.py` |
| R2 | Mirrored Quant rule & agent config | `python3 scripts/check_agent_config.py` |
| R3 | Quant lockfile & egress hook tests | `PYTHONPATH=. server/.venv/bin/pytest tests/tooling/` |
| R4 | Quant TS, ESLint, Vite production build | `npm --prefix quant run typecheck && npm --prefix quant run lint && npm --prefix quant run build` |
| R5 | Product separation, CSP, XSS sink & ADR-016 egress static check | `npm --prefix quant run check:boundaries` |
| R6 | Gzipped bundle budget check | `npm --prefix quant run check:budget` |
| R7 | Dark/light theme toggle & persistence | `npm --prefix quant test -- src/test/theme.test.tsx` |
| R8 | UI primitives & WCAG 2.2 AA (`vitest-axe`) | `npm --prefix quant test -- src/test/ui-primitives.test.tsx src/test/a11y.test.tsx` |
| R9 | Typed API client, error mapping & Web-Lock JWT refresh | `npm --prefix quant test -- src/test/api-client.test.ts src/test/auth.test.ts` |
| R10 | Native Login + 2FA, 403/404 gate & ADR-037 RBAC | `npm --prefix quant test -- src/test/access-gate.test.tsx` |
| R11 | Step-Up modal grant/cancel/retry & research-mode suppression | `npm --prefix quant test -- src/test/step-up.test.tsx` |
| R12 | AppShell, Job Tracker, Command Palette & responsive Playwright E2E | `npm --prefix quant test -- src/test/shell.test.tsx && npm --prefix quant run test:e2e` |
| R13 | Unchanged Portfolio/Hunter gates & backend Quant regression | `npm run lint && npm test && python3 scripts/check_csp_hashes.py && python3 scripts/check_ui_standards.py && server/.venv/bin/ruff check server tests && PYTHONPATH=. server/.venv/bin/pytest tests/backend/quant` |

---

## 7. Delivery Plan (PR 1 Steps)

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.claude/intents/2026-12-19-quant-ui-redesign.md`, `.claude/specs/2026-12-19-quant-ui-redesign.md`, `docs/ADR.md`, `.claude/rules/quant-frontend.md`, `.agents/rules/quant-frontend.md`, `.gitignore`, `.prettierignore`, `AGENTS.md` | orchestrator | R1, R2 |
| 2 | `quant/package.json`, `quant/package-lock.json`, `quant/tsconfig.json`, `quant/vite.config.ts`, `quant/eslint.config.js`, `quant/vitest.config.ts`, `quant/playwright.config.ts`, `quant/index.html`, `quant/public/quant-prepaint.js`, `quant/public/.htaccess`, `quant/scripts/check-budget.mjs`, `quant/scripts/check-boundaries.mjs` | orchestrator | R4, R5, R6 |
| 3 | `quant/src/styles/tokens.css`, `quant/src/styles/global.css`, `quant/src/lib/*`, `quant/src/components/ui/*` | orchestrator | R7, R8 |
| 4 | `quant/src/api/*`, `quant/src/auth/*`, `quant/src/layout/*`, `quant/src/pages/*`, `quant/src/App.tsx`, `quant/src/main.tsx` | orchestrator | R9, R10, R11, R12 |
| 5 | `quant/src/test/*`, `quant/e2e/*` | orchestrator | R7–R12 |
| 6 | `.github/workflows/ci.yml`, `scripts/check_agent_config.py`, `.claude/hooks/protect-lockfiles.py`, `.claude/hooks/protect-spa-egress.sh`, `.claude/hooks/protect-bash-writes.py`, `.agents/hooks/pre_tool_guard.py`, `tests/tooling/*` | orchestrator | R2, R3, R13 |
| 7 | `docs/ADR.md` / `docs/` count sync & `README.md` sync | `docs-implementer` / `readme-implementer` | R1, R13 |
| 8 | Security audit & independent verification (`Final status: PASS`) | `security-reviewer`, `verifier` | R1–R13 |
