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
│   ├── images/quant-hero-bg.jpg # First-party access-gate trading backdrop ('self', ADR-016)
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
│   ├── layout/                  # AppShell.tsx, CommandPalette.tsx, nav.ts
│   ├── lib/                     # analytics.ts, portfolio-limits.ts, params-schema.ts, format.ts, glossary.ts, theme.tsx, csp-style-singleton.ts
│   ├── pages/                   # LoginPage.tsx + lazy LoginScreenView.tsx & lazy route pages
│   ├── styles/                  # tokens.css (--q-*), global.css
│   └── test/                    # 13 Vitest + vitest-axe suites (91 tests)
└── e2e/                         # 5 Playwright Chromium E2E specs (11 tests)
```

- **Workspace Shell (`AppShell.tsx`, `CommandPalette.tsx`, `lib/theme.tsx`)**:
  Full-width sticky top `<header>` (`h-14`) housing the static
  `Q · Quant / Research Desk` brand block (never opens, closes, or shifts with
  the sidebar), `Paper trading only` badge, `Kill switch` status, `Worker`
  heartbeat (`<= 180s`), open-alerts pill, `Search ⌘K` (WAI-ARIA 1.2
  `role="combobox"` + `role="listbox"` / `role="option"` with `ArrowDown` /
  `ArrowUp` / `Home` / `End` / `Enter` navigation), `Jobs` popover, Dark/Light
  theme toggle, and Account menu. Below-header desktop sidebar (`lg+`) exposes
  a bottom-left `Sidebar control` Radix `DropdownMenu.RadioGroup` persisting
  `localStorage.quant_sidebar_mode` (`"expanded" | "collapsed" | "hover"`,
  default `"hover"` reserving a `w-14` rail without reflowing `<main>` or
  ECharts canvases while overlaying `w-60` on pointer hover, `focus-within`, or
  open menu). `<TooltipProvider>` mounts inside lazy `AppShell` with
  `glossary.ts` definitions (`DSR`, `PSR`, `PBO`, `MinTRL`, `CDaR`, `Ulcer`,
  `Lo Sharpe`, `NW t-stat`, `Hindsight selected`, `Ramp`, `Internal cross`) and
  zero leaked internal spec codes.

### Routes (`basename="/quant"`)

| Path | Page Module | Purpose |
| :--- | :--- | :--- |
| `/` | `OverviewPage.tsx` | Kill Switch, Worker Heartbeat & Snapshot strip, 5 clickable KPI tiles, Deployment cards (`verdict_state`), Recent Risk Events |
| `/deployments` | `DeploymentsPage.tsx` | Stage-filtered deployments `DataTable` with click-to-open rows and `VerdictBadge` (`verdict_state`) |
| `/deployments/:id` | `DeploymentWorkspacePage.tsx` | Guided 5-step Lifecycle Rail (`1. Configuration → 2. Pre-Registration → 3. Backtest & Holdout → 4. Limits & Risk → 5. Lifecycle & Activation`), actionable `ReadinessList` jump buttons, unsaved-edit step-switch confirmation, duplicate `config_hash` preview, universe/broker checks, `PreregistrationView` (`return_risk.sharpe` + `drawdown.max_dd` default & searchable B2 metric chip picker), `family_holdout`/`source_holdout` notices, and admin `override_reason` activation flow |
| `/new` | `NewDeploymentPage.tsx` | 4-step Creation Wizard (`Template → Parameters → Universe → Review & Create`) with starter pairings, duplicate `config_hash` preview, and universe/broker checks → redirects to `/deployments/:id?step=prereg` |
| `/backtests` | `BacktestsPage.tsx` | Multi-deployment Single / Walk-Forward / Combined queue (2–10 cap, un-preregistered draft guard with `Pre-register →` link) into `JobTracker` + runs history & 2–4 run compare handoff |
| `/validation`, `/validation/:runId` | `ValidationPage.tsx` | `?tab=`-synced 5-tab Tearsheet: workspace back-link, `data_quality` & `snapshot.warnings` notices, gate counts + `Failed only` filter, Curves, Sensitivity, 78/78 Diagnostics, Pre-Reg vs. achieved metrics & `family_holdout`/`source_holdout` notices |
| `/compare` | `ComparePage.tsx` | URL-synced `?runs=id1,id2,...` (2–4 runs) Base-100 overlay, `Same deployment` filter, tearsheet header links, Headline + B2 diff table with `higherIsBetter` deltas vs Run #1, CSV export |
| `/paper` | `PaperPage.tsx` | Paper Account Equity/Cash & Drawdown charts, Netted Exposure by Ticker, Allocations by Deployment, Orders, Fills, Deployment NAV |
| `/risk` | `RiskPage.tsx` | Account Dollar Limits, 25-row C2 Portfolio Risk Matrix (directional + tightening-only validation), Risk Budgets, 200-row Risk Events ledger (deployment names + detail disclosure) |
| `/data` | `DataPage.tsx` | Latest Snapshot + `SnapshotOut.tickers`-formatted issues/row counts, Worker Heartbeat (`<= 180s`), Recent 20 Snapshots, Instrument Reference Explorer (`?q=` + starter ticker chips) |
| `/alerts` | `AlertsPage.tsx` | Open/All & P1–P3 filter, deployment-name resolution + inert details disclosure, Admin Acknowledge with note updating live badge count |

---

## Auth, RBAC, Step-Up & Wire Contracts

- **API Base Resolution (ADR-008)**: Resolved at runtime from
  `window.location.hostname` in `apps/quant/src/api/auth.ts` (`https://rjasti.com/api`
  in production, `https://staging-api.rjasti.com` on staging, `/api` via Vite
  proxy in local dev) — zero build-time API URL configuration.
- **Same-Origin SSO & Split-Screen Access Gate (`LoginPage.tsx` + `LoginScreenView.tsx`)**:
  Rotates `rj_access_token` / `rj_refresh_token` in `localStorage` with
  `navigator.locks` single-flight refresh and cross-tab `storage` logout sync.
  Unauthenticated and gate states render a headerless (`no <header>`)
  full-viewport 50–50 split gate (`lg:grid-cols-2`, stacked below `lg`): left
  50% dark showcase over self-hosted `/quant/images/quant-hero-bg.jpg` (`'self'`,
  ADR-016) with `Q · QUANT` emblem, tagline, `Paper trading only` badge, and
  footer; right 50% clean surface with `aria-hidden` finance corner line-art
  motifs, floating theme toggle, and Password + 2FA (TOTP or 10-char Crockford
  recovery code) sign-in. `LoginScreenView` is lazy-loaded via `React.lazy`;
  burned `pre_auth_token`s clear on HTTP refusal and persist across transient
  network errors.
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
  (`117.2 KiB / 120 KiB`), initial CSS `<= 25 KiB` gzip (`9.1 KiB / 25 KiB`),
  and `charts-echarts` strictly excluded from `apps/quant/dist/index.html`
  (`LoginScreenView`, `AppShell` `<TooltipProvider>`, `glossary.ts`, and
  `ops-queries.ts` remain isolated in lazy chunks).

---

## Local Development, Build & Quality Gates

Automated coverage spans **13 Vitest unit/accessibility files (91 tests)** and
**5 Playwright Chromium E2E spec files (11 tests)**.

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
npm --prefix apps/quant run test:e2e
```

`typescript-language-server` is an exact dev dependency for editor diagnostics and
ships in no bundle; a Claude Code cloud session installs Quant's packages and links
it into `~/.local/bin` (`.claude/hooks/session-start.sh`) so TypeScript errors
reach the agent.
