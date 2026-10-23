# Intent: Expose Hunter Job Enrichment in UI

Status: Proposed

## Persona and problem
Owner, as a Hunter user.
The user has stranded LinkedIn job applications in `needs_input` that need title, company, and description enrichment. While `scripts/enrich_hunter_jobs.py` exists as a CLI utility, the user wants a button directly in the Hunter web UI to trigger job enrichment on demand without switching to the terminal or running shell commands.

## Goal
1. Expose an authenticated backend endpoint `POST /hunter/enrich` that enriches stranded applications in `needs_input` (or a specific application if `application_id` is passed) by extracting job details from LinkedIn's guest posting endpoint, updating `postings`, recalculating fit scores, and transitioning applications to `queued`.
2. Extract the core enrichment logic into `server/services/hunter/enrichment.py` so both the API route and the CLI script share the exact same implementation (DRY).
3. Expose the functionality in the Hunter UI:
   - On the `hunter-needs-input` ("Your next steps") card in `frontend/js/hunter/hunter-pipeline.js`, add an action button ("Auto-fill details" or "Enrich jobs") when `needs_input` items are present, with an active loading state while processing.
   - On the `hunter-review.js` card, offer an "Auto-fill from LinkedIn" button for applications in `needs_input` lacking description text.
4. Update `frontend/js/hunter/hunter-api.js` with `enrichJobs(...)` and register `/hunter/enrich` in `tests/backend/integration/test_frontend_api_contract.py`.
5. Maintain all quality gates: `npm test`, `npm run lint`, `pytest`, `ruff check`, and doc figures with `scripts/check_docs.py`.

## Scope
In:
- Reusable service `server/services/hunter/enrichment.py`.
- Route `POST /hunter/enrich` in `server/routes/hunter_routes.py`.
- Refactored `scripts/enrich_hunter_jobs.py` to import from `server.services.hunter.enrichment`.
- Request/Response schemas in `server/schemas/hunter.py`.
- Frontend API helper in `frontend/js/hunter/hunter-api.js`.
- UI buttons and loading/toast feedback in `frontend/js/hunter/hunter-pipeline.js` and `frontend/js/hunter/hunter-review.js`.
- Frontend and backend unit/integration tests.
- Documentation updates in `docs/API.md` and check_docs token count.

Out:
- Third-party paid scraping services.
- Background polling loops for enrichment (this is an on-demand user-initiated action).

## Decisions
- **Shared service `server/services/hunter/enrichment.py`**: Ensures identical parsing, database updates, fit scoring, and error handling between the web UI button and the CLI script.
- **REST endpoint `/hunter/enrich`**: Accepts optional `{ application_id, limit }`. Scoped to the authenticated superuser. Returns `{ processed, enriched, failed, message }`.
- **UI Placement**: Next to the `needs_input` badge in `hunter-pipeline.js` next-steps card and on the `hunter-review.js` card for individual jobs needing input.

## Impacted layers
Backend (schemas, routes, new enrichment service), Scripts (`enrich_hunter_jobs.py`), Frontend (API client, pipeline next steps, review card, styles), Documentation (`docs/API.md`).
