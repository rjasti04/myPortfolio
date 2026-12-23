# Intent: Hunter in React, redesigned

**Date**: 2026-12-23
**Status**: Approved (the owner asked for the rest of the four-app migration to be implemented)
**Companion spec**: `.claude/specs/2026-12-23-hunter-react.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter: Hunter sits behind a login
  - [x] 2. Portfolio as a Work Sample
  - [x] 3. Owner, and the superusers he grants Hunter
- **Problem Statement**: Hunter's Home tab holds everything at once: the job link form,
  a checklist, a to-do list, an inbox, reminders, filters and the board, with the review
  of a job opening on top. It borrows the public site's look, and a job has no address of
  its own. The code is 26 modules on the Portfolio's stylesheet, so neither can change
  alone.

## 2. Goal
A Hunter application of its own in `apps/hunter/`, for `rjasti.com/hunter/`, with a new
design in which every capability of the current page is easier to reach. It is ready for a
cutover that the owner approves.

## 3. Scope
- **In scope**: Phase 4 of `docs/MIGRATION.md`: the inventory, the design, the application,
  its tests, CI job and guard rails, in five reviewable steps.
- **Explicit Non-Goals**:
  - Changing what production serves. The current Hunter stays live and unchanged.
  - Any change to `server/`, the database, an API contract, an environment variable, the
    browser worker or the browser extension. One exception, added on 2026-12-23 in step B: a
    new headline has to reach the package hash (R2 in the spec says why).
  - New features the server does not have.
  - **Network and Prep.** The owner took both tabs off the page on 2026-11-02 (#349), and
    decided on 2026-12-23 that they do not come back. The new app leaves them out. Removing
    their code, routes and stored data from production changes `server/`, the database and
    the live page, so it is a task of its own with its own intent, not a step of this one.
  - **The Portfolio in React.** The owner dropped it on 2026-12-23. `apps/portfolio/`
    stays in the repository, not served, until the owner decides whether to keep it.
  - Admin (Phase 5) and moving `quant/` (Phase 6).

## 4. Constraints
- **Standing decisions**:
  - ADR-039: built beside the live page, not in the release until the cutover is approved.
  - ADR-038: Quant shows how a React app is built here. Its components are not shared.
  - ADR-016: every font, icon and script is bundled.
  - ADR-030, ADR-034, ADR-037: consent, step-up and permission rules are the server's. The
    page offers what they allow and repeats none of them as its own.
- **Other constraints**: the session keys and lock are shared with every other page.
  Nothing Hunter shows is written to web storage, except which notes were dismissed.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Home becomes **Today** (what needs you) and **Jobs** (all of them) | Keep eight tabs | Two questions, two pages |
| A job is a page with an address | A card over Home | Back, reload and a second tab work, and the review gets the whole width |
| Real paths, with the old `#tab` addresses redirected | Keep fragments | Links keep working, and pages load their own code |
| TanStack Query for server data | Hand-written loading per page | Four pages read the same applications. Quant uses it |
| Native `<dialog>`, `<select>` and form controls | Radix for all | Better on phones, less code. Radix only for menus |
| Filters stay in memory | In the address | The live rule: a search text is private and is not stored |
| The site's `theme` key for light and dark, without its palette | An own key | One choice for the whole site, but Hunter's own colours |

## 6. Assumptions
- "Create a completely new user experience" asks for a new structure and look, not for new
  wording of server states. Labels and error sentences are carried over.
- The owner reviews the design on the first step's screenshots. Later steps follow it, and
  a change of direction then costs one step.
- Five draft pull requests, one at a time, are what "reviewable phases" means here.

## 7. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend SPA** (`frontend/`): unchanged
- [x] **Hunter app** (`apps/hunter/`): typecheck, lint, Vitest, build, budget, boundaries, Playwright
- [ ] **Backend API**, **Database**, **Hunter worker**: none
- [x] **CI/CD** (`.github/workflows/ci.yml`): new job; `deploy.yml` unchanged
- [x] **Agent config**: `python3 scripts/check_agent_config.py`
- [x] **Docs**: `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **A lost capability**: the inventory in the spec lists each one with its new place. A
  step closes only when its rows have a test.
- **Wording that drifts from the server's codes**: a backend test holds both label maps to
  the server's constants, as it does for the live page.
- **Private data after sign-out**: everything that was loaded lives in one part of the
  page, which is thrown away when the session ends or changes. `security-reviewer` checks it.
- **Rollback**: nothing ships, so reverting the merge is enough.
