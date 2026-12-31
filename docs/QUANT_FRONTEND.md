# Quant Standalone Frontend Architecture

Architecture, routing, authentication, wire contracts, security boundaries,
build/deploy pipeline, and testing reference for the isolated Quant web
application in `apps/quant/` ([ADR-038](ADR.md)).

For strategy templates, validation math, and paper-trading policy, see
[`QUANT.md`](QUANT.md). For visual identity, `--q-*` tokens, and UI/chart
standards, see [`QUANT_DESIGN.md`](QUANT_DESIGN.md).

---

## Overview & Product Separation (ADR-038)

Quant is built and tested as a standalone **React 19 + TypeScript (strict) +
Vite 6 + Tailwind CSS v4** application in `apps/quant/` (`base: '/quant/'`),
completely isolated from the vanilla ES-module portfolio/Admin/Hunter frontend
in `frontend/`:

- **Own package & lockfile**: `apps/quant/package.json` + `apps/quant/package-lock.json`
  (guarded by `.claude/hooks/protect-lockfiles.py` and `.agents/hooks/pre_tool_guard.py`).
- **Served at `/quant/` via `dist/quant/`**: Production deploys merge
  `apps/quant/dist/` into `release/dist/quant/` inside `.github/workflows/deploy.yml`
  (including `apps/quant/public/.htaccess` for SPA deep-link rewrites). Existing
  `/quant.html` links in Portfolio, Admin, and Hunter 301-redirect cleanly via
  `frontend/.htaccess` Rule 1 to `/quant` → `/quant/`.
- **Service Worker Isolation**: `frontend/sw.js` explicitly bypasses `/quant`,
  `/quant/*`, and `/quant.html` so the portfolio PWA worker never intercepts
  Quant navigations or caches Quant documents in `rj-portfolio-*`.
- **Enforced Boundaries**: ESLint `no-restricted-imports` / `no-restricted-syntax`,
  `apps/quant/scripts/check-boundaries.mjs`, `scripts/tests/build.test.js`, and
  `.claude/rules/quant-frontend.md` (symlinked as `.agents/rules/quant-frontend.md`)
  block cross-product imports, portfolio/Quant CSS leakage, unsafe DOM sinks,
  and unapproved third-party origins (ADR-016).

---

## Directory Layout & Route Map

```
apps/quant/
├── index.html                   # Strict CSP, noindex/nofollow, no inline scripts
├── public/
│   ├── quant-prepaint.js        # External first-paint dark/light theme script
│   ├── icon.png                 # Tab icon: the logo's mark (PNG, not SVG, for the egress check)
│   └── .htaccess                # Apache SPA fallback + no-cache HTML / immutable assets
├── scripts/
│   ├── check-budget.mjs         # Enforces <= 120 KiB JS / <= 25 KiB CSS gzip & lazy ECharts
│   └── check-boundaries.mjs     # Static + built separation, CSP, XSS-sink & ADR-016 checks
├── src/
│   ├── api/                     # client.ts, auth.ts, queries.ts, ops-queries.ts, messages.ts, types.ts, JobTrackerContext.tsx
│   ├── auth/                    # AuthContext.tsx, StepUpContext.tsx
│   ├── components/
│   │   ├── charts/              # echarts-core.ts, ChartCard.tsx, QuantCharts.tsx (lazy chunk)
│   │   ├── quant/               # StrategyBoard, ConfigEditor, ParamsFormFields, UniversePicker, LimitsAndRiskPanels, PreregistrationView, B2DiagnosticsView, HoldoutNotices, SectionNav
│   │   └── ui/                  # Signals.tsx plus owned Radix UI + TanStack Table primitives
│   ├── layout/                  # AppShell.tsx, CommandPalette.tsx, nav.ts
│   ├── lib/                     # pipeline.ts, analytics.ts, params-schema.ts, format.ts, glossary.ts, theme.tsx, csp-style-singleton.ts; words for server keys in gates.ts, portfolio-limits.ts, risk-words.ts, run-words.ts
│   ├── pages/                   # LoginPage.tsx + lazy LoginScreenView.tsx & lazy route pages
│   ├── styles/                  # tokens.css (--q-*), global.css
│   └── test/                    # 16 Vitest + vitest-axe suites (117 tests)
└── e2e/                         # 5 Playwright Chromium E2E specs (31 tests)
```

- **Workspace Shell (`AppShell.tsx`, `CommandPalette.tsx`, `lib/theme.tsx`)**:
  One sticky 64px `<header>` with the six pages of `nav.ts` (a drawer below
  1024px), the `Paper trading only` plate, the trading signal, open alerts, the
  `Jobs` menu with the worker's heartbeat (`<= 180s`), quick jump (`⌘K`, a WAI-ARIA
  1.2 combobox and listbox), the theme toggle, the account menu and `New strategy`.
  There is no sidebar. `<TooltipProvider>` and `glossary.ts` load with the lazy
  `AppShell`.

### Routes (`basename="/quant"`)

