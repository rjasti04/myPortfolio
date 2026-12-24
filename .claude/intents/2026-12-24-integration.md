# Intent: Four-app migration, Phase 6 — cutovers, old pages and Quant's move

**Date**: 2026-12-24
**Status**: Approved (owner, 2026-12-24); step 1 in progress
**Companion spec**: `.claude/specs/2026-12-24-integration.md`

## 1. Problem & Persona Context

- **Persona**: the owner first (Hunter and Admin are his tools), visitors second (the SPA,
  its App activity tab and its links must not break), the repository as a work sample third.
- **Problem**: Hunter (`apps/hunter/`, #404–#408) is fully built and Admin (`apps/admin/`) is
  two steps in, but neither is served: the release ships only `frontend/` and `quant/`. The old
  pages keep running, and every change to them has to be made twice.
- **The owner's decisions (2026-12-24)**: open the Hunter and Admin cutovers as draft pull
  requests; keep `apps/portfolio/` as it is; move `quant/` to `apps/quant/`; remove the old
  pages.

## 2. Goal

`/hunter/` and `/admin/` serve the React apps, every old address still lands on the right page,
the replaced files leave `frontend/`, and Quant builds from `apps/quant/` with nothing about
`/quant/` changed for its users.

## 3. Scope

**In scope**

- The Hunter cutover: release, Apache fallback, the service worker, the OAuth return address,
  and every link to `/hunter.html`.
- The Admin cutover, once Admin step C (Theme and Logs, in `2026-12-24-admin-react`) has merged.
- Removing the old Hunter and Admin pages and what only they use, each after its cutover is live.
- Moving `quant/` to `apps/quant/`, and every path that names it.

**Out of scope (non-goals)**

- `apps/portfolio/`: kept as it is, built and tested, not served (owner, 2026-12-24).
- The SPA's own pages and modules, including App activity, which keeps `admin-overview.js`,
  `admin-ui.js`, `date-range-picker.js` and `admin.css`.
- Any change to Quant's code, behaviour, address (`/quant/`) or its own client (ADR-038, ADR-039).
- New features in either app.

## 4. Constraints

- ADR-039: a page leaves `frontend/` only when the owner approves its cutover; each cutover
  is its own pull request, and merging it is a production deploy.
- ADR-016 and the SPA's CSP stay as they are; the service worker's cross-origin allowlist
  stays empty and it never caches or falls back for another app.
- ADR-038 / ADR-035: Quant's isolation, budgets, CSP and RBAC are unchanged by the move.
- `AGENTS.md`: never skip, disable or quarantine a test. A test whose reference file is deleted
  is rewritten to hold the app to its own source or to the server, never just dropped.
- Every touched path in `.github/pr-autopilot.json` `merge.approval_required_paths` is named in
  its pull request.

## 5. Decisions

- **Order**: Hunter cutover → (Admin step C) → Admin cutover → remove Hunter's old page → remove
  Admin's old page → move Quant. Rejected: one large pull request, which would make a rollback
  take every change at once.
- **Old addresses keep working through the live rules**, not new ones: `/hunter.html` already
  301s to `/hunter`, and once `hunter/` is a directory Apache adds the slash. Rejected: a new
  rewrite per page, which the existing rule makes redundant.
- **The old page stays in the release until its removal PR**, so a rollback of the cutover is a
  plain revert. Rejected: removing it in the cutover PR.
- **App activity's shared pieces stay in `frontend/`** under their names. Rejected: renaming them
  in the removal PR, a refactor of the SPA with no user benefit.
- **Quant moves with `git mv`** and nothing else in that pull request.

## 6. Assumptions

- The production `.env` may set `HUNTER_APP_URL` itself; if it does, the owner changes it to
  `https://rjasti.com/hunter/` when the Hunter cutover deploys (the default changes in code).
- Apache's `DirectorySlash` is on (it is what serves `/quant` → `/quant/` today).
- "Remove old pages" means after each cutover has deployed and the smoke tests passed, not
  after a longer stable period.
- Each pull request gets its own branch (`claude/hunter-cutover`, `claude/admin-cutover`,
  `claude/remove-hunter-page`, `claude/remove-admin-page`, `claude/move-quant`), with the owner's
  permission; `claude/great-babbage-951akp` carries Admin step C.

## 7. Impacted Layer Matrix & Quality Gates

| Layer | Impacted | Gates |
| :--- | :--- | :--- |
| Deploy (`deploy.yml`), CI (`ci.yml`) | Yes | actionlint, tooling tests, `check_agent_config.py` |
| SPA (`frontend/`): service worker, links, build, budget | Yes | `npm run format:check`, `npm run lint`, `npm test` |
| `apps/hunter/`, `apps/admin/` | Links and base only | their CI jobs |
| Backend | `HUNTER_APP_URL` default; contract tests | `PYTHONPATH=. pytest`, `ruff` |
| Quant | Path only | `npm --prefix apps/quant run typecheck`, `lint`, `test`, `build`, `check:budget`, `check:boundaries` |
| Guard rails, agents, hooks, docs | Yes | tooling tests, `check_docs.py`, `check_csp_hashes.py` |
| Database | No | — |

## 8. Risks & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| A cutover breaks a live tool | Smoke tests in the deploy; the old page stays until its removal PR; rollback restores the previous release |
| The service worker serves the old page or the SPA's `index.html` at `/hunter/` or `/admin/` | Bypass both, as `/quant` is bypassed, with a test |
| A link or the OAuth return still names `/hunter.html` | The redirect still lands on `/hunter/`; a test lists every link |
| Removing a file the SPA still loads | The removal PRs keep App activity's pieces and test that the SPA's build references no removed file |
| A guard rail silently stops covering Quant after the move | Every list that names `quant/` is changed in the same PR, and a test fails on any remaining `quant/` path |
