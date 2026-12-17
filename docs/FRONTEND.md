# Frontend Reference

The static tier: the page shell, styling, PWA behaviour, fonts, vendored
libraries and the build output. For the ES modules themselves see
[`JAVASCRIPT.md`](JAVASCRIPT.md).

- [Principles](#principles)
- [`index.html`](#indexhtml)
- [Content Security Policy](#content-security-policy)
- [Styling](#styling)
- [Theming](#theming)
- [Progressive Web App](#progressive-web-app)
- [Fonts](#fonts)
- [Vendored libraries](#vendored-libraries)
- [Static assets](#static-assets)
- [Open Graph cards](#open-graph-cards)
- [Apache configuration](#apache-configuration)
- [The build](#the-build)
- [Accessibility](#accessibility)
- [Local development](#local-development)

---

## Principles

1. **Vanilla first.** No framework, no CSS preprocessor, no bundler-specific
   syntax in source. `frontend/` is plain files a browser can serve directly.
2. **No third-party origin in the critical path.** Fonts are self-hosted and
   subset; DOMPurify and marked are vendored. The CSP's `script-src` is
   `'self'` plus three pinned inline hashes.
3. **`frontend/` is the source of truth and stays runnable standalone.** The
   build reads from it and never writes back.
4. **Degrade, don't fail.** Every backend-dependent feature is wrapped so an
   unreachable API is a quiet no-op. `<noscript>` gets a banner; motion respects
   `prefers-reduced-motion`; markdown rendering falls back to escaped text if
   marked or DOMPurify is missing.

---

## `index.html`

One page. It contains the DOM for **all eight sections**, which are
shown and hidden by class rather than fetched:

| Section id | Content |
| :--- | :--- |
| `home` | The landing view — identity treatment, the disciplines line (shared verbatim with the `#about` hero), an actions row (About outlined, then the filled primary: a split Résumé pill whose word routes to `#resume` and whose 44px `↓` half downloads the PDF), and an icon row grouped by destination: the in-site shortcuts to `#contact` and `#ai`, a hairline, then the two outbound profiles (LinkedIn, GitHub). The stack has almost no vertical slack — see the height-budget notes on `.home-portrait` and `.hero-kicker.home-kicker` in the HOME HERO region before adding to it |
| `about` | Hero, profile, stat counters, skills carousel, the interactive command prompt, and a `.section-next-bridge` footer link to `#resume` |
| `resume` | Experience timeline, downloadable résumé, and a `.section-next-bridge` footer link to `#hobbies` |
| `hobbies` | Personal interests and a `.section-next-bridge` footer link to `#apps` |
| `apps` | Launcher shelf for the standalone side projects, plus a `.section-next-bridge` footer link to `#activity`. Its tiles are ordinary anchors out to their own URLs (`/ucl` today) opened in a new tab — they carry no `data-target`, so the section router never sees them |
| `activity` | The session activity dashboard (live stream, timeline strip, path funnel, pipeline DAG) with `.act-panel-intro` onboarding copy on Overview and Trace tabs, plus a `.section-next-bridge` footer link to `#contact` |
| `contact` | Contact form, prompt chips, copy-email control |
| `ai` | Full-page AI chat with a conversation sidebar, `#ai-topbar-status`, keyboard-navigable `.session-dropdown-menu`, and local-only thumbs feedback under `.msg-actions` |

`home` carries `class="active"` in the markup, which is the right first paint
for the root URL and the wrong one for every deep link: the fragment never
reaches the server, so `/#resume` is served this same document. An inline
**pre-boot section router**, placed **above `<main>`**, moves the class to the
section the fragment names, long before `js/navigation.js` arrives (through
`main.js`, a module, so not until `DOMContentLoaded`). Without it every refresh
away from home painted the landing portrait first — the LCP image of the page it
belongs to, preloaded and `fetchpriority="high"`, so it arrived fast and the
wrong content was what a visitor saw. It sets the same class the router sets, so
`#ai`'s height-locked shell and `#about`'s grid apply to the first paint rather
than to a second one, and it marks its section `is-boot-target` to suppress the
entrance animation — that section is the page as loaded, not a transition into
it.

**Where it sits is the whole point.** It ran after `</main>` first, which reads
as early enough and is not: a browser paints a document while it is still
streaming, and `#home` is the *first* section in it, so on a slow connection the
landing hero was on screen for as long as the remaining ~1,500 lines took to
arrive — measured at 165 ms into a chunked response on a deep link to `#resume`.
Sitting above `<main>` instead, the script is in place before the parser has
produced anything to paint, and a `MutationObserver` applies the swap to each
section the instant its start tag is parsed, one microtask before the frame
that would show it. Its cost is bounded: it watches the whole tree only until
`<main>` opens, then narrows to `main`'s direct children, and disconnects for
good once the target is active.

The fragment is validated against the header's own `nav a[data-target]` links
rather than a list kept in the script, so it cannot drift from the markup;
waiting for `<main>` is what makes that check conclusive, since the header
closes immediately above it. The target is then also required to be a direct
`<section>` child of `<main>`. The skip link's `#main-content` and stale
bookmarks match no nav link and leave home alone — and `js/navigation.js` now
applies the same rule at runtime, which is what stopped a reload on
`#main-content` blanking the page (see `resolveSection` in
[JAVASCRIPT.md](JAVASCRIPT.md)).

A `:target` rule in styles.css used to back this up for the streaming case. It
could never fire — the target section is parsed *after* `#home`, so it does not
exist at the paint that needed guarding, and Chromium leaves `:target`
unmatched until the parse completes anyway — and it is gone; the script's
position closes that window at the source.

The section list is duplicated in four places that have to move together: the
`<section>` markup, the header nav rows above it (their order also sets the
`1`–`8` keyboard shortcuts) — both in `index.html` — and, in
`js/navigation.js`, the `navItems` array behind the mobile bottom bar and the
`sectionOrder` array behind phone swipe navigation. The bottom bar is switched
off (`--mobile-bottom-nav: 0`, `--mobile-bottom-nav-height: 0px`), so on
viewports `<= 1150px` no `.mobile-bottom-nav` is built and the
`.mobile-wayfinding-hint` stays hidden; setting the flag back to `1` restores
icon-only links (`aria-label` and `title`, no text label). Sections `about` through `activity`
end with `.section-next-bridge` links stepping linearly to the next section.

**Head, in order:** meta CSP → viewport/robots/author/theme-color → Open Graph
and Twitter cards → canonical → JSON-LD `Person` structured data → icons and
manifest → standalone-launch meta and the `apple-touch-startup-image`
links → `js-enabled` marker script → preloads (`profile-cutout-back-380.webp`,
`styles.css`) → stylesheets (`styles.css`, `auth-modal.css`, `fonts.css`) →
two font preloads.

**Body head, in order:** skip link → inline theme bootstrap →
`js/theme-bootstrap.js` → inline pre-boot section router. All three are
parser-blocking and all three are above `<main>`, because each of them has to
be settled before the first section can paint.

**Body tail, in order:** the deferred set, after `</main>`.

```html
<script defer src="vendor/purify.min.js"></script>
<script defer src="vendor/marked.min.js"></script>
<script src="./js/app-logic.js" defer></script>
<script type="module" src="./js/auth-ui.js"></script>
<script type="module" src="./js/main.js"></script>
```

The two `type="module"` entries are the only esbuild entry points.
`app-logic.js` is a **classic** script that assigns `window.AppLogic` and must
stay a separate non-module file loaded with `defer`.

Right after `<body>` sit the skip link and the inline theme bootstrap (below).

---

## Content Security Policy

Delivered as a `<meta http-equiv>` on `index.html`:

```
default-src 'self';
base-uri 'self';
object-src 'none';
form-action https://formsubmit.co/inboxtorj@gmail.com;
script-src 'self' 'sha256-sI5s9yaTHalORCqpF/t6hv9DuC1mU/DRnTqMXP3RXsI='
                  'sha256-yzYiY2txuGXfQhrhnwCfv0b87ZqbKtjm/Y+Ltl3Uze4='
                  'sha256-wRyuMR28oLoEfEgbzTK+XzcmdHY0f0biqTJB9VT6yuA=';
style-src 'self'; style-src-elem 'self'; style-src-attr 'unsafe-inline';
font-src 'self';
img-src 'self' data:;
connect-src 'self' https://rjasti.com https://staging-api.rjasti.com
            http://localhost:8000 http://127.0.0.1:8000
            https://formsubmit.co;
```

That is the **source** page. `build.mjs` removes the two loopback origins from
`dist/index.html`, the page production serves, and from every other shipped page
whose policy names them - `dist/admin.html` too: they exist for serving
`frontend/` on a developer's machine, and a shipped page has no business talking
to one. Only the meta tag changes, so no script hash moves.
`https://staging-api.rjasti.com` stays, because `getApiBaseUrl()` still sends a
staging host there. `scripts/tests/build.test.js` checks the shipped policy.

`img-src` is `'self' data:`. It allowed any HTTPS origin, so an image in a chat
reply - markdown the model wrote, or text a visitor pasted - made the page
fetch whatever URL it named. Nothing in the SPA loads a cross-origin image; the
`https://rjasti.com/…` image URLs in the markup are Open Graph and JSON-LD
metadata, which the page never fetches.

`style-src-attr 'unsafe-inline'` is required because several modules set inline
`style` properties (the update banner, the confetti canvas).

> `formsubmit.co` is the one remaining third-party origin, and it is now only
> a **fallback**. `form.js` posts to the first-party `POST /contact` and reaches
> FormSubmit only when that endpoint is unreachable or answers 502, so the
> contact form still works with the API down — the standing rule that every
> backend-dependent feature degrades quietly. `get.geojs.io` and
> `api.open-meteo.com` were vestigial, called by no shipped module, and have
> been removed along with their `dns-prefetch` hints.

### The three pinned inline scripts

1. **`document.documentElement.classList.add("js-enabled")`** — the CSS hook
   that reveals JS-only affordances.
2. **The theme bootstrap** — reads `localStorage.theme`, falls back to
   `prefers-color-scheme`, and applies `.dark-theme` before first paint.
3. **The pre-boot section router** — sits above `<main>` and moves the `active`
   class from `#home` to the section the fragment names, so a refresh on
   `#resume` paints the resume rather than the landing portrait.
   See [`index.html`](#indexhtml) above. It runs first of anything, so it also
   takes a mailed link's token out of the fragment (`#magic_token=…`,
   `#reset_token=…`, `#verify_token=…`), hands it to `auth-ui.js` as
   `window.__rjAuthLink`, and strips it from the address bar - before
   `analytics.js` or the error reporter, which both record the hash, can see
   it.

**Editing any of them — even reindenting — invalidates its hash, and the browser
then refuses to run it silently.** For the theme bootstrap the only symptom is
the flash-of-wrong-theme it exists to prevent, with nothing in the console; for
the pre-boot router it is the portrait flash coming back.

Two guards exist:

- `frontend/index.html` is in `.prettierignore`, so `npm run format` cannot
  reformat it.
- `scripts/check_csp_hashes.py` (run by CI, or `npm run check:csp`) recomputes
  every executable inline script's hash and fails on a mismatch **or** a
  declared hash that matches no script. It checks both the source page and
  `dist/index.html`, so a minifier reaching inline bodies would be caught too.

To change one deliberately: edit it, run `python scripts/check_csp_hashes.py`,
copy the `needs: 'sha256-…'` value it prints into `script-src`, re-run.

---

## Styling

| File | Size | Role |
| :--- | ---: | :--- |
| `styles.css` | 15,163 lines | Everything except the account modal |
| `auth-modal.css` | 989 lines | Auth modal, profile dropdown, password meter, 2FA, sessions |
| `fonts.css` | 454 lines | **Generated** `@font-face` declarations |

`styles.css` is organised into 27 `#region` blocks (`grep -n '#region'` outputs
28 lines including a comment cross-reference inside `DESIGN TOKENS & THEMES`).
**Never read it end to end** (~132k tokens). Get a map with live line numbers
first:

```bash
grep -n '#region' frontend/styles.css
```

The regions, in file order: design tokens & themes · base, reset & utilities ·
header & navigation · code blocks & syntax highlighting · layout & page shell ·
hero & terminal panel · home hero · section titles & card primitives ·
experience · contact & forms · stat counters · buttons & logo · skills & skills
carousel · modals & toasts · responsive - global breakpoints · accessibility &
print preferences · hobbies · apps · section router & view transitions · chat
widget · activity section · AI page · pull-to-refresh · overlays, ripple &
scroll-to-top · mobile bottom nav & mobile fixes · command palette (Ctrl+K) ·
backdrop-filter fallbacks.

Stylelint runs `stylelint-config-standard` with the cosmetic rules disabled
(`.stylelintrc.json`); what remains catches real defects such as invalid hex
colours. `frontend/vendor/**` is ignored.

---

## Theming

Three layers, which must agree or the theme visibly changes after load:

1. **Inline bootstrap** (CSP-pinned) — applies `.dark-theme` before first paint
   from `localStorage.theme`, else `prefers-color-scheme`.
2. **`js/theme-bootstrap.js`** — replays a saved custom palette from
   `localStorage.rj_theme_palette` onto `document.body` inline properties, and
   otherwise the site default cached in `rj_theme_default` (below).
3. **`js/theme.js` `initTheme()`** — applies the identical rule, wires the
   header toggle, updates the `theme-color` meta from the computed
   `--accent-fill`, and follows OS changes only while no explicit choice is
   saved.

`js/theme-customizer.js` adds a user-chosen accent: it derives light/dark
variants from one hex value, checks contrast, writes CSS custom properties onto
`document.body`, and persists the palette. `reapplyCustomTheme(isDark)` is
called from `applyTheme` so a light/dark flip re-derives the right variant set.

**The site default theme** (ADR-033) is the admin's palette and mode, set in
the `/admin` Theme tab and served by the anonymous `GET /api/theme`
(`Cache-Control: public, max-age=300`). Precedence, in every reader:

1. the visitor's own choices - `theme` for the mode, `rj_theme_palette` for the
   colours - always win;
2. then the admin default, from `rj_theme_default`;
3. then the OS `prefers-color-scheme` and the shipped palette.

`js/site-theme.js` `loadSiteTheme()` fetches the default after
`DOMContentLoaded`, never before first paint (the SPA, `/admin` and `/hunter`
call it), validates each colour against `^#[0-9a-fA-F]{6}$` and the mode, derives
both palettes with the customiser's `getDerivedPalette`, and caches
`{mode, raw, palette, updated_at}` in `localStorage.rj_theme_default` (removed on
`{"theme": null}`; a failure leaves it untouched). A changed cache repaints live
unless the visitor has their own palette. `theme-bootstrap.js`, already an
external script, applies the cache before first paint on the next load, so no
pinned CSP hash changes; the inline bootstrap still only reads `theme` and the
OS, and the external script corrects the mode where `theme` is unset. A
**first visit therefore shows the built-in theme** until the fetch lands. The
customiser's Reset removes the visitor's palette and falls back to the default.
`ucl.html` and `worldcup.html` are excluded: they load neither script.

The shipped defaults are amber `#D88D31`, emerald `#36C987` and violet
`#9442D7` — hues 33, 153 and 273, an exact triad, so no two sit closer than 60
degrees on the wheel — defined as the `--accent-*`, `--secondary-*` and `--data-*` tokens in
the DESIGN TOKENS region of `styles.css`. Two notes on how they are written
there. The fills are **hex, not `hsl()`**: rounding an `hsl()` triple back to 8
bits can drift a unit or two, the customiser's picker reports these as hex, and
a default the picker names has to be the colour the page paints or applying the
value already on screen shifts it. The `-text` variants stay in `hsl()`,
because their content is "the fill's hue and saturation, darker", and they are
chosen against measured contrast rather than a fixed offset — 5.70:1 and
7.67:1 on `--bg` in light, 9.80:1 and 8.16:1 in dark. A fixed offset cannot
work across hues: violet at its own fill lightness already clears 4.5:1 on the
light ground where emerald at that lightness clears nothing, and on the dark
ground violet has to be lifted well past its light-theme lightness where
emerald clears AA barely above its fill. `.hero-kicker`
renders `--secondary-text` at body size, so that is AA for normal text.

Two more consequences of this palette worth knowing before changing a rule.
`--accent-sat` is a token beside `--accent-hue` because the accent ramp is 68%
where an earlier amber was 92%, and a rule that reaches for the hue and
keeps a literal saturation renders a colour nothing else on the page uses.
And `--data-fill` is never a text ground: violet is the one fill `--on-accent`
cannot sit on (3.6:1), so it appears only inside decorative gradients, while
`.btn` — a gradient from `--accent-fill` to `--secondary-fill` — clears AA at
both ends (7.0:1 and 8.9:1).

The panel offers four ways in, all of which are **previews** until Apply — a
MutationObserver rolls the palette back to whatever the panel opened showing if
it closes without one, so cancelling undoes what was done *inside* the panel
and nothing that came before it. While previewing unapplied edits,
`#theme-preview-badge` surfaces a live `"Previewing — click Apply to keep"` banner,
`#theme-customizer-undo` steps back through an in-session `undoStack` of
uncommitted `{primary, secondary, accent}` triples, and `#color-contrast-status`
inside `#theme-color-popover` checks live WCAG contrast of the derived accent
ink against `--bg` (warning below `4.5:1`). When `(prefers-contrast: more)` or
`(prefers-contrast: high)` is active, both `theme-bootstrap.js` and
`theme-customizer.js` omit/remove inline `--accent-text` so the stylesheet's
darker high-contrast ink wins (`A11Y-6`). Three built-in terminal presets, the
visitor's own saved themes, a hex field per control, and a **Randomize** button
that rolls all three at once. The randomiser is constrained rather than uniform:
full-range random produces colours the variant generator cannot derive a usable
light *and* dark set from, and three independent hues do not read as a palette.
See the `randomPalette` entry in [JAVASCRIPT.md](JAVASCRIPT.md) for the bands
and the harmonies.

There is a **second shuffle** in the landing view's `.home-socials` row, past a
hairline of its own. That row groups by destination — in-site routes, then
outbound profiles — and a shuffle is not a destination, so it gets its own
group rather than passing as a fourth route. Its roll is **not persisted**:
colours change instantly and survive navigation, a light/dark flip, and being
looked at in the panel and dismissed, but a reload restores whatever was saved.
That asymmetry is the point. A recruiter
who presses it out of curiosity has a free undo, and keeping a roll is a
deliberate second act — open the panel, where the controls are already filled
with what is on screen, and press Apply.

**Saved themes** are named palettes in `localStorage.rj_theme_library`, up to
12, available to every visitor with no account. The site has a full JWT/2FA
system, but per [AGENTS.md](../AGENTS.md) it exists for the owner's dashboard
rather than external users, so gating a theme library behind a login would hide
it from everyone who actually browses the page. Cookies would be the wrong
mechanism regardless: they ride along on every request for every asset and cap
at ~4KB. The honest cost of the local-only choice is worth stating — saved
themes live in one browser, and clearing site data takes them with it.

A saved theme is **editable**, and the panel says which one it is editing.
Clicking a chip loads its colours and marks it `aria-pressed`; the colours stay
that theme's while they are changed, so the chip carries a dot — and a `title`
saying "Save to update *name*" — for as long as the controls hold something the
saved theme does not. Save then opens **prefilled with that theme's name,
selected**, so Enter updates it in place under its original id and typing
replaces the name outright for anyone saving a second theme instead; the
confirm button reads *Update* rather than *Save* whenever the name typed is one
already in the library, which is the only place that rule is visible before the
write. Switching to a built-in preset, rolling the shuffle or deleting the
theme drops the panel's hold on it, so none of those can overwrite it by
accident. Opening the panel on colours that *are* a saved theme finds it again,
which is what makes this survive a reload.

**Apply is not that write.** Apply means "paint the site with these colours" —
it stores `rj_theme_palette` and nothing else — and Save means "change what
this theme is". Editing a loaded theme and pressing Apply therefore leaves the
theme on its old colours, deliberately: a saved theme is the only copy of
itself and saved library writes have no undo once confirmed (the panel's Undo
button reverts uncommitted colour changes before Save/Apply), so a visitor who
loads one, plays with the hex fields and applies the result must not find it
rewritten behind them. The chip
marker and the prefilled name are what keep that boundary from reading as a
save that did nothing.

| Storage key | Holds |
| :--- | :--- |
| `theme` | `"dark"` or `"light"` — an explicit user choice |
| `rj_theme_palette` | `{light: {...}, dark: {...}}` custom accent palette |
| `rj_theme_library` | Up to 12 `{id, name, raw}` themes the visitor saved and named |
| `rj_theme_default` | The admin's site default, `{mode, raw, palette, updated_at}`, ranked below the two keys above |

---

## Progressive Web App

### `manifest.json`

`name`, `short_name: "RJ"`, `start_url: "/"`, `display: standalone`,
`background_color: #0a0e14`, `theme_color: #D88D31`, `orientation: any`, and the
three `android-chrome-*` icons — the 192 and 512 as `purpose: "any"`, plus
`android-chrome-maskable-512x512.png` as `purpose: "maskable"`.

`share_target` makes the installed app a target of the system share sheet: a
`GET` to `/hunter.html` with `title`, `text` and `url`. `js/hunter/hunter-share.js`
takes the first https URL among the three (apps disagree on which one carries
the link), posts it once the role gate admits the account, and strips the
params.

`theme_color` matches the light-theme `--accent-fill` and the `<meta
name="theme-color">` in `index.html`; `syncThemeColorMeta()` retargets that meta
tag on every palette paint — a theme flip, a randomised roll, a panel preview,
Apply and Reset — but a manifest holds one static value, so it stays on the
light accent.

The split matters for the installed app. The meta tag is live: Chrome paints the
standalone top bar from it, so a randomised palette moves that bar the moment it
is rolled. `theme_color` and `background_color` are read at install time and
reach the surfaces no runtime code can touch — the launch splash, the task
switcher, and the bar before any JS has run. `sw.js` precaches `/manifest.json`,
so editing either reaches an already-installed visitor late in any case. On iOS
neither applies: a home-screen launch is governed by
`apple-mobile-web-app-status-bar-style`, which is not scriptable.

`background_color` paints the launch splash and is deliberately the **dark**
`--bg`, not the light one, even though the no-JS default is light. A manifest
supports no media query, so one of the two audiences sees a mismatch either way;
dark-to-light is the gentler transition, and it costs no runtime machinery.

### Launch screens

`scripts/generate_launch_images.py` generates every asset a *standalone* launch
needs, all from `assets/master-icon.png` on the manifest `background_color`. None
of it affects an ordinary browser tab.

| Platform | What it reads | Without the assets |
| :--- | :--- | :--- |
| Android / Chrome | `background_color` + the largest manifest icon | The full-bleed square icon has no `maskable` variant, so the launcher plates it and the rounded RJ badge picks up a second, mismatched backdrop |
| iOS / Safari | `apple-touch-startup-image` only — **not** `background_color` | A blank frame until first paint, so a dark-theme visitor got a white flash and then a dark site |

The launch images are portrait only. Landscape would double a 17-file set for an
orientation almost nobody starts an installed portfolio in, and a device with no
matching media query falls back to the same blank frame it had before — the set
improves the launches it matches and regresses none of the ones it misses.

Only the one image whose media query matches is ever fetched, and only by iOS, so
the ~764 KB is deploy size rather than visitor bandwidth. The badge is composited
with a feathered alpha ramp: `master-icon.png` is full-bleed on its own faint
gradient, which pasted flat reads as a lighter square, and ramping it away also
roughly halves each file.

Re-run the script after changing `assets/master-icon.png` or `background_color`,
then re-run `npm run build` — the build content-hashes the PNGs and rewrites the
references in `index.html` and `manifest.json`.

`index.html` also carries `mobile-web-app-capable` and its `apple-` counterpart:
Safari needs the legacy name to honour the startup images on older iOS, and Chrome
warns when only the legacy one is present.

### `sw.js`

| Concern | Behaviour |
| :--- | :--- |
| Cache name | `rj-portfolio-<8-char hash>` — **rewritten by the build** from the hash of the precache list plus the worker source |
| Precache | `PRECACHE_URLS` — **rewritten by the build** from what was actually produced. The source file's list is a development placeholder |
| Install | `cache.add` **per URL** via `Promise.allSettled`, not `cache.addAll`: one missing file must not stop the worker installing and leave the visitor with no offline shell |
| Activation | Deletes other `rj-portfolio-*` caches, evicts entries older than 7 days (`sw-cached-time` header), then `clients.claim()` |
| `skipWaiting` | **Not** called on install. Only the update banner's button posts `{type:'SKIP_WAITING'}`, so the asset set is never swapped under a running page |
| Documents | Network-first, cache as fallback. `index.html` names hashed assets, so a stale copy points at a build that no longer exists. Cached under `origin + pathname`, never the full URL: a `?s=` share link used to add a whole copy of the page each time, and a link mailed with its token in the query wrote the token into Cache Storage |
| Other same-origin GETs | Stale-while-revalidate — safe precisely because filenames are content-hashed, so a cached asset can never be the wrong version of itself |
| `/api/*` | Never cached |
| Cross-origin | `ALLOWED_ORIGINS` is **empty**; nothing third-party is fetched any more, and the empty set stops a stray request being cached silently |
| Non-GET, non-http(s) | Passed through / rejected with 400 |

The precache list covers the app shell only: the two entry points, everything
they reach through **static** imports, the stylesheets and the two classic
scripts. Dynamic-import chunks (chat, activity) are deliberately
excluded — precaching them would undo the lazy loading `main.js` arranges. They
are cached on first use by the runtime strategy.

`main.js` registers the worker on `load`, calls `registration.update()` every
30 minutes and on returning to the foreground, and renders an update banner
when a new worker reaches `installed` while one is already controlling the page
- or is already `waiting` when the page loads, which no `updatefound` would
ever announce. A lazy chunk that fails to import (the previous build's chunks
are deleted on deploy and are not precached) shows the same banner.

---

## Fonts

Self-hosted and subset. `frontend/fonts.css` and `frontend/fonts/` are
**generated by `scripts/vendor_fonts.py` — never hand-edit them.**

| File | Source |
| :--- | :--- |
| `plus-jakarta-sans-latin-153fc85b.woff2` | Google Fonts, latin subset only |
| `plus-jakarta-sans-latin-ext-38e3b8fd.woff2` | Google Fonts, latin-ext subset only |
| `fa-solid-900-subset.woff2` | Font Awesome solid, cut to the `fa-*` classes the source actually uses |
| `fa-brands-400-subset.woff2` | Font Awesome brands, same treatment |
| `sniglet-wordmark-fb37db26.woff2` | Google Fonts, cut to `A-Z` — the `/arcade` wordmark's face and nothing else |

Why: two render-blocking third-party stylesheets (fonts.googleapis.com and
cdnjs) each delayed first paint and were independent single points of failure.
Measured with the CDNs stalling, first contentful paint was 3.2 s against
~250 ms for the site's own assets. Plus Jakarta Sans ships 16 faces across four
subsets; Font Awesome ships ~2000 icons in a 148 KB solid face. Subsetting cuts
the solid face to under 9 KB.

Sniglet is the exception to the "one typeface" rule and is scoped to earn it:
it sets the six letters of the arcade wordmark, so it is subset by glyph rather
than by language — 3.7 KB against 24 KB for the latin subset — and its
`unicode-range` stops at `Z`, so anything outside that falls through to Plus
Jakarta Sans rather than rendering as tofu. The SPA links the same `fonts.css`
and never uses the family, which costs it a rule and no request.

After adding an icon that is not already used anywhere:

```bash
python -m pip install "fonttools[woff]"
python scripts/vendor_fonts.py
```

It needs network access, so it is a maintenance step rather than part of the
build; its output is committed. `index.html` preloads the latin Plus Jakarta
face and the solid Font Awesome face — the build rewrites those preload paths to
the hashed copies esbuild emits.

---

## Vendored libraries

`frontend/vendor/` holds `purify.min.js` (DOMPurify 3.5.1) and `marked.min.js`
(marked 15.0.12), copied verbatim from the npm packages pinned in
`package.json`. They are vendored rather than CDN-loaded because they were the
last third-party origin in the page; with them local, `script-src` is `'self'`
alone.

To update: bump the version in `package.json`, `npm install`, then re-copy:

```bash
cp node_modules/dompurify/dist/purify.min.js frontend/vendor/purify.min.js
cp node_modules/marked/marked.min.js         frontend/vendor/marked.min.js
```

`renderBotHTML()` in `js/chat.js` degrades to escaped plain text if either is
missing, so a failed update is visible but not dangerous.

---

## Static assets

| Path | Notes |
| :--- | :--- |
| `profile-cutout-380.{png,webp}`, `profile-cutout-570.{png,webp}`, `profile-cutout.{png,webp}` | The landing portrait's **front** face — the outdoor shot, background-removed so the page's own gradient and backdrop show through the silhouette. Three widths × two formats, from `scripts/generate_profile_cutout.py`, which crops the bust out of a 3024×4032 master; 900 is the 2x of the 450px cap in `styles.css`, so the ladder now covers every width the `sizes` attribute can ask for. PNG rather than JPEG because the fallback has to carry an alpha channel. This face is the one behind the turn at every width, so its `<img>` is `fetchpriority="low" loading="lazy"` and it is neither preloaded nor precached |
| `profile-cutout-back-380.{png,webp}`, `profile-cutout-back.{png,webp}` | The **back** face — the studio shot, which was the only landing portrait until the card learned to flip. Same generator, same shape (both mattes are held to one aspect ratio; see `SHARED_ASPECT`), two widths rather than three because its master is 1254px and 497 is all the bust there is. **This is the face the card rests on at every width**, so it is the LCP image: `index.html` preloads it, its `<img>` is `fetchpriority="high" loading="eager"`, and the build precaches it. 497 over the 450px cap is 1.1x on a desktop and a 3x phone asks for ~840w, so it is not retina-sharp on either — the accepted cost of leading, and only a higher-resolution re-shoot fixes it. See [The flip card](#the-flip-card) |
| `site-backdrop.{webp,jpg}` | The site's ground — a technical schematic behind every section of the SPA, carried by `<div class="site-backdrop">` and painted by CSS alone. **Generated** by `scripts/generate_backdrop.py` from `assets/site-backdrop-master.jpg` (2624×1628), downscaled to 1920×1191; the script's `TARGET_WIDTH` is a ceiling, so a smaller master is never upscaled. Two formats because the rule uses `image-set()`: WebP at 66 KB, JPEG at 185 KB as the fallback. The source is a dark-ground drawing, so the dark theme uses it as-is and the light theme inverts it with `filter: invert(1) hue-rotate(180deg)` rather than downloading a second asset. A `--backdrop-scrim` wash on a separate pseudo-element holds text contrast, and `background-blend-mode: luminosity` over `--backdrop-tint` pulls the source's cyan toward the theme's own accent hue so the drawing belongs to the palette rather than sitting beside it — see [Colour](DESIGN.md#colour). **Phones get no backdrop at all** — `(pointer: coarse) and (width <= 768px)`, the same definition as `mobileDevice` in `js/config.js`; the portrait's paint panel deliberately stays, since below 901px it is then the only ground the landing view has — above that width neither exists there, because the hero's glass frame is what stands between the drawing and the type. Referenced from `styles.css`, so esbuild's CSS asset loader hashes it rather than the copy loop, which is also why it is **not** in the service-worker precache list: `shellUrl()` cannot resolve an esbuild hash |
| `brush-backdrop.webp` | The painted panel the landing portrait stands in front of **below 901px**, used by `.home-portrait::before` as an *alpha mask* over a solid `--accent-fill` - it carries the shape, the theme carries the colour, so the customiser's accent paints it with nothing to re-tune. The rule is scoped to `(width <= 900px)`, so above that the pseudo-element is never generated and nothing fetches the file. **Generated** by `scripts/generate_brush_backdrop.py` from the one photographed swipe in `assets/brush-stroke-master.jpg` - see [The painted panel](#the-painted-panel) |
| `profile-pic.jpeg` | The un-cut headshot at 725px, from `scripts/generate_profile_pics.py`, referenced by the JSON-LD `Person` image. The 160w and 360w variants and the WebP of each were published on every deploy and read by nothing once the landing view moved to the cutout above, so they and the ladder that produced them were removed |
| `android-chrome-192x192.png`, `android-chrome-512x512.png` | PWA icons, generated from `assets/master-icon.png` |
| `android-chrome-maskable-512x512.png` | The same badge inset into the maskable safe zone, on the manifest `background_color`. **Generated** by `scripts/generate_launch_images.py` — see [Launch screens](#launch-screens) |
| `launch/launch-<w>x<h>-<dpr>x.png` | 17 portrait `apple-touch-startup-image` bitmaps, one per iOS device resolution. **Generated** by the same script — see [Launch screens](#launch-screens) |
| `apple-touch-icon.png`, `favicon.ico` | iOS and browser icons |
| `social-preview.png`, `ucl-preview.png`, `arcade-preview.png`, `worldcup-preview.png`, `cron-preview.png`, `crypto-preview.png`, `json-preview.png`, `diff-preview.png` | The eight 1200x630 Open Graph cards, one per shareable page. **Generated** by `scripts/generate_social_previews.py` — see [Open Graph cards](#open-graph-cards). `ucl-preview.png` and `arcade-preview.png` double as the display images for the two tiles in the Apps section |
| `rjasti_resume.pdf` | Downloadable résumé (the doubled extension is the actual filename) |
| `robots.txt` | Allows everything except `/api/`; points at the sitemap |
| `app-chrome.css` | The shared header and footer rules for `/crypto`, `/json` and `/diff` — see [App chrome](#app-chrome) |
| `sitemap.xml` | Eight URL entries — `/`, `/ucl`, `/arcade`, `/worldcup`, `/cron`, `/crypto`, `/json` and `/diff`, each with its Open Graph card as an image annotation |
| `arcade.html`, `arcade.css` | Standalone games page served at `/arcade` — 2048, Tetris, Flapper, Stack, Snake and Breaker, with the game code in `js/arcade/` and built as its own esbuild entry point. Unlike the two predictors it holds the SPA's line on third-party origins: it links the site's own `fonts.css` for Plus Jakarta Sans and, for the wordmark alone, Sniglet subset to the 26 letters it can set, and draws its icons as inline SVG, so it loads nothing the site does not already serve itself, and its own CSP is `script-src 'self'` with no inline script to hash. Two layouts, switched by `is-playing` on `<body>` from `shell.js`: the launcher scrolls normally, and a running game collapses the page to one viewport with a single play bar so the board takes the rest of the screen. Which game is on screen is the URL fragment, so `/arcade#snake` is a link straight into one and the browser's back button leaves a game rather than the site. Linked from the **Apps** section of the SPA as a tile in `.app-grid`; the game rules are covered by `frontend/tests/arcade.test.js` |
| `worldcup.html` | Standalone 2026 World Cup bracket predictor — a separate page with its own inline script and its own Google Fonts links. Not part of the SPA, in `.prettierignore`, copied verbatim by the build. The tournament is over, so `#worldcup-link` in the header is `display: none`. Served at `/worldcup`, with its own canonical and Open Graph tags — see [Apache configuration](#apache-configuration). Its header and footer follow the shared [App chrome](#app-chrome) pattern, and its theme is `data-theme` on `<html>` under the shared `theme` key The share-link, focus, storage and toast behaviour is described under `ucl.html` below and is identical here |
| `ucl.html` | Standalone 2026/27 Champions League bracket predictor, built on the same pattern: one file, inline `<style>` and `<script>`, its own Google Fonts and Font Awesome links, flags from FlagCDN. Predicts the 36-club league phase table, the knockout play-offs and the bracket through to the final. State lives in `localStorage` under `ucl-predictor-state` and round-trips through a `?s=` share code. The bracket's connector lines are drawn into an SVG overlay from the cards' measured positions, redrawn on resize and when the panel becomes visible — a hidden panel measures zero. Served at `/ucl` — the `.html` never appears in a URL, so the share links `createShareableUrl()` builds from `location.pathname` read as `https://rjasti.com/ucl?s=…`; see [Apache configuration](#apache-configuration). Linked from the **Apps** section of the SPA as a tile in `.app-grid` — `#ucl-link` in the header is a second, hidden entry point kept only as a fallback; covered by `frontend/tests/ucl-bracket.test.js`. Its header and footer follow the shared [App chrome](#app-chrome) pattern, and its theme is `data-theme` on `<html>` under the shared `theme` key Both predictors treat a `?s=` share link the same way: the link wins over a saved bracket, the visitor's own bracket is first backed up once under `<key>:own`, the `?s=` is dropped from the address bar once the link's state is saved, and a banner offers **Restore my bracket** or **Keep this one**. Keyboard focus survives every pick's re-render (`data-focus-key`), storage failures are caught, and toasts carry a close button and hold on hover or focus, as the SPA's do |

Every generator source lives **outside** `frontend/`, in `assets/` -
`master-icon.png`, the headshot masters, `brush-stroke-master.jpg` and
`site-backdrop-master.jpg` - so the deploy's `rsync frontend/` never publishes
any of them to the web root.

---

## `/admin`, `/hunter`, `/quant` and `/privacy`

Four standalone pages that wear the **SPA's** look rather than the Dev Tools
chrome: each loads `styles.css` for its tokens, fonts, backdrop and header, and
`theme-prepaint.js` then `theme-bootstrap.js` from the top of `<body>`, which
sets the theme class, the saved palette and `js-enabled` before first paint.
None has an inline script, so each carries its own CSP with
`script-src 'self'` and no pinned hashes.

- **`/admin`** (`admin.html`, `admin.css`, the `js/admin*.js` entry) carries a
  copy of the SPA header - its nav lists the staff pages instead of the
  portfolio's sections (Dashboard, current; Hunter; Quant; View site), with
  `.nav-menu-subtitle` set to `"Staff navigation"`. The Quant link
  (`#nav-menu-quant`, `/quant`) ships `hidden` and `js/admin.js` reveals it
  for the `admin` role alone (R84), and `js/admin.js`
  renders the account menu - driven by the SPA's own theme, customiser
  (including `#theme-preview-badge`, `#color-contrast-status`, and
  `#theme-customizer-undo`) and `initHeaderControls()` modules.
  `frontend/tests/admin.test.js` fails if the shared header controls drift from
  `index.html`'s, so a header change is made in both.
  Its styles live in `admin.css`, never in the render-blocking `styles.css`
  (`scripts/tests/build.test.js` checks). `index.html` links `admin.css` too,
  `disabled` - so it is not fetched - until the Activity section's App activity
  tab, which draws the same Overview, switches it on. `noindex`, and absent
  from the sitemap.
- **`/hunter`** (`hunter.html`, `hunter.css` on top of `admin.css`, the
  `js/hunter/*` entry) is the job-application copilot for the admin and superusers granted Hunter (ADR-037). It wears
  `admin.html`'s header control for control, but for which nav link carries
  `aria-current="page"` (`frontend/tests/hunter-gate.test.js` checks): the same
  Dashboard / Hunter / Quant / View site nav, Hunter current, the Quant link
  hidden unless the account holds `quant` (`js/permissions.js`). It has the same kind of gate:
  only the `admin` and a superuser holding `hunter` get past `/auth/me`, and nobody else causes a
  single `/hunter` request. Its ten tabs - the daily Home, Insights, Network and
  Prep, then after a "Setup" divider Resumes, Profile, Answers, Searches, Email
  and Vault - give way to a labelled select (the same two groups as
  `<optgroup>`s) at
  `(width <= 768px), (orientation: portrait)` and, since ten tabs need about
  1,100px, at `(width <= 1180px)` as well.
  Every Hunter dropdown and popover - `.hunter-select-menu`,
  `.hunter-section-menu`, the multi-select popover, and the account dropdown
  (`.nav-user-dropdown-container`, overridden in `hunter.css`) - is **opaque**:
  `var(--glass-solid)`, which has light and dark values, and no
  `backdrop-filter`, so a list never shows the page through it. Site chrome
  and modal backdrops elsewhere keep their glass.
  Its CSP is admin.html's - `connect-src 'self'` plus the API origins,
  `form-action 'none'`, `object-src 'none'`, no third-party origin (ADR-016;
  `scripts/tests/build.test.js` checks the shipped page). It is the manifest's
  `share_target`, and `scripts/check_csp_hashes.py` checks it alongside
  `index.html`. Its `#hunter-kpi-bar` holds three `<button type="button"
  class="hunter-kpi-tile" data-metric="..." aria-pressed>` quick-filters (`active`,
  `attention`, `interviews`) synced in-memory with the filter bar and
  `pipeline.clear()`, while `.hunter-board-tools` surfaces a `.hunter-kbd-hint`
  (`"j / k: move · Enter: open"`). Built as its own esbuild entry with its own
  budget line (`HUNTER_BUDGETS_KIB`: **342 KiB of JS** and **60 KiB of CSS**;
  measured **310.3 KiB JS, 59.6 KiB CSS**), so it never spends the SPA's
  headroom.
  `noindex`, absent from the sitemap, and linked from the account menus (and
  the staff nav's `#nav-menu-hunter` on `/admin` and `/quant`) only for an
  account holding `hunter`.
- **`/quant`** (`quant.html`, `quant.css` on top of `admin.css`, the
  `js/quant/main.js` entry) is the admin's Quant research console (ADR-035,
  R51-R55), with research access for superusers granted Quant (ADR-037). It wears the staff header, its Quant link (`#nav-menu-quant`,
  `/quant`) current (`aria-current="page"`) beside Dashboard, Hunter and
  View site, and its
  gate admits the **admin and a superuser holding `quant`**: anyone else, a 404
  (the feature off) or a 403 all read "Quant is not available", with no data
  shown. For the superuser the page is in research mode - a "Research access"
  notice and no trading control (activate, pause, stop, kill switch, limits,
  risk, budgets, alert acknowledgement, step-up). Nine
  ARIA tabs (Overview, New, Deployments, Backtests, Validation, Paper, Data,
  Limits, Alerts). Its CSP is **byte-identical to `hunter.html`'s** -
  `script-src 'self'` with no inline hash, `connect-src 'self'` plus the API
  origins, `form-action 'none'`, `object-src 'none'`, no third-party origin
  (ADR-016); the build strips the loopback pair and
  `scripts/tests/build.test.js` checks the shipped page. It has no inline
  script, so `check_csp_hashes.py` is not involved. Charts are hand-drawn SVG
  with a data-table fallback each, coloured from tokens through `quant.css`.
  Built as its own esbuild entry with its own budget line
  (`QUANT_BUDGETS_KIB`: **190 KiB of JS** and **24 KiB of CSS**; measured
  **184.7 KiB JS, 18.2 KiB CSS**), so it spends neither the SPA's nor
  Hunter's headroom. `noindex, nofollow` and `no-referrer`; like Hunter it is
  named by none of `sitemap.xml`, `robots.txt`, `sw.js` (never precached) or
  the manifest, and `index.html`'s markup and the public app switcher never
  link it (`frontend/tests/quant-page.test.js`, `app-shared.test.js`). The
  ways in are rendered for the admin role alone: on `/admin` and
  `/hunter.html` the staff nav's Quant link (`#nav-menu-quant`, R84), which
  `js/admin.js` and `hunter/hunter.js` reveal and hide again on sign-out; on
  `/admin` an account-menu item that `js/admin.js` reveals; and on `/` and
  `/hunter.html` the account-menu link `#nav-quant-btn`, right after Hunter,
  injected by `auth-ui.js` and `hunter/hunter.js` (R83). The
  page and the API check the role again regardless.
- **`/privacy`** (`privacy.html`, `privacy.css`) is a static document with a
  minimal pill header, readable with scripts off. Every claim names the code it
  describes; `tests/backend/unit/test_privacy_note.py` fails if an event type or
  the session cookie goes unlisted. It is linked from the contact form, the
  registration form, `/admin` and `sitemap.xml`.

Because `styles.css` hides `main > section` once `js-enabled` is set (the
section router's rule), none of them puts a `<section>` directly in `<main>`.

## App chrome

The standalone apps linked from `/#apps` were written independently and had
three unrelated header patterns between them. Most now share one **structure**
and keep their own palettes: same class names, same DOM shape, each app
colouring it from its own tokens. `/diff` takes amber because every other Dev
Tools app sits in the blue-to-violet range, and more to the point that page
spends its life painting green and red — an accent from either family would read
as a diff state rather than as chrome.

`frontend/app-chrome.css` holds the shared rules and is linked by **`/crypto`,
`/json` and `/diff`**, before the app's own stylesheet so app rules still win.
It is a separate `<link>` rather than an `@import` because esbuild inlines
`@import` into every bundle, which would have kept all three copies and saved
nothing. Extracting it reclaimed 3.0 KiB. `frontend/app-shared.css` complements
it with shared utility UI (including `.shortcuts-sheet`, built by `js/app-shared/app-shortcuts.js`
and opened with the `?` key, plus shared toast and the single
consolidated blanket `@media (prefers-reduced-motion: reduce)` guard (`APP-2`),
while `cron.css`/`json.css` define `--accent-soft-border`, `--on-success`,
`--diff-insert-bg`, and `--diff-delete-bg` tokens).

Two apps are deliberately outside it, and neither is an oversight:

| App | Why it is out |
| :--- | :--- |
| `/arcade` | It never wore this chrome. Its header is `.masthead` + `.wordmark`, a different component; it shares only `.footer-link`, which it defines itself |
| `/cron` | It looks like a copy and is not one. It breaks its header to two tiers at **860px** where the others use 1280px, drops to its smallest tier at **480px** rather than 430px, sizes its tabs larger and paints its brand icon with a gradient. Adopting the shared file would move two of its breakpoints — a visible change to a shipped page, and a decision for its owner rather than a side effect of a refactor |

`/ucl` and `/worldcup` are single self-contained files outside the SPA's CSP and
carry their own chrome inline.

Header, in every app that shares the chrome:

```html
<header class="app-header">
  <div class="header-container">
    <div class="header-primary-bar">
      <div class="header-left">
        <div class="brand-wrap">
          <div class="brand-icon">…</div>
          <div class="brand-text">
            <div class="brand-title">…</div><span class="brand-tag">…</span>
          </div>
        </div>
      </div>
      <div class="header-actions">…<a class="action-btn back-btn">…</a></div>
    </div>
  </div>
</header>
```

Footer is `.app-footer > .footer-container`, two lines: a privacy or
attribution statement, then cross-links to the portfolio, the apps shelf and
two sibling apps. `/arcade` names its wrapper `.arcade-footer` /
`.footer-inner` and defines its own rules — it shares the shape, not the
stylesheet.

Each app defines these seven, and the chrome rules name **only** these - which
is what lets the same CSS land in Champions League navy on `/ucl` and in the
arcade's warm palette on `/arcade`:

| Token | Colours |
| :--- | :--- |
| `--chrome-bg` | Header and footer background |
| `--chrome-border` | Header bottom border, footer top border |
| `--chrome-text` | Primary text and action-button labels |
| `--chrome-muted` | Brand subtitle, footer text |
| `--chrome-action-bg` | Action-button background |
| `--chrome-action-hover` | Action-button hover background |
| `--chrome-accent` | Brand icon tint, footer link hover |

Four breakpoint tiers. The first three are shared; the last is **not**, because
the apps genuinely disagree about where it falls:

| Tier | Width | Chrome | Where it lives |
| :--- | :--- | :--- | :--- |
| Desktop | ≥ 1281px | Full labels on every action, except that `/crypto` shows Share, Apps and Clear icon-only (Clear shows its label again for its "Confirm?" step) | `app-chrome.css`; the `/crypto` exception in `crypto.css` |
| Two-tier | ≤ 1280px | Brand and actions on one row, tabs beneath, `--header-h` 121px; every target at least 44x44 (WCAG 2.5.5). Below 1280px one row overflowed the viewport. An overflowing `.mode-tabs` row fades its scrollable edges where `animation-timeline: scroll()` is supported | `app-chrome.css`, restated in each app's own 1280px block — but `/cron` uses **860px** and keeps its own |
| Tablet | ≤ 1023px | The back link shortens from "Portfolio" to "Back" (`.back-label-long` / `.back-label-short`) | `app-chrome.css` |
| Mobile L | ≤ 640px | Action labels drop, leaving icons | `app-chrome.css` |
| Mobile S | ≤ 430px | Brand subtitle hides, brand icon and title step down | per app — `/json` and `/diff` at 430px, `/crypto` and `/cron` at **480px** |

`--chrome-max-width` sets the header and footer container width; it defaults to
1280px and `/diff` widens it to 1480px for side-by-side panes.

`/arcade` is dark-only by design. The other six share the `theme` key with the
SPA, applied as `data-theme="dark"|"light"` on `<html>`: a visitor who picks
light on the portfolio arrives at `/ucl` in light. `ucl.html` and
`worldcup.html` resolve it in an inline `<head>` script before first paint -
the saved value, else `prefers-color-scheme` - and their toggles update
`<meta name="theme-color">` the way `cron-main.js`, `crypto-main.js`,
`json-main.js` and `diff-main.js` do.
Neither page is under the SPA's CSP, so those inline scripts need no hash;
`scripts/check_csp_hashes.py` only covers `index.html`. The four Dev Tools
pages *are* under a CSP (`script-src 'self'`), so they resolve the theme before
first paint with a file instead, `js/app-shared/theme-prepaint.js`, loaded
blocking ahead of their stylesheets - querying `(prefers-color-scheme: dark)`
so an unset OS preference resolves to `"light"` just like the SPA (`APP-7`),
instead of painting dark and flashing light at `DOMContentLoaded`. `/admin` and
`/hunter` load `theme-prepaint.js` ahead of `theme-bootstrap.js` as well.

---

## The painted panel

`brush-backdrop.webp` is the block of paint behind the landing portrait, and
it paints **below 901px only** — the stacked layout, where it is the landing
view's only ground. Above that width the pseudo-element is never generated and
the hero wears a glass frame instead; see
[The hero glass frame](#the-hero-glass-frame). Nothing about the panel itself
differs between the two, because nothing about it needed to: every number in
it was measured against this layout. It is
not a picture of paint on the page - it is an **alpha mask**: a flat white
sheet whose alpha channel is opaque where the paint is, transparent where the
page shows through, and part-way between where the paint is thin.
`.home-portrait::before` fills the shape it describes with `var(--accent-fill)`.
That split is what lets the theme customiser recolour the paint. The file never
carries a colour.

**Alpha rather than luminance, and it has to stay that way.** A greyscale file
under `mask-mode: luminance` is the tidier way to write this and it is what
shipped first, but WebKit's CSS mask is an alpha mask - its `mask-mode:
luminance` is flagged partial by browser-compat-data ("does not always have
the expected effect", [webkit.org/b/282530](https://webkit.org/b/282530)), and
there is no `-webkit-mask-mode` to fall back on. A greyscale file with no
alpha channel is opaque everywhere, so Safari masked nothing and iOS drew a
hard-edged rectangle of accent behind the portrait where Android drew the
brush. Carrying the shape in alpha is the one reading every engine agrees on;
keeping the RGB plane flat white means a luminance read still lands on the
same values (luminance x alpha, luminance 1), so the file is correct whichever
mode an engine picks.

It is generated, and re-generating it is the way to change it:

```bash
python3 scripts/generate_brush_backdrop.py
```

The source is `assets/brush-stroke-master.jpg` - one photographed swipe of real
paint on black, which is what the landing view used to show unprocessed. One
swipe is a swipe: at 125% of the portrait's width it ran past the shoulder on
one side and stopped in mid-air on the other, so it read as a smear the
portrait happened to overlap. The script uses that same photograph as a
**brush** instead, laying it down eleven times - upright, rescaled, flipped,
cropped to its dry tail, at varying weights - and compositing lightest-wins.
Every edge in the output is therefore a real dry-brush edge and the interior
variation is real loaded-bristle variation, from a single source image.

The `STROKES` table at the top of the script is the whole design; coordinates
are fractions of the canvas, so the panel re-renders at any resolution and
every `.home-portrait` width cap inherits the geometry with nothing to re-tune.
The CSS decides only where the panel sits and how big it is.

**The one coupling to know about** is the bottom fade. The portrait in front of
the panel does not end, it dissolves - `.home-portrait-img` carries
`mask-image: linear-gradient(to bottom, #000 68%, transparent 97%)` - so from
68% of its height down the figure is progressively transparent, and any paint
still opaque behind it shows *through* the jacket. Not as a wash: as the
panel's own bristle texture printed across the lapels in olive. The panel's
fade is therefore computed rather than chosen. The script mirrors the four CSS
values it needs (`::before` width and top, the box's aspect ratio, and that 68%
line), derives a fade that finishes just above it, and prints the band on every
run:

```
paint fades 39% -> 66% of the portrait box; the figure starts dissolving at 68%
```

Change the panel's `width` or `top` in `styles.css`, or the portrait's own mask
line, and the mirrors in the script have to move with them - re-run it and read
that line back.

Two encoding notes, because both look like mistakes and are not. The output is
**lossy** WebP: bristle texture is high-frequency noise, so the equivalent
greyscale PNG is 485 KB against 74 KB here, on a layer that paints under the
LCP element. And a lossy mask is normally a bad idea - ringing lifts the black
field off zero, and a mask that is 2/255 everywhere is a wash of accent across
the whole rectangle - but measured at q=80 the far corners come back at a mean
of 0.01-0.12 of 255, so the lift stays on the pixels touching a bristle edge.
Both figures are in the script's own comments; re-measure before lowering the
quality.

---

## The hero glass frame

Above 900px the landing view's decoration is not paint, it is a frame. The
whole hero — portrait and intro column together — sits inside one translucent
panel with a lit edge: `.home-hero` itself, plus a single `::before`. There is
no wrapper element and no JavaScript.

| Layer | What it is |
| :--- | :--- |
| `.home-hero` background | `--hero-frame-sheen` (a radial specular wash) over `--hero-frame-bg` (the glass fill), with `backdrop-filter: blur(var(--hero-frame-blur)) saturate(var(--glass-saturate))` under it |
| `.home-hero` border | 1px of `--hero-frame-edge` — the hairline, and the only edge that survives Windows High Contrast Mode |
| `.home-hero` box-shadow | `--hero-frame-glow`: `--elev-4` plus the accent bloom outside the rim |
| `.home-hero::before` | `--hero-frame-rim`, a gradient masked to the border ring with the `content-box`/`border-box` `mask-composite: exclude` pair that `.btn::after` also uses |

**The blur is what was opaque, not the fill.** The frame first shipped with the
fill at 0.37 of white (light) and 0.18 of `hsl(210, 30%, 12%)` (dark) under
`--blur-lg`, and read as a solid card: the drawing behind it is 1px hairlines,
and a gaussian erases a hairline at a radius the eye still reads as barely
blurred. Measured on the rendered frame, 16px, 8px and even a bare 3px all
flatten the circuit to an even wash, and dropping the fill to zero under any of
them changes nothing visible. So both moved together — the fill to 0.074 of
white and 0.054 of the dark surface, and the blur to its own token,
`--hero-frame-blur: 2px`, the largest radius that still leaves a trace legible
as a trace. `--glass-saturate` was left alone at the time: the saturation pass
has none of the legibility problem and is half of what sells the refraction. It
has since moved from 160% to 180% with the Liquid Glass material
([DESIGN.md](DESIGN.md#liquid-glass)). `saturate()` preserves luminance, so the
ratios below hold.

**What it costs the type, measured rather than assumed.** Now that the backdrop
comes through, it comes through *under* the type. `--backdrop-scrim` still lays
92% of `--bg` over the drawing in the central aperture, so what arrives is
faint, but a trace crossing behind a letter is a darker ground than the flat
wash was. Per pixel on the rendered frame at 1440×900, type hidden, worst single
pixel under each line's box:

| Line | light before → after | dark before → after |
| :--- | :--- | :--- |
| `.home-greeting` | 7.98 → **7.81** | 10.56 → **10.83** |
| `.home-name` | 15.97 → **15.31** | 14.56 → **14.55** |
| `.home-kicker` | 5.51 → **5.40** | 7.06 → **7.16** |

The dark theme gained, marginally, because there the traces are *lighter* than
the ground they cross. The light theme lost about 2%, and the disciplines line
is still the binding one at 5.40:1 against AA's 4.5 — 20% of headroom, in the
theme that binds. That is the number to re-measure before thinning either the
fill or the blur further, and `--hero-frame-bg` and `--hero-frame-blur` are what
move, never the type.

**Both themes, and they are not the same effect.** The reference this was built
from is a dark-theme shot with a neon rim, and the rule behind that rim is the
one `--sheen-edge` already states: the edge is lighter than the surface behind
it. On a cream page the sign flips, so the same structure lands as a restrained
accent hairline over an elevation shadow. A citron bloom on `#f8fafb` is not
the dark theme's effect in a light palette; it is a smudge. All six tokens are
declared on `body` rather than `:root` — four are built from `--accent-*` or
`--sheen-*`, which the theme customiser writes to `body.style`, and a `:root`
alias would freeze at the light citron. See [Colour](DESIGN.md#colour).

Three things about the implementation are load-bearing:

1. **`position: absolute` on the pseudo-element.** `.home-hero` is a *grid
   container*, and a statically-positioned `::before` on one is a grid **item** —
   it would be placed into a track and push the portrait over.
2. **`isolation: isolate` on the frame.** It is what makes `z-index: -1` mean
   "over the frame's own background, under the grid items" rather than "behind
   everything in `.layout`". `backdrop-filter` establishes a stacking context
   already, but the `@supports` fallback takes the filter away and the rim
   would vanish behind the fill exactly there.
3. **Nothing animates.** A looping glow on the LCP view is a WCAG 2.2 SC 2.2.2
   liability, and this page deliberately plays even `.home-role`'s gradient
   once.

**The portrait's height bound moves with the frame.** `.home-portrait` caps at
`min(clamp(375px, 40.5vw, 450px), calc(90dvh - 88px - 1.93 * var(--hero-frame-pad-block)))`
above 900px. That second term is derived, not chosen: the original
`calc(90dvh - 85px)` assumes a hero with *no* block padding, and the frame has
just given it some, so the frame's padding comes back out of the bound at the
cutout's own 1:1.0356 aspect. Leave it out and short desktop windows scroll —
which is the one promise this view is built on. The arithmetic is in the rule's
comment.

Four blocks elsewhere in the stylesheet owe the frame a fallback, and all four
exist: `@supports not (backdrop-filter)` (an opaque `--surface`, with the media
query nested so phones do not gain a card), `forced-colors: active` (the rim is
dropped; the real border carries it), the Liquid Glass "less glass" block for
`prefers-reduced-transparency: reduce` and `prefers-contrast: more` (an opaque
`--glass-solid` surface, blur off) and `@media print`.

---

## The flip card

The landing portrait is a button. Clicking it rotates the card and the other
photograph comes round; clicking again turns it back. There is no hover glow, no
pointer cursor and no glyph in the corner — the affordance is deliberately
absent, so the flip is something a visitor finds rather than something the
landing view advertises.

**It rests on the studio face at every width.** `.home-portrait-face--back`
(the studio shot) is in flow, and `.home-portrait-face--front` (the outdoor
shot) is absolute at `rotateY(180deg)`, so the turn brings the outdoor shot
round on a phone exactly as on a desktop. The class names say which photograph
is which, not which side is showing. Traded on the *faces* rather than by giving
the card a 180deg rest transform, because the in-flow face is what gives the
card its height and the absolute one stretches to it; rotating the card would
leave one face's box sizing a panel showing the other.

Three elements, each with one job, because collapsing any two of them breaks
something:

| Element | Owns |
| :--- | :--- |
| `.home-portrait-flip` | the `<button>`: the perspective, and the stacking that lifts the card over the paint panel |
| `.home-portrait-card` | the rotation, and `transform-style: preserve-3d` |
| `.home-portrait-face` | one side, and `backface-visibility: hidden` |

The faces are a layer of their own rather than the `<picture>` elements
themselves because `picture` carries the drop-shadow, and an element with a
`filter` is flattened out of its parent's 3D context — declared together,
`backface-visibility: hidden` is unreliable across engines.

**The paint panel does not rotate.** It is `.home-portrait::before`, a sibling
of the button rather than part of the card, so the figure turns in front of a
wall that stays put. That is also why its `left: 46%` is now a compromise: the
two silhouettes disagree on where the head is by 2.6% of the box width — the
hat's brim pulls the front face left — and the panel can only be centred on
one. The measurement and the reasoning are in the rule's own comment.

Four things about it are load-bearing and easy to undo by accident, so
`frontend/tests/home-portrait.test.js` asserts all four:

1. **The button ships `disabled`**, and `js/home-portrait.js` drops that on
   init. Nothing flips without JS, and a control that is focusable and
   announced but inert is worse than no control. It is the same reasoning as
   the `js-only` theme shuffle beside it, except the portrait itself has to
   keep rendering either way, so it cannot simply be hidden.
2. **`aria-pressed` is the state, not a mirror of it.** The CSS selector that
   rotates the card reads that attribute, so there is one source of truth and
   no class that can fall out of step with what a screen reader is told. Both
   faces are `alt=""` — neither photograph carries information the name beside
   it does not — so `#home-portrait-status` is the only place the change is
   announced, the same pattern as `#home-theme-status`.
3. **`aria-pressed` means "turned from rest", and rest is the studio face**, so
   pressed announces the outdoor photo. Get this backwards and the card looks
   right while a screen reader is told the opposite.
4. **Only the studio face is preloaded**, with no `media`, because it leads at
   every width; `scripts/tests/build.test.js` reads that image preload in
   `dist/index.html` and asserts the service worker precaches the same file.
   Its `<img>` is `fetchpriority="high" loading="eager"`; the outdoor face is
   `fetchpriority="low" loading="lazy"`, and the module raises it to `high` on
   the first hover or focus, the earliest honest signal that a click is coming.

Nothing here animates under `prefers-reduced-motion: reduce`. The global block
in the ACCESSIBILITY & PRINT PREFERENCES region of `styles.css` clamps every
transition to 0.001ms, so the card swaps faces instantly instead of turning —
the right fallback, and it needs no rule of its own.

---

## Open Graph cards

`social-preview.png`, `ucl-preview.png` and `worldcup-preview.png` are the link
previews for `/`, `/ucl` and `/worldcup`. They are **generated**, not drawn:

```bash
python3 scripts/generate_social_previews.py            # all three
python3 scripts/generate_social_previews.py ucl        # just one
```

The source is `scripts/social-previews/` — one HTML file per card over a shared
`card.css`. Headless Chromium renders each at 1200x630 and Pillow trims and
flattens the result. The point of building them as HTML is that they cannot
drift: `card.css` pulls the typeface straight out of `frontend/fonts/`, and
each card's own `<style>` block carries the tokens copied from the page it
advertises — the portfolio card is the light citron/azure palette down to the
hero's command prompt, the two predictor cards are their own dark grounds.

Two things to know before regenerating:

- The script needs a Chromium or Chrome binary. It searches `CHROME_BIN`, then
  the usual install paths; `--chrome` points it at one directly.
- The portfolio card's terminal panel resolves the site's own monospace stack,
  so the browser's fallback decides it. The checked-in PNG came from Liberation
  Mono.

The bracket and group-table motifs are deliberately abstract — a bracket
predictor should not ship a prediction in its own link preview.

`.htaccess` serves `.png` as `immutable` for a year, so **replacing** a card
under the same filename leaves stale copies in intermediary caches, and the
social networks cache their own scrape regardless. After changing one, re-scrape
it in the platform's debugger (Facebook Sharing Debugger, LinkedIn Post
Inspector, X Card Validator).

---

## Apache configuration

`frontend/.htaccess` ships with the site:

- **Canonical URLs** — `mod_rewrite` gives every page one address. A request
  for `/ucl.html` is `301`ed to `/ucl` (and `/index.html` to `/`), a request
  on `www.` is `301`ed to the apex, and `/ucl` is then rewritten *internally*
  to `ucl.html` so the address bar keeps the clean form. The redirect matches
  on `THE_REQUEST` — the raw request line — so it sees only what the browser
  asked for and never the internal rewrite, which is what keeps it from
  looping. mod_rewrite re-appends the query string, so a `?s=` share code
  survives. The internal rewrite is guarded on the `.html` file existing, so
  `/api` and every real asset fall straight through.
- **Compression** — gzip (`mod_deflate`) and Brotli (`mod_brotli`) for text types.
- **Expiry** — images and fonts one year; CSS/JS one hour; HTML zero.
- **Security headers** — all `Header always set`, so Apache's own 4xx/5xx
  pages carry them too: `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: SAMEORIGIN`, `X-XSS-Protection: 0` (the auditor it enabled
  is gone, and current guidance is to disable it),
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Content-Security-Policy: frame-ancestors 'self'`, and
  `Permissions-Policy: camera=(), geolocation=(), microphone=(self)` - the
  microphone is kept for the chat's voice input.
- **Cache-Control** — fingerprintable media `immutable` for a year; plain
  `.css`/`.js` revalidating hourly; **content-hashed** `-XXXXXXXX.css|js`
  `immutable` for a year (declared after the general rule so it wins);
  `sw.js` and HTML `no-store`.

The hashed-filename rule is the payoff for the build: a returning visitor
previously revalidated ~30 files an hour because nothing could tell a changed
file from an unchanged one.

---

## The build

`npm run build` → `scripts/build.mjs` → `dist/`.

| Step | Detail |
| :--- | :--- |
| JS entries | `js/main.js` and `js/auth-ui.js`, bundled with `splitting: true`, ESM, minified, sourcemapped, `es2022`, into `dist/assets/[name]-[hash]` |
| Code splitting | Keeps `chat.js` and `activity.js` as lazily-loaded chunks rather than folding them into the entry |
| `app-logic.js` | Built separately as an **IIFE** (it is a classic script). Its `module.exports` block, present for the Node test runner, is silenced via `logOverride` |
| `theme-bootstrap.js` | Built separately as an IIFE — it runs before first paint as a plain script |
| `app-shared/theme-prepaint.js` | Built separately as an IIFE for the same reason, and loaded by the four Dev Tools pages only |
| `js/arcade/shell.js` | Built separately as an ESM entry for `/arcade`. Kept out of the `splitting` group on purpose: it shares no module with the SPA, and the service worker's shell list is derived from the SPA's graph |
| CSS | `styles.css`, `auth-modal.css`, `fonts.css`, `admin.css`, `privacy.css`, `app-chrome.css`, `app-shared.css`, `arcade.css`, `cron.css`, `crypto.css`, `json.css`, `diff.css`, `hunter.css`, `quant.css` bundled and minified, font and image assets emitted as hashed file assets with `url()` references rewritten |
| Static | Copied by extension allowlist; `tests/` skipped; `fonts/` and CSS assets skipped (the hashed copies come from the CSS build); vendor scripts, `.htaccess`, `worldcup.html`, `ucl.html` and `arcade.html` copied explicitly. Every other `.html` in `frontend/` (including `cron.html`, `crypto.html` and `json.html`) is discovered by the rewrite pass, so a new standalone page needs no registration here. Images and PDFs ship content-hashed and the pages point at the hashed name; `rjasti_resume.pdf`, `favicon.ico` and every root `*-preview.png` **also** ship un-hashed at their source path (`isStableAlias`), because bookmarks, crawlers and `sitemap.xml` hold those URLs and nothing can rewrite them. Shipped only hashed, all of them 404'd. `.htaccess` serves the aliases `max-age=3600, must-revalidate` |
| `index.html` | Asset `src`/`href` attributes rewritten to hashed paths. **Inline `<script>` bodies are never touched.** Throws if no reference was rewritten |
| `js/hunter/hunter.js` | Built separately as one ESM file with no splitting, so every byte `/hunter.html` ships is named `hunter-*` and counted against `HUNTER_BUDGETS_KIB` (**342 KiB JS / 60 KiB CSS**; measured **310.3 KiB JS / 59.6 KiB CSS**) instead of the SPA's `BUDGETS_KIB` (**506 KiB JS / 378 KiB CSS**; measured **504.9 KiB JS / 372.3 KiB CSS**). The build throws if `hunter.html`'s entry or stylesheet is left unrewritten |
| `js/quant/main.js` | Built the same way for `/quant.html`: one ESM file, no splitting, every byte named `quant-*` and counted against `QUANT_BUDGETS_KIB` (**190 KiB JS / 24 KiB CSS**; measured **184.7 KiB JS / 18.2 KiB CSS**), apart from both the SPA's and Hunter's lines. It bundles its own copies of `auth.js`, `analytics.js`, the theme modules, `admin-ui.js` and `confirm-dialog.js`. The build throws if `quant.html`'s entry or stylesheet is left unrewritten |
| `sw.js` | `CACHE_NAME` and `PRECACHE_URLS` rewritten from what was actually built. Throws if neither substitution matched |

Two invariants the script protects:

1. `frontend/` stays runnable on its own — the build only reads from it.
2. Inline script bodies are byte-identical in `dist/`, so the CSP hashes still
   match. `check_csp_hashes.py` verifies the built page too.

`dist/` is gitignored; CI builds it on every run (in the quality gate **and**
again in the deploy job, so a build failure is caught before anything is
touched).

---

## Accessibility

- Skip link to `#main-content` as the first focusable element.
- `<noscript>` banner when JavaScript is unavailable.
- Focus trapping and focus restoration for every dialog (`js/modal.js`), with a
  reference-counted body scroll lock so nested opens behave.
- The signed-in account menu is a disclosure button: keyboard-operable, with
  focus moved in on open and back to the button on Escape or on choosing an
  item. Every control meets the 44px touch floor (`--min-touch-target`),
  including the password visibility toggle inside the auth fields.
- `aria-current="page"` on the active nav link; `role="status"` on toasts,
  `#theme-preview-badge`, `#color-contrast-status`, and `.msg-feedback-note`
  (thumbs feedback is local-only); `role="alert"` on the
  update banner; chat announcements through the permanent `#route-announcer`,
  with `aria-busy` on the message list while a reply streams.
- Keyboard and contrast parity: `(prefers-contrast: more), (prefers-contrast:
  high)` omits/removes inline `--accent-text` in `theme-bootstrap.js` and
  `theme-customizer.js` (`A11Y-6`); `.session-dropdown-menu` handles `ArrowDown`,
  `ArrowUp`, `Home`, `End`, and `Escape` (`A11Y-7`).
- Every view goes h1 → h2 → h3 without skipping a level, and every decorative
  Font Awesome glyph carries `aria-hidden="true"` - `route-semantics.test.js`
  holds both. The Experience section's levels are set in
  `scripts/generate_resume.py`, which writes that markup.
- The activity timeline is built from real focusable elements rather than a
  canvas, precisely so each bar is a labelled filter control reachable by
  keyboard and assistive tech.
- `prefers-reduced-motion` is honoured by every animated surface (including
  `app-shared.css`'s consolidated rule shared across standalone apps plus
  `cron.css`'s targeted overrides, `APP-2`), and toggling it mid-session tears
  down the running layer.
- The command palette (`Ctrl+K`) is a labelled
  `role="dialog"` with `aria-modal` that restores focus to its opener on close.
- The standalone apps: every Dev Tools Tab stop draws a `:focus-visible` ring
  (`outline: 2px solid var(--primary)`), hidden file inputs are
  `aria-hidden` and out of the Tab order, the Apps switcher is a disclosure of
  links rather than an ARIA menu, the `?` key opens the shortcuts sheet, which
  traps Tab and restores focus on close (`1`–`9` switch app tabs), and
  each app has one `<h1>` (its brand) and one `<main>` - `app-shared.test.js`
  holds all of it.

---

## Local development

```bash
python -m http.server 8080 --directory frontend
```

Serve `frontend/` as the **document root**, not the repository root: `sw.js` is
registered at `/sw.js` and the manifest declares `start_url: "/"`.

On `localhost` the API base resolves to `http://localhost:8000` automatically
and falls back to production if the local health check fails, so no edit is
needed to develop against either.

Service-worker caching can mask changes during development. Use a hard reload,
or "Update on reload" in the browser's Application panel.

`http.server` does not read `.htaccess`, so extensionless paths return 404 when
using standard `python -m http.server`. Run `python scripts/serve.py 8080` to
serve `frontend/` with extensionless `/ucl`, `/arcade`, `/worldcup`, `/cron`,
`/crypto`, `/json` and `/diff` routes automatically mapped to their `.html` files,
matching production Apache rewrite behavior.

To exercise the built output instead:

```bash
npm run build && python -m http.server 8080 --directory dist
```
