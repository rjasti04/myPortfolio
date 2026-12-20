# Intent: Complete Quant Application UI/UX Redesign and Product Separation

**Date**: 2026-12-19
**Status**: Approved
**Companion spec**: `.claude/specs/2026-12-19-quant-ui-redesign.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter — not exposed; Quant remains non-indexed (`noindex, nofollow`), excluded from `sitemap.xml`, and hidden behind `QUANT_ENABLED` + `Permission.QUANT`
  - [x] 2. Portfolio as a Work Sample — secondary: demonstrates disciplined multi-product separation, strict TypeScript contracts, and institutional UI architecture alongside a pure vanilla portfolio SPA
  - [x] 3. Owner — primary: personal quantitative research and paper-trading desk (plus ADR-037 research-only superusers)
- **Problem Statement**:
  The existing Quant UI (`frontend/quant.html`, `frontend/quant.css`, 14 modules in `frontend/js/quant/`) was layered directly on top of the portfolio's admin stylesheets (`styles.css`, `admin.css`), Liquid Glass design tokens, header chrome (including World Cup/UCL links and portfolio theme customizer), and imperative DOM helpers. This causes four concrete problems:
  1. **Product coupling**: Quant inherits portfolio branding and tokens rather than owning an institutional quantitative design system.
  2. **Imperative DOM complexity**: `wizard.js` (1,431 lines) duplicates limits, risk, pre-registration, backtest, holdout, and launch flows already present in `deployments.js`.
  3. **Buried backend intelligence**: 60+ B2 institutional diagnostics (`BacktestOut.diagnostics`) are dumped into a collapsed `<details>` JSON block, `GET /quant/risk-events` is never called, post-creation editing (`PATCH /deployments/{id}`, `PUT .../limits`, `PUT .../risk`) is absent from the deployment detail view, and static non-interactive SVGs (`charts.js`) lack zoom, crosshair inspection, or multi-run comparison.
  4. **Auth dependency on portfolio**: `quant.html` has no sign-in form of its own, redirecting signed-out users back to `/`.

## 2. Goal
Deliver a standalone, institutional-grade quantitative research and paper-trading frontend for Quant in top-level `quant/` (React 19, TypeScript, Vite 6, Tailwind CSS v4, Radix UI, TanStack Query/Router/Table, tree-shaken Apache ECharts), completely separated from `frontend/` in design tokens, components, build, tests, and agent rules, while keeping the Portfolio SPA, Admin, Hunter, Dev Tools, Predictors, and the entire FastAPI + Python Quant Worker backend unchanged.

## 3. Scope
- **In scope**:
  - **PR 1 (Foundation, Governance & Shell)**: ADR-038 amending ADR-001/ADR-035, mirrored `.claude/rules/quant-frontend.md` & `.agents/rules/quant-frontend.md`, lockfile/egress guard extensions, isolated `quant/` React + TypeScript + Vite project (`base: '/quant/'`), dark-default + independent light-mode `--q-*` Institutional Modern design system, owned Radix + TanStack Table UI primitives, typed API client matching `server/schemas/quant.py`, native Password + 2FA login sharing `localStorage` SSO tokens, Step-Up modal, AppShell (collapsible sidebar, persistent topbar Job Tracker, `Cmd+K` Command Palette, ADR-037 Research-Access banner), Vitest + RTL + `vitest-axe` + boundary/budget + Playwright E2E CI job (`quant-frontend-check`). Legacy `frontend/quant.html` remains live until PR 4.
  - **PR 2 (Desk & Lifecycle Core)**: Overview (Kill Switch, KPIs, Heartbeat/Snapshot, Deployments, Recent Risk Events), Deployments table + Deployment Workspace with guided Lifecycle Rail and in-place editing (`PATCH /deployments/{id}`, `PUT .../limits`, `PUT .../risk`), and modular 4-step Creation Wizard (`Template -> Params -> Universe -> Create`).
  - **PR 3 (Research, Validation & Analytics)**: Backtests queue & runs table, 5-tab Validation & Analytics Tearsheet (interactive tree-shaken ECharts Equity/Frictionless NAV, Underwater Drawdown, 2D Sensitivity Heatmaps, Tornado Bars, Rolling 36m Sharpe, Monthly/Annual Returns Grid, structured 60+ B2 Diagnostics, Holdout, Pre-Registration), and Multi-Run Strategy Comparison.
  - **PR 4 (Execution, Ops, Cutover & Cleanup)**: Paper Trading (Account Equity, Positions, Netted Exposure, Orders, Fills, Deployment NAV), Risk & Limits (Account Limits, 25-row C2 Portfolio Matrix, Budgets, 200-row Risk Events ledger), Data & Instrument Explorer, Alerts inbox, 1-line `frontend/sw.js` `/quant` bypass, `deploy.yml` atomic `dist/quant/` staging, deletion of legacy `frontend/quant.*` and `frontend/tests/quant-*.js`, script/doc sync (`docs/QUANT_DESIGN.md`, `docs/QUANT_FRONTEND.md`, `docs/QUANT.md`, `README.md`, `AGENTS.md`).
- **Explicit Non-Goals**:
  - Redesigning or modifying Portfolio (`/`), Admin (`/admin`), Hunter (`/hunter`), Dev Tools, or Predictors UI/styles (beyond the approved 1-line `frontend/sw.js` `/quant` bypass and PR 4 legacy Quant removal).
  - Public marketing/landing page for Quant (ADR-035 stealth posture stays in force).
  - Live trading or any changes to backend strategy calculations, risk rules, database schema, or Alembic migrations.
  - Inventing UI for unsupported backend capabilities (OHLCV bar explorer, corporate actions, job-history list, server logs, reconciliation ledger, slippage, trade journal, user preferences, deployment version history).
  - Immediate subdomain migration (`quant.rjasti.com`) or repository split (architecture stays 1-config-line ready for either later).

## 4. Constraints
- **Standing decisions**:
  - **ADR-001 (Amended by ADR-038)**: Pure vanilla ES modules remain strictly enforced for `frontend/` (Portfolio SPA, Admin, Hunter, Dev Tools); `quant/` is carved out as an independent React + TypeScript + Vite product frontend.
  - **ADR-016 (In force for `quant/`)**: Zero third-party asset origins. Fonts (`@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`) and icons (`lucide-react`) are bundled locally; strict CSP (`script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `object-src 'none'`, `form-action 'none'`); zero inline scripts.
  - **ADR-014**: No database or Alembic changes.
  - **ADR-023 / ADR-030**: Not applicable (Quant makes no Bedrock calls).
  - **ADR-035 (Amended by ADR-038) & ADR-037**: Preserve `QUANT_ENABLED` 404-when-off gate, `noindex, nofollow`, `Permission.QUANT` research-only superuser mode (no trading controls drawn), Admin-only trading/limit/kill-switch/ack/step-up controls, immutable pre-registration, one-time holdout, and paper-only framing.
  - **ADR-008**: Runtime API base resolution from `window.location.hostname` (no build-time API URL bake-in).
