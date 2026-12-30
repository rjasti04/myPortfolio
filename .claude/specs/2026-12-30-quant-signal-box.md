# Technical Specification: Quant Redesign - Signal Box

**Date**: 2026-12-30
**Status**: Implemented
**Related Intent**: `.claude/intents/2026-12-30-quant-signal-box.md`
**Target Audience**: Owner / Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | The Signal Box palette is the only palette: every colour is a `--q-*` token with a light and a dark value, and each text, fill and signal pair the UI uses meets AA | `design-system.test.ts` computes the contrast of every listed pair in both themes from `tokens.css` (4.5:1 for text, 3:1 for signals and control borders) |
| R2 | No text is smaller than 13px, and Barlow and Barlow Semi Condensed are the only bundled faces | `design-system.test.ts` finds no size below 13px in the source or the type scale (`--text-xs`, the smallest, is 14px), and the only `@fontsource` packages are the two |
| R3 | Six masthead items (Overview, Strategies, Results, Paper book, Limits, Data and alerts). Backtests, Report and Compare are one click apart, as are Data and Alerts. All 12 routes still work | `shell.test.tsx` and `e2e/shell.spec.ts` |
| R4 | A signal shows one of four states, each with its own shape and its own words: clear, waiting for you, stopped, not reached yet | `signals.test.tsx` asserts four distinct drawings and the state words in the accessible name |
| R5 | Overview leads with how many strategies need the user. Each such strategy shows its whole instruction and one button that opens the step that clears it | `overview.test.tsx`: the count, the full text with no truncating class, and the link target `/deployments/:id?step=…`. A draft links without `?step=`: the list endpoint does not say which of its first steps is next, and the page opens on it |
| R6 | Overview keeps every figure and control: equity, money in use, traded today, strategies running, open alerts, kill switch, paper flag, worker, snapshot, risk events, stopped strategies | `overview.test.tsx`, `e2e/desk-core.spec.ts`, with the same `POST /kill-switch` payloads, confirmation and step-up |
| R7 | On the strategy page, a start button that cannot be used says why in its own label and beside it, and every condition is listed once with its own signal and a way to fix it. The step title appears once | `deployment-workspace.test.tsx` |
| R8 | Every strategy action keeps its endpoint, payload, confirmation and step-up | The existing workspace tests and `e2e/desk-core.spec.ts`, `e2e/ops-execution.spec.ts` |
| R9 | Visible text says "strategy", never "deployment", and the create action has one name, "New strategy" | `ui-copy.test.ts` parses every `.tsx` and fails on "deployment" in JSX text or a label, title, description, placeholder, header or message string |
| R10 | Validation leads with the verdict in words, shows each headline figure once, and gives each gate a plain name | `research-analytics.test.tsx`: one "Sharpe" value and one "Max drawdown" value on the summary tab; no `Dsr min`-style gate name; every gate the server sends has a label |
| R11 | Percentage axes never repeat a label | Unit test of the axis formatter over ranges of 100%, 10%, 2% and 0.2% |
| R12 | Paper equity has its own axis. Cash is still charted and tabled | `ops-execution.test.tsx` |
| R13 | A research-only superuser sees no trading control on any page | `overview.test.tsx`, `deployment-workspace.test.tsx`, `ops-execution.test.tsx`, `e2e/ops-execution.spec.ts` |
| R14 | "Paper trading only" is visible on every page at every width | `shell.test.tsx`, `e2e/shell.spec.ts` |
| R15 | No axe violation in either theme | `a11y.test.tsx`, both themes |
| R16 | No page scrolls sideways at 375, 768, 1024 or 1280 px | `e2e/shell.spec.ts` visits every route and every addressable tab at the four widths |
| R17 | Initial JS stays within 120 KiB and CSS within 25 KiB, with ECharts lazy | `check:budget`, ceilings unchanged |
| R18 | CSP, sinks, origins and product separation are unchanged | `check:boundaries`; `git diff` shows no change to the CSP line of `index.html` |
| R19 | Theme is still stored as `quant_theme`, defaults to dark and is set before first paint | `theme.test.tsx`, `e2e/shell.spec.ts` |
| R20 | The design section of `quant-frontend.md` and the docs describe Signal Box | `check_docs.py`, `check_agent_config.py`; no "Chartroom" outside superseded intents and specs |
| R21 | Every page is captured in light and dark at 375 and 1280 px and shown to the owner | The captures are sent in the session and named in the PR |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA (`frontend/js/`, `frontend/index.html`, `frontend/styles.css`)
  - [ ] Backend API (`server/routers/`, `server/services/`, `server/auth/`)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`)
  - [ ] Hunter worker (`server/hunter_worker/`) or extension (`extension/hunter/`)
  - [ ] CI/CD & Deploy (`.github/workflows/ci.yml`, `.github/workflows/deploy.yml`)
  - [x] Docs & README (`docs/`, `README.md`)
  - [x] Agent config (`.claude/`, `.agents/`, `AGENTS.md`)
  - [x] Quant frontend (`apps/quant/`)
- **Components**:
  - `lib/pipeline.ts`: the existing stage derivation, moved out of `WaypointRail.tsx`, with
    the words and action for each state. Pure functions, no JSX.
  - `components/ui/Signals.tsx`: `Semaphore` (one signal), `MiniLine` (a strategy's line in
    one image), `StepTrack` (the strategy page's step navigation) and `SignalChecks` (a list
    of conditions). Replaces `WaypointRail.tsx`.
  - `components/quant/StrategyBoard.tsx`: Overview's board, each strategy on the line with
    its next step.
  - `components/ui/PageHeader.tsx`: one page title, one line of help, one row of actions.
  - `components/ui/Field.tsx`, `Facts.tsx`, `FilterBar.tsx`: a labelled field, label and value
    pairs, and a filter with counts, each replacing several hand-made copies.
  - `components/quant/ConfigEditor.tsx`, `HoldoutNotices.tsx`: split out of the strategy page.
  - `layout/AppShell.tsx` and `layout/nav.ts`: one masthead, six items;
    `components/quant/SectionNav.tsx` holds the second level.
  - `lib/gates.ts`, `risk-words.ts`, `run-words.ts`, `worker.ts`: one plain name for each
    server key, and one rule for a stale worker.

---

## 2. API Contract & Schemas
None changed. Overview adds two existing reads:
- `GET /api/quant/nav`, through `opsQueries.nav`, already used by the Paper page. Guard: the
  Quant router's existing research tier.
- `GET /api/quant/alerts?state=open`, through the Alerts page's existing query. Same guard.

If either read fails, its column or list says so and the rest of Overview still works.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract
- **Colour** (light / dark): canvas `#cbd6c8` / `#0e1814`; panel `#e3eadf` / `#16231d`;
  plate `#f6f8f3` / `#1f2f27`; ink `#121c17` / `#e9f0e6`; second ink `#3c4a42` / `#a9b9ae`;
  rule `#a9b8a8` / `#31453b`; red `#b5121b` / `#ff7a6e`; yellow `#f2b200` / `#ffc62b` with
  text form `#6b4a00` / `#ffd566`; green `#00663a` / `#63d193`; blue `#0b4a94` / `#8fc0ff`.
  The masthead is ink in light and `#070d0a` in dark. `tokens.css` holds the final values;
  charts use four line colours.
