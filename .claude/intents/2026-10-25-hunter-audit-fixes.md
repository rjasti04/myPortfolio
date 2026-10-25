# Intent: Hunter Audit Fixes - Autopilot Reliability, Vault Rate Limiting & N+1, Staff Step-Up 2FA, and Session Integrity

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Hunter is a daily staff copilot; stability, unattended autopilot, security, and resource protection)
- **Problem Statement**:
  A full audit of the Hunter subsystem (`AUDIT.md`) identified concrete operational, security, and performance findings:
  1. **Autopilot Stranding (BUG-H01)**: When transient AI concurrency limits (`ai_busy`) occur in the background, autopilot transitions applications to `needs_input`, permanently halting automated copilot processing.
  2. **Staff Step-Up 2FA Bypass (SEC-M04)**: `grant_step_up` previously only checked TOTP `if user.is_totp_enabled`, allowing a staff member without 2FA configured to step up using single-factor password authentication alone.
  3. **Vault Export N+1 and Rate Limiting (PERF-M01 & SEC-M02)**: Vault CSV export executed $O(N)$ database queries in a loop and lacked hourly rate limiting, unlike single-credential reveal.
  4. **Mail Sync Connection Invalidation (REL-M03)**: `_ingest_alert` rolled back on link errors and refreshed `user`, but failed to refresh `connection`, leaving an expired instance before cursor update.
  5. **Missing Compound Index (PERF-L01)**: The main application table lacked `(user_id, status_changed_at)` indexing for unfiltered pipeline listings.
  6. **Unbounded Lock Accumulation (LEAK-L02)**: In-memory `_user_locks` in `enrichment.py` retained `asyncio.Lock` objects permanently.
  7. **KPI Element Consistency (UI-L03)**: DOM identifier `#kpi-interviews` represented "With Employers" aggregates.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks or component layers.
  - ADR-016: Zero third-party asset requests.
  - ADR-027 / ADR-028: Hunter isolation, KMS envelope encryption context integrity, unprivileged browser worker.
  - Alembic: Schema changes must be accompanied by an Alembic migration tested for forward and backward compatibility.
- **Explicit Non-Goals**:
  - No new external ATS vendor adapters in this fix pass.
  - No alteration of anonymous endpoints (`POST /chat`, `POST /sessions`).
  - No architectural changes to broker IPC or worker subprocess execution.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `server/.venv/bin/ruff check server tests` && `PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_hunter_*.py tests/backend/integration/test_hunter_*.py`
- [x] **Database**: `PYTHONPATH=. server/.venv/bin/alembic -c server/alembic.ini check`
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Autopilot State Transitions**: Re-queuing on `ai_busy` must only occur when running under background automation, ensuring manual interactive calls still receive immediate feedback.
- **2FA Enforcement**: Enforcing TOTP on `grant_step_up` requires test helpers to seed valid TOTP secrets on created accounts and verify TOTP codes cleanly.
- **Database Performance**: Adding compound index `ix_hunter_applications_user_status_changed` accelerates index-ordered reads with minimal write overhead.
