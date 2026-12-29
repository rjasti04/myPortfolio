# Intent: Liquid Glass Consistency Audit

> **Superseded on 2026-12-29** by `2026-12-29-instrument-look.md` (ADR-040): the token names stay, the translucency goes. Kept for its reasoning.

Status: Implemented — awaiting verification

## Goal

Audit every surface the SPA, `/admin` and `/privacy` paint against the Slate-900
Liquid Glass recipe, and fix what drifted. Most surfaces were already on the
material after #318 and the owner's #320. This pass looks for what those two
missed or broke: hovers that drop a card's fill, the light-theme material
painted onto surfaces that are always dark, glass blurring glass, the glint
sitting under single-line labels, and filled controls with no lit edge. It
also repairs the fallbacks: under reduced transparency the always-dark terminal
and command palette currently go white under light text. Every contrast figure
the change touches is measured before and after. The CSS budget is not raised;
the redundancy the audit finds pays for the fixes.

This follows `2026-10-02-liquid-glass.md`, which is shipped. That pair records a
finished delivery whose non-goals #320 has since moved, so the audit gets its own
pair rather than rewriting that one.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  The baseline was measured per pixel before any edit (method under Decisions 10):
  - **Reduced transparency whitens the always-dark surfaces.** The fallback block
    maps `--glass-dark-bg` to `--glass-solid`, which is `#fff` in the light
    theme. The terminal panel and the command palette keep their light terminal
    ink, so their text measures **1.33:1** (terminal title, palette rows) and
    **1.45:1** (palette input). That is the preference people turn on to read more
    easily, making text unreadable.
  - **Always-dark surfaces wear the light material.** `.glass-dark`,
    `.terminal-panel`, `.cmd-palette-box` and `.terminal-chip` name `--glass-sheen`
    and `--glass-rim`, which follow the page theme. In the light theme that lays a
    0.6-white glint across a dark title bar: the terminal title's line box worst
    is 5.09:1 in light against 10.16:1 in dark. A hovered terminal chip or tag
    takes `--accent-text`, which in the light theme is a dark amber. On the dark
    panel that measures **1.42:1**.
  - **Hover drops the dense fill.** `.stat-card:hover` and `.skill-group:hover`
    replace the whole background with `--sheen-wash`, a 10% wash, so a card sitting
    on 0.92 slate or white goes see-through on hover. The light skill label falls to
    **4.73:1** (4.61 under reduced transparency), against 6.19 at rest.
    `.admin-refresh:hover` does the same to its `--surface-soft` disc. In the dark
    theme the replacement is a literal `rgba(30, 41, 59, 0.65)`.
  - **Glass on glass.** `.act-fam`, `.act-session` and `.act-chain` each blur a
    backdrop that is already a blurred card's dense fill. That is a compositing
    pass per pill that paints nothing.
  - **The glint sits under single-line labels.** `docs/DESIGN.md` promises the
    glint "never sits under type". `.admin-window`, `.admin-refresh`,
    `.ai-jump-btn` and `.admin-trend-tip` carry it, but their padding is shorter
    than `--space-lg`, so it does.
  - **Off-material floating surfaces.** `.toast` is opaque `--bg` with a literal
    shadow and a literal 12px radius. `.ptr-spinner` has neither glint nor rim.
  - **Edges and filled states.** The stat and skill tiles edge in
    `--glass-light-border`, a white 0.35 hairline on a 0.92-white card that paints
    nothing, where every other card uses `--border`. Filled control states have no
    rim: the active nav pill, nav hover, header icon hover, avatar hover, the panel
    close discs, admin tab hover, `.app-tile-cta`, `.act-refresh` and
    `.admin-search-input` (`.admin-field` beside it has one). `.act-tab`'s selected
    state draws a rim on a tab with no fill, and its `.admin-tab` twin does not.
    Nav hover is two literals.
  - **Reduced motion misses spring transforms.** `.terminal-chip`,
    `.contact-prompt` and the theme-save buttons lift or press on `--ease-press`
    outside the `:where()` list. Icons inside cards and buttons, such as the hobby
    watermark and glyph, the nav-sheet icon and arrow, and CTA arrows, still nudge.
  - **Redundancy and dead tokens.** A grouped filter rule restates what each of its
    four members already declares. `#resume .item` restates `.item`'s fill and
    filter. `.terminal-panel` restates `.glass-dark` on the same element (finding
    CRD-2). There are two `.ai-jump-btn:hover` rules, and the dark stat and skill
    hover rules are duplicates. A second reduced-motion block restates the
    `:where()` rule. `--glass-light-bg`, `--glass-light-blur` and
    `--glass-dark-blur` have no consumer. Six `var(--x, literal)` fallbacks remain
    in `auth-modal.css` (TOK-5), and one names a rose that is no theme colour.

