# Technical Specification: Four UX micro-features (#5, #1, #4, #2)

**Related Intent**: `.claude/intents/2026-11-11-ux-micro-features.md`
**Target Audience**: Visitor / Recruiter (#5, #1, #2); Work Sample (#1); Owner (#4)
**Status:** Approved by the owner 2026-11-11 ("proceed"), assumptions A1-A4 accepted as written

---

## Requirements & Acceptance Criteria

| ID | Observable outcome | Deterministic check |
| :--- | :--- | :--- |
| **R1** | **#5 Preference.** A switch in `#keyboard-overlay` (`role="switch"`, `aria-checked`, visible label "Single-key shortcuts") toggles the preference. <br>• The value is stored under `localStorage["rj-shortcut-keys"]` (`"on"`/`"off"`, default `"on"`). <br>• The value survives a reload. <br>• Every storage access is wrapped in `try/catch`, so blocked storage leaves the switch working for the current page. | New `frontend/tests/shortcut-prefs.test.js` (jsdom): click the switch, then assert `aria-checked` and the storage value. A throwing `localStorage` getter does not throw from init. |
| **R2** | **#5 Off means off.** With the preference `"off"`: <br>• `keydown` `"2"` does not change section; <br>• `keydown` `"?"` does not open the overlay; <br>• the `.nav-shortcut` `<kbd>` hints are hidden. <br>With `"on"`, all three behave as today. | `shortcut-prefs.test.js`, both states. |
| **R3** | **#5 Way back in.** A `shortcuts` command in `terminal/registry.js` opens `#keyboard-overlay` through the same open path `?` uses (it registers on the layer stack, and focus goes to the close button). *Amended 2026-11-11:* the live pass found focus fell through to `<body>` on both paths, a pre-existing bug, because `visibility` is discrete and the overlay's timed transition kept it `hidden` while `closeBtn.focus()` ran. `.keyboard-overlay.active` now transitions `visibility 0s` on the way in, as `.header-dropdown-menu` already does. The Ctrl/⌘+K palette lists it. | `shortcut-prefs.test.js`: invoke the command's handler and assert the overlay is `.active` and `aria-hidden="false"`. Existing `palette-search.test.js` and `terminal.test.js` pass. |
| **R4** | **#1 One helper.** `modal.js` exports `bindBackdropDismiss(backdrop, onDismiss, { shouldDismiss } = {})`. It calls `onDismiss` only when the `pointerdown` **and** the following `click` both have `event.target === backdrop`, and `shouldDismiss?.() !== false`. It returns an unbind function. | New tests in `frontend/tests/dialog-stack.test.js`, one per case: <br>• down and click on the backdrop → dismiss; <br>• down on the panel, click on the backdrop → no dismiss; <br>• down on the backdrop, click on the panel → no dismiss; <br>• `shouldDismiss` returns `false` → no dismiss; <br>• after unbind → no dismiss. |
| **R5** | **#1 Adopted everywhere.** `resume-pdf.js`, `confirm-dialog.js`, `auth-ui.js` and the keyboard overlay in `navigation.js` use `bindBackdropDismiss`. The auth modal's delegated close-button handling is kept. | `grep -n "event.target === modal\|e.target === modal\|e.target === overlay\|event.target === dialog" frontend/js/{resume-pdf,confirm-dialog,auth-ui,navigation}.js` returns nothing. Existing `resume-pdf.test.js`, `dialog-stack.test.js` and `auth-*.test.js` pass. |
| **R6** | **#1 Dirty auth form survives a stray click.** In `#auth-modal`, a backdrop click does not close the modal while any visible `input` or `textarea` has `value !== defaultValue` (for checkboxes, `checked !== defaultChecked`). Escape and the close button still close it. With nothing typed, a backdrop click closes it as today. | A test in an `auth-*.test.js` file or `dialog-stack.test.js`, covering the four cases (clean/backdrop, dirty/backdrop, dirty/Escape, dirty/close button). |
| **R7** | **#2 Markup (amended 2026-11-11, owner's direction after the live pass).** `.home-actions` holds exactly: <br>• "About me", unchanged; <br>• a **Résumé pill** `#home-resume-download`: an `<a>` with class `home-btn home-btn--outline`, `href` = the résumé PDF and `download`. It shows the text "Résumé" and an `aria-hidden` down-arrow icon *inside* the pill, and its accessible name contains the visible "Résumé" (WCAG 2.5.3), e.g. `aria-label="Download Résumé (PDF)"`; <br>• right after it, a **→ link** `#home-resume-section`: an `<a href="#resume" data-target="resume">`, a 44px circle with an `aria-hidden` right-arrow icon, `aria-label` and `title` "Go to the résumé section". <br>"See my experience" is removed. There is no inline script, no `on*` attribute, and the CSP `<meta>` is unchanged. | `frontend/tests/home-resume-actions.test.js` (new) reads the real `index.html` and asserts: the three children; the IDs, `href`, `download`, ARIA and icons; and that the old "See my experience" link is gone. `python3 scripts/check_csp_hashes.py` exits 0, and line 7 of `index.html` is unchanged. |
| **R8** | **#2 Behaviour.** <br>• Activating the Résumé pill downloads the PDF and shows the existing download toast. Reuse the handler `resume-pdf.js` already binds to `#resume-pdf-download`; do not copy it. <br>• Activating → routes to `#resume` through the SPA's existing `nav-cta` / `data-target` routing, the same path the old "See my experience" link used. <br>• The disclosure menu is removed entirely: `home-resume-menu.js`, its test, its `main.js` boot, the `closeAllDropdowns()` hook, its CSS and its Tier C entries are deleted. `openResumePreview` is reverted if nothing else uses it. | `home-resume-actions.test.js`: a click on the pill triggers the download toast path; the → link carries `data-target="resume"`. `grep -rn "home-resume-menu\|closeHomeResumeMenu\|openResumePreview" frontend/` returns nothing, unless `openResumePreview` is still used. |
| **R9** | **#2 Styling.** <br>• The pill reuses `.home-btn--outline`. The icon sits inline with a token gap, and the pill keeps the 168px matched-width rule where the row allows it. <br>• The → circle reuses existing 44px circle styling (`.home-social` or equivalent tokens), with focus ring `3px solid var(--focus-ring)` and a forced-colors fallback, in both themes. <br>• The row stays on **one line at ≥375px**, and the hero is **no taller** than it was before this change at 375×812 and 768×900. <br>• No new glass surface. | Live check (orchestrator): `.home-actions` height is 44px at 375, 768 and 1280; `scrollHeight <= innerHeight` at 768×900 and 375×812; no horizontal scroll at 320–1280; light and dark. `liquid-glass.test.js` and `check_ui_standards.py` pass. |
| **R10** | **#4: dropped 2026-11-11 by the owner after the live pass.** `#admin-tabs` never overflows: its tabs have `min-width: 0` and shrink to fit (57px each at 320px, 68px at 375px, no label clipped). So the fade never engaged. Hunter's strip is a vertical sidebar. Step 2's code was reverted. | `grep -rn "observeScrollEdges\|--fade-start\|more-start" frontend/` returns nothing; `frontend/tests/scroll-edges.test.js` does not exist; `git diff HEAD -- frontend/admin.css frontend/js/admin-ui.js frontend/js/admin.js frontend/js/hunter/hunter.js` is empty. |
| **R11** | *(Dropped together with R10.)* | none |
| **R12** | **Nothing regresses.** <br>• The existing suites pass. <br>• `openModal`/`closeModal`, the digit shortcuts with the preference on, `?`, and Ctrl+K behave as before. <br>• No horizontal page scroll and CLS 0 at 375, 768 and 1280px, light and dark (live). | `npm test`; the Playwright pass the orchestrator runs. |
| **R13** | **Docs match the code.** <br>• `docs/JAVASCRIPT.md` describes `bindBackdropDismiss`, `observeScrollEdges` and the shortcut preference. <br>• The design-system docs name the real pill radius token (`--radius-full`, not the non-existent `--radius-pill`). | `python3 scripts/check_docs.py` exits 0 after `--fix`; the verifier reads the entries. |
| **R14** | **Gates are green.** | `npm run lint`; `npm test`; `python3 scripts/check_ui_standards.py`; `python3 scripts/check_csp_hashes.py`; `python3 scripts/check_docs.py --fix --show-tokens` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] **Frontend SPA:**
    - `js/modal.js`, `resume-pdf.js`, `confirm-dialog.js`, `auth-ui.js`, `navigation.js`, `terminal/registry.js`, `main.js`;
    - new `js/home-resume-menu.js`;
    - `index.html` (markup), `styles.css`.
  - [x] **App pages:** `js/admin-ui.js`, `admin.js`, `hunter/hunter.js`, `admin.css`, `hunter.css` (only if its `.hunter-shell .admin-tabs` overrides clobber the mask).
  - [ ] Backend API: none
  - [ ] Database Schema: none
  - [ ] CI/CD & Deploy: none

