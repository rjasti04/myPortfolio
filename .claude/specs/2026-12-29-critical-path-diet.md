# Technical Specification: Load account, chat and Activity code only when it is needed

**Date**: 2026-12-29
**Status**: Approved (3a in progress; amended 2026-12-29 while building, see R7 and section 4)
**Related Intent**: `.claude/intents/2026-12-29-critical-path-diet.md`
**Target Audience**: Visitor / Recruiter, Work Sample

---

## Requirements & Acceptance Criteria

### Pull request 3a: account code, DOMPurify and marked

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | A signed-out first load requests none of `auth-ui`, `auth-modal`, `auth.js`'s chunk, `purify` or `marked`, and the service worker's precache list names none of them | Build test over the precache list and the entry's static imports; browser request log |
| R2 | `CRITICAL_BUDGETS_KIB` is at most `{ js: 112, css: 219 }` and the build passes | `npm run build` |
| R3 | The account code loads at startup when either session key is stored, or the page was opened from a mailed link. Blocked storage counts as signed out and throws nothing | jsdom test per case |
| R4 | Pointer-enter or focus on Sign in starts the download and opens nothing | jsdom test |
| R5 | A click on Sign in, or `request-login-modal` from chat, opens the dialog once its code and stylesheet are ready. Several clicks while it loads open it once | jsdom test |
| R6 | The Sign in button shows a spinner and `aria-busy="true"` in the same task as the click, and loses both when the load ends either way. It is never disabled | jsdom test |
| R7 | A failed load leaves the button working: the next click tries again. A visitor who is waiting is told, and online the "new version" banner appears too. The dialog never opens without its stylesheet | jsdom test |
| R8 | A token in the query string (`reset_token`, `verify_token`, `magic_token`) is out of the address bar before `DOMContentLoaded` work starts, other parameters and the hash are kept, and `auth-ui.js` still receives it | jsdom test |
| R9 | A mailed link opens its own panel. A click on Sign in while it loads, or a retry after a failure, never replaces that panel with the login form | jsdom test |
| R10 | The loader's storage keys equal `AUTH_TOKEN_KEY` and `REFRESH_TOKEN_KEY` | Unit test |
| R11 | Chat starts only after both vendored scripts have loaded or failed. If either failed, replies render as escaped text and nothing throws | jsdom test; the existing `chat-render` tests |
| R12 | The header button and account menu have the same computed styles as before, signed out and signed in, in both themes, at 390, 820 and 1440 px, hover, focus and open states included | Browser comparison against `main` |
| R13 | `auth-loader.js` and `chat-libraries.js` are on the security-sensitive and approval-required lists | `tests/tooling/`; `check_agent_config.py` |

### Pull request 3b: Activity and chat styles

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R14 | `styles.css` holds no rule used only by the Activity section; `activity.css` does, linked `disabled`. The same for the chat window and AI page in `chat.css`. The chat launcher button stays in `styles.css` | Build test on the built files |
| R15 | Activity, the AI page and the chat window look the same as before, in both themes, at 390, 820 and 1440 px, with reduced motion, and with forced colors. On paper, one that was never opened is left out: it has no styles, and nothing in it but controls (*amended while building*) | `test:visual`; browser comparison against `main` |
| R16 | A direct visit to `#activity` or `#ai` never paints the section unstyled, and shows it within 4 s if the stylesheet fails | jsdom test; browser check with the file delayed and blocked |
| R17 | The AI page and Activity are styled with JavaScript off | Browser check |
| R18 | The critical CSS ceiling is the measured size plus at most 2%, and at most 158 KiB if both parts ship | `npm run build` |
| R19 | `activity.css` and `chat.css` are covered by the UI-standards check and the stylesheet tests that read `styles.css` today | `check_ui_standards.py`; `npm test` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA
  - [ ] Backend API, Database, Hunter worker, CI/CD
  - [x] Docs & README
  - [x] Agent config (`.claude/hooks/_risk_paths.py`)
