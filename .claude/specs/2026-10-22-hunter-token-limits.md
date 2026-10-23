# Spec: Hunter parse and tailoring token limits

Intent: `.claude/intents/2026-10-22-hunter-token-limits.md`
Status: Approved

## Requirements & Acceptance Criteria
- **R1** `tailor.TAILOR_MAX_TOKENS == 8000`. Check: a pytest asserts the value.
- **R2** If `tailor.assemble` receives `sources: null` or `bullets: null`, it
  builds a resume and does not raise `TailoringRejected`. A non-dict answer
  still raises it. Check: pytest.
- **R3** `hunter.profiles` gets nullable integer columns `parse_max_tokens` and
  `tailor_max_tokens` in one Alembic revision whose down_revision is
  `x7a8b9c0d1e2`. `alembic check` reports no drift and there is a single head.
  Check: the alembic gate.
- **R4** `PUT` profile accepts `parse_max_tokens` and `tailor_max_tokens` as
  integers from 1000 to 32000, or null. A value outside that range returns 422.
  `GET` profile returns both. Check: pytest via httpx.
- **R5** A single helper, `budget.effective_max_tokens(profile, kind,
  own_key_active)`, returns the code default when the stored value is null.
  Otherwise it returns the value clamped to 1000 to 8192 on the System key, or
  1000 to 32000 on an own key. Check: a parametrised pytest.
- **R6** The parse (`documents.py:603,609`), tailoring (`applications.py:361,365`)
  and autopilot pre-check (`autopilot.py:265`) all use the helper for both
  `max_tokens` and `estimate_micro`. Check: pytest with a stubbed
  `converse_json` asserts that the `max_tokens` passed equals the clamped
  profile value.
- **R7** The Profile tab shows two optional number inputs with labels, help text
  naming the defaults and ceilings, and `min`/`max` attributes. Leaving a field
  blank sends null. Check: `npm test` jsdom test.
- **R8** ADR-031 is recorded and ADR-030's status line notes the narrowing.
  `docs/DATABASE.md` and `docs/API.md` are updated. Check: `check_docs.py`.

## 1. Components
`server/services/hunter/{tailor,documents,applications,autopilot,budget}.py`,
`server/models/hunter/profile.py`, `server/schemas/hunter.py`, a new Alembic
revision, `frontend/js/hunter/hunter-profile.js` and its test.

## 2. API contract
The existing profile route keeps its current guard, `get_current_user` with the
Hunter staff check, and gains two optional integer fields. No new endpoint.

## 3. Data & migration
Two nullable `Integer` columns are added. No backfill, because null means the
default. The downgrade drops both columns.

## 4. Frontend/DOM
Use the existing Profile form idiom and set values with `textContent` only. No
new origins.

## 5. Security
A user-controlled value reaches a Bedrock request. The server clamps it at two
points: Pydantic bounds when it is saved, and the helper at call time. On the
System key the budget estimate follows the clamped value, so spend stays
metered. Run `security-reviewer` on the diff.

## 6. Verification map
R1, R2, R5, R6 → `PYTHONPATH=. pytest`. R3 → `alembic check`. R4 → pytest.
R7 → `npm test`, `npm run lint`. R8 → `check_docs.py`. All of them →
`ruff check server tests`.

## Delivery plan
1. `backend-implementer`: R1, R2 and R5 (tailor.py, budget.py and tests).
2. `backend-implementer`: R3, R4 and R6 (model, migration, schemas, documents,
   applications, autopilot and tests). Must find how `run_metered` resolves the
   active key, so the helper knows whether an own key is in use.
3. `frontend-implementer`: R7 (hunter-profile.js and its test).
4. `docs-implementer`: R8 (ADR.md, DATABASE.md, API.md).
5. Orchestrator: run the gates, then `security-reviewer`, then `verify`.
