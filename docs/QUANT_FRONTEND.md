# Quant Standalone Frontend Architecture

Architecture, routing, authentication, wire contracts, security boundaries,
build/deploy pipeline, and testing reference for the isolated Quant web
application in `quant/` ([ADR-038](ADR.md)).

For strategy templates, validation math, and paper-trading policy, see
[`QUANT.md`](QUANT.md). For visual identity, `--q-*` tokens, and UI/chart
standards, see [`QUANT_DESIGN.md`](QUANT_DESIGN.md).

---

## Overview & Product Separation (ADR-038)

Quant is built and tested as a standalone **React 19 + TypeScript (strict) +
Vite 6 + Tailwind CSS v4** application in top-level `quant/` (`base: '/quant/'`),
completely isolated from the vanilla ES-module portfolio/Admin/Hunter frontend
in `frontend/`:

- **Own package & lockfile**: `quant/package.json` + `quant/package-lock.json`
  (guarded by `.claude/hooks/protect-lockfiles.py` and `.agents/hooks/pre_tool_guard.py`).
- **Served at `/quant/` via `dist/quant/`**: Production deploys merge
  `quant/dist/` into `release/dist/quant/` inside `.github/workflows/deploy.yml`
  (including `quant/public/.htaccess` for SPA deep-link rewrites). Existing
  `/quant.html` links in Portfolio, Admin, and Hunter 301-redirect cleanly via
  `frontend/.htaccess` Rule 1 to `/quant` → `/quant/`.
- **Service Worker Isolation**: `frontend/sw.js` explicitly bypasses `/quant`,
  `/quant/*`, and `/quant.html` so the portfolio PWA worker never intercepts
  Quant navigations or caches Quant documents in `rj-portfolio-*`.
- **Enforced Boundaries**: ESLint `no-restricted-imports` / `no-restricted-syntax`,
  `quant/scripts/check-boundaries.mjs`, `scripts/tests/build.test.js`, and
  `.claude/rules/quant-frontend.md` (mirrored in `.agents/rules/quant-frontend.md`)
  block cross-product imports, portfolio/Quant CSS leakage, unsafe DOM sinks,
  and unapproved third-party origins (ADR-016).

---

## Directory Layout & Route Map

```
quant/
├── index.html                   # Strict CSP, noindex/nofollow, no inline scripts
├── public/
│   ├── quant-prepaint.js        # External first-paint dark/light theme script
│   └── .htaccess                # Apache SPA fallback + no-cache HTML / immutable assets
├── scripts/
│   ├── check-budget.mjs         # Enforces <= 120 KiB JS / <= 25 KiB CSS gzip & lazy ECharts
│   └── check-boundaries.mjs     # Static + built separation, CSP, XSS-sink & ADR-016 checks
├── src/
│   ├── api/                     # client.ts, auth.ts, queries.ts, ops-queries.ts, messages.ts, types.ts, JobTrackerContext.tsx
│   ├── auth/                    # AuthContext.tsx, StepUpContext.tsx
│   ├── components/
│   │   ├── charts/              # echarts-core.ts, ChartCard.tsx, QuantCharts.tsx (lazy chunk)
│   │   ├── quant/               # ParamsFormFields, UniversePicker, LimitsAndRiskPanels, PreregistrationView, B2DiagnosticsView
│   │   └── ui/                  # Owned Radix UI + TanStack Table primitives
│   ├── layout/                  # AppShell.tsx, CommandPalette.tsx
│   ├── lib/                     # analytics.ts, portfolio-limits.ts, params-schema.ts, format.ts, theme.ts, csp-style-singleton.ts
│   ├── pages/                   # Route pages (all lazy-loaded in App.tsx)
│   ├── styles/                  # tokens.css (--q-*), global.css
│   └── test/                    # 13 Vitest + vitest-axe suites
└── e2e/                         # 5 Playwright Chromium E2E specs (11 tests)
```

### Routes (`basename="/quant"`)

| Path | Page Module | Purpose |
| :--- | :--- | :--- |
| `/` | `OverviewPage.tsx` | Kill Switch, Worker Heartbeat & Snapshot strip, 5 KPI tiles, Deployment cards, Recent Risk Events |
| `/deployments` | `DeploymentsPage.tsx` | Stage-filtered deployments `DataTable` |
| `/deployments/:id` | `DeploymentWorkspacePage.tsx` | Guided 5-step Lifecycle Rail, Readiness blockers, in-place `PATCH` editing, Limits/Risk, Pre-registration, Backtest/Holdout, Lifecycle actions |
| `/new` | `NewDeploymentPage.tsx` | 4-step Creation Wizard (`Template → Parameters → Universe → Review & Create`) → redirects to `/deployments/:id` |
| `/backtests` | `BacktestsPage.tsx` | Multi-deployment Single / Walk-Forward / Combined queue into `JobTracker` + runs history & 2–4 run compare handoff |
| `/validation`, `/validation/:runId` | `ValidationPage.tsx` | 5-tab Tearsheet: Summary & Gates, Performance & Curves, Sensitivity (B3), 78/78 B2 Diagnostics, Pre-Reg & One-Time Holdout |
| `/compare` | `ComparePage.tsx` | URL-synced `?runs=id1,id2,...` (2–4 runs) Base-100 overlay, Headline + B2 diff table with deltas vs Run #1, CSV export |
| `/paper` | `PaperPage.tsx` | Paper Account Equity/Cash & Drawdown charts, Netted Exposure by Ticker, Allocations by Deployment, Orders, Fills, Deployment NAV |
| `/risk` | `RiskPage.tsx` | Account Dollar Limits, 25-row C2 Portfolio Risk Matrix (directional + tightening-only validation), Risk Budgets, 200-row Risk Events ledger |
| `/data` | `DataPage.tsx` | Latest Snapshot + inert issues/row counts, Worker Heartbeat, Recent 20 Snapshots, Instrument Reference Explorer (`?q=`) |
| `/alerts` | `AlertsPage.tsx` | Open/All & P1–P3 filter, inert details accordion, Admin Acknowledge with note updating live badge count |

