# Spec: Remove AI Budget, Token Ceilings & Daily Call Caps

Status: Approved

## 1. Context & Architecture
Currently, both portfolio `/chat` and Hunter features enforce strict financial, token, and call count limits:
- `/chat` limits responses to 250 output tokens, 12 req/min rate limit, and 5 concurrent streaming slots.
- Hunter meters Bedrock calls through a daily dollar budget (`ai_daily_budget_usd`, default $5.00), rejecting calls with 429 when exhausted.
- Hunter restricts output tokens per call (parse 8,000, tailor 8,000, briefs 3,000, prep 1,500/800, translate 4,000, linkedin 4,000).
- Hunter caps daily calls per user on briefs (10), prep sessions (10), translations (20), and mail classification (50).

This specification defines the unconstrained AI execution architecture while keeping telemetry and pacing safety intact.

## 2. Technical Contracts & Changes

### 2.1 Settings & Concurrency
- In `server/config/settings.py`:
  - `CHAT_RATE_LIMIT_PER_MINUTE = _env_int("CHAT_RATE_LIMIT_PER_MINUTE", 60)`
- In `server/config/bedrock.py`:
  - `MAX_CONCURRENT_CHAT_STREAMS = 8`
- In `server/routes/chat_routes.py`:
  - `max_tokens = 4096` in `converse_stream` call.
  - Retain `max_length = 1000` input character limit.

### 2.2 Hunter Spend Tracking & Token Ceilings
- In `server/services/hunter/budget.py`:
  - `reserve()`: unconditionally update `reserved_micro_usd` and increment `calls` on `HunterAIUsage` row, bypassing budget comparison. Never raise `BudgetExhausted`.
  - `effective_max_tokens()`: return 8,192 default (native model max) without clamping to lower ceilings.
- In `server/services/hunter/tailor.py`:
  - `TAILOR_MAX_TOKENS = 8192`
- In `server/services/hunter/documents.py`:
  - `PARSE_MAX_TOKENS = 8192`

### 2.3 Hunter Feature Caps & Daily Limits
- In `server/services/hunter/prep.py`:
  - Remove `started_today()` check in `create_session()`.
  - `QUESTIONS_MAX_TOKENS = 8192`, `FEEDBACK_MAX_TOKENS = 8192`.
- In `server/services/hunter/briefs.py`:
  - Remove `started_today()` check in `create_brief()`.
  - `BRIEF_MAX_TOKENS = 8192`.
- In `server/services/hunter/translate.py`:
  - Remove `started_today()` check in `create()`.
  - `TRANSLATE_MAX_TOKENS = 8192`.
- In `server/services/hunter/linkedin_text.py`:
  - Remove `started_today()` check in `create()`.
  - `LINKEDIN_MAX_TOKENS = 8192`.
- In `server/services/hunter/mail_sync.py` / `mail_classify.py`:
  - Remove daily classification check.

### 2.4 Frontend Profile UI
- In `frontend/js/hunter/hunter-profile.js`:
  - Omit or hide the DOM form elements for `ai_daily_budget_usd`, `parse_max_tokens`, and `tailor_max_tokens`.

## 3. Pacing Invariant
`profile.pace_max_per_day` remains the single daily application control governing automated applications and autopilot (`hunter-autopilot`). Manual tailoring remains on-demand and unconstrained.

## 4. Verification
All unit tests in `tests/backend/unit` and integration tests in `tests/backend/integration` updated and passing. Full coverage of `npm test`, `ruff check`, and doc invariants.
