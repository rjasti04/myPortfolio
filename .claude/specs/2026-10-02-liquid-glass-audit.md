# Technical Specification: Liquid Glass Consistency Audit

> **Superseded on 2026-12-29** by `2026-12-29-instrument-look.md` (ADR-040): the token names stay, the translucency goes. Kept for its reasoning.

**Related Intent**: [`.claude/intents/2026-10-02-liquid-glass-audit.md`](../intents/2026-10-02-liquid-glass-audit.md)
**Target Audience**: Visitor / Recruiter, Work Sample, Owner

---

## Requirements & Acceptance Criteria

"Test" means an assertion in `frontend/tests/liquid-glass.test.js`. The test
parses `styles.css`, `auth-modal.css` and `admin.css` rule by rule, as the cascade
reads them. A selector "names" a value when the last rule naming that selector
exactly, in that at-rule context, sets it. The existing R1–R10 tests of
`2026-10-02-liquid-glass` keep passing. Where this spec retires a token they pin,
the assertion is moved to the token's absence, as A8 says.

| ID | Requirement | Check |
| :--- | :--- | :--- |
| A1 | Inside the `prefers-reduced-transparency` / `prefers-contrast: more` block, `:root, body.dark-theme` set `--glass-dark-bg` to `#0f172a`, never `var(--glass-solid)`, and set `--glass-sheen-dark` to `none` | Test |
| A2 | `:root` declares `--glass-rim-dark` and `--glass-sheen-dark`, and `body.dark-theme` sets `--glass-rim: var(--glass-rim-dark)` and `--glass-sheen: var(--glass-sheen-dark)`. `.glass-dark` and `.cmd-palette-box` take `var(--glass-sheen-dark), var(--glass-dark-bg)` and a `box-shadow` that opens with `var(--glass-rim-dark)`. `.terminal-chip` and `.terminal-chip:hover` open theirs with `var(--glass-rim-dark)`. None of these names `--glass-rim` or `--glass-sheen`. No theme-following ink on these surfaces either: `.terminal-chip:hover` and `.terminal-tags span:hover` set `color: var(--terminal-green)`, never `--accent-text`. The light theme's accent text is a dark amber, and on a hovered chip it measured 1.42:1 | Test |
| A3 | A hover never drops a resting dense fill. `.stat-card:hover` and `.skill-group:hover` set `background: var(--glass-sheen), linear-gradient(var(--sheen-wash) 0 0), var(--card-bg)`. Their `body.dark-theme` hover keeps the resting `var(--glass-sheen), var(--card-bg)`: any wash over the dark slate costs the amber skill label (measured 4.26:1 with 10% white). `.admin-refresh:hover`'s background ends in `var(--surface-soft)` | Test |
| A4 | No glass on glass. `.act-fam`, `.act-session` and `.act-chain` name no `backdrop-filter` or `-webkit-backdrop-filter`. `.app-filter-chip`, `.exp-toggle-all`, `.admin-window`, `.admin-refresh` and `.ai-jump-btn` name both as `var(--glass-filter)` | Test |
| A5 | No glint under a single-line label. None of `.act-fam`, `.app-filter-chip`, `.exp-toggle-all`, `.app-tile-trait`, `.act-session`, `.act-chain`, `.admin-window`, `.admin-refresh`, `.admin-chip`, `.admin-badge`, `.ai-jump-btn` or `.admin-trend-tip` names `--glass-sheen` in `background` | Test |
| A6 | The pill recipe. The pills `.act-fam`, `.app-filter-chip`, `.exp-toggle-all`, `.app-tile-trait`, `.act-session`, `.act-chain`, `.admin-chip` (fill `var(--wash-raise)`), and `.admin-window` and `.admin-refresh` (fill `var(--surface-soft)`), each name: that fill, `border: 1px solid var(--border)`, `border-radius: var(--radius-full)`, and a `box-shadow` opening with `var(--glass-rim)`. `.admin-btn`, `.admin-field`, `.admin-search-input` and `.admin-badge` name `--radius-full` and open `box-shadow` with the rim. `#nav-menu a` names `border-radius: var(--radius-full)` | Test |
| A7 | Floating surfaces wear the material. `.toast` names `background: var(--glass-sheen), var(--surface)`, both filters as `var(--glass-filter)`, `box-shadow: var(--glass-rim), var(--elev-3)` and `border-radius: var(--radius-md)`. `.ptr-spinner` names `background: var(--glass-sheen), var(--card-bg)`, both filters, and `box-shadow: var(--glass-rim), var(--elev-2)` | Test |
| A8 | `.glass-light` names `border: 1px solid var(--border)`. `--glass-light-bg`, `--glass-light-border`, `--glass-light-blur` and `--glass-dark-blur` are declared nowhere in `styles.css` | Test |
| A9 | Every filled control state opens its `box-shadow` with `var(--glass-rim)`: `#nav-menu a.active` (top level and in the `width <=1150px` sheet), `#nav-menu a:not(.active):hover`, `.header-icon-btn:hover`, `.nav-user-profile:hover`, `.dropdown-panel-close` (the shared close-disc rule), `.admin-tab:hover`, `.app-tile-cta` and `.act-refresh`. `#nav-menu a:not(.active):hover` names `background: var(--wash-raise)`, and no `body.dark-theme #nav-menu a:not(.active):hover` rule exists. `.act-tab[aria-selected="true"]`, which has no fill, names no `box-shadow` | Test |
| A10 | Token hygiene. `.custom-color-popover` names `border-radius: var(--radius-lg)`, and `.terminal-tags span` names `var(--radius-full)`. `auth-modal.css` has no `var(--name, fallback)` outside comments, except `--header-action-size`: that one is declared only under a media query, so its fallback is live | Test |
| A11 | Reduced motion. The `:where()` rule in the `prefers-reduced-motion: reduce` block covers `.item`, `.stat-card`, `.skill-group`, `.hobby-card`, `.app-tile`, `.header-icon-btn`, `#nav-menu a`, `.home-btn`, `.home-social`, `.btn`, `.chat-toggle-btn`, `.scroll-to-top`, `.terminal-chip`, `.contact-prompt`, `.theme-save-confirm` and `.theme-save-cancel`. A rule in that block flattens `i`, `.hobby-watermark`, `.hobby-glyph`, `.nav-icon` and `.nav-arrow` under hovered `.hobby-card`, `.app-tile`, `.btn`, `.contact-submit-btn` and `#nav-menu a:not(.active)` with `transform: none !important`. The active row is left out because its arrow has a resting `translateX(2px)`. No other rule in a reduced-motion block names `.home-btn:hover` | Test |
| A12 | Redundancy gone. No rule groups `.item, .skill-group, .act-card, .act-bar`. `#resume .item` names no `background` or `backdrop-filter`. `.terminal-panel` names no `background`, `border`, `border-radius`, `box-shadow` or `backdrop-filter` (CRD-2). Exactly one top-level `.ai-jump-btn:hover` rule exists | Test |
| A13 | No contrast regression, measured per pixel (intent Decision 10) in both themes, at rest and under reduced transparency. The labels covered: terminal title, terminal chip at rest and on hover, palette input and rows, stat and skill labels on hover, toast text, nav label on hover, the activity session label and family chip, and the admin window button. Every glyph-mask figure clears 4.5:1, and none falls more than 2% below its baseline. The toast is the exception: its fill moves deliberately, and it must clear 7:1. The A1 rows must rise from 1.33 / 1.45 to at least 4.5 | Measurement table in the delivery summary and in `docs/DESIGN.md` |
| A14 | The CSS bundle stays within `BUDGETS_KIB.css` (326) without raising it, and is smaller than the 325.1 KiB it started at | `npm test` (`scripts/tests/build.test.js`) and the build's printed figure |
| A15 | Lint, docs and CSP gates are green | `npm run lint`, `python3 scripts/check_docs.py`, `python3 scripts/check_csp_hashes.py` |
| A16 | The docs match. `docs/DESIGN.md#liquid-glass` states the always-dark tokens, the pill and ghost rules, no glass on glass, and the A13 table. Part 1 of `frontend/styles/tokens.css` has `--glass-rim-dark` and `--glass-sheen-dark` and none of the four retired tokens. `docs/design-system.md` marks CRD-2 done and stops listing the retired tokens | `grep -c -- '--glass-rim-dark' docs/DESIGN.md frontend/styles/tokens.css` (each ≥ 1); `grep -c -- '--glass-light-bg\|--glass-light-blur\|--glass-dark-blur\|--glass-light-border' frontend/styles/tokens.css docs/DESIGN.md` (each 0) |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/styles.css`, `frontend/auth-modal.css`, `frontend/admin.css`, and the test)
  - [ ] Backend API
  - [ ] Database Schema
  - [ ] CI/CD & Deploy

### Token changes

| Token | Light (`:root`) | Dark (`body.dark-theme`) | Note |
| :--- | :--- | :--- | :--- |
| `--glass-rim-dark` | `inset 1px 1px 0 hsl(0, 0%, 100%, 0.16), inset -1px -1px 0 hsl(0, 0%, 100%, 0.05)` | (inherits) | The dark rim, moved from `body.dark-theme` |
| `--glass-sheen-dark` | `linear-gradient(hsl(0, 0%, 100%, 0.1), transparent var(--space-lg))` | (inherits) | The dark glint, moved likewise |
| `--glass-rim` | unchanged | `var(--glass-rim-dark)` | Alias, same value as before |
| `--glass-sheen` | unchanged | `var(--glass-sheen-dark)` | Alias, same value as before |
| `--glass-light-bg`, `--glass-light-border`, `--glass-light-blur`, `--glass-dark-blur` | removed | removed | No consumer (intent Decisions 7 and 8) |

The reduced-transparency block uses the aliases, so its `--glass-sheen: none` on
`body.dark-theme` still wins over the alias: the block comes later in the file
and has the same specificity.

## 2. API Contract & Schemas
None.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- No markup, JS or inline-script change. Every rule targets selectors that exist.
- `linear-gradient(<color> 0 0)` is the CSS Images 4 two-position stop. It needs
  Chromium 71, Safari 12.1 and Firefox 64, all older than `backdrop-filter`
  without a prefix.
- The forced-colors behaviour is unchanged by construction: the rim is
  `box-shadow`, which forced colours drop, and every surface keeps its `border`.

## 5. Security & Rate Limiting Review
- [x] No endpoint, secret, CSP or user-controlled output is touched, so `security-reviewer` is not triggered.
- [x] No inline script is modified, so `check_csp_hashes.py` must stay green.

## 6. Verification & Test Plan

| R-ID | Proven by |
| :--- | :--- |
| A1–A12 | `frontend/tests/liquid-glass.test.js` under `npm test` |
| A13 | Scratch Playwright harness: before (`baseline-final.json`) and after, with the table recorded in `docs/DESIGN.md` |
| A14 | `npm test` → `scripts/tests/build.test.js`, and the `CSS … KiB` line `npm run build` prints |
| A15 | `npm run lint`; `python3 scripts/check_docs.py`; `python3 scripts/check_csp_hashes.py` |
| A16 | The `grep` checks in the table |

```bash
npm run lint
npm test
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

