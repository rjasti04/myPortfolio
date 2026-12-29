---
trigger: glob
globs: "frontend/**/*.css, frontend/**/*.html, docs/DESIGN.md, docs/design-system.md"
description: "Tokens, surfaces and component specs for the CSS and markup in frontend/."
paths:
  - frontend/**/*.css
  - frontend/**/*.html
  - docs/DESIGN.md
  - docs/design-system.md
---

# Design System - Rules for Styling Work

`frontend/styles.css` is what paints, with `activity.css` and `chat.css` cut
from it. `docs/DESIGN.md` holds the rules for adding a token and the Liquid Glass contract (`docs/DESIGN.md#liquid-glass`).
`docs/design-system.md` records where each token and pattern is used and every
known defect - map it with `grep -n '^#\{2,3\} '`, list one area with
`grep -n '^| BTN-'`. `frontend/styles/tokens.css` is an unloaded snapshot plus
proposals: never `@import` it.

## Reach for the token

| Need | Use | Not |
| :--- | :--- | :--- |
| Ink on the page | `--text`, `--muted`, `--accent-text` | `--accent-fill`/`--accent-hover` as text |
| Fill with ink on it | `--accent-fill` + `--on-accent`; `--color-*-fill` + `--on-error`/`--on-warning` | `--color-success`/`--color-error` as a background: they flip lighter in dark |
| Surface & card fill | `var(--glass-sheen), var(--card-bg)` (`--surface`), `--surface-soft` (inputs), `var(--glass-sheen), var(--glass-dense)` (floating glass menus), `--glass-solid` (opaque dropdowns / reduced transparency) | non-existent `--bg-card` or `--surface-overlay` |
| Interactive hover / raise | `linear-gradient(var(--sheen-wash) 0 0), var(--card-bg)` on cards; `var(--wash-raise)` on list items, calendar cells & option rows | non-existent `--surface-hover` or `--bg-elevated`; replacing `--card-bg` with a low-alpha wash (`A3`) |
| Border & glass rim | `--border` (cards/surfaces), `--sheen-edge-strong` (floating glass menus), `--control-border` (form inputs), `--control-accent-border` (outline controls); `box-shadow: var(--glass-rim), var(--elev-N)` | non-existent `--border-soft` or `--border-hover`; `inset 0 0 0 1px var(--glass-rim)` (invalid CSS); `--glass-sheen` in `box-shadow` (invalid CSS) |
| Space, radius | `--space-3xs`..`--space-2xl`; `--radius` (`--radius-xl`, 20px) for cards/modals, `--radius-lg` (16px), `--radius-md` (12px), `--radius-sm` (8px), `--radius-full` (`999px`) | non-existent `--space-4`/`--space-6` or `--radius-pill`; new px literals, `999px` |
| Height vs accent | `--elev-1`..`--elev-4`; `--glow-*`, `--focus-ring` | literal shadows; `--shadow-sm/md/xl` |
| Type | `--text-*`, `--weight-regular`/`--weight-semibold`/`--weight-bold`/`--weight-extrabold`, `--leading-tight`/`--leading-snug`/`--leading-relaxed`/`--leading-loose`, `--tracking-*` | non-existent `--weight-normal` or `--leading-normal`; literal weights; 500 does not ship |
| Motion | `--motion-fast`/`--motion-medium`/`--motion-slow` + `--ease-standard`/`--ease-spring`/`--ease-enter`/`--ease-out-smooth`; JS uses `motionMs()` | non-existent `--trans-fast`; `ease`, raw ms |
| Layer | an existing layer (`docs/design-system.md#layering`) | a new z-index number |

UI built in JavaScript has its own rule, `frontend-js-ui.md`: the helpers to call
and how text and HTML may be inserted.

## Component Specifications

### 1. Three Surface Tiers (Liquid Glass Contract — `docs/DESIGN.md#liquid-glass`)
Never apply `backdrop-filter` indiscriminately. `frontend/tests/liquid-glass.test.js` enforces three distinct surface tiers:
- **Tier A — Content Cards & Panels** (`.item`, `.stat-card`, `.skill-group`, `.hobby-card`, `.app-tile`, `.contact-section`, `.act-card`, `.act-bar`, `.ai-container`, `.admin-card`, `.privacy-card`):
  - `background: var(--glass-sheen), var(--card-bg)` (where `--card-bg` is `var(--surface)`).
  - `border: 1px solid var(--border)` and `box-shadow: var(--glass-rim), var(--elev-1)` (or `--elev-2` on hover).
  - `border-radius: var(--radius)` (`20px`) and `isolation: isolate`.
  - **No `backdrop-filter`** (`R15`): repeating cards sit over the static page canvas, not moving content, and blurring every card breaks scroll frame budgets.
  - **Card Hover (`A3`)**: layer `background: linear-gradient(var(--sheen-wash) 0 0), var(--glass-sheen), var(--card-bg)` — never replace `--card-bg` with a low-alpha wash.
