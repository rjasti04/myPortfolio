# Technical Specification: Hunter Audit Fixes

**Related Intent**: `.claude/intents/2026-10-25-hunter-audit-fixes.md`
**Target Audience**: Owner / Work Sample

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Backend API & Services:
    - `server/services/hunter/autopilot.py`
    - `server/services/hunter/applications.py`
    - `server/services/hunter/states.py`
    - `server/services/hunter/step_up.py`
    - `server/services/hunter/vault.py`
    - `server/services/hunter/mail_sync.py`
    - `server/services/hunter/enrichment.py`
  - [x] Database Schema & Models:
    - `server/models/hunter/application.py`
    - `server/alembic/versions/c3d4e5f6a7b8_hunter_application_user_status_changed_idx.py`
  - [x] Frontend SPA:
    - `frontend/hunter.html`
    - `frontend/js/hunter/hunter.js`
    - `frontend/js/hunter/hunter-pipeline.js`
    - `frontend/js/hunter/hunter-stepup.js`

---

## 2. API Contract & Service Layer Fixes

### 2.1 Autopilot `ai_busy` Handling (BUG-H01)
- In `server/services/hunter/states.py`:
  Add `"queued"` to `TRANSITIONS["tailoring"]`:
  ```python
  "tailoring": frozenset({"ready_for_review", "needs_input", "failed", "queued"}),
  ```
- In `server/services/hunter/applications.py`:
  Update `tailor_application` signature:
  `async def tailor_application(db: AsyncSession, user: User, application_id, data: TailorIn, *, is_autopilot: bool = False)`
  When catching `budget.REFUSED` where `reason == "ai_busy"`:
  If `is_autopilot`:
  Transition `application` from `"tailoring"` back to `"queued"`:
  ```python
  if is_autopilot and reason == "ai_busy":
      await pipeline.transition(db, application, "queued", actor="system")
      await db.commit()
  else:
      await _block(db, application, reason)
  ```
- In `server/services/hunter/autopilot.py`:
  Pass `is_autopilot=True` when invoking `tailor_application`.
  In `tailor_queued`, also include stranded applications in `needs_input` where `block_reason == "ai_busy"`:
  ```python
  (HunterApplication.status == "queued") | ((HunterApplication.status == "needs_input") & (HunterApplication.block_reason == "ai_busy"))
  ```

### 2.2 Mandatory 2FA for Staff Step-Up (SEC-M04)
- In `server/services/hunter/step_up.py:grant_step_up`:
  ```python
  if not user.is_totp_enabled:
      raise HTTPException(
          status_code=status.HTTP_403_FORBIDDEN,
          detail="totp_required_for_step_up",
      )
  ```
- In `frontend/js/hunter/hunter-stepup.js`:
  Handle `totp_required_for_step_up` with a clear user prompt indicating that 2FA must be configured in Account Settings.

### 2.3 Vault Export Batch Loading & Rate Limiting (PERF-M01 & SEC-M02)
- In `server/services/hunter/vault.py`:
  - Define `EXPORT_EVENT = "hunter.vault.exported"` and `HUNTER_VAULT_EXPORTS_PER_HOUR = 5`.
  - Add helper `_exports_in_last_hour(db: AsyncSession, user: User) -> int`.
  - At the start of `export_csv`:
    ```python
    if await _exports_in_last_hour(db, user) >= HUNTER_VAULT_EXPORTS_PER_HOUR:
        raise too_many("export_rate_limited")
    ```
  - Batch load current secrets:
    ```python
    account_ids = [a.id for a in accounts]
    current_secrets: dict[uuid.UUID, HunterPortalSecret] = {}
    if account_ids:
        secrets = (
            await db.execute(
                select(HunterPortalSecret).where(
                    HunterPortalSecret.user_id == user.id,
                    HunterPortalSecret.account_id.in_(account_ids),
                    HunterPortalSecret.kind == "password",
                    HunterPortalSecret.status == "current",
                )
            )
        ).scalars().all()
        current_secrets = {s.account_id: s for s in secrets}
    ```
    And use `current_secrets.get(account.id)` inside the loop, reducing $N+1$ queries to 1 single query.

### 2.4 Mail Sync Connection Refresh on Rollback (REL-M03)
- In `server/services/hunter/mail_sync.py:_ingest_alert`:
  In the `except Exception as exc:` block:
  ```python
  await db.rollback()
  await db.refresh(user)
  if connection is not None:
      await db.refresh(connection)
  ```

### 2.5 Enrichment Locks Lifecycle (LEAK-L02)
- In `server/services/hunter/enrichment.py`:
  In `enrich_batch`'s `finally:` block:
  ```python
  finally:
      lock.release()
      if not lock.locked():
          _user_locks.pop(user.id, None)
  ```

---

## 3. Database Schema & Migration Plan
- Table: `hunter.applications` in `server/models/hunter/application.py`.
- Add compound index:
  `Index("ix_hunter_applications_user_status_changed", "user_id", "status_changed_at")`
- Alembic Migration:
  - Revision ID: `c3d4e5f6a7b8`
  - Revises: `b2c3d4e5f6a7`
  - Message: `hunter_application_user_status_changed_idx`
  - Forward: `op.create_index('ix_hunter_applications_user_status_changed', 'applications', ['user_id', 'status_changed_at'], schema='hunter')`
  - Backward: `op.drop_index('ix_hunter_applications_user_status_changed', table_name='applications', schema='hunter')`

---

## 4. Frontend DOM Contract & Compatibility (UI-L03)
- In `frontend/hunter.html`:
  Provide `id="kpi-employer"` on the With Employers tile (while keeping `id="kpi-interviews"` alias or dual support):
  ```html
  <span class="hunter-kpi-value" id="kpi-employer" data-kpi="employer">—</span>
  ```
- In `frontend/js/hunter/hunter-pipeline.js` and `frontend/js/hunter/hunter.js`:
  Support both `kpi-employer` and `kpi-interviews` so that existing tests and markup remain unbroken.

---

## 5. Security & Rate Limiting Review
- [x] Step-up endpoint requires configured TOTP; avoids single-factor bypass.
- [x] Vault CSV export rate-limited to 5 exports per hour per user.
- [x] Audit events logged for both reveal and export.
- [x] No changes to inline scripts in `index.html`; CSP hashes maintained.

---

## 6. Verification & Test Plan
```bash
# Frontend
npm run lint
npm test

# Backend
server/.venv/bin/ruff check server tests
PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_hunter_*.py
PYTHONPATH=. server/.venv/bin/pytest tests/backend/integration/test_hunter_*.py

# Database & Alembic
PYTHONPATH=. server/.venv/bin/alembic -c server/alembic.ini check

# Documentation & Hashes
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

---

## 7. Assumptions
1. Autopilot transient `ai_busy` recovery should re-queue applications so subsequent passes retry without manual user intervention.
2. Step-up requires TOTP setup for staff users. Test helpers in `tests/backend/hunter_helpers.py` will configure TOTP on created test accounts so integration tests pass.
3. Vault export rate limit is 5 per hour, sharing the same hourly window semantics as password reveals.
