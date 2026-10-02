---
paths:
  - frontend/**/*.css
  - frontend/**/*.html
  - frontend/js/theme*.js
  - frontend/js/config.js
  - frontend/js/app-shared/theme-prepaint.js
  - docs/DESIGN.md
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
- `fa-spin` has no CSS rule (LDG-1).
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
