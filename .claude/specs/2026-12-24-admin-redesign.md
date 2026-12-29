# Technical Specification: Admin React Visual Redesign ("Broadcast Control / Signal Desk")

**Date**: 2026-12-24
**Status**: Superseded by `.claude/specs/2026-12-29-admin-instrument.md`
**Related Intent**: `.claude/intents/2026-12-24-admin-redesign.md`
**Target Audience**: Owner, Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | Every existing feature, tab, ADR-037 permission rule, session invariant, label, and API path is preserved unchanged | `apps/admin` unit suite + `test_admin_app_labels_contract.py` + `test_frontend_api_contract.py` |
| R2 | Production SPA, backend, `shared/`, sibling apps, and deploy workflow are untouched | `git diff origin/main -- frontend server shared apps/hunter apps/quant apps/portfolio .github/workflows/deploy.yml` is empty |
| R3 | Design tokens live exclusively in `apps/admin/src/styles/`; light and dark define identical token sets and zero colour literals appear elsewhere in `src/` or `index.html` | `tests/unit/tokens.test.ts` |
| R4 | Both light and dark palettes meet WCAG 2.2 AA (normal text ≥ 4.5:1, control borders & chart series ≥ 3:1) with zero serious/critical axe findings across every tab and modal/menu | `test:e2e` and `test:visual` axe checks in light and dark |
| R5 | Self-hosted latin-subset `.woff2` fonts (IBM Plex Sans 400/500/600/700 + IBM Plex Mono 400/500) live under `apps/admin/src/assets/fonts/`, are emitted hashed under `/admin/assets/`, and load with zero third-party requests or `<style>` elements (ADR-016) | `tests/built/page.test.ts` and `test:visual` (`document.fonts`) |
| R6 | Broadcast Control shell: dark instrument left rail (`≥1024 px`) with grouped tabs and footer controls, slim top utility bar (`WindowPicker`, `Updated`, `Refresh`), and `<1024 px` dark top bar + utility bar + fixed bottom nav bar with `"More"` dialog when `tabs.length > 4` | `frame.test.tsx`, `tabs.test.tsx`, `window.test.tsx`, `e2e/tabs.spec.ts`, `test:visual` |
| R7 | Raised panels, telemetry-bezel KPI tiles (`Stat`), recessed DOM charts (`Columns`, `Bars`, `Split`) with text/assistive equivalents, scannable tables (`Table`), and severity-striped Log/Inbox streams | Unit tests, E2E tests, and visual review of all 24 screenshots |
| R8 | Responsive from 360 px / 375 px up with zero sideways page overflow; wide tables scroll inside their own keyboard-focusable region | `e2e/tabs.spec.ts` (360 px) and `test:visual` (375 px & 1280 px) |
| R9 | Purposeful micro-motion only, fully disabled under `prefers-reduced-motion: reduce` | `src/styles/app.css` reduced-motion rule + CSS review |
| R10 | Explicit bundle ceilings held: JS ≤ 360 KiB, CSS ≤ 40 KiB (raised from 32 KiB for `@font-face`, rail, elevation, and chart/table styles), HTML ≤ 2 KiB, per-tab ≤ 40 KiB, total `.woff2` fonts ≤ 160 KiB | `npm --prefix apps/admin run check:budget` |
| R11 | App boundaries remain intact (`apps/admin` imports only itself, `shared/`, and npm packages) | `npm --prefix apps/admin run check:boundaries` |
| R12 | Permanent `test:visual` script captures all 6 tabs × light/dark × 375 px / 1280 px (24 PNGs) against the built app with mocked APIs, blocks outbound hosts, and asserts zero errors, zero overflow, fonts loaded, and zero axe violations | `npm --prefix apps/admin run test:visual` |
| R13 | Only the 3 tests tied to replaced markup/font assertions are updated (`tests/built/page.test.ts`, `tests/unit/tabs.test.tsx`, `e2e/tabs.spec.ts`) | `git diff` of test files |
| R14 | Docs, formatting, UI standards, and agent config remain green | `npm run format:check`, `check_ui_standards.py`, `check_docs.py --fix --show-tokens`, `check_agent_config.py` |