- **Components**:
  - `frontend/js/auth-loader.js` (new, 3a): when to load the account code, and the
    button's loading state. It never imports `auth.js` or `auth-ui.js` statically.
  - `frontend/js/lazy-styles.js` (new, 3a): switches on a `disabled` stylesheet link and
    says whether it loaded. Taken from `loadStyles()` in `app-activity.js`, which then uses it.
  - `frontend/js/main.js`: starts the loader; loads `chat.js` and both vendored scripts together.
  - `frontend/js/chat-libraries.js` (new, 3a): fetches the two vendored scripts. Apart from
    `main.js` so that it alone is security-sensitive.
  - `frontend/js/chat.js`: sets up the markdown renderer at first use instead of at import.
  - `frontend/js/auth-ui.js`: no longer starts itself when imported, no longer reads the
    query string (R8), and keeps the shipped Sign in button instead of redrawing an equal one.
  - `scripts/build.mjs`, `frontend/sw.js`: the moved files leave the entry points and the precache.

### Measured today (`9e167a2`) and expected

| | Now | After 3a | After 3b |
| :--- | ---: | ---: | ---: |
| Critical JS (KiB) | 226.8 | about 109 | about 109 |
| Critical CSS (KiB) | 227.8 | about 215 | about 156 |

The 3a figures come from a trial build of this tree: 107.6 KiB of JavaScript before the
loader itself, and 3.8 KiB of header rules moving from `auth-modal.css` into `styles.css`.

---

## 2. API Contract & Schemas
None. No endpoint, request or response changes.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract

### The account loader (3a)
1. `main.js` imports `auth-loader.js`. As it is evaluated, before `DOMContentLoaded`, the
   loader takes a query-string token out of the address bar and puts it in
   `window.__rjAuthLink`, unless the inline script already filled it.
2. The download is memoised. It switches on `#auth-modal-css` and imports `auth-ui.js`
   through `loadLazyModule()`, both at once, with `auth.js` and `confirm-dialog.js` beside
   it to save a round trip. A failure clears the memo.
3. The loader calls `initAuthUI()`, once, when both are here. *Amended: the draft let
   `auth-ui.js` start itself on import. It could then arrive before its stylesheet, and a
   mailed link would open the dialog unstyled.* For a stored session with no dialog waiting
   it starts on the script alone, so that the header needs no stylesheet it does not use;
   every later request for a dialog waits for the file. *Amended after the impact review.*
4. The loader removes its own listeners first, then sends `request-login-modal` if a visitor
   asked for the dialog and no mailed link is waiting. After that it does nothing.
5. Hover and focus only download. *Amended: starting on focus would redraw the button that
   holds the focus.*

### Chat (3a)
`loadChatModule()` waits for `chat.js` and for both scripts to settle, then calls
`initChat()`. A script is added with `document.createElement("script")` and a same-origin
`src`, which `script-src 'self'` allows. The renderer setup and the code-copy listener
move from the top level of `chat.js` into functions that run once.

### Header rules (3a)
Lines 211-417 of `auth-modal.css` move into the HEADER region's rules in `styles.css`,
after `.header-icon-btn`, because both set the same properties at equal weight.

### Activity and chat styles (3b)
- Both files are linked after `styles.css`, `disabled`, with ids. A `<noscript>` copy
  covers R17.
- Rules for these sections in later regions (mobile fixes, overlays, forced colors,
  reduced motion, blur fallback) move with them, so that nothing in `styles.css` has to win
  over a file that now comes after it.
- `styles.css` clips a section (`clip-path`) until its file is ready, under `.js-enabled`
  only. The link's load, its error or a 4 s timer releases it by putting `activity-styled`
  or `chat-styled` on `<html>`; a CSS animation does after 4 s if no script runs. *Amended
  while building: `visibility: hidden` would refuse the focus that opening a section moves
  to it.*
