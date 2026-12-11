---
paths:
  - frontend/**/*.css
  - frontend/**/*.html
  - frontend/js/**/*.js
  - docs/DESIGN.md
  - docs/design-system.md
---

# Design System - Rules for Styling Work

`frontend/styles.css` is what paints. `docs/DESIGN.md` holds the rules for
adding a token and the Liquid Glass contract (`docs/DESIGN.md#liquid-glass`).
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

## Dynamic DOM & JavaScript UI Guidelines

When building or updating UI through JavaScript modules (`frontend/js/**/*.js`):
1. **Reuse Component Factories**: Do not build ad-hoc DOM structures. Use established component helpers:
   - **Dropdowns / Selects**: `select(options, value, { name })` in `hunter-api.js`, `selectField(id, label, options, current)` in `admin-ui.js`, or the `.admin-combo` pattern in `admin-theme.js`.
   - **Form Fields**: `field(label, control, { hint, action })` in `hunter-api.js`, `field(label, control, { hint })` in `quant/dom.js`, `textField()` / `selectField()` in `admin-ui.js`, or paired `<label for="...">` structures.
   - **Buttons**: Standard button helpers (`btn()` in `admin-ui.js`, `button()` in `hunter-api.js`, `button()` in `quant/dom.js`, which builds `.admin-btn`) or `.btn`, `.btn.btn-outline`, `.home-btn--solid`, `.home-btn--outline`, `.admin-btn`, `.hunter-btn` classes with minimum `44px` (`var(--min-touch-target)`) touch targets.
   - **Cards & Notifications**: `card()`, `message()`, `announce()` in `hunter-api.js`, `message()` / `announce()` in `quant/dom.js` (its `card()` is `admin-ui.js`'s), or standard `.admin-card` / `.act-card` containers.
2. **Prohibit Unstyled Native Selects**: Never render an unstyled native `<select>` dropdown in user-facing UI. Any user-facing dropdown must be a custom Liquid Glass combobox (`.hunter-select-wrap` or `.admin-combo`) with an anchored floating listbox popover.
   - The native `<select>` must exist solely as an accessible, hidden form control (`class="hunter-input sr-only"` or `class="admin-select sr-only"`), maintaining strict two-way value and `change` event synchronization. `scripts/check_ui_standards.py` fails CI on any `<select>` without `sr-only`.
3. **DOM Sanitization (ADR-001)**: User-controlled or API data injected into the DOM must pass through `DOMPurify.sanitize()`.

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
- **Spacing Scale**:
  - Use T-shirt tokens: `--space-3xs` (`2px`), `--space-2xs` (`4px`), `--space-xs` (`6px`), `--space-sm` (`8px`), `--space-md` (`12px`), `--space-lg` (`16px`), `--space-xl` (`24px`), `--space-2xl` (`32px`).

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
- **Two-Way Synchronization**:
  - Hidden native `<select class="sr-only">` sharing the base `id` and `name`.
  - Value changes in either the custom menu or the native select must trigger bidirectional synchronization and dispatch `change` events.
- **Keyboard Navigation**:
  - Trigger: `Enter`, `Space`, `ArrowDown`, `ArrowUp` opens the menu and focuses/moves the active item.
  - Menu: `ArrowDown`/`ArrowUp` cycle through options; `Home`/`End` jump to start/end.
  - Dismissal: `Escape` closes the menu and restores focus to the trigger; clicking outside dismisses cleanly.

### 3. Buttons & Interactive Controls
- **Touch Target**: Minimum `44px` touch height and width (`min-height: var(--min-touch-target)`).
- **Variants**: `.btn` (solid accent fill + `--on-accent`), `.btn.btn-outline` (edge with `--control-accent-border`), `.home-btn--solid`, `.home-btn--outline`, `.admin-btn`, `.hunter-btn` (plus `.hunter-btn-ghost`).
- **Disabled Guard**: Scope hover transforms/shadows with `:not(:disabled):not([aria-disabled="true"])` so disabled buttons never lift or glow on hover.
- **Focus Ring**: `3px solid var(--focus-ring)`, offset `3px` (`-2px` or `-3px` inside clipped overflow containers). Never `outline: none` without a replacement that survives `forced-colors: active` (`outline: 2px solid transparent` alongside `box-shadow: var(--focus-glow)`).

### 4. Form Fields & Inputs
- **Touch Font Floor**: `16px` (`--text-base`) minimum font size under `@media (pointer: coarse)` to prevent mobile iOS auto-zoom on input focus.
- **Labels**: Every input/control must have an associated `<label for="[id]">` or wrapping `<label>`.
- **Validation**: Visual error border using `--color-error` and `aria-invalid="true"`.

### 5. Floating Popovers & Pickers
- Custom pickers (e.g. `.admin-calendar-popover`, `.custom-color-popover`) must include:
  - `background: var(--glass-sheen), var(--glass-dense)` and `backdrop-filter: var(--glass-filter); -webkit-backdrop-filter: var(--glass-filter)`.
  - Click-outside (`pointerdown` / `click`) and `Escape` key dismissal with focus restoration.

## Placement

- A token built from an accent, secondary, data or `--on-accent` token goes on
  `body`, not `:root`. One built from a token `body.dark-theme` redefines is
  redeclared there.
- Colour and elevation tokens get a `body.dark-theme` value. The SPA and staff
  consoles (`admin.css`, `hunter.css`, and `quant.css`, which layers on `admin.css`)
  switch dark mode via `body.dark-theme`, **never** `[data-theme="dark"]`.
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

`--accent-hue`, `--accent-sat`. The rest of the old list (`--fam-*-soft` but
nav, `--text-5xl`, `--text-h2`, `--color-accent`, `--text-primary`,
`--border-color`) and drifted agent names (`--bg-card`, `--surface-overlay`,
`--surface-hover`, `--border-soft`, `--border-hover`, `--bg-elevated`,
`--amber`, `--trans-fast`, `--weight-normal`, `--leading-normal`,
`--accent-subtle`, `--control-error-border`) do not exist; `scripts/check_ui_standards.py`
fails CI if any undefined `var(--*)` is introduced.

Gates: `npm run lint` (it lints `tokens.css` too), `npm test`, and `python3 scripts/check_ui_standards.py`.
