# Technical Specification: Remove Hunter's Network and Prep

**Date**: 2026-12-23
**Status**: Approved
**Related Intent**: `.claude/intents/2026-12-23-hunter-remove-network-prep.md`
**Target Audience**: Owner, Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| N1 | No route of Network or Prep is served: every path of `hunter_network_routes.py` and `hunter_prep_routes.py` (contacts, interactions, contact drafts, practice sessions, briefs) answers 404 | A test that lists those paths against the app's routes; `test_hunter_access.py` without them |
| N2 | A new Alembic revision drops `hunter.contact_interactions`, `hunter.contacts`, `hunter.interview_sessions` and `hunter.company_briefs` with their indexes and checks; its downgrade recreates them, empty, as revision `u4d5e6f7a8b9` left them. One head; the models match the database | `alembic heads` is one; CI's migration job (`upgrade head`, `downgrade -1`, `upgrade head`, `alembic check`); `test_hunter_phase3_schema.py` updated |
| N3 | The models, schemas, services and route modules are deleted, and nothing in `server/` imports or names them | `PYTHONPATH=. pytest`; `rg -n "HunterContact\|HunterCompanyBrief\|HunterInterviewSession\|hunter_network\|hunter_prep\|services.hunter.(contacts\|prep\|briefs)" server` is empty |
| N4 | The settings `HUNTER_PREP_SESSIONS_PER_DAY`, `HUNTER_BRIEFS_PER_DAY` and `HUNTER_WIKIPEDIA_ENABLED` are gone, and Hunter's fetch no longer allows `en.wikipedia.org` | `rg` over `server/` is empty for the three names; `test_hunter_fetch.py`: a Wikipedia URL is refused like any other host off the list |
| N5 | The Hunter worker's grants no longer name the four tables, and grant nothing new | `server/db/worker_grants.py`; its tests; `scripts/check_hunter_worker_grants.py` |
| N6 | The live page holds no Network or Prep code: `hunter-network.js`, `hunter-prep.js` and their tests are deleted, their labels and styles removed, and the review card no longer asks `/hunter/contacts` or shows "You know N people" | `npm test`, `npm run lint`, `python3 scripts/check_ui_standards.py`; `hunter-review.test.js` without the lookup; `rg -n "hunter-network\|hunter-prep\|/hunter/contacts" frontend` empty |
| N7 | The API contract tests list no removed path, and every remaining call is served | `tests/backend/integration/test_frontend_api_contract.py` |
| N8 | The job page's outreach drafts and every other Hunter feature are unchanged | `PYTHONPATH=. pytest` green, with only Network and Prep tests removed (and those of `outreach.py` and `citations.py`, which only they used); `test_hunter_outreach_gen.py` and `test_hunter_outreach_api.py` untouched |
| N9 | The privacy page and docs no longer describe contacts, interactions, practice sessions, briefs or the Wikipedia egress; `docs/DATABASE.md` records the dropped tables in its revision list; ADR-035's neighbours are untouched, and the Hunter ADR that introduced them gets a dated note | `check_docs.py`; `rg -in "company brief\|interview practice\|contact_interactions\|wikipedia" docs frontend/privacy.html` shows only the dated note and history |
| N10 | No new outbound host, setting, route or permission | `git diff origin/main` adds none (`security-reviewer`) |

---

## 1. Files

