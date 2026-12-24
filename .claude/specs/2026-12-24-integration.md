# Technical Specification: Phase 6 — cutovers, old pages and Quant's move

**Date**: 2026-12-24
**Status**: Approved (owner, 2026-12-24); step 1 merged and deployed (#411), step 2 in progress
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
