# Design System

The token layer in `frontend/styles.css` is the contract every rule in the
stylesheet is written against. This document is its specification: what the
tokens are, the rules that govern adding one, and which values are deliberately
*not* on a scale.

Decided in ADR-024 and ADR-025 (`docs/ADR.md`). For where the styles live and
how they build, read `FRONTEND.md#styling` first — this file is about the
vocabulary, not the plumbing.

## Where it lives

| Layer | Location | Role |
| :--- | :--- | :--- |
| Primitives, light theme | `styles.css` `:root` | The scales, and the light palette |
| Dark theme | `styles.css` `body.dark-theme` | Redefines colour and elevation only |
| Accent-derived aliases | `styles.css` `body` | Anything built from `var(--accent-*)` |
| Runtime palettes | `js/theme-customizer.js` | Writes 18 colour tokens onto `body.style` |

The split between `:root` and `body` is not cosmetic. A `var()` inside a custom
property substitutes where the property is **declared**, so an accent-derived
token declared on `:root` freezes at the light accent and ignores both
`body.dark-theme` and the customiser. `--glow-*`, `--focus-ring` and
`--sheen-wash` live on `body` for exactly that reason.

## The four rules

1. **Three-hue separation.** The palette is three hues, no two closer than 60°
   on the wheel — currently amber 33, emerald 153, violet 273. Saturation travels
   with the hue, which is why `--accent-sat` is a token and not a literal.
2. **Contrast is measured, not estimated.** Every `-text` variant is chosen
   against a computed ratio and clears WCAG AA for normal text on `--bg`, not
   the 3:1 large-text allowance. Record the measured ratio in a comment.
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

- **Radius** — `--radius-2xs` 2px through `--radius-xl` 20px, plus `--radius-2xl`
  28px and `--radius-full`. The 2xl rung serves exactly one surface, the landing
  hero's glass frame: corner radius has to grow with the box it rounds, and 20px
  on a ~1050×560 panel is a rectangle with the corners filed off.
- **Elevation** — `--elev-1` to `--elev-4`, each one hairline ring plus one
  ambient shadow. `--shadow-ring` and `--shadow-ambient` are redefined in the
  dark theme, so every step adapts with it.
- **Blur** — four steps, `--blur-sm` 8px to `--blur-xl` 24px, down from nine
  ad-hoc radii. One surface sits off the ramp: the landing hero's glass frame
  carries its own `--hero-frame-blur` at 2px, because the backdrop behind it is
  1px hairlines and every rung on the ramp erases them — the same signature-
  surface argument the frame's other five tokens are here on.
