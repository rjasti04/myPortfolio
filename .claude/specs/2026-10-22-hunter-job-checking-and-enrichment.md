# Spec: Hunter Job Checking Master Toggle and Job Enrichment Script

Intent: `.claude/intents/2026-10-22-hunter-job-checking-and-enrichment.md`
Status: Proposed

## Requirements & Acceptance Criteria
- **R1** `scripts/enrich_hunter_jobs.py` queries `hunter.applications` and `hunter.postings` where `status == 'needs_input'` and `target == 'linkedin'` (or explicitly requested application ID). For each, it requests `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{external_id}` with standard browser headers, extracts `title`, `company`, and `jd_text`, updates `posting` fields (`title`, `company`, `company_key`, `jd_text`, `jd_sha256`, `jd_source="enrichment_script"`, `resolution_state="resolved"`), re-scores application fit, transitions the application from `needs_input` to `queued` (or unblocks it), and logs progress. Supports `--dry-run`, `--limit`, `--delay`, `--app-id`. Check: dry-run and execution tests.
- **R2** `hunter.profiles` table includes a new column `job_checking_enabled` (`Boolean`, not null, default `true`, server_default `sa.true()`). One Alembic revision (`a1b2c3d4e5f6`, down_revision `z9c0d1e2f3a4`) adds the column with schema-aware check (Postgres vs SQLite) and downgrade support. Check: `alembic check` and migration upgrade/downgrade.
- **R3** `server/schemas/hunter.py`: `ProfileFields` has optional `job_checking_enabled: Optional[bool] = None`, `ProfileIn` inherits it, `ProfileOut` exposes `job_checking_enabled: bool = True`. Check: Pydantic validation tests.
- **R4** `server/services/hunter/profile.py`: `to_out(profile)` includes `job_checking_enabled=bool(profile.job_checking_enabled)`. `update()` updates `profile.job_checking_enabled` when included in data. Check: `pytest` profile tests.
- **R5** `server/services/hunter/mail_sync.py`: `_ingest_alert` checks `profile.job_checking_enabled`. If False, it logs `hunter_mail_job_checking_disabled` and returns `ProcessResult("ignored_job_checking_disabled", "job_alert")` without inserting postings or applications. Check: `pytest` mail_sync tests.
- **R6** `server/services/hunter/discovery.py`: `interests()` excludes users where `profile.job_checking_enabled is False`. `poll_now()` refuses manual poll with conflict `job_checking_disabled` if `profile.job_checking_enabled` is False. Check: `pytest` discovery tests.
- **R7** `frontend/js/hunter/hunter-profile.js`: In the Profile form ("How Hunter works" section), renders a master toggle field for `job_checking_enabled` ("Check for new jobs") with clear hint text. Serializes `job_checking_enabled` in form `payload()`. Check: `npm test` frontend tests.
- **R8** Tests: Backend unit/integration tests verify `job_checking_enabled` behavior across profile update, `mail_sync`, and `discovery`. Frontend tests in `frontend/tests/hunter-profile.test.js` verify toggle rendering and payload serialization. Check: `pytest` and `npm test`.
- **R9** Documentation: Update `README.md` (27 Alembic revisions, single head `a1b2c3d4e5f6`), `docs/DATABASE.md`, `docs/API.md`, and run `python3 scripts/check_docs.py --fix --show-tokens`.

## 1. Components
- `scripts/enrich_hunter_jobs.py`
- `server/models/hunter/profile.py`
- `server/alembic/versions/a1b2c3d4e5f6_hunter_job_checking_toggle.py`
- `server/schemas/hunter.py`
- `server/services/hunter/profile.py`
- `server/services/hunter/mail_sync.py`
- `server/services/hunter/discovery.py`
- `frontend/js/hunter/hunter-profile.js`
- `docs/DATABASE.md`, `docs/API.md`, `README.md`

## 2. API Contract
`GET /api/hunter/profile` -> returns `job_checking_enabled: bool`.
`PUT /api/hunter/profile` -> accepts `job_checking_enabled: bool`.

## 3. Data & Migration
Alembic revision `a1b2c3d4e5f6`:
- `op.add_column('profiles', sa.Column('job_checking_enabled', sa.Boolean(), nullable=False, server_default=sa.true()), schema='hunter' if not is_sqlite else None)`
- Downgrade: `op.drop_column('profiles', 'job_checking_enabled', schema='hunter' if not is_sqlite else None)`

## 4. Frontend / DOM
- Label: `Check for new jobs (Master switch)`
- Input: Checkbox / Switch `name="job_checking_enabled"`
- Hint: `When ON, Hunter ingests new jobs from email alerts and board discovery. When OFF, automatic job checking is stopped.`

## 5. Verification Map
- R1 -> run `scripts/enrich_hunter_jobs.py --dry-run` and tests
- R2, R3, R4, R5, R6, R8 -> `PYTHONPATH=. pytest`
- R7, R8 -> `npm test`, `npm run lint`
- R9 -> `python3 scripts/check_docs.py --fix --show-tokens`
- All -> `ruff check server tests`