## Scope

In:
- `frontend/styles.css`, `frontend/auth-modal.css`, `frontend/admin.css`. These
  carry every finding above; `privacy.css` was audited and is already on the recipe.
- Tokens: `--glass-rim-dark` and `--glass-sheen-dark` on `:root`. The dark theme's
  `--glass-rim` and `--glass-sheen` become aliases of them. `--glass-light-bg`,
  `--glass-light-border`, `--glass-light-blur` and `--glass-dark-blur` are retired.
- `frontend/tests/liquid-glass.test.js`: extended to `admin.css` and the new
  requirements. The two assertions pinning the dead `--glass-light-bg` are updated.
- Docs where this makes them wrong: `docs/DESIGN.md` (Liquid Glass),
  `docs/design-system.md` (glass row, CRD-2, TOK-5) and Part 1 of
  `frontend/styles/tokens.css`.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks (React, Vue, etc.) or component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted.
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings.
  - ADR-024: every new value is a token with a dark counterpart, and every contrast claim is measured.
  - ADR-025: motion uses the existing rungs, and no easing is added.
  - CSS budget: `BUDGETS_KIB.css` stays at 326. The bundle stood at 325.1 KiB when this started.
- **Explicit Non-Goals**:
  - No JavaScript, markup or inline-script change, so the CSP hashes cannot move.
  - The standalone app pages (`/cron`, `/crypto`, `/json`, `/diff`, `/arcade`,
    `/ucl`, `/worldcup`) are out. They load none of the material's tokens and speak
    their own vocabulary (`docs/design-system.md#app-vocabularies`).
  - The landing hero frame (`--hero-frame-*`) is not retuned. It already has its
    own glint, rim, fill and filter, measured against its own composition, and its
    reduced-transparency answer exists.
  - Text inputs keep their field fills (`--select-bg`, `--wash-sink`, `--bg`).
    They are form controls, not pills, and `.admin-field` and
    `.admin-search-input` only gain the rim.
  - Ghost controls stay ghosts. Header icon buttons, desktop nav links, the
    avatar button and tabs are transparent at rest on the glass bar, and stay so.
    Only their filled states take the rim (Decision 5).
  - Fills that were measured are not re-tuned. The fill changes are the
    hover-layering fix, the toast moving from opaque `--bg` to the dense material,
    and the always-dark surfaces' fallback.
  - The dormant `.mobile-bottom-nav` (built, never shown) is not changed.
  - The bundle budget is not raised.

## Decisions

1. **Always-dark surfaces name dark material tokens instead of overriding the
   theme's.** The dark rim and glint move to `:root` as `--glass-rim-dark` and
   `--glass-sheen-dark`, and `body.dark-theme` aliases `--glass-rim` and
   `--glass-sheen` to them. `.glass-dark`, `.cmd-palette-box` and the terminal
   chips name the `-dark` tokens directly, so their rim, glint and ink are the
   same in both themes and every value has one declaration. The resting
   `--wash-raise` and the accent hover edge still follow the theme, on purpose:
   see `docs/DESIGN.md#liquid-glass`. Their hover ink is `--terminal-green`, the
   panel's own accent ink, in place of the theme's `--accent-text`. Rejected:
   redeclaring the custom
   properties on each always-dark selector. That copies two literals into a
   second place, and the reduced-transparency block would then need those
   selectors too.
2. **The reduced-transparency fallback for `--glass-dark-bg` is `#0f172a`, not
   `var(--glass-solid)`.** `--glass-solid` follows the page theme, and these
   surfaces do not. `#0f172a` is the value the `@supports` fallback already paints
   them. `--glass-sheen-dark: none` joins the block, so the always-dark glint goes
   too.
3. **A hover layers its wash over the resting fill.** `background: var(--glass-sheen),
   linear-gradient(var(--sheen-wash) 0 0), var(--card-bg)`. A single-colour
   gradient is the only way to stack a translucent colour over another in one
   `background`. `0 0` is the two-position stop form, supported everywhere the
   material's `backdrop-filter` is. The dark theme takes no wash: any lift of the
   slate ground costs the amber skill label. Layering 10% white measured 4.26:1,
   and the old slate-800 4.90:1, both below the baseline. Its hover is carried by
   the lighter edge, the lift and the glow. Rejected: dropping the wash in light
   too, which loses that theme's only hover tint (the `--sheen-wash` note), and a
   pseudo-element wash, because both hosts already spend both of theirs.
4. **No glass on glass, generalised from the modal rule.** A surface inside a
   container that already blurs declares no `backdrop-filter` of its own: the
   activity pills inside `.act-bar` and `.act-filters`. Pills sitting directly on
   the page (`.app-filter-chip`, `.exp-toggle-all`, `.admin-window`,
   `.admin-refresh`) keep the material filter. `.ai-jump-btn` keeps it too, because
   it floats over the transcript and its blur is what keeps it legible there.
   Rejected: stripping the filter from every pill per the brief's pill line. The
   page-level ones have had a blur since before #320, their labels were measured
   on it, and taking it away is a contrast change nobody asked for.
