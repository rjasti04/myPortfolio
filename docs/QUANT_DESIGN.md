# Quant Design System

Visual identity, semantic tokens, typography, component standards, charting
rules, and accessibility guarantees for the standalone Quant frontend under
`quant/` ([ADR-038](ADR.md)).

Quant and the portfolio website (`frontend/`) are two separate products with
independent design systems. Quant never imports portfolio stylesheets, tokens
(`--glass-*`, `--card-bg`, `--accent-fill`, `body.dark-theme`), or `.admin-` /
`.hunter-` selectors (`quant/scripts/check-boundaries.mjs` enforces this on
every build).

---

## Brand & Visual Direction

- **Identity**: Institutional quantitative research and paper-trading desk.
- **Foundation**: Dark-default navy/slate canvas (`#090d16` / `#0f1624`) with
  crisp 1px hairlines, disciplined sky/blue/emerald/rose/amber accents, high
  information density, and zero decorative gradients or glassmorphism.
- **Independent Light Mode**: Full high-contrast light palette toggled via
  `[data-quant-theme="light"]` on `<html>`, persisted in
  `localStorage.quant_theme` (`"dark"` default). First-paint theme application
  is handled by `quant/public/quant-prepaint.js` (external script, CSP-safe)
  with zero coupling to the portfolio's `theme` key or `body.dark-theme`.
- **Honest Operational Framing**: Persistent `Paper trading only` badge in the
  shell and paper-ledger views; missing or unrecorded metrics render `—` or
  explicit empty states instead of invented zeros.

---

## Semantic Design Tokens (`quant/src/styles/tokens.css`)

All Quant CSS custom properties are namespaced `--q-*` and mapped into Tailwind
CSS v4 in `quant/src/styles/global.css`. Components consume semantic tokens
exclusively — never raw hex literals.

| Group | Tokens | Dark Default | Light Mode |
| :--- | :--- | :--- | :--- |
| Surfaces | `--q-bg-canvas`, `--q-bg-surface`, `--q-bg-elevated`, `--q-bg-subtle`, `--q-bg-inset`, `--q-bg-overlay` | `#090d16` → `#1b263b` | `#f8fafc` / `#ffffff` / `#f1f5f9` |
| Borders | `--q-border-subtle`, `--q-border-default`, `--q-border-strong` | Slate-400 alpha (`0.14`–`0.38`) | Slate-900 alpha (`0.10`–`0.30`) |
| Text (WCAG AA >= 4.5:1) | `--q-text-primary`, `--q-text-secondary`, `--q-text-muted` | `#f1f5f9`, `#b0bfd4`, `#8496af` | `#0f172a`, `#334155`, `#52637a` |
| Accent | `--q-accent`, `--q-accent-hover`, `--q-accent-fill`, `--q-accent-fill-hover`, `--q-accent-soft`, `--q-accent-border`, `--q-on-accent` | Sky `#38bdf8` / `#0284c7` | Sky `#0369a1` / `#075985` |
| Positive / Negative | `--q-positive*`, `--q-negative*`, `--q-on-negative` | Emerald `#34d399` / Rose `#fb7185` | Emerald `#047857` / Rose `#be123c` |
| Warning / Info / Violet | `--q-warning*`, `--q-info*`, `--q-violet*` | Amber `#fbbf24`, Blue `#60a5fa`, Violet `#a78bfa` | Amber `#b45309`, Blue `#1d4ed8`, Violet `#6d28d9` |
| Charts | `--q-chart-1`..`5`, `--q-chart-dd`, `--q-chart-grid`, `--q-chart-axis`, `--q-heat-0`..`4` | High-contrast dark palette | High-contrast light palette |
| Radii | `--q-radius-xs` (`4px`), `-sm` (`6px`), `-md` (`8px`), `-lg` (`10px`), `-full` | Same | Same |
| Motion | `--q-duration-fast` (`120ms`), `--q-duration-base` (`180ms`), `--q-ease-standard` | Disabled under `prefers-reduced-motion` | Same |
| Z-Index | `--q-z-sticky` (`20`) → `--q-z-sidebar` (`30`) → `--q-z-topbar` (`40`) → `--q-z-popover` (`50`) → `--q-z-modal` (`60`) → `--q-z-toast` (`70`) | Same | Same |

---

## Typography & Financial Formatting

- **Self-Hosted Variable Fonts (ADR-016)**: `@fontsource-variable/inter`
  (`--q-font-sans`) and `@fontsource-variable/jetbrains-mono` (`--q-font-mono`),
  bundled locally with zero Google Fonts or external CDN requests.