| Area | Remove | Change |
| :--- | :--- | :--- |
| Routes | `server/routes/hunter_network_routes.py`, `server/routes/hunter_prep_routes.py` | `server/main.py` (imports, `include_router`) |
| Services | `server/services/hunter/contacts.py`, `prep.py`, `briefs.py`, `outreach.py` and `citations.py` (no other caller), with `tests/backend/unit/test_hunter_outreach.py` and `test_hunter_citations.py` | `fetch.py` (Wikipedia host and path, and their docstring) |
| Schemas | `server/schemas/hunter_network.py`, `hunter_prep.py` | – |
| Models | `server/models/hunter/network.py`, `prep.py` | `server/models/hunter/__init__.py` |
| Migration | – | new `server/alembic/versions/<rev>_drop_hunter_network_and_prep.py`, `down_revision` = the current head |
| Settings | – | `server/config/settings.py` (three settings) |
| Grants | – | `server/db/worker_grants.py` |
| Live page | `frontend/js/hunter/hunter-network.js`, `hunter-prep.js`, `frontend/tests/hunter-network.test.js`, `hunter-prep.test.js` | `hunter-labels.js`, `hunter-review.js`, `hunter-ui.js` (comments naming them), `frontend/hunter.css`, `frontend/tests/hunter-review.test.js`, `frontend/privacy.html` |
| Tests | `tests/backend/integration/test_hunter_contacts.py`, `test_hunter_prep.py`, `test_hunter_briefs.py` | `test_hunter_access.py`, `test_hunter_ai_key_routing.py`, `test_frontend_api_contract.py`, `tests/backend/unit/test_hunter_fetch.py`, `test_hunter_phase3_schema.py` |
| CI and examples | – | `.github/workflows/ci.yml` ("Assert the Hunter Schema": 31 tables becomes 27), `.env.example` (the three settings) |
| New app, guard lists | – | `apps/hunter/src/api/messages.ts` (the six sentences), `apps/hunter/src/domain/labels.ts` (comment), `tests/backend/unit/test_hunter_app_labels_contract.py` (no `LEFT_OUT`), `.claude/hooks/_risk_paths.py` and `.github/pr-autopilot.json` (the two deleted modules) |
| Docs | – | `AGENTS.md` (Wikipedia in "Outside services"), `.claude/rules/database.md` (the table count), `docs/API.md`, `BACKEND.md`, `CONFIGURATION.md`, `DATABASE.md`, `SECURITY.md`, `JAVASCRIPT.md`, `TESTING.md`, `ADR.md` (a dated note), `docs/MIGRATION.md` (decision) |

`frontend/index.html` and `frontend/sw.js` are not touched, so no CSP hash moves. If the
service worker's precache list names a removed module, that list changes and `sw.js` joins the
table.

## 2. API Contract & Schemas
Removed: every route of the two modules. Nothing added or changed.

## 3. Database Schema & Migration Plan
One revision. `upgrade()` drops, in order, `contact_interactions` (it refers to `contacts`),
`contacts`, `interview_sessions`, `company_briefs`, each with `if_exists` guards off (the tables
exist at the head). `downgrade()` recreates the four as `u4d5e6f7a8b9` created them, columns,
indexes and checks included. It grants nothing: `u4d5e6f7a8b9` granted the worker nothing on these
tables (they were in `FORBIDDEN`), and they come back that way (ADR-028). No column of another table refers to them.

## 4. Security & Rate Limiting Review
- [x] One egress host fewer (Wikipedia). No new host.
- [x] Worker grants shrink; least privilege holds (ADR-028).
- [x] No route loses or gains a guard: the removed ones go entirely.
- [x] `security-reviewer` reads the grants, the fetch allowlist and the migration.

## 5. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| N1, N3, N4, N5, N7, N8 | Backend | `ruff check server tests && PYTHONPATH=. pytest -n auto` |
| N2 | Migration | `alembic heads`; `test_hunter_phase3_schema.py`; CI's `migration-check` on PostgreSQL (not available in this session: stated in the report) |
| N6 | Live page | `npm run format:check && npm run lint && npm test && python3 scripts/check_ui_standards.py` |
| N9 | Docs | `python3 scripts/check_docs.py && python3 scripts/check_csp_hashes.py` |
| N10 | Diff | `security-reviewer`, `impact-reviewer` |

## 6. Delivery Plan

One pull request. Its description opens with: "Merging this deletes every stored contact,
interaction, practice session and company brief in production. Take a database backup first."

1. Backend: routes, services, schemas, models, settings, fetch, grants, the migration, backend
   tests. Owner: `backend-implementer`. N1–N5, N7, N8.
2. Live page: modules, labels, review card, styles, tests, privacy page. Owner:
   `frontend-implementer`. N6.
3. Docs. Owner: `docs-implementer`. N9.
4. `impact-reviewer`, then gates (section 5), then `security-reviewer`, then `verifier` on N1–N10.
