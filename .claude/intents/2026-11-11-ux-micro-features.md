# Intent: Four UX micro-features from the 2026-11-11 UI/UX audit

**Status:** Approved by the owner 2026-11-11 ("proceed"), assumptions A1-A4 accepted as written
**Spec:** `.claude/specs/2026-11-11-ux-micro-features.md`

## Goal

Four small, independent improvements from the 2026-11-11 audit, chosen by the owner:
**#5** single-key shortcuts that a visitor can turn off (fixes a WCAG 2.1.4 Level A failure);
**#1** backdrop dismissal that never throws away a half-typed form or a text selection;
**#4** a visible "more tabs this way" cue on the admin and Hunter tab strips, whose
scrollbars are hidden; and **#2** a résumé quick-action menu in the home hero (view,
download, copy email), so a recruiter gets what they came for in one tap from first
paint.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter: #5 (accessibility), #1 (modal behaviour), #2 (hero CTA)
  - [x] 2. Portfolio as a Work Sample: #1 consolidates four copies of one handler into `modal.js`
  - [x] 3. Owner: #4 (admin and Hunter tab strips)
- **Problem Statement**:
  - **#5:** Keys `1`-`8` and `?` fire with no modifier key and cannot be turned off
    (`navigation.js:~642`, `:~688`). Someone using speech input who says "two" changes
    section. This fails WCAG 2.1.4 Character Key Shortcuts.
  - **#1:** Four modals close when the backdrop is clicked: résumé PDF, confirm,
    auth and the keyboard overlay. Each runs its own `click` handler that checks
    `event.target === modal`. Two problems follow:
    - A press that starts inside the panel and ends on the backdrop (selecting
      text, dragging a slider) fires `click` on the backdrop, so the modal closes.
    - In the auth modal, that one stray click discards whatever the visitor has
      typed.
  - **#4:** `.admin-tabs` (`admin.css:205`, restyled in `hunter.css` as
    `.hunter-shell .admin-tabs`) sets `scrollbar-width: none`. At narrow widths
    the tabs that do not fit are invisible, with nothing to say they exist.
  - **#2:** Getting the résumé from the hero takes navigating to the Résumé
    section and finding the button. Copying the email means going to Contact. The
    hero's two buttons both lead *into* the site; neither leads to the document a
    recruiter came for.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks (React, Vue, etc.) or component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted.
    No polyfill is vendored for this work: neither `@oddbird/popover-polyfill` nor `css-anchor-positioning`.
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings. (Not touched.)
  - `.claude/rules/design-system.md`:
    - Liquid Glass tiers;
    - `--min-touch-target`;
    - focus ring `3px solid var(--focus-ring)` that survives `forced-colors`;
    - `body.dark-theme` parity;
    - the global reduced-motion rule.
- **Explicit Non-Goals**:
  - Migrating the SPA's `div[role=dialog]` modals to native `<dialog>` + `closedby`. That is a separate, larger change to the `modal.js` stack (ADR-001 tier, `2026-11-06-dialog-stack`).
  - Remapping shortcuts to Alt or another modifier. Alt+digit switches tabs in Firefox on Linux, and on macOS Alt changes `event.key`. An off switch alone meets 2.1.4.
  - Scroll hints on the skills carousel or the Hunter kanban. Neither scrolls: the carousel is a stacked crossfade, and the kanban is an `auto-fill` grid that wraps.
  - Scroll hints on tables, code blocks or chat output. Those need *shadows* (content must stay legible to the edge), which is a different change.
  - Any backend, API, schema, CSP or analytics change.
  - A LinkedIn entry in the résumé menu. LinkedIn is already in the hero's `.home-socials` row.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (which builds `dist/` and enforces the size budget)
