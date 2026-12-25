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

- **Aesthetic**: Institutional Modern (Koyfin/Linear-grade) — deep slate-navy
  dark surfaces (`#090D16` / `#0F1624` / `#161F32`) and crisp cool-neutral light
  surfaces (`#F8FAFC` / `#FFFFFF` / `#F1F5F9`), 1px hairline borders, restrained
  electric cyan/blue accent, zero glassmorphism or decorative bloat.
- **Typography**: Self-hosted `Inter Variable` (`--q-font-sans`) and
  `JetBrains Mono Variable` (`--q-font-mono`). Every currency, percentage,
  ratio, Sharpe/DSR, quantity, date, and hash uses `.q-num`
  (`font-variant-numeric: tabular-nums`).
- **Never color-only**: Every financial delta, verdict, stage, alert severity,
  and chart series combines color with an explicit sign (`+`/`−`), icon, text
  label, or stroke dash pattern.
- **Paper-only framing**: Never remove the persistent `Paper trading only`
  indicator or introduce live-trading controls.
- **Charting**: Tree-shaken Apache ECharts (`echarts/core`, Canvas renderer,
  lazy-loaded async chunk) with theme-reactive tokens, PNG export, and a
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
