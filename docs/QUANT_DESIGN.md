# Quant Design System

The look, words and components of the Quant frontend in `apps/quant/`
([ADR-038](ADR.md)). The design is called **Signal Box**.

Quant and the portfolio website (`frontend/`) are two products with two design
systems. Quant never imports portfolio stylesheets, tokens (`--glass-*`, `--card-bg`,
`--accent-fill`, `body.dark-theme`) or `.admin-` / `.hunter-` classes.
`apps/quant/scripts/check-boundaries.mjs` checks this.

---

## The Idea

A strategy travels one railway line from an idea to paper trading, and a signal
guards every step. The page shows where the strategy stands, which signal holds it,
and what to do about it.

- **The line** (`apps/quant/src/lib/pipeline.ts`) has five steps, always with these
  names: **Set up, Write it down, Test, Money limits, Start**. Their ids, which are
  also the `?step=` values, are `config`, `prereg`, `research`, `limits` and
  `lifecycle`. Solid track lies behind the train, dotted track ahead. Shadow is a siding.
- **A signal** (`Semaphore`) shows one of four states. Each has its own shape and its
  own words, so colour is never the only cue:

  | State | Arm | Colour | Words |
  | :--- | :--- | :--- | :--- |
  | `clear` | Raised 45° | Green | clear |
  | `wait` | Level, with a fishtail notch | Yellow | waiting for you |
  | `stop` | Level, with a white stripe | Red | stopped |
  | `idle` | Level and hollow | Grey outline | not reached yet |

- **Overview** leads with how many strategies wait for the user. Each shows its whole
  instruction and one button that opens the step that clears it.
- **A locked button says why.** It has a dashed border and a lock, and the list beside
  it names each thing in the way with a button that goes there.
- **Paper only.** The yellow "Paper trading only" plate is on every page at every width.
- **The sign-in page** is a departure board: "From an idea to paper trading, calling at",
  then Sign in and the five steps, one sentence each. The Sign in row is lit and says where
  the reader stands; the steps ahead have hollow arms. The board is dark in both themes.
- **The logo** (`Logo.tsx`) is a Q made of the line: the ring is track (`--q-track`), and
  the train leaves it as the letter's tail (`--q-accent`), with the name beside it. It is in
  the masthead and on the sign-in page. In the masthead the name is hidden below 640px and
  from 1024 to 1279px, where there is no room, and the link keeps the name "Quant home".
  `apps/quant/public/icon.png` is the same drawing, for the browser's tab.

---

## Words

- Text on screen says "strategy", never "deployment". The API, the routes and the code
  still say `deployment`. `apps/quant/src/test/ui-copy.test.ts` checks every string.
- Making one is called "New strategy" everywhere. No step code and no ADR number appears.
- Standard terms keep their names (Sharpe, CAGR, Max drawdown, Deflated Sharpe) and have
  an entry in `apps/quant/src/lib/glossary.ts`. Titles, help and errors are plain sentences.
- Plain names for server keys live in one place each: `gates.ts` (checks),
  `portfolio-limits.ts` (the 25 portfolio limits), `risk-words.ts` (the risk ledger),
  `run-words.ts` (tests and verdicts) and `api/messages.ts` (errors and locks).
- A figure that was never recorded shows `—` or a sentence that says so.

---

## Tokens (`apps/quant/src/styles/tokens.css`)

