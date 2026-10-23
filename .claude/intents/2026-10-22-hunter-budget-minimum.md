# Intent: Hunter daily AI budget minimum and custom cap

Status: Approved

## Persona and problem
Owner, as a Hunter user. The daily AI budget setting in Hunter Profile is restricted to values up to the operator ceiling (`HUNTER_AI_DAILY_CEILING_CENTS`, default $5.00/day). Updating the profile with a budget above $5.00 is rejected with 422 `ai_budget_above_ceiling`. Furthermore, at runtime, `daily_budget_micro` clamps effective spend with `min(profile.ai_daily_budget_usd, ceiling_usd())`, which prevents spending above $5.00 even if stored. The user wants to configure budgets above $5.00 (up to $100.00) in their profile and have that configured budget take effect, and desires a $5.00/day minimum floor on the profile budget setting.

## Goal
A Hunter user can set their daily AI budget between $5.00 and $100.00 per day in Profile. The minimum allowed budget is $5.00/day. The profile update restriction capping values at the operator ceiling is removed so profile budgets up to $100.00 are accepted. At runtime, the budget calculation uses `max(Decimal(profile.ai_daily_budget_usd or 5), ceiling_usd())` so the user's configured budget is honored when above $5.00. Existing profile rows below $5.00 are migrated to $5.00.

## Scope
In:
- Change `hunter.profiles.ai_daily_budget_usd` check constraint from `ai_daily_budget_usd >= 0 AND ai_daily_budget_usd <= 100` to `ai_daily_budget_usd >= 5 AND ai_daily_budget_usd <= 100`.
- Update `server_default` and model default for `ai_daily_budget_usd` to 5.00.
- Create Alembic revision `z9c0d1e2f3a4` (down_revision `y8b9c0d1e2f3`) updating existing profiles where `ai_daily_budget_usd < 5` to `5.00`, altering the column default, and updating the check constraint.
- Update `ProfileIn` and `ProfileFields` in `server/schemas/hunter.py` to enforce `ge=5, le=100`.
- Remove the `if budget > ceiling_usd(): raise unprocessable("ai_budget_above_ceiling")` check in `server/services/hunter/profile.py`.
- Update `daily_budget_micro` in `server/services/hunter/budget.py` to compute `budget = max(Decimal(profile.ai_daily_budget_usd or 5), ceiling_usd())`.
- Update frontend profile UI in `frontend/js/hunter/hunter-profile.js` to set min=5, max=100, and update the help text to reflect $5.00 to $100.00 a day.
- Update documentation and backend/frontend test suites.

Out (non-goals):
- Changing the system operator ceiling setting `HUNTER_AI_DAILY_CEILING_CENTS` (remains 500 cents / $5.00 default).
- Allowing budgets above $100.00 without changing column precision `NUMERIC(6,2)`.
- Modifying BYOK behavior (ADR-030 still bypasses the daily budget ledger).

## Decisions
- **Minimum budget floor is $5.00.** The user chose to set a minimum entry of $5.00/day. This protects automation from stalling due to near-zero budgets.
- **Maximum profile budget is $100.00.** The user chose to keep the current schema/DB ceiling of $100.00 while allowing the full range between $5.00 and $100.00 to be configured.
- **Remove `ai_budget_above_ceiling` restriction.** Profile updates up to $100.00 are allowed by the API regardless of whether the operator ceiling env var is set lower.
- **`daily_budget_micro` uses `max`.** At runtime, `daily_budget_micro` evaluates `max(Decimal(profile.ai_daily_budget_usd or 5), ceiling_usd())`. If the profile is set to $100, it allows $100; if set to $5, it allows $5.
- **Alembic data migration.** Any existing profiles with budget < $5.00 are automatically updated to $5.00 to satisfy the updated constraint.

## Impacted layers
Database (Alembic migration, profile model, check constraint), Backend (schemas, profile update service, budget calculation), Frontend (profile UI number input & hint), Tests (backend budget and profile tests, frontend profile tests), Documentation (`DATABASE.md`, `API.md`).

## Risks
- Higher user budgets allow greater daily Amazon Bedrock expenditure on the system API key. This is the user's explicit intent.
- Existing tests that assert budget rejection above ceiling or test budget=0 need updating to reflect the new $5.00 floor and the removal of the rejection.