---

## 1. Structure & Boundaries

All redesign changes stay inside `apps/admin/` (plus `docs/TESTING.md` and this intent/spec pair):

```text
apps/admin/
  src/assets/fonts/   latin-subset IBM Plex Sans (400/500/600/700) & IBM Plex Mono (400/500) .woff2
  src/styles/         tokens.css (light + dark Broadcast Control palette & elevation), app.css (@font-face + theme)
  src/app/            Shell.tsx (rail + utility bar + mobile bottom bar), window.tsx, Gate.tsx, notices.tsx
  src/ui/             Mark, Layout, Figures, Chart, Table, Button, Tag, Field, Switch, Dialog, Sheet, States, Menu
  src/tabs/           Visual class polish across overview, visitors, users, inbox, theme, logs (no behavioural change)
  scripts/            check-budget.mjs (CSS 40 KiB, FONTS 160 KiB), visual-capture.mjs (test:visual)
```

No files in `shared/`, `frontend/`, `server/`, `apps/hunter/`, `apps/quant/`, `apps/portfolio/`, or `package-lock.json` are modified.

## 2. API Contract & Schemas

Unchanged. Zero endpoints added, removed, or modified.

## 3. Database Schema & Migration Plan

None.

## 4. Test Update Inventory

Only three existing test files assert markup or font absence that this redesign intentionally changes:

| File | Previous assertion | Updated assertion |
| :--- | :--- | :--- |
| `apps/admin/tests/built/page.test.ts` | Asserts CSS has no `@font-face` / `url(...)` and dist has zero font files | Asserts every CSS `url(...)` points strictly to `/admin/assets/` and every emitted font is a hashed `.woff2` under `/admin/assets/` (matching `apps/hunter`) |
| `apps/admin/tests/unit/tabs.test.tsx` | Asserts mobile `<LazyMenu>` button `"Admin sections: Visitors"` | Uses `onPhone()` to assert the `<1024 px` bottom nav bar + `"More"` dialog navigating to `Logs` |
| `apps/admin/e2e/tabs.spec.ts` | On `isMobile`, clicks `"Admin sections: Overview"` dropdown | On `isMobile`, opens the bottom nav `"More"` dialog, checks axe accessibility, and navigates to `Logs` |

## 5. Design — Broadcast Control / Signal Desk

**Subject.** A broadcast master-control desk: calm, calibrated instruments built to surface anomalies at a glance without visual noise. Inspired by Swiss/Braun studio hardware — matte instrument bays, crisp bezels, disciplined signal indicators, and engineered typography.

- **Surfaces & Depth.** Warm stone canvas (`#f4f3ef`) in light mode and matte charcoal (`#101215`) in dark mode. Panels lift off the canvas on crisp matte surfaces (`#ffffff` / `#171a1f`) with subtle two-layer ambient elevation (`--panel-shadow`), hairline borders (`--line`), and a delicate top-edge sheen in dark mode. Charts, filter tracks, and inspection drawers sit inside recessed wells (`--sunken`, `#eae8e1` / `#12151a`).
- **Instrument Chassis (Rail & Mobile Frame).** A dark matte graphite chassis (`#15191f` light / `#0b0d11` dark) frames navigation in both themes: a `240 px` fixed left sidebar rail at `≥1024 px` (brand header, grouped navigation with `3 px` Signal Teal active bar, footer controls) and a compact sticky top bar + fixed bottom navigation bar below `1024 px` (primary tabs + `"More"` dialog when `tabs.length > 4`). A slim sticky top utility bar over the workspace carries `WindowPicker`, `Updated`, and `Refresh`, eliminating the previous double-row header.
- **Colour Discipline (WCAG 2.2 AA in both themes).** Every colour has one job:
  - **Signal Teal / Petrol** (`--accent`): active nav, keyboard focus ring, primary actions, data series 1 (`#0d6e6e` light / `#117f7d` dark; `#2dd4bf` on-rail indicator & dark accent text).
  - **Emerald** (`--good`): live heartbeat, healthy state, emailed, 2FA on, positive deltas.
  - **Amber Ochre** (`--warn`): caution, sending/pending, sensitive permissions, `WARN` log rows.
  - **Vermilion** (`--bad`): errors, failures, destructive actions, negative deltas, `ERROR` log rows.
  - **Chart Series**: Signal Teal (`--series-1`), Steel Cobalt (`--series-2`), Burnished Amber (`--series-3`), Slate Pewter (`--series-4`), all ≥ 3.7:1 on `--sunken`.
