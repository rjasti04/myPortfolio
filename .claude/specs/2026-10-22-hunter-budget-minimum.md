# Spec: Hunter daily AI budget minimum and custom cap

Intent: `.claude/intents/2026-10-22-hunter-budget-minimum.md`
Status: Approved

## Requirements & Acceptance Criteria
- **R1** `hunter.profiles` check constraint `ck_hunter_profiles_ai_budget` is updated to `ai_daily_budget_usd >= 5 AND ai_daily_budget_usd <= 100`. Model default and server_default are updated to `5.00`. One Alembic revision (`z9c0d1e2f3a4`, down_revision `y8b9c0d1e2f3`) updates existing profiles with `ai_daily_budget_usd < 5` to `5.00`, drops/recreates the check constraint, and alters the column server default. Single head confirmed. Check: `alembic heads` and schema tests.
- **R2** `ProfileFields` and `ProfileIn` in `server/schemas/hunter.py` constrain `ai_daily_budget_usd` with `ge=5, le=100`. A value below 5 or above 100 returns 422. A value between 5 and 100 returns 200. Check: pytest via httpx.
- **R3** `update()` in `server/services/hunter/profile.py` drops the check `if budget > ceiling_usd(): raise unprocessable("ai_budget_above_ceiling")`. Budget values up to 100.00 are accepted and saved. Check: pytest.
- **R4** `daily_budget_micro` in `server/services/hunter/budget.py` computes `budget = max(Decimal(profile.ai_daily_budget_usd or 5), ceiling_usd())`. Check: unit pytest verifying that profile budgets above 5 (e.g. 10.00, 50.00, 100.00) return their full micro-dollar equivalent and at least 5,000,000 micro-USD.
- **R5** The Profile tab in `frontend/js/hunter/hunter-profile.js` renders the `ai_daily_budget_usd` number input with `min="5"`, `max="100"`, `step="0.01"`, and updated hint text ($5.00 to $100.00 a day). Check: `npm test` jsdom test.
- **R6** All existing tests expecting budget=0 or expecting `ai_budget_above_ceiling` rejection are updated to the new contract, and all backend/frontend tests pass. Check: `pytest` and `npm test`.
- **R7** Documentation updated (`README.md` Alembic count, `docs/DATABASE.md`, `docs/API.md`) and `python3 scripts/check_docs.py --fix --show-tokens` passes with no drift.

## 1. Components
`server/models/hunter/profile.py`, `server/schemas/hunter.py`, `server/services/hunter/profile.py`, `server/services/hunter/budget.py`, `server/alembic/versions/z9c0d1e2f3a4_hunter_budget_minimum.py`, `frontend/js/hunter/hunter-profile.js`, `frontend/tests/hunter-profile.test.js`, and backend budget/profile test suites.

## 2. API Contract
`PUT /api/hunter/profile`:
- `ai_daily_budget_usd`: numeric, minimum 5.00, maximum 100.00.
- Rejection codes: 422 Unprocessable Entity if `< 5.00` or `> 100.00`.
- 422 `ai_budget_above_ceiling` is retired.

## 3. Data & Migration
Alembic revision `z9c0d1e2f3a4`:
- `UPDATE hunter.profiles SET ai_daily_budget_usd = 5.00 WHERE ai_daily_budget_usd < 5.00;`
- Drop old check constraint `ck_hunter_profiles_ai_budget`.
- Create new check constraint `ck_hunter_profiles_ai_budget` (`ai_daily_budget_usd >= 5 AND ai_daily_budget_usd <= 100`).
- Alter column server default to `'5.00'`.
- Downgrade restores the default to `'1.00'` and constraint to `>= 0`.

## 4. Frontend/DOM
- Input: `number("ai_daily_budget_usd", Number(profile.ai_daily_budget_usd).toFixed(2), 5, 100, "0.01")`.
- Hint text: `What Hunter may spend on AI each day ($5.00 to $100.00 a day).`.

## 5. Security & Cost
User can raise their daily budget up to $100.00/day on the system Bedrock key. Spend remains capped at $100.00/day max by the database constraint, and background tasks continue to yield 2 slots to live visitor chat.

## 6. Verification Map
R1, R2, R3, R4, R6 → `PYTHONPATH=. pytest`.
R5, R6 → `npm test`, `npm run lint`.
R7 → `check_docs.py`.
All → `ruff check server tests`.
