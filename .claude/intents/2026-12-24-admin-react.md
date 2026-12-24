# Intent: Admin in React, redesigned

**Date**: 2026-12-24
**Status**: Approved (owner, 2026-12-24); step A in progress
**Companion spec**: `.claude/specs/2026-12-24-admin-react.md`

## 1. Problem & Persona Context

- **Persona**: the Owner, and the superusers he grants owner analytics, the client error
  report or visitor IP activity (ADR-037). Second, the site as a work sample (ADR-001).
- **Problem**: `frontend/admin.html` is the last page of the four-app migration (ADR-039,
  `docs/MIGRATION.md` Phase 5). It is nine vanilla modules that wear a copy of the SPA's
  header and lean on `styles.css` and `admin.css`, so neither stylesheet can leave
  `frontend/` until Admin moves. Hunter's rebuild is done (#402–#408).

## 2. Goal

A feature-parity redesign of the Admin page as its own React app in `apps/admin/`, with a
design of its own, served at `/admin/` only after the owner approves its cutover.
Everything the live page does, each tab for the same permissions, the same words, with
nothing the live page does left out.

## 3. Scope

- **In**: the session gate and the per-permission tabs; Overview, Visitors, Users, Inbox,
  Theme (with saved themes) and Logs; old `admin.html#tab` addresses; the app's own design
  system; its CI job and guard rails; the contract tests for its labels and API calls;
  the docs.
- **Out**: the cutover itself (its own pull request, and its merge is the owner's
  approval); deleting `frontend/admin.html`, `admin.css` or `styles.css`; any server or
  schema change; new admin features; moving `quant/`.

## 4. Constraints

- ADR-039 and `.claude/rules/apps-migration.md`: the app imports only its own files,
  `shared/` and npm packages, never `apps/hunter/`, `quant/` or `frontend/` JavaScript.
  The session contract (`rj_access_token`, `rj_refresh_token`, the `rj-auth-refresh` lock,
  `auth-changed`) is frozen.
- ADR-037: the server's `require_permission` and `require_admin` are the boundary. The app
  only presents it: a tab is built for the permissions that may see it, and a refusal
  hands back to the gate.
- ADR-016 spirit for the app: no third-party asset origin, no inline script or style
  element, fonts and icons bundled.
- ADR-033: the Theme tab sets what every visitor wears by default. It changes only the
  published default, through the routes the live tab uses.
- Production serves `frontend/` until the owner approves a cutover. Adding the app to
  `deploy.yml` is that cutover, so this work does not touch `deploy.yml`.

## 5. Decisions

| Decision | Rejected alternative | Why |
| :--- | :--- | :--- |
| A design of its own (owner, 2026-12-24): a dense operator console, its own tokens in `apps/admin/` | Copying Hunter's tokens and UI pieces | The owner chose it. Apps cannot share UI through `shared/` (no UI there), so either way the code is the app's own |
| Same stack as `apps/hunter/`: React 19, TypeScript, Vite, TanStack Query, React Router, Tailwind, lucide | A chart library for Overview | The live page draws its two charts as DOM for assistive tech and theme colours; a library adds weight and a canvas |
| The app's header has the account menu, light and dark, and a link back to the site | Carrying the SPA header's visitor palette customiser | That customiser is a visitor feature the live page only has because it copies the SPA header. The Theme tab is where the site default is set |
| Three steps (A: frame, Overview, Visitors, CI and guard rails; B: Users, Inbox; C: Theme, saved themes, Logs), one draft pull request each | One pull request | Hunter's steps kept each review and verification bounded |
| Logs keeps its live tail (every 3 s, backing off) | No polling, as Hunter's pages | Parity: the live tab polls, and the owner uses it to watch a deploy |

## 6. Assumptions

- The theme choice (light or dark) uses the same storage key as the live site, so it
  follows the owner between pages.
- No server change is needed: every route the live page calls already serves what the new
  tabs show. A bug found in the live page is listed and told to the owner, not fixed
  silently.
- The verifier's read-only hook cannot run `npm --prefix apps/admin`, as it cannot for
  `apps/hunter`. For #408 the owner accepted CI's app job as that evidence; the same is
  assumed here unless the owner decides otherwise.

## 7. Impacted Layer Matrix & Quality Gates

| Layer | Impact | Gates |
| :--- | :--- | :--- |
| `apps/admin/` (new) | The app | `typecheck`, `lint`, `test`, `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e` |
| `shared/` | None expected | `node --test shared/tests/*.test.ts` if touched |
| Backend tests | Contract tests for the app's labels and API paths | `PYTHONPATH=. pytest tests/backend/unit/test_admin_app_labels_contract.py tests/backend/integration/test_frontend_api_contract.py` |
| CI, guard rails | A CI job; risk paths, lockfile guard, session start, autopilot policy, Dependabot | `tests/tooling`, `actionlint` in CI, `check_agent_config.py` |
| Docs | `docs/MIGRATION.md`, `ARCHITECTURE.md`, `TESTING.md`, `OPERATIONS.md`, `README.md`, the rules | `check_docs.py` |
| `frontend/`, `server/`, `quant/`, `deploy.yml` | None | Empty diff |

## 8. Risks & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| A tab shown to, or requested for, someone who may not see it | Tabs and panels built from the same permission rule as `js/permissions.js`, tested per role; every refusal hands back to the gate |
| Visitor-typed text (Inbox), log lines or theme colours injected into the page | React text only, ESLint refuses raw HTML, the reply link's scheme fixed, colours reach `style` only after the hex check |
| Parity gaps nobody notices | Section 4 inventory per live module; each live test ported with its module |
| The cutover deploys an unfinished app | The app stays out of `deploy.yml` until the owner's cutover pull request |
| `.github/pr-autopilot.json` and the guard-rail files are approval paths | Step A names them, and the owner's Go on this plan is asked for them explicitly |
