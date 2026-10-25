# Intent: Hunter Daily Intake Caps and Automatic Auto-fill

Status: Accepted

## Persona and problem
Owner, as a Hunter user.
1. "Your next steps" filled with 31 LinkedIn jobs although pace is 1 application per day. Pace caps
   **submissions**; **intake** is only capped by the operator's `HUNTER_DISCOVERY_MAX_NEW_PER_DAY`
   (50, board polls and alerts combined), which the user cannot change.
2. The "Auto-fill details" button processes a fixed 20 jobs per click.
3. Filling LinkedIn jobs needs a click every time.

## Goal
1. Profile caps for new jobs per day, separately for board searches and email alerts (default 10
   each, 1-50), under the operator ceiling, which stays a combined hard limit.
2. An optional per-search cap (1-50, blank = only the Profile cap).
3. A Profile batch size for the manual Auto-fill button (default 20, 1-50).
4. An opt-in automatic Auto-fill (default off): runs right after each mail-sync and discovery pass,
   no count limit, plus a retry sweep at a Profile cadence (15-1440 minutes, default 60) with at most
   3 attempts per job; a LinkedIn 429/999 ends the pass without counting an attempt.

## Scope
In: one Alembic revision, profile/search/application models, schemas, discovery, mail sync,
enrichment, a `hunter-auto-enrich` lifespan loop and setting, Profile, Searches and Home UI,
tests, docs.

Out: polls-per-day limits (the existing poll interval stays); multi-instance locking (ADR-012);
any new third-party origin in the SPA.

## Decisions
- "Searches per day" means new jobs captured per day, not polls.
- Separate caps for searches and alerts; defaults 10 / 10 change behaviour on deploy, by request.
- Auto-fill keeps running when "Check for new jobs" is off: it only fills jobs the user has.
- Manual runs ignore the 3-attempt ceiling; automatic runs respect it.
- Manual and automatic runs for one user never overlap (in-process lock, single instance).

## Impacted layers
Database, Backend, Frontend, Documentation.
