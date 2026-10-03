# Technical Specification: Liquid Glass Material System

**Related Intent**: [`.claude/intents/2026-10-02-liquid-glass.md`](../intents/2026-10-02-liquid-glass.md)
**Target Audience**: Visitor / Recruiter, Work Sample

---

## Requirements & Acceptance Criteria

Every check below is deterministic. "Test" means an assertion in
`frontend/tests/liquid-glass.test.js`, which reads the stylesheet source. The
test parses rule blocks by selector, so a check holds no matter where the rule
sits in the file.

| ID | Requirement | Check |
| :--- | :--- | :--- |
| R1 | `:root` declares `--glass-filter`, `--glass-fill`, `--glass-dense`, `--glass-solid`, `--glass-rim` and `--glass-sheen`. `body.dark-theme` redeclares all but `--glass-filter`, which no theme changes | Test |
| R2 | `--glass-saturate` is `180%`, and no `saturate(<literal>%)` remains in `styles.css` or `auth-modal.css` outside the token declaration | Test |
| R3 | The functional surfaces `header`, `.header-dropdown-container`, `#nav-menu` (≤1150px sheet), `.nav-user-dropdown`, `.custom-color-popover` and `.chat-dialog` each set `backdrop-filter` and `-webkit-backdrop-filter` to `var(--glass-filter)`, and put `var(--glass-rim)` first in `box-shadow` | Test |
| R4 | The header's fill is `var(--glass-sheen), var(--glass-fill)` at rest and `var(--glass-sheen), var(--glass-dense)` when `.scrolled`, in both themes. `.header-dropdown-container`, the `#nav-menu` sheet, `.custom-color-popover` and `.nav-user-dropdown` take `var(--glass-dense)`. No `rgba(15, 23, 42, …)` literal remains in those rules, only in the token declarations | Test |
| R5 | The modal sheets `.auth-modal-content`, `.confirm-modal-panel` and `.pdf-modal-panel` carry `var(--glass-sheen)` in `background` and `var(--glass-rim)` in `box-shadow`. The overlays `.confirm-modal`, `.pdf-modal` and `.auth-modal-overlay` declare `-webkit-backdrop-filter` | Test |
| R6 | The content cards `.item`, `.stat-card` and `.skill-group` include `var(--glass-rim)` in their resting and hover `box-shadow`. `.item` and `.glass-light` paint `var(--glass-sheen), var(--card-bg)`. *(2026-10-03: this pinned `--glass-light-bg`, which kept passing after `.glass-light` stopped painting it. The stat and skill hovers now set only `background-color`, a `color-mix()` over `var(--card-bg)`, and `--glass-light-bg`, `--glass-light-blur` and `--glass-dark-blur` are declared nowhere.)* | Test |
| R7 | The controls `.header-icon-btn`, `.home-btn`, `.btn` and the desktop `#nav-menu a` ease `transform` on `--ease-press`, and `.header-icon-btn:active` and `.home-btn:active` press with `scale()` below 1 | Test |
| R8 | One `@media` block covering `prefers-reduced-transparency: reduce` and `prefers-contrast: more` sets `--glass-filter: none` and `--surface`, `--glass-fill` and `--glass-dense` to `var(--glass-solid)` on `:root, body.dark-theme`, and makes `.home-hero` opaque | Test |
| R9 | The `prefers-reduced-motion: reduce` block gives `transform: none` to the hover and active states of the R6 cards and the R7 controls | Test |
| R10 | `@supports not (backdrop-filter …)` answers through token overrides. The per-surface `header` / `.mobile-bottom-nav` hex fallbacks are gone | Test |
| R11 | No contrast regression. Measured per pixel in both themes at 1440×900 and 390×844, before and after on the same harness, over the nav labels at rest and at eight scroll positions, the active nav pill, the logo, the dropdown, nav-sheet and auth labels, the stat and skill labels, and the résumé text. Two metrics are used. The **glyph-mask worst** scores only the pixels the ink covers, by diffing the render with and without type; it must stay within 2% of baseline everywhere. The **line-box worst**, the `docs/FRONTEND.md#the-hero-glass-frame` method, must stay within 2% except where a line box reaches into the glass edge, and any such row is recorded with its cause. Every figure under either metric clears 4.5:1 | Measurement table in the delivery summary and in `docs/DESIGN.md` |
| R12 | The CSS bundle stays within `BUDGETS_KIB.css` (324 at the time; 326 since, per `scripts/build.mjs`) | `npm test` (`scripts/tests/build.test.js`) |
| R13 | Lint, docs and CSP gates stay green | `npm run lint`, `python3 scripts/check_docs.py`, `python3 scripts/check_csp_hashes.py` |
| R15 | *(2026-10-03 review.)* No content card, nor the pills inside one, sets `backdrop-filter`: `.item`, `#resume .item`, `.glass-light`, `.stat-card`, `.skill-group`, `.hobby-card`, `.app-tile`, `.contact-section`, `.act-card`, `.act-bar`, `.act-fam`, `.app-filter-chip`, `.exp-toggle-all`, `.act-session`, `.act-chain`, `.ai-container`, `.privacy-card`, `.admin-state-card`, `.admin-card` and `.admin-kpi`. The cards keep a stacking context through `isolation: isolate`. The admin page's 0.70 controls (`.admin-window`, `.admin-refresh`) and its floating `.admin-trend-tip` keep the blur | Test |
| R16 | *(2026-10-03 review.)* `--glass-rim` and `--glass-dark-rim` are lit `inset 0 1px 0` with an `inset 0 -1px 0` return. The dark theme's rim and glint are `var(--glass-dark-rim)` and `var(--glass-dark-sheen)`. `.glass-dark`, `.terminal-panel` and `.cmd-palette-box` set both tokens to those values in every theme, and the less-glass block sets `--glass-dark-sheen: none` | Test |
| R17 | *(2026-10-03 review.)* `.act-tab` (hovered or selected), `.app-tile-trait`, `.act-chain`, `.admin-kpi-icon`, `.admin-chip` and `.admin-badge` carry no `--glass-rim`. `.admin-refresh:hover` and `.privacy-back:hover` paint `var(--glass-sheen), var(--surface)` | Test |
| R14 | The docs match. `docs/DESIGN.md` describes the material and the three fallbacks. Part 1 of `frontend/styles/tokens.css` mirrors the new and changed tokens. The glass row in `docs/design-system.md` no longer claims seven literal `saturate(180%)` rules | `grep` for `--glass-rim` in all three, and `grep -c 'saturate(180%)'` on `docs/design-system.md` is 0 |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/styles.css`, `frontend/auth-modal.css`, plus the new test)
  - [ ] Backend API
  - [ ] Database Schema
  - [ ] CI/CD & Deploy

### The material

| Token | Light (`:root`) | Dark (`body.dark-theme`) | Role |
| :--- | :--- | :--- | :--- |
| `--glass-saturate` | `180%` | (inherits) | Vibrancy |
| `--glass-filter` | `blur(var(--blur-lg)) saturate(var(--glass-saturate))` | (inherits) | The one material filter |
| `--glass-fill` | `hsl(0, 0%, 100%, 0.65)` | `rgba(15, 23, 42, 0.72)` | Regular material: the header at rest |
| `--glass-dense` | `var(--surface)` (0.92) | `rgba(15, 23, 42, 0.92)` | Dense material: the menus, the sheets and the scrolled header |
| `--glass-solid` | `#fff` | `#0f172a` | The opaque stand-in for every fallback |
| `--glass-rim` | white inset at the top left, slate inset at the bottom right | white inset at the top left, faint white at the bottom right | Specular edge |
| `--glass-sheen` | `linear-gradient(white 0.6 → transparent var(--space-lg))` | the same at 0.1 | Specular glint along the top edge |

