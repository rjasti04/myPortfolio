# Specification: Expose Hunter Job Enrichment in UI

Status: Proposed
Intent: `.claude/intents/2026-10-22-hunter-enrich-jobs-ui.md`

## 1. Architecture & Service Layer
Extract reusable enrichment logic into `server/services/hunter/enrichment.py`:
- `extract_linkedin_job_id(url: str) -> Optional[str]`: Extracts numeric job ID from LinkedIn URLs.
- `fetch_linkedin_job_details(client: httpx.AsyncClient, job_id: str) -> Optional[dict]`: Fetches HTML from `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{job_id}` and parses `title`, `company`, `locations`, `workplace_type`, and `jd_text`.
- `async def enrich_application(db: AsyncSession, user: User, app: HunterApplication, posting: HunterPosting, client: httpx.AsyncClient) -> bool`:
  Performs single-application enrichment, fit re-scoring, and state transition to `queued`.
- `async def enrich_batch(db: AsyncSession, user: User, application_id: Optional[UUID] = None, limit: int = 20, delay: float = 0.5) -> dict`:
  Main entry point for both API route and CLI script.

`scripts/enrich_hunter_jobs.py` will import these functions directly to avoid duplication.

## 2. API Contract
### Endpoint: `POST /hunter/enrich`
- **Auth**: Staff required (`require_superuser`).
- **Request Body** (`EnrichIn`):
  ```python
  class EnrichIn(BaseModel):
      application_id: Optional[UUID] = None
      limit: Optional[int] = Field(default=20, ge=1, le=50)
  ```
- **Response Body** (`EnrichOut`):
  ```python
  class EnrichOut(BaseModel):
      processed: int
      enriched: int
      failed: int
      message: str
  ```
- **Behavior**:
  - If `application_id` is supplied: enriches that single application (raising 404 if not found or belongs to another user).
  - If `application_id` is None: queries applications belonging to `user.id` where `status == 'needs_input'` joined with `HunterPosting`, ordered by `created_at DESC`, capped at `limit`.
  - For each application, extracts LinkedIn details, updates posting fields, calls `score_fit`, and transitions to `queued`.
  - Returns count of processed, enriched, and failed jobs.

## 3. Frontend Implementation
### `frontend/js/hunter/hunter-api.js`
- Export `enrichJobs({ applicationId, limit } = {})`:
  Calls `POST ${API_BASE}/hunter/enrich`.

### `frontend/js/hunter/hunter-pipeline.js`
- In `renderNextSteps(items)`:
  When `counts.needs_input` > 0, append a secondary action button to `triage`:
  `<button class="admin-btn admin-btn--quiet admin-btn--sm hunter-enrich-all-btn" type="button" id="hunter-enrich-all-btn">`
  with icon `rotate-right` and text `"Auto-fill details"`.
- Click handler:
  1. Sets button to disabled with icon `spinner` and text `"Enriching..."`.
  2. Awaits `enrichJobs({ limit: 20 })`.
  3. If successful, displays feedback (e.g. badge or toast) and calls pipeline reload to refresh the waiting list.
  4. If failed, restores button and displays the error message.

### `frontend/js/hunter/hunter-review.js`
- In `renderNeedsInputSection(app, posting)`:
  If the application is in `needs_input` and has a LinkedIn URL, add an "Auto-fill from LinkedIn" button:
  `<button class="admin-btn admin-btn--quiet hunter-enrich-single-btn" type="button" id="hunter-enrich-single-btn">`
  with icon `rotate-right`.
- Click handler:
  1. Sets button to disabled with text `"Fetching details..."`.
  2. Awaits `enrichJobs({ applicationId: app.id })`.
  3. Reloads review card with `openReview(app.id)` so updated title, description, and fit score are displayed immediately.

## 4. Contract & Testing
- Update `tests/backend/integration/test_frontend_api_contract.py` to add `"/hunter/enrich"` to `HUNTER_PATHS`.
- Add backend unit tests in `tests/backend/unit/test_hunter_enrich.py` covering:
  - Batch enrichment of `needs_input` applications with mocked LinkedIn responses.
  - Single application enrichment by `application_id`.
  - Graceful handling of missing or non-LinkedIn postings.
- Add frontend tests in `frontend/tests/hunter-pipeline.test.js` verifying the "Auto-fill details" button renders when `needs_input` applications exist and triggers `enrichJobs()`.
