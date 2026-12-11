# AI Pull Request Review Instructions

When reviewing pull requests for `rjWebApp`, evaluate against the following core principles:

## 1. Architectural Integrity
These are the standing non-goals in `AGENTS.md`, phrased as review questions. If
one appears to be wrong, argue it against the ADR - do not silently pass it.

- **ADR-001 (Vanilla ES Modules)**: Does the PR add any frontend framework, JSX, or unvetted build-time transform? If yes, flag as **Critical**.
- **ADR-016 (Zero Third-Party Assets)**: Does the PR introduce external script tags, stylesheets, Google Fonts links, or unvetted cdnjs URLs? If yes, flag as **Critical**.
- **ADR-023 (Server Owns Model & Token Ceilings)**: Does any request schema accept a model id, a system prompt or an inference setting (token ceiling, temperature) from the client? That includes a new field on `ChatStreamRequest`, a `role` beyond `user`/`assistant`, or a route that reads the raw body. If yes, flag as **Critical**. What the frontend sends is not the check, because the API is what an anonymous caller reaches.

## 2. Security & Schema Safety
- **Authentication**: Is every new endpoint in one of the three guard tiers (`get_current_user`; `require_admin` or `require_superuser`; `require_session_access`) unless `docs/SECURITY.md` lists it as anonymous (`POST /chat`, `POST /chat/summarize`, `POST /sessions`, `GET /theme`, `POST /contact`, the public `GET /analytics/app/*` twins and the account-recovery routes)? Routes are declared in `server/routes/`; `session_routes.py`, `system_routes.py` and `event_routes.py` register theirs with `router.add_api_route(...)`, and those handlers, with the dependencies that guard them, live in `server/controllers/`, so a decorator-only grep misses them. The `security-audit` skill has both grep recipes and the full checklist.
- **CSP Integrity**: If `frontend/index.html` was touched, did inline script hashes change?
- **Database Migrations**: Does any change in `server/models/` include a matching Alembic migration with a single head? Is it non-destructive?
- **Input Sanitization**: Is user-controlled or API text set with `textContent`, or escaped with `escapeHTML()` (`frontend/js/utils.js`) before it reaches an HTML string? Does rendered Markdown (`marked`) pass through `DOMPurify.sanitize()` before it reaches the DOM?
- **Workers (Hunter, Quant)**: Does a change under `server/hunter_worker/` or `server/quant_worker/` keep its boundary: no AWS credential or `JWT_SECRET` in the worker's environment (its forbidden-variable list, enforced by exit 78), its own least-privilege database role and `db.session_factory`, never `AsyncSessionLocal`, and egress only to the hosts its rule file lists (`.claude/rules/hunter-worker.md`, `.claude/rules/quant-worker.md`)? Quant is paper trading only: anything that could reach a live broker endpoint is **Critical**.

## 3. Review Output Format
Use the finding table defined in `AGENTS.md` §5, with zero conversational filler.
It is defined once there so the columns cannot drift between this file, the
`review` skill and the reviewer subagents.