Every fill value is the one that surface already wore. The modal sheets keep
`--surface` / `--card-bg`. **Amended after the first measurement:** the
first draft used a 135° wash across the top-left 45% of each surface and
moved the dark fills onto `--surface`'s `hsl(210, 30%, 12%)`. Together they
cost the dark theme 10–22% under the logo, the menu titles and the active
pill. The glint and `--glass-dense` replaced both. Elevation is the existing `--elev-*` ramp. Motion is
`--ease-press` (a spring with overshoot) for controls and `--ease-enter`
(deceleration) for card lift.

## 2. API Contract & Schemas
None.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- No markup and no JS change. Every rule is CSS against selectors that already exist.
- The surfaces' fills, radii and borders keep their measured values except
  where R4 moves a literal onto a token of the same luminance (±0.005).
- The forced-colors behaviour is unchanged by construction: the rim is
  `box-shadow`, which forced colors drops, and every glass surface keeps its
  real `border`.

## 5. Security & Rate Limiting Review
- [x] No endpoint, secret or user-controlled output touched. `security-reviewer` is not triggered.
- [x] No inline script modified, so the CSP hashes are unchanged and `check_csp_hashes.py` must stay green.

## 6. Verification & Test Plan

| R-ID | Proven by |
| :--- | :--- |
| R1–R10, R15–R17 | `frontend/tests/liquid-glass.test.js` under `npm test` |
| R11 | Per-pixel measurement (Playwright + system Chromium, scratch script, both themes, before/after), with the table recorded in `docs/DESIGN.md` |
| R12 | `npm test` → `scripts/tests/build.test.js` budget assertion |
| R13 | `npm run lint`; `python3 scripts/check_docs.py`; `python3 scripts/check_csp_hashes.py` |
| R14 | `grep` checks listed in the table above |