### Fixed interfaces (parallel steps build against these)
```js
// modal.js
export function bindBackdropDismiss(backdrop, onDismiss, { shouldDismiss } = {}) { /* → () => void (unbind) */ }

// admin-ui.js
export function observeScrollEdges(scroller) { /* → () => void (disconnect); no-op disconnect when native */ }

// home-resume-menu.js: removed by the 2026-11-11 amendment to R7-R9 (pill + → link, no menu)

// navigation.js: shortcut preference
const SHORTCUT_KEYS_STORAGE = "rj-shortcut-keys"; // "on" | "off"
document.addEventListener("rj:open-shortcuts", openOverlay); // registry.js `shortcuts` dispatches this
```

## 2. API Contract & Schemas
None. No endpoint is added or changed.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- **Module Structure:** pure ES modules. `home-resume-menu.js` must not import `navigation.js` (that would create a cycle). Instead, `navigation.js` imports `closeHomeResumeMenu` and calls it inside `closeAllDropdowns()`.
- **State:** the shortcut preference lives in module scope in `navigation.js`, read once at init and on toggle. Hiding the `kbd` hints uses a `body.shortcut-keys-off` class plus CSS, not by deleting the nodes.
- **DOM Sanitization:** no `innerHTML`. Toast text is a fixed string, and the email is set only through `copyText()`.
- **Styling:**
  - Tokens only.
  - The `.home-resume` wrapper is `position: relative`, and the menu is absolutely positioned below the trigger with `inset-inline-start: 0` and `max-inline-size: calc(100vw - 2 * var(--space-lg))`.
  - Reuse `.home-btn--outline` for the trigger.
  - The switch in the overlay is a pill (`--radius-pill`, `--glass-rim`, and no `--glass-sheen`, per A5).
