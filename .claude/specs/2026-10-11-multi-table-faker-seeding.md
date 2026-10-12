# Technical Specification: Multi-Table Relational Seeding with Faker & Dev API Endpoint

**Related Intent**: [.claude/intents/2026-10-11-multi-table-faker-seeding.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-10-11-multi-table-faker-seeding.md)  
**Target Audience**: Owner (Local Development, Supabase Testing)

---

## Requirements & Acceptance Criteria

- **R1**: A multi-table relational seeder service (`server/services/seeder.py`) populates all 8 tables (`users`, `user_sessions`, `user_activity_events`, `refresh_tokens`, `one_time_tokens`, `password_history`, `ai_conversations`, `audit_events`) in strict topological order without foreign key constraint violations.
- **R2**: A FastAPI endpoint `POST /api/dev/seed` accepts configurable counts (`user_count`, `sessions_per_user`, `events_per_session`, etc.), executes the seeder against the injected `AsyncSession`, and returns a detailed summary of inserted rows.
- **R3**: The `POST /api/dev/seed` endpoint is strictly guarded against execution in production: if `ENVIRONMENT == "production"` or `APP_ENV == "production"`, it immediately returns `403 Forbidden` and performs no database writes.
- **R4**: A standalone CLI script (`scripts/seed_mock_data.py`) imports the seeder service and `AsyncSessionLocal`, accepting CLI arguments (`--users`, `--sessions`, `--events`), for headless local database seeding.
- **R5**: If the optional `faker` library is not installed in a runtime environment, importing `server.main` does not fail (graceful import / lazy loading of seeder route and service).

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Backend API (`server/routes/dev_routes.py`, `server/services/seeder.py`, `server/main.py`)
  - [x] Scripts (`scripts/seed_mock_data.py`)
  - [ ] Database Schema (No alterations to existing SQLAlchemy models or migrations)
  - [ ] Frontend SPA (None)

---

## 2. API Contract & Schemas

### Route: `POST /api/dev/seed`
- **Authentication**: Deliberately open in local development; strictly disabled in production (`403 Forbidden`).
- **Request Model**:
  ```python
  class SeedRequest(BaseModel):
      user_count: int = Field(default=5, ge=1, le=100)
      sessions_per_user: int = Field(default=2, ge=1, le=20)
      events_per_session: int = Field(default=4, ge=1, le=50)
      conversations_per_user: int = Field(default=2, ge=0, le=20)
  ```
- **Response Model**:
  ```python
  class SeedResponse(BaseModel):
      status: str = "success"
      counts: dict[str, int]
      duration_ms: float
  ```
- **Error Responses**:
  - `403 Forbidden`: `{"detail": "Seeding is disabled in production environments."}`
  - `422 Unprocessable Entity`: Validation failure on input counts.
  - `500 Internal Server Error`: Seeding or database error.

---

## 3. Database Schema & Migration Plan
- **Model Modifications**: None. Reuses existing models from `server.models`:
  - `User` (`users`)
  - `UserSession` (`user_sessions`)
  - `UserActivityEvent` (`user_activity_events`)
  - `RefreshToken` (`refresh_tokens`)
  - `OneTimeToken` (`one_time_tokens`)
  - `PasswordHistory` (`password_history`)
  - `AIConversation` (`ai_conversations`)
  - `AuditEvent` (`audit_events`)
- **Topological Insertion Sequence**:
  1. `users` (primary entities, password hashed with `get_password_hash`)
  2. `password_history`, `refresh_tokens`, `one_time_tokens`, `ai_conversations` (FK -> `users.id`)
  3. `user_sessions` (FK -> `users.id`)
  4. `user_activity_events` (FK -> `user_sessions.session_id`)
  5. `audit_events` (FK -> `actor_user_id` / `subject_user_id`)

---

## 4. Frontend Implementation & DOM Contract
None (backend only).

---

## 5. Security & Rate Limiting Review
- **Environment Isolation**: Production safeguard checks `ENVIRONMENT` and `APP_ENV`. If set to `production`, `HTTPException(status_code=403)` is raised before any DB query executes.
- **No Sensitive Leakage**: Mock passwords use a standard test hash; real secrets are never accepted or emitted.
- **Batching & Constraints**: Upper limits on payload counts (`le=100` users) prevent memory exhaustion during a single HTTP request.

---

## 6. Verification & Test Plan

| Requirement ID | Test / Verification Method | Expected Outcome |
| :--- | :--- | :--- |
| **R1** | `tests/backend/unit/test_seeder.py::test_seed_entire_database` | All 8 tables populated, zero foreign key errors, referential integrity intact |
| **R2** | `tests/backend/integration/test_dev_seed_route.py::test_seed_endpoint_success` | Returns HTTP 200 with JSON counts matching requested entities |
| **R3** | `tests/backend/integration/test_dev_seed_route.py::test_seed_endpoint_forbidden_in_production` | With `ENVIRONMENT=production`, returns HTTP 403 Forbidden |
| **R4** | CLI dry-run / unit check | `python scripts/seed_mock_data.py --help` runs without import error |
| **R5** | Import test without Faker | `server.main` imports cleanly regardless of environment |

### Automated Quality Gates
```bash
# Backend lint
ruff check server tests scripts

# Backend tests
PYTHONPATH=. pytest tests/backend/unit/test_seeder.py tests/backend/integration/test_dev_seed_route.py

# Documentation check
python3 scripts/check_docs.py --fix --show-tokens
```

---

## Delivery Plan

1. **Step 1: Install & Configure Faker Dependency**
   - Install `faker` in local virtual environment `server/.venv`.
   - Files: `server/requirements-dev.in` (add `faker>=24.0.0`).
   - Closes: R5 foundation.

2. **Step 2: Relational Seeder Service**
   - Create `server/services/seeder.py` implementing `seed_entire_database(session, config)`.
   - Files: `server/services/seeder.py`.
   - Closes: R1.

3. **Step 3: FastAPI Dev Router**
   - Create `server/routes/dev_routes.py` and register it conditionally in `server/main.py`.
   - Files: `server/routes/dev_routes.py`, `server/main.py`.
   - Closes: R2, R3.

4. **Step 4: Standalone CLI Seeding Script**
   - Create `scripts/seed_mock_data.py` with argument parsing and async runner.
   - Files: `scripts/seed_mock_data.py`.
   - Closes: R4.

5. **Step 5: Automated Tests & Verification**
   - Add unit tests for `seeder.py` and integration tests for `/api/dev/seed`.
   - Files: `tests/backend/unit/test_seeder.py`, `tests/backend/integration/test_dev_seed_route.py`.
   - Run test suite and ruff checks.
