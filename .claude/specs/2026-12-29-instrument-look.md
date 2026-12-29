# Technical Specification: The Instrument look

**Date**: 2026-12-29
**Status**: Approved
**Related Intent**: `.claude/intents/2026-12-29-instrument-look.md`
**Target Audience**: Visitor / Recruiter, Work Sample

---

## Requirements & Acceptance Criteria

First pull request: colour, type and surfaces.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | The neutral greys, `#FF4F00` signal, solid surfaces, small radii and dot-grid ground of the mock-ups show on every section in both themes | Screenshots of all sections at 1440 and 390, light and dark, beside the mock-ups |
| R2 | The header is light in the light theme and dark grey in the dark one, and has the same corner radius as the cards at every width (owner's request, 2026-12-29) | Computed background of the header in both themes; `liquid-glass.test.js` for the radius |
| R3 | Geist is served from this origin, and the old face is not fetched by `index.html` or `privacy.html` | Requests made by the built page |
| R4 | No layout change: each element keeps its place, apart from text that is set wider or narrower | Section heights and element boxes against `main` |
| R5 | Accent, secondary and highlight text clear 4.5:1 on ground, card and soft surfaces in both themes, for the shipped palette, the three presets and 300 shuffled ones | Unit test on `getDerivedPalette` |
| R6 | The fill, and the ink on it, are the colours picked, except that a neutral secondary or highlight swaps lightness in the dark theme | Unit test |
| R7 | A palette saved before this change is derived again from its three colours, and is saved that way. The page's main script does it, so `/privacy` opened first keeps the old text shade until the next visit to the site | Unit test |
| R8 | The shipped palette is the same in the stylesheet, the customiser, `apps/portfolio` and `apps/admin` | Unit tests of the three |
| R9 | The traffic chart is a dark panel in both themes and its text is readable | Computed colours, contrast at least 4.5:1 |
| R10 | Body text, muted text and control borders keep AA in both themes; the high-contrast, reduced-transparency, forced-colours and print rules still work | Contrast test on the tokens; `liquid-glass.test.js` R8 and R10 |
| R11 | The inline scripts are untouched and no budget is raised | `npm run check:csp`; `git diff scripts/build.mjs` shows no higher ceiling |
| R12 | `apps/portfolio` matches the page | `test:dist` and `test:visual` |
| R13 | `docs/DESIGN.md`, `docs/design-system.md`, `docs/FRONTEND.md`, `docs/ARCHITECTURE.md` and the design-system rule describe the new look, and an ADR records it | `check_docs.py`, `check_agent_config.py`, review |

Second pull request: layout, from the mock-ups the owner approved. Wide means above 1100px for
Activity and above 1150px elsewhere; between a phone and that, R14, R17 to R19 and the order and
line length in R16 apply, and everything else keeps its place.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R14 | The four headline figures on Activity, and the six on About, are each one panel divided by single lines, at every column count | Screenshots at 1440, 820 and 390 |
| R15 | Wide, the App activity report packs into three columns: traffic over two with where-visitors-go and visitors-by-city below it, devices over event mix in the third. The columns end level, and AI usage shows its four figures in one row | Element boxes; screenshots with short, long and failed panels |
| R16 | Wide, Experience shows the company, roles, dates and place in a left column and the groups in a right one, with bullets no wider than `--measure`. At every width the company comes first, then the roles, then the dates and place | Element boxes; DOM order |
| R17 | About's introduction is no taller than it needs, so Technical skills starts on the first 1440x900 screen; the terminal fills its column and scrolls inside itself, and the page keeps its height however long the session | Position of the heading; heights of the terminal and the page after many commands |
| R18 | Wide, the unfiltered Apps shelf puts its first four tiles in one row and three in each row below; a filtered shelf keeps equal columns. The Open button is as wide as its label | Element boxes, unfiltered and filtered |
| R19 | Contact's two halves start level, and Name and Email share a row where the form is at least 400px wide inside | Element boxes |
| R20 | At 640px and below the chat button is 48px and sits in the bottom corner, clear of the page's last control; toasts and banners stand over it, and at the top while the chat is open, clear of its controls. At no width does it cover the page's last control | Element boxes at the page's end |
| R21 | Nothing scrolls sideways or overlaps from 320 to 1920px, and R5, R9, R10, R11, R12 and R13 still hold | Sweep of every section; the first pull request's gates |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA
  - [x] Docs & README
  - [x] Agent config (this pair and `.claude/rules/design-system.md`)
- **Components**: the token blocks of `frontend/styles.css`; `theme-palette.js` and
  `theme-bootstrap.js`; `fonts.css` and `vendor_fonts.py`; the traffic card in the Activity
  report; `apps/portfolio/src/lib/theme`; `apps/admin/src/styles/site-palette.ts`.

## 2. API Contract & Schemas
None. The site default palette keeps its shape (ADR-033).

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- **Tokens**: light ground `#dfe1e4`, card `#f2f3f4`, soft `#e6e8ea`, ink `#111214`, muted
  `#494c52`, line `#c0c4c9`; dark ground `#141517`, card `#1f2124`, soft `#2a2c30`, ink
  `#f1f2f3`, muted `#b0b4ba`, line `#383b40`. Radius 10px for panels and 6px for controls;
  pills become 8px; the header takes the panels' 10px; tracks and dots stay round.
- **Material**: `--glass-filter` is `none`, the fills are opaque, the glint is empty and the
  rim is one light line along the top.
- **Palette**: `version: 2`. `--bg-gradient` and `--skill-bg` leave it, because grounds are
  neutral now. Text is moved in lightness only, one step at a time, until it clears 4.5:1.
- **Accessibility**: WCAG 2.2 AA; focus rings use the accent text colour, as before.

## 5. Security & Rate Limiting Review
- [x] Inline scripts unchanged, so no CSP hash moves.
- [x] The palette allow-list and value filter only get narrower: two keys go, and so does
  `radial-gradient()`.
- [ ] `security-reviewer`: not needed; no auth, token, rate limit, CSP, secret or
  user-controlled output changes.

## 6. Verification Map
| Requirement | Test or gate |
| :--- | :--- |
| R1, R2, R4, R9 | Screenshot and box comparison on the built page; verifier |
| R3 | Build output and request log |
| R5, R6, R7 | `frontend/tests/theme-palette-contrast.test.js`; `apps/portfolio` palette test |
| R8 | the same, and `apps/admin/tests/unit/theme-domain.test.ts` |
| R10 | `theme-palette-contrast.test.js`, `liquid-glass.test.js` |
| R11 | `check:csp`, build |
| R12 | `apps/portfolio` `test:dist`, `test:visual` |
| R13 | `check_docs.py`, `check_agent_config.py` |
| R14 to R21 | Screenshot and box sweep on the built page; `frontend/tests/instrument-layout.test.js`; verifier |

## 7. Delivery Plan
1. Font: `scripts/vendor_fonts.py`, `frontend/fonts.css`, `frontend/fonts/`, preloads (R3).
2. Tokens and leftovers: `frontend/*.css` (R1, R2, R4, R9, R10).
3. Palette: `theme-palette.js`, `theme-bootstrap.js`, swatches in `index.html`, the two apps
   and their tests (R5 to R8).
4. Docs, rule and ADR (R13).
5. Gates, `performance-reviewer`, `verifier` until PASS (R11, R12), then the pull request.
6. Second pull request, after the first is merged: `admin.css` (R14, R15), `styles.css`, the
   markup of About and Experience with `scripts/generate_resume.py` (R14, R16 to R20),
   `apps/portfolio` (R12), docs, then the same gates and reviews.

## 8. Rollback
Revert the pull request. A palette saved as version 2 still paints in the old code, which
reads the same keys.