Every token is `--q-*`. No other file holds a colour, except `theme.tsx`, which copies the
masthead's two backgrounds into the browser's `theme-color`.
`apps/quant/src/test/design-system.test.ts` reads this file and computes the contrast of
every pair in both themes: 4.5:1 for text, 3:1 for marks (the logo's track included).

| Group | Tokens | Dark (default) | Light |
| :--- | :--- | :--- | :--- |
| Surfaces | `--q-bg-canvas`, `-surface`, `-plate`, `-hover`, `-overlay`, `-masthead` | `#0e1814`, `#16231d`, `#1f2f27` | `#cbd6c8`, `#e3eadf`, `#f6f8f3` |
| Ink and rule | `--q-text-primary`, `--q-text-secondary`, `--q-rule`, `--q-control` | `#e9f0e6`, `#a9b9ae` | `#121c17`, `#3c4a42` |
| Accent (blue) | `--q-accent`, `-strong`, `-soft`, `--q-on-accent` | `#8fc0ff` | `#0b4a94` |
| Tones | `--q-positive`, `--q-negative`, `--q-warning`, each with `-soft` | `#63d193`, `#ff7a6e`, `#ffd566` | `#00663a`, `#b5121b`, `#6b4a00` |
| Signals | `--q-signal-clear`, `-wait`, `-stop`, `-idle` | `#63d193`, `#ffc62b`, `#ff7a6e` | `#00663a`, `#f2b200`, `#b5121b` |
| Track and plate | `--q-track`, `--q-track-ahead`, `--q-plate-paper`, `--q-train-shadow` | `#dfe8dc`, `#6f8879` | `#121c17`, `#67796a` |
| Charts | `--q-chart-1` to `-4`, `--q-heat-0` to `-4` | One set per theme | One set per theme |
| Layers | `--q-z-sticky` `20`, `-topbar` `40`, `-popover` `50`, `-modal` `60`, `-toast` `70` | Same | Same |

- The theme is `[data-quant-theme]` on `<html>`, kept in `localStorage.quant_theme` and
  set before first paint by `apps/quant/public/quant-prepaint.js`.
- The masthead is dark in both themes: `<header data-quant-theme="dark">` puts the dark
  tokens in scope inside it.

---

## Type, Shape and Layout

- **Barlow** sets running text at 16px. **Barlow Semi Condensed** sets headings,
  navigation, buttons, labels and figures (`.q-display`). Both are bundled from
  `@fontsource` (ADR-016). Until they load, a local font set to the same width and height
  stands in (`global.css`).
- There are six text sizes, from 14px to 38px (`@theme` in `global.css`). Nothing is
  smaller than 14px. Sentence case, no wide tracking.
- Every amount, ratio, date and hash has tabular numerals (`.q-num`, tables and `<dl>`).
  Gains and losses carry a `+` or `−` sign.
- Corners are square and panels are flat. A panel never sits inside another panel. Only
  layers that float cast a shadow. A control has a 2px ink border.
- **Masthead** (`AppShell.tsx`): one 64px row with six pages (Overview, Strategies,
  Results, Paper book, Limits, Data and alerts), the paper plate, the trading signal, open
  alerts, jobs, search, theme, account and "New strategy". Below 1024px the pages and
  "New strategy" move into a drawer. There is no sidebar.
- **Second level** (`SectionNav.tsx`): Backtests, Report and Compare under Results; Data
  and Alerts under Data and alerts.
- No page scrolls sideways at 375, 768, 1024 or 1280px. Wide tables scroll inside their
  panel, with the first column pinned below 1024px.

---

## Components (`apps/quant/src/components/ui/`)

| Component | Use |
| :--- | :--- |
| `Signals.tsx` | `Semaphore`, `MiniLine` (a strategy's line in one image), `StepTrack` (the strategy page's steps), `SignalChecks` (a list of conditions) |
| `PageHeader` | One title, one line of help, one row of actions |
| `Card`, `Figures`, `Facts` | A flat panel; large figures; label and value pairs |
| `Badge.tsx` | Stage, verdict, severity and hindsight marks, each an icon and a word |
| `Button` | `primary` (one per view), `outline`, `ghost`, `stop` (red outline) and `danger` (red fill, inside a confirmation) |
| `Field`, `Select`, `Switch`, `FilterBar` | Labelled controls with their hint and error attached |
| `DataTable` | Search, sort, columns, row spacing (`localStorage.quant_density`), pages and a formula-safe CSV (CWE-1236) |
| `Dialog.tsx` | `Dialog`, `ConfirmDialog` and `Drawer`, on Radix |
| `States.tsx`, `Toast.tsx` | Loading, empty and error states, inline notices, toasts at the bottom centre |
| `Tooltip.tsx` | `GlossaryHint`, a button that explains a term |
| `LifecycleStepper` | The four steps of the New strategy page; steps not reached are disabled |
| `Logo` | The mark and the name, as tall as the text around it; `nameClass` hides the name |

`apps/quant/src/components/quant/` holds the parts made of these, such as
`StrategyBoard` (Overview and Strategies) and `ConfigEditor`.

---

## Charts (`apps/quant/src/components/charts/`)

- Tree-shaken `echarts/core` with the Canvas renderer, in a lazy chunk.
- `ChartCard` reads the `--q-*` tokens on mount and when the theme changes, follows its
  container's width and cleans up after itself.
- Every chart has a sentence that says what it shows, a PNG export and a table of its
  values under "Show as a table".
- Lines differ by dash as well as colour, and never share an axis between two scales.
  Heatmap cells print their value; those below the pass mark have a dashed outline and `*`.
- `fmtAxis` never prints the same axis label twice.
- Tooltips are built with `textContent` only.

---

## Accessibility (WCAG 2.2 AA)

- A skip link, a 3px focus ring, `aria-current` on navigation and steps, and targets of at
  least 24px. Buttons are at least 40px high.
- Quick jump (`⌘K` / `Ctrl+K`) is a WAI-ARIA combobox with a listbox.
- Reduced motion is honoured, and forced colours keep the signal shapes.
- `apps/quant/src/test/a11y.test.tsx` runs `vitest-axe` over every page and open dialog in
  both themes.
