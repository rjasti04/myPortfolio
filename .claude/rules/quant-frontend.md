---
trigger: glob
globs: "apps/quant/**"
description: "Quant's separate design system, CSP and RBAC rules for apps/quant/."
paths:
  - apps/quant/**
---

# Quant Frontend — Design System, Separation & Security Rules (ADR-038)

Quant (`apps/quant/`) is an independent React 19 + TypeScript + Vite 6 product
frontend served at `/quant/` (ADR-038, amending ADR-001 and ADR-035). It owns
its own design system, component library, build, tests, and bundle budget.

## Hard Separation Boundaries

- **Zero cross-product imports**: Nothing under `apps/quant/` may import from
  `frontend/` (`../frontend/...`), and nothing under `frontend/` may import
  from `apps/quant/`. Enforced by ESLint `no-restricted-imports` and
  `apps/quant/scripts/check-boundaries.mjs`.
- **Zero portfolio styling or tokens**: Never link `styles.css`, `admin.css`
  or `fonts.css`. Never reference portfolio CSS variables
  (`--card-bg`, `--glass-sheen`, `--glass-rim`, `--accent-fill`, etc.) or
  classes (`.admin-*`, `.hunter-*`). Every Quant token is namespaced `--q-*`
  in `apps/quant/src/styles/tokens.css`.
- **Independent theme persistence**: Theme state lives in `localStorage` under
  `quant_theme` (`"dark"` default, `"light"` optional) and switches via
  `[data-quant-theme="light"|"dark"]` on `<html>`. Never read or mutate
  `body.dark-theme` or Portfolio's theme customizer keys.

## Design System & Quantitative UX

- **Aesthetic**: **Chartroom** — calibrated nautical-instrument research and paper
  desk built on midnight-navy dark surfaces (`#0C1424` canvas / `#162033` card /
  `#080E1A` inset / `#25344E` hairlines) and WCAG 2.2 AA nautical-daylight light
  surfaces (`#F2F5FA` canvas / `#FFFFFF` card / `#E9F0F8` inset / `#BCCAD9`
  hairlines). Semantic palette: cobalt blue (`#1D8CF8` highlight, `#1570D6`
  filled CTA on dark; `#0B54B3` on light), emerald gain (`#22D38E` / `#066644`),
  international orange loss/danger (`#FF5000` highlight, `#C73B00` filled CTA on
  dark; `#AD3200` on light), and nautical gold paper/warning accent (`#F5C542` /
  `#784F00`). 1px hairline borders, restrained elevation, zero glassmorphism.
- **Typography**: Self-hosted `Space Grotesk Variable` (`--q-font-display`,
  `.q-display` for headings and KPI display figures), `IBM Plex Sans Variable`
  (`--q-font-sans` for body prose and controls), and `JetBrains Mono Variable`
  (`--q-font-mono`). Every currency, percentage, ratio, Sharpe/DSR, quantity,
  date, and hash uses `.q-num` (`font-variant-numeric: tabular-nums`).
- **Layout & Signature Elements**: Full-width **2-Tier Top Pipeline Masthead**
  (utility/safety bar + pipeline-stage navigation bar across `Desk`, `Research`,
  `Execution`, `Ops` with a persistent `+ New strategy` CTA and a `< 1024px`
  slide-over mobile drawer; no desktop sidebar), paired-view sub-navigation for
  `Backtests ↔ Compare` and `Data ↔ Alerts`, the **5-Point Waypoint Rail**
  (`DEF · PRG · TST · CAP · RUN` with distinct non-color SVG geometry plus a
  plain-English `Next:` directive), and the **Split Launchpad Dossier** on
  `/deployments/:id` with contextual blockers and safe allowlisted `?returnTo=`
  round-trip banners.
- **Never color-only**: Every financial delta, verdict, stage, alert severity,
  waypoint state, and chart series combines color with an explicit sign
  (`+`/`−`), distinct geometric marker/icon, text label, or stroke dash pattern.
- **Paper-only framing**: Never remove the persistent `Paper trading only`
  indicator or introduce live-trading controls.
- **Charting**: Tree-shaken Apache ECharts (`echarts/core`, Canvas renderer,
  lazy-loaded async chunk) with Chartroom dark/light tokens, PNG export, and a
  `<details>` accessible data-table fallback beneath every chart.

## Security, CSP & RBAC (ADR-016, ADR-035, ADR-037)

- **Zero third-party asset origins (ADR-016)**: Fonts, icons, and libraries are
  bundled locally. Never load external scripts, stylesheets, fonts, or images.
- **Strict CSP**: `apps/quant/index.html` pins `script-src 'self'`, `style-src 'self'`,
  `font-src 'self'`, `object-src 'none'`, `form-action 'none'` with zero inline
  `<script>` tags and zero runtime CSS-in-JS. Loopback API origins are injected
  only during Vite dev and stripped from production builds.
- **Zero unsafe HTML sinks**: Never use `dangerouslySetInnerHTML`, `innerHTML`,
  `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval`. Render all
  server/user strings as React text nodes.
- **RBAC (ADR-037)**: For research-only superusers (`user.role !== "admin"`),
  show the Research-Access banner and never render trading controls (kill
  switch toggle, activate, pause, stop, limits/risk/budgets editors, alert
  acknowledge, or Step-Up modal).
- **Stealth posture (ADR-035)**: Keep `<meta name="robots" content="noindex, nofollow" />`
  and render the same neutral "Quant is not available" screen on `403` and `404`
  (`QUANT_ENABLED=false`).

## Quality Gates

```bash
npm --prefix apps/quant run typecheck
npm --prefix apps/quant run lint
npm --prefix apps/quant test
npm --prefix apps/quant run build
npm --prefix apps/quant run check:budget
npm --prefix apps/quant run check:boundaries
npm --prefix apps/quant run test:e2e
```