- **Sheen** — the lit edge that makes a floating surface read as glass. White is
  specular only on a *darker* ground, so the rule ("the edge is lighter than the
  surface behind it") holds in both themes but the sign flips; the two themes
  carry different values rather than one.

### Liquid Glass

The material of the floating layer, modelled on Apple's
[Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/liquid-glass)
and used where Apple's HIG uses it: on the functional layer above content. That
means the header, its menus and sheets, the account dropdown, the colour
popover, the chat window, the three modal sheets and the two floating discs.
Content cards (`.item`, `.stat-card`, `.skill-group`, `.hobby-card`,
`.app-tile`, `.contact-section`, the activity and admin cards, the AI page's
`.ai-container` and the privacy card) borrow the rim and the top glint, but
never the blur. They keep the measured dense fill (`var(--card-bg)`) that
protects their text over the circuit backdrop, and the `--border` hairline.
Behind 0.92 only 8% of a blurred backdrop reaches the eye, and with the
backdrop fixed that blur is redone on every scrolled frame, under every card
on screen. `isolation: isolate` keeps the stacking context the blur used to
give them.

| Token | Light | Dark | For |
| :--- | :--- | :--- | :--- |
| `--glass-filter` | `blur(var(--blur-lg)) saturate(var(--glass-saturate))` | same | The one material filter. `--glass-saturate` is 180% |
| `--glass-fill` | white 0.65 | slate-900 0.72 | Regular: the header at rest |
| `--glass-dense` | `var(--surface)`, white 0.92 | slate-900 0.92 | Dense: menus, sheets, the header once content scrolls under it |
| `--glass-solid` | `#fff` | `#0f172a` | The opaque stand-in every fallback reaches for |
| `--glass-rim` | white inset along the top, slate inset along the bottom | white at both, steep falloff | The lit edge |
| `--glass-sheen` | white 0.6 → transparent over `--space-lg` | white 0.1 → transparent | The specular glint along the top edge |
| `--glass-rim-dark`, `--glass-sheen-dark` | the dark values | same; the dark theme aliases `--glass-rim` and `--glass-sheen` to them | Surfaces that are dark in both themes: the terminal, its chips and the command palette |

A surface **names** the material and never restates it:
`background: var(--glass-sheen), var(--glass-fill | --glass-dense)`, then
`backdrop-filter` and `-webkit-backdrop-filter: var(--glass-filter)`, then
`box-shadow: var(--glass-rim), var(--elev-N)`. That is what lets the fallbacks
answer once (see [Accessibility obligations](#accessibility-obligations)), and
`frontend/tests/liquid-glass.test.js` fails the build when a surface drifts back
to a literal.

- **Both fills are values that were already measured.** 0.65 is what the header
  always wore at rest, and 0.92 is what holds its active label above AA over a
  heading passing beneath. Moving either one is a contrast change, so re-measure
  first.
- **The rim is two inset shadows, not a masked pseudo-element.** It follows
  `border-radius`, needs no free `::before` (most hosts use theirs), and costs
  about 20 bytes a surface. It lights the top edge rather than the top-left
  corner: offset `1px 1px`, it drew a diagonal crescent on every capsule that
  read as a bevel. On the light theme the bottom return is slate, for the
  `--sheen-edge` reason: a white line on near-white paints nothing.
- **The glint never sits under type.** It is gone within `--space-lg`, before any
  surface's padding ends. The first draft was a 135° wash across the top-left
  45% of each surface, and measured per pixel it cost the dark theme 10–22%
  under the logo, the menu titles and the active pill. The dark fills stayed
  on slate for the same reason: moving them onto `--surface`'s lighter hue cost
  up to 5% for a tint shift nobody would see.
- **No glass on glass.** Modal sheets carry no `backdrop-filter`, because their
  overlay already blurs and a second pass behind the sheet shows nothing. The
  same goes one level down: a pill inside a card (`.act-fam`, `.act-session`,
  `.act-chain`) would only blur that card's 0.92 fill. Pills that
  sit on the page itself (`.app-filter-chip`, `.exp-toggle-all`, the admin
  window and refresh capsules) keep the filter, and so does `.ai-jump-btn`,
  which floats over the transcript.
- **Pills: fill, hairline, full radius, rim, and no glint.** A pill is
  `--radius-full`, a `--wash-raise` fill (`--surface-soft` for the admin
  capsules), `1px solid var(--border)` and `--glass-rim`, with `--elev-1` added on
  hover. It never takes the glint: its padding is shorter than `--space-lg`, so
  the band would sit under its label. The same holds for any other single-line
  floating capsule, such as the jump button or the trend tooltip. Text fields
  keep their field fills and only take the rim.
- **Ghosts get a rim only when they paint.** A control that is transparent at
  rest (the header icons, the desktop nav links, the avatar, tabs) has no rim at
  rest. Every state that paints a fill wears one: hover, active, the active nav
  pill. A state that paints no fill, like the selected underline tab, does not,
  because a lit edge belongs to a surface.
- **A hover never drops the fill.** The hover wash is layered over the resting
  fill (`linear-gradient(var(--sheen-wash) 0 0), var(--card-bg)`), never set as
  the whole background. As the whole background it left a 0.92 tile at a 10% wash.
  On the dark theme the stat and skill tiles take no wash at all, because any lift
  of the slate ground costs the amber skill label.
- **Dark-in-both-themes surfaces name the `-dark` pair**, and take terminal ink
  (`--terminal-*`), never `--accent-text`. Through the theme's tokens they
  painted the light theme's 0.6-white glint across a dark title bar, and a dark
  amber hover label on a dark chip (1.42:1). Two theme-following tokens stay on
  purpose. The resting `--wash-raise` on the title bar and chips follows the
  theme: white in dark, black in light. Making it theme-invariant either
  lightens the light theme's panel under its light ink or recolours the tuned
  dark one. The hover edge and fill are the visitor's own accent
  (`--accent-fill`, `--accent-soft`), which reads on dark in both themes.
- **Motion adds no curve.** Controls spring on `--ease-press`, which overshoots,
  and card lift decelerates on `--ease-enter`. The usual "Apple" curves,
  `(0.25, 1, 0.5, 1)` and `(0.16, 1, 0.3, 1)`, are drift of `--ease-enter`.

Contrast was measured per pixel, before and after on the same harness, in both
themes at 1440×900 and 390×844, with the header scored at eight scroll
positions. Each figure is the worst ratio between the ink and a pixel its glyphs
cover:

| Text | Light before → after | Dark before → after |
| :--- | :--- | :--- |
| Nav label, header at rest | 8.56 → 8.64 | 12.16 → 12.17 |
| Active nav pill, header scrolled | 5.81 → 5.81 | 6.31 → 6.43 |
| Logo, header scrolled | 6.66 → 6.66 | 8.72 → 8.78 |
| Dropdown subtitle | 7.99 → 7.99 | 12.24 → 12.24 |
| Nav sheet, active row (390px) | 5.30 → 5.30 | 6.51 → 6.51 |
| Auth modal tab | 5.95 → 5.95 | 8.48 → 8.48 |
| Stat label / skill label | 8.33 / 6.19 → 8.33 / 6.24 | 11.51 / 8.33 → 11.51 / 8.46 |
| Résumé date (the floor) | 5.22 → 5.22 | 7.49 → 7.49 |

No row moved more than 2%: the largest gain is +1.9% and the largest drop
−1.1%. Scored the
[hero-frame way](FRONTEND.md#the-hero-glass-frame), as the worst pixel in each
line's box, one row moved further: the dark mobile logo, 8.62 → 8.06. Its 45px
line box reaches 3px into the 52px header's lit edge, so that metric is scoring
the rim. The glyphs themselves measure 8.68 → 8.71.

The consistency audit (2026-10-02) was measured on the same kind of harness:
1440×900, both themes, at rest and under emulated
`prefers-reduced-transparency` ("RT"), glyph-mask worst, before → after:

| Text | Light | Dark | Light, RT | Dark, RT |
| :--- | :--- | :--- | :--- | :--- |
| Terminal title | 8.37 → 8.37 | 10.87 → 10.87 | **1.33 → 12.47** | 10.69 → 10.69 |
| Terminal chip | 8.37 → 8.37 | 10.86 → 10.86 | **1.33 → 12.47** | 10.69 → 10.69 |
| Terminal chip, hovered | **1.42 → 6.35** | 6.45 → 8.81 | 5.81 → 9.78 | 6.35 → 8.67 |
| Palette input | 10.69 → 10.69 | 12.57 → 12.57 | **1.45 → 12.34** | 12.34 → 12.34 |
| Palette row | 8.14 → 8.14 | 9.01 → 9.01 | **1.33 → 9.63** | 9.63 → 9.63 |
| Stat label, hovered | 6.49 → 7.31 | 9.53 → 10.69 | 6.09 → 7.31 | 9.16 → 10.49 |
| Skill label, hovered | 4.73 → 4.97 | 5.08 → 5.64 | 4.61 → 4.93 | 5.07 → 5.56 |
| Nav label, hovered | 15.78 → 16.06 | 12.83 → 14.39 | 16.09 → 16.38 | 12.44 → 13.99 |
| Toast | 17.05 → 17.70 | 17.50 → 16.11 | 17.05 → 17.85 | 17.50 → 16.15 |
| Activity session label | 8.36 → 8.36 | 11.14 → 11.09 | 8.43 → 8.43 | 11.08 → 11.08 |
| Activity family chip | 15.59 → 15.59 | 11.71 → 11.84 | 15.59 → 15.59 | 11.67 → 11.67 |
| Admin window button | 8.71 → 8.71 | 11.94 → 12.37 | 8.73 → 8.73 | 12.39 → 12.39 |

The toast is the one deliberate drop: it moved from opaque `--bg` onto the
dense material, and it stays far above AAA. Every other row held within 2%
(the largest drop is −0.4%) or rose, and the lowest figure is 4.93. The pills
that lost their blur (the family chip and session label) and their glint (the
admin window) did not move, because what was behind them was a dense fill.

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
| accent | `--accent-fill` | `--accent-text` | primary action, amber |
| secondary | `--secondary-fill` | `--secondary-text` | emerald |
| data | `--data-fill` | `--data-text` | violet — **never a text ground** |

Fills are hex and variants are `hsl()`, and that split is deliberate: the
customiser's colour picker reports fills as hex, and "the value the picker shows
is the value the page paints" is either true of every control or it is not a
property anyone can rely on. The variants stay `hsl()` because their whole
content is "the fill's hue and saturation, darker".

`--on-accent` is dark ink (7.0:1 on amber, 8.9:1 on emerald) because `#fff`
failed WCAG AA sitewide before the token existed. `--on-accent-hover` is the
ink on `--accent-hover`: white on the light theme (4.73:1), whose hover is dark
enough to clear 4.5:1 against `--bg` and therefore too dark for dark ink
(4.00:1), and `--on-accent` on the dark theme (5.50:1). The two gradient icon
buttons keep `--on-accent`, because white fails their emerald end (2.62:1).
`--data-fill` is the one fill dark ink cannot sit on (3.6:1), which is why
violet appears only inside decorative gradients.

Beyond those: five **event-family** hues for the activity log — five rather than
ten, because five are learnable at a glance and ten need a legend — and the
status colours.

Two tokens serve the site backdrop. `--backdrop-tint` is mixed mostly out of
neutral slate with roughly a third of `--accent-text`, and is blended under the
image in `luminosity` mode so the drawing takes the theme's hue at a fraction
of its saturation — related to the accent, clearly subordinate to it, and
carried along by the customiser for free.

`--backdrop-scrim` is the odd one out: not a colour but a *wash of one*,
`color-mix(in srgb, var(--bg) 80%, transparent)` in the light theme and 85% in
the dark. It sits over the site backdrop image and is the only thing standing
between a technical drawing and every piece of body copy on the site, so it is
a contrast control rather than a decorative choice — lower it and the drawing's
hairlines start winning against secondary text. It follows `--bg`, so a rolled
palette takes the wash with it. See
[Static assets](FRONTEND.md#static-assets).

### Renaming a colour token is a two-file change

`clearCustomPalette()` in `js/theme-customizer.js` holds a literal list of the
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
- **Less glass is a token change, not a rule per surface.** One block,
  `prefers-reduced-transparency: reduce` or `prefers-contrast: more`, sets
  `--surface`, `--glass-fill` and `--glass-dense` to `--glass-solid`, and
  `--glass-filter` and both glints to `none`. `--glass-dark-bg` goes to `#0f172a`,
  not `--glass-solid`: that one follows the page theme, and as white under the
  terminal's light ink it measured 1.33:1. Increase Contrast turns Liquid
  Glass opaque on Apple's own platforms too. `@supports not (backdrop-filter)`
  redefines `--glass-fill` the same way. A new glass surface that names the
  tokens inherits all three for free, and one that restates a literal
  inherits none of them.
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

`scripts/build.mjs` fails the build past `BUDGETS_KIB` — 496 KiB of JS and
370 KiB of CSS, minified, with sourcemaps and images excluded (measured
491.5 KiB JS, 365.4 KiB CSS). `npm run lint:css`
runs Stylelint. Neither checks *taste*: rules 1–4 above are reviewed, not linted.
