# Intent: Multi-Table Relational Seeding with Faker & Dev API Endpoint

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [ ] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, local testing, personal utility)
- **Problem Statement**:
  When developing locally with Supabase/PostgreSQL, the database starts empty or requires manual SQL queries to test dashboards, chat logs, analytics events, and user management. There is no automated, relational mock data generator that respects foreign keys and table constraints across all tables (`users`, `user_sessions`, `user_activity_events`, `refresh_tokens`, `one_time_tokens`, `password_history`, `ai_conversations`, `audit_events`).

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Backend-only addition; no impact on frontend vanilla ES module tier.
  - ADR-016: Zero third-party asset requests.
  - ADR-021: Dependencies in `server/requirements-dev.in` must be resolvable. In production or test environments where `faker` is omitted, the application must not crash on import.
  - Security / Environment Guard: Dev seeding routes must be disabled in production (`ENVIRONMENT=production` or `APP_ENV=production`).
- **Explicit Non-Goals**:
  - Not for production data generation or production migrations.
  - Not replacing Alembic migrations or altering existing schema definitions.
  - Client-side mock generation in the browser.

## 3. Impacted Layer Matrix & Quality Gates
Determine impacted layers and execute matching quality gates:

- [ ] **Frontend**: None
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database**: No schema changes (`PYTHONPATH=. alembic check` remains clean)
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Security / Accidental Production Exposure**:
  - *Risk*: A dev endpoint running in production could inject arbitrary mock data.
  - *Mitigation*: The dev route returns `403 Forbidden` if `os.getenv("ENVIRONMENT") == "production"`. It is also mounted conditionally or guarded by an environment check.
- **Dependency Drift / Missing Module**:
  - *Risk*: If `faker` is imported at top level in `server/main.py`, environments without `faker` installed could fail to boot.
  - *Mitigation*: Lazy import or include in dev dependencies (`requirements-dev.in`). Keep seeder service imports inside the dev route / script.
- **Foreign Key Violation**:
  - *Risk*: Inserting child rows before parent rows fails with FK constraint error.
  - *Mitigation*: Seed strictly in topological dependency order:
    1. `users`
    2. Dependent user tables: `user_sessions`, `refresh_tokens`, `one_time_tokens`, `password_history`, `ai_conversations`
    3. Dependent session tables: `user_activity_events`
    4. System tables: `audit_events` (referencing users)

## 5. Goal & Scope
- **Goal**: Provide a flexible relational seeder that populates all 8 PostgreSQL tables in Supabase with realistic data via both a FastAPI endpoint (`POST /api/dev/seed`) and a standalone CLI script (`scripts/seed_mock_data.py`).
- **Scope**:
  - Multi-table seeder service module in `server/services/seeder.py`.
  - Dev API router in `server/routes/dev_routes.py` mounted in `server/main.py`.
  - Standalone script `scripts/seed_mock_data.py`.
  - Unit/integration tests verifying foreign key integrity, environment guards, and seeder behavior.