```bash
npm run lint
npm test
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

## Delivery plan

Every step is the orchestrator's. Steps 1–4 all edit `frontend/styles.css`,
so they run in sequence rather than being split across implementers.

1. **Tokens.** In the `styles.css` DESIGN TOKENS region, add the material to
   `:root` and `body.dark-theme`, set `--glass-saturate` to 180%, and drop the
   contradicting var() fallbacks in `.glass-light` / `.glass-dark` (TOK-5).
   Closes R1 and R2.
2. **Functional layer.** In `styles.css`: the header and its dark and
   scrolled states, `.header-dropdown-container` (delete its dark override),
   the `#nav-menu` sheet (shrink its dark override), `.custom-color-popover`,
   `.chat-dialog`, `.ai-container` (filter token only), the confirm and PDF
   modal and panel, the FABs and
   `.mobile-bottom-nav`'s filter. In `auth-modal.css`: `.auth-modal-overlay`,
   `.auth-modal-content` and `.nav-user-dropdown`. Closes R3, R4 and R5.
3. **Content and controls.** `.item`, `.stat-card` and `.skill-group` rim and
   easing, plus the `.header-icon-btn`, `#nav-menu a`, `.home-btn`,
   `.home-social` and `.btn` easing and press states. Closes R6 and R7.
4. **Fallbacks.** The merged reduced-transparency / contrast block, the
   reduced-motion transform rule and the token-based `@supports` region.
   Closes R8, R9 and R10.
5. **Test.** `frontend/tests/liquid-glass.test.js`. Closes R1–R10.
6. **Measure.** Contrast before and after, iterating the rim and sheen alphas
   until R11 holds. Closes R11.
7. **Docs.** `docs/DESIGN.md`, `docs/design-system.md`, `docs/FRONTEND.md`
   (hero saturation and fallback notes) and Part 1 of `tokens.css`, then
   `check_docs.py --fix`. Closes R14.
8. **Gates, then `verify`.** Closes R12 and R13.
