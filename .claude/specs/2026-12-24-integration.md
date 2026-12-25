# Technical Specification: Phase 6 — cutovers, old pages and Quant's move

**Date**: 2026-12-24
**Status**: Approved (owner, 2026-12-24); steps 1 to 4 merged (#411, #413, #415, #416), step 5 in progress
**Related Intent**: `.claude/intents/2026-12-24-integration.md`
**Target Audience**: Owner (and visitors, whose SPA must not change)

## Requirements & Acceptance Criteria

| ID | Requirement | Check |
| :--- | :--- | :--- |
| R1 | The release holds `apps/hunter/dist` as `dist/hunter/`, with its own `.htaccess` fallback to `index.html` under `/hunter/`, and the deploy fails if `dist/hunter/index.html` or its `.htaccess` is missing | `deploy.yml` staging and its check step; a tooling test |
| R2 | `/hunter`, `/hunter/`, `/hunter.html` and `/hunter.html#…?…` all land on the React app, the fragment and query kept | The live `.htaccess` rules (read, not changed) plus the app's address tests |
| R3 | The service worker neither caches nor falls back for `/hunter`, `/hunter/…`, `/admin`, `/admin/…` | `frontend/tests/` service-worker test |
| R4 | Every link to Hunter names `/hunter/`: the SPA's account menu, the Admin app's menu, the old Admin page while it exists, the browser extension, and the `HUNTER_APP_URL` default | A grep test over the sources; backend settings test |
| R5 | Admin is cut over the same way: `dist/admin/` with its fallback, `/admin` and `/admin.html#tab` land on the tab, the deploy checks both files | As R1–R3 |
| R6 | The Hunter cutover PR and the Admin cutover PR each change nothing else, and each can be reverted on its own | `git diff --stat` in each PR |
| R7 | After its removal PR, nothing in `frontend/`, `scripts/` or the release references `hunter.html`, `hunter.css` or a `hunter*.js` module, and the SPA's build and budget pass | `npm test` (build and budget), a grep test |
| R8 | After its removal PR, the same holds for `admin.html`, `admin.js` and the Admin-only modules, while `admin-overview.js`, `admin-ui.js`, `date-range-picker.js` and `admin.css` stay and the SPA's App activity tab still opens | `npm test`, `frontend/tests/app-activity*` |
| R9 | Every test that compared an app with a removed page now holds it to the server or to its own source; no test is deleted without its replacement in the same PR | Review of the diff; `pytest`; the apps' CI jobs |
| R10 | Quant builds, tests and ships from `apps/quant/` exactly as from `quant/`: same `dist/quant/`, same budgets, same CSP, same `/quant/` address | Quant's gates under `apps/quant`; the deploy's Quant checks |
| R11 | No guard rail, CI filter, Dependabot entry, lockfile guard, hook, agent file, rule or doc still names `quant/` as a path, and a test fails if one does | A tooling test |
| R12 | Docs match each step: `docs/MIGRATION.md`, `ARCHITECTURE.md`, `OPERATIONS.md`, `FRONTEND.md`, `JAVASCRIPT.md`, `TESTING.md`, `CONFIGURATION.md`, `QUANT_FRONTEND.md`, `README.md` | `check_docs.py`, docs review |

## 1. Architectural Impact & Component Overview

The release tree after Phase 6: `dist/` from `frontend/` (SPA, predictors, Dev Tools, privacy),
`dist/quant/` from `apps/quant/`, `dist/hunter/` from `apps/hunter/`, `dist/admin/` from
`apps/admin/`. `apps/portfolio/` stays built and tested in CI and is not shipped.

## 2. API Contract & Schemas

None. `HUNTER_APP_URL`'s default changes from `https://rjasti.com/hunter.html` to
`https://rjasti.com/hunter/`; the route that reads it is unchanged.

## 3. Database Schema & Migration Plan

None.

## 4. Frontend Implementation & DOM Contract

- `frontend/sw.js`: the `/quant` bypass is extended to `/hunter` and `/admin`.
- `frontend/js/auth-ui.js` and `frontend/js/admin.js` (until it is removed): `/hunter.html` →
  `/hunter/`. `apps/admin/`'s menu link likewise; `extension/hunter/` likewise.
- `apps/hunter/` and `apps/admin/` keep their bases (`/hunter/`, `/admin/`) and their handling of
  old `#…` addresses.
- Removal: `frontend/hunter.html`, `hunter.css`, `js/hunter*.js` and their `frontend/tests/`;
  then `admin.html`, `js/admin.js`, `js/admin-{inbox,logs,theme,theme-library,users,visitors}.js`
  and their tests, plus any rule in `admin.css` that only the removed page used. `build.mjs`'s
  pages and budget, `check_csp_hashes.py`'s page list and the docs' module sections follow.

## 5. Security & Rate Limiting Review

- The CSP of each app's `index.html` is unchanged; `security-reviewer` checks each cutover's
  `.htaccess` headers against the live page's and Quant's.
- The service-worker bypass is a security boundary (it must not serve the SPA's shell at an
  app's address): it gets a test.
- The removal PRs change what the guard rails list (`_risk_paths.py`, `pr-autopilot.json`): a
  removed path leaves those lists in the same PR; nothing is loosened.
- The Quant move touches every guard rail that names Quant: `security-reviewer` checks that each
  protection still covers `apps/quant/`.

## 6. Verification Map

| R | Test or gate |
| :--- | :--- |
| R1, R5 | `deploy.yml` staging checks; `tests/tooling` workflow test; actionlint |
| R2 | `.htaccess` rules unchanged (diff); `apps/hunter` and `apps/admin` address tests |
| R3 | `frontend/tests/` service-worker test |
| R4 | grep test over `frontend/`, `apps/`, `extension/`, `server/config/settings.py`; backend settings test |
| R6 | `git diff --stat` per PR |
| R7, R8 | `npm test` (build, budget), grep test, App activity tests |
| R9 | `PYTHONPATH=. pytest`; each app's CI job; diff review |
| R10 | `npm --prefix apps/quant run typecheck`, `lint`, `test`, `build`, `check:budget`, `check:boundaries`; deploy checks |
| R11 | tooling test for leftover `quant/` paths; `check_agent_config.py` |
| R12 | `check_docs.py --show-tokens`; docs review |

```bash
npm run format:check && npm run lint && npm test
PYTHONPATH=. pytest && ruff check server tests
python3 scripts/check_docs.py --show-tokens && python3 scripts/check_agent_config.py && python3 scripts/check_csp_hashes.py
```

## 7. Delivery Plan

One draft pull request per step, each on its own branch, verified before it is pushed.

| Step | PR | Closes | Depends on |
| :--- | :--- | :--- | :--- |
| 1 | Hunter cutover | R1–R4, R6 | — |
| 2 | Admin cutover | R5, R6 | Admin step C merged |
| 3 | Remove Hunter's old page | R7, R9, R12 | step 1 deployed |
| 4 | Remove Admin's old page | R8, R9, R12 | step 2 deployed |
| 5 | Move Quant to `apps/quant/` | R10–R12 | steps 1–4 merged |

Owners: the orchestrator for `deploy.yml`, `ci.yml` and the guard rails (CI/deploy is always the
orchestrator's); `frontend-implementer` for `frontend/` and the apps; `backend-implementer` for
the setting and the contract tests; `docs-implementer` and `readme-implementer` for the docs.
Each step ends with `security-reviewer` (steps 1, 2 and 5 always; 3 and 4 for the guard-rail
lists) and the `verifier`.

### Step 3, in order

Step 1 deployed on 2026-12-24 (#411): the smoke test saw `/hunter/` answer 200 and `/hunter.html`
land on it. Nothing in the SPA imports `frontend/js/hunter/`, and only `hunter.html` loads
`hunter.css`. The live rule that sends `/hunter.html` to `/hunter` matches the request line, not
a file, so the old address, the installed share target and older extension installs keep
landing on the app after the file is gone; the deploy's smoke check of `/hunter.html` stays.

1. **The SPA and its build** (`frontend-implementer`): delete `frontend/hunter.html`,
   `frontend/hunter.css` and `frontend/js/hunter/`; delete the old page's own tests
   (`frontend/tests/hunter-*.test.js` and `hunter-test-helpers.js`) except where a case tests
   something that stays (the browser extension, the manifest's share target, the service
   worker, the links guard), which is kept or moved; drop the old page from `scripts/build.mjs`,
   `scripts/tests/build.test.js`, `package.json`'s lint globs, `scripts/check_csp_hashes.py`,
   `scripts/check_ui_standards.py` and `.prettierignore`; repoint `theme-toggle`, `uiux-flows`
   and `quant-page` cases that read the old page to the pages that remain; reword comments
   that name the old page. `hunter-links.test.js` then allows no file the old address, the
   service worker's bypass and `.htaccess` excepted.
2. **The React app's tests** (`frontend-implementer`, apart from 1): every `apps/hunter` test
   that reads `frontend/js/hunter/` or `frontend/hunter.html` holds the app to the server
   (`server/schemas/hunter.py`, the routes) where the value comes from there, else to the
   value itself, written in the test. `tests/built/page.test.ts` holds the built page's policy
   to its own expected directives. Comments that name a live module as the reference say it
   was ported from it, in the past tense.
3. **The contract tests and guard rails** (`backend-implementer`, the orchestrator for
   `ci.yml`, `deploy.yml`, `pr-autopilot.json` and the hooks): `test_hunter_labels_contract.py`
   holds `apps/hunter/src/domain/labels.ts` to the server, as it held the live labels;
   `test_hunter_app_labels_contract.py`, which compared the app with the live page, folds into
   it; `test_frontend_api_contract.py` reads Hunter's calls from the app; the tooling tests,
   `_risk_paths.py`, the agents and rules, CI's filters and PR Autopilot's paths stop naming
   the removed files.
4. **Docs** (`docs-implementer`, `readme-implementer`).
5. Gates, `security-reviewer` on the guard-rail and CI changes, then the verifier on R7, R9,
   R12.

### Step 4, in order

Step 2 deployed on 2026-12-24 (#413): the smoke test saw `/admin/` answer 200 and `/admin.html`
land on it. The same live rule as Hunter's sends `/admin.html` to `/admin` from the request line,
so the old address keeps landing on the app after the file is gone; the deploy's smoke check of
`/admin.html` stays. The SPA's App activity view (`js/app-activity.js`) loads `admin-overview.js`,
`date-range-picker.js`, `admin-ui.js` and `admin.css`; nothing else in the SPA imports an Admin
module.

1. **The SPA and its build** (`frontend-implementer`): delete `frontend/admin.html`,
   `js/admin.js` and `js/admin-{inbox,logs,theme,theme-library,users,visitors}.js`, and the
   old page's own tests (`admin.test.js` and `admin-{inbox,logs,theme,users,visitors}.test.js`),
   except where a case tests something that stays (the service worker, App activity, the links
   guard, the theme-customizer wiring), which is kept or moved. Remove from `admin.css` only the
   rules no remaining page or module uses, each one checked against `index.html`,
   `app-activity.js`, `admin-overview.js`, `date-range-picker.js` and `admin-ui.js`. Drop the old
   page from `scripts/build.mjs` (entry, page list, budget), `scripts/tests/build.test.js`,
   `scripts/check_csp_hashes.py`, `scripts/check_ui_standards.py`, `package.json`'s lint globs
   and `.prettierignore`. Repoint the `theme-toggle`, `uiux-flows`, `quant-page`,
   `theme-customizer-lazy`, `sw-update` and `hunter-links` cases that read the old page. Reword
   comments in kept modules (`theme-bootstrap.js`, `theme-palette.js`) that name it.
   `admin-links.test.js` then allows only the service worker's bypass and
   `apps/admin/src/domain/addresses.ts`, and it adds a case that no shipped file is named
   `admin.html`, as `hunter-links` does.
2. **The React app's tests** (`frontend-implementer`, apart from 1): every `apps/admin` test that
   reads a removed file (`logs-domain`, `users-domain`, `theme-domain`, `permissions-domain`,
   `tests/built/page.test.ts`) holds the app to the server where the value comes from there,
   to a module that stays (`permissions.js`, `theme-palette.js`, `admin-ui.js`), or to the
   value itself, written in the test. `tests/built/page.test.ts` holds the built page's policy to
   its own expected directives. Comments that name a removed module as the reference say it was
   ported from it, in the past tense. `addresses.ts` and its tests keep the old addresses.
3. **The contract tests and guard rails** (`backend-implementer`; the orchestrator for `ci.yml`,
   `pr-autopilot.json` and the hooks): `test_admin_app_labels_contract.py` holds each map to the
   server's values, or to a module that stays, wherever the live page's twin is gone, with a
   floor so a map cannot drop out unnoticed; `test_frontend_api_contract.py` reads Admin's calls
   from the app alone (the app's calls equal its listed paths, each served); the tooling tests,
   `_risk_paths.py`, the agents and rules, CI's Admin filter and PR Autopilot's paths stop naming
   the removed files and keep the ones that stay.
4. **Docs** (`docs-implementer`, `readme-implementer`).
5. Gates, `security-reviewer` on the guard-rail and CI changes and on `admin-inbox.js`'s and
   `admin-ui.js`'s places on the risk lists, then the verifier on R8, R9, R12.

### Step 5, in order

Steps 1 to 4 merged on 2026-12-24 and 2026-12-25 (#411, #413, #415, #416). The intent keeps this
pull request to the move: Quant's code, behaviour, address, budgets, CSP and RBAC do not change.
A path inside `apps/quant/` changes only where it climbs out of the app (`../frontend` becomes
`../../frontend`), and `/quant/` as an address, `server/…/quant/` and the `quant` schema are
not paths to Quant's frontend and stay as they are. Quant's header links to `/admin` and
`/hunter` without the slash, and the link guards' scan of Quant's source, are a separate pull
request after this one, since they change Quant's code.

1. **The move** (orchestrator): `git mv quant apps/quant`, alone in its own commit, so the
   rename reads as one.
2. **Guard rails, CI and settings** (orchestrator): `ci.yml` (Quant's job, which has no path
   filter: its `working-directory` and cache paths), `deploy.yml` (Quant's install, build and staging,
   and a `GET /quant/` smoke check beside `/hunter/` and `/admin/`'s, which the deploy lacked),
   `pr-autopilot.json` (`dependabot.yml` has no Quant entry, so nothing there moves),
   `.claude/settings.json`'s deny list, every hook in `.claude/hooks/` and `.agents/hooks/`
   that names `quant/` or `--prefix quant`, and `session-start.sh`, which installs Quant.
3. **Quant's own configuration and the build** (`frontend-implementer`): paths inside
   `apps/quant/` that leave the app, the root `package.json`, ESLint, Stylelint and Prettier
   configurations, `.prettierignore`, `.antigravityignore`, `scripts/build.mjs`, the scripts'
   and `shared/`'s tests and comments that name `quant/`.
4. **Python scripts and tests** (`backend-implementer`): `scripts/serve.py`,
   `scripts/check_docs.py`, `scripts/check_agent_config.py`, every test in `tests/` that names
   `quant/` as a path, and a new tooling test (R11) that fails on any `quant/` path left in a
   guard rail, CI filter, Dependabot entry, lockfile guard, hook, agent file, rule or doc,
   history (specs, intents, reviews, ADR records) excepted.
5. **Agents, rules, skills and docs** (`docs-implementer`, `readme-implementer`): `.claude/agents`,
   `.claude/rules`, the project's own skills (never the vendored ECC three), the
   `.agents/plugins` mirror, `AGENTS.md`, `REVIEW.md`, `docs/` and `README.md`.
6. Gates (Quant's under `apps/quant`), `security-reviewer` on every guard rail (each still covers
   `apps/quant/`), then the verifier on R10, R11, R12.