5. **The pill recipe, and its two exceptions.** A pill is `--radius-full`, a
   `--wash-raise` (chips) or `--surface-soft` (the admin capsules) fill,
   `1px solid var(--border)` and `--glass-rim`, with `--elev-1` added on hover.
   The first exception is the glint: a pill or other single-line capsule (the jump
   button, the trend tooltip) never takes it, because its padding is shorter than
   `--space-lg`. That is the DESIGN.md invariant, and it outranks the brief's "all
   floating surfaces" line. The second is the ghost: a control transparent at rest
   has no rim at rest, and each state that paints a fill or border carries one. A
   state with neither, such as the selected underline tab, carries none. A rim is
   the lit edge of a surface, and a transparent control has no surface.
6. **Toasts are floating, so they take the full material.** Dense `--surface` fill
   with the glint, filter, rim and `--elev-3`, at `--radius-md` (the same 12px).
   Their 14px top padding leaves the glint 2px above the first line box, and the
   glyphs start lower still. Measured below.
7. **Stat and skill tiles edge in `--border`.** Their `--glass-light-border` was
   tuned for a 0.22-white translucent tile. #320 made the tile 0.92 white, and a
   white hairline on that paints nothing. `--border` is the edge on every sibling
   card. The dark values are equal (white 0.14 against `hsl(210, 20%, 98%, 0.14)`),
   so the dark theme does not move.
8. **Retire dead tokens instead of documenting them.** `--glass-light-bg`,
   `--glass-light-blur`, `--glass-dark-blur` and, after Decision 7,
   `--glass-light-border` have no consumer. Their fallback-block redefinitions go
   with them. `--glass-light-shadow` stays, because `.glass-light` reads it.
9. **Reduced motion: name the list.** The `:where()` rule gains `.terminal-chip`,
   `.contact-prompt` and the theme-save buttons, and loses the redundant
   `a.app-tile`. A second selector, `:where(.hobby-card, .app-tile, .btn,
   .contact-submit-btn, #nav-menu a):is(:hover, :focus-visible) :where(i,
   .hobby-watermark, .hobby-glyph, .nav-icon, .nav-arrow)`, flattens the icon
   nudges. None of those descendants has a resting transform, so `none` cannot
   move one at rest. Rejected: a universal hover-transform reset, which would
   break the transforms that do layout, such as `.ai-jump-btn`'s
   `translateX(-50%)` and the phone carousel.
10. **Contrast is measured per pixel on the rendered page.** A Playwright scratch
    harness (system Chromium, 1440×900) renders each label with its ink and again
    with the ink made transparent. It scores the worst ratio between the ink colour
    and any pixel the glyphs cover (glyph-mask) and any pixel in the line box
    (line-box). It runs in both themes, at rest and under emulated
    `prefers-reduced-transparency`, before and after on the same harness.

## Assumptions

Non-interactive session, so these were chosen, not asked:

- "Slate-900 dense fill" means the material's existing dense fills
  (`--card-bg` / `--surface` / `--glass-dense`, 0.92 white or slate-900). Those are
  what #320 put every card on, and they are not retuned.
- The brief's pill line lists fill, edge, radius and rim and is silent on blur and
  glint. Decisions 4 and 5 read that silence through the repo's own rules: no glass
  on glass, and no glint under type.
- `.about-panel` in the brief does not exist. `#about`'s panels are the stat and
  skill tiles and the terminal, all covered here.
- `/privacy` and `/admin` load `styles.css`, so they are in scope. The app shelf
  pages do not.
- No budget raise. The audit's own redundancy findings pay for the fixes, and the
  bundle is expected to shrink.

## 3. Impacted Layer Matrix & Quality Gates

- [x] **Frontend**: `npm run lint` && `npm test` (`npm test` builds and enforces the budget)
- [ ] **Backend**: none
- [ ] **Database**: none
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` (no inline script changes, so it must stay green) && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: The change removes three per-pill backdrop
  passes on the Activity section. It adds one per toast and one for the pull-to-refresh
  disc, both transient. CSS bytes go down: the removals (redundant restatements,
  dead tokens, fallbacks and duplicate rules) outweigh the additions.
- **Contrast**: every label whose fill moves is measured before and after (R13).
  The toast is the one deliberate fill change, from opaque to 0.92, and it has to
  stay above 7:1.
- **API Cost / Rate Limits**: none.
- **Security / Authentication**: none. No inline script, CSP, auth or
  user-controlled output change, so `security-reviewer` is not triggered.
