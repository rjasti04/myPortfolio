# Intent: Liquid Glass Material System

> **Superseded on 2026-12-29** by `2026-12-29-instrument-look.md` (ADR-040): the token names stay, the translucency goes. Kept for its reasoning.

Status: Implemented — awaiting verification

## Goal

Give the SPA one named glass material, modelled on Apple's Liquid Glass
(developer.apple.com/documentation/technologyoverviews/liquid-glass), and put
every floating surface on it: a vibrancy filter, a specular rim lit from the
top left, a specular wash, diffuse elevation, and spring-eased interaction.
The material is a handful of tokens in the DESIGN TOKENS region, so each
surface names it rather than restating it, and the three system preferences
that ask for less glass (reduced transparency, increased contrast, no
`backdrop-filter`) are each answered by redefining the tokens once rather
than by a per-surface override. No measured contrast figure in the repo may
get worse.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [ ] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  The site already wears glass, but as a dozen hand-made recipes rather than a
  material. Seven rules write `saturate(180%)` while the token
  `--glass-saturate` says 160%. Fills are literals: the header, the nav sheet
  and the dropdown repeat `rgba(255, 255, 255, 0.92)` and
  `rgba(15, 23, 42, 0.92)`. The two floating menus have their own literal
  shadows in each theme, and the account dropdown uses an opaque `--bg` under
  a 12px blur that has nothing to show, plus `--shadow-xl`, which stays light
  in the dark theme (TOK-1, NAV-1). No surface has the lit edge that makes
  glass read as glass. The light theme has no specular cue at all, because a
  white edge on a near-white surface paints nothing (`--sheen-edge` note). And
  nothing answers `prefers-reduced-transparency`. The confirm, PDF and auth
  overlays also lack `-webkit-backdrop-filter`, so Safari before 18 does not
  blur them. That matters for a design modelled on iOS.

## Scope

In:
- **Material tokens** on `:root`, each with a `body.dark-theme` counterpart:
  `--glass-filter`, `--glass-fill`, `--glass-dense`, `--glass-solid`,
  `--glass-rim` and `--glass-sheen`. `--glass-saturate` moves to 180%, the value seven rules
  already paint.
- **Functional layer (full material)**: the floating header (at rest and
  `.scrolled`), `.header-dropdown-container`, the ≤1150px `#nav-menu` sheet,
  `.nav-user-dropdown`, `.custom-color-popover` and `.chat-dialog`. The modal
  sheets `.auth-modal-content`, `.confirm-modal-panel` and `.pdf-modal-panel`
  get the rim, the wash and the elevation. The floating action discs
  `.chat-toggle-btn` and `.scroll-to-top` get the rim.
- **Content layer (rim and physics only)**: `.item`, `.stat-card` and
  `.skill-group` get the rim and spring-eased lift, and keep their fills.
- **Controls**: `.header-icon-btn`, desktop `#nav-menu a`, `.home-btn`,
  `.home-social` and `.btn` take the spring easing and a press state.
- **Fallbacks**: a `prefers-reduced-transparency` block, merged with
  `prefers-contrast: more`, that makes the material opaque and drops the
  blur. Reduced motion flattens the hover and press transforms. The
  `@supports not (backdrop-filter)` region moves onto token overrides.
- **Docs**: `docs/DESIGN.md`, `docs/design-system.md`, `docs/FRONTEND.md`
  where this makes them wrong, and Part 1 of `frontend/styles/tokens.css`.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks (React, Vue, etc.) or component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted.
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings.
  - ADR-024: every new value is a token with a dark counterpart, and every contrast claim is measured.
  - ADR-025: motion uses the existing `--motion-*` / `--ease-*` rungs; a curve within drift of a rung joins it.
  - CSS budget: `BUDGETS_KIB.css` stays at 324 KiB. The bundle stood at 321.6 KiB when this started.