| Path | Page Module | Purpose |
| :--- | :--- | :--- |
| `/` | `OverviewPage.tsx` | How many strategies wait for the user, the board with each one's next step, account figures (`GET /nav` for the change), open alerts, kill switch, worker, snapshot and recent risk events |
| `/deployments` | `DeploymentsPage.tsx` | "Strategies": every strategy with its line, stage and verdict (`verdict_state`), filtered by stage |
| `/deployments/:id` | `DeploymentWorkspacePage.tsx` | One strategy in five steps (`Set up`, `Write it down`, `Test`, `Money limits`, `Start`; `?step=config\|prereg\|research\|limits\|lifecycle`), the list of what locks a start with a button that clears each, a question before leaving unsaved edits, duplicate `config_hash` preview, universe/broker checks, `PreregistrationView` (`return_risk.sharpe` + `drawdown.max_dd` default & searchable B2 metric chip picker), `family_holdout`/`source_holdout` notices, and admin `override_reason` activation flow |
| `/new` | `NewDeploymentPage.tsx` | "New strategy" in four steps (`Method`, `Tickers`, `Name and settings`, `Review`) with starter pairings, duplicate `config_hash` preview, and universe/broker checks → redirects to `/deployments/:id?step=prereg` |
| `/backtests` | `BacktestsPage.tsx` | Multi-deployment Single / Walk-Forward / Combined queue (2–10 cap, drafts with no locked hypothesis link to `?step=prereg`) into `JobTracker` + runs history & 2–4 run compare handoff |
| `/validation`, `/validation/:runId` | `ValidationPage.tsx` | `?tab=`-synced 5-tab Report that leads with the verdict in words: link back to the strategy, `data_quality` & `snapshot.warnings` notices, gate counts + `Failed only` filter, Curves, Sensitivity, 78/78 Diagnostics, Pre-Reg vs. achieved metrics & `family_holdout`/`source_holdout` notices |
| `/compare` | `ComparePage.tsx` | URL-synced `?runs=id1,id2,...` (2–4 runs) Base-100 overlay, `Same strategy as the first` filter, a link to each Report, headline + B2 diff table with `higherIsBetter` deltas vs Run #1, CSV export |
| `/paper` | `PaperPage.tsx` | "Paper book": account value, cash and drawdown charts, holdings by ticker and by strategy, orders, fills, value by strategy |
| `/risk` | `RiskPage.tsx` | "Limits": account dollar limits, 25 portfolio limits (directional + tightening-only validation), risk budgets, and the newest 200 risk events with strategy names and details |
| `/data` | `DataPage.tsx` | Latest Snapshot + `SnapshotOut.tickers`-formatted issues/row counts, Worker Heartbeat (`<= 180s`), the newest 20 snapshots, ticker look-up (`?q=` + starter ticker chips) |
| `/alerts` | `AlertsPage.tsx` | Open/All & P1–P3 filter, strategy names + inert details, admin "Mark as seen" with a note, updating the live count |

---

## Auth, RBAC, Step-Up & Wire Contracts

- **API Base Resolution (ADR-008)**: Resolved at runtime from
  `window.location.hostname` in `apps/quant/src/api/auth.ts` (`https://rjasti.com/api`
  in production, `https://staging-api.rjasti.com` on staging, `/api` via Vite
  proxy in local dev) — zero build-time API URL configuration.
- **Same-Origin SSO & Departure-Board Access Gate (`LoginPage.tsx` + `LoginScreenView.tsx`)**:
  Rotates `rj_access_token` / `rj_refresh_token` in `localStorage` with
  `navigator.locks` single-flight refresh and cross-tab `storage` logout sync.
  Unauthenticated and gate states render a page with no `<header>`: a top row with
  the logo, the `Paper trading only` plate and the theme toggle; a departure board
  of the line; and Password + 2FA (TOTP or 10-char Crockford recovery code)
  sign-in, with "Forgot your password?" on the password step leading to the main
  site's `/#forgot-password`. The board stands left of the form from 1100px (the
  `board` breakpoint) and under it below that. Its first row, Sign in, says where
  the reader stands: waiting for them or for their code, being checked, stopped for
  an account that cannot open Quant, or no answer from the server.
  `LoginScreenView` is lazy-loaded via `React.lazy`; burned `pre_auth_token`s clear
  on HTTP refusal and persist across transient network errors.
- **404-When-Off & ADR-037 RBAC**: `AccessGate` probes `/auth/me` and
  `/quant/overview`; `403` or `404` (`QUANT_ENABLED=false`) renders a neutral
  `"Quant is not available"` screen. Admin gets full desk access; superusers
  granted `quant` get `isResearchOnly = true` (explicit banner, read-only Kill
  Switch / Limits / Risk Matrix / Budgets / Alerts, and suppressed trading
  lifecycle and `override_reason` controls). Direct `quantSend()` calls emit
  revocation/404 events to evict cached data immediately on mid-session changes.
- **Step-Up Re-Authentication (`StepUpContext.tsx`)**: On `403 step_up_required`
  for admins, opens the password + 6-digit TOTP modal (`POST /quant/step-up`),
  retries the protected mutation once, clears credentials on close/cancel, and
  never opens for research-only superusers. Activating a `rejected` version
  (`activation_override_required`) prompts admins for a 20–500 character
  `ActivateIn { override_reason }` before Step-Up
  (`POST /api/quant/deployments/{id}/activate`, admin-only under ADR-037) and
  displays `activation_reason` on activated deployments.
