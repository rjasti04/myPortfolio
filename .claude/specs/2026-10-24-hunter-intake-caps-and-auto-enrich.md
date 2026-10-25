# Spec: Hunter Daily Intake Caps and Automatic Auto-fill

Intent: `.claude/intents/2026-10-24-hunter-intake-caps-and-auto-enrich.md`
Status: Accepted

## Requirements & Acceptance Criteria
- **R1** Profile exposes `jobs_per_day_searches` and `jobs_per_day_alerts` (1-50, default 10); out of range → 422; DB `CHECK`s mirror it.
- **R2** A board poll creates at most `min(operator − all discovered today, jobs_per_day_searches − board_poll today)` new postings per user per local day.
- **R3** A search with `max_new_per_day` set creates at most that many postings (counted by `postings.search_id`) per local day; a job matching a capped search may still go to another matching, uncapped search.
- **R4** An alert creates at most `min(operator − all discovered today, jobs_per_day_alerts − job_alert today)` new postings.
- **R5** Searches accept `max_new_per_day` (1-50 or `null`) on create and patch; `null` on patch clears it; `SearchOut` returns it.
- **R6** `GET /hunter/discovery/status` items gain `found_today` and `daily_cap` (the search's own cap or null).
- **R7** Profile exposes `auto_enrich_enabled` (default false), `enrich_batch_size` (1-50, default 20), `enrich_retry_minutes` (15-1440, default 60).
- **R8** `POST /hunter/enrich` without `limit` uses `enrich_batch_size`; an explicit `limit` (1-50) wins.
- **R9** A failed enrich increments `applications.enrich_attempts` and sets `enrich_next_at = now + enrich_retry_minutes`; success clears both. An expired posting is closed and not retried.
- **R10** A LinkedIn 429 or 999 ends the batch without counting an attempt for that job; the response has `throttled: true`.
- **R11** With `auto_enrich_enabled`, after each mail-sync pass and each discovery pass the user's LinkedIn `needs_input` jobs with `enrich_attempts < 3` and `enrich_next_at` null or due are enriched, with no count limit, 0.5 s apart.
- **R12** A `hunter-auto-enrich` lifespan loop (skipped under `TESTING`) runs the same sweep every `HUNTER_AUTO_ENRICH_INTERVAL_SECONDS` (default 300, min 60).
- **R13** Manual and automatic runs for one user never overlap (per-user `asyncio.Lock`). Manual runs ignore the attempt ceiling, order by fewest attempts then oldest, and skip closed postings.
- **R14** Profile UI: a "Job intake" group with the five fields; the Auto-fill button sends no `limit`, its label shows the batch size; "Your next steps" shows "Auto-fill is on" when enabled; a throttled answer is shown in words.
- **R15** Searches UI: an optional "Jobs per day" field (blank → `null`); the card shows "N of M today" or "N today".
- **R16** Docs updated where now wrong (`API.md`, `DATABASE.md`, `BACKEND.md`, `CONFIGURATION.md`, `JAVASCRIPT.md`, `README.md` revision count); `check_docs.py --fix` clean.

## Components
- `server/alembic/versions/b2c3d4e5f6a7_hunter_intake_caps_auto_enrich.py` (down `a1b2c3d4e5f6`)
- `server/models/hunter/{profile,posting,application}.py`
- `server/schemas/hunter.py`, `server/services/hunter/{profile,searches?,postings,discovery,mail_sync,enrichment}.py`
- `server/config/settings.py`, `server/main.py`, `server/routes/hunter_routes.py`
- `frontend/js/hunter/{hunter-profile,hunter-pipeline,hunter-api,hunter-searches}.js`

## API Contract
- `GET/PUT /api/hunter/profile`: + `jobs_per_day_searches`, `jobs_per_day_alerts`, `auto_enrich_enabled`, `enrich_batch_size`, `enrich_retry_minutes`.
- `POST/PATCH /api/hunter/searches`, `GET …/searches`: + `max_new_per_day`.
- `GET /api/hunter/discovery/status`: items + `found_today`, `daily_cap`.
- `POST /api/hunter/enrich`: `limit` optional; out + `throttled`.
