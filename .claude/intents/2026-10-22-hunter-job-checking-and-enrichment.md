# Intent: Hunter Job Checking Master Toggle and Job Enrichment Script

Status: Proposed

## Persona and problem
Owner, as a Hunter user.
1. The user has 50 LinkedIn applications stranded in `needs_input` status with titles like `Job at www.linkedin.com` and missing job descriptions because LinkedIn's bot mitigations (HTTP 999 / authwall) intentionally prevented unauthenticated server-side fetching when email alerts were ingested. Manually visiting, copying, and pasting titles and job descriptions for dozens of jobs into each card is tedious and repetitive.
2. The user wants a master ON/OFF toggle in their Hunter Profile ("Check for new jobs"). When this toggle is turned OFF, Hunter should not check for or ingest any new jobs from email alerts or board discovery passes, allowing the user to completely freeze new job ingestion without pausing in-progress applications.

## Goal
1. Deliver a robust CLI script `scripts/enrich_hunter_jobs.py` that connects to the database, queries pending `needs_input` LinkedIn applications, fetches the job title, company name, location/workplace type, and complete job description from LinkedIn's guest posting endpoint (using local residential HTTP requests with standard browser headers), scores the fit, updates the postings and applications, and transitions them from `needs_input` to `queued`.
2. Add a master toggle `job_checking_enabled` to Hunter Profile:
   - Database: Add column `job_checking_enabled` (`Boolean`, default True) to `hunter.profiles` via an Alembic migration (`a1b2c3d4e5f6`, down_revision `z9c0d1e2f3a4`).
   - Backend: Expose `job_checking_enabled` in `ProfileIn` and `ProfileOut` schemas, update `server/services/hunter/profile.py`.
   - Ingestion Gates:
     - `server/services/hunter/mail_sync.py`: In `_ingest_alert`, skip alert link ingestion if `profile.job_checking_enabled` is False.
     - `server/services/hunter/discovery.py`: In `interests()` and `poll_now()`, ignore users or refuse poll requests when `profile.job_checking_enabled` is False.
   - Frontend: In `frontend/js/hunter/hunter-profile.js`, add a dedicated master toggle field ("Check for new jobs") in the Profile form that persists to `job_checking_enabled`.

## Scope
In:
- `scripts/enrich_hunter_jobs.py` CLI script supporting `--dry-run`, `--limit`, `--delay`, and detailed progress output.
- Database migration `server/alembic/versions/a1b2c3d4e5f6_hunter_job_checking_toggle.py`.
- Schema changes in `server/schemas/hunter.py`.
- Model update in `server/models/hunter/profile.py`.
- Service updates in `server/services/hunter/profile.py`, `server/services/hunter/mail_sync.py`, and `server/services/hunter/discovery.py`.
- Frontend Profile UI in `frontend/js/hunter/hunter-profile.js`.
- Frontend/backend tests and documentation updates (`README.md`, `docs/DATABASE.md`, `docs/API.md`).

Out:
- Scraping authenticated LinkedIn pages behind user login credentials (not needed; public guest endpoint provides full structured job posting data without login).
- Third-party scraping services or API subscription dependencies (all logic runs locally with zero external paid APIs).

## Decisions
- **LinkedIn guest endpoint with clean regex parsing:** Uses `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{id}` with desktop User-Agent from the user's local IP, which succeeds with HTTP 200 and provides complete HTML with title, company, and JD markup.
- **Master toggle in Profile:** Named `job_checking_enabled` (boolean, default True). When False, stops automated alert ingestion in `mail_sync.py` and stops board discovery polling in `discovery.py`. Direct user shares/pastes remain unaffected.
- **Alembic migration:** Clean single head `a1b2c3d4e5f6` revising `z9c0d1e2f3a4`.

## Impacted layers
Database (migration, profile model), Backend (schemas, profile service, mail_sync alert handler, discovery interests/poll_now), Frontend (profile UI toggle), Scripts (new enrichment script), Documentation (`README.md`, `DATABASE.md`, `API.md`).
