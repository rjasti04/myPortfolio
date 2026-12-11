# Design System Inventory

What the frontend actually implements: every design token and where it is
used, the component patterns built on them, the accessibility patterns, and
the places where the implementation is duplicated, inconsistent or broken.
It is a **measurement**, pinned to commit `48871ad` (2026-10-01). Nothing in
it changes behaviour; the tokens it proposes sit in Part 2 of
`frontend/styles/tokens.css` and nothing references them yet.

| Question | Answer lives in | Wins on conflict |
| :--- | :--- | :--- |
| What value does the page paint? | `frontend/styles.css` (token region `styles.css:1-790`) | always |
| What are the rules for adding or changing a token? | [`DESIGN.md`](DESIGN.md) (ADR-024, ADR-025) | for rules |
| Where is a token used, what is duplicated, what is broken? | this file | for measurements |
| The whole vocabulary in one place, plus proposals | `frontend/styles/tokens.css` (reference only, never loaded) | never - it is a snapshot |
| How the styles are loaded and built | [`FRONTEND.md`](FRONTEND.md#styling) | for plumbing |

**Scope.** The SPA (`index.html`, `styles.css`, `auth-modal.css`), `/admin`
(`admin.css`), `/privacy` (`privacy.css`) and the app shelf (`crypto`, `json`,
`diff`, `cron`, `arcade`, plus `app-chrome.css` and `app-shared.css`). The two
predictors, `ucl.html` and `worldcup.html`, are out of scope by ADR-016 and
appear only where the apps share code with them.

**How it was checked.** Every count comes from a declaration-level PostCSS walk
of the stylesheets (definitions in [Method](#method)). Every `file:line` was
re-read against the source. Nothing was checked in a browser: the findings
table marks which conclusions follow from the source alone (**V**) and which
depend on a device or runtime (**P**).

**Citations.** `file:line` paths are relative to `frontend/` unless they start
with `docs/`, `scripts/` or `.claude/`. The selector is written next to the
line number so a citation that drifts can be found again with `grep`. Line
numbers are those of `48871ad`.

**Reading it.** Too long to read whole. Map it first:
`grep -n '^#\{2,3\} ' docs/design-system.md`, then read one section; list one
area's findings with `grep -n '^| A11Y-' docs/design-system.md`.

---

## The token layer

### Where tokens are declared

Eleven rule blocks in `styles.css` hold 266 declarations: 264 custom
properties with 184 distinct names, plus `color-scheme` twice. Part 1 of
`tokens.css` mirrors them in this order.

| # | Context | Selector | Lines | Tokens | Role |
| ---: | :--- | :--- | :--- | ---: | :--- |
| 1 | - | `:root` | `styles.css:2-439` | 157 + `color-scheme` | Light theme and every scale |
| 2 | `@media (width <=640px)` | `:root` | `styles.css:500-504` | 1 | 48px touch target |
| 3 | - | `body.dark-theme` | `styles.css:506-625` | 55 + `color-scheme` | Dark colour, wash, sheen, elevation |
| 4 | - | `body` | `styles.css:640-828` | 26 | Accent-derived aliases, legacy shadow aliases, glow, hero frame |
| 5 | `@media (width <=1150px)` | `:root` | `styles.css:7331-7358` | 8 | Compact header, page padding, rail |
| 6 | `@media (width <=640px)` | `:root` | `styles.css:7763-7766` | 1 | Phone `--header-height: 52px` (after block 5, TOK-3 resolved) |
| 7 | `@media (prefers-reduced-motion: reduce)` | `:root` | `styles.css:7947-7954` | 6 | Motion rungs to `0ms` |
| 8 | `@media (pointer: coarse)` | `:root` | `styles.css:8063-8065` | 1 | `--scroll-to-top-size` |
| 9 | `@media (prefers-contrast: more), (prefers-contrast: high)` | `:root` | `styles.css:8113-8117` | 3 | Darker ink and borders |
| 10 | same | `body.dark-theme` | `styles.css:8119-8124` | 4 | Lighter ink and borders |
| 11 | `@media (width <=900px)` | `:root` | `styles.css:8565-8571` | 1 | Heavier `--backdrop-scrim` |
| 12 | same | `body.dark-theme` | `styles.css:8573-8579` | 1 | Heavier `--backdrop-scrim` |

**Order decides two outcomes.** Block 6 comes after block 5, so phones get
`--header-height: 52px` (`styles.css:7764`) rather than the tablet `56px`
(finding TOK-3 resolved 2026-10-28). Block 8 comes after block 5, so on a touch
phone `--scroll-to-top-size` is the touch target, not 46px.

**Where a token is declared decides what it can see.** A `var()` inside a
custom property is resolved on the element that declares it. Tokens built from
accent or elevation tokens that `body.dark-theme` or the theme customiser
redefines (`--accent`, `--backdrop-tint`, `--shadow-sm`, `--shadow-md`,
`--shadow-xl`, `--glass-light-shadow`, `--glass-dark-shadow`) are declared on
`body` (`styles.css:674-690`) so they track both (findings TOK-1 and TOK-2
resolved 2026-10-28).

### Who writes and reads tokens at runtime

| Actor | What it touches |
| :--- | :--- |
| `getDerivedPalette` `js/theme-palette.js:183` | **Writes** 13 tokens onto `body.style` for a custom palette: `--accent-fill`, `--accent-text`, `--accent-hover`, `--accent-soft`, `--accent-mild`, `--on-accent`, `--on-accent-hover`, `--secondary-fill`, `--secondary-text`, `--data-fill`, `--data-text`, `--bg-gradient`, `--skill-bg` |
| `clearCustomPalette` `js/theme-palette.js:404` | **Removes** 18: the 13 above plus `--text`, `--bg`, `--surface`, `--card-bg`, `--border`, which an older palette format wrote |
| `motionMs(name, fallbackMs)` `js/config.js:34` | Reads `--motion-*` from the root element, cached for the life of the page; one caller, `motionMs("base", 180)` in `js/animations.js:17` |
| `js/navigation.js:838` | Reads `--mobile-bottom-nav` (set to `0`, so nothing is built; at `1` it builds `.mobile-bottom-nav` and pairs it with the dismissible `.mobile-wayfinding-hint` stored under `rj-mobile-hint-seen`) |
| `setProperty` in JS | Nine component properties are only ever set at runtime: `--chip-a`, `--chip-b`, `--chip-c`, `--color-popover-top` (`js/theme-customizer.js:551`, `:845-847`), `--stagger-delay` (`js/hero-title.js:64`), `--i`, `--h` (`js/chat.js:166-167`), `--ptr-travel`, `--ptr-progress` (`js/swipe-handler.js:331-332`) |

### Two theme switches

| Pages | Dark when | Set by | No-JS default |
| :--- | :--- | :--- | :--- |
| SPA, `/admin`, `/privacy` | `body.dark-theme` | the CSP-pinned inline bootstrap and `js/theme.js` | light (`color-scheme: light`, `styles.css:13`) |
| crypto, json, diff, cron | `[data-theme="dark"]` on `<html>` | `js/app-shared/theme-prepaint.js:32` | dark (the HTML ships `data-theme="dark"`) |
| arcade | always | - (`color-scheme: dark`, `arcade.css:64`) | dark |

All pages share the `localStorage` key `theme`. With no saved choice, both the
SPA and the apps query `(prefers-color-scheme: dark)` (`js/app-shared/theme-prepaint.js:30`),
so a visitor who has expressed no preference sees a light page on both (**fixed
2026-11-12**, `APP-7`).

### Dead, alias and component-scoped tokens

- **Dead (no consumer in CSS, JS or HTML), 11:** `--accent-hue`, `--accent-sat`,
  `--fam-tap-soft`, `--fam-pref-soft`, `--fam-reach-soft`, `--fam-sys-soft`,
  `--text-5xl`, `--text-h2`, `--color-accent`, `--text-primary`,
  `--border-color`.
- **Reached only through other tokens:** `--shadow-ring` and `--shadow-ambient`
  (inside `--elev-1` to `--elev-4`); `--data-text` has no direct CSS use - it
  reaches the page through `--badge-ink` in `admin.css` and through the
  customiser.
- **Legacy aliases still in use:** the text aliases (`--text-h3` 4 uses,
  `--text-body-lg` 5, `--text-body` 4, `--text-body-sm` 27, `--text-body-xs`
  15 - 55 in all), `--shadow-sm`/`-md`/`-xl` (5 uses), `--line-height-body`
  (3), `--primary-strong` (1), `--text-muted` (4, plus 2 in JS).
- **Component-scoped (component API, not tokens):** 52 declarations of 25
  names - `header.scrolled` `--header-height` (`styles.css:1152`),
  `--reveal-delay` (`styles.css:2332-2352`), `--card-pad-block` and
  `--card-pad-inline` on `#resume .item` (`styles.css:4609`), `--ai-*` on
  `#ai` (`styles.css:11212`), `--bottom-nav-*` on `.mobile-bottom-nav`
  (`styles.css:13572`), `--auth-hang` (`auth-modal.css:5`), `--admin-*` and
  `--badge-ink` (`admin.css:24-30`, `admin.css:1288`).

---

## Foundations

Counts below are across the four SPA stylesheets (`styles.css`,
`auth-modal.css`, `admin.css`, `privacy.css`) unless a row says otherwise.
"Uses" means `var()` references in ordinary declarations; references from
one token to another are not counted.

### Colour

Three fills, their text variants and their inks, in both themes. The rules
(three-hue separation, measured contrast) are DESIGN.md's; this is what is
there.

| Token | Light | Dark | High-contrast override | Uses | First use |
| :--- | :--- | :--- | :--- | ---: | :--- |
| `--accent-fill` | `#d88d31` | `hsl(33, 68%, 55%)` | - | 79 | `.skip-link` `styles.css:868` |
| `--accent-text` | `hsl(33, 68%, 30%)` | `hsl(33, 68%, 65%)` | `hsl(33, 68%, 22%)` / `hsl(33, 100%, 76%)` | 108 | `.hamburger-btn` `styles.css:1214` |
| `--accent-hover` | `hsl(33, 68%, 37.6%)` | `hsl(33, 68%, 45%)` | - | 15 | `.home-btn:hover` `styles.css:3741` |
| `--accent-soft` / `--accent-mild` | alpha 0.15 / 0.58 | 0.20 / 0.58 | - | 79 / 35 | `.skeleton` `styles.css:834` |
| `--secondary-fill` / `--secondary-text` | `#36c987` / `hsl(153, 58%, 28%)` | fill unchanged / `hsl(153, 58%, 55%)` | - | 11 / 5 | `styles.css:4394` |
| `--data-fill` / `--data-text` | `#9442d7` / `hsl(273, 65%, 42%)` | fill unchanged / `hsl(273, 65%, 75%)` | - | 3 / 0 | `styles.css:5781` |
| `--on-accent` / `--on-accent-hover` | `#14100a` / `#fff` | `#14100a` / `var(--on-accent)` | - | 40 / 10 | `.skip-link` `styles.css:869` |
| `--bg` | `#f8fafb` | `#0a0e14` | - | 19 | `body` `styles.css:959` |
| `--text` | `#0f172a` | `#f0f4f8` | - / `#ffffff` | 101 | `body` `styles.css:958` |
| `--muted` | `#3f4b5a` | `#cbd5e1` | `#334155` / `#e2e8f0` | 138 | `styles.css:930` |
| `--border` | `hsl(220, 39%, 11%, 0.13)` | `hsl(210, 20%, 98%, 0.14)` | 0.30 alpha both | 129 | `styles.css:919` |
| `--control-border` | `#64748b` | `#7a7a83` | - | 13 | `.theme-save-name` `styles.css:1840` |
| `--surface` / `--surface-soft` / `--card-bg` | white at 0.92 / 0.70 / `var(--surface)` | `hsl(210, 30%, 12%)` at 0.90 / 0.68 | - | 14 / 8 / 19 | `styles.css:1162` |
| `--skill-bg` | `hsl(33, 40%, 97%, 0.85)` | `hsl(210, 20%, 14%, 0.72)` | - | 20 | `.skeleton` `styles.css:834` |
| `--color-success` / `-warning` / `-error` | `#047857` / `#b45309` / `#be123c` | `#34d399` / `#fbbf24` / `#fb7185` | - | 25 / 5 / 47 | `styles.css:5227` |
| `--color-success-fill` / `-warning-fill` / `-error-fill` | `#047857` / `#f59e0b` / `#be123c` | **not redefined** | - | 2 / 5 / 6 | `.noscript-banner` `styles.css:896` |
| `--on-error` / `--on-warning` | `#fff` / `#0f172a` | not redefined | - | 4 / 2 | `styles.css:897` |
| `--fam-nav`, `--fam-tap`, `--fam-pref`, `--fam-reach`, `--fam-sys` | amber, teal, violet, lime, slate | lifted | - | 6, 3, 3, 3, 3 | `styles.css:10176` |
| `--terminal-*` (7), `--code-action*` (2) | fixed terminal palette | `--code-action*` only | - | 1-9 each | `styles.css:2662` |

**The status pairs have a rule the stylesheet does not state.** The `-fill`
tokens keep one value in both themes and carry `--on-error` / `--on-warning`
ink. The plain `--color-*` tokens flip lighter in the dark theme because they
are *text* colours. Using a plain one as a background under white ink is
fine in the light theme (6.29:1 on `#be123c`, 5.48:1 on `#047857`) and fails
in the dark one (2.69:1, 1.92:1) - finding COL-1.

**Literal colours outside the token layer:** 33 hex literals (20 distinct,
mostly `#fff` and `#000`) and 98 `rgb()`/`hsl()` literals (76 distinct) in
ordinary declarations. Most are the dark-theme glass chrome written as
`rgba(15, 23, 42, a)` at five alphas (0.72, 0.78, 0.88, 0.92 and the token's
0.86) and black/white shadow alphas.

### Typography

| Aspect | Implemented | Where |
| :--- | :--- | :--- |
| Body family | `"Plus Jakarta Sans", 'Jakarta Fallback', system-ui, ...` - no token | `body` `styles.css:957`; the metric-matched fallback face `styles.css:947-954` |
| Shipped faces | Jakarta 400/600/700/800 (latin, latin-ext), Sniglet 800 A-Z (arcade wordmark), Font Awesome Free 900 + Brands 400 (subset) | `fonts.css`, generated by `scripts/vendor_fonts.py` |
| Monospace | 7 stacks, no token; the common one (11 declarations) is `ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace` | `pre code.highlighted-code` `styles.css:1561`; variants at `styles.css:9071`, `styles.css:12245` (`'Fira Code'`, not shipped), `styles.css:13444`, `styles.css:2957` (matrix mode) |
| Size ramp | 11 rungs, Major Second from 16px, plus 7 fluid steps | `styles.css:169-208` |
| Size usage | 306 of 342 `font-size` declarations use `--text-*`; 18 of the 36 literals are in `auth-modal.css` (`0.75rem`, `0.85rem`, `0.8rem`, `11px`, `14px`) | `.auth-error` `auth-modal.css:159` |
| Weight | 96 declarations use `--weight-*`; 75 are literals: `700` x39, `600` x28, `800` x5, `500`, `bold`, `900` | `font-weight: 500` `auth-modal.css:414` renders at 400; `900` at `styles.css:9208` selects the Font Awesome solid face and is correct |
| Line height | 57 use `--leading-*`; literals `1` x15, `1.5` x2, `1.6` x1 | `.home-btn` `styles.css:3699` |
| Tracking | 42 use `--tracking-*`; literals `0.04em` (= `--tracking-wide`), `0.5px`, `normal` | `.cmd-palette-kind` `styles.css:14004`, `auth-modal.css:154` |

### Spacing

Eight rungs, `--space-3xs` (2px) to `--space-2xl` (32px). 424 of the 914
padding, margin and gap declarations reference a rung. The literals that
remain, by value:

| Value | Count | On the ramp? | Where most of them are (`styles.css` regions) |
| :--- | ---: | :--- | :--- |
| 10px | 67 | no - recorded exception | AI PAGE 18, CODE BLOCKS 9, ACTIVITY 9, CONTACT & FORMS 6, CHAT 5 - 14 regions in all |
| 12px | 48 | yes (`--space-md`) | HOME HERO 6, CODE BLOCKS 5, RESPONSIVE 5, CHAT 5 |
| 14px | 43 | no - recorded exception | AI PAGE 13, CONTACT & FORMS 6, RESPONSIVE 6 |
| 8px | 42 | yes (`--space-sm`) | CODE BLOCKS 6, MODALS & TOASTS 6 |
| 6px | 30 | yes (`--space-xs`) | CODE BLOCKS 8 |
| 16px | 27 | yes (`--space-lg`) | spread over 11 regions |
| 4px | 21 | yes (`--space-2xs`) | spread over 12 regions |
| 20px | 19 | **no, and no recorded reason** | BASE 5, MODALS & TOASTS 3, CHAT 3, RESPONSIVE 3 |
| 18px | 17 | no - recorded exception | AI PAGE 6 |
| 2px | 15 | yes (`--space-3xs`) | - |
| 24px | 13 | yes (`--space-xl`) | RESPONSIVE 4 |
| 22px / 40px | 9 / 9 | no | CONTACT & FORMS, AI PAGE |
| 15px | 5 | no | CHAT WIDGET (`.chat-widget` `styles.css:8853`) |

`auth-modal.css` spaces in `rem` (`0.5rem`, `1rem`, `1.5rem`, ...) rather than
on the ramp. Layout spacing has its own tokens: `--page-pad-block-start`,
`--page-pad-inline`, `--page-card-offset`, `--measure` (68ch) and the rail
insets.

### Radius

Eight rungs plus the alias `--radius` (= `--radius-xl`, 20px, the content-card
radius). 143 of 237 `border-radius` declarations use a token. Literals: `50%`
x21 (circles), `999px` x13 (the value of `--radius-full`), `8px` x13, `4px`
x10, `12px` x6, `6px` x6, `10px` x4, then 14, 16, 18 and 20px twice each.

### Elevation, glow, glass, sheen and wash

| Family | Tokens | Uses | Notes |
| :--- | :--- | :--- | :--- |
| Elevation | `--elev-1` to `--elev-4` | 8, 9, 12, 2 | Ring plus ambient; redeclared on `body.dark-theme` so they follow the theme |
| Legacy shadows | `--shadow-sm`, `--shadow-md`, `--shadow-xl` | 1, 2, 2 | Declared on `body` so they follow `body.dark-theme` (`TOK-1` resolved 2026-10-28) |
| Glow | `--glow-sm`, `--glow-md`, `--glow-lg`, `--glow-ring` | 1, 8, 4, 3 | On `body`, so they follow the accent and the customiser |
| Blur | `--blur-sm` 8px, `--blur-md` 12px, `--blur-lg` 16px, `--blur-xl` 24px | 10, 8, 11, 10 | Plus `--hero-frame-blur` 2px |
| Glass | `--glass-light-shadow`, `--glass-dark-*` (bg, border, shadow), `--glass-saturate` 180%; since 2026-10-02 the Liquid Glass material `--glass-filter`, `--glass-fill`, `--glass-dense`, `--glass-solid`, `--glass-rim`, `--glass-sheen`, plus `--glass-rim-dark` and `--glass-sheen-dark` for the surfaces that are dark in both themes. `--glass-light-bg`, `-border` and `-blur` and `--glass-dark-blur` were retired the same day, having no consumer left | 1-6 each; `--glass-filter` 18, `--glass-rim` 23, `--glass-sheen` 11 | One saturation: every glass surface names `--glass-filter` rather than a literal ([DESIGN.md](DESIGN.md#liquid-glass)) |
| Sheen and wash | `--sheen-edge`, `--sheen-wash` (+ `-strong`), `--wash-raise`, `--wash-sink` | 2, 3, 26, 11 | Sign flips between themes by design |

Of 97 `box-shadow` declarations, 56 use a token, 17 are `none` and 24 are
literal. The literal ones that repeat: the floating-menu shadow, written
twice per theme (`.header-dropdown-container` `styles.css:1478` and `#nav-menu`
`styles.css:7182`; dark `styles.css:1488`, `styles.css:7199`), and two card
hovers that drift from each other (`.stat-card:hover` `styles.css:5803`,
`.skill-group:hover` `styles.css:6147`).

### Motion

| Token | Value | Uses | Token | Value | Uses |
| :--- | :--- | ---: | :--- | :--- | ---: |
| `--motion-fast` | 120ms | 69 | `--ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | 326 |
| `--motion-base` | 180ms | 213 | `--ease-enter` | `cubic-bezier(0.22, 1, 0.36, 1)` | 33 |
| `--motion-medium` | 240ms | 79 | `--ease-press` | `cubic-bezier(0.34, 1.2, 0.64, 1)` | 9 |
| `--motion-slow` | 320ms | 4 | five signature easings | one effect each | 1 each |
| `--motion-page` | 200ms | 2 | | | |
| `--motion-reveal` | 520ms | 3 | | | |
| `--motion-shimmer` | 1400ms | 3 | | | |

148 of 157 transition declarations use a `--motion-*` rung. The literals:
the three signature durations DESIGN.md names (`0.35s`, `0.45s`, `760ms`),
`0.2s` twice in `auth-modal.css:316`, and 15 literal easings in six
declarations - `ease` in `.code-copy-btn` `styles.css:1630`, `.msg-actions`
`styles.css:9125`, `.msg-action-btn` `styles.css:9198`, `.copy-tooltip`
`styles.css:9278`; `ease-out` in `.hero-char.is-hovered` `styles.css:2497`
and `.hero-char.is-recovering` `styles.css:2503`. Ambient loops (a 10s
scanline, a 2.4s pulse, 1-1.5s spinners and shimmers) are literal by design.

**Keyframes - 28 in the SPA stylesheets.** By job:

| Job | Keyframes |
| :--- | :--- |
| Fade and rise in | `section-enter` `styles.css:8748`, `ai-turn-in` `styles.css:12080`, `messageFade` `styles.css:12093`, `slide-fade-in` `auth-modal.css:107`, `slideInUp` `styles.css:9396`, `actArrive` `styles.css:10801`, `slide-up` `styles.css:2296`, `backdrop-fade-in` `styles.css:1071` |
| Loading sweep | `skeleton-loading` `styles.css:843`, `app-media-loading` `styles.css:8375`, `auth-session-shimmer` `auth-modal.css:805`, `admin-shimmer` `admin.css:1396` |
| Rotation | `customizer-shuffle-spin` `styles.css:2021`, `ptr-spin` `styles.css:13325`, `admin-spin` `admin.css:131` |
| Pulse and beat | `actBeat` `styles.css:9724`, `admin-pulse` `admin.css:494`, `voice-wave-pulse` `styles.css:12832`, `thinking-bounce` `styles.css:12960`, `blink` `styles.css:12887` |
| Signature effects | `kinetic-optical-rollup` `styles.css:2506`, `hero-char-failsafe` `styles.css:2472`, `gradient-shift` `styles.css:2386`, `scanline` `styles.css:2935`, `sheen-sweep` `styles.css:5914`, `btn-shine` `styles.css:6025`, `act-chain-flow` `styles.css:10000`, `ripple-animation` `styles.css:13495` |

Byte-identical bodies: `ai-turn-in` = `messageFade` = `slide-fade-in`;
`app-media-loading` = `auth-session-shimmer`; `ptr-spin` = `admin-spin`.
Names mix kebab-case and camelCase (`actBeat`, `actArrive`, `slideInUp`,
`messageFade`). The app stylesheets define no keyframes.

**Reduced motion.** `styles.css:7585-7623` zeroes the motion rungs and caps
every animation and transition at `0.001ms`; `--motion-shimmer` is not zeroed,
which the cap makes harmless. `auth-modal.css:815` and `admin.css:1406` add
targeted rules; `arcade.css:1171` and `cron.css:795` are the apps' only ones.
In JS, 9 modules import `prefersReducedMotion` from `js/config.js:6`; six query
it themselves (`js/activity.js:1337` among them).

### Breakpoints

`styles.css` writes all 72 media queries in range syntax. The documented tiers
(the comment above the dark theme, `styles.css:454-461`) and how often each is
used:

| Tier | Purpose | Queries naming it |
| ---: | :--- | :--- |
| 480 | phones | 2 |
| 640 | large phones, carousel switch | 13, plus 1 at 641 |
| 768 | tablets | 8, plus 1 at 767 and 2 at 769 |
| 1024 | tablet landscape ceiling | 4, plus 1 at 1025 |
| 1150 | header and nav switch to desktop | 9 |
| 1280 | wide desktop | 3 |

Off the tiers: 900 and 901 for the hero frame (`@media (width <=900px)`
`styles.css:3195`, `(width >=901px)` `styles.css:3958`, and `(width >=900px)`
`styles.css:10048`, which overlaps `<=900px` at exactly 900px), then 350, 375,
380, 400, 411, 430, 560 and 600 for small-phone tweaks (`styles.css:13226`,
`7497`, `4247`, `11120`, `4312`, `4221`, `4234`, `4215`). `admin.css` adds 860
and 1100 plus `orientation: portrait`.

JS restates tiers in `matchMedia` or `innerWidth` checks: `js/config.js:8`
(1150), `js/config.js:12` (768), `js/skills-carousel.js:4` (640),
`js/terminal/index.js:15` (768), `js/chat.js:370` (768) and
`js/diff/diff-ui.js:27` (640, tested with `<`). The app pages use
`max-width`/`min-width` syntax and their own widths: 430, 480, 620, 640, 860,
900, 960, 1023, 1080.

### Layering

There is no z-index scale, and there are two stacking scopes. `.layout`
(`styles.css:1094`) is `position: relative; z-index: 1`, so everything inside
it - header, menus, chat widget - stacks only against its siblings and paints
below every body-level layer, whatever its own number.

| Scope | Value | Element | Where |
| :--- | ---: | :--- | :--- |
| body | 100000 | `.skip-link` | `styles.css:871` |
| body | 99999 | `.noscript-banner` | `styles.css:895` |
| body | 10001 | `.update-banner` (and confetti, inline, `js/confetti.js:28`) | `styles.css:9334` |
| body | 10000 | `.auth-modal-overlay`, `.keyboard-overlay`, `.offline-banner` | `auth-modal.css:11`, `styles.css:13389`, `styles.css:13812` |
| body | 9998 | `.noise-overlay` | `styles.css:8220` |
| body | 3000 | `.toast-container` | `styles.css:6525` |
| body | 2100 | `.confirm-modal` | `styles.css:6659` |
| body | 2000 | `.pdf-modal` | `styles.css:6733` |
| body | 1200 | `.cmd-palette` | `styles.css:13861` |
| body | 999 / 900 | `.scroll-to-top` / `.ptr-indicator--viewport` | `styles.css:13543`, `styles.css:13286` |
| `.layout` | 9999 | `.chat-widget` | `styles.css:8849` |
| `.layout` | 1350 | `.custom-color-popover` | `styles.css:2128` |
| `.layout` | 1300 | `header` while a menu is open, `.header-dropdown-menu`, `#nav-menu`, `.nav-user-dropdown` | `styles.css:993`, `styles.css:1447`, `styles.css:7181`, `auth-modal.css:288` |
| `.layout` | 1200 | `.layout::after` scrim | `styles.css:1014` |
| `.layout` | 1100 / 1000 | `.hamburger-btn` / `header` | `styles.css:1218`, `styles.css:1133` |

The body-level order has two inversions: the confirm dialog and the toasts
sit under the auth modal that opens them (findings Z-1, Z-2).

### Scrims

Seven overlay washes, seven alphas: `.ai-sidebar-scrim` 0.45
(`styles.css:11351`), `.cmd-palette-backdrop` 0.55 slate (`styles.css:13884`),
the `.layout::after` scrim 0.6 (`styles.css:1011`, 0.78 dark at
`styles.css:1022`), `.keyboard-overlay` 0.6 (`styles.css:13386`),
`.auth-modal-overlay` 0.65 (`auth-modal.css:9`), `.confirm-modal` 0.7
(`styles.css:6664`), `.pdf-modal` 0.85 (`styles.css:6731`). Blur is
`--blur-sm` everywhere except the auth overlay's `--blur-lg`.

---

## Components

Patterns, not a component model: ADR-001 keeps the frontend vanilla, so a
"component" here is a family of selectors that do one job.

### Buttons

| Family | Selector | Shape and tokens | States |
| :--- | :--- | :--- | :--- |
| Primary | `.btn` `styles.css:5849` | `--accent-fill` on `--on-accent`, `--radius-md`, padding `--space-lg` 36px, `--glow-md` | hover `.btn:hover` `styles.css:5928` lifts and swaps to `--accent-hover`/`--on-accent-hover`; focus via the shared list at `styles.css:1491`; no base `:disabled` |
| Outline | `.btn.btn-outline` `styles.css:5957` | transparent, `--accent-text`, 2px `--accent-fill` border | used by customiser Reset (`index.html:655`), confirm Cancel (`js/confirm-dialog.js:49`), chat retry (`js/chat.js:2257`) |
| Hero pills | `.hero-buttons .btn` `styles.css:5973` | `--radius-full`; outline variant uses `--control-accent-border` | `btn-shine` sheen |
| Landing controls | `.home-btn` `styles.css:3680`, `.home-social` `styles.css:3796` | 44px floor, 2px `--control-accent-border`, `--radius-full` / circle | focus 3px `--focus-ring` +3px (`styles.css:3774`, `styles.css:3822`) |
| Contact submit | `.contact-submit-btn` `styles.css:5494` | gradient `--accent-fill` to `--secondary-fill` - overridden, see BTN-2 | disabled at 0.72 opacity, `cursor: progress` |
| Auth | `.auth-submit-btn` `auth-modal.css:148`, `.auth-btn-warning` `auth-modal.css:705`, `.auth-btn-danger` `auth-modal.css:711` | `-fill` tokens with `--on-warning`/`--on-error` ink | "disabled" is `[aria-disabled]` at 0.6 |
| Destructive confirm | `.confirm-modal-confirm.is-destructive` `styles.css:6714` | `--color-error-fill` on `--on-error` | `filter: brightness(0.92)` on hover |
| Header icons | `.header-icon-btn` `styles.css:8615` | 44px circle (`--header-action-size`), `--accent-text` | `scale(1.08)` on hover |
| Floating | `.chat-toggle-btn` `styles.css:8856`, `.scroll-to-top` `styles.css:13519` | accent-to-secondary gradient discs | - |
| Composer | `.chat-send-btn` `styles.css:9416`, `.ai-send-btn` `styles.css:12615` | 44px token discs | - |
| Close | `.dropdown-panel-close` `styles.css:1364` and eight other recipes | 32-44px, circle or square | rotate 90deg on hover |
| Pills and chips | `.app-filter-chip` (shared base `styles.css:4418`), `.contact-prompt` `styles.css:5302`, `.preset-btn` `styles.css:1901` | `--radius-full`, `--min-touch-target` | pressed styles differ (see A11Y-7) |

### Cards and surfaces

| Surface | Selector | Ground | Radius | Elevation |
| :--- | :--- | :--- | :--- | :--- |
| Card primitive | `.item` `styles.css:4441` | `--card-bg`, `--border` | `--radius` | `--elev-1`; hover shifts the edge and steps to `--elev-2`, no lift |
| Résumé card | `#resume .item` `styles.css:4608` | same | same | `--elev-2`, hover `--elev-3` |
| Contact card | `.contact-section` `styles.css:5034` | same | same | `--shadow-md` (TOK-1) |
| Glass panels | `.glass-light` `styles.css:813`, `.glass-dark` `styles.css:822` | `--glass-*` | `--radius`, `--radius-md` | glass shadows (TOK-1) |
| Stat and skill tiles | `.stat-card` `styles.css:5751`, `.skill-group` `styles.css:6113` | `.glass-light` (`--card-bg`, edge `--border`); the light hover layers `--sheen-wash` over the fill | `--radius` | `--elev-1`, hover `--elev-3` |
| Activity | `.act-card, .act-bar` `styles.css:9534` | `--card-bg` | `--radius-lg` - the one content card not on `--radius` | - |
| Floating panels | `.chat-dialog` `styles.css:8895`, `.ai-container` `styles.css:11306` | `--card-bg` + `--glass-filter`; the chat dialog adds `--glass-sheen` and `--glass-rim`. Since 2026-10-03 `.ai-container` takes no blur ([DESIGN.md](DESIGN.md#liquid-glass)) | - | `--elev-3` |
| Landing frame | `.home-hero` `styles.css:4042` | `--hero-frame-*` | `--radius-2xl` | `--hero-frame-glow` |
| Admin and privacy | `.admin-card` `admin.css:604`, `.privacy-card` `privacy.css:50` | `--card-bg`; no blur since 2026-10-03 ([DESIGN.md](DESIGN.md#liquid-glass)) | - | `--elev-1` |

### Forms

There is no `<select>`, checkbox, radio or `<fieldset>` in `index.html`.

| Control | Selector | Notes |
| :--- | :--- | :--- |
| Contact fields | `.form-group input` `styles.css:5620`; floating label `.floating-label-group .form-label` `styles.css:5564` | `--control-border`, `--bg`, 8px radius literal; `[aria-invalid]` turns `--color-error` (`styles.css:5646`) |
| Validation icons | `.input-wrapper input:not(:placeholder-shown):valid` `styles.css:5651`, `:invalid` `styles.css:5659` | data-URI SVGs with the light-theme colours hard-coded (`%23047857`, `%23be123c`) in both themes; 3.53:1 and 3.08:1 on the dark ground |
| Contact message | `.form-group textarea` `styles.css:8779` | lives in the SECTION ROUTER region; overrides `.contact-form textarea` (`styles.css:5475`) |
| Messages | `.form-error-message` `styles.css:5680`, `.form-status` `styles.css:5694`, `.form-counter` `styles.css:5373` | the counter's limit state uses `--color-warning` (`styles.css:5381`) |
| Auth fields | `.auth-form .floating-label-group input` `auth-modal.css:345` | own floating-label logic (`auth-modal.css:374`); focus is a 1px `box-shadow` ring with `outline: none` (`auth-modal.css:368`) |
| Chat composer | `.chat-input` `styles.css:9302` | focus 3px `--focus-ring` +2px (`styles.css:9321`) |
| AI composer | `.ai-input-form` `styles.css:12523` | `:focus-within` adds `--glow-ring` (`styles.css:12540`); its textarea sets `outline: none` (`styles.css:12556`) |
| Touch font floor | `@media (pointer: coarse)` `styles.css:7633-7645` | `max(16px, 1rem)` on text inputs, textarea, select - beaten twice (FRM-1) |

### Navigation

| Part | Selector | Notes |
| :--- | :--- | :--- |
| Header | `header` `styles.css:1099` | pill (`999px` literal), `--glass-fill` under `--glass-filter`; `.scrolled` switches to `--glass-dense` and `--elev-3` (`styles.css:1149`) |
| Desktop links | `#nav-menu a` `styles.css:1273` | active is `.active` plus `aria-current="page"`, painted `--accent-soft`/`--accent-text` (`styles.css:1306`) |
| Mobile sheet (<=1150px) | `#nav-menu` `styles.css:7160` | fixed sheet at z 1300, `--glass-dense` (the dark-theme literal copy is gone, 2026-10-02) |
| Dropdowns | `.header-dropdown-container` `styles.css:1467`, `.nav-user-dropdown` `auth-modal.css:267`, `.session-dropdown-menu` `styles.css:11666` | three implementations (NAV-1) |
| Command palette | `.cmd-palette` `styles.css:13858` | Ctrl/Cmd+K, always dark, 14px radius |
| Skip link | `.skip-link` `styles.css:864` | z 100000; on `index.html`, `admin.html`, `privacy.html` only |
| Mobile bottom nav | `.mobile-bottom-nav` `styles.css:14739` | switched off (`--mobile-bottom-nav: 0`, `--mobile-bottom-nav-height: 0px` at `width <= 1150px`); when on, icon-only links (`aria-label`/`title`, no text label), paired with dismissible `.mobile-wayfinding-hint` |

### Modals, dialogs and overlays

All dialogs are `div`s with a role; there is no `<dialog>` element.

| Surface | Markup | Focus management | Layer |
| :--- | :--- | :--- | ---: |
| Auth modal | `.auth-modal-overlay` `index.html:2172` | `js/modal.js` - trap, Escape, restore, background `inert` | 10000 |
| PDF viewer | `.pdf-modal` `index.html:430` | `js/modal.js` | 2000 |
| Confirm dialog | `.confirm-modal`, built by `js/confirm-dialog.js` | `js/modal.js` | 2100 |
| Chat window | `.chat-dialog` `index.html:2110` | its own trap in `js/chat.js` | inside `.layout` |
| Command palette | `.cmd-palette` | Tab blocked, Escape, restore (`js/terminal/palette.js`) | 1200 |
| Shortcuts overlay | `.keyboard-overlay` `index.html:2613` | **none** - no role, focus never moves in (MOD-1) | 10000 |
| Colour popover | `.custom-color-popover` `index.html:636` | `aria-modal="false"` | inside `.layout` |

### Alerts, toasts and status

| Pattern | Selector | Notes |
| :--- | :--- | :--- |
| Toast | `.toast` `styles.css:6532`, `showToast(message, type)` `js/utils.js:47` | success, error and info variants, no warning; 12px radius and literal shadow; error is `role="alert"` inside an `aria-live` container (`index.html:417`) |
| Banners | `.noscript-banner` `styles.css:890`, `.offline-banner` `styles.css:13808`, `.update-banner` `styles.css:9330` | the first two pair `-fill` tokens with their `--on-*` ink correctly |
| Inline status | `.form-status` `styles.css:5694`, `.auth-warning-box` `auth-modal.css:721`, `.chat-error-boundary` `styles.css:13335` | |
| Copy feedback | `.contact-copy-btn[data-copied]` `styles.css:5226`, `.copy-tooltip` `styles.css:9264`, `.code-copy-btn.copied` `styles.css:1643` | three mechanisms: attribute, tooltip, class |
| Status dots | `.act-live-dot` `styles.css:9702`; terminal `.dot-red` `styles.css:2645` | the terminal dots use the `-fill` tokens |

### Loading states

| Pattern | Selector | Notes |
| :--- | :--- | :--- |
| Skeleton | `.skeleton` `styles.css:833` | its only SPA consumer is restyled by `styles.css:10379-10383` |
| Media placeholder | `.app-tile-media::before` `styles.css:8365` | `app-media-loading`, `--motion-shimmer` |
| Session list | `auth-modal.css:776` | `auth-session-shimmer` |
| Pull to refresh | `.ptr-indicator` `styles.css:13260`, `.ptr-spinner` `styles.css:13304` | `ptr-spin` |
| Typing and thinking | `.typing-indicator` `styles.css:12899`, `.thinking-dots span` `styles.css:12944`, `.streaming::after` `styles.css:12879` | `thinking-bounce`, `blink` |
| Spinner icons | `fa-spin` set by `js/form.js:10`, `js/auth-ui.js:531`, `js/chat.js:1525`, `js/activity.js:388`, `js/resume-pdf.js:94` | **no CSS rule exists** (LDG-1) |
| Busy | `aria-busy` styled only on `.act-stats` (`styles.css:10368`) | pending opacities vary: 0.35, 0.45, 0.6, 0.65, 0.72 |

---

## Accessibility patterns

**Focus rings.** 43 rules in the SPA stylesheets set an outline on `:focus`,
`:focus-visible` or `:focus-within`:

| Recipe | Rules | Example |
| :--- | ---: | :--- |
| `3px solid var(--focus-ring)`, offset 3px | 12 | `.home-btn:focus-visible` `styles.css:3774` |
| `3px solid var(--focus-ring)`, offset 2px | 8 | `.chat-input:focus-visible` `styles.css:9321` |
| `3px solid var(--focus-ring)`, offset -3px | 4 | `.toast-close:focus-visible` `styles.css:6615` |
| `2px solid var(--focus-ring)`, various offsets | 9 | `.nav-user-profile:focus-visible` `auth-modal.css:249` |
| `3px solid var(--on-accent)`, offset -3px | 1 | `.skip-link:focus` `styles.css:881` |
| `2px solid var(--accent)`, offset 6px | 1 | `.home-portrait-flip:focus-visible` `styles.css:3416` |
| `outline: none` | 8 | programmatic targets such as `section:focus` `styles.css:8719`, or replaced by a `box-shadow` or a `::after` ring |

`--focus-ring` is `var(--accent-text)` on `body` (`styles.css:609`). Under
`prefers-contrast`, the header and button group widen to a 4px `currentColor`
outline (`styles.css:1520`).

**Screen-reader utilities.** `.sr-only` `styles.css:1034` is the full recipe
(`clip`, `clip-path`, `white-space`, `border`). The apps define their own:
`.visually-hidden` `arcade.css:148`, `.sr-only, .visually-hidden`
`crypto.css:121`, `.sr-only` `diff.css:151`, `.sr-only` `json.css:126` - all
with the shorter `clip-path` body. Live regions: `#route-announcer`
(`index.html:424`), the toast container (`index.html:417`), the terminal log,
and the chat and AI message lists.

**Focus management.** `js/modal.js` (`openModal`, `closeModal`) traps focus,
handles Escape, restores focus and makes everything outside the dialog `inert`
for the auth, PDF and confirm dialogs. The chat window, command palette, nav
menu, header dropdowns, the app `?` sheet and the arcade overlays each carry
their own trap; the SPA's `?` overlay has none (MOD-1).

**Contrast and forced colours.** `prefers-contrast` appears in CSS in
`styles.css` (`styles.css:1520`, `styles.css:7716`), written `(more), (high)`,
and in JS in `js/theme-bootstrap.js` and `js/theme-customizer.js`, which omit
or remove inline `--accent-text` when high contrast matches so CSS's darker
high-contrast ink wins (`A11Y-6`, **fixed 2026-11-12**). `forced-colors` appears
only at `styles.css:7684-7713` and covers the three gradient-text rules.

**Touch.** `--min-touch-target` (44px, 48px at `width <=640px`) has 64 uses in
the SPA stylesheets; the app stylesheets do not have the token and write 44px.

**State classes.** "Open" is spelled `.is-open`, `.show`, `.show-menu`,
`.active`, `.visible`, `.is-visible` and `.toast-show`; "hidden" is `.hidden`
(`display: none !important`, `styles.css:802`), `.is-hidden`, `[hidden]`
(`styles.css:809`) or an inline `style.display`.

---

## App vocabularies

The four tool apps (crypto, json, diff, cron) share one Tailwind-slate
vocabulary, declared separately in each file, that reuses SPA token names
with different values. arcade has a third, dark-only one.

| Token | SPA | crypto, json, diff, cron | Effect of copying CSS across |
| :--- | :--- | :--- | :--- |
| `--radius-sm` | 8px | 6px | Corners shrink |
| `--radius-md` | 12px | 10px (off the SPA scale) | Corners shrink |
| `--radius-full` | 999px | 9999px | None visible |
| `--shadow-sm`, `--shadow-md` | `var(--elev-2)` | Tailwind literals; only cron has dark values (`cron.css:138-140`) | Different shadow, no dark adaptation |
| `--bg` | `#f8fafb` / `#0a0e14` | `#f8fafc` / `#090d16` (diff `#0b0f1a`) | Near-identical |
| `--surface` | translucent white at 0.92 | opaque `#fff` | Glass becomes solid |
| `--border` | `hsl(220, 39%, 11%, 0.13)` | `#e2e8f0` | Different edge |
| `--color-success` | `#047857` / `#34d399` | `#10b981` / `#34d399` | White ink fails on it (APP-1) |
| `--color-warning` / `--color-error` | `#b45309` / `#be123c` | `#f59e0b` or `#d97706` / `#b91c1c` | Different reds and ambers |
| `--primary` | not defined | one per app: blue (cron), sky (crypto), amber (diff), violet (json) | - |
| `--font-sans` / `--font-mono` | not tokens | tokens, without `'Jakarta Fallback'` | Layout shift on font swap |
| `--header-h` | not defined (`--header-height`) | 57px, 121px when the header goes two-tier | - |

**Chrome contract.** `app-chrome.css` paints the shared header and footer for
crypto, json and diff from seven `--chrome-*` tokens each app aliases
(`crypto.css:48-54`, `json.css:52-58`, `diff.css:69-75`), and also reads 15
other app tokens (`--primary-soft`, `--radius-md`, `--shadow-sm`, ...).
`--chrome-max-width` (`app-chrome.css:40`) is never set by an app.

**Copies.** `json.css:851-932` and `diff.css:681-762` are byte-identical to
`app-chrome.css:332-413`, and needed: each app re-declares
`.header-container` after `app-chrome.css` loads, so the media rule has to
be restated to win. The `.btn`, `.btn-sm` and `.card` recipes repeat across
crypto, json and cron; `.dir-btn` and `.btn-sm` share names but differ in
design between crypto, json and diff.

**Motion.** No keyframes. Transitions are literal (`0.15s`, `0.16s`, `0.18s`,
`0.2s`) with `ease`, and 16 are `transition: all`. `cron.css` already carried a
reduced-motion rule, and `app-shared.css` now carries the single consolidated
blanket `@media (prefers-reduced-motion: reduce)` guard shared across `/cron`,
`/crypto`, `/json`, `/diff`, and `/arcade` (`APP-2`, **fixed 2026-11-12**).

---

## Findings

**Sev:** High = a user-visible defect or a WCAG AA failure today; Med = a
visible inconsistency or a rule that defeats what its author intended; Low =
duplication, drift or dead code with no visible effect. **Conf:** V = provable
from the source (selectors, specificity, source order, computed contrast); P =
depends on the device or runtime. The **Direction** column is a suggestion -
nothing here is implemented.

| ID | Sev | Conf | Area | Finding | Evidence | Impact | Direction |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Z-1 | High | V | Layering | The confirm dialog opened from the account modal paints under it | `confirmAction` `js/auth-ui.js:889` and `js/auth-ui.js:924`; `.confirm-modal` z 2100 `styles.css:6659`, appended to `document.body` `js/confirm-dialog.js:58`; `.auth-modal-overlay` z 10000 `auth-modal.css:11` | Revoking a session shows an account modal that no longer responds (`js/modal.js` made it `inert`) while the question sits behind it; Escape cancels | Put the confirm layer above the auth modal (`--z-confirm` above `--z-auth-modal`) - **done 2026-11-19** (verified): `.confirm-modal` z 11000 `styles.css:7314` sits above `.auth-modal-overlay` z 10000 `auth-modal.css:12` |
| Z-2 | Med | V | Layering | "Session revoked." toast renders under the auth overlay | `showToast` `js/auth-ui.js:902`; `.toast-container` z 3000 `styles.css:6525` | The success message is blurred behind the scrim | Raise the toast layer above modals - **done 2026-11-19** (verified): `.toast-container` z 12000 `styles.css:7175`, above the confirm and auth layers |
| BTN-1 | High | V | Buttons | Two auth buttons carry a second `class` attribute, which the HTML parser drops | `id="revoke-others-btn"` `index.html:2568`; `id="delete-account-submit-btn"` `index.html:2603` | "Delete account" and "Log out all other devices" render as primary accent buttons instead of danger/warning | Merge the class lists - **done 2026-11-19** (verified): one merged `class` on each, `index.html:2683` and `index.html:2718` |
| COL-1 | High | V | Colour | White ink on the theme-flipping status text tokens fails in dark | `.theme-chip-remove:hover` `styles.css:1820` (2.69:1); `.toast.toast-success .toast-icon` `styles.css:6631` (1.92:1) and `.toast.toast-error .toast-icon` `styles.css:6636` (2.69:1); `.btn-revoke-session:hover:not(:disabled)` `auth-modal.css:837` (2.69:1); `.update-refresh-btn` `styles.css:9381` (`--accent-text` on white, 2.03:1) | Text and icons below AA in the dark theme | Backgrounds use the `-fill` tokens with `--on-*` ink - **done 2026-10-28**: all four plus `.update-refresh-btn` (`--on-accent` ground with `--accent-fill` ink) and `.code-copy-btn` use `-fill` + `--on-*` tokens |
| APP-1 | High | V | Apps | White text on the apps' `--color-success` (#10b981) is 2.54:1 (1.92:1 dark) | `.action-btn.copied` `app-chrome.css:230`, `.btn-sm.copied` `crypto.css:705`, `.btn-sm.copied` `json.css:459`, `.path-chip.copied` `json.css:648`, `.action-btn.copied` `cron.css:356` | Every "Copied" confirmation fails AA | Dark ink, or a darker success fill as the SPA uses - **done 2026-10-21**: `var(--on-success, #0f172a)` ink |
| TOK-1 | Med | V | Tokens | Six `:root` aliases keep their light value in the dark theme | `--accent` `styles.css:35`; `--shadow-sm`, `--shadow-md`, `--shadow-xl` `styles.css:269-271`; `--glass-light-shadow` `styles.css:285`; `--glass-dark-shadow` `styles.css:291` | `.contact-section` `styles.css:5039`, `.keyboard-overlay-content` `styles.css:13413`, `.terminal-panel` `styles.css:2614`, `.cmd-palette-box` `styles.css:13899` and `.custom-color-popover` `styles.css:2137` lose their dark elevation; `--accent` ignores the dark accent and the customiser | Redeclare on `body.dark-theme`, or move to `body` - **done 2026-10-28**: moved onto `body` in `styles.css` and `tokens.css` |
| BTN-2 | Med | V | Buttons | `.btn` overrides the variants declared before it | `.btn` `styles.css:5849` comes after `.contact-submit-btn` `styles.css:5494` at equal specificity; `.btn:hover` `styles.css:5928` (0,2,0) beats `.contact-submit-btn:disabled` `styles.css:5523` and `.auth-btn-danger` `auth-modal.css:711` | The contact button never shows its gradient; while "Sending..." it still lifts on hover; the 2FA-disable danger button (`index.html:2553`) turns amber on hover | Order variants after the base, or scope `.btn:hover` to `:not(:disabled)` - **done 2026-10-21** for the contact button: its rules carry `.btn.contact-submit-btn`, and it drops `data-spring-hover`, whose inline transform outlived `:disabled` |
| BTN-3 | Med | V | Buttons | The outline button's edge is `--accent-fill`, 2.45:1 on the light ground | `.btn.btn-outline` `styles.css:5957-5960`; the measurement is the comment at `styles.css:611-620` | Customiser Reset, confirm Cancel and chat retry fall below the 3:1 boundary contrast SC 1.4.11 asks for | Use `--control-accent-border`, as `.hero-buttons .btn.btn-outline` `styles.css:6011` does - **done 2026-10-21** |
| LDG-1 | Med | V | Loading | `fa-spin` has no CSS rule anywhere | `fa-spin` in `js/form.js:10`, `js/auth-ui.js:531` (and 10 more), `js/chat.js:1525`, `js/activity.js:388`, `js/resume-pdf.js:94`; `scripts/vendor_fonts.py:160` treats `spin` as a style class, so the subset in `fonts.css` has no rule for it | Every "loading" spinner is a static icon | Add the rotation (with a reduced-motion guard) or drop the class - **done 2026-10-21**: `.fa-spin` reuses `ptr-spin` |
| CRD-1 | Med | V | Cards | The résumé card jumps 4px on hover | `.item:hover` `styles.css:4471-4474` sets `transform: translateY(-4px)`; `#resume .item:hover` `styles.css:4650` does not reset it; `#resume .item` transitions only `border-color` and `box-shadow` (`styles.css:4618-4620`) | Instant jump; the comment at `styles.css:4600-4603` says the lift is reset | Add `transform: none` to `#resume .item:hover` - **done 2026-10-21**: no `.item` card lifts any more |
| FRM-1 | Med | P | Forms | The 16px touch font floor is beaten twice | `@media (pointer: coarse)` `styles.css:7633-7645`; `.form-group textarea` `styles.css:8779` (higher specificity); `.act-search input` `styles.css:10421` (equal specificity, later) | The contact message box and the activity search stay at 14.2px on touch devices, so iOS Safari zooms on focus | Raise the floor's specificity, or set the size in those rules - **done 2026-10-21**: `html`-prefixed floor for both fields |
| A11Y-1 | Med | V | A11y | `aria-busy` is written as an empty string | `form.toggleAttribute("aria-busy", isSubmitting)` `js/form.js:102` | `aria-busy=""` is not `true`, so the form is never announced busy | `setAttribute("aria-busy", String(isSubmitting))` - **done 2026-11-19** (verified): `setAttribute("aria-busy", "true")` / `removeAttribute` `js/form.js:103-105` |
| A11Y-2 | Med | V | A11y | Two inputs remove the outline and draw nothing instead | `.terminal-input` `styles.css:2876` (`outline: none`, `box-shadow: none !important`); `.cmd-palette-input` `styles.css:13928` | No visible focus indicator beyond the caret (SC 2.4.7) | Use the shared ring - **done 2026-11-19** (verified): both draw the shared `--focus-ring` outline on `:focus-visible`, `styles.css:3037` and `styles.css:15023` |
| A11Y-3 | Med | V | A11y | Three focus indicators are `box-shadow` only, and forced-colors mode removes box shadows | `.act-search input:focus-visible` `styles.css:10439`; `.ai-input-form:focus-within` `styles.css:12540` with `outline: none` at `styles.css:12556`; `.auth-form .floating-label-group input:focus` `auth-modal.css:368` | No focus indicator in Windows High Contrast | Add a transparent outline that forced colors can paint - **done 2026-10-28**: `outline: 2px solid transparent` on all three |
| MOD-1 | Med | V | Modals | The keyboard-shortcuts overlay is not a dialog | `.keyboard-overlay` `index.html:2613` has no `role="dialog"`; `js/navigation.js:563-596` toggles a class; `isModalOpen()` `js/navigation.js:15` checks only the PDF and auth modals | Focus stays behind an overlay that covers the page | Route it through `js/modal.js` - **done 2026-11-19** (verified): `role="dialog" aria-modal="true"` `index.html:2750`, opened through `js/modal.js` layers (`pushLayer`/`removeLayer`, focus trap) in `js/navigation.js` |
| APP-2 | Med | V | Apps | crypto, json, diff and app-chrome ignore reduced motion | no `prefers-reduced-motion` query in `crypto.css`, `json.css`, `diff.css`, `app-chrome.css`; 16 `transition: all` across the app stylesheets (`.action-btn` `app-chrome.css:193`) | Hover lifts and slides run regardless | One blanket rule per app, as `styles.css:7585` does - **done 2026-11-12**: consolidated blanket `@media (prefers-reduced-motion: reduce)` rule added in `app-shared.css` (loaded by every app alongside `cron.css`'s targeted override) |
| APP-3 | Med | V | Apps | Same token names, different values | the table under [App vocabularies](#app-vocabularies); `--radius-md: 10px` `cron.css:67` | Copying a rule between the SPA and an app silently changes its look | Prefix app tokens, or move both onto one scale |
| TOK-2 | Low | V | Tokens | The light `--backdrop-tint` ignores a custom palette | `--backdrop-tint` `styles.css:87` resolves `--accent-text` on `:root` | The backdrop keeps the default amber cast in the light theme | Declare it on `body` - **done 2026-10-28** |
| TOK-3 | Low | V | Tokens | `--header-height: 52px` never applies | `styles.css:466` is overridden by `--header-height: 56px` `styles.css:6969` | Dead declaration; phones get 56px | Delete one, decide which height phones get - **done 2026-10-28**: moved into `@media (width <=640px)` after the `<=1150px` block |
| TOK-4 | Low | V | Tokens | 11 tokens have no consumer | `--accent-hue` `styles.css:25`, `--accent-sat` `styles.css:26`, four `--fam-*-soft` `styles.css:149-152`, `--text-5xl`, `--text-h2`, `--color-accent`, `--text-primary`, `--border-color` | Noise; `--accent-sat` is described in DESIGN.md as load-bearing | Delete, or use |
| TOK-5 | Low | V | Tokens | `var()` fallbacks contradict their tokens | `var(--radius-md, 14px)` `styles.css:828` (token 12px); `var(--glass-dark-bg, rgba(15, 23, 42, 0.7))` `styles.css:823` (token 0.86 - its comment says 0.7 failed contrast); `blur(var(--blur-sm, 4px))` `styles.css:13885` (token 8px) | None while the tokens exist; misleading to read | Drop the fallbacks - **partly done 2026-10-02**: `.glass-light` and `.glass-dark` have none, and `auth-modal.css` dropped all 23 of its own. The one left there, `--header-action-size`, is declared only under a media query, so its fallback is live |
| Z-3 | Low | V | Layering | No layer scale | 13 body-level values from 900 to 100000; `canvas.style.zIndex = '10001'` `js/confetti.js:28` | New overlays guess a number | Adopt the Part 2 `--z-*` tokens |
| TYP-1 | Low | V | Type | 75 literal font weights beside 96 token uses | `font-weight: 700` `styles.css:872`; `font-weight: 500` `auth-modal.css:414` renders at 400 | Drift | Rename onto `--weight-*` |
| TYP-2 | Low | V | Type | `auth-modal.css` sizes text off the ramp | `0.85rem` `auth-modal.css:159`, `11px` `auth-modal.css:398`, `14px` `auth-modal.css:313` | 18 sizes the ramp does not have | Move onto `--text-*` |
| TYP-3 | Low | V | Type | Seven monospace stacks and no token | `font-family` at `styles.css:1561`, `styles.css:9071`, `styles.css:12245` (`'Fira Code'` is not shipped, so it renders only where installed), `styles.css:13444`, `app-shared.css:151` | Code renders in different faces in different panels | Adopt `--font-mono` |
| SPC-1 | Low | V | Spacing | 490 spacing declarations use no rung; 200 of them are on-ramp values written as literals | `12px` x48, `8px` x42, `6px` x30 (see [Spacing](#spacing)) | Drift | Rename; it moves no pixels |
| RAD-1 | Low | V | Radius | `999px` written 13 times beside `--radius-full`; 21 circles as `50%` | `header` `styles.css:1107`, `.password-strength-meter` `auth-modal.css:472` | Drift | `--radius-full`, `--radius-circle` |
| ELV-1 | Low | V | Elevation | Literal shadows that repeat or drift; seven literal 180% saturations against `--glass-saturate: 160%` | `.header-dropdown-container` `styles.css:1478` = `#nav-menu` `styles.css:7182`; `.stat-card:hover` `styles.css:5803` vs `.skill-group:hover` `styles.css:6147`; `header` `styles.css:1129` | Two glass saturations | `--elev-popover`; one saturation - **done 2026-10-02**: one `--glass-saturate`, both menus on `--elev-4`, both tile hovers on `--elev-3` |
| MOT-1 | Low | V | Motion | 15 literal easings in six transitions; `0.2s` in the auth modal | `.code-copy-btn` `styles.css:1630`, `.msg-action-btn` `styles.css:9198`, `auth-modal.css:316` | ADR-025 says every easing is a token | `--ease-standard`, `--motion-base` |
| MOT-2 | Low | V | Motion | Duplicate keyframes and mixed naming | `ai-turn-in` `styles.css:12080` = `messageFade` `styles.css:12093` = `slide-fade-in` `auth-modal.css:107`; `ptr-spin` `styles.css:13325` = `admin-spin` `admin.css:131`; four loading sweeps | Three names for one animation | Keep one per job |
| MOT-3 | Low | V | Motion | Two entrance animations never move | `slide-up` `styles.css:2296` has only a `to` frame and `.chat-message` `styles.css:9047` has no start state; `.chat-dialog.hidden` `styles.css:8917` sets opacity and scale, but `.hidden` is `display: none !important` (`styles.css:802`) | Dead motion. The chat case is known: [`docs/review/uiux.md`](review/uiux.md) finding 11 fixed its focus bug and left the animation off | Delete, or animate from a real start state - **partly done 2026-10-28**: `.chat-dialog:not(.hidden)` animates with `slide-fade-in` |
| MOT-4 | Low | V | Motion | `motionMs` caches forever and has one caller; six modules read reduced motion directly | `const motionCache` `js/config.js:25`; `prefersReducedMotion` `js/config.js:6`; `matchMedia` `js/activity.js:1337` | A reduced-motion change mid-session is missed by cached durations | Clear the cache on change; import from `config.js` |
| BP-1 | Low | V | Breakpoints | Ten widths off the tiers, and an overlap at 900px | `@media (width >=900px)` `styles.css:10048` and `(width <=900px)` `styles.css:3195` both match at 900px | Edge cases at exact widths | Snap to tiers |
| BP-2 | Low | V | Breakpoints | JS restates tiers, once off by one | `SPLIT_MIN_WIDTH = 640` `js/diff/diff-ui.js:27` tested with `<` (`js/diff/diff-ui.js:165`) against `@media (max-width: 640px)` `diff.css:776` | At exactly 640px diff keeps the split view while CSS styles the narrow one | Read tiers from one place |
| NAV-1 | Low | V | Navigation | Three dropdown implementations | `.header-dropdown-container` `styles.css:1467`, `.nav-user-dropdown` `auth-modal.css:267`, `.session-dropdown-menu` `styles.css:11666` | Different radius, blur, shadow and motion for the same job | One menu surface - **partly done 2026-10-02**: the first two share the dense Liquid Glass fill, filter, rim and `--elev-4`; radius, motion and `.session-dropdown-menu` remain |
| MOD-2 | Low | V | Modals | Seven scrim alphas | see [Scrims](#scrims) | Overlays feel unrelated | Adopt `--scrim` |
| ALR-1 | Low | V | Alerts | Two toast systems in scope, and toast details off-token | `showToast` `js/utils.js:47` and `showToast` `js/cron/cron-main.js:47`; `.toast.toast-error::before` gradient to literal `#dc2626` `styles.css:6575`; icon ink `white` `styles.css:6633` | Toasts look and behave differently per page | One helper; tokens |
| LDG-2 | Low | V | Loading | Busy and pending states are styled ad hoc | `aria-busy` styled only on `.act-stats` `styles.css:10368`; `.skeleton` `styles.css:833` restyled by `styles.css:10379` | Inconsistent waiting states | A shared pending style |
| A11Y-4 | Low | V | A11y | 18 focus recipes across the stylesheets | the table under [Accessibility patterns](#accessibility-patterns); apps use `2px solid var(--primary)` (`app-chrome.css:202`) | Rings differ between neighbouring controls | `--focus-outline` |
| A11Y-5 | Low | V | A11y | Five visually-hidden definitions, two bodies, two class names | `.sr-only` `styles.css:1034` vs `.sr-only` `diff.css:151` | Maintenance | One utility |
| A11Y-6 | Low | P | A11y | A saved custom palette defeats the high-contrast `--accent-text` | the customiser writes `--accent-text` inline on `body` (`js/theme-customizer.js:280`), which beats `styles.css:7718` and `styles.css:7724` | `prefers-contrast` users with a palette lose the darker accent ink | Skip the inline write under `prefers-contrast` - **done 2026-11-12**: `theme-customizer.js` and `theme-bootstrap.js` query `(prefers-contrast: more), (prefers-contrast: high)` and omit/remove inline `--accent-text` while keeping `--accent-fill` |
| A11Y-7 | Low | V | A11y | ARIA widget roles without their keyboard model | `dropdown.setAttribute('role', 'menu')` `js/chat.js:830` (added by `docs/review/uiux.md`), no arrow keys; `dot.setAttribute("role", "tab")` `js/skills-carousel.js:45`, no roving tabindex | Screen readers announce a menu or tabs that do not behave like one | Arrow keys, or plain buttons - **partly done 2026-11-12**: `.session-dropdown-menu` in `js/chat.js` adds `ArrowDown`/`ArrowUp`/`Home`/`End`/`Escape` roving focus; `.skills-carousel-dot` tabs in `js/skills-carousel.js` remain open |
| A11Y-8 | Low | V | A11y | Seven spellings of "open", four of "hidden" | `.hidden` `styles.css:802`, `[hidden]` `styles.css:809` | Maintenance | One convention |
| BTN-4 | Low | V | Buttons | Duplicated button rules | nine close-button recipes (`.dropdown-panel-close` `styles.css:1364`, `.pdf-modal-close` `styles.css:6820`); `.code-copy-btn` `styles.css:1613` and `styles.css:13465`; `.hamburger-btn` declared at `styles.css:1210`, `7078`, `7090`, `7505`, `8827` | Hard to tell which rule wins | One rule per component |
| CRD-2 | Low | V | Cards | `.terminal-panel` repeats `.glass-dark` on the same element | `.terminal-panel` `styles.css:2602`, `.glass-dark` `styles.css:822`, both on `index.html:944` | Duplicate | Drop one - **done 2026-10-02**: `.terminal-panel` keeps its layout and takes its surface from `.glass-dark` |
| FRM-2 | Low | V | Forms | Floating labels implemented twice; contact rules split across regions | `.floating-label-group` `styles.css:5564` vs `auth-modal.css:374` (floats to `--text-2xs` vs `11px`); `.form-label` `styles.css:8766` in SECTION ROUTER | Maintenance | One pattern |
| APP-4 | Low | V | Apps | Chrome rules copied byte for byte | `json.css:851-932` and `diff.css:681-762` = `app-chrome.css:332-413` | Three copies to keep in step | Stop re-declaring `.header-container` in the apps |
| APP-5 | Low | V | Apps | Tokens referenced but never defined | `var(--accent-soft-border, var(--border))` `cron.css:455`; `var(--diff-insert-bg, ...)` `json.css:1118`, `var(--diff-delete-bg, ...)` `json.css:1123` (diff names them `--diff-ins-bg`, `--diff-del-bg`) | The light-only fallback always paints | Define, or use the existing names - **done 2026-11-12**: `--accent-soft-border` defined in `cron.css` (and scoped on `#panel-regex`), `--diff-insert-bg` and `--diff-delete-bg` defined for light/dark in `json.css`, and `--on-success` defined across `cron.css`, `crypto.css`, `diff.css`, and `json.css` |
| APP-6 | Low | V | Apps | Dead chrome overrides | `--header-h: 88px` `app-chrome.css:329` loses to each app's later `--header-h: 57px` (`crypto.css:34`); `--chrome-max-width` `app-chrome.css:40` is never set by an app | None (each app restates it) | Delete |
| APP-7 | Low | V | Apps | Different no-preference defaults | `prefers-color-scheme: light` `js/app-shared/theme-prepaint.js:30` vs the SPA's dark query (`js/config.js:7`) | Light SPA, dark apps for the same visitor | Pick one - **done 2026-11-12**: `theme-prepaint.js` now queries `(prefers-color-scheme: dark)` so no-preference resolves to `"light"` matching the SPA |
| APP-8 | Low | V | Apps | Light-palette colours in the dark theme | `.badge-sha256` `crypto.css:787`; `.jwt-notice` `crypto.css:1396` | Pale washes on a dark ground | Tokenise with dark values |

---

## Documentation drift

Recorded, not fixed: DESIGN.md is the contract and this change does not edit
it. Each row is a sentence in a doc that the code no longer matches.

| Doc | Says | Measured |
| :--- | :--- | :--- |
| `docs/DESIGN.md:19` | the customiser "Writes 18 colour tokens onto `body.style`" | It writes 13 and clears 18 (`getDerivedPalette` `js/theme-palette.js:183`, `clearCustomPalette` `js/theme-palette.js:404`) |
| `docs/DESIGN.md:69-70` | 10, 14, 18 and 22px "live in the hero, activity and chat regions" | 10px appears in 14 regions, most in the AI PAGE (18); 20px (19 uses) is off the ramp with no recorded reason |
| `docs/DESIGN.md:45-46` | eleven rungs "plus six fluid `clamp()` steps" | Seven, counting `--text-fluid-section` (`styles.css:208`) |
| `docs/DESIGN.md:54-55` | the text aliases "are why 71 call sites moved onto the scale" (the comment at `styles.css:211` says 71 declarations "still reference" them) | 55 references today; the shadow aliases' "11 declarations" (`styles.css:268`) are 5 |
| `docs/DESIGN.md:128` | "Any JS animating alongside CSS goes through" `motionMs` | One caller, `js/animations.js:17` |
| `docs/DESIGN.md:190-192` | controls are sized from the token under `(pointer: coarse)` "rather than at a width breakpoint" | The 48px value is set at a width breakpoint (`styles.css:464-468`) and most of the 64 uses apply at every width |
| `docs/DESIGN.md:207` | "Ten JS modules gate on the same query through `config.js`" | 9 import it from `js/config.js:6`; 6 query it themselves |
| `docs/DESIGN.md:222-223` | budgets of "300 KiB of JS and 240 KiB of CSS" | `BUDGETS_KIB = { js: 424, css: 324 }` `scripts/build.mjs:263`. Fixed 2026-10-27: DESIGN.md now states the live figures |
| `docs/FRONTEND.md:217-221` | `styles.css` "~8,850 lines", `auth-modal.css` "~615", `fonts.css` "~410"; "24 `#region` blocks" | 15,163, 989 and 454 lines; 27 regions. Fixed 2026-11-12: `FRONTEND.md` now states the live figures |
| `docs/FRONTEND.md:609-610` | the chrome rules name "**only**" the seven `--chrome-*` tokens | `app-chrome.css` also reads 15 other app tokens |
| `docs/FRONTEND.md:634-635` | "`/diff` widens it to 1480px" (`--chrome-max-width`) | No app sets it; `diff.css` hard-codes `max-width: 1480px` |
| `docs/FRONTEND.md:994` | "Focus trapping and focus restoration for every dialog (`js/modal.js`)" | `js/modal.js` serves three dialogs; the `?` overlay has none |
| `styles.css:12768-12769` | the focus list is "in the ACCESSIBILITY region" | It is in HEADER & NAVIGATION (`styles.css:1491`) |

The token examples in `.claude/skills/frontend-module/SKILL.md` named
`--color-accent`, `--bg-primary` and `--text-primary`; this change corrects
them, because a skill that contradicts `.claude/rules/design-system.md` leaves
an agent to pick one at random.

---

## Proposed tokens

Part 2 of `frontend/styles/tokens.css`. Each value is copied from the literal
it would replace, so adopting one is a rename. None is referenced yet.

| Token | Value | Replaces | Sites |
| :--- | :--- | :--- | :--- |
| `--font-sans` | the body stack | the `font-family` of `body` `styles.css:957` | 1 declaration, inherited by 29 `font-family: inherit` rules; the apps already use the name |
| `--font-mono` | `ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace` | 11 identical declarations (letter case aside) | `pre code.highlighted-code` `styles.css:1561`, `.terminal-panel` `styles.css:2603`, `.act-ev-pre` `styles.css:10787`, `.cmd-palette` `styles.css:13866`; equal to `--admin-mono` `admin.css:24`. Converging the other five stacks is a visible change |
| `--leading-none` | `1` | 15 `line-height: 1` | `.home-btn` `styles.css:3699`, `.header-icon-btn` `styles.css:8631`, `.admin-trend-y` `admin.css:666` |
| `--radius-circle` | `50%` | 21 circles | `.home-social` `styles.css:3802`, `.header-icon-btn` `styles.css:8626`, `.nav-user-profile` `auth-modal.css:238` |
| `--focus-ring-width` / `--focus-ring-offset` / `--focus-ring-offset-inset` | `3px` / `3px` / `-3px` | the majority recipe (12 rules) and the inset one (4) | `.home-btn:focus-visible` `styles.css:3774`, `.toast-close:focus-visible` `styles.css:6615`; the 8 rules at +2px are drift |
| `--focus-outline` (on `body`) | `var(--focus-ring-width) solid var(--focus-ring)` | 24 outlines | must be on `body`, where `--focus-ring` lives |
| `--elev-popover` | light `0 20px 50px rgba(0, 0, 0, 0.16), 0 0 0 1px var(--border)`; dark `0 24px 60px rgba(0, 0, 0, 0.52), ...` | the menu shadow pair | `.header-dropdown-container` `styles.css:1478`, `#nav-menu` `styles.css:7182` |
| `--scrim` | `hsl(0, 0%, 0%, 0.6)`; dark 0.78 | the shared modal scrim | `styles.css:1011`, `.keyboard-overlay` `styles.css:13386`; dark `styles.css:1022`. The other five alphas would move |
| `--z-*` (13) | today's values: 900, 999, 1200, 2000, 2100, 3000, 9998, 10000 x3, 10001, 99999, 100000 | body-level `z-index` | see [Layering](#layering). Named by role, so the Z-1 and Z-2 inversions stay visible until someone fixes them |

Considered and not proposed: tokens for `ease`/`ease-out` (they belong on
`--ease-standard`), spacing rungs for 10/14/18/20/22px (DESIGN.md keeps
them off the ramp), 4px and 10px radius rungs, a weight-500 token (500 does
not ship), the app durations, breakpoint custom properties or
`@custom-media` (neither works in this build), a card-hover shadow (the two
recipes differ), and tokens for the `.layout` layers (they never compare with
body-level layers).

---

## Method

**Files.** SPA counts cover `styles.css`, `auth-modal.css`, `admin.css` and
`privacy.css`; app counts cover `app-chrome.css`, `app-shared.css`,
`arcade.css`, `cron.css`, `crypto.css`, `diff.css` and `json.css`. `fonts.css`
is generated and excluded. JS counts cover `frontend/js/**` except `vendor/`
and `tests/`, with comments stripped.

**Definitions.**

- A *declaration* is a PostCSS `Declaration` node; a multi-line value is one
  declaration at its first line.
- The *token layer* is every custom property and `color-scheme` declared on a
  rule whose selector is exactly `:root`, `body` or `body.dark-theme`, at any
  media nesting, in `styles.css`.
- A *use* is a `var(--name` inside a declaration whose property is not itself
  a custom property. Token-to-token references are counted separately.
- *JS references* are `'--name'`/`"--name"` string literals and `var(--name`
  inside strings; `motionMs("base")` counts as `--motion-base`.
- *Spacing* properties are `padding`, `margin` and their longhands, `gap`,
  `row-gap` and `column-gap`; px literals are counted after `var()` groups
  (and their fallbacks) are removed.
- A *literal easing* is `ease`, `ease-in`, `ease-out`, `ease-in-out` or
  `linear` outside `var()` in a `transition` declaration.
- Regions are the `/* #region NAME */` markers in `styles.css`.

**Re-deriving a figure.** PostCSS is installed as a Stylelint dependency, so
each count is one Node expression from the repository root. Uses of a token:

```bash
node -e '
const postcss = require("postcss"), fs = require("fs");
const name = process.argv[1]; let n = 0;
for (const f of ["styles.css", "auth-modal.css", "admin.css", "privacy.css"])
  postcss.parse(fs.readFileSync("frontend/" + f, "utf8")).walkDecls((d) => {
    if (!d.prop.startsWith("--")) n += (d.value.match(new RegExp("var\\(\\s*" + name + "(?![\\w-])", "g")) || []).length;
  });
console.log(n);' -- --space-sm
```

Every `z-index`, with its selector:

```bash
node -e '
const postcss = require("postcss"), fs = require("fs");
for (const f of ["styles.css", "auth-modal.css"])
  postcss.parse(fs.readFileSync("frontend/" + f, "utf8")).walkDecls("z-index", (d) =>
    console.log(d.value.padStart(7), f + ":" + d.source.start.line, d.parent.selector));' | sort -n
```

The same walk with `walkAtRules("keyframes")`, `walkAtRules("media")` or a
`font-size` / `border-radius` filter reproduces the other tables. The mirror in
`tokens.css` is checked the same way: parse both files, collect the token-layer
declarations in order, and compare them as whitespace-normalised strings.
Contrast ratios use the WCAG 2.x relative-luminance formula on the resolved
sRGB values.