- **Tabular Numerals**: `.q-num` sets `font-family: var(--q-font-mono)` and
  `font-variant-numeric: tabular-nums` on every financial figure, date, ratio,
  count, and identifier so columns align cleanly without layout jitter.
- **Deterministic Formatters (`quant/src/lib/format.ts`, `quant/src/lib/analytics.ts`)**:
  - Currency (`fmtMoney`), percentages (`fmtPct`, `fmtSignedPct` with explicit
    `+`/`−` sign), basis points (`fmtBps`), fixed decimals (`fmtNum`), age
    (`fmtAge`), dates (`fmtDate`), and acronym-aware labels (`humanize`: ADV,
    API, ATR, CAGR, DSR, ETF, IC, NAV, NW, OAT, PBO, PSR, SPY, VaR, CVaR).
  - Non-color-only state encoding: every financial sign, verdict, stage,
    severity (`P1`/`P2`/`P3`), and gate pass/fail combines color with explicit
    text labels, icons, signs, or dash/border patterns.

---

## Reusable Component Library (`quant/src/components/ui/`)

Owned Radix UI + TanStack Table primitives styled strictly on `--q-*` tokens:

- **Layout & Data Display**: `Card` (`CardHeader`, `CardContent`), `MetricCard`,
  `Badge` (`StageBadge`, `VerdictBadge`, `SeverityBadge`, `HindsightBadge`),
  `DataTable` (TanStack Table v8 with search, sorting, column visibility,
  compact/comfortable density persisted in `localStorage.quant_density`,
  pagination, sticky headers, and CWE-1236 formula-safe CSV export).
- **Controls & Overlays**: `Button`, `Select` (Radix Select with auto `useId()`),
  `Switch` (Radix Switch with auto `useId()`), `Tabs`, `Tooltip`, `Dialog`,
  `ConfirmDialog`, `Drawer`, `Toast` (bottom-center stack so header and footer
  CTAs are never obscured).
- **Quant Workflow & States**: `LifecycleStepper` (guided Deployment Workspace
  rail), `ReadinessList` (human-readable A11 blocker checklist), `EmptyState`,
  `LoadingState`, `ErrorState` (with Retry action), and `InlineAlert`.

---

## Charting & Visualization Standards (`quant/src/components/charts/`)

- **Engine**: Tree-shaken `echarts/core` (`LineChart`, `BarChart`,
  `HeatmapChart`, `CanvasRenderer`) isolated in a lazy async chunk (`charts-echarts`).
- **Theme Reactivity & Lifecycle**: `ChartCard` reads live `--q-*` variables
  via `readChartPalette(theme)` on mount and whenever `quant_theme` toggles,
  resizes via `ResizeObserver`, and disposes cleanly on unmount.
- **XSS-Safe Tooltips**: Every tooltip uses `buildTooltipNode()` built with
  `document.createElement()` and `.textContent` exclusively (never returning
  raw HTML strings to ECharts).
- **Accessibility & Export**: Every chart ships with a PNG export button
  (`getDataURL`, sanitized filename), a plain-language summary caption, and a
  collapsible `<details>` data table containing all plotted values. Multi-series
  lines encode series by stroke dash pattern as well as color; 2D sensitivity
  heatmaps print cell values and mark sub-threshold cells with dashed outlines
  and `*`; tornado bars explicitly append `(FAILED)` to failing sweeps.

---

## Responsive Layout & Accessibility (WCAG 2.2 AA)

- **Viewports Verified in Playwright E2E**: Desktop (`1440px`), Laptop
  (`1280px`), Tablet (`768px`), and Mobile (`390px` with slide-over navigation
  drawer and horizontal table scrolling).
- **Keyboard & Focus**: Full keyboard traversal (`Cmd+K`/`Ctrl+K` Command
  Palette, Radix roving tabindex for tabs/selects/menus, modal focus trapping
  and return), `:focus-visible` outlines surviving Windows High Contrast
  (`@media (forced-colors: active)`), and `prefers-reduced-motion: reduce`
  suppressing animations/transitions.
- **Automated Auditing**: All pages (including `LoginPage`, `AppShell`,
  `OverviewPage`, `DeploymentsPage`, `DeploymentWorkspacePage`,
  `NewDeploymentPage`, `BacktestsPage`, `ValidationPage`, `ComparePage`,
  `PaperPage`, `RiskPage`, `DataPage`, `AlertsPage`) and open portal overlays
  (`Dialog`, `ConfirmDialog`, `Drawer`) are audited with `vitest-axe` in both
  dark and light themes (`quant/src/test/a11y.test.tsx`).
