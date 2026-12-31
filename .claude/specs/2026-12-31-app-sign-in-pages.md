# Technical Specification: Sign-In Pages for Hunter and Admin, Password Link, Quant Logo

**Date**: 2026-12-31
**Status**: Implemented
**Related Intent**: `.claude/intents/2026-12-31-app-sign-in-pages.md`
**Target Audience**: Owner / Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | Signed out, Hunter shows "Log in to Hunter" and Admin "Sign in to Admin", each with an email-or-username and a password field, and sends no request before the form is sent | `session.test.tsx` of each app: heading, two labelled fields, `sent` is empty |
| R2 | A password alone, where the account has no second factor, admits: the pair is stored, `auth-changed` fires once, `/auth/me` is asked, and the page asked for opens at its own address | `sign-in.test.tsx` of each app |
| R3 | An account with 2FA gets a code step that takes six digits or a recovery code, refuses anything else without a request, and has a way back | `sign-in.test.tsx`; `shared/tests/sign-in.test.ts` |
| R4 | A refused code returns to the password step, since its token is spent. No answer, a 429 or a 5xx keeps the code step and its token | `shared/tests/sign-in.test.ts`; `sign-in.test.tsx` |
| R5 | A refused password says the server's sentence as an alert, keeps the name typed, and stores nothing. No answer at all says the server could not be reached | `sign-in.test.tsx` |
| R6 | Neither the password nor the code is written to storage, the address or the history | `sign-in.test.tsx` |
| R7 | The gate's other states keep their words and controls: checking, no access, nothing for this account, could not check. An admitted reader sees no scene while checked | `session.test.tsx`; `sign-in.test.tsx` |
| R8 | `/#forgot-password` on the main site, on load or in an open tab, opens "Reset your password" and leaves the address; it starts the account code only then | `auth-loader.test.js`, `auth-reset-password.test.js` |
| R9 | Hunter, Admin and Quant each link "Forgot your password?" to `/#forgot-password`, on the password step | `sign-in.test.tsx`; Quant's `access-gate.test.tsx` |
| R10 | The link's address is the one the main site answers | `shared/tests/sign-in.test.ts` reads `auth-loader.js` and Quant's source |
| R11 | Quant's mark is in its masthead, on its sign-in page and in the browser tab, drawn in tokens, with its marks at 3:1 or more on every ground | Quant's `shell.test.tsx`, `design-system.test.ts`, `shell.spec.ts` |
| R12 | Both new pages work at 320 to 1440 px without scrolling sideways, by keyboard, in both themes, with no serious axe finding and no console message | `e2e/sign-in.spec.ts` of each app |
| R13 | No CSP, budget ceiling, API route or permission changes | `test:dist`, `check:budget` with unchanged ceilings, `git diff` |
| R14 | Quant's page is the departure board: "From an idea to paper trading, calling at", then Sign in and the five steps in their order and names, each step with one sentence | `access-gate.test.tsx` reads the rows |
| R15 | The Sign in row says where the reader stands, with a signal and words that agree: waiting at the password and at the code, not reached while checked, stopped when the account cannot open Quant, waiting when nobody answered. The words and controls of each state stay, and the board stays on the page between two states | `access-gate.test.tsx` |
| R16 | The board stands left of the form from 1100 px and under it below that. At 320 to 1440 px, in both themes, nothing scrolls sideways, the paper plate shows and the console stays empty | `e2e/auth.spec.ts` |
| R17 | The page has one `h1`, before the board in reading order, no axe finding in either theme, and no colour outside `tokens.css` | `a11y.test.tsx`, `access-gate.test.tsx`, `design-system.test.ts` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/auth-loader.js`, `frontend/js/auth-ui.js`)
  - [x] Apps (`apps/hunter/`, `apps/admin/`, `apps/quant/`) and `shared/auth/`
  - [ ] Backend API, Database, Hunter worker, CI/CD, Agent config
  - [x] Docs & README
- **Components**:
  - `shared/auth/sign-in.ts`: `signIn(name, password)` and `confirmSignIn(token, code)`. Each
    returns what comes next: `in`, `code` with its token, or `refused` with a sentence and
    whether the attempt is over. Announces `auth-changed` itself. `FORGOT_PASSWORD_HREF`.
  - `apps/hunter/src/app/LogIn.tsx` and `apps/admin/src/app/SignIn.tsx`: the two forms.
  - `apps/hunter/src/ui/Trailhead.tsx`: scene, sign, posts. `apps/admin/src/ui/FrontDoor.tsx`:
    the card with the three bars.
  - `Gate.tsx` of each app: which state shows what. `ThemeButton.tsx`: out of each `Shell.tsx`,
    used by both the frame and the gate.
  - `apps/quant/src/components/ui/Logo.tsx` and `apps/quant/public/icon.png`: a PNG,
    since the egress guard takes an SVG file's namespace for an outside host. `nameClass` hides the
    name where the masthead has no room: under 640 px, and from 1024 to 1279 px.

---

## 2. API Contract & Schemas
No route changes. The apps use, through `shared/auth/account.ts`:
- `POST /auth/login`: anonymous, rate limited, account lockout.
- `POST /auth/2fa/verify`: the single-use pre-auth token (five minutes). A 400 has spent it;
  a 429 is answered before the route and has not.
- `GET /auth/me`: `get_current_user`, as today.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract
- **State**: the forms are uncontrolled, so the password stays in its input. React holds the
  name, the pre-auth token, the sentence and whether an answer is awaited. All of it goes with
  the form when the gate asks who this is.
- **Main site**: `auth-loader.js` treats the fragment as it does a click on Sign in, with
  another event (`request-forgot-password-modal`), and takes it out of the address.
  `index.html` is not touched, so no CSP hash changes.
- **Styling**: Hunter's new colours are tokens in `app.css` (`--board`, `--post`); its scene is
  `src/assets/trail-{light,dark}.svg`. Admin's bars use the dark set's tokens. Quant's mark uses
  `--q-track` and `--q-accent`.
- **Accessibility**: labelled fields with `autocomplete`, problems as `role="alert"`, focus on
  the first field when the step changes (not on first display, so a phone does not scroll past
  the sign), one `h1`, targets of 44 px to a finger, scenes hidden from
  assistive technology.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits configured on endpoints: existing ones, unchanged.
- [x] No secrets logged or returned in payload.
- [x] Inline script modifications accounted for in CSP hashes: none; the check is run.
- [x] `security-reviewer` scheduled: sign-in and session code change (step 7).

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R2, R5, R6, R7, R9 | `tests/unit/{session,sign-in}.test.tsx` | `npm --prefix apps/hunter test`, `npm --prefix apps/admin test` |
| R3, R4, R10 | `shared/tests/sign-in.test.ts` | `node --test shared/tests/*.test.ts` |
| R8 | `frontend/tests/auth-loader.test.js`, `auth-reset-password.test.js` | `npm test` |
| R9, R11 | `src/test/{access-gate,shell}.test.tsx`, `design-system.test.ts`, `e2e/shell.spec.ts` | `npm --prefix apps/quant test`, `run test:e2e` |
| R12 | `e2e/sign-in.spec.ts` | `npm --prefix apps/<app> run test:e2e` |
| R14, R15, R17 | `src/test/{access-gate,a11y}.test.tsx`, `design-system.test.ts` | `npm --prefix apps/quant test` |
| R16 | `e2e/auth.spec.ts` | `npm --prefix apps/quant run test:e2e` |
| R13 | `test:dist`, `check:budget`, contract tests | per app; `PYTHONPATH=. pytest` |

Layer gates (run once, after the last edit): `npm run format:check`, `npm run lint`, `npm test`;
for Hunter and Admin `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`,
`check:boundaries`, `test:e2e`, and Admin's `test:visual`; the same of Quant's; `shared/` tests
and `apps/portfolio`'s `typecheck` and `lint`, which cover `shared/`; `PYTHONPATH=. pytest`;
`check_docs.py`, `check_csp_hashes.py`, `check_agent_config.py`.

---

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `shared/auth/sign-in.ts`, `shared/tests/sign-in.test.ts`, `shared/README.md` | orchestrator | R3, R4, R10 |
| 2 | `frontend/js/{auth-loader,auth-ui}.js` and their tests | orchestrator | R8 |
| 3 | `apps/hunter/src/{app,ui,styles,assets}/`, its tests, e2e, README | orchestrator | R1-R7, R9, R12 |
| 4 | `apps/admin/src/{app,ui}/`, its tests, e2e, README | orchestrator | R1-R7, R9, R12 |
| 5 | `apps/quant/{index.html,public/icon.png}`, `src/components/ui/Logo.tsx`, `AppShell.tsx`, `LoginScreenView.tsx`, tests | orchestrator | R9, R11 |
| 6 | `docs/{ARCHITECTURE,JAVASCRIPT,QUANT_DESIGN,QUANT_FRONTEND,TESTING}.md`, `README.md` | `docs-implementer`, `readme-implementer` | - |
| 7 | read-only | `security-reviewer`, `performance-reviewer` | R13 |
| 8 | read-only | `verifier` | all |
| 9 | Quant's page: `LoginScreenView.tsx`, `LoginPage.tsx`, a `board` breakpoint in `global.css`, `access-gate.test.tsx`, `a11y.test.tsx`, `auth.spec.ts`, `docs/{QUANT_DESIGN,QUANT_FRONTEND,TESTING}.md`; then steps 7 and 8 again for it | orchestrator | R14-R17 |
