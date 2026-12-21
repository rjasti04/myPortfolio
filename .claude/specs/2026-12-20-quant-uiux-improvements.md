# Technical Specification: Quant Application UI/UX & Intuitiveness Overhaul

**Date**: 2026-12-20
**Status**: Approved
**Related Intent**: `.claude/intents/2026-12-20-quant-uiux-improvements.md`
**Target Audience**: Owner (primary), Work Sample (secondary), ADR-037 Quant Research Superusers

---

## Requirements & Acceptance Criteria
Each R-ID is one observable outcome with a deterministic check.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | Unauthenticated / gate screen (`LoginPage.tsx` / `GateFrame`) renders a headerless (`no <header>`) full-viewport 50–50 split layout (`lg:grid-cols-2`, stacked responsively below `lg`): left 50% dark institutional showcase with self-hosted first-party quantitative/trading background imagery (`quant/public/`), centered `Q · QUANT` emblem, tagline, `Paper trading only` badge, and footer; right 50% clean surface housing Password / 2FA sign-in (and loading/unavailable/error gate states), subtle decorative finance/chart corner artwork (`aria-hidden`), floating corner theme toggle, and zero third-party asset requests (ADR-016) | Vitest `access-gate.test.tsx` + `a11y.test.tsx` + Playwright `e2e/auth.spec.ts` assert zero `<header>` on gate screen, split-pane landmarks/imagery loaded strictly from `'self'`, theme toggle, zero axe violations, and zero third-party requests |
| R2 | Authenticated `AppShell` renders a full-width sticky top `<header>` (`h-14`) above both the sidebar and `<main>`, keeping the `Q · Quant / Research Desk` brand block fixed in the header so it never collapses, opens, or shifts when the sidebar changes state; open alert counts remain visible in the shell even when the sidebar is collapsed | Vitest `shell.test.tsx` + Playwright `e2e/shell.spec.ts` assert header brand visibility across all sidebar modes and viewports |
| R3 | Desktop sidebar (`lg+`) sits below the top header and provides a bottom-left `Sidebar control` button opening a Radix `DropdownMenu.RadioGroup` with three modes persisted in `localStorage.quant_sidebar_mode`: `Expanded` (in-flow `w-60`), `Collapsed` (icon rail `w-14` with explicit `aria-label`, right-side tooltips, and alert badge indicator), and `Expand on hover` (default: reserves `w-14` rail footprint without reflowing `<main>`, expanding to an overlaid `w-60` panel on pointer hover, keyboard focus-within, or open control menu) | Vitest `shell.test.tsx` + `a11y.test.tsx` + Playwright `e2e/shell.spec.ts` verify all 3 modes, overlay non-reflow, `quant_sidebar_mode` reload persistence, and zero axe violations |
| R4 | `DataTable` right-aligns and applies `.q-num` tabular numerals for both `meta.align === "end"` and `meta.align === "right"` (fixing all 16 numeric columns in `PaperPage` and `DataPage`), and distinguishes an active zero-match search filter from an empty dataset by rendering a filter-empty message with a 1-click `Clear search` button; undefined `--q-bg-hover` classes in `RiskPage` and `AlertsPage` are replaced with valid `--q-bg-subtle` tokens | Vitest `ui-primitives.test.tsx` + `ops-execution.test.tsx` assert `.q-num text-right` on numeric cells, filter-clear behavior, and zero `--q-bg-hover` occurrences in `quant/src/` |
| R5 | `PreregistrationView` defaults to valid B2 keys (`return_risk.sharpe` and `drawdown.max_dd`, replacing invalid `return_risk.max_drawdown`) and provides a searchable multi-select B2 metric chip picker (with human labels + dotted keys) instead of requiring memorized raw newline keys | Vitest `deployment-workspace.test.tsx` asserts default `drawdown.max_dd`, chip search/add/remove, and payload submission |
| R6 | `VerdictBadge` and summary views honor backend `verdict_state` (`"judged" \| "pending" \| "not_judged" \| "none"`) and `verdict_note` (including `sensitivity_status === "failed"`), so untested `Draft` deployments display `No backtest` rather than `Pending`, and unjudged/failed-grid runs display `Not judged` with their note | Vitest `overview.test.tsx` + `deployment-workspace.test.tsx` + `research-analytics.test.tsx` assert distinct rendering for `none`, `pending`, `not_judged`, and `judged` |
| R7 | `CommandPalette` (`⌘K`) supports full keyboard list navigation (`ArrowDown`, `ArrowUp`, `Home`/`End` or wrap-around, and `Enter` to navigate to the highlighted route, deployment, run, or ticker) with visible active-row styling | Vitest `shell.test.tsx` + Playwright `e2e/shell.spec.ts` assert typing a query + `ArrowDown`/`Enter` navigates without mouse clicks |
| R8 | `JobTracker` routes completed holdout jobs to their deployment research view (`/deployments/:id?step=research`) or parent `backtest_run_id` (never `/validation/:holdoutRunId`), closes the topbar Jobs popover on report navigation, fires a toast when a tracked job settles (`succeeded` or `failed`), invalidates singular detail queries (`deployment(id)`, `backtest(id)`), and hydrates active worker jobs from `overview.heartbeat.running` across reloads | Vitest `shell.test.tsx` + `deployment-workspace.test.tsx` assert holdout link target, popover close, completion toast, and `heartbeat.running` display |
| R9 | `DeploymentWorkspacePage` orders the guided Lifecycle Rail as `1. Configuration → 2. Pre-Registration → 3. Backtest & Holdout → 4. Limits & Risk → 5. Lifecycle & Activation` (routing newly created deployments in `NewDeploymentPage` to `?step=prereg`), makes every `ReadinessList` blocker an actionable button/link jumping to the resolving step or route, warns before discarding unsaved form edits on step change, formats `latest_backtest` metrics via `HEADLINE_METRICS`, displays inline job progress while a deployment job is active, and hides position-liquidation buttons on `draft` deployments | Vitest `new-deployment.test.tsx` + `deployment-workspace.test.tsx` + Playwright `e2e/desk-core.spec.ts` verify rail order, `?step=prereg` redirect, clickable readiness blockers, formatted metrics, and draft stop-control scoping |
| R10 | `NewDeploymentPage` & `LifecycleStepper` disable unreached future wizard steps (no false `cursor-pointer` buttons), confirm `"Start over"` when form state is dirty, offer starter template/preset pairings and auto-suggested deployment names, provide per-section `"Edit"` links on Step 4 Review, and preview duplicate configurations via `POST /quant/deployments/preview` (`config_hash` & `duplicates` notice in Wizard Review and `ConfigEditorPanel`) | Vitest `new-deployment.test.tsx` + `deployment-workspace.test.tsx` assert disabled pending steps, dirty reset confirm, auto-suggested name, and `/deployments/preview` duplicate banner |
| R11 | `UniversePicker` checks preset universes as well as custom lists via `POST /quant/universe/check`, offers `"Check at the broker"` (`POST /quant/tickers/broker-check` tracked in `JobTracker`, handling `429 broker_check_rate_limited`) when `alpaca_unchecked` warnings exist, offers `"Use this preset without refused tickers"` (`kind: "derived"`) when `derivable` is returned, and renders `universe_provenance` on derived versions | Vitest `new-deployment.test.tsx` + `deployment-workspace.test.tsx` verify preset check, broker-check job queueing, derived-preset selection, and provenance rendering |
| R12 | `DeploymentWorkspacePage` supports activating a `rejected` version by prompting admins for a 20–500 character `override_reason` (`ActivateIn`) before `withStepUp` when `activation_override_required` is true (never shown to `isResearchOnly` superusers, ADR-037), displays `activation_reason` on activated deployments, and surfaces `family_holdout` and `source_holdout` notices on both `DeploymentWorkspacePage` and `ValidationPage` | Vitest `deployment-workspace.test.tsx` + `research-analytics.test.tsx` verify `override_reason` validation + Step-Up payload, RBAC suppression, and family/source holdout banners |
| R13 | `ValidationPage` includes a direct `"Deployment workspace"` navigation link to `/deployments/:deploymentId`, syncs active tearsheet tab with `?tab=`, shows gate pass/fail summary counts and a `"Failed only"` filter (with percentage formatting for drawdown/share gates), surfaces `data_quality` flags and `snapshot.warnings` beside the verdict, and compares committed `preregistration.metrics` against achieved backtest and holdout values in Tab 5 | Vitest `research-analytics.test.tsx` + Playwright `e2e/research-charts.spec.ts` assert workspace link, `?tab=` sync, gate filter, `data_quality` notice, and pre-reg metric comparison table |
| R14 | `BacktestsPage` badges/disables un-preregistered `draft` deployments with a direct `"Pre-register →"` link, enforces the 2–10 selection cap on `combined` mode, and renders a contextual compare selection bar near the run table (including a 1-selected hint); `ComparePage` applies `higherIsBetter` directional indicators (non-color-only signs/arrows + positive/negative tones) on deltas vs. Run #1, links run headers to `/validation/:id`, and provides a quick `"Same deployment"` filter | Vitest `research-analytics.test.tsx` asserts `BacktestsPage` draft guard/compare hint and `ComparePage` `higherIsBetter` delta indicators + tearsheet links |
| R15 | `<TooltipProvider>` is mounted inside lazy `AppShell` (keeping initial JS `<= 120 KiB` gzipped) to provide accessible glossary tooltips on quantitative metrics/badges (`DSR`, `PSR`, `PBO`, `MinTRL`, `CDaR`, `Ulcer`, `Lo Sharpe`, `NW t-stat`, `Hindsight selected`, `Ramp`, `Internal cross`) while removing leaked internal spec codes (`B1`, `B2`, `B3`, `C1`, `C2`, `A10`, `§10`) from user-facing copy; `ParamsFormFields` adds per-field/all `"Reset to default"` actions and `LimitsAndRiskPanels` adds remaining-cap hints, `%` quick-fill buttons, and a Trend (`T1`–`T3`) stop-loss caution | Vitest `deployment-workspace.test.tsx` + `research-analytics.test.tsx` + `a11y.test.tsx` + `npm --prefix quant run check:budget` pass |
| R16 | Operational & dashboard drill-downs are consistent and human-readable: all 5 `OverviewPage` KPI cards and health cards navigate to their target views; `DeploymentsPage` and `BacktestsPage` rows support click-to-open; `RiskPage` and `AlertsPage` resolve `deployment_id` to deployment names with expandable detail disclosures; `AppShell` and `DataPage` share one `180s` heartbeat staleness threshold; `DataPage` formats `SnapshotOut.issues` using `SnapshotOut.tickers` and offers 1-click starter ticker chips in the empty explorer | Vitest `overview.test.tsx` + `ops-execution.test.tsx` assert KPI navigation, deployment name resolution, formatted snapshot issues with ticker symbols, and starter explorer chips |
| R17 | All Quant, root frontend, boundary, budget, accessibility, security, and documentation gates pass with zero regressions | `typecheck`, `lint`, `vitest`, `build`, `check:budget`, `check:boundaries`, Playwright `test:e2e`, root `npm test`, `check_agent_config.py`, `check_csp_hashes.py`, and `check_docs.py` all exit 0; `verifier` returns `Final status: PASS` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Quant Frontend (`quant/src/**`, `quant/public/images/**`, `quant/e2e/**`)
  - [ ] Frontend SPA (`frontend/` — untouched)
  - [ ] Backend API (`server/` — untouched)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/` — untouched)
  - [ ] Hunter worker (`server/hunter_worker/`) or extension (`extension/hunter/` — untouched)
  - [ ] CI/CD & Deploy (`.github/workflows/` — untouched)
  - [x] Docs (`docs/QUANT_DESIGN.md`, `docs/QUANT_FRONTEND.md`)
  - [ ] Agent config (`.claude/`, `.agents/`, `AGENTS.md` — untouched)
- **Components**:
  - `quant/src/lib/theme.tsx`: Adds `QuantSidebarMode = "expanded" | "collapsed" | "hover"` persisted in `localStorage.quant_sidebar_mode` (default `"hover"`).
  - `quant/src/layout/AppShell.tsx` & `quant/src/layout/CommandPalette.tsx`: Full-width top `<header>` with static brand block and alert pill; below-header 3-mode `<aside>` with bottom-left `Sidebar control` Radix `DropdownMenu.RadioGroup` and non-reflowing hover/focus overlay; `<TooltipProvider>` wrapper; full keyboard navigation in `CommandPalette`.
  - `quant/src/api/types.ts`, `quant/src/api/messages.ts`, `quant/src/api/JobTrackerContext.tsx`: Complete TypeScript parity with `server/schemas/quant.py` (`VerdictState`, `UniverseCheckOut`, `DerivedUniverse`, `BrokerCheckIn`, `DeploymentPreviewOut`, `ActivateIn`, `FamilyHoldoutOut`, `SourceHoldoutOut`, `DataQualityOut`, `RunSnapshotOut`, `RunningJobOut`, `SnapshotOut.tickers`, `sensitivity_status: "failed"`), new refusal messages (`override_reason_required`, `universe_drop_stale`, `broker_check_rate_limited`, `broker_check_nothing_to_check`, `preset_not_refused`), and fixed `JobTracker` routing/toasts/hydration.
  - `quant/src/lib/glossary.ts` (lazy-chunk-only): Concise institutional definitions for quantitative metrics, validation gates, and execution terms powering `<Tooltip>` triggers.
  - `quant/src/components/ui/*` & `quant/src/components/quant/*`: Updated `DataTable`, `Badge` (`VerdictBadge`), `LifecycleStepper`, `States` (`ReadinessList`), `PreregistrationView`, `ParamsFormFields`, `UniversePicker`, `LimitsAndRiskPanels`, `B2DiagnosticsView`.
  - `quant/src/pages/*`: Updated `OverviewPage`, `DeploymentsPage`, `NewDeploymentPage`, `DeploymentWorkspacePage`, `BacktestsPage`, `ValidationPage`, `ComparePage`, `RiskPage`, `DataPage`, `AlertsPage`, plus lazy `LoginScreen` split if needed for initial bundle headroom.

---

## 2. API Contract & Schemas
- **No backend routes or Pydantic models are added or modified.**
- Newly wired existing `/api/quant/*` routes (all protected by `quant_enabled` 404-when-off + `require_permission(Permission.QUANT)`):
  - `POST /api/quant/universe/check` (`Permission.QUANT`) — request `UniverseCheckIn`, response `UniverseCheckOut` (`valid`, `refusals`, `warnings`, `derivable`, `reference_as_of`).
  - `POST /api/quant/tickers/broker-check` (`Permission.QUANT`, rate-limited 6/hr) — request `BrokerCheckIn`, response `JobOut` (`202 Accepted`).
  - `POST /api/quant/deployments/preview` (`Permission.QUANT`) — request `DeploymentCreate`, response `DeploymentPreviewOut` (`config_hash`, `duplicates`).
  - `POST /api/quant/deployments/{deployment_id}/activate` (`require_admin` + `require_step_up`) — optional body `ActivateIn { override_reason?: string }` (20–500 trimmed chars when `activation_override_required === true`).

---

## 3. Database Schema & Migration Plan
None — zero database schema or Alembic migration changes.

---

## 4. Frontend Implementation & DOM Contract
- **Module Structure & Bundle Budget (`<= 120 KiB` JS gzip)**:
  - Keep `App.tsx` critical imports minimal (split `LoginScreen` out of `AccessGate` via `React.lazy` if needed so `index-*.js` gains extra headroom below `120 KiB`).
  - Mount `<TooltipProvider>` in `AppShell.tsx` and import `glossary.ts` and new `/universe/check` / `/deployments/preview` / `/tickers/broker-check` helpers only from lazy page/component chunks.
- **Landing / Gate Layout Contract (`LoginPage.tsx` & `quant/public/images/`)**:
  - Zero `<header>` element on `GateFrame`.
  - Full-viewport 50–50 split container (`min-h-screen grid lg:grid-cols-2 bg-[var(--q-bg-canvas)] text-[var(--q-text-primary)]`):
    - **Left 50% Institutional Showcase Pane**: Deep slate-navy backdrop (`#070b14`) layered with a bespoke locally hosted quantitative trading / market-microstructure visual asset (`/quant/images/quant-hero-bg.webp` or `.jpg`, generated via `image-generator` and compressed in `quant/public/images/`, strictly `'self'` under ADR-016) + high-contrast dark vignette overlay ensuring WCAG AA >= 4.5:1 legibility; vertically centered `Q` geometric crest, `QUANT` wordmark, `RESEARCH & PAPER-TRADING DESK` subtitle, institutional discipline tagline, and persistent `Paper trading only` badge; pinned bottom footer (`rjasti.com · Simulated Paper Execution · No Live Orders`).
    - **Right 50% Authentication & Gate Canvas**: Clean theme-aware surface (`bg-[var(--q-bg-surface)]`) with a floating top-right theme toggle button (`Sun`/`Moon`), subtle `aria-hidden="true"` `pointer-events-none` quantitative line-art corner/seam illustrations (candlestick depth & volatility contour motifs echoing the editorial corner accents in the reference screenshot), centered form/status column (`max-w-sm`) rendering `Sign in to Quant`, `Two-factor verification`, `Checking Quant access…`, `Quant is not available`, or `Could not check access`, and clean bottom navigation cards/links (`← Back to portfolio`, `Account & 2FA settings`).
  - `LoginScreen` UI chunk is lazy-loaded inside `AccessGate` (`gate === "signin"`) so rich split-screen markup and decorative SVG motifs keep initial entry JS well below `120 KiB` gzipped.
- **Shell Layout Contract (`AppShell.tsx`)**:
  - Outer flex-col container `min-h-screen bg-[var(--q-bg-canvas)]`.
  - Top `<header className="sticky top-0 z-[var(--q-z-topbar)] flex h-14 w-full items-center justify-between border-b border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] px-3 sm:px-4">`: left cluster contains mobile drawer button (`lg:hidden`), static `Q` + `Quant` / `Research Desk` brand link, vertical divider, `Paper trading only` badge, `Kill switch` badge, `Worker` heartbeat badge (`< 180s` online), and open-alerts badge when `openAlerts > 0`; right cluster contains `Search ⌘K`, `Jobs`, Theme toggle, and Account menu.
  - Lower workspace `<div className="relative flex min-h-[calc(100vh-3.5rem)] flex-1">`:
    - Desktop sidebar slot (`hidden lg:block shrink-0`): reserves `w-60` when `sidebarMode === "expanded"`, and `w-14` when `sidebarMode === "collapsed"` or `"hover"`.
    - Fixed/sticky `<aside>` (`top-14 h-[calc(100vh-3.5rem)]`): in `"hover"` mode, expands from `w-14` to `w-60` with `z-[var(--q-z-sidebar)] shadow-[var(--q-shadow-lg)]` on mouse enter, focus-within, or while the `Sidebar control` menu is open, without changing the `w-14` layout slot width.
    - Sidebar footer pins the `Sidebar control` icon button (`PanelLeft`) at bottom-left, opening a `DropdownMenu` (`side="top"`, `align="start"`) titled `Sidebar control` with `DropdownMenu.RadioGroup` items `Expanded`, `Collapsed`, and `Expand on hover`.
- **DOM Sanitization & CSP**:
  - Pure React JSX text rendering; zero `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval`.
  - Strict CSP in `quant/index.html` unchanged; zero runtime `<style>` tags.
- **Accessibility (WCAG 2.2 AA)**:
  - Every collapsed sidebar `<NavLink>` carries `aria-label` (including open alert count when > 0); `CommandPalette` input declares `role="combobox"`, `aria-expanded`, `aria-controls`, and `aria-activedescendant`; all `vitest-axe` checks pass in dark and light themes.

---

## 5. Security & Rate Limiting Review
- [x] Existing backend rate limits respected (`POST /tickers/broker-check` 6/hr cap surfaced cleanly via `API_MESSAGES.broker_check_rate_limited`; debounced `>= 250ms` ticker search unchanged).
- [x] No secrets logged or persisted; `StepUpContext` credential clearing on close/cancel/role-change preserved; `override_reason` prompt strictly gated behind `!isResearchOnly` (ADR-037).
- [x] No inline scripts or CSP modifications (`quant/index.html` and `frontend/index.html` untouched).
- [x] `security-reviewer` scheduled after tests and before final `verifier` pass to audit Step-Up `override_reason` flow, ADR-037 RBAC gating, CSP compliance, and XSS-inert rendering of newly surfaced server fields (`SnapshotOut.issues`, `verdict_note`, `data_quality`, `universe_provenance`).

---

## 6. Verification Map
Every R-ID maps to the test or gate that proves it. The `verifier` checks against this table.

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | Headerless 50–50 split-screen landing/login gate, local `'self'` trading imagery & WCAG AA | `npm --prefix quant test -- src/test/access-gate.test.tsx src/test/a11y.test.tsx && npm --prefix quant run test:e2e -- e2e/auth.spec.ts` |
| R2 | Full-width static workspace header brand & shell alert visibility | `npm --prefix quant test -- src/test/shell.test.tsx` |
| R3 | 3-mode sidebar (`Expanded`, `Collapsed`, `Expand on hover` overlay, `quant_sidebar_mode` persistence & a11y) | `npm --prefix quant test -- src/test/shell.test.tsx src/test/theme.test.tsx src/test/a11y.test.tsx && npm --prefix quant run test:e2e -- e2e/shell.spec.ts` |
| R4 | `DataTable` `"end"\|"right"` `.q-num` alignment, filter-empty clear action & zero `--q-bg-hover` tokens | `npm --prefix quant test -- src/test/ui-primitives.test.tsx src/test/ops-execution.test.tsx` |
| R5 | `PreregistrationView` `drawdown.max_dd` default & searchable B2 metric chip picker | `npm --prefix quant test -- src/test/deployment-workspace.test.tsx` |
| R6 | `VerdictBadge` `verdict_state` (`none`, `pending`, `not_judged`, `judged`) & `verdict_note` | `npm --prefix quant test -- src/test/overview.test.tsx src/test/research-analytics.test.tsx` |
| R7 | `CommandPalette` `ArrowDown`/`ArrowUp`/`Enter` keyboard navigation | `npm --prefix quant test -- src/test/shell.test.tsx && npm --prefix quant run test:e2e -- e2e/shell.spec.ts` |
| R8 | `JobTracker` holdout routing, popover close, completion toasts & `heartbeat.running` hydration | `npm --prefix quant test -- src/test/shell.test.tsx src/test/deployment-workspace.test.tsx` |
| R9 | Reordered Lifecycle Rail (`?step=prereg`), clickable readiness blockers, dirty-step guard, formatted headline metrics & draft stop scoping | `npm --prefix quant test -- src/test/deployment-workspace.test.tsx && npm --prefix quant run test:e2e -- e2e/desk-core.spec.ts` |
| R10 | Wizard disabled pending steps, dirty reset confirm, starter pairings/name suggestion, review edit links & `/deployments/preview` duplicate notice | `npm --prefix quant test -- src/test/new-deployment.test.tsx src/test/deployment-workspace.test.tsx` |
| R11 | `UniversePicker` `/universe/check`, `/tickers/broker-check`, `kind: "derived"` fallback & `universe_provenance` | `npm --prefix quant test -- src/test/new-deployment.test.tsx src/test/deployment-workspace.test.tsx` |
| R12 | Rejected activation `override_reason` + Step-Up, RBAC suppression & `family_holdout`/`source_holdout` notices | `npm --prefix quant test -- src/test/deployment-workspace.test.tsx src/test/research-analytics.test.tsx` |
| R13 | `ValidationPage` workspace link, `?tab=` sync, gate counts/failed filter, `data_quality`/`snapshot.warnings` & pre-reg vs. actual metrics | `npm --prefix quant test -- src/test/research-analytics.test.tsx && npm --prefix quant run test:e2e -- e2e/research-charts.spec.ts` |
| R14 | `BacktestsPage` un-preregistered draft guard + sticky compare bar & `ComparePage` `higherIsBetter` deltas + tearsheet links | `npm --prefix quant test -- src/test/research-analytics.test.tsx` |
| R15 | `<TooltipProvider>` glossary tooltips (no leaked spec codes), parameter reset, limit quick-fills/Trend caution & `<= 120 KiB` bundle budget | `npm --prefix quant test -- src/test/deployment-workspace.test.tsx src/test/a11y.test.tsx && npm --prefix quant run build && npm --prefix quant run check:budget` |
| R16 | Clickable KPIs/table rows, Risk/Alerts deployment-name resolution + detail disclosure, unified `180s` heartbeat & formatted `SnapshotOut.issues` + starter ticker chips | `npm --prefix quant test -- src/test/overview.test.tsx src/test/ops-execution.test.tsx && npm --prefix quant run test:e2e -- e2e/ops-execution.spec.ts` |
| R17 | Full Quant + root repo quality gates | `npm --prefix quant run typecheck && npm --prefix quant run lint && npm --prefix quant test && npm --prefix quant run build && npm --prefix quant run check:budget && npm --prefix quant run check:boundaries && npm --prefix quant run test:e2e && npm run lint && npm test && python3 scripts/check_agent_config.py && python3 scripts/check_csp_hashes.py && python3 scripts/check_docs.py` |

Layer gates (run once, after the last edit):

```bash
# Quant standalone frontend
npm --prefix quant run typecheck
npm --prefix quant run lint
npm --prefix quant test
npm --prefix quant run build
npm --prefix quant run check:budget
npm --prefix quant run check:boundaries
npm --prefix quant run test:e2e

# Root SPA & Repo checks (non-mutating)
npm run lint
npm test
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

---

## 7. Delivery Plan
Ordered steps. Parallel steps use disjoint files against the typed interfaces fixed in Step 1.

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `quant/public/images/*` (generated local trading/quant background asset), `quant/src/pages/LoginPage.tsx`, `quant/src/pages/LoginScreenView.tsx`, `quant/src/api/types.ts`, `quant/src/api/messages.ts`, `quant/src/api/ops-queries.ts`, `quant/src/api/JobTrackerContext.tsx`, `quant/src/lib/theme.tsx`, `quant/src/lib/glossary.ts` | `image-generator`, orchestrator | R1, R6, R8 |
| 2 | `quant/src/components/ui/DataTable.tsx`, `quant/src/components/ui/Badge.tsx`, `quant/src/components/ui/LifecycleStepper.tsx`, `quant/src/components/ui/States.tsx`, `quant/src/layout/AppShell.tsx`, `quant/src/layout/CommandPalette.tsx` | orchestrator | R2, R3, R4, R6, R7, R8, R15 |
| 3 | `quant/src/components/quant/PreregistrationView.tsx`, `quant/src/components/quant/ParamsFormFields.tsx`, `quant/src/components/quant/UniversePicker.tsx`, `quant/src/components/quant/LimitsAndRiskPanels.tsx`, `quant/src/pages/NewDeploymentPage.tsx`, `quant/src/pages/DeploymentWorkspacePage.tsx` | orchestrator | R5, R9, R10, R11, R12, R15 |
| 4 | `quant/src/components/quant/B2DiagnosticsView.tsx`, `quant/src/pages/OverviewPage.tsx`, `quant/src/pages/DeploymentsPage.tsx`, `quant/src/pages/BacktestsPage.tsx`, `quant/src/pages/ValidationPage.tsx`, `quant/src/pages/ComparePage.tsx`, `quant/src/pages/PaperPage.tsx`, `quant/src/pages/RiskPage.tsx`, `quant/src/pages/DataPage.tsx`, `quant/src/pages/AlertsPage.tsx` | orchestrator | R4, R13, R14, R15, R16 |
| 5 | `quant/src/test/*`, `quant/e2e/*` | orchestrator | R1–R17 |
| 6 | `docs/QUANT_DESIGN.md`, `docs/QUANT_FRONTEND.md` | `docs-implementer` | R17 |
| 7 | Bundle budget, render/reflow & CSP/RBAC audit + final independent verification (`Final status: PASS`) | `performance-reviewer`, `security-reviewer`, `verifier` | R1–R17 |