- **Modern-web guides applied:**
  - `light-dismiss-a-dialog` (R4–R6; the visible close button is kept);
  - `scrollability-affordance-hints` (R10–R11);
  - `viewport-aware-dropdowns` (D5: the reason for not using a native popover);
  - `accessibility` (R1–R3).

## 5. Security & Rate Limiting Review
- [x] Rate limits: n/a, no endpoints.
- [x] No secrets are logged or returned.
- [x] Inline script modifications: none. `index.html` markup changes only, and `check_csp_hashes.py` must still pass (R7).
- `security-reviewer` is not triggered (`AGENTS.md` §2): no change to auth, session tokens, rate limits, CSP, secrets, or rendering of user-controlled output.

## 6. Verification & Test Plan

| R-ID | Proven by |
| :--- | :--- |
| R1, R2, R3 | `frontend/tests/shortcut-prefs.test.js` (new) + `palette-search.test.js`, `terminal.test.js` |
| R4 | `frontend/tests/dialog-stack.test.js` (extended) |
| R5 | grep in R5 + `resume-pdf.test.js`, `dialog-stack.test.js`, `auth-*.test.js` |
| R6 | the new dirty-form test (auth or dialog-stack file) |
| R7 | `home-resume-actions.test.js` + `check_csp_hashes.py` + diff of line 7 |
| R8 | `home-resume-actions.test.js` + the removal grep |
| R9 | `liquid-glass.test.js` + `check_ui_standards.py` + live height and width check |
| R10 | the revert greps and the empty diff in R10 |
| R11 | dropped |
| R12 | full `npm test` + Playwright pass (375/768/1280 × light/dark) |
| R13 | `check_docs.py` + verifier reading |
| R14 | the five gate commands |

```bash
npm run lint
npm test
python3 scripts/check_ui_standards.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

## Delivery plan

| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `frontend-implementer` (A) | `js/modal.js`, `js/resume-pdf.js`, `js/confirm-dialog.js`, `js/auth-ui.js`, `tests/dialog-stack.test.js` (+ the auth test file used for R6) | R4, R5 (except navigation.js), R6 |
| 2 | `frontend-implementer` (B), **in parallel with 1** | `js/admin-ui.js`, `js/admin.js`, `js/hunter/hunter.js`, `admin.css`, `hunter.css` (only if needed), `tests/scroll-edges.test.js` | R10, R11 |
| 3 | `frontend-implementer` (A), **after 1** | `js/navigation.js` (preference, `rj:open-shortcuts`, overlay → `bindBackdropDismiss`, `closeAllDropdowns` → `closeHomeResumeMenu`), `js/terminal/registry.js`, `js/home-resume-menu.js` (new), `js/main.js`, `index.html`, `styles.css`, `tests/shortcut-prefs.test.js`, `tests/home-resume-menu.test.js`, `tests/markup-attributes.test.js`, `tests/liquid-glass.test.js` (if needed) | R1–R3, R5 (navigation.js), R7–R9 |
| 4 | `docs-implementer` + `readme-implementer` (parallel), after 1–3 | `docs/JAVASCRIPT.md`, `docs/DESIGN.md` (docs); `README.md`, only where it lists frontend modules or test suites (readme) | R13 |
| 5 | orchestrator | `.claude/rules/design-system.md` (Tier C list); run the gates; Playwright live pass (R9 to R12); `check_docs.py --fix --show-tokens` | R12–R14 |
| 6 | orchestrator → `verify` (`verifier`) | none (read-only); loop fix → re-verify until `Final status: PASS` | all |

Steps 1 and 2 have disjoint files, and the interfaces above are fixed. Step 3 depends on step 1's `bindBackdropDismiss` and shares no file with step 2.