- **Other constraints**:
  - Initial Quant JS shell `<= 120 KiB` gzipped; CSS `<= 25 KiB` gzipped; ECharts isolated in a lazy async chunk.
  - Zero cross-product imports or CSS token leakage between `frontend/` and `quant/`.
  - Preserve existing Claude Code and Antigravity agentic framework (byte-identical `.claude/rules/` <-> `.agents/rules/` mirror, `scripts/check_agent_config.py`, hooks, and verifier gate).

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| React 19 + TypeScript + Vite 6 in top-level `quant/` | Keep vanilla ES modules in `frontend/js/quant/` | Complex stateful 4-step wizard, JSON-Schema forms, 25-row matrix validation, and 60+ typed B2 diagnostics justify a typed component architecture without touching `frontend/` (ADR-038 amending ADR-001/ADR-035) |
| Serve built `quant/dist/` at `https://rjasti.com/quant/` via `dist/quant/` | Immediate `https://quant.rjasti.com` subdomain | Zero DNS/TLS/CORS/Apache-vhost churn, zero Portfolio/Admin/Hunter link edits, preserves `localStorage` SSO, stays 1-line `base: '/'` ready for future subdomain split |
| Private workspace + branded Sign-In gate (`noindex`) | Public Quant marketing landing page | Preserves ADR-035 stealth posture; nobody can self-register for Quant |
| Dark-default Institutional Modern palette + independent Quant Light toggle (`[data-quant-theme]`) | Dark-only or reusing Portfolio `body.dark-theme` | Gives owner daytime flexibility while enforcing strict visual/token separation from Portfolio |
| 4-step Creation Wizard -> Deployment Workspace with guided Lifecycle Rail | Keep 10-step linear wizard duplicating Deployments detail | Eliminates `wizard.js` duplication, makes draft resumption automatic, and unlocks in-place editing (`PATCH`/`PUT`) |
| Tree-shaken Apache ECharts (Canvas, lazy chunk) | TradingView Lightweight Charts + second heatmap library | One themeable CSP-safe engine covers equity/drawdown curves, 2D sensitivity heatmaps, tornado bars, rolling Sharpe, and monthly grids |
| Native Password + 2FA login sharing `rj_access_token`/`rj_refresh_token` | Redirect to `/` or duplicate full password-reset/2FA-setup UI | Seamless SSO with Portfolio/Admin/Hunter while making Quant self-sufficient for daily sign-in |
| 4 incremental PRs (cutover in PR 4) | Big-bang single PR or migrating inside `frontend/` first | Keeps legacy `/quant.html` intact in production until cutover and keeps every PR reviewable with green CI |
| Vitest + RTL + `vitest-axe` + Playwright E2E in CI | Unit tests only without CI browser E2E | Proves real CSP compliance, Canvas chart rendering, dark/light theme, and responsive viewports on every PR |

