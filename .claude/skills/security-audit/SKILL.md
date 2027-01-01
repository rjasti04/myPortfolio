---
name: security-audit
description: "Use before finishing changes to auth, session tokens, rate limits, API routes, CSP or user-controlled DOM output: guard tiers, hashes."
---

# Security Audit Protocol

Before finalizing any changes touching authentication, session tokens, rate limits, API routes, or user-controlled DOM rendering:

## 1. Authentication & Authorization Boundaries

`docs/SECURITY.md` is the source of truth for the model; this is the checklist.

### Find every endpoint first

Routes are registered two ways, and grepping for only the first misses every
one registered the second way:

```bash
grep -rn --exclude-dir=.venv -E '@router\.(get|post|put|patch|delete)' server/routes
grep -rn --exclude-dir=.venv 'add_api_route' server/routes
```

`session_routes.py`, `system_routes.py` and `event_routes.py` use
`router.add_api_route(...)`, so their handlers - and the dependencies that guard
them - live in `server/controllers/`, not next to the route.

### The three guard tiers

| Tier | Dependency | Guards |
| :--- | :--- | :--- |
| Account | `get_current_user` (`server/auth/dependencies.py`) | Anything reading or writing a user's own data |
| Staff | `require_admin` or `require_permission(Permission.X)` (`server/auth/dependencies.py`, both wrap `get_current_user`; the admin holds every permission, a superuser only those granted, ADR-037) | `/admin/*` (`require_admin`), except `/admin/analytics/*`, which takes `owner_analytics`, `client_errors` (`/errors`) or `visitor_ips` (`/ip-activity`); every `/hunter` route on `hunter_routes.router` and the other Hunter routers (`require_permission(Permission.HUNTER)` on each router), except the two OAuth callbacks on `callback_router` (see below); and `/quant/*` (`require_permission(Permission.QUANT)` on the router, with every trading control keeping a route-level `require_admin`). A new staff route names its permission, or is `require_admin` |
| Session capability | `require_session_access` (`server/auth/session_token.py`) | `PATCH /sessions/{id}/heartbeat`, `PATCH /sessions/{id}/end`, `GET /sessions/{id}`, `/events*` - an HMAC token issued once at session creation, because these exist to track anonymous visitors and cannot require a login |

A new endpoint that touches user or session state must sit in one of these three.
Adding an endpoint that reads a `session_id` from the URL and checks nothing else
is the exact bug `require_session_access` was introduced to close.

### Deliberately unauthenticated

`docs/SECURITY.md` "Routes without a login" is the whole list, with what guards each
one, and `tests/backend/unit/test_public_routes.py` fails when a route without a guard is
missing from it. `GET /health` and `GET /system/pipeline` are on it: read-only, and
neither may answer with a raw exception message. The ones below have a rule of their own.

- `POST /chat` (`get_optional_current_user`) and `POST /sessions`. Do **not** add
  auth to these - it is a standing non-goal in `AGENTS.md`. The guard is the per-IP
  chat rate limit, the free-message cap and the stream and concurrency caps, not
  a login.
- The account-recovery surface, which cannot require a token by definition:
  `/register`, `/verify-email`, `/resend-verification`, `/login`, `/refresh`,
  `/2fa/verify`, `/magic-link/request`, `/magic-link/verify`, `/forgot-password`,
  `/reset-password`.
- `POST /contact`.
- `GET /theme` (`server/routes/theme_routes.py`, ADR-033): the site's default
  theme, read-only and non-sensitive, needed before a visitor could sign in. The
  writes are `PUT`/`DELETE /admin/theme`, admin-only; a change that adds a write, or user data, to the `GET`
  does not belong on an anonymous route.
- `POST /chat/summarize` (`server/routes/chat_routes.py`) - **needs no auth, and
  takes no db and no session binding while calling Bedrock.** Like `POST /chat`,
  it refuses an anonymous request past `CHAT_FREE_MESSAGE_LIMIT` user turns
  (`enforce_free_message_limit`) before it takes a concurrency slot. It is still
  a second anonymous inference path, so treat any change that widens it as a
  cost-exposure change.