- **Tier B — Modal Sheets Inside Blurred Overlays** (`.auth-modal-content`, `.confirm-modal-panel`, `.pdf-modal-panel`, `.keyboard-overlay-content`):
  - The full-viewport backdrop scrim (`.auth-modal-overlay`, `.confirm-modal`, `.pdf-modal`, `.keyboard-overlay`) owns the blur (`backdrop-filter: var(--backdrop-blur)`).
  - The inner modal sheet uses `background: var(--glass-sheen), var(--card-bg)` (or `--glass-dense`), `box-shadow: var(--glass-rim), var(--elev-4)`, `border-radius: var(--radius)`, and carries **no `backdrop-filter`** ("no glass on glass", `R5`).
- **Tier C — Floating Functional Glass Surfaces** (`.header-content`, `.nav-dropdown-panel`, `.session-dropdown-menu`, `#nav-menu` mobile sheet, `.custom-color-popover`, `.admin-combo-menu`, `.admin-calendar-popover`, `.chat-dialog`, `.toast`, `.ptr-spinner`, page-level pills):
  - `background: var(--glass-sheen), var(--glass-dense)` (`--glass-fill` on the header at rest).
  - `backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter);` (`R3`, `A4`, `A7`).
  - `border: 1px solid var(--sheen-edge-strong)` and `box-shadow: var(--glass-rim), var(--elev-3)` (or `--elev-4`).
  - **Exception, Hunter (2026-10-27, owner's request):** every Hunter dropdown, listbox and popover container (`.hunter-select-menu`, `.hunter-multi-menu`, `.hunter-section-menu`) is **opaque** — `background: var(--glass-solid)` with a `body.dark-theme` value, and no `backdrop-filter`.
- **Single-Line Pills & Capsules (`A5`)**:
  - Use `border-radius: var(--radius-full)` (`999px`) and `box-shadow: var(--glass-rim)`.
  - **Never put `--glass-sheen` on a single-line pill** (at `<=44px` height, a `38%` gradient stop reads as a horizontal split line through the label).
- **Always-Dark Surfaces (`A2` — `.glass-dark`, `.terminal-panel`, `.cmd-palette-box`, `.terminal-chip`)**:
  - Must use `--glass-rim-dark`, `--glass-sheen-dark`, `--glass-dark-bg`, and `--terminal-*` ink tokens — never light-theme `--glass-rim`, `--glass-sheen`, or `--text`.

### 2. Dropdowns & Comboboxes (Liquid Glass Combobox)
- **Wrapper (`.hunter-select-wrap` / `.admin-combo`)**: Encapsulates the component with `position: relative`.
- **Trigger (`.hunter-select-trigger` / `.admin-combo-trigger`)**:
  - Minimum touch target: `min-height: var(--min-touch-target)` (`44px`).
  - Accessibility: `aria-haspopup="listbox"`, `aria-expanded="false"|"true"`.
  - Visual: Liquid Glass styling with active label, animated chevron arrow, and standard focus ring (`var(--focus-ring)`). When open (`[aria-expanded="true"]`), use `box-shadow: var(--glass-rim), var(--elev-2)`.
- **Popover Menu (`[role="listbox"]`)**:
  - Admin (`.admin-combo-menu`): floating anchored popover using `background: var(--glass-sheen), var(--glass-dense)`, `backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter)`, `box-shadow: var(--glass-rim), var(--elev-3)`, `border-radius: var(--radius-md)`.
  - Hunter (`.hunter-select-menu`): opaque `background: var(--glass-solid)` with `box-shadow: var(--glass-rim), var(--elev-3)` and no `backdrop-filter`.
- **Options (`[role="option"]`)**:
  - Hover and keyboard focus states use `background: var(--wash-raise)`, plus `outline: 2px solid var(--focus-ring); outline-offset: -2px` on `:focus-visible`.
  - Active selection marked with `aria-selected="true"` (and `.is-selected`).
- **Native twin and keys**: a hidden `<select class="sr-only">` shares the `id` and
  `name` and stays in step both ways through `change` events. `Enter`, `Space` and the
  arrows open the menu, arrows cycle, `Home`/`End` jump, and `Escape` or an outside
  click closes it and restores focus. The helpers in `frontend-js-ui.md` do all of it.

### 3. Buttons & Interactive Controls
- **Touch Target**: `min-height: var(--min-touch-target)`, never a literal `44px`.
- **Variants**: `docs/design-system.md#buttons` lists every family with its tokens and
  states. Reuse one: `.btn`, `.btn.btn-outline`, `.home-btn`, `.admin-btn`, `.hunter-btn`.
- **Disabled Guard**: Scope hover transforms/shadows with `:not(:disabled):not([aria-disabled="true"])` so disabled buttons never lift or glow on hover.
- **Focus Ring**: `3px solid var(--focus-ring)`, offset `3px` (`-2px` or `-3px` inside clipped overflow containers). Never `outline: none` without a replacement that survives `forced-colors: active` (`outline: 2px solid transparent` alongside `box-shadow: var(--focus-glow)`).

### 4. Form Fields & Inputs
- **Labels**: Every input/control must have an associated `<label for="[id]">` or wrapping `<label>`.
- **Validation**: Visual error border using `--color-error` and `aria-invalid="true"`.

### 5. Floating Popovers & Pickers
- Tier C material, plus click-outside (`pointerdown` / `click`) and `Escape` dismissal
  with focus restoration.

## Placement

- A token built from an accent, secondary, data or `--on-accent` token goes on
  `body`, not `:root`. One built from a token `body.dark-theme` redefines is
  redeclared there.
- Colour and elevation tokens get a `body.dark-theme` value. The SPA and the staff
  console (`admin.css`) switch dark mode via `body.dark-theme`,
  **never** `[data-theme="dark"]`.
- Renaming a colour token also edits `clearCustomPalette` in
  `js/theme-palette.js`.
- Changing a token: edit `styles.css`, then Part 1 of `tokens.css` in the same
  change. Adopting a Part 2 proposal: declare it in `styles.css`, replace the
  literals it cites, delete it from Part 2, update the inventory.

## Traps already in the code - do not copy

- `.layout` is a `z-index: 1` stacking context: nothing inside it beats a
  body-level overlay. Keep modals, confirm dialogs (`.confirm-modal`, `11000`)
  and toasts (`.toast-container`, `12000`) as direct children of `<body>` above
  `.auth-modal-overlay` (`10000`).
- `.btn` is declared after its variants at equal specificity and its `:hover`
  beats them (`BTN-2`).
- `.hidden` is `display: none !important`; a CSS `transition` on an element it
  toggles never runs — use a keyframe `animation` on `:not(.hidden)` instead.
- The `16px` touch font floor loses to any field rule that is more specific or
  comes later (`FRM-1`).
- `outline: none` needs a replacement that survives forced colors; a
  `box-shadow` alone does not (`outline: 2px solid transparent` preserves the
  high-contrast ring).
- Breakpoints: `480`, `640`, `768`, `1024`, `1150`, `1280`, range syntax. Put
  narrower max-width media queries (`width <=640px`) *after* wider ones
  (`width <=1150px`) so phone overrides are not shadowed. JS reads breakpoints
  from `js/config.js`; add a missing one there rather than restating it.
- Check the keyframe catalogue before adding one (`MOT-2`).

## App pages speak another vocabulary

crypto, json, diff and cron declare tokens with the SPA's names and other
values, theme through `[data-theme="dark"]` on `<html>`, and arcade is
dark-only. Never move a rule or value between the SPA and an app without
translating it (`docs/design-system.md#app-vocabularies`). `ucl.html` and
`worldcup.html` are exempt (ADR-016).

## Dead tokens - do not build on them

`--accent-hue`, `--accent-sat`, `--on-accent-inverse`, `--code-action`,
`--code-action-hover`, `--blur-md`, `--blur-xl`, `--fam-nav-soft`, `--shadow-sm`,
`--shadow-md`, `--shadow-xl`: declared in the SPA and used by nothing in it (the app
pages have a `--shadow-sm` and a `--shadow-md` of their own). The rest of the old list
(`--fam-*-soft` but nav, `--text-5xl`, `--text-h2`, `--color-accent`, `--text-primary`,
`--border-color`) and drifted agent names (`--bg-card`, `--surface-overlay`,
`--surface-hover`, `--border-soft`, `--border-hover`, `--bg-elevated`,
`--amber`, `--trans-fast`, `--weight-normal`, `--leading-normal`,
`--accent-subtle`, `--control-error-border`) do not exist; `scripts/check_ui_standards.py`
fails CI if any undefined `var(--*)` is introduced.

Gates: `npm run lint` (it lints `tokens.css` too), `npm test`, and `python3 scripts/check_ui_standards.py`.