- **Type**: Barlow for text at 16px, Barlow Semi Condensed for headings, navigation, buttons
  and figures. Tabular numerals wherever a figure appears. Sentence case, no wide tracking.
- **Shape**: square corners, flat panels, no shadow except on a layer that floats, no panel
  inside a panel. Controls have a 2px ink border. A locked button has a dashed border.
- **Signals**: clear is a green arm raised 45°; waiting is a yellow fishtail arm held level;
  stopped is a red arm held level with a white stripe; not reached is a hollow arm.
- **The line**: solid track behind the train, dotted track ahead. Shadow is a siding. The
  25, 50, 75 and 100% size steps are the train's cars, with the percentage in words.
- **Names of the five steps**: Set up, Write it down, Test, Money limits, Start. Step ids and
  `?step=` values are unchanged.
- **Sign-in page**: the photograph (`public/images/quant-hero-bg.jpg`) is gone; one large
  signal takes its place.
- **Strategies**: the name is the link that opens a strategy, in place of an "Open" button.
- **Moved, not removed**: the worker's name and code version and the snapshot's kind left
  Overview and are on Data, one click away. Template codes (T1 to F3) are shown by name.
- **State**: TanStack Query, URL parameters and local component state, as now.
- **Sanitisation**: every string is a React text node.
- **Accessibility**: a skip link, visible 3px focus, 24px minimum targets and 40px for
  buttons, `aria-current` on navigation and steps, reduced motion honoured, forced colours
  keep the signal shapes.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits configured on endpoints: unchanged, no endpoint added.
