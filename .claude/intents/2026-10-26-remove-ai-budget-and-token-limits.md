# Intent: Remove AI Budget, Token Ceilings & Daily Call Caps

Status: Approved

## Persona and problem
The site owner and Hunter operator wants to remove artificial AI cost and token limits so that:
1. Hunter operations are never prematurely aborted or rejected due to dollar spend caps (`429 ai_budget_exhausted`), per-call token cutoffs, or daily volume limits on interview prep, company briefs, translations, or email classification.
2. The only daily rate control that governs user operations is the application pacing configuration (`pace_max_per_day`) for automatic submissions.
3. Portfolio public chat (`/chat`) has its 250 output token bottleneck removed, allowing full in-depth responses up to the model's native limit (4,096 tokens), with increased concurrency (8 streaming slots) and higher rate limit capacity (60 req/min per client IP).

## Goal
1. Hunter:
   - Remove the daily dollar budget rejection logic in `server/services/hunter/budget.py` while maintaining telemetry tracking in `hunter.ai_usage`.
   - Remove per-call token limits and clamps, defaulting to the model's native capacity (8,192 tokens for Claude 3.5 Sonnet on parse, tailor, briefs, prep, translate, and LinkedIn text).
   - Remove daily call count caps (`HUNTER_MAIL_LLM_DAILY_LIMIT`, `HUNTER_PREP_SESSIONS_PER_DAY`, `HUNTER_BRIEFS_PER_DAY`, `HUNTER_TRANSLATIONS_PER_DAY`).
   - Clean up Hunter Profile UI by hiding obsolete daily budget and token ceiling fields.
2. Public Chat (`/chat`):
   - Increase rate limit from 12 to 60 requests/min per client IP.
   - Increase concurrent streaming slots from 5 to 8 slots.
   - Remove 250 output token cap; set to model max (4,096 tokens).
   - Maintain the 1,000 character user message input constraint.

## Scope
In:
- `server/config/settings.py`: Update `CHAT_RATE_LIMIT_PER_MINUTE = 60`, deprecate daily AI ceiling & call limits.
- `server/config/bedrock.py`: Update `MAX_CONCURRENT_CHAT_STREAMS = 8`.
- `server/routes/chat_routes.py`: Update `max_tokens = 4096`.
- `server/services/hunter/budget.py`: Remove budget rejection in `reserve()`, set `effective_max_tokens` default to 8192.
- `server/services/hunter/tailor.py`: Set `TAILOR_MAX_TOKENS = 8192`.
- `server/services/hunter/documents.py`: Set `PARSE_MAX_TOKENS = 8192`.
- `server/services/hunter/prep.py`: Remove daily session cap, set `QUESTIONS_MAX_TOKENS = 8192`, `FEEDBACK_MAX_TOKENS = 8192`.
- `server/services/hunter/briefs.py`: Remove daily brief cap, set `BRIEF_MAX_TOKENS = 8192`.
- `server/services/hunter/translate.py`: Remove daily translation cap, set `TRANSLATE_MAX_TOKENS = 8192`.
- `server/services/hunter/linkedin_text.py`: Remove daily translation cap, set `LINKEDIN_MAX_TOKENS = 8192`.
- `server/services/hunter/mail_sync.py`: Remove daily mail LLM cap.
- `frontend/js/hunter/hunter-profile.js`: Hide budget & token ceiling fields in Profile tab.
- Unit and integration tests across backend and frontend.

Out (non-goals):
- Changing chat persona or prompt architecture.
- Dropping `hunter.ai_usage` database table (telemetry is preserved).
- Removing `pace_max_per_day` pacing configuration (which continues to govern automatic application workflows).