- Pointing at or focusing a link to a section requests its file. A visit that opens on one
  has `theme-bootstrap.js` request it before the first paint. *Added after measuring: left
  to `main.js`, it came 0.9 s later than today on a slow line.*
- `apps/portfolio/index.html` links both new files directly, and its `<html>` has both classes.
- **Stop rule**: if moving the chat rules changes any pixel that one round of fixes does
  not settle, 3b ships with Activity alone, and R14 and R18 are amended to say so.

**Accessibility**: the button keeps its name and its focus while it loads. The dialog
returns focus to it as now. The failure message goes through the existing live region.

---

## 5. Security & Rate Limiting Review
- [x] No endpoint, so no rate limit.
- [x] No token is logged, and R8 removes one from the address bar earlier than today.
- [x] No inline script changes. `scripts/check_csp_hashes.py` stays green.
- [x] `security-reviewer` scheduled for 3a.
- Out of the precache, an un-hashed vendored script could be served stale: up to an hour by
  the browser, then once more by the worker, after a release that fixes the sanitizer. So the
  build now ships both under content-hashed names. *Amended after the security review.*

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R2, R14, R18 | `scripts/tests/build.test.js`, build budgets | `npm test`, `npm run build` |
| R3-R10 | `frontend/tests/auth-loader.test.js` (new) | `npm test` |
| R11 | `frontend/tests/chat-loading.test.js` (new), `chat-render.test.js` | `npm test` |
| R12, R15-R17 | Browser comparison of the built page against `main`; `test:visual` | `npm run test:visual` in `apps/portfolio` |
| R13 | `tests/tooling/`, agent config | `PYTHONPATH=. pytest tests/tooling/`, `python3 scripts/check_agent_config.py` |
| R16 | `frontend/tests/lazy-styles.test.js` (new) | `npm test` |
| R19 | UI standards | `python3 scripts/check_ui_standards.py` |

Layer gates, for each pull request:

```bash
npm run lint
npm test
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
PYTHONPATH=. pytest tests/tooling/ tests/backend/integration/test_frontend_api_contract.py
```

And in `apps/portfolio`: lint, typecheck, unit, build, `test:dist`, `test:visual`, `test:e2e`.

---

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `frontend/js/{lazy-styles,auth-loader,main,app-activity,auth-ui}.js`, `frontend/index.html`, `frontend/tests/{auth-loader,lazy-styles}.test.js` | orchestrator | R3-R10 |
| 2 | `frontend/js/{main,chat}.js`, `frontend/tests/chat-loading.test.js` | orchestrator | R11 |
| 3 | `frontend/{auth-modal,styles}.css` | orchestrator | R12 |
| 4 | `scripts/build.mjs`, `frontend/sw.js`, `scripts/tests/build.test.js`, `apps/portfolio/tests/built/parity.test.ts` | orchestrator | R1, R2 |
| 5 | `.claude/hooks/_risk_paths.py`, `.github/pr-autopilot.json` | orchestrator | R13 |
| 6 | `docs/{FRONTEND,JAVASCRIPT,ARCHITECTURE,TESTING}.md`, `README.md` counts | orchestrator | - |
| 7 | 3a review | `security-reviewer`, `performance-reviewer`, `impact-reviewer`, then `verifier` | 3a |
| 8 | `frontend/activity.css`, `styles.css`, `index.html`, `main.js`, `lazy-styles.js`, `apps/portfolio/{index.html,tests/built/parity.test.ts}`, `build.mjs`, `check_ui_standards.py`, stylesheet tests | orchestrator | R14-R19 for Activity |
| 9 | The same files, and `frontend/chat.css` | orchestrator | R14-R19 for chat |
| 10 | Docs, then 3b review | `performance-reviewer`, `impact-reviewer`, then `verifier` | 3b |

Steps 1 to 7 are pull request 3a. Steps 8 to 10 are 3b, branched from `main` once 3a has merged.