- **Explicit Non-Goals**:
  - No JavaScript. A pointer-tracked specular highlight would need it, and the
    JS bundle is at 99% of its budget.
  - No new easing token. The brief's `cubic-bezier(0.25, 1, 0.5, 1)` and
    `cubic-bezier(0.16, 1, 0.3, 1)` are drift of `--ease-enter`
    `(0.22, 1, 0.36, 1)`, and the spring with overshoot is `--ease-press`.
  - No full glass on content cards. Apple's HIG reserves Liquid Glass for the
    functional layer above content, and an earlier intent
    (`2026-09-16-opaque-stats-and-skills.md`) found translucent content cards
    noisy over the backdrop. Their fills stay at the measured values.
  - No retuning of the landing hero frame (`--hero-frame-*`), which is
    measured against its own composition. It picks up the 180% saturation
    only, and that is luminance-preserving (see Decisions).
  - The command palette is not re-skinned. It is always dark, so a
    theme-following rim would be wrong on it in the light theme.
  - Text fields, chips and the AI composer stay as they are. They are content
    controls.
  - `/ucl`, `/worldcup` and the app shelf pages are untouched. They speak
    another token vocabulary (design-system.md#app-vocabularies).

## Decisions

1. **Rim as inset shadows, not a masked pseudo-element.** Two inset shadows,
   lit at the top left with a faint return at the bottom right, follow
   `border-radius` and fold into `box-shadow` beside the elevation. That
   needs no pseudo-element, and most hosts already use theirs (`.item::before`,
   both of `.stat-card`'s). It costs about 20 bytes per surface. The rejected
   alternative is a `::before` masked to the border ring with
   `mask-composite`, as `.home-hero` does. It gives a true gradient border, but
   it needs a free pseudo-element, a positioned host and about 250 bytes per
   surface family, against 2.4 KiB of headroom.
2. **Light theme: the edge goes dark at the bottom.** White is specular only
   on a darker ground (the `--sheen-edge` note), so the light rim is a white
   top-left line plus a faint slate line at the bottom right. Together they
   read as thickness on a near-white surface. The dark theme uses white at
   both ends with a steep alpha falloff.
3. **Fills keep their measured values, at two levels.** Regular
   (`--glass-fill`) is the header at rest: 0.65 white, or 0.72 slate-900 in
   dark. Dense (`--glass-dense`) covers the menus, sheets and scrolled
   header: 0.92 white (= `--surface`), or 0.92 slate-900 in dark. The dark
   scrolled header goes from 0.88 to 0.92. The modal sheets keep `--surface`.
   *Amended after measurement:* the first draft moved the dark fills onto
   `--surface`'s lighter `hsl(210, 30%, 12%)` for a single dark tint. That
   cost up to 5% under every dark label, so slate stays.
4a. **The wash is a top-edge glint, not a diagonal sweep.** The first draft
   painted a 135° wash over the top-left 45% of each surface. Measured per
   pixel, it cost the dark theme 10–22% under the logo, the menu titles and
   the active pill, because white on a near-black ground moves every ratio.
   The glint fades out within `--space-lg`, before any surface's padding
   ends, which is also closer to how Apple's highlight hugs the rim.
4. **`--glass-saturate` 160% → 180%.** Seven rules already paint 180%. CSS
   `saturate()` is a luminance-preserving matrix (Rec. 709 weights), so the
   two consumers that move, `.glass-light` and the hero frame, change hue
   intensity and not the contrast under their type.
5. **Accessibility through tokens.** Reduced transparency, increased
   contrast and no `backdrop-filter` each redefine `--glass-fill`,
   `--surface`, `--glass-light-bg` and the filters on `:root` and
   `body.dark-theme`. Every surface that names them follows with no rule of
   its own. Apple's own Increase Contrast setting makes glass opaque too, so
   the contrast query shares the reduced-transparency block.
6. **Reduced motion: no transform at all.** The blanket rule already
   collapses transition durations, but an instant 4px jump or 1.08 scale is
   still motion triggered by interaction (WCAG 2.3.3). One rule sets
   `transform: none` on the hover and press states of the controls and cards
   listed above, and state stays visible through colour, border and shadow.

## Assumptions

Non-interactive session, so these were chosen and not asked:

- "Cards" means the content-card primitives (`.item`, `.stat-card`,
  `.skill-group`) and "modals" the three `.active`-toggled dialogs plus the
  auth modal. The hobby, activity and app-shelf tiles share the content tier
  but are not re-skinned beyond the shared blur token, to stay inside the CSS
  budget.
- The brief writes the theme as `data-theme="dark"`, but the SPA themes
  through `body.dark-theme`. `data-theme` belongs to the app pages, which are
  out of scope.
- The brief's 20px blur is not a rung. The material uses `--blur-lg` (16px),
  per ADR-024's "a new value joins a ramp".
- The CSS budget is not raised. If the change will not fit, it is trimmed.

## 3. Impacted Layer Matrix & Quality Gates

- [x] **Frontend**: `npm run lint` && `npm test` (which builds and enforces the budget)
- [ ] **Backend**: none
- [ ] **Database**: none
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` (no inline script changes, so it must stay green) && `python3 scripts/check_docs.py`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: The CSS budget has 2.4 KiB of
  headroom. The material is tokens, and the change deletes about as much as it
  adds: two dark-theme menu overrides, the literal shadows, the var()
  fallbacks TOK-5 flags, and the per-surface `@supports` fallbacks. No new
  `backdrop-filter` is added to the content layer, and the modal sheets do not
  take one, because their overlay already blurs, and glass on glass costs a
  second backdrop pass for nothing visible.
- **Contrast**: the specular wash lightens the top-left of each dark-theme
  surface, so contrast is re-measured per pixel with type hidden, before and
  after, in both themes, for the header, the menus and the cards (spec R9).
- **API Cost / Rate Limits**: none.
- **Security / Authentication**: none. No inline script or CSP change.
