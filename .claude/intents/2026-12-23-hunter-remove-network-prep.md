# Intent: Remove Hunter's Network and Prep

**Date**: 2026-12-23
**Status**: Approved (the owner asked for both to be removed, stored data included, on 2026-12-23)
**Companion spec**: `.claude/specs/2026-12-23-hunter-remove-network-prep.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter: Hunter sits behind a login
  - [x] 2. Portfolio as a Work Sample: dead features are code a reader has to step over
  - [x] 3. Owner, and the superusers he grants Hunter
- **Problem Statement**: Network (contacts, interactions, outreach to contacts) and Prep
  (interview practice, company briefs) left Hunter's page in #349 on 2026-11-02, but their
  routes, services, tables, settings, worker grants, a Wikipedia egress, tests and docs are all
  still there, and the review card still asks `GET /hunter/contacts` for "You know N people".
  The owner decided on 2026-12-23 that they do not come back.

## 2. Goal
Network and Prep are gone from the API, the database, the live Hunter page and the docs, and
nothing else in Hunter behaves differently.

## 3. Scope
- **In scope**: their routes, services, schemas and models; a migration that drops their four
  tables (`hunter.contacts`, `hunter.contact_interactions`, `hunter.interview_sessions`,
  `hunter.company_briefs`); their three settings (`HUNTER_PREP_SESSIONS_PER_DAY`,
  `HUNTER_BRIEFS_PER_DAY`, `HUNTER_WIKIPEDIA_ENABLED`) and the Wikipedia host in Hunter's
  fetch allowlist; their rows in the Hunter worker's grants; the live page's two modules, their
  labels, styles and tests, and the review card's contacts lookup; the privacy page's
  description of that data; every doc that describes them.
- **Explicit Non-Goals**:
  - The job page's outreach drafts (`tailor.generate_outreach_drafts`), which never used
    Network. (`outreach.py`, the fixed templates for a contact, and `citations.py`, the brief's
    citation check, had no caller but `contacts.py` and `briefs.py`, so they go too.)
  - Any other Hunter feature, route, table or setting.
  - The new app in `apps/hunter/`, which never had Network or Prep, beyond what keeps it word for
    word with the live page: its error map loses the six Network and Prep sentences the live
    page loses, and `test_hunter_app_labels_contract.py` drops its list of maps left out.
  - Keeping the data. The owner chose deletion. The migration's downgrade recreates the tables
    empty; only a database backup brings rows back.

## 4. Constraints
- **Standing decisions**:
  - ADR-014: Alembic is the only schema path; a single head; `alembic check` clean.
  - ADR-028: the Hunter worker's role keeps least privilege. Its grants lose the dropped tables
    and gain nothing.
  - ADR-016: removing an egress host is allowed; adding one is not part of this.
  - The approval-required paths in `.github/pr-autopilot.json` (`server/models/**`,
    `server/alembic/**`, `server/config/**`, `docs/SECURITY.md`): the owner's request covers
    them for this change only.
- **Other constraints**: a merge to `main` deploys, and the deploy runs the migration, so merging
  deletes the production rows. The pull request says so in its first line.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Drop the tables in a new revision | Leave empty tables behind | No dead schema; ADR-014 |
| Downgrade recreates the tables, empty | A downgrade that refuses | Rollback stays possible for the code; the data is the owner's call |
| Delete the settings outright | Keep them as no-ops | An unknown variable in `.env` is ignored, so removal breaks no deploy |
| One pull request for server, database, live page and docs | Split by layer | The route, its client and its table go together, or the contract tests fail between steps |

## 6. Assumptions
- No other feature reads the four tables. Checked by grep on 2026-12-23: only their own models,
  services, routes, the worker grants and the phase-3 migration name them. `impact-reviewer`
  confirms it.
- The account-deletion path removes rows by foreign key cascade, so nothing there names them.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **Frontend SPA** (`frontend/`): Hunter page only. `npm run format:check`, `npm run lint`, `npm test`, `python3 scripts/check_ui_standards.py`
- [x] **Backend API**: `ruff check server tests`, `PYTHONPATH=. pytest`
- [x] **Database**: new Alembic revision; `alembic upgrade head`, `downgrade -1`, `alembic check` on PostgreSQL (CI's migration job)
- [x] **Hunter worker**: grants only; `scripts/check_hunter_worker_grants.py` where it applies
- [ ] **CI/CD**: none
- [x] **Docs**: `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Data loss**: intended. Mitigation: the owner takes a database backup before merging; the
  pull request asks for it.
- **A hidden reader of the tables or routes**: `impact-reviewer` before `verify`; the API
  contract tests fail on a client call to a removed route.
- **Worker refuses to start after deploy**: grants change only by removal; the grants test and
  the check script run.
- **Rollback**: revert the merge and downgrade one revision; the tables come back empty. The
  deploy's automatic roll back restores the previous code but not the schema, so until someone
  runs `alembic downgrade -1` that code's `/hunter/contacts*` and `/hunter/prep*` routes answer
  500 (its review card hides a failed contacts lookup). The PR description says so.