- **Typography.** Self-hosted latin-subset `.woff2` files under `apps/admin/src/assets/fonts/` (`font-display: swap`):
  - **IBM Plex Sans** (400, 500, 600, 700) for UI, section titles, and tabular KPI numerals.
  - **IBM Plex Mono** (400, 500) for IPs, URLs, hex codes, request IDs, stack traces, log lines, and right-aligned chart counts.
- **Signature Ornament — Telemetry Bezel & Calibrated Instruments.**
  - **KPI Tiles (`Stat`)**: Elevated cards with a crisp `2 px` top signal bezel (`--accent` default, `--good` when Live now > 0), uppercase micro-label, bold tabular headline figure, pulsing emerald live ring when `isLive`, and pill-framed delta badges carrying both sign and tone.
  - **Overview Charts**: DOM-drawn `Columns` inside a recessed plot well with dashed horizontal gridlines, vertical crosshair guide rail on hover/focus, and floating high-contrast readout pill; `Bars` with recessed pill tracks and monospace counts; `Split` with segmented meter bar and aligned legend.
  - **Scannable Tables & Streams**: Uppercase micro-headers, subtle alternating row tint and clear hover/selected state, and `3 px` left severity/state stripes on `Logs` rows and `Inbox` messages.
- **Motion.** Subtle micro-transitions (`150 ms` ease-out) on hover, switches, disclosure chevrons, sheet slide-in, and the live heartbeat indicator — disabled under `@media (prefers-reduced-motion: reduce)`.

## 6. Security & Rate Limiting Review

- [x] Zero third-party asset origins; CSP `font-src 'self'`, `style-src 'self'`, zero `<style>` elements (ADR-016).
- [x] Zero raw HTML sinks; Inbox fields, GeoJS locations, and log lines remain React text.
- [x] Theme preview colours reach CSS custom properties only after `isHexColor` validation.
- [x] Session gate, ADR-037 tab filtering, and request rates unchanged.
- [x] Read-only `security-reviewer` run before verification.

## 7. Verification Map

| ID | Gate | Command |
| :--- | :--- | :--- |
| R1, R3, R6, R7, R13 | Unit, typecheck, lint | `npm --prefix apps/admin run typecheck && npm --prefix apps/admin run lint && npm --prefix apps/admin test` |
| R5, R10, R11 | Build, dist, budget, boundaries | `npm --prefix apps/admin run build && npm --prefix apps/admin run test:dist && npm --prefix apps/admin run check:budget && npm --prefix apps/admin run check:boundaries` |
| R4, R6, R8, R12 | Playwright E2E & Visual (24 PNGs) | `npm --prefix apps/admin run test:e2e && npm --prefix apps/admin run test:visual` |
| R1 | Backend & tooling contracts | `PYTHONPATH=. pytest tests/backend/unit/test_admin_app_labels_contract.py tests/backend/integration/test_frontend_api_contract.py tests/tooling` |
| R2, R14 | Formatting, UI standards, docs | `npm run format:check && python3 scripts/check_ui_standards.py && python3 scripts/check_docs.py --fix --show-tokens && python3 scripts/check_agent_config.py` |
