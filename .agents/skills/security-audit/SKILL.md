---
name: security-audit
description: Use before finishing changes to auth, session tokens, rate limits, API routes, CSP or user-controlled DOM output: guard tiers, hashes.
---

# Security Audit Protocol

Before finalizing any changes touching authentication, session tokens, rate limits, API routes, or user-controlled DOM rendering:

## 1. Authentication & Authorization Boundaries

`docs/SECURITY.md` is the source of truth for the model; this is the checklist.

### Find every endpoint first

Routes are registered two ways, and grepping for only the first misses every
one registered the second way:

```bash
grep -rn --exclude-dir=.venv --include='*.py' -E '[a-z_]*router\.(get|post|put|patch|delete)\(' server/routes
grep -rn --exclude-dir=.venv 'add_api_route' server/routes
```

The first recipe has no leading `@` on purpose: routers are named `router`,
`admin_router`, `app_router` and `callback_router`, and the public analytics
twins are wrapped as `@_public(app_router.get(...))`.

`session_routes.py`, `system_routes.py` and `event_routes.py` use
`router.add_api_route(...)`, so their handlers - and the dependencies that guard
them - live in `server/controllers/`, not next to the route.

### The three guard tiers

| Tier | Dependency | Guards |
| :--- | :--- | :--- |
| Account | `get_current_user` (`server/auth/dependencies.py`) | Anything reading or writing a user's own data |
| Staff | `require_admin` or `require_superuser` (`server/auth/dependencies.py`, both wrap `get_current_user`) | `/admin/*`, including `/admin/analytics/*` (`require_superuser`); every `/hunter` route on `hunter_routes.router` and the other Hunter routers (`require_superuser` on each router), except the two OAuth callbacks on `callback_router` (see below); and every `/quant` route (`server/routes/quant_routes.py:84`: `quant_enabled` then `require_admin` on the router), where activating a deployment also takes a step-up (`require_step_up("quant_activate", gate=require_admin)`, `:197`) |
| Session capability | `require_session_access` (`server/auth/session_token.py`) | `PATCH /sessions/{id}/heartbeat`, `PATCH /sessions/{id}/end`, `GET /sessions/{id}`, `/events*` - an HMAC token issued once at session creation, because these exist to track anonymous visitors and cannot require a login |

A new endpoint that touches user or session state must sit in one of these three.
Adding an endpoint that reads a `session_id` from the URL and checks nothing else
is the exact bug `require_session_access` was introduced to close.

### Deliberately unauthenticated

- `POST /chat` (`get_optional_current_user`) and `POST /sessions`. Do **not** add
  auth to these - it is a standing non-goal in `AGENTS.md`. The guard is the per-IP
  chat rate limit, the free-message cap and the stream and concurrency caps, not
  a login.
- The account-recovery surface, which cannot require a token by definition:
  `/register`, `/verify-email`, `/resend-verification`, `/login`, `/refresh`,
  `/2fa/verify`, `/magic-link/request`, `/magic-link/verify`, `/forgot-password`,
  `/reset-password`.
- `POST /contact` (`server/routes/contact_routes.py`), the visitor contact form,
  bounded by its own hourly limit (`CONTACT_RATE_LIMIT_PER_HOUR`,
  `server/middlewares/rate_limit.py`).
- The public analytics twins on `app_router`, `GET /analytics/app/*`
  (`server/routes/analytics_routes.py`): the overview, funnel, locations and llm
  aggregates the admin page serves under `require_superuser`, answered from a
  one-minute cache. They return aggregates only; `ip-activity` and `errors` have
  no public twin, and a change that adds one, or adds an address or a path to a
  twin's payload, does not belong on this router.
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
  "Hunter"). A new route added to `callback_router` skips `require_superuser`,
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
- All user-controlled text or dynamic AI output rendered into the DOM must pass through `DOMPurify.sanitize()`.
- Vendored libraries (`DOMPurify` and `marked`) are strictly self-hosted; never import from CDNs.

## 4. Rate Limiting & Denial-of-Service Defense
- All public endpoints must have rate-limiting middleware coverage (`server/middlewares/rate_limit.py`).
- Request payloads must have strict Pydantic length limits (`max_length` on strings) to avoid CPU/memory exhaustion.

## 5. Security Checklist
- [ ] No hardcoded passwords, tokens, or private keys.
- [ ] No third-party origin added to the SPA (ADR-016): the browser loads nothing from
      another origin, and the contact form's `formsubmit.co` fallback is its one
      sanctioned egress. The server's own outbound hosts are a separate, listed set:
      Amazon Bedrock, `api.pwnedpasswords.com` (HIBP), `get.geojs.io` (behind
      `IP_GEOLOCATION_ENABLED`) and the Kafka brokers, plus each worker's hosts in
      `.claude/rules/hunter-worker.md` and `.claude/rules/quant-worker.md`. A new
      server-side host is a reviewed change to that list, not a silent addition.
- [ ] No request schema accepts a model id, a system prompt or an inference setting from the client (ADR-023). `test_chat_request_carries_nothing_the_server_owns` pins the chat request's fields and roles.
- [ ] Python ruff lint passes: `ruff check server tests`.