- [ ] **Backend**: none
- [ ] **Database**: none
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` (index.html markup is touched, inline scripts are not) && `python3 scripts/check_docs.py --fix --show-tokens` && `python3 scripts/check_ui_standards.py`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**:
  - Adds one new ES module (about 3 KB source) and roughly 120 lines of CSS. `build.test.js` enforces the budget.
  - The tab-strip fade is a `mask` driven by a scroll timeline, so scrolling needs no JS.
  - The `IntersectionObserver` fallback runs only where `animation-timeline: scroll()` is unsupported.
- **Reduced motion:** the global reduced-motion rule forces `animation-duration` to near zero with `!important`. That could flatten a scroll-driven fade into one fixed state. The spec makes this a requirement (R11), checked live.
- **Hidden-scrollbar contrast:** with the scrollbar hidden, the guide asks for a 3:1 cue. A content fade is the cue itself: the cut-off tab label fades out instead of being sharply clipped. R11 is also checked live at 375px.
- **API Cost / Rate Limits**: none, no network calls added.
- **Security / Authentication**:
  - The auth modal's *dismissal* changes. Its auth flows, tokens and endpoints do not.
  - "Copy email" reads the address from the existing `mailto:` link, so no new exposure.
  - No `innerHTML` with user data, and no CSP change.
  - `security-reviewer` is therefore **not** required by `AGENTS.md` §2. The verifier confirms that `check_csp_hashes.py` passes and that the CSP `<meta>` is unchanged.

## Scope

**In:**
- `frontend/js/modal.js`, `resume-pdf.js`, `confirm-dialog.js`, `auth-ui.js`, `navigation.js`, `terminal/registry.js`, `main.js`, `admin-ui.js`, `admin.js`, `hunter/hunter.js`;
- a new `frontend/js/home-resume-menu.js`;
- `frontend/index.html` (markup only), `styles.css`, `admin.css`, `hunter.css`;
- new and extended tests under `frontend/tests/`;
- `docs/JAVASCRIPT.md`, `docs/DESIGN.md` (Tier C list) and `.claude/rules/design-system.md` (Tier C list).

**Out:** everything in Non-Goals.

## Decisions

| # | Decision | Rejected alternative | Why |
| :--- | :--- | :--- | :--- |
| D1 | One `bindBackdropDismiss()` in `modal.js` that dismisses only when **both** `pointerdown` and `click` land on the backdrop | Keep four `click` handlers | The drag-out bug lives in all four copies; one helper fixes it once (work-sample priority) |
| D2 | The auth modal ignores a backdrop click while any of its fields differs from its default value. Escape and the close button still close it | `closedby="none"`-style: never light-dismiss the auth modal | Most opens are "peek and leave", which should stay one tap. The guide's concern is unsaved input, and that is exactly what the dirty check catches |
| D3 | #5 is an **on/off** preference, default **on** | Default off; or an Alt-modifier mode | Default on keeps today's behaviour for keyboard users, and the off switch satisfies 2.1.4. Alt conflicts with browser and OS shortcuts (see Non-Goals) |
| D4 | When shortcuts are off, the overlay is reachable through a `shortcuts` command in the Ctrl/⌘+K palette | A new visible footer link | Ctrl+K uses a modifier, so it is compliant. The palette already lists every registry command, so this adds no new chrome |
| D5 | #2 uses the **disclosure** pattern: a button with `aria-expanded` and a `hidden` panel, closed through `closeAllDropdowns()` | Native `popover` + anchor positioning | Popover is only Baseline *newly* available and anchor positioning is limited, so the guide requires a polyfill, which ADR-016 rules out. The SPA's header dropdowns and `.hunter-select-wrap` already use this idiom |
| D6 | #4 is a **fade**, not a shadow, on `.admin-tabs` only | Shadows; or showing the scrollbar | The guide says to use a fade for "a row of items (tabs, chips, carousels)" over translucent glass |

## Assumptions

The owner said "continue" rather than answering these, so each is the recommended default and can be overridden before "Proceed":

- **A1:** #1 is re-scoped from "add light-dismiss" to the hardening in D1 and D2, because light-dismiss already exists in all four modals. The Phase 1 audit missed this.
- **A2:** #4 was re-targeted from the carousel and kanban, which do not scroll, to the admin and Hunter tab strips. **Dropped 2026-11-11 by the owner:** the live pass showed `#admin-tabs` never overflows either (its tabs shrink, with `min-width: 0` and no label clipped), so no scroller in the app needs the hint. The step-2 code was reverted.
- **A3:** #5 defaults to on (D3).
- **A4 (superseded 2026-11-11 by the owner after the live pass):** the first build, a disclosure with View, Download and Copy email added a second row to the hero, which grew 56px and scrolled at 768×900. Owner's direction: remove "See my experience"; keep a Résumé pill with a down arrow inside it that downloads the PDF, and a → link next to it to `#resume`. The menu, View résumé and Copy email are dropped. D5 no longer applies.
