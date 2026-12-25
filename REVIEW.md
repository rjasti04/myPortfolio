# Pull Request Review Policy

What a review of `rjWebApp` checks first, for any tool and any reviewer. The findings
themselves follow the table in `AGENTS.md` §5.

## 1. Architectural Integrity
These are the standing non-goals in `AGENTS.md`, phrased as review questions. If
one appears to be wrong, argue it against the ADR - do not silently pass it.

- **ADR-001 (Vanilla ES Modules)**: Does the PR add a frontend framework, JSX, or an unvetted build-time transform to `frontend/`? If yes, flag as **Critical**.
- **ADR-038 (Quant's own frontend)**: `apps/quant/` is the one place that uses React, TypeScript and Vite. Does the PR share anything between `apps/quant/` and `frontend/` - an import, a design token, a stylesheet, a theme key - or bring React to any other page? If yes, flag as **Critical**.
- **ADR-016 (Zero Third-Party Assets)**: Does the PR introduce external script tags, stylesheets, Google Fonts links, or unvetted cdnjs URLs, in the SPA or in `apps/quant/`? If yes, flag as **Critical**. `ucl.html` and `worldcup.html` are the recorded exceptions.
- **ADR-023 (Server Owns Model & Token Ceilings)**: Does any request schema accept a model id, a system prompt or an inference setting (token ceiling, temperature) from the client? That includes a new field on `ChatStreamRequest`, a `role` beyond `user`/`assistant`, or a route that reads the raw body. If yes, flag as **Critical**. What the frontend sends is not the check, because the API is what an anonymous caller reaches. A Hunter user's call on their own Bedrock key is the one exception (ADR-030).

## 2. Security & Schema Safety
- **Authentication**: Does every new endpoint take one of the four guards - `get_current_user`, `require_admin`, `require_permission(Permission.X)` (ADR-037), `require_session_access` - unless `docs/SECURITY.md` "Routes without a login" lists it (the chat routes, `POST /sessions`, `POST /events` and its bulk form, `POST /contact`, `GET /theme`, `GET /health`, `GET /system/pipeline`, `GET /analytics/app/*`, the sign-in and account-recovery routes, Hunter's two OAuth callbacks and `POST /dev/seed`)? `test_public_routes.py` fails on a route that is neither guarded nor listed, so a new row in that table is the thing to question. `session_routes.py`, `system_routes.py` and `event_routes.py` in `server/routes/` register their handlers with `router.add_api_route(...)`, so a `@router`-only grep misses them, and those handlers take their guards in `server/controllers/`. If one takes none, flag as **Critical**. The `security-audit` skill has the full checklist.
- **Permissions (ADR-037)**: A superuser holds only what they were granted. Does new staff access name its permission? A grant of Quant is research only: does every route that moves money, changes a limit or touches the kill switch still take `require_admin` (or `require_step_up(..., gate=require_admin)`) itself? If not, flag as **Critical**: the router's own guard lets a research-only superuser through. Does the page hide it from them?
- **Worker isolation (ADR-028, ADR-035)**: Does either worker gain a way to a secret its guard refuses (`FORBIDDEN_VARIABLES` and `FORBIDDEN_PATTERN` in `server/hunter_worker/config.py` and `server/quant_worker/guard.py`: `JWT_SECRET`, any AWS credential, a KMS key id, the job-search key and more), to `server.config.settings` or to boto3? Does the API import Polars or DuckDB? Does a role in `server/db/worker_grants.py` or `server/db/quant_worker_grants.py` gain more than the change needs? If yes, flag as **Critical**.
- **Paper trading only (ADR-035)**: Does anything add a broker host beyond Alpaca's paper API, or send an order without `QUANT_PAPER_TRADING_ENABLED` on both sides? If yes, flag as **Critical**.
- **CSP Integrity**: If `frontend/index.html` was touched, did inline script hashes change? In `apps/quant/index.html`, are `script-src` and `style-src` still `'self'` alone, with no inline script?
- **Database Migrations**: Does any change in `server/models/` include a matching Alembic migration with a single head? Is it non-destructive? Does a new table have a grant decision?
- **Outside text**: Does text from a user, a model or the API reach the page in one of the four ways: `textContent`, `escapeHTML()`, `DOMPurify.sanitize()` for HTML, and a URL only once its scheme is checked as `http:` or `https:`? In `apps/quant/`, is it a React text node, with no HTML sink?

## 3. The Repository's Own Guards
- **Checks**: Does the PR skip, narrow or make optional a test, a CI step or a guard? The reason belongs in the PR. Without one, flag as **High**.
- **Autopilot (ADR-036)**: Does the PR change what may merge without a person: `.github/pr-autopilot.json`, `scripts/pr_autopilot/`, or a workflow's permissions? It needs `security-reviewer` and the owner.
- **Other files that rely on the old form**: If the PR removes, renames or moves something, run `impact-reviewer`.

## 4. Review Output Format
Use the finding table defined in `AGENTS.md` §5, with zero conversational filler.
It is defined once there so the columns cannot drift between this file, the
`review` skill and the reviewer subagents.