## 6. Assumptions
None — all 11 architectural, UX, and testing decisions were explicitly confirmed with the owner via `/plan` and `/grill-me`.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **Quant Frontend** (`quant/`): `npm --prefix quant run typecheck && npm --prefix quant run lint && npm --prefix quant test && npm --prefix quant run build && npm --prefix quant run check:budget && npm --prefix quant run check:boundaries && npm --prefix quant run test:e2e`
- [x] **Frontend SPA** (`frontend/` — untouched in PRs 1–3; `sw.js` 1-line bypass + legacy Quant cleanup in PR 4): `npm run lint && npm test`
- [ ] **Backend API** (`server/`): no backend changes (regression gate `ruff check server tests && PYTHONPATH=. pytest tests/backend/quant` still run)
- [ ] **Database** (`server/models/`, `server/alembic/`): None
- [ ] **Hunter worker / extension**: None
- [x] **CI/CD** (`.github/workflows/ci.yml` in PR 1; `.github/workflows/deploy.yml` in PR 4): orchestrator-owned
- [x] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`, `scripts/check_agent_config.py`): `python3 scripts/check_agent_config.py && PYTHONPATH=. pytest tests/tooling/`
- [x] **Docs / Hashes** (`docs/`, `README.md`): `python3 scripts/check_csp_hashes.py && python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: React + ECharts is heavier than vanilla JS. Mitigated by lazy-loading ECharts in a separate async chunk, route-level code splitting, and enforcing `<= 120 KiB` gzipped initial JS shell / `<= 25 KiB` gzipped CSS via `quant/scripts/check-budget.mjs`. Portfolio critical path is 0 bytes impacted.
- **API Cost / Rate Limits**: Zero Bedrock impact. Live ticker autocomplete in the wizard and Command Palette is debounced (>= 250ms) and respects `GET /quant/tickers/search`'s 1-hour private cache header.
- **Security / Authentication**: Sharing `localStorage` tokens keeps Web Locks refresh deduplication (`rj-auth-refresh`) consistent with `frontend/js/auth.js` so concurrent tabs never corrupt refresh token rotation. Strict CSP, zero HTML sinks (`dangerouslySetInnerHTML`/`innerHTML` banned statically), Step-Up TOTP modal, and ADR-037 RBAC checks are verified by automated tests and `security-reviewer`.
- **Data / Rollback**: Zero schema changes. Legacy `frontend/quant.html` remains live through PRs 1–3; PR 4 deploys `dist/quant/` through the existing SHA-256-verified EC2 snapshot/rollback pipeline in `deploy.yml`.