- **Typed Backend Parity & Wired `/api/quant/*` Contracts**:
  - `apps/quant/src/api/types.ts` mirrors `server/schemas/quant.py` (including
    `VerdictState`: `"judged" | "pending" | "not_judged" | "none"`,
    `UniverseCheckOut`, `DerivedUniverse`, `BrokerCheckIn`,
    `DeploymentPreviewOut`, `ActivateIn`, `FamilyHoldoutOut`,
    `SourceHoldoutOut`, `DataQualityOut`, `RunSnapshotOut`, `RunningJobOut`,
    and `SnapshotOut.tickers`).
  - `POST /api/quant/universe/check` validates preset and custom universes,
    offering a `kind: "derived"` fallback when `derivable` is returned and
    rendering `universe_provenance` on derived versions;
    `POST /api/quant/tickers/broker-check` queues broker eligibility checks into
    `JobTracker` (handling `429 broker_check_rate_limited`);
    `POST /api/quant/deployments/preview` warns on duplicate `config_hash`
    matches in Wizard Review and workspace Config editing.
  - `JobTrackerContext.tsx` hydrates active worker jobs from
    `overview.heartbeat.running` across reloads, fires settlement toasts,
    closes the topbar `Jobs` popover on navigation, and routes completed
    holdout jobs to `/deployments/:id?step=research` or their parent
    `backtest_run_id`.
  - `DeploymentWorkspacePage.tsx` and `ValidationPage.tsx` surface
    `family_holdout` and `source_holdout` notices; `ValidationPage.tsx`
    surfaces `data_quality` flags and `snapshot.warnings` beside the verdict
    and polls unsettled runs every 3 s (`getValidationPollInterval`, halting on
    query error); `DataPage.tsx` formats `SnapshotOut.issues` using
    `SnapshotOut.tickers`.
  - `apps/quant/src/api/ops-queries.ts` isolates operational read/preview queries
    into lazy route chunks so initial JS stays `<= 120 KiB` gzipped.
  - `apps/quant/src/lib/analytics.ts` unwraps real worker `sensitivity.plateau`
    (`protocol.py`) and `holdout.metrics.summary` (`research.py`) payloads and
    maintains 78/78 parity with `server/quant_worker/engine/metrics.py:B2_KEYS`.
  - `apps/quant/src/lib/portfolio-limits.ts` mirrors all 25 C2 directional and
    tightening-only bounds from `server/quant_worker/alloc/policy.py` and
    `server/services/quant/limits.py`.

---

## Security, CSP & Bundle Budgets

- **Strict CSP (`apps/quant/index.html`)**:
  `default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self' https://rjasti.com https://staging-api.rjasti.com`
  (loopback origins are injected only during `vite serve` and never shipped).
- **Zero Runtime `<style>` Injection**: Radix's `react-style-singleton` is
  aliased to `apps/quant/src/lib/csp-style-singleton.ts` (no-op) with static scroll
  lock rules in `global.css`, and ECharts uses `CanvasRenderer` exclusively.
- **XSS & Export Hardening**: Zero `dangerouslySetInnerHTML`, `innerHTML`,
  `outerHTML`, `document.write`, or `eval`. All CSV exports neutralize leading
  formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`, CWE-1236) and immediately
  revoke Blob URLs.
- **Budgets (`apps/quant/scripts/check-budget.mjs`)**: Initial JS `<= 120 KiB` gzip
  (`117.0 KiB / 120 KiB`), initial CSS `<= 25 KiB` gzip (`9.2 KiB / 25 KiB`),
  and `charts-echarts` strictly excluded from `apps/quant/dist/index.html`
  (`LoginScreenView`, `AppShell` `<TooltipProvider>`, `glossary.ts`, and
  `ops-queries.ts` remain isolated in lazy chunks).

---

## Local Development, Build & Quality Gates

Automated coverage spans **16 Vitest unit/accessibility files (117 tests)** and
**5 Playwright Chromium E2E spec files (31 tests)**.

```bash
# Development server (http://localhost:5173/quant/, proxies /api -> http://127.0.0.1:8000)
npm --prefix apps/quant run dev

# Full quality gate suite (matches CI job `quant-frontend-check`)
npm --prefix apps/quant run typecheck
npm --prefix apps/quant run lint
npm --prefix apps/quant test
npm --prefix apps/quant run build
npm --prefix apps/quant run check:budget
npm --prefix apps/quant run check:boundaries
npm --prefix apps/quant run test:e2e   # on a cloud session, prefix CHROMIUM_PATH=/opt/pw-browsers/chromium
```

`typescript-language-server` is an exact dev dependency for editor diagnostics and
ships in no bundle; a Claude Code cloud session installs Quant's packages and links
it into `~/.local/bin` (`.claude/hooks/session-start.sh`) so TypeScript errors
reach the agent.