- `GET /hunter/mail/oauth/google/callback` and
  `GET /hunter/mail/oauth/microsoft/callback`, on `callback_router` in
  `server/routes/hunter_routes.py`. The provider's redirect carries no bearer
  token, so each is bound to the browser that started the flow instead: an
  HttpOnly transaction cookie scoped to the callback path, a single-use state
  burned with a compare-and-set, the PKCE verifier, and the account's own
  verified address (`services/hunter/mail_connect.py`, `docs/SECURITY.md`
  "Hunter"). A new route added to `callback_router` skips the router's Hunter permission,
  so it needs the same binding or it does not belong there.

**Secret Hygiene**: `JWT_SECRET` is never hardcoded and meets the 32-character
minimum enforced by `server/config/settings.py`.

## 2. Content Security Policy (CSP) Integrity
- The SPA enforces an ultra-strict CSP with pinned SHA-256 script hashes in `frontend/index.html`.
- **Inline Scripts**: Editing or reformatting inline `<script>` tags in `frontend/index.html` invalidates the sha256 hash and blocks browser execution silently.
- Whenever editing `frontend/index.html`:
  ```bash
  python3 scripts/check_csp_hashes.py
  ```
  If it fails, copy the exact computed `sha256-...` hash from the output and update the `script-src` directive in `frontend/index.html`.

## 3. DOM Injection & XSS Prevention
- Anything a user or the model wrote reaches the DOM one of four ways
  (`.claude/rules/frontend-js-ui.md`, "Text goes in as text"): as text through
  `textContent`; through `escapeHTML()` inside a template string; through
  `DOMPurify.sanitize()` when it is HTML; and, when it is a URL, only once its scheme is
  checked as `http:` or `https:`.
- Vendored libraries (`DOMPurify` and `marked`) are strictly self-hosted; never import from CDNs.
  `scripts/tests/build.test.js` fails if a copy differs from the locked npm package.
  `permissions.deny` refuses reading them, and a repo-wide search skips them.
- The SPA modules that do this work are on the security-sensitive list, so a change to
  one asks for `security-reviewer`. A **new** sink elsewhere is not caught by any list:
  look for it.

## 4. Quant (`apps/quant/`, `server/quant_worker/`)
- **CSP**: in `apps/quant/index.html`, `script-src` and `style-src` are `'self'` alone, with no
  inline `<script>` and no loopback origin in the build. Only `style-src-attr` allows
  inline. `npm --prefix apps/quant run check:boundaries` checks the source and the build.
- **HTML sinks**: none at all. No `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write` or `eval`; every string is a React text node.
- **Trading controls**: a research-only superuser (ADR-037) never sees one, and the API
  refuses the call anyway with `require_admin`. Check both halves.
- **Worker environment**: `server/quant_worker/guard.py` refuses to start with exit 78
  when a forbidden variable is set, before it opens a database connection, and prints
  names only. A new credential anywhere in the project belongs on that list and on
  Hunter's (`server/hunter_worker/config.py`).
- **Database roles**: a new table or column has a decision in
  `server/db/quant_worker_grants.py`, or `server/db/worker_grants.py` for Hunter.
  Neither role reads an auth table.
- **Paper only**: `BrokerHost` has one member, and the paper keys are in the worker's own
  environment file only.

## 5. Rate Limiting & Denial-of-Service Defense
- All public endpoints must have rate-limiting middleware coverage (`server/middlewares/rate_limit.py`).
- Request payloads must have strict Pydantic length limits (`max_length` on strings) to avoid CPU/memory exhaustion.

## 6. Security Checklist
- [ ] No hardcoded passwords, tokens, or private keys.
- [ ] No new outbound host. The SPA's only one is `formsubmit.co`, the contact form's fallback. The server side calls Bedrock, Kafka, HIBP, GeoJS and the SMTP relay; for Hunter, KMS, SQS and S3 (mail that SES received), Gmail, Microsoft Graph, IMAP, JSearch, LinkedIn's guest job pages and allowlisted ATS hosts; for Quant, Nasdaq Data Link with its S3 export host, and Alpaca paper. This is a summary: Hunter's and Quant's **Egress** tables in `docs/SECURITY.md` decide. Any other host is a decision to flag.
- [ ] No request schema accepts a model id, a system prompt or an inference setting from the client (ADR-023). `test_chat_request_carries_nothing_the_server_owns` pins the chat request's fields and roles.
- [ ] Python ruff lint passes: `ruff check server tests`.
