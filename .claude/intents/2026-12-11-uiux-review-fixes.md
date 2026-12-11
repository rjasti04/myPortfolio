# Intent: UI/UX review fixes (2026-12-11 sweep)

**Date**: 2026-12-11
**Status**: Approved
**Companion spec**: `.claude/specs/2026-12-11-uiux-review-fixes.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [ ] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  A Playwright sweep (`scripts/ui-review.mjs`, every SPA section and standalone
  page at 375/768/1024/1440px, plus menus, modals, form errors and offline
  states) found layout, feedback and consistency defects. The worst four:
  - The floating chat button needs two clicks to open.
  - The widget's Send button is pushed out of the dialog at 375px.
  - Long unbroken text spills out of chat bubbles.
  - `/crypto` and `/json` scroll sideways at 1024px.

  The rest:
  - Status and "Updated" labels report success after a failure.
  - The sign-in modal shows the browser's raw "Failed to fetch".
  - Content is clipped or truncated on phones.
  - An unstyled link and an unstyled select.
  - Inputs with no focus ring, and small tap targets.
  - App colours below WCAG AA contrast.
  - A few literals that bypass the design tokens, and wording that differs
    between pages.

## 2. Goal
Every defect in the sweep's report is either fixed at its cause, or recorded as
deliberately unchanged with the reason. No change of layout intent, API, schema
or auth policy comes with it.

## 3. Scope
- **In scope**: the report's findings in `frontend/` - `js/main.js`, `js/chat.js`,
  `js/admin-overview.js`, `js/app-activity.js`, `js/auth.js`, `js/auth-ui.js`,
  `styles.css`, `app-chrome.css`, `cron.css`, `crypto.css`, `json.css`, `diff.css`,
  `index.html` (one heading's text), `arcade.html`, `ucl.html`, `worldcup.html` -
  their tests, and the docs the change makes wrong.
- **Explicit Non-Goals**:
  - The skills-carousel blank space on phones. `js/skills-carousel.js` sizes
    the track to the tallest slide so the autoplaying carousel never moves the
    page; following each slide's height would shift the layout on every tick.
  - Quant's sign-in copy ("the admin account"). It is accurate: Quant refuses
    superusers (`js/quant/main.js:412`), so it must not match admin/Hunter.
  - Transient overlap of the floating chat button while scrolling. Any fixed
    button covers what passes under it; the fix is that nothing stays covered
    at a page's end.
  - Dark-theme app colours (not measured), the predictors' third-party assets
    (ADR-016 exemption), any backend change.

## 4. Constraints
- **Standing decisions**:
  - ADR-001: vanilla ES modules only. The fixes stay in the existing modules
    and CSS.
  - ADR-016: no new asset origin. Nothing here loads anything.
  - `ucl.html`/`worldcup.html` keep their third-party fonts and icons; only
    their own header layout is touched.
  - CSP hashes: no inline `<script>` in `index.html` is edited.
- **Other constraints**: design-system rules (`.claude/rules/design-system.md`):
  tokens over literals, breakpoints from the 480/640/768/1024/1150/1280 set,
  narrower media queries after wider ones, 44px touch floor, focus ring that
  survives forced colours.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Replay the first chat-toggle click once `chat.js` has initialised, only if the module was not already up | Eager-load `chat.js` on page load | Keeps the lazy chunk (first-paint budget) |
| A failed `/chat/stream` request marks the status "Unavailable" until a request gets an answer | A periodic health ping | No extra requests; reflects what the visitor just saw |
| `createOverview().load()` returns true only when at least one panel loaded; KPI tiles say "Couldn't load" when the overview request failed | Hide the KPI row on failure | Keeps the layout stable; one fix serves the admin dashboard and App activity |
| One `errorMessageFor(err, fallback)` in `auth.js`, used by every auth-UI error line | Rewrite network errors inside `authenticatedFetch` | `chat.js` and others rely on fetch's own TypeError/AbortError; UI-only mapping changes no request behaviour |
| App-chrome header goes two-tier at <=1280px (was 960px) in `/crypto`, `/json`, `/diff` | Hide action labels only | Measured: crypto still overflows by ~90px at 961px with icon-only actions; 1280 is a design-system breakpoint |
| `/crypto` keeps one row above 1280px with icon-only Share/Clear and a wider bar | Two-tier at every width | Its six tabs and five actions need ~1,330px; icon-only actions keep the brand on one line |
| Reserve the chat button's footprint at the end of `main` at <=1150px | Hide the button while scrolling | CSS-only, and nothing stays covered |
| Darken the failing light-theme app tokens to the nearest AA value | Per-element overrides | One token per colour, consistent across each app |

## 6. Assumptions
Non-interactive run (Claude Code on the web). The owner said "go ahead fix them
all" after reading the findings table, which this intent follows. Where the
table proposed a fix that would cause a worse defect (carousel height) or was
wrong (Quant copy), the item is a non-goal above and is reported in the summary.
The predictors' header drops its wordmark at <=430px, where the hero heading
directly below already names the page.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test`
- [ ] **Backend API** (`server/`)
- [ ] **Database**
- [ ] **Hunter worker / extension**
- [ ] **CI/CD**
- [x] **Agent config** (`.claude/` intent and spec): `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: a few CSS rules and two small JS
  helpers; the chat chunk stays lazy. `npm test` enforces the size budget.
- **API Cost / Rate Limits**: none. No new requests; the replayed click sends nothing.
- **Security / Authentication**: auth UI error copy only; no change to tokens,
  refresh or who may do what. `security-reviewer` reviews the `auth.js`/`auth-ui.js` diff.
- **Data / Rollback**: none. CSS/JS only, reverted by a revert.
