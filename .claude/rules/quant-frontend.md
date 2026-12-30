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

The design is **Signal Box**: a strategy travels one railway line from an idea to
paper trading, and a signal guards every step. `docs/QUANT_DESIGN.md` has the detail.

- **Colour**: every colour is a `--q-*` token with a dark and a light value in
  `tokens.css`; a component never holds one. Dark is the default (`#0e1814` canvas,
  `#e9f0e6` ink), light is `#cbd6c8` and `#121c17`. `design-system.test.ts` computes
  the contrast of each pair, so add a new pair to its list.
- **Type**: self-hosted Barlow for text, Barlow Semi Condensed (`.q-display`) for
  headings, navigation, buttons, labels and figures. Six sizes, none under 14px.
  Sentence case. Every amount, ratio, date and hash has tabular numerals (`.q-num`).
- **Shape**: square corners, flat panels, no panel inside a panel, a shadow only on a
  layer that floats, a 2px ink border on a control.
- **Signature**: `components/ui/Signals.tsx`. The four states (`clear`, `wait`, `stop`,
  `idle`) each have a shape, a colour and words. The five steps are always `Set up`,
  `Write it down`, `Test`, `Money limits` and `Start`; their state and next action come
  from `lib/pipeline.ts` alone.
- **Layout**: one masthead with six pages and no sidebar, a drawer below 1024px, and
  `SectionNav` for Results and for Data and alerts. No page scrolls sideways.
- **Say what is in the way**: a locked button is dashed, its label or the list beside it
  gives the reason, and each reason links to the page that clears it. `?returnTo=` stays
  allowlisted.
- **Words**: text on screen says "strategy", never "deployment"; no step code, spec code
  or ADR number shows. `ui-copy.test.ts` enforces it. Plain names for server keys live in
  `lib/gates.ts`, `portfolio-limits.ts`, `risk-words.ts` and `run-words.ts`.
- **Never colour alone**: every delta, verdict, stage, severity, signal and chart series
  also has a sign (`+`/`−`), shape, icon, label or dash pattern.
- **Paper only**: never remove the persistent `Paper trading only` plate or add a
  live-trading control.
- **Charts**: tree-shaken Apache ECharts (`echarts/core`, Canvas, lazy chunk) coloured
  from the tokens, one scale per axis, each with a PNG export and a `<details>` table.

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
npm --prefix apps/quant run test:e2e   # cloud session: CHROMIUM_PATH=/opt/pw-browsers/chromium
```
