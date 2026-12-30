# Design System

The token layer in `frontend/styles.css` is the contract every rule in the
stylesheet is written against. This document is its specification: what the
tokens are, the rules that govern adding one, and which values are deliberately
*not* on a scale.

Decided in ADR-024, ADR-025 and, for the look, ADR-040 (`docs/ADR.md`). For where the styles live and
how they build, read `FRONTEND.md#styling` first — this file is about the
vocabulary, not the plumbing.

## Where it lives

| Layer | Location | Role |
| :--- | :--- | :--- |
| Primitives, light theme | `styles.css` `:root` | The scales, and the light palette |
| Dark theme | `styles.css` `body.dark-theme` | Redefines colour and elevation only |
| Accent-derived aliases | `styles.css` `body` | Anything built from `var(--accent-*)` |
| Runtime palettes | `js/theme-customizer.js` | Writes 11 colour tokens onto `body.style` |

The split between `:root` and `body` is not cosmetic. A `var()` inside a custom
property substitutes where the property is **declared**, so an accent-derived
token declared on `:root` freezes at the light accent and ignores both
`body.dark-theme` and the customiser. `--glow-*`, `--focus-ring` and
`--sheen-wash` live on `body` for exactly that reason.

## The four rules

1. **One loud colour.** The shipped palette is one hue, orange 19, with ink and
   grey as the other two fills. A colour that carries no meaning is not added. A
   visitor can still pick three hues, so no rule may assume the last two are neutral.
2. **Contrast is measured, not estimated.** Every `-text` variant is chosen
   against a computed ratio and clears WCAG AA for normal text on `--bg`,
   `--card-bg` and `--skill-bg`, not the 3:1 large-text allowance.
   `frontend/tests/theme-palette-contrast.test.js` holds the shipped inks and every
   derived palette to it.
3. **Every visual dimension is a scale.** A new value joins an existing ramp, or
   becomes a named token with a comment saying what it is for. It does not
   become another literal.
4. **Both themes, always.** A colour or elevation token defined under `:root`
   with no counterpart under `body.dark-theme` is a bug in one of the themes.

## Scales

### Type — Major Second (1.125), anchored at 16px

Ten rungs, `--text-2xs` (0.703rem) through `--text-6xl` (2.281rem) - the
2.027rem step had a token, `--text-5xl`, that nothing read, and it was removed -
plus six fluid `clamp()` steps that interpolate between adjacent rungs so a heading never
lands off-scale at any width. `rem` throughout, so the ramp respects the user's
own font-size setting.

The ratio is a Major Second rather than a Minor Third because this UI needs five
distinct tiers *below* 16px — badges, meta, tags, labels, secondary body — and a
1.2 ratio only affords two.

Five `--text-*` legacy aliases map older names onto the ramp; they are why 71
call sites moved onto the scale without being edited.

### Spacing — 4px base

| Token | Value | Token | Value |
| :--- | ---: | :--- | ---: |
| `--space-3xs` | 2px | `--space-md` | 12px |
| `--space-2xs` | 4px | `--space-lg` | 16px |
| `--space-xs` | 6px | `--space-xl` | 24px |
| `--space-sm` | 8px | `--space-2xl` | 32px |

The eight rungs *are* the eight most-used spacing values in the stylesheet, so
adopting one is a rename and never a reflow.

**Deliberate exceptions.** 10px, 14px, 18px and 22px are not on the ramp and are
not going on it. They live in the hero, activity and chat regions, tuned against
layouts a 28-finding UI review already settled; rounding them to a rung would
move pixels to buy nothing. New CSS uses the ramp.

### Radius, elevation, blur, sheen