---

## Auth, RBAC, Step-Up & Wire Contracts

- **API Base Resolution (ADR-008)**: Resolved at runtime from
  `window.location.hostname` in `quant/src/api/auth.ts` (`https://rjasti.com/api`
  in production, `https://staging-api.rjasti.com` on staging, `/api` via Vite
  proxy in local dev) — zero build-time API URL configuration.
- **Same-Origin SSO & Native Login + 2FA**: Reads and rotates `rj_access_token`
  / `rj_refresh_token` in `localStorage` with `navigator.locks` single-flight
  refresh deduplication and cross-tab `storage` logout sync. Unauthenticated
  visitors see a native Password + 2FA (6-digit TOTP or 10-char Crockford
  recovery code) sign-in screen; burned single-use `pre_auth_token`s are cleared
  on HTTP refusal while preserved on transient network failure.
- **404-When-Off & ADR-037 RBAC**: `AccessGate` probes `/auth/me` and
  `/quant/overview`. A `403` or `404` (`QUANT_ENABLED=false`) renders a neutral
  `"Quant is not available"` screen without leaking feature state. Admin receives
  full desk access; superusers granted `quant` receive `isResearchOnly = true`
  with an explicit banner, read-only Kill Switch / Limits / Risk Matrix /
  Budgets / Alerts, and suppressed trading lifecycle controls. Direct
  `quantSend()` calls emit centralized revocation/404 events so mid-session
  permission removal or feature shutdown evicts cached private data immediately.
- **Step-Up Re-Authentication (`StepUpContext.tsx`)**: On `403 step_up_required`
  for admins, opens the password + 6-digit TOTP modal (`POST /quant/step-up`),
  retries the protected mutation once, clears credentials on close/cancel, and
  never opens for research-only superusers.
- **Typed Backend Parity**:
  - `quant/src/api/types.ts` mirrors `server/schemas/quant.py`.
  - `quant/src/api/ops-queries.ts` isolates PR 4 read queries into lazy route
    chunks so initial JS stays `<= 120 KiB` gzipped.
  - `quant/src/lib/analytics.ts` unwraps real worker `sensitivity.plateau`
    (`protocol.py`) and `holdout.metrics.summary` (`research.py`) payloads and
    maintains 78/78 parity with `server/quant_worker/engine/metrics.py:B2_KEYS`.
  - `quant/src/lib/portfolio-limits.ts` mirrors all 25 C2 directional and
    tightening-only bounds from `server/quant_worker/alloc/policy.py` and
    `server/services/quant/limits.py`.
  - `ValidationPage.tsx` (`getValidationPollInterval`) polls unsettled runs
    every 3 s while healthy and halts immediately on query error.

---

## Security, CSP & Bundle Budgets

- **Strict CSP (`quant/index.html`)**:
  `default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self' https://rjasti.com https://staging-api.rjasti.com`
  (loopback origins are injected only during `vite serve` and never shipped).
- **Zero Runtime `<style>` Injection**: Radix's `react-style-singleton` is
  aliased to `quant/src/lib/csp-style-singleton.ts` (no-op) with static scroll
  lock rules in `global.css`, and ECharts uses `CanvasRenderer` exclusively.
- **XSS & Export Hardening**: Zero `dangerouslySetInnerHTML`, `innerHTML`,
  `outerHTML`, `document.write`, or `eval`. All CSV exports neutralize leading
  formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`, CWE-1236) and immediately
  revoke Blob URLs.
- **Budgets (`quant/scripts/check-budget.mjs`)**: Initial JS `<= 120 KiB` gzip,
  initial CSS `<= 25 KiB` gzip, and `charts-echarts` strictly excluded from
  `quant/dist/index.html`.

---

## Local Development, Build & Quality Gates

```bash
# Development server (http://localhost:5173/quant/, proxies /api -> http://127.0.0.1:8000)
npm --prefix quant run dev

# Full quality gate suite (matches CI job `quant-frontend-check`)
npm --prefix quant run typecheck
npm --prefix quant run lint
npm --prefix quant test
npm --prefix quant run build
npm --prefix quant run check:budget
npm --prefix quant run check:boundaries
npm --prefix quant run test:e2e
```