- [x] No secrets logged or returned in payload: unchanged.
- [x] Inline script modifications accounted for in CSP hashes: none, Quant has no inline script.
- [x] `security-reviewer` scheduled: yes, because user-controlled strings are rendered in new places and role-gated controls move.

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R2 | `src/test/design-system.test.ts` | `npm --prefix apps/quant test` |
| R3, R14 | `src/test/shell.test.tsx`; `e2e/shell.spec.ts` | `npm --prefix apps/quant test`; `… run test:e2e` |
| R4 | `src/test/signals.test.tsx` | `npm --prefix apps/quant test` |
| R5, R6 | `src/test/overview.test.tsx`; `e2e/desk-core.spec.ts` | both |
| R7, R8 | `src/test/deployment-workspace.test.tsx`; `e2e/desk-core.spec.ts`, `e2e/ops-execution.spec.ts` | both |
| R9 | `src/test/ui-copy.test.ts` | `npm --prefix apps/quant test` |
| R10, R11 | `src/test/research-analytics.test.tsx` | `npm --prefix apps/quant test` |
| R12, R13 | `src/test/ops-execution.test.tsx`; `e2e/ops-execution.spec.ts` | both |
| R15 | `src/test/a11y.test.tsx` | `npm --prefix apps/quant test` |
| R16 | `e2e/shell.spec.ts` | `npm --prefix apps/quant run test:e2e` |
| R17 | budget | `npm --prefix apps/quant run build && npm --prefix apps/quant run check:budget` |
| R18 | boundaries | `npm --prefix apps/quant run check:boundaries` |
| R19 | `src/test/theme.test.tsx`; `e2e/shell.spec.ts` | both |
| R20 | docs | `python3 scripts/check_docs.py && python3 scripts/check_agent_config.py`; `git grep -il chartroom` |
| R21 | captures sent | listed in the PR body |

Layer gates (run once, after the last edit):

```bash
npm --prefix apps/quant run typecheck
npm --prefix apps/quant run lint
npm --prefix apps/quant test
npm --prefix apps/quant run build
npm --prefix apps/quant run check:budget
npm --prefix apps/quant run check:boundaries
CHROMIUM_PATH=/opt/pw-browsers/chromium npm --prefix apps/quant run test:e2e -- --trace off
npm run format:check
python3 scripts/check_docs.py
python3 scripts/check_ui_standards.py
python3 scripts/check_agent_config.py
```

---

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `apps/quant/package.json`, `package-lock.json`, `src/styles/*`, `src/lib/theme.tsx`, `public/quant-prepaint.js`, `index.html` (theme colour only) | orchestrator | R1, R2, R19 |
| 2 | `src/components/ui/*`, `src/lib/pipeline.ts` | orchestrator | R4 |
| 3 | `src/layout/*` | orchestrator | R3, R14 |
| 4 | `src/pages/OverviewPage.tsx` | orchestrator | R5, R6, R13 |
| 5 | `src/pages/DeploymentWorkspacePage.tsx`, `src/components/quant/*` | orchestrator | R7, R8, R13 |
| 6 | `src/pages/ValidationPage.tsx`, `src/lib/analytics.ts`, `src/lib/glossary.ts`, `src/components/charts/*`, `src/pages/PaperPage.tsx` | orchestrator | R10, R11, R12 |
| 7 | The remaining pages, `src/api/messages.ts`, `src/auth/StepUpContext.tsx` | orchestrator | R9, R16 |
| 8 | `src/test/*`, `e2e/*`, `playwright.config.ts` (`CHROMIUM_PATH`, for a cloud session's own browser) | orchestrator | R1 to R16 |
| 9 | `.claude/rules/quant-frontend.md`, `.claude/rules/navigation.md`, `docs/QUANT_DESIGN.md`, `docs/QUANT_FRONTEND.md`, `docs/TESTING.md`, `docs/ARCHITECTURE.md`, `README.md` | orchestrator | R20 |
| 10 | none (read-only) | `security-reviewer`, `frontend-reviewer`, `performance-reviewer`, `docs-reviewer` | R1 to R20 |
| 11 | captures | orchestrator | R21 |
| 12 | none (read-only) | `verifier` | all |