- **Radius** — 2px, 6px, 8px and 10px. Several names share a value: `--radius-xs`,
  `-sm` and `-md` are 6px and `-lg`, `-xl` and `-2xl` are 10px, so a rule keeps
  saying which size it meant. See [Surfaces](#surfaces).
- **Elevation** — `--elev-1` to `--elev-4`, all shadow: the hairline is the
  surface's own border. The dark theme redefines them.
- **Blur** — only the overlays behind a dialog or a menu blur, with `--blur-sm` and
  `--blur-lg`. No panel does.
- **Sheen** — `--sheen-edge` and the washes flip sign between the themes: an edge is
  lighter than the surface behind it in both.

### Surfaces

The look is **Instrument** (ADR-040): solid grey panels on a dotted grey ground,
one loud colour, tight corners. Nothing is translucent, so nothing under a panel
can reach its text. The tokens keep the names they had as Liquid Glass, because
every surface already names them.

| Token | Light | Dark | For |
| :--- | :--- | :--- | :--- |
| `--bg`, `--bg-dot` | `#dfe1e4`, `#b4b8be` | `#141517`, `#2c2f33` | The ground and the dot grid `.site-backdrop` paints on it, except at 768px and under or in portrait |
| `--card-bg` (`--surface`) | `#f2f3f4` | `#1f2124` | Cards and sheets |
| `--skill-bg` (`--surface-soft`) | `#e6e8ea` | `#2a2c30` | Chips, table heads, controls inside a card |
| `--glass-fill`, `--glass-dense` | `var(--surface)` | `#2a2c30` | What floats: the header, menus, popovers. A step lighter than the cards in the dark |
| `--glass-dark-bg` | `#17181a` | `#0a0b0c` | Screens, dark in both themes: the terminal, the command palette, the traffic chart, the visit chart |
| `--glass-rim` | white, one inset line along the top | white at low alpha | The lit edge |
| `--glass-filter`, `--glass-sheen` | `none` | `none` | Kept so that a surface can still name them; both paint nothing |

A surface names `background`, `border: 1px solid var(--border)` and
`box-shadow: var(--glass-rim), var(--elev-N)` through these tokens and never
restates one. `frontend/tests/liquid-glass.test.js` fails the build when one drifts
back to a literal or a fill stops being opaque.

- **Three corner sizes.** `--radius` (10px) for cards, sheets, menus and the
  header, which has the corners of the cards at every width; `--radius-pill` (8px)
  for buttons, chips and the active menu item; `--radius-md` (6px) for what sits
  inside those. `--radius-full` is for things that are round: dots, meters, discs.
- **Figures in a row are one card.** `.stats-grid` and `.admin-kpis` divide a single
  card with lines. A figure is content, not a control, so it has no hover of its own.
- **A hover never drops the fill.** The hover wash is layered over the resting
  fill (`linear-gradient(var(--sheen-wash) 0 0), var(--card-bg)`), never set as
  the whole background.
- **Ghosts get a rim only when they paint.** A control that is transparent at
  rest has no rim at rest. Every state that paints a fill wears one.
- **Dark-in-both-themes surfaces name the `-dark` pair**, and take terminal ink
  (`--terminal-*`) or `--accent-on-dark`, never `--accent-text`: that one is tuned
  for the theme's own ground. `.admin-card--traffic` and `.act-visit`
  redeclare the card tokens instead, so everything inside them follows.
- **`--accent-on-dark` has a floor.** It is the visitor's accent with its lightness
  held at 0.74 (OKLCH) or above, because a picked accent can be as dark as the screen.
- **No glow.** Colour marks state, never height or decoration. `--glow-*` is for
  focus and hover on the filled controls.

### Motion

The general ramp is four rungs:

| Token | Value | For |
| :--- | ---: | :--- |
| `--motion-fast` | 120ms | micro-feedback — press, small transforms |
| `--motion-base` | 180ms | the default UI state change |
| `--motion-medium` | 240ms | overlays, panels, anything with distance to cover |
| `--motion-slow` | 320ms | the largest UI transitions |

`--motion-page` (200ms) and `--motion-reveal` (520ms) are **not** general rungs.
Each is named for its one job — the section router's `section-enter`, and the
IntersectionObserver reveal — and reaching for `--motion-page` on a button hover
because the number looked close is the mistake this note exists to prevent.

Three base easings cover ordinary work: `--ease-standard` (the default),
`--ease-enter` (decelerating, for things arriving) and `--ease-press`.

Five **signature easings** — `--ease-overshoot-soft`, `--ease-overshoot`,
`--ease-rollup`, `--ease-flip`, `--ease-ripple` — each belong to exactly one
effect and are tuned against it. They are tokens rather than inline literals so
they are discoverable, but they are not interchangeable: the portrait flip, the
hero title's per-character roll-up and the press ripple each read wrong on
another curve.

**Off the ramp, correctly:** long-running ambient animations. The scale spans
120–320ms and describes UI state changes; a 10s scanline, a 1.4s typing
indicator or a 2.4s pulse has nothing to do with it. The same goes for the three
signature durations — the 0.35s hero panel lift, the 0.45s portrait bounce and
the 760ms portrait flip.

**JS reads this scale, it does not restate it.** `motionMs(name, fallback)` in
`js/config.js` resolves a `--motion-*` token to milliseconds, cached per token,
with a fallback for jsdom and for the window before the stylesheet applies. Any
JS animating alongside CSS goes through it.

## Colour

Three fills and their derived variants, in both themes:

| Family | Fill | Text variant | Role |
| :--- | :--- | :--- | :--- |
| accent | `--accent-fill` `#ff4f00` / `#ff5a14` | `--accent-text` `#a53000` / `#ff8a52` | primary action, active state, the main series |
| secondary | `--secondary-fill` `#111214` / `#e4e6e9` | `--secondary-text` | the second series |
| data | `--data-fill` `#8b9098` / `#868c95` | `--data-text` | the third series, **never a text ground** |

The fill is what was picked and is painted as picked. The text variant is moved in
lightness until it reads. `getDerivedPalette` in `js/theme-palette.js` does this for
every palette, on the ground text has least contrast against, the page (light) or a
raised chip (dark), both plain and under the colour's own `--*-soft` wash. A neutral
secondary or highlight that would vanish on a dark card is mirrored to the other end
of the scale there, which is how the shipped ink becomes near-white.

`--on-accent` is dark ink on the orange (5.7:1 light, 6.0:1 dark); white reaches 3.3:1
there. A derived palette picks whichever of the two reads better.

Grounds do not follow the palette. Until ADR-040 a palette also tinted the page and
the chips; a grey that never moves is what makes one measured set of grounds enough.

Beyond those: five **event-family** hues for the activity log — five rather than
ten, because five are learnable at a glance and ten need a legend — and the
status colours.

### Renaming a colour token is a two-file change

`clearCustomPalette()` in `js/theme-palette.js` holds a literal list of the
tokens it removes from `body.style`. Rename a token in the stylesheet without
moving it there and a custom palette will fail to clear — the old property stays
on `body` permanently.

## Accessibility obligations

- Every `-text` variant clears **WCAG AA for normal text** on `--bg`. So does
  every state built from one. `--accent-hover` is a *background* token, tuned
  for the `--on-accent-hover` ink on top of it rather than for use as ink, and
  reaching for it as a foreground is how `.link-action:hover` once dropped the
  resume Download link below AA on hover. A hover that needs more emphasis
  than `--accent-text` gets a non-colour affordance (that rule now underlines),
  not a lighter fill used as ink.
- `--min-touch-target` is 44px, and 48px under 640px. Controls are sized from
  the token under `@media (pointer: coarse)` rather than at a width breakpoint,
  so a touch laptop and a tablet in landscape are covered too.
- Text controls carry a **16px floor under `(pointer: coarse)`**. Below it,
  mobile Safari zooms the viewport on focus and never zooms back out. The rule
  is one blanket selector per stylesheet; dense monospace workbenches keep their
  compact size on a fine pointer.
- **Gradient text needs a `forced-colors` escape.** `background-clip: text` with
  `-webkit-text-fill-color: transparent` renders *invisible* in Windows High
  Contrast Mode: forced colors overrides `color` but not
  `-webkit-text-fill-color`, which wins for text. Any new gradient heading joins
  the `@media (forced-colors: active)` block in the ACCESSIBILITY region.
- `prefers-contrast` queries list **`more` first**, with `high` kept only as the
  legacy Safari alias. `high` alone never matches in Chrome or Firefox, which is
  how two high-contrast blocks sat dead in the stylesheet.
- The blanket `@media (prefers-reduced-motion: reduce)` rule in the
  ACCESSIBILITY region caps every animation and transition, and **overrides
  everything above**. Ten JS modules gate on the same query through `config.js`.
  The same block also gives the glass controls and cards `transform: none`
  on hover and press, and does the same for the icons those hovers nudge. An
  instant 4px jump is still motion. The rule is a
  `:where()` so that the phone skills carousel's own `!important` translateX
  (layout, not feedback) still wins.
- **Reduced transparency needs no rule.** Every panel is opaque already, and with
  no `backdrop-filter` there is no fallback to write for a browser without it.
  `prefers-contrast: more` still darkens the inks and the borders.
- **Forced colours drop every background.** Where a background *is* the data (the
  bars of the activity charts) the rule opts out with `forced-color-adjust: none` and
  paints system colours.
- `color-scheme` on the root element must track the theme, or the viewport
  scrollbars and form controls stay light on a dark page.

## Adding to the system

1. Look for a rung that fits. Most of the time one does.
2. If none does, ask whether the value is *signature* (one effect, tuned, worth
   naming) or *drift* (a rung ±20ms or ±2px). Drift joins the rung.
3. A genuinely new token gets a name that says what it is for, a comment saying
   why it exists, and — for colour — a measured contrast ratio.
4. Colour and elevation tokens need a dark-theme counterpart.

## Enforced by

`scripts/build.mjs` fails the build past `BUDGETS_KIB` — 318 KiB of JS and
274 KiB of CSS, minified, with sourcemaps and images excluded (measured
313.8 KiB JS, 269.6 KiB CSS). `npm run lint:css`
runs Stylelint. Neither checks *taste*: rules 1–4 above are reviewed, not linted.