## Delivery plan

Every step is the orchestrator's. Steps 1–4 share `styles.css`, so they run in
sequence rather than across parallel implementers.

1. **Tokens and fallbacks** (`styles.css` DESIGN TOKENS, the reduced-transparency
   block and `@supports`): add the `-dark` tokens and alias them, retire the four
   dead tokens, and set `--glass-dark-bg: #0f172a` and `--glass-sheen-dark: none`
   in the block. Closes A1, A2 (tokens) and A8 (tokens).
2. **Surfaces** (`styles.css`): always-dark surfaces onto the `-dark` tokens and
   `.terminal-panel` deduplicated; `.glass-light` edge; stat and skill hover
   layering and the merged dark rules; the pill filter and glint changes; toast
   and pull-to-refresh disc; the filled-state rims; nav hover; radii; redundancy.
   Closes A2–A9, A10 (popover) and A12.
3. **`auth-modal.css` and `admin.css`**: the avatar hover rim, the dropped
   fallbacks, the admin capsules' glint, `.admin-refresh:hover` layering,
   `.admin-tab:hover`'s rim, and the search field's rim. Closes A3–A6, A9 and A10.
4. **Reduced motion** (`styles.css`): extend the `:where()` list, add the
   descendant rule, and delete the duplicate block. Closes A11.
5. **Test** (`frontend/tests/liquid-glass.test.js`). Closes A1–A12.
6. **Measure** with the harness, after the change. Closes A13.
7. **Docs**: `docs/DESIGN.md`, `docs/design-system.md` and `frontend/styles/tokens.css`,
   then `check_docs.py --fix --show-tokens`. Closes A16.
8. **Gates, then `verify`.** Closes A14 and A15.
