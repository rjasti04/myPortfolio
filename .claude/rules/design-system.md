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
adding a token. `docs/design-system.md` records where each token and pattern
is used and every known defect - map it with `grep -n '^#\{2,3\} '`, list one
area with `grep -n '^| BTN-'`. `frontend/styles/tokens.css` is an unloaded
snapshot plus proposals: never `@import` it.

## Reach for the token

| Need | Use | Not |
| :--- | :--- | :--- |
| Ink on the page | `--text`, `--muted`, `--accent-text` | `--accent-fill`/`--accent-hover` as text |
| Fill with ink on it | `--accent-fill` + `--on-accent`; `--color-*-fill` + `--on-error`/`--on-warning` | `--color-success`/`--color-error` as a background: they flip lighter in dark (COL-1) |
| Outline-control edge | `--control-accent-border` | `--accent-fill` (BTN-3) |
| Space, radius | `--space-*`; `--radius-*`, `--radius` for content cards | new px literals, `999px` |
| Height vs accent | `--elev-*`; `--glow-*`, `--focus-ring` | literal shadows; `--shadow-sm/md/xl` (TOK-1) |
| Type | `--text-*`, `--weight-*`, `--leading-*`, `--tracking-*` | literal weights; 500 does not ship |
| Motion | `--motion-*`, `--ease-*`; JS uses `motionMs()` | `ease`, raw ms |
| Layer | an existing layer (design-system.md#layering) | a new z-index number |

## Dynamic DOM & JavaScript UI Guidelines

When building or updating UI through JavaScript modules (`frontend/js/**/*.js`):
1. **Reuse Component Factories**: Do not build ad-hoc DOM structures. Use established component helpers:
   - **Dropdowns / Selects**: `select(options, value, { name })` in `hunter-api.js` or the custom combobox pattern.
   - **Form Fields**: `field(label, control, { hint, action })` in `hunter-api.js` or paired `<label for="...">` structures.
   - **Buttons**: Standard button factories or `.btn` / `.hunter-btn` classes with minimum 44px touch targets.
   - **Cards & Notifications**: `card()`, `message()`, `announce()` in `hunter-api.js` or standard glass containers.
2. **Prohibit Unstyled Native Selects**: Never render an unstyled native `<select>` dropdown in the application UI. Any user-facing dropdown must be a custom Liquid Glass combobox with an anchored floating listbox popover.
   - The native `<select>` must exist solely as an accessible, hidden form control (`class="hunter-input sr-only"`, `tabindex="-1"`, `aria-hidden="true"`), maintaining strict two-way value and event synchronization.
3. **DOM Sanitization (ADR-001)**: User-controlled or API data injected into the DOM must pass through `DOMPurify.sanitize()`.

## Component Specifications

### 1. Containers, Cards & Modals (Liquid Glass)
All cards, panels, popovers, and modal containers must use the Liquid Glass design tokens:
- **Surface**:
  - Base cards & panels: `background: var(--surface-soft)` (or `--bg-card`).
  - Floating popovers, dropdown menus & modals: `background: var(--surface-overlay)`. Never hardcode `rgba()` or hex backgrounds.
  - **Exception, Hunter (2026-10-27, owner's request):** every Hunter dropdown, listbox and popover container is **opaque** - an opaque surface token with a `body.dark-theme` value, and no `backdrop-filter`.
- **Glass Rim & Border**: `border: 1px solid var(--border-soft)` combined with `box-shadow: inset 0 0 0 1px var(--glass-rim)`.
- **Blur**: `backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);` (or token `--blur-md`).
- **Elevation**:
  - Static cards: `box-shadow: var(--elev-1)` or `var(--elev-2)`.
  - Floating menus, popovers, modals: `box-shadow: var(--elev-3)` or `var(--elev-4)`. Never use raw pixel drop shadows.
- **Radius**: `var(--radius-lg)` (16px) for cards, panels, and modals; `var(--radius-md)` (8px) for inner widgets; `var(--radius-full)` for pill buttons.
- **Padding**: Standard spacing scale `var(--space-4)` (16px) or `var(--space-6)` (24px).

### 2. Dropdowns & Comboboxes (Liquid Glass Combobox)
- **Wrapper (`.hunter-select-wrap` / `.select-wrap`)**: Encapsulates the component with `position: relative`.
- **Trigger (`[role="combobox"]`)**:
  - Minimum touch target: `min-height: 44px`.
  - Accessibility: `tabindex="0"`, `aria-haspopup="listbox"`, `aria-expanded="false"|"true"`, `aria-labelledby`.
  - Visual: Liquid Glass styling with active label, animated chevron arrow (`.hunter-select-arrow`), and standard focus ring (`var(--focus-ring)`).
- **Popover Menu (`[role="listbox"]`)**:
  - Floating anchored popover using `var(--surface-overlay)`, `var(--blur-md)`, `var(--glass-rim)`, `var(--elev-4)`, `var(--radius-lg)`. In Hunter it is opaque instead: no blur (see §1's exception).
  - Animated entry (`enter` keyframes with opacity and subtle transform).
- **Options (`[role="option"]`)**:
  - Option text paired with an active checkmark icon (`.hunter-select-check`).
  - Active selection marked with `aria-selected="true"`.
- **Two-Way Synchronization**:
  - Hidden native `<select class="sr-only">` sharing the base `id` and `name`.
  - Value changes in either the custom menu or the native select must trigger bidirectional synchronization and dispatch `change` events.
- **Keyboard Navigation**:
  - Trigger: `Enter`, `Space`, `ArrowDown`, `ArrowUp` opens the menu and focuses the current item.
  - Menu: `ArrowDown`/`ArrowUp` cycle through options with wraparound; `Home`/`End` jump to start/end.
  - Dismissal: `Escape` closes the menu and restores focus to the trigger; `Tab` or clicking outside dismisses cleanly.

### 3. Buttons & Interactive Controls
- **Touch Target**: Minimum 44px touch height and width (`min-height: 44px`).
- **Variants**: `.btn-primary` (accent fill + `--on-accent`), `.btn-outline` (edge with `--control-accent-border`), `.btn-ghost`.
- **Focus Ring**: `3px solid var(--focus-ring)`, offset 3px (`-3px` inside clipped overflow containers). Never `outline: none` without a high-contrast replacement.

### 4. Form Fields & Inputs
- **Touch Font Floor**: 16px (`--text-base`) minimum font size to prevent mobile iOS auto-zoom on input focus.
- **Labels**: Every input/control must have an associated `<label for="[id]">`.
- **Validation**: Visual error border using `--color-error` / `--control-error-border` and `aria-invalid="true"`.

### 5. Floating Popovers & Pickers
- Custom pickers (e.g. date range picker, filter popovers) must include:
  - Background blur (`var(--blur-md)`) on the backdrop or popover container.
  - Focus trapping while open.
  - Click-outside (`pointerdown`) and `Escape` key dismissal with focus restoration.

## Subagent Guidelines

When subagents execute tasks, they must follow these directives:
- **`frontend-implementer`**:
  - Must use the Liquid Glass component standards for any new container, card, or modal.
  - Must use the custom combobox helper (`select()` in `hunter-api.js` or equivalent) for any dropdown; never output a raw, unstyled native `<select>`.
  - Must use design tokens for all colors, spacing, borders, and shadows.
- **`frontend-reviewer`**:
  - Must audit changed UI against these component specifications.
  - Flags any unstyled `<select>` lacking the custom combobox wrapper as a **Defect (High)**.
  - Flags any container with hardcoded hex/rgba backgrounds or raw pixel box-shadows as a **Defect (Medium)**.
  - Flags any interactive button or input with touch target < 44px as a **Defect (Medium)**.

## Independent Quality Gate

Before declaring work complete, the change must pass:
1. **Automated UI Standards Check**:
   ```bash
   python3 scripts/check_ui_standards.py
   ```
   Validates that no bare native `<select>` elements exist in user-facing views and that component styling adheres to design tokens.
2. **Standard Quality Gates**:
   - `npm run lint` (ESLint + Stylelint)
   - `npm test` (Unit and integration tests)
   - `npm run build` (Bundle and size budget verification)
   - `python3 scripts/check_docs.py --fix --show-tokens`
   - `python3 scripts/check_csp_hashes.py`

## Placement

- A token built from an accent, secondary, data or `--on-accent` token goes on
  `body`, not `:root`. One built from a token `body.dark-theme` redefines is
  redeclared there (TOK-1).
- Colour and elevation tokens get a `body.dark-theme` value.
- Renaming a colour token also edits `clearCustomPalette` in
  `js/theme-customizer.js`.
- Changing a token: edit `styles.css`, then Part 1 of `tokens.css` in the same
  change. Adopting a Part 2 proposal: declare it in `styles.css`, replace the
  literals it cites, delete it from Part 2, update the inventory.

## Traps already in the code - do not copy

- `.layout` is a `z-index: 1` stacking context: nothing inside it beats a
  body-level overlay. The confirm dialog and toasts sit under the auth modal
  (Z-1, Z-2).
- `.btn` is declared after its variants at equal specificity and its `:hover`
  beats them (BTN-2).
- `.hidden` is `display: none !important`; a transition on an element it
  toggles never runs (MOT-3).
- The 16px touch font floor loses to any field rule that is more specific or
  comes later (FRM-1).
- `outline: none` needs a replacement that survives forced colors; a
  `box-shadow` alone does not (A11Y-2, A11Y-3).
- Focus ring: `3px solid var(--focus-ring)`, offset 3px, `-3px` inside a
  clipped container.
- Breakpoints: 480, 640, 768, 1024, 1150, 1280, range syntax. JS reads them
  from `js/config.js`; add a missing one there rather than restating it.
- Check the keyframe catalogue before adding one (MOT-2).

## App pages speak another vocabulary

crypto, json, diff and cron declare tokens with the SPA's names and other
values, theme through `[data-theme="dark"]` on `<html>`, and arcade is
dark-only. Never move a rule or value between the SPA and an app without
translating it (design-system.md#app-vocabularies). `ucl.html` and
`worldcup.html` are exempt (ADR-016).

## Dead tokens - do not build on them

`--accent-hue`, `--accent-sat`. The rest of the old list (`--fam-*-soft` but
nav, `--text-5xl`, `--text-h2`, `--color-accent`, `--text-primary`,
`--border-color`) is deleted; do not bring the names back.

Gates: `npm run lint` (it lints `tokens.css` too) and `npm test`.
