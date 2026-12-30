# Technical Specification: Quant Frontend Redesign — Chartroom

**Date**: 2026-12-25
**Status**: Superseded by `.claude/specs/2026-12-30-quant-signal-box.md`
**Related Intent**: `.claude/intents/2026-12-25-quant-redesign.md`
**Target Audience**: Owner & Portfolio Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | **Chartroom `--q-*` Token System (Dark + Light, WCAG 2.2 AA)** — `apps/quant/src/styles/tokens.css` defines Dark default (`#0C1424` canvas, `#162033` surface, `#25344E` border, `#1D8CF8` cobalt signal / `#1570D6` AA fill, `#F8FAFC`/`#B6C4D6`/`#8E9EB2` text, `#22D38E` gain, `#FF5000` orange signal / `#C73B00` AA fill, `#F5C542` gold highlight) and Light companion (`#F2F5FA` canvas, `#FFFFFF` surface, `#0C1424` ink, `#0F62C9`/`#0B7A52`/`#C23B00`/`#825700`). Persists via `localStorage.quant_theme` + `[data-quant-theme]` + `quant-prepaint.js` + `<meta name="theme-color">`. | `theme.test.tsx`, `a11y.test.tsx` (`vitest-axe` 0 violations in dark & light), `shell.spec.ts` reload persistence. |
| R2 | **Self-Hosted Typography & Tabular Numerals** — `@fontsource-variable/space-grotesk`, `@fontsource-variable/ibm-plex-sans`, and `@fontsource-variable/jetbrains-mono` bundled locally; zero external origins; `.q-num` (`tabular-nums`) on every financial metric, ratio, date, and hash. | `check:boundaries`, `shell.spec.ts` `thirdPartyRequests === []`, `ui-primitives.test.tsx`. |
| R3 | **2-Tier Top Pipeline Masthead & 7-Destination IA** — Full-width utility bar + horizontal stage-grouped desktop nav (`Overview`, `Strategies`, `Backtests & Compare`, `Validation`, `Paper`, `Risk & Limits`, `Data & Alerts`) + persistent `+ New strategy` CTA; `< 1024 px` slide-over drawer; all 12 legacy routes live; `⌘K` Quick Jump reaches all routes, deployments, runs, and tickers. | `shell.test.tsx`, `shell.spec.ts` across 1440 / 1280 / 1024 / 768 / 375 px with zero horizontal overflow. |
| R4 | **Persistent Paper-Only & Never-Color-Alone** — Persistent `Paper trading only` indicator in shell and Login gate; zero live-trading controls; every delta, stage, verdict, severity, waypoint, and chart series combines color with a sign, icon, geometric shape, text label, or stroke dash pattern. | `shell.test.tsx`, `access-gate.test.tsx`, `ops-execution.test.tsx`, `ui-primitives.test.tsx`. |
| R5 | **Signature Element: 5-Point Waypoint Rail** — `WaypointRail` (`DEF · PRG · TST · CAP · RUN`) with distinct geometric shapes (`■` done, `◈` current/next, `▲` blocked, `○` pending) + plain-English `Next: …` directive on Overview pipeline cards, Strategies roster, and Launchpad header. | `ui-primitives.test.tsx`, `overview.test.tsx`, `deployment-workspace.test.tsx`. |
| R6 | **Overview: Pipeline & Desk Pulse** — 5 clickable KPI drill-downs, compact Kill Switch & System/Snapshot Health bar, 3-column Strategy Pipeline board (`Active on Paper`, `Shadow & Validated`, `Building in Research`) with Waypoint Rails, and Recent Risk Events feed. | `overview.test.tsx`, `desk-core.spec.ts`. |
| R7 | **Reordered New Strategy Wizard (`/new`)** — Steps `1. Strategy → 2. Universe → 3. Name & Parameters → 4. Review & Create` so suggested naming reflects the chosen universe; Step 4 includes a 4-stage Launchpad preview; redirects to `/deployments/:id?step=prereg`. | `new-deployment.test.tsx`, `desk-core.spec.ts`. |
| R8 | **Split Launchpad Dossier (`/deployments/:id`)** — Auto-resumes next incomplete stage when `?step=` omitted; clickable 5-stage Launchpad checklist (`Required` / `Required for Paper` / `Optional` tags, truthful status); plain-English "What this step means & what happens next" callout + forward CTA per step. | `deployment-workspace.test.tsx`, `desk-core.spec.ts`. |
| R9 | **Plain-English Contextual Blockers & Safe Return Paths** — Role-aware blocker panel grouping *On this strategy* vs. *Account-wide* items; safe `?returnTo=` breadcrumb on `/risk` and `/`; already-running latest version shows active status instead of `invalid_status`; Rejected-verdict override disclosure shown upfront. | `deployment-workspace.test.tsx`, `ops-execution.test.tsx`. |
| R10 | **Deployment Workspace Polling & Form Isolation Fixes** — `?step=research` polls unsettled backtest/sensitivity runs via `getValidationPollInterval`; saving Dollar Limits does not remount/wipe unsaved Risk Threshold edits; API payloads & Step-Up flows unchanged. | `deployment-workspace.test.tsx`. |
| R11 | **Paired Backtests & Compare + Validation Tearsheet** — View switch linking `/backtests` ↔ `/compare` preserving both URLs; Validation 5-tab tearsheet & all 8 lazy-loaded ECharts canvases rendered with Chartroom `--q-chart-*` dark/light tokens and `<details>` data tables. | `research-analytics.test.tsx`, `research-charts.spec.ts`. |
| R12 | **Paper Book, Risk & Limits, Paired Data & Alerts** — Chartroom visual & density redesign across `/paper`, `/risk` (with safe `?returnTo=` banner), and paired `/data` ↔ `/alerts` operational switch; comfortable/compact `DataTable` density toggle works cleanly. | `ops-execution.test.tsx`, `ops-execution.spec.ts`. |
| R13 | **Login & Stealth Access Gate** — Headerless 50/50 Chartroom split gate (`#0C1424` bridge showcase keeping `/quant/images/quant-hero-bg.jpg` + `Paper trading only` gold seal); identical neutral `"Quant is not available"` on `403`/`404`. | `access-gate.test.tsx`, `auth.spec.ts`. |
| R14 | **RBAC & Security Invariants (ADR-016, ADR-035, ADR-037, ADR-038)** — Research-only superusers see `Research access (ADR-037)` notice and zero trading controls/Step-Up modals; strict CSP pinned in `index.html`; zero unsafe HTML sinks; zero cross-product imports; zero external origins; `?returnTo=` restricted to internal `/deployments/` paths. | `check:boundaries`, `access-gate.test.tsx`, `overview.test.tsx`, `deployment-workspace.test.tsx`, `ops-execution.test.tsx`, `step-up.test.tsx`, `security-reviewer`. |
| R15 | **Bundle Budget Held Unchanged** — Initial gzipped JS `≤ 120 KiB`, initial gzipped CSS `≤ 25 KiB`, ECharts strictly lazy-loaded. | `npm --prefix apps/quant run build && npm --prefix apps/quant run check:budget`. |
| R16 | **48-Shot Playwright Visual Verification** — Screenshots of all 12 pages in `dark` and `light` themes at `375 px` and `1280 px` against built `dist/` with mocked APIs, zero console/CSP/3rd-party errors, zero horizontal overflow, presented to owner before marking PR ready. | Playwright visual capture script + walkthrough artifact. |
| R17 | **Rules & Docs Synchronized** — `.claude/rules/quant-frontend.md` Design System section updated for Chartroom (flagged for owner approval in PR); `check_docs.py --fix --show-tokens`, `check_agent_config.py`, `check_ui_standards.py`, and `format:check` pass. | CI doc/config/format gates + `frontend-reviewer`. |
| R18 | **Independent Verifier PASS & Draft PR** — `verifier` returns `Final status: PASS` on final tree; pushed to `claude/quant-redesign` and opened as draft PR listing modified tests and rules change. | `verifier` report + `gh pr create --draft`. |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA (`frontend/`) — None
  - [x] Quant Frontend (`apps/quant/`) — tokens, fonts, layout shell, UI primitives, chart palette, all 12 pages, unit & E2E tests
  - [ ] Backend API (`server/`) — None
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`) — None
  - [ ] Hunter worker / Quant worker — None
  - [ ] CI/CD & Deploy — None
  - [x] Docs & Agent config (`.claude/rules/quant-frontend.md`, `.claude/intents/`, `.claude/specs/`, `.claude/rules/navigation.md` via `check_docs.py --fix`)
- **Components**:
  - `apps/quant/src/styles/{tokens.css,global.css}`, `apps/quant/index.html`, `apps/quant/public/quant-prepaint.js`, `apps/quant/src/lib/theme.tsx`
  - `apps/quant/src/components/ui/{WaypointRail.tsx,ReturnToBanner.tsx,Badge.tsx,Button.tsx,Card.tsx,DataTable.tsx,Dialog.tsx,LifecycleStepper.tsx,Select.tsx,States.tsx,Switch.tsx,Tabs.tsx,Toast.tsx,Tooltip.tsx,index.ts}`
  - `apps/quant/src/components/charts/{echarts-core.ts,ChartCard.tsx}`
  - `apps/quant/src/layout/{nav.ts,AppShell.tsx,CommandPalette.tsx}`
  - `apps/quant/src/components/quant/{LimitsAndRiskPanels.tsx,PreregistrationView.tsx,ParamsFormFields.tsx,UniversePicker.tsx,B2DiagnosticsView.tsx}`
  - `apps/quant/src/pages/{LoginScreenView.tsx,OverviewPage.tsx,DeploymentsPage.tsx,NewDeploymentPage.tsx,DeploymentWorkspacePage.tsx,BacktestsPage.tsx,ComparePage.tsx,ValidationPage.tsx,PaperPage.tsx,RiskPage.tsx,DataPage.tsx,AlertsPage.tsx}`

---

## 2. API Contract & Schemas
None — all existing `/api/quant/*` and `/api/auth/*` endpoints, request/response schemas, query parameters, and Step-Up headers remain 100% unchanged.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract
- **Framework & Build**: React 19 + TypeScript + Vite 6 + Tailwind CSS v4 inside `apps/quant/` (`base: "/quant/"`, `assetsInlineLimit: 0`). Zero cross-product imports outside `apps/quant/`.
- **Theme & Token Contract**: `--q-*` tokens exclusively in `apps/quant/src/styles/tokens.css`; theme persisted under `localStorage.quant_theme` (`"dark"` default, `"light"` optional) and reflected on `<html data-quant-theme="dark|light">`; `quant-prepaint.js` sets `data-quant-theme` and `<meta name="theme-color">` (`#0C1424` / `#F2F5FA`) before first paint without inline scripts.
- **Navigation Shell**: 2-Tier Top Pipeline Masthead (`<header>` with Tier 1 utility/safety bar and Tier 2 horizontal `<nav aria-label="Quant navigation">`, plus `< 1024 px` slide-over `Drawer`).
- **Safe Return Navigation**: `ReturnToBanner` validates `?returnTo=` strictly against `/^\/deployments\/[A-Za-z0-9_-]+(?:\?step=(?:config|prereg|research|limits|lifecycle))?$/` before passing to React Router `navigate()` / `<Link>`, rejecting external URLs, protocol-relative URLs, or arbitrary paths.
- **DOM Sanitization**: Zero unsafe HTML sinks (`dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`); all server/user strings render as React text nodes or via ECharts `createElement` + `textContent` tooltip builder.
- **Accessibility**: WCAG 2.2 AA contrast (≥ 4.5:1 text, ≥ 3:1 UI/focus) in both themes, `:focus-visible` outlines surviving `forced-colors: active`, `prefers-reduced-motion: reduce`, accessible `<details>` data tables beneath all 8 ECharts charts, never color-only indicators, and tabular numerals `.q-num`.

---

## 5. Security & Rate Limiting Review
- [x] Strict CSP in `apps/quant/index.html` unchanged (`script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `object-src 'none'`, `form-action 'none'`).
- [x] Zero third-party asset origins (ADR-016); new fonts bundled via `@fontsource-variable/*`.
- [x] Zero unsafe HTML sinks (`check:boundaries` + ESLint `no-restricted-syntax`).
- [x] RBAC (ADR-037) and Step-Up isolation preserved; `?returnTo=` validated against strict internal allowlist.
- [x] `security-reviewer` scheduled before verification.

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R2 | `theme.test.tsx`, `a11y.test.tsx`, `ui-primitives.test.tsx`, `check:boundaries` | `npm --prefix apps/quant test && npm --prefix apps/quant run check:boundaries` |
| R3, R4 | `shell.test.tsx`, `shell.spec.ts` | `npm --prefix apps/quant test && npm --prefix apps/quant run test:e2e` |
| R5, R6 | `ui-primitives.test.tsx`, `overview.test.tsx`, `desk-core.spec.ts` | `npm --prefix apps/quant test && npm --prefix apps/quant run test:e2e` |
| R7 | `new-deployment.test.tsx`, `desk-core.spec.ts` | `npm --prefix apps/quant test && npm --prefix apps/quant run test:e2e` |
| R8, R9, R10 | `deployment-workspace.test.tsx`, `desk-core.spec.ts` | `npm --prefix apps/quant test && npm --prefix apps/quant run test:e2e` |
| R11 | `research-analytics.test.tsx`, `research-charts.spec.ts` | `npm --prefix apps/quant test && npm --prefix apps/quant run test:e2e` |
| R12 | `ops-execution.test.tsx`, `ops-execution.spec.ts` | `npm --prefix apps/quant test && npm --prefix apps/quant run test:e2e` |
| R13, R14 | `access-gate.test.tsx`, `step-up.test.tsx`, `auth.spec.ts`, `check:boundaries`, `security-reviewer` | `npm --prefix apps/quant test && npm --prefix apps/quant run check:boundaries && npm --prefix apps/quant run test:e2e` |
| R15 | `check:budget` | `npm --prefix apps/quant run build && npm --prefix apps/quant run check:budget` |
| R16 | Playwright 48-shot capture across 12 pages × 2 themes × 2 viewports | Playwright visual audit against built `dist/` |
| R17 | `format:check`, `check_docs.py`, `check_ui_standards.py`, `check_agent_config.py` | `npm run format:check && python3 scripts/check_docs.py --fix --show-tokens && python3 scripts/check_ui_standards.py && python3 scripts/check_agent_config.py` |
| R18 | `verifier` subagent + draft PR | `verifier` PASS + `gh pr create --draft` |

Layer gates (run once, after the last edit):

```bash
npm --prefix apps/quant run typecheck
npm --prefix apps/quant run lint
npm --prefix apps/quant test
npm --prefix apps/quant run build
npm --prefix apps/quant run check:budget
npm --prefix apps/quant run check:boundaries
npm --prefix apps/quant run test:e2e
npm run format:check
python3 scripts/check_docs.py --fix --show-tokens
python3 scripts/check_ui_standards.py
python3 scripts/check_agent_config.py
```

---

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.claude/intents/2026-12-25-quant-redesign.md`, `.claude/specs/2026-12-25-quant-redesign.md`, `apps/quant/package.json` | orchestrator | Setup, R2 |
| 2 | `apps/quant/src/styles/*`, `apps/quant/index.html`, `apps/quant/public/quant-prepaint.js`, `apps/quant/src/lib/theme.tsx`, `apps/quant/src/components/ui/*`, `apps/quant/src/components/charts/{echarts-core,ChartCard}.*` | orchestrator | R1, R2, R4, R5 |
| 3 | `apps/quant/src/layout/{nav,AppShell,CommandPalette}.*`, `apps/quant/src/pages/LoginScreenView.tsx` | orchestrator | R3, R4, R13 |
| 4 | `apps/quant/src/pages/{OverviewPage,DeploymentsPage,NewDeploymentPage,DeploymentWorkspacePage}.tsx`, `apps/quant/src/components/quant/{LimitsAndRiskPanels,PreregistrationView}.tsx` | orchestrator | R5, R6, R7, R8, R9, R10 |
| 5 | `apps/quant/src/pages/{BacktestsPage,ComparePage,ValidationPage,PaperPage,RiskPage,DataPage,AlertsPage}.tsx` | orchestrator | R11, R12 |
| 6 | `.claude/rules/quant-frontend.md`, updated unit & E2E tests, quality gates | orchestrator | R14, R15, R17 |
| 7 | 48-shot Playwright visual capture & walkthrough | orchestrator | R16 |
| 8 | `frontend-reviewer`, `security-reviewer`, `verifier` loop until PASS, push & draft PR | reviewers + `verifier` + orchestrator | R14, R18 |
