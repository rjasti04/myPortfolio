# Backend Reference

Package-by-package guide to `server/`. Complements [`API.md`](API.md) (the HTTP
contract), [`DATABASE.md`](DATABASE.md) (the schema) and
[`CONFIGURATION.md`](CONFIGURATION.md) (environment variables).

- [Layering](#layering)
- [`main.py`](#mainpy)
- [`config/`](#config)
- [`db/`](#db)
- [`models/`](#models)
- [`schemas/`](#schemas)
- [`routes/`](#routes)
- [`controllers/`](#controllers)
- [`services/`](#services)
- [`auth/`](#auth)
- [`middlewares/`](#middlewares)
- [`utils/`](#utils)
- [`hunter_worker/`](#hunter_worker)
- [`quant_worker/`](#quant_worker)
- [`alembic/`](#alembic)
- [Dependencies](#dependencies)

---

## Layering

```
routes/          APIRouter definitions only. No logic.
   │
   ├─► controllers/   HTTP-shaped handlers: sessions, events, system
   └─► services/      Domain logic: auth, bedrock, chat history, ingest, hibp, email
              │
              ├─► models/     SQLAlchemy ORM
              └─► db/         Async engine + session factory
```

`schemas/` sits alongside as the validation boundary; `auth/`, `middlewares/`
and `utils/` are cross-cutting.

`hunter_worker/` is outside the stack. It is a second process (Hunter's browser
worker, ADR-028) that shares no layer with the API: it reaches the database as
its own least-privilege role and the API only through a Unix socket, and it may
import four standard-library-only modules of `services/hunter/` and nothing
else of `services/` ([`hunter_worker/`](#hunter_worker)).

Two conventions are worth internalising:

- **Session-scoped work uses the request-scoped `AsyncSession`** injected by
  `get_db`, not a session opened straight off the engine. A handler that opens
  its own session cannot be reached by a dependency override, which makes it
  untestable. The one deliberate exception is `kafka_stream.save_batch`, which
  runs outside any request.
- **Import-time configuration is fatal by design.** `settings.py` raises on a
  missing or weak value. There are no fallbacks, because a fallback once meant
  a deployment started cleanly pointing at a database that did not exist, and
  signed tokens with a key published in this repository's history.

---

## `main.py`

215 lines. Constructs the app, the middleware stack and the lifespan.

**Startup/shutdown** — unless `TESTING=true`, `lifespan` schedules nine
background tasks and up to four more:

| Task | Function | Starts |
| :--- | :--- | :--- |
| `kafka-consumer`, `batch-flusher`, `pg-fanout` | `kafka_stream` | Always |
| `account-purger` | `auth_service.run_account_purger` | Always |
| `contact-retention` | `contact_service.run_contact_retention` | Always: deletes stored contact messages 365 days after they arrived, at start and every 24 hours |
| `hunter-mail-sync` | `mail_sync.run_mail_sync` | Always |
| `hunter-retention` | `retention.run_retention` | Always |
| `hunter-discovery` | `discovery.run_discovery` | Always: board polling has no switch of its own |
| `hunter-autopilot` | `autopilot.run_autopilot` | Only when `HUNTER_WORKER_ENABLED` is true |
| `hunter-broker` | `broker.serve` | Only when `HUNTER_BROKER_SOCKET` is set |
| `quant-arming` | `quant.limits.run_arming_publisher` | Always, dark or not: writes `quant.controls.api_paper_armed = QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED` and a fresh `api_armed_at` at start-up and every 60 s, the API's half of the paper-trading gate - a five-minute lease the worker checks before every cycle and order; a failed write is retried after 5, 15, 30 s, then every 60 s, never giving up, with `quant_arming_lease_lapsed` logged at error once failures outlast the lease ([`quant/`](#quant-package)) |
| `quant-alert-watcher` | `quant.alerts.run_alert_watcher` | Only when `QUANT_ENABLED` is true: emails the Quant worker's alerts and raises its own when the worker's heartbeat stops during market hours ([`quant/`](#quant-package)) |
| `log-trimmer` | `log_service.run_log_trimmer` | Unless `LOGS_REDIS_URL=off`: keeps the newest `LOGS_MAX_ENTRIES` of `logs:list`, since Vector cannot trim |

On shutdown it cancels them, flushes the remaining write buffer via
`save_batch()`, awaits in-flight fire-and-forget tasks via
`drain_background_tasks()`, and disposes the engine. The browser worker is not a
task: it is a separate process ([`hunter_worker/`](#hunter_worker)).

**Middleware** — registered innermost-first (`add_middleware` prepends, so the
last call is the outermost layer at request time):

```python
app.add_middleware(ServerTimingMiddleware)    # innermost
app.add_middleware(BodySizeLimitMiddleware)
app.add_middleware(RateLimitMiddleware)
app.add_middleware(CORSMiddleware, ...)       # above the limiter → 413/429 carry CORS
app.add_middleware(RequestIDMiddleware)       # outermost → every reply is tagged
```

**Routers** — every router is included twice:

```python
app.include_router(router, prefix="/api")
app.include_router(router, include_in_schema=False)   # root mount
```

Order matters for Hunter's: `hunter_export_routes.router` is registered before
`hunter_routes.router`, whose `GET /applications/{application_id}` would
otherwise take `GET /applications/export`.

`/health` and `/api/health` are served by `system_routes` →
`system_controller.health_check`, which also verifies the database. An
app-level handler for the same paths would be shadowed by the router and never
execute.

---

## `config/`

### `env.py` (53 lines)

Environment readers with **no import side effects**, kept separate so a module
needing one variable does not import the whole configuration surface.
`db/database.py` reads `DATABASE_URL` from here for exactly that reason:
importing `settings` would also demand `AWS_REGION`, `DEFAULT_MODEL_ID` and
`JWT_SECRET`, which would make `alembic upgrade head` refuse to run without
Bedrock and JWT configuration it has no use for — and the deploy runs alembic
over SSH, without the service's environment.

- `required_env(name)` — raises `RuntimeError` if unset or blank.
- `env_int(name, default)` — raises on non-integer or non-positive values.
- `normalise_database_url(url)` / `database_url()` — rewrite a hosted console's
  `postgres://` or `postgresql://` URL to `postgresql+asyncpg://`, and libpq's
  `sslmode=` to asyncpg's `ssl=`; anything else, percent-encoding included,
  passes through. The engine and Alembic both use it, so a Supabase URL works
  as pasted.

### `settings.py` (378 lines)

Validated configuration. `_required_secret` additionally rejects the legacy
placeholder key that shipped in this repository (any token signed with it must
be treated as forgeable) and anything shorter than
`JWT_SECRET_MIN_LENGTH` (32).

Exports: `DATABASE_URL`, `AWS_REGION`, `DEFAULT_MODEL_ID`, `JWT_SECRET`,
`origins`, `MAX_BODY_BYTES`, `CHAT_MAX_CONCURRENCY`, `CHAT_STREAM_QUEUE_SIZE`,
`BEDROCK_TIMEOUT_SECONDS`, `BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS`,
`CHAT_FREE_MESSAGE_LIMIT`, `CHAT_RATE_LIMIT_PER_MINUTE`,
`MAX_STREAMS_PER_SESSION`, `TRUSTED_PROXY_NETWORKS`.

`origins` always contains the two production domains. There is no model
allowlist: every chat turn runs on `DEFAULT_MODEL_ID` (ADR-023).

A final section holds Hunter's settings (`HUNTER_*`, `GOOGLE_OAUTH_*`,
`MICROSOFT_OAUTH_*`). None is required: each feature whose key or provider is
unset answers 503 instead (`CONFIGURATION.md`). Browser automation is off
unless both switches are set - `HUNTER_WORKER_ENABLED` (the autopilot task and
the auto-submit modes) and `HUNTER_PORTAL_AUTOMATION_ENABLED` (Workday on top
of it) - and the broker has no task without `HUNTER_BROKER_SOCKET`. The one
cross-field rule raises at import: `HUNTER_BROKER_SOCKET` set with
`HUNTER_BROKER_WORKER_UID` unset or not positive, because the broker accepts a
peer only by that uid.

### `bedrock.py` (68 lines)

One boto3 client, `bedrock_runtime`, built once with a `Config` (10s connect
timeout, `BEDROCK_TIMEOUT_SECONDS` read timeout, 2 standard-mode retries). It is
inference only: nothing in the API calls the Bedrock control plane.

`bedrock_semaphore` is an `asyncio.Semaphore(CHAT_MAX_CONCURRENCY)`.

`acquire_bedrock_slot(busy_message)` waits at most 100 ms and raises **429**
otherwise — a streaming endpoint must take its slot in the handler, before the
response object exists, so an over-capacity request gets a real 429 rather than
a 200 whose body turns out to be an error.

`BedrockSlot.release()` is **idempotent**. That matters: if the client
disconnects between the handler returning and Starlette starting the body, the
response generator is never iterated and its `finally` never runs. Release is
therefore driven from both the generator and a Starlette `BackgroundTask`, and
the guard makes the second one a no-op instead of over-releasing the semaphore.
It is `async` so Starlette awaits it on the event loop — `asyncio.Semaphore` is
not thread-safe.

`try_acquire_background_slot(min_free=2)` is Hunter's way in: it never waits
and never raises, and returns `None` rather than take one of the last
`min_free` slots, so background inference cannot crowd out visitor chat.

---

## `db/`

`database.py` (26 lines): `create_async_engine(DATABASE_URL)` with the URL from `config.env.database_url()`,
`AsyncSessionLocal = async_sessionmaker(..., expire_on_commit=False)`,
`Base = declarative_base()`, and the `get_db()` async generator used as a
FastAPI dependency.

No fallback DSN, and `DATABASE_URL` is read from `config.env` rather than
`config.settings` so importing the ORM does not also demand Bedrock and JWT
configuration.

`schemas.py` names the Postgres schemas Alembic manages - the default one,
`HUNTER_SCHEMA` (`hunter`) and `QUANT_SCHEMA` (`quant`), together
`MANAGED_SCHEMAS` - and `include_name`, the filter `alembic/env.py` passes so
autogenerate compares those three and ignores any other.

`types.py` holds `JSONType` (`JSON`, `JSONB` on PostgreSQL, `none_as_null=True`),
shared by the `hunter` and `quant` models; `models/hunter/_base.py` re-exports
it under the same name, so the move changed no DDL.

`worker_grants.py` is the single source for what the `hunter_worker` database
role may touch: the column-level grant matrix, the four guard triggers it is
confined by (`BEFORE UPDATE` on `applications` and `portal_accounts`, `BEFORE
INSERT` on `application_events` and `status_suggestions`; each function pins
`search_path = pg_catalog, pg_temp`), and the functions that render the `GRANT` /
`REVOKE` statements.
Standard library only, because revision `q0f1a2b3c4d5` imports it. **→ The
matrix: [`DATABASE.md`](DATABASE.md#the-hunter_worker-role)**

`quant_worker_grants.py` is the same for the `quant_worker` role (ADR-035):
`QUANT_GRANTS` (table → privilege → whole table or a column list), `OWNER_ONLY`,
`GRANTED` / `FORBIDDEN`, `DENIED_SCHEMAS` (`public`, `hunter`), `NEVER`, the
guard and integrity triggers, `ADVISORY_LOCK_KEY`, the `grant_statements` /
`revoke_statements` renderers and `guarded_block` (the role-exists `DO` block),
and the `expected_*_privileges` helpers `scripts/check_quant_worker_grants.py`
reads back against. Standard library only: revision `c5d6e7f8a9b0`, the worker
and the CI script import it. **→ The matrix:
[`DATABASE.md`](DATABASE.md#the-quant_worker-role)**

---

## `models/`

Thirteen models plus `Base`. `models/__init__.py` importing every one of them is
**load-bearing, not tidiness**: `alembic/env.py` reads `Base.metadata`, which is
only populated for models that have been imported. Dropping one as an "unused
import" makes autogenerate stop seeing that table — and propose dropping it.

| Model | Table | Notes |
| :--- | :--- | :--- |
| `User` | `users` | Credentials, lockout counters, soft delete, TOTP secret |
| `UserSession` | `user_sessions` | Analytics session; nullable `user_id` links it to an account |
| `UserActivityEvent` | `user_activity_events` | `BigInteger` PK with a SQLite `Integer` variant; `JSONB` with a SQLite `JSON` variant |
| `RefreshToken` | `refresh_tokens` | One row per issued refresh `jti`; rotation revokes |
| `PasswordHistory` | `password_history` | Archived hashes for reuse prevention |
| `AIConversation` | `ai_conversations` | zlib-compressed transcript in `LargeBinary` |
| `OneTimeToken` | `one_time_tokens` | Single-use tokens with a `purpose` discriminator |
| `AuditEvent` | `audit_events` | Append-only sign-in and admin-action ledger |
| `IpLocation` | `ip_locations` | The Visitors tab's GeoJS location cache, also read (never written) by the `locations` report |
| `SiteTheme` | `site_theme` | The site default theme (ADR-033): one row, `id` fixed at 1 (`SITE_THEME_ID`), `mode` `light`/`dark`/NULL, three `#rrggbb` colours, `updated_by` `ON DELETE SET NULL` |
| `SiteThemePreset` | `site_theme_preset` | The admin's saved themes (ADR-033, amended): UUID `id`, `name` (`PRESET_NAME_MAX` 40) and its lower-cased `name_key` (unique, `uq_site_theme_preset_name_key`), `mode`, three colours, `created_at`/`updated_at`, `created_by` `ON DELETE SET NULL`. `PRESET_LIMIT` (24) is enforced by the route. Never read by `GET /theme` |
| `ContactMessage` | `contact_messages` | The durable contact inbox: UUID `id`, `name`, `email`, `message`, `status` (`CONTACT_STATUSES`: `pending`/`sent`/`failed`; `schemas/contact.py` derives `ContactStatus` from it), `created_at` (indexed), `delivered_at`, `archived_at`. No IP, user agent, session or user link. Admin-only to read; purged after 365 days |
| `UserRecoveryCode` | `user_recovery_codes` | Single-use 2FA recovery codes: UUID `id`, `user_id` FK `ON DELETE CASCADE` (indexed), `code_hash` (hex HMAC-SHA256 of the normalised code, never the code), `used_at`, `created_at` |

Hunter's 29 models are a package of their own, `models/hunter/`, every table
in the `hunter` Postgres schema with composite `(id, user_id)` keys;
`models/__init__.py` imports `HUNTER_MODELS` for the same reason as the rest.

Quant's 28 models (ADR-035) are `models/quant/`, every table in the `quant`
schema: `_base.py` (the value lists every `CHECK` and the worker read -
`DEPLOYMENT_STATUSES`, `JOB_KINDS`, `JOB_PRIORITIES`, `SNAPSHOT_KINDS`, ... -
the `NUMERIC` money, quantity, price and fraction types, and the
`uuid_pk` / `ref` / `deployment_ref` / `user_ref` column helpers),
`deployment.py` (deployments, versions, limits, risk, budgets, the kill switch,
capital movements), `research.py` (jobs, heartbeats, data snapshots, `QuantInstrument` - the
`instruments` reference the API validates tickers against - backtest
and holdout runs, kill statistics, events) and `trading.py` (target portfolios,
orders, fills, their allocations, virtual positions, stop state, risk events,
alerts, daily NAVs). `models/__init__.py` imports `QUANT_MODELS`.

**→ Columns, indexes and rationale: [`DATABASE.md`](DATABASE.md)**

---

## `schemas/`

Pydantic v2 models. The interesting decisions are the ceilings and the two
places where strictness is deliberately relaxed or tightened.

### `chat.py`

`MAX_MESSAGES = 60`, `MAX_MESSAGE_CHARS = 8_000`,
`MAX_TOTAL_CONTENT_CHARS = 24_000`. Every one is a **cost control**, not an
ergonomics choice: `/chat` takes no authentication, so whatever the schema
accepts is what an anonymous caller can bill to the Bedrock account.
`MAX_TOTAL_CONTENT_CHARS` is the load-bearing one — `chat.js` summarises its own
history at roughly 6000 estimated tokens, so a legitimate client never exceeds
it, and here the bound cannot be edited away.

`ChatMessage.role` is `Literal["user", "assistant"]` (it was a bare `str`, so
any value round-tripped into the Bedrock payload). `ChatStreamRequest` no longer
accepts `system_prompt`, and a supplied `model_id` is ignored (`extra="ignore"`)
— see [`API.md`](API.md#chat-endpoints).

### `event.py`

`EventTypeName` is the `Literal` union of the ten accepted event types;
`EVENT_TYPES` is `get_args()` of it, so the summary endpoint zero-fills from the
same source of truth. `EVENT_DATA_MAX_BYTES = 4096`, checked by a validator
shared between `EventCreate` and `BulkEventItem` so the cap cannot drift.

`BulkEventItem` types `event_type` as a plain `str` **on purpose**. `EventCreate`
uses the `Literal`, which makes FastAPI reject the entire request for one
unrecognised row — the wrong failure mode for a batch, since `analytics.js` only
re-queues on 5xx/429 and would lose every valid event flushed alongside it. The
vocabulary is still enforced, in `create_events_bulk`, per row.

### `auth.py`

Request/response models for the auth routes. `Verify2FARequest.code` and
`Disable2FARequest.code` are `TotpOrRecoveryCode`: six digits, or at most 16
raw characters that `recovery_codes.normalise` accepts, else 422 before the
service runs; `Enable2FARequest`, `RecoveryCodesRequest` and Hunter's
`StepUpIn` take six digits only. `Enable2FAResponse` (`message`,
`recovery_codes`) and `RecoveryCodesResponse` carry the one-time plaintext set. `TokenResponseOr2FA` is the
union shape `/auth/login`, `/auth/2fa/verify` and `/auth/magic-link/verify`
return. `RegisterResponse` is a bare `message`: registration answers the same
for an address that already has an account, so it cannot return the user it may
not have created. `UserResponse` and `UserSessionResponse` use
`ConfigDict(from_attributes=True)`.

### `session.py`

`SessionCreate` (`user_agent` ≤ 2048, `device_type` literal) and `SessionEnd`
(`end_reason` literal). The heartbeat endpoint takes no body, so it has no
schema of its own.

### `theme.py`

The site default theme's bodies (ADR-033). `SiteThemeIn` takes `mode`
(`Literal["light", "dark"]` or `None`) and three colours typed `Hex`, a
`StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")` string that a validator then
lower-cases: nothing else may reach a CSS custom property. `SiteThemeOut` adds
`updated_at`; `NoSiteTheme` is the `{"theme": null}` answer when no row exists.

The saved-theme library adds three. `PresetIn` is `SiteThemeIn` plus `name`, a
`PresetName` (whitespace-stripped, 1 to `PRESET_NAME_MAX` characters) that a
validator refuses if any character is Unicode category C (control, format,
private-use - bidi overrides and zero-width joiners included). `PresetOut` adds
`id`, `created_at` and `updated_at`, and leaves `created_by` out; `PresetList` is
`{items, limit}`.

### `contact.py`

`ContactRequest` is `POST /contact`'s body: `name` 1-100 with no CR/LF (it
reaches the `Subject`), `EmailStr` `email`, `message` 1-5,000, and the `_honey`
honeypot. The admin inbox adds `ContactMessageOut` (`status` a
`Literal["pending", "sent", "failed"]`), `ContactMessageList` (`{total, items}`)
and `ContactArchiveRequest` (`{archived: bool}`, `extra: forbid`).

### `admin_logs.py`

The Logs tab's response (`docs/API.md` "Admin logs"). `LogItem` (id, timestamp,
service, level, redacted message, host, request id, redacted `raw`),
`ServiceSummary` (warnings and errors per service) and `AdminLogsResponse`,
whose `status` is `connected`, `empty`, `unconfigured` or `error`. The query
parameters are validated in the route, not here.

### `hunter.py`, `hunter_automation.py`, `hunter_discovery.py`, `hunter_export.py`, Phase 3's five and `hunter_ai.py`

Hunter's bodies, split by route module. `hunter.py` holds the bounded request
and response shapes of `hunter_routes`, and `SearchCriteria` with its `boards`,
`hide_ghost`, `require_salary`, `require_sponsor` and `scope` (`listed`/`known`/`all`;
a before-validator gives a stored row without it `listed` when it names boards and
`known` otherwise, and `CRITERIA_VERSION` is 3) keys; `LinkIn.via` accepts
`extension`, `ApplicationSummary` carries `company_key`,
`source` and `source_kind` (and, with `PostingOut`, the employer match's
`employer_match_state`, `employer_target` and `found_on`), `EmployerSwitchIn` is
`{version}`, and `PortalAccountIn`
lets an email-code vendor's import omit the password. The other three
belong to `hunter_automation_routes` (with `PortalVendorStatusOut`, one row per
vendor in `portal_vendors`, carrying the `autonomous_*` opt-in fields, and
`PortalAutonomousIn`), `hunter_discovery_routes` (whose `DiscoveryStatusOut` gains
`EmployerMatchStatusOut` and `known_boards: list[BoardOut]`, with `BoardIn {url}`
and `BoardPatch {muted}` for the board routes) and
`hunter_export_routes`. Phase 3 adds `hunter_insights.py`, `hunter_network.py`,
`hunter_prep.py`, `hunter_sponsors.py` and `hunter_language.py`, one per new
router; `target_lang` is a bounded string, not a `Literal`, so an unknown
language is the coded 422 `unsupported_language`, and no prep feedback shape
has an answer field. `hunter_ai.py` is the one exception to the next rule:
`AIKeyIn` names a `model_id` and carries the user's own Bedrock API key as a
`SecretStr` (`extra="forbid"`), and no response model (`AIKeyOut`, `AIKeysOut`)
has a field that could carry the key back - `key_hint` is its last four
characters (ADR-030). Otherwise none of them carries a model id, a prompt, an
executor or a slot: the server decides each (ADR-023, ADR-028). Coded refusals are the
`detail` string itself (`step_up_required`, `phase_unavailable`, ...).

### `quant.py`

Quant's wire contract (ADR-035, the spec's "PR 3 contract"): every body and
response of `/api/quant`, from `StepUpIn`/`StepUpOut` (Hunter's, re-exported)
through `DeploymentCreate`, `DeploymentPatch`, `DeploymentOut` (with `stage`,
`readiness {shadow[], activate[]}`, the ramp and `activation_label`),
`TickerIssue`, the limit, threshold, budget and kill-switch models, the
backtest and job shapes, to the monitoring reads. Request models (`_In`) forbid extra
fields; money and fractions are bounded `Decimal`s in and floats out; template
keys and asset classes are `Literal`s. Universes are a discriminated union, `{"kind": "preset",
"preset"}` or `{"kind": "custom", "tickers", "asset_classes"?}`. The backtest
JSON columns are passed through as plain dicts.

---

## `routes/`

Routers only — no logic, no dependencies beyond wiring.

| Module | Prefix | Tags | Endpoints |
| :--- | :--- | :--- | :--- |
| `auth_routes.py` | `/auth` | `auth` | 24 decorator-declared routes, including `POST /2fa/recovery-codes` |
| `chat_routes.py` | `/chat` | `Chat & AI` | Streaming, summarize, 3 history routes |
| `session_routes.py` | `/sessions` | `Sessions` | 4, via `add_api_route` |
| `event_routes.py` | — | `Events` | 6, via `add_api_route` |
| `system_routes.py` | — | `System` | `/health`, `/system/pipeline` |
| `theme_routes.py` | `/theme`, `/admin/theme` | `Site theme` | Two routers (ADR-033): `router` holds the deliberately anonymous `GET /theme` (`Cache-Control: public, max-age=300` on both answers), and `admin_router` holds `PUT` and `DELETE /admin/theme`, each `require_admin`, each writing an `audit_events` row (`admin_theme_updated` / `admin_theme_reset`). The upsert retries as an update if a concurrent save won the insert. `admin_router` also holds the saved-theme library, `GET`/`POST /admin/theme/presets` and `PUT`/`DELETE /admin/theme/presets/{preset_id}`, each `require_admin`: a case-insensitive name clash or the 24-preset cap is a `409` with `code` `preset_exists` (plus `preset_id`) or `preset_limit`, a duplicate that races past the pre-check is caught at `uq_site_theme_preset_name_key` and answered the same way, writes audit `admin_theme_preset_created` / `_updated` / `_deleted`, and `DELETE` is an idempotent 204. None touches the `site_theme` row |
| `admin_log_routes.py` | `/admin/logs` | `Admin log monitoring` | `GET /admin/logs`, `require_admin`. Validates the query against fixed patterns for the cursor (`before`) and entry id (`after`), refuses both together (422), and hands the rest to `log_service.get_admin_logs` |
| `admin_contact_routes.py` | `/admin/contact` | `Admin contact inbox` | `GET /admin/contact` (`include_archived`, `limit` 1-100, `offset`), `PATCH` and `DELETE /admin/contact/{message_id}`, each `require_admin` - a superuser gets 403 whatever permissions it holds. Unknown id 404, malformed 422. A `PATCH` or `DELETE` that finds its row writes an `audit_events` row in the same commit (`admin_contact_archived` / `admin_contact_unarchived` / `admin_contact_deleted`, admin as actor, IP and user agent, `details` the `contact_id` only); a 404 writes none. Logic in `contact_service` |
| `admin_routes.py` | `/admin/users` | `Admin` | `GET /admin/users` (allowlisted fields plus `permissions`; `search`, `role`, `permission` - `permission_condition()`, the admin included - and `status` filters) and `PUT /admin/users/{user_id}/permissions`, which replaces the permission set in one transaction with its `admin_superuser_granted` / `_permissions_changed` / `_revoked` audit row, then runs `hunter.lifecycle.on_account_inactive` or `on_account_active` only when `hunter` was removed or added. Both `require_admin` |
| `analytics_routes.py` | `/admin/analytics`, `/analytics/app` | `Owner analytics`, `App activity` | Three guard lists, one per permission (ADR-037): `OWNER_ANALYTICS` on `overview`, `funnel`, `locations`, `llm`; `CLIENT_ERRORS` on `errors`; `VISITOR_IPS` on `ip-activity`. `app_router` serves the four aggregates anonymously from a one-minute cache |
| `contact_routes.py` | — | `Contact` | `POST /contact` (and `/contact/`), anonymous: honeypot → 200 with nothing sent or stored; otherwise `contact_service.record_pending` (committed before the send), `send_contact_email`, then `record_outcome`. Inside `record_pending` the cap check and insert run under `asyncio.timeout(CONTACT_PERSIST_TIMEOUT_SECONDS)` and the commit after it; a persistence failure or timeout is logged by type (`contact_persist_failed`, `contact_status_update_failed`) and never changes the answer, which the send alone decides (200 or 502) |
| `hunter_routes.py` | `/hunter` | `Hunter` | 39 paths: `router` (37) carries `require_permission(Permission.HUNTER)` (ADR-037), and `callback_router` (2) holds the Gmail and Microsoft OAuth callbacks, which have no bearer token |
| `hunter_automation_routes.py` | `/hunter` | `Hunter` | 12 paths, all `require_permission(Permission.HUNTER)`: automation status, confirm, pause and resume; `PUT /portal-automation` and `PUT /portal-automation/autonomous`; a portal account's `bot-access` and `status-checks`; and an application's `unschedule`, `resolve-uncertain`, `move` and `undo` |
| `hunter_discovery_routes.py` | `/hunter` | `Hunter` | 4 paths, all `require_permission(Permission.HUNTER)`: `GET /discovery/status`, `POST /searches/{search_id}/poll-now` (202), and the boards a user follows, `POST /boards` (`board_registry.add_board`) and `PATCH /boards/{board_id}` (`board_registry.set_muted`) |
| `hunter_export_routes.py` | `/hunter` | `Hunter` | 4 paths: `GET /follow-ups`, `POST /follow-ups/{application_id}/sent` and `/dismiss`, and `GET /applications/export` |
| `hunter_insights_routes.py` | `/hunter` | `Hunter` | Phase 3, router-level `require_permission(Permission.HUNTER)`: `GET/POST /experiments`, `GET /experiments/{id}`, `POST /experiments/{id}/stop`, `GET /insights/retargeting`, `POST /insights/retargeting/{report_id}/dismiss` |
| `hunter_network_routes.py` | `/hunter` | `Hunter` | Phase 3: contacts CRUD, `POST /contacts/import` (declared before `/contacts/{id}`), interactions and `POST /contacts/{id}/draft` |
| `hunter_prep_routes.py` | `/hunter` | `Hunter` | Phase 3: `/prep/sessions` (list, start, get, delete, `answers`, `complete`) and `/prep/briefs` (list, build, get, delete) |
| `hunter_sponsor_routes.py` | `/hunter` | `Hunter` | Phase 3: `GET /sponsors/status`, `GET /sponsors/lookup` |
| `hunter_language_routes.py` | `/hunter` | `Hunter` | Phase 3: `/translations` (list, create, get, delete, `{id}/docx`) and `POST /linkedin-text` |
| `hunter_ai_routes.py` | `/hunter` | `Hunter` | A user's own Bedrock API keys (ADR-030), router-level `require_permission(Permission.HUNTER)`: `GET/POST /ai-keys` (`POST` behind `require_step_up("ai_key")`), `PUT /ai-keys/active`, `POST /ai-keys/{key_id}/test`, `DELETE /ai-keys/{key_id}`. Every answer `no-store`; its `_NoEchoRoute` route class strips `input` and `ctx` from every 422 so a refusal never echoes the key |
| `quant_routes.py` | `/quant` | `Quant` | Quant (ADR-035): one router with `dependencies=[Depends(quant_enabled), Depends(require_quant)]` in that order (`require_quant = require_permission(Permission.QUANT)`, ADR-037), so every route 404s while `QUANT_ENABLED` is off, before auth, and needs Quant. The trading controls add a route-level `require_admin`: step-up, activate, pause, stop, deployment limits and risk, `PUT /limits`, `/portfolio-limits` and `/budgets`, the kill switch and alert acknowledgement; the shadow service refuses resuming a `paused` deployment for anyone but the admin. `POST /step-up` (Hunter's `grant_step_up` with `audit_event="quant.step_up.granted"`, `attempt_tag="quant_step_up"`); catalog, presets, ticker search and validation, `POST /universe/check` (read-only); deployments and their versions, pre-registration, limits, risk, shadow, `activate` (behind `require_step_up("quant_activate", gate=require_admin)`), pause, stop; global and portfolio limits, budgets, the kill switch; backtests, the holdout, jobs; the monitoring reads and alerts. Thin handlers over `services/quant/` |

**Route ordering matters twice.** `POST /auth/sessions/revoke-others` is
declared before `DELETE /auth/sessions/{session_id}` so the literal segment is
not captured as a UUID; `/sessions/{id}/events/summary` and `/funnel` are
registered before the paginated `/events` list for the same reason.

`chat_routes.py`, `theme_routes.py` and `contact_routes.py` are the routers that also hold handler
bodies — chat's streaming generator, telemetry write and transcript
persistence; the theme's single-row read, upsert, delete and audit write, and the saved-theme library's CRUD;
and the contact form's store-then-send sequence.

---

## `controllers/`

### `session_controller.py` (157 lines)

`create_session`, `session_heartbeat`, `end_session`, `get_session`. Creation
resolves the client IP server-side via `client_ip_from_request` (honouring
`X-Forwarded-For` only from a trusted proxy), truncates the user agent to 512
characters, signs the capability token, and sets the `rj_session_token_<session_id>` cookie
(`HttpOnly`, `SameSite=Strict`, `Secure` only over HTTPS so plain-HTTP local
development still works, `Max-Age` 24h). The three other handlers depend on
`require_session_access`, and `session_heartbeat` sets the cookie again, so it
outlives its day for a tab that keeps heartbeating - but not one the cap
retired while the browser still holds 20 (`session_cookie_renewable`).

### `event_controller.py` (479 lines)

The largest controller. Six handlers plus the SSE plumbing.

| Function | Role |
| :--- | :--- |
| `create_event` | Single insert; 404 for an unknown session; broadcasts via `spawn_background` |
| `create_events_bulk` | Per-row vocabulary filtering, batch insert, flush-reason tally, per-event broadcast |
| `stream_session_events` | The SSE endpoint: `hello` / `activity` / `pipeline` channels, replay, keep-alive, disconnect detection |
| `get_session_events` | Paginated list with a stable `created_at DESC, event_id DESC` ordering |
| `get_session_event_summary` | Two indexed round trips; zero-fills every declared type |
| `get_session_path_funnel` | One statement: a window-function CTE read by three branches, for the steps, the transition edges and the total |

Module constants: `SSE_KEEPALIVE_SECONDS = 15.0`,
`SSE_PIPELINE_INTERVAL_SECONDS = 2.0`, `SSE_RETRY_MS = 3000`. Helpers:
`_sse_frame` (serialises one named frame with an optional `id:`) and `_compact`
(the `{i,t,e,p,d}` wire shape).

Broadcasts always go through `spawn_background`, never a bare
`asyncio.create_task` — asyncio holds only a weak reference to a running task,
so a task whose result is discarded can be collected mid-await.

### `system_controller.py` (42 lines)

`health_check` (logs and returns 503 on a database failure) and
`pipeline_status` (delegates to `kafka_stream.pipeline_snapshot`).

---

## `services/`

### `auth_service.py` (1,847 lines)

The whole account domain. Constants: `PASSWORD_HISTORY_LIMIT = 5`,
`LOCKOUT_THRESHOLD = 5` and `LOCKOUT_DURATION` (15 minutes), the refusal texts
(`LOGIN_FAILED_DETAIL`, `PASSWORD_LOCKED_DETAIL`, `CODE_LOCKED_DETAIL`), and the
one-time-token purposes (`password_reset`, `magic_link`, `2fa_pre_auth`,
`email_verify`).

**Two lockout tallies**, `PASSWORD_TALLY` and `CODE_TALLY`, share three helpers.
`reserve_attempt` counts an attempt with an atomic `UPDATE … RETURNING` and
commits it *before* the credential is checked, returning False once the tally is
locked or the number passes the threshold. `record_failure` locks at the
threshold; `clear_tally` resets. `check_current_password` is the one
re-authentication check the routes that re-check a password share.
`consume_totp` checks a code and claims its 30-second step, so a code cannot be
used twice; `_totp_time` is its clock, a seam the tests walk forward.
`consume_second_factor` is what sign-in and disable call instead: six digits go
to `consume_totp`, anything else to `recovery_codes.consume_recovery_code`, and
it returns which factor matched (`TOTP_FACTOR` / `RECOVERY_CODE_FACTOR`) or
None, which the caller counts on `CODE_TALLY` exactly as a wrong TOTP.

| Function | Behaviour worth knowing |
| :--- | :--- |
| `issue_one_time_token` / `consume_one_time_token` | Mint, and claim with one conditional `UPDATE` that includes the **purpose**, so two concurrent redemptions cannot both win and a token minted for one flow cannot be spent in another. Expiry is checked after the claim, as `refresh_user_token` does. The caller commits |
| `register_user` | Lowercases the email; purges an account soft-deleted more than 30 days ago and frees the address. Returns `REGISTER_ACCEPTED` for every address: an existing one costs the same bcrypt hash and is mailed `send_existing_account_email` instead of a link |
| `authenticate_user` | Every refusal - unknown, purged, locked, wrong password - is the same 401 `LOGIN_FAILED_DETAIL` at the cost of two bcrypt verifications. Reserves on the password tally before checking; a correct password clears that tally, even with 2FA pending. Upgrades a legacy hash on success. A correct password for an account deleted within `ACCOUNT_REACTIVATION_WINDOW` reactivates it (`_reactivate`, logged `account_auto_reactivated`) only when 2FA is off; with 2FA on it answers the challenge and leaves the account deleted, deferring reactivation to `verify_2fa_login` |
| `refresh_user_token` | Rotation: revoke the presented `jti`, issue a new one |
| `revoke_user_tokens` | Revokes refresh tokens, ends active `user_sessions`, and voids unused one-time tokens (a pending reset link is a credential too) |
| `logout_user` | Ends one device's session: the row named by the refresh token in the body, or by the bearer's `sid` claim when there is no body. Only a pre-`sid` bearer still ends every session. 401 when neither names one |
| `change_user_password` | `check_current_password` → HIBP → reuse check (current + last 5) → archive old → set new → prune history → revoke everything → email |
| `request_password_reset` / `request_magic_link` | Identical generic response for every outcome, so neither enumerates accounts. `request_magic_link` sends a never-verified account no magic link: it issues a `password_reset` one-time token (`PASSWORD_RESET_TTL`, 15 minutes, shared with forgot-password) and mails it through `send_account_setup_email`, with the same insert, commit and background task as the magic-link branch. A magic link would vouch for a sign-up password nobody proved (pre-hijacking). The magic-link token carries `hint=email_hint(user.email)`, display text the SPA shows before redeeming; it is in no response. `email_hint` returns the full address with the domain as punycode; the masks it replaced (`r***@…`, then `ra***ev@…`) were impersonable, since a mask hides the length |
| `reset_password_with_token` | Burn the token first, then the same pipeline, plus clearing the **password** tally only - the code tally stays, or an inbox holder could reset between code guesses. The only caller of `confirm_address_if_unverified`. While the account is unverified the reuse check leaves out the current hash (history still counts), so a registrant finishing setup may keep their sign-up password |
| `delete_user_account` | Requires the literal phrase `DELETE` and the current password (`check_current_password`); soft delete with `ACCOUNT_REACTIVATION_WINDOW` (30 days) reactivation |
| `purge_deleted_accounts` / `run_account_purger` | Deletes every account soft-deleted more than the window ago; `ON DELETE CASCADE` takes its tokens, history, conversations and session rows. The window is compared in Python, as token expiry is. The runner goes at start and every 24 hours, and logs a failed run rather than ending |
| `setup_2fa` | **Refuses** if 2FA is already enabled — re-enrolling would overwrite the live secret and lock the account behind a factor nobody can produce |
| `enable_2fa` / `disable_2fa` | Both require the current password **and** a valid code, and both run **password (password tally) → state → code (code tally) → mutate → revoke → notify**. A state error ("2FA is not enabled") counts toward neither. Each revokes every *other* session and emails the owner. `enable_2fa` writes a recovery-code set (`recovery_codes.replace_set`) in the commit that sets the flag and returns it; `disable_2fa` takes a TOTP or a recovery code (`consume_second_factor`), deletes the set in the commit that clears the secret, and when a recovery code was used also queues `send_recovery_code_used_notification` (0 remaining) |
| `verify_2fa_login` | Burns the pre-auth `jti` (otherwise a captured token bought unlimited code guesses), then checks the **code tally only** - a password lock must not close the emailed-link route - and clears both tallies on success. Accepts an account deleted within `ACCOUNT_REACTIVATION_WINDOW` (`_within_reactivation_window`) only when the pre-auth token's `via` claim is `"password"` - a `"magic_link"` token, or one with no `via`, cannot reactivate, which closes the delete-vs-redeem race - and calls `_reactivate` only after the code passes, before minting tokens; any other inactive account is still a 400. Takes `BackgroundTasks`: the code goes through `consume_second_factor`, and a recovery code audits the sign-in as `2fa_recovery_code`, counts the codes left inside the same transaction, and queues `send_recovery_code_used_notification` |
| `regenerate_recovery_codes` | `POST /auth/2fa/recovery-codes`. Password (password tally) → state (400 if 2FA is off, uncounted) → TOTP only (code tally) → `replace_set` → commit → `send_recovery_codes_regenerated_notification`. Then `revoke_all_other_sessions` (a session minted with a leaked code must not outlive the set); the route sets `Cache-Control: no-store`, as `/2fa/enable` does |
| `verify_magic_link` | Redeems, then still routes through 2FA if enabled. Refuses a never-verified account with 400 (request a new sign-in link to finish setting up) and never confirms the address |
| `get_user_sessions` / `revoke_all_other_sessions` / `revoke_specific_session` | Session management for the account UI |

### `bedrock_service.py` (639 lines)

`BedrockService` wraps the runtime client; `bedrock_service` is the module-level
singleton. The client property returns the shared configured
`bedrock_runtime` when the region matches, and otherwise builds one with the
**same** `Config` — a caller asking for another region still gets the tuned
timeouts and retries rather than botocore defaults.

`_iter_blocking_stream(open_stream, queue_size)` is the important piece.
botocore's `EventStream` is a synchronous iterator whose `__next__` performs a
socket read; iterating it inside an async generator pins the event loop for the
whole model response, stalling every other request the worker handles —
including SSE keep-alives and the health check the deploy gates on.
Interleaved `await asyncio.sleep(0)` calls do not help, because the blocking
happens inside `__next__`. So a worker thread pumps items into a bounded
`asyncio.Queue` (`CHAT_STREAM_QUEUE_SIZE`), `open_stream` runs on that thread
too (the initial API call is off the loop as well), exceptions are re-raised to
the consumer, and a `threading.Event` tells the reader to stop when the client
hangs up. `BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS` bounds how long that thread
outlives an abandoned request.

`stream_chat_response(messages, system_prompt=None, model_id=None, session_id=None)` yields
`{"type": "delta", "text": …}`, then one `{"type": "metrics", "metrics": {…}}`,
or `{"type": "error", "error": …}`. Model routing is by id prefix: `anthropic.`,
`us.anthropic.` and `eu.anthropic.` use `invoke_model_with_response_stream`
(the API supporting ephemeral prompt caching on the system prompt); everything
else uses `converse_stream`. A `session_id` is sent on either path as
`requestMetadata` (a map for Converse, a JSON header for InvokeModel), which
tags the call in Bedrock's model invocation logs - a log label only, since
Bedrock keeps nothing between calls.

`DEFAULT_SYSTEM_PROMPT` holds the portfolio persona and the biographical facts
the assistant answers from. **It is the only system prompt a caller can reach.**

Hunter's non-streaming path is `converse_json(messages, max_tokens, documents=None,
system=None, target=None)`. With `target=None` it runs on the shared client and
`HUNTER_MODEL_ID` (the System key). A `BedrockTarget` - a user's own Bedrock API
key (ADR-030): `key_id`, `api_key` (kept out of `repr`), `region`, `model_id`,
`reads_documents` - runs it instead on `user_key_client(target)`, a
`bedrock-runtime` client for the key's region built on a private botocore
session: its credential resolver has no providers, so the instance role can
never sign the call, and its token provider reads a dict of its own rather than
`os.environ`, with `auth_scheme_preference="httpBearerAuth"`. The client is
built inside the worker thread with the call. `map_key_error` turns a
`ClientError` AWS pins on the key, its quota or the model into
`BedrockKeyError(code)` (`ai_key_refused`, `ai_key_throttled`,
`ai_key_model_unavailable`); timeouts and connection errors propagate
unchanged. `probe_key(target)` is the save-time check: one call with a system
prompt at `HUNTER_LONGEST_ANSWER_TOKENS` (8,000, the ceiling every Hunter
`*_MAX_TOKENS` stays under), which must succeed, then one with a tiny PDF, where
a `ValidationException` means the model does not read documents and is
returned as `False` rather than raised.

### `chat_history_service.py` (163 lines)

`compress_messages` / `decompress_messages` (zlib level 6 over UTF-8 JSON),
`generate_title_from_messages` (first user message, truncated at 45 characters),
`save_or_update_conversation` (upsert scoped by `user_id`),
`get_user_conversations` (summaries only — the blob is never selected),
`get_conversation_detail`, `delete_conversation`. Ownership is part of every
`WHERE` clause, so another user's conversation is indistinguishable from a
missing one.

### `contact_service.py` (172 lines)

The durable contact inbox. `record_pending` inserts and commits a `pending`
row before the send and raises on failure (the route decides that a failed
write must not stop the email). It bounds the count and a `flush()` of the
insert together with `CONTACT_PERSIST_TIMEOUT_SECONDS` (2.0) and commits
outside that wait, so a commit the server applied is never cancelled into a
row stuck `pending`; on PostgreSQL the same figure is the transaction's
`SET LOCAL statement_timeout`. It returns `None` and stores nothing
once `CONTACT_STORE_DAILY_CAP` (200) rows have arrived in the last 24 hours (a
soft cap: COUNT then INSERT, so concurrent posts can overshoot it),
logging `contact_store_capped` with the cap only - a global bound on what the
anonymous route can write, alongside the per-IP `CONTACT_RATE_LIMIT_PER_HOUR`;
the email still goes. `record_outcome` marks it `sent` with
`delivered_at`, or `failed`. `list_messages` (newest first, `id` as the
tiebreak so offset paging never skips or repeats a row, `total` over the same
filter), `set_archived` (archiving an archived row keeps its first time) and
`delete_message` back the admin routes; both take an optional `audit` row,
committed with the change and not written when the id is unknown.
`purge_old_contact_messages(db, now)`
deletes rows older than `CONTACT_RETENTION_DAYS` (365), and
`run_contact_retention` runs it at start and every 24 hours as the
`contact-retention` lifespan task, logging a failed run by type and retrying
on the next interval while re-raising cancellation. Nothing here logs a name,
address or message - only ids, statuses and exception types.

### `kafka_stream.py` (853 lines)

The ingest pipeline, the SSE registry, and the metrics behind
`/system/pipeline`. Despite the name it runs perfectly well with no broker.

**In-memory state** — `active_streams` (session → listener queues),
`replay_buffers` + `replay_last_touched` (per-session resume rings),
`batch_buffer` + `batch_lock` (pending writes), `_background_tasks` (strong
references to fire-and-forget tasks), `_recent_broadcasts` (a 2000-entry
monotonic deque behind the throughput figure), `METRICS` (the counter dict).

| Function | Role |
| :--- | :--- |
| `spawn_background` / `drain_background_tasks` | Fire-and-forget with a strong reference; awaited on shutdown |
| `register_stream` / `unregister_stream` | Listener lifecycle; raises `TooManyStreams` past `MAX_STREAMS_PER_SESSION`. The replay tail is deliberately **kept** after disconnect |
| `replay_since` | Answers `Last-Event-ID` from the ring |
| `deliver_local` | Fans one serialised event to this process's listeners; drops the **oldest** frame on a full queue |
| `broadcast_event` | `deliver_local` plus the optional `NOTIFY` relay |
| `_publish_fanout` / `_on_fanout_notify` / `run_pg_fanout` | Cross-instance relay over Postgres `LISTEN/NOTIFY`, on a dedicated connection (a listening connection cannot be pooled), with an `INSTANCE_ID` origin check and a 7800-byte payload cap |
| `prune_replay_buffers` | Reaps rings for sessions gone longer than `SSE_REPLAY_TTL` |
| `pipeline_mode` / `pipeline_snapshot` / `_simulated_kafka_stats` | The health report and its modelled Kafka stage |
| `save_batch` | Bulk write; recoverable failures return events to the buffer (capped at `MAX_BUFFERED_EVENTS`, overflow counted), unrecoverable ones are dropped and counted. A batch refused by a constraint (`IntegrityError`, e.g. one unknown `session_id`) is **bisected** rather than dropped: each half commits in its own transaction and only a single row still refused is dropped and counted, O(k log n) commits for k bad rows; an outage part-way through returns the unwritten rows to the buffer |
| `add_to_batch` / `periodic_flusher` | Size-triggered and time-triggered flushing |
| `process_incoming_event` | Decode → batch + broadcast (simulated events skip the batch) |
| `decode_payload` | Tolerates raw JSON, base64-wrapped JSON, bytes, and nested encoded payloads |
| `run_kafka_consumer` / `run_simulated_consumer` | Broker consumption with automatic fallback to the mock generator |
| `_record_lag` | Best-effort consumer lag, sampled on a timer rather than per message |
| `record_flush_reason` | Tallies client flush triggers for the `ingress` stage |

The simulated stage models depth asymmetrically — it rises immediately to the
arrival burst and decays geometrically (`DRAIN_PER_2S = 0.45`) against **wall
time**, with jitter seeded per two-second bucket, so a fast poller cannot
ratchet the reported queue upward.

### `hibp_service.py` (47 lines)

`check_password_breached(password)` — Have I Been Pwned range API using
k-anonymity: only the first 5 characters of the SHA-1 hash leave the process.
5-second timeout, and **fails open** (returns `False`) if HIBP is unreachable,
so an outage there does not block password changes.

### `log_service.py` (905 lines)

The admin Logs tab's reader and the buffer's trimmer. Vector appends journald
and log-file lines to the Valkey list `logs:list` with `RPUSH`, so the newest
entry is at the tail. `get_admin_logs()` reads backwards from the tail in
200-entry chunks, examining at most 5,000 entries a request (`SCAN_BUDGET`),
and serves three reads: the newest page plus a per-service warning/error
summary over the newest 1,000; an older page from a `before` cursor
(`"<head index>.<id>"`, re-found within 2,000 entries if the head was trimmed
since); and entries newer than an `after` id for live tail, flagging `gap` when
the anchor is not found or more arrived than `limit`. Each entry's id is a
SHA-1 prefix of its bytes. Normalization - service, level, timestamp,
structlog fields, journald noise stripped from `raw` - happens here rather than
in Vector's VRL, so it applies to entries already buffered; a record that
fails to parse is skipped, never fatal. Messages and `raw` are redacted
(bearer tokens, `Authorization` headers, password/token/secret/cookie values,
AWS key ids).

The RESP client is hand-rolled on asyncio streams (`redis://` or `rediss://`
with a verified certificate, `AUTH` and `SELECT` from the URL, `MULTI`/`EXEC`
for a consistent `LLEN` + `LRANGE`), because `redis-py` would be a new
hash-pinned dependency (ADR-021). One `LOGS_REDIS_TIMEOUT_SECONDS` deadline
covers a whole request. Every failure maps to one of four fixed `detail`
strings, so neither the response nor the log line can carry the URL or a
credential; `LOGS_REDIS_URL=off` answers `unconfigured`.

`run_log_trimmer()` is the `log-trimmer` lifespan task: `LTRIM logs:list -N -1`
every `LOGS_TRIM_INTERVAL_SECONDS`, warning once per outage and once on
recovery so its own warnings do not flood the buffer. Like the rate limiter it
assumes one API instance (ADR-012).

### `notification_service.py` (866 lines)

`send_security_notification_email`, `send_password_reset_email`,
`send_magic_link_email`, `send_account_setup_email` (the "finish setting up"
mail for a sign-in request from a never-verified account: the reset link, its
own copy), `send_2fa_change_notification`,
`send_recovery_code_used_notification(email, user_id, remaining)` (a recovery
code was spent; says how many remain) and
`send_recovery_codes_regenerated_notification(email, user_id)` (the old set no
longer works), all built on a shared `_send`. Neither recovery-code mail
carries a code.

- `_smtp_kwargs()` enables STARTTLS and certificate validation for anything that
  is not loopback. These messages carry live account-recovery credentials, so a
  man-in-the-middle on the relay is an account takeover.
- `_token_fingerprint()` logs a 12-character digest rather than the token —
  reset and magic links were once logged in full, putting a working
  account-takeover credential into the log stream.
- `_send` returns `False` rather than raising: the recovery endpoints answer
  identically whether or not an address exists, and surfacing "your mail server
  is down" through that channel would leak which addresses are real.

`send_contact_email` is the exception: it delivers a `POST /contact` message to
`CONTACT_EMAIL` with the visitor's address as `Reply-To`, escapes the HTML part
(its body is a stranger's), and its `False` is surfaced as the route's 502. The
message is stored by `contact_service` before this is called. Its logs carry
nothing personal: `contact_message_sent` on success; on failure
`contact_message_send_failed` with `smtp_host`, `error` (the exception type)
and `smtp_code` (an int or null) - never the sender's address or the
exception's text. `_send(..., user_id=...)` gives the two recovery-code senders
the same no-PII logging: the user id instead of the address, and on failure
only the exception type and `smtp_code`, since the exception text can echo the
recipient back.

`send_quant_alert(subject, lines, *, recipient=ADMIN_EMAIL)` mails one Quant
alert, or the daily P3 digest, to the owner; Quant's alert watcher
(`services/quant/alerts.py`) is its only caller. Its lines come from rows the
worker wrote, so they are treated as untrusted: each is HTML-escaped in the
HTML part, and the subject is reduced to one printable line (no CR or LF, so no
second header), capped at 200 characters and prefixed `[Quant]`. The mail links
to the Quant page's Alerts tab. The caller passes no credential, no alert
`detail` and no broker account data. It returns `False` on any failure (the
watcher then changes nothing and retries next tick) and logs
`quant_alert_email_send_failed` with the exception type and `smtp_code` only -
never the recipient, the subject or the exception's text.

### `recovery_codes.py` (116 lines)

Single-use 2FA recovery codes (`user_recovery_codes`). `CODES_PER_SET = 10`,
each `CODE_LENGTH = 10` characters of Crockford base32 (`ALPHABET`, 50 bits)
from `secrets`, displayed `xxxxx-xxxxx`. `normalise` strips whitespace and `-`,
lowercases and maps `o`→`0`, `i`/`l`→`1`, returning None for raw input over
`MAX_RAW_LENGTH` (16) or anything not ten alphabet characters; the auth schemas
call it, so a malformed code is a 422. `hash_code` is HMAC-SHA256 under a key
derived once at import as `HMAC(JWT_SECRET, "2fa-recovery-codes-v1")`, so
rotating `JWT_SECRET` voids every stored set.

| Function | Behaviour worth knowing |
| :--- | :--- |
| `replace_set` | Deletes the user's codes and adds ten fresh ones; returns the plaintext for the one response that carries it. Caller commits |
| `delete_all` | Caller commits, in the same transaction that clears the factor |
| `consume_recovery_code` | One conditional `UPDATE … SET used_at` on an unused row with the matching hash; True only when `rowcount == 1`, so a code cannot be spent twice, even concurrently. Caller commits |
| `count_remaining` | Unused codes, for the used-code mail |

Nothing in the module logs a code or a hash.

### `hunter/` (package)

Hunter, the staff job-application copilot (ADR-027). Every function takes the
caller's `User` and scopes each query to its `user_id`. The loops and the broker
run without a caller: they open a session per user, per shared board or per
lease, and scope every query to that user.

| Modules | Responsibility |
| :--- | :--- |
| `common.py` | Stable error codes and helpers, `utcnow`, `write_audit` |
| `vault_crypto.py` | The `Sealer` protocol: `KmsSealer` (envelope encryption, one key per purpose, the encryption context as AES-GCM AAD) and `LocalTestSealer` (`TESTING` only) |
| `step_up.py` | `grant_step_up(db, user, data, sid, request, *, audit_event="hunter.step_up.granted", attempt_tag="hunter_step_up")` - the caller names its audit event and lockout tag; Hunter keeps the defaults, Quant passes its own - and the `require_step_up(action, gate=require_permission(Permission.HUNTER))` dependency, whose grant one action spends. `gate` is the access dependency checked first: `require_admin` for Quant's `/activate`, so a superuser holding a grant cannot spend it on an admin action. `spend_step_up` is the conditional form a service calls itself. One grant per session (`refresh_tokens.step_up_at`), whichever page took it |
| `vault.py` | Portal accounts: import or generate, HIBP screening, rotate, reveal (rate-limited, audited, notified), Bitwarden CSV export, forget. `portal_identity` keys an account per tenant site for every registry vendor (Workday and Taleo per career site or section, SuccessFactors per `company`, Oracle per site, iCIMS per host, MyGreenhouse one per user); an email-code vendor's import may carry no password and is written `active`, `auth_kind='magic_link'`, bot access off |
| `catalog.py`, `question_catalog.json` | The 375-question catalog, validated at load, with the region filter |
| `profile.py`, `answers.py`, `searches.py` | Profile bounds and modes; the answer bank, sealing special-category values; saved searches |
| `documents.py`, `render.py` | Resume upload and sniffing, the one-time Bedrock parse, activation and locking (a delete refuses a variant of the running experiment, `variant_in_experiment`, and nulls `translations.source_document_id` first); PDF and DOCX rendering, which takes optional translated section headings for a translated resume. Sections run contact block, Summary, Skills, Experience, Projects, Education, Certifications. The PDF sets its text in DejaVu Sans, vendored under `server/services/hunter/fonts/` (sha256-pinned in `test_hunter_render.py`), so Latin, Greek, Cyrillic and symbols render, and a glyph DejaVu lacks (CJK) is drawn blank; `extract_text` reads it back through each font's ToUnicode CMap. Metadata is honest: author (and DOCX `last_modified_by`) is the contact name, title `"<name> - Resume"`, created/modified the render time, and no creator claim beyond fpdf2's own producer. Rendering is CPU-bound, so every call site runs it via `asyncio.to_thread` |
| `verify.py`, `tailor.py` | The L0-L3 verifier and immutable fingerprint; server-owned prompts, deterministic L1, package hash and diff. L2/L3 run decompose -> blueprint -> synthesis, with no LLM critic: synthesis prompts follow 5 Strategic Goals (domain alignment, impact-first XYZ framing, front-loaded hierarchy, factual grounding, executive cadence); a deterministic gate (`verify`, coverage of JD requirement terms, banned words) allows one targeted surgical retry at `temperature=0.2` passing the previous draft JSON and repair feedback, keeps the best accepted draft, and falls back to L1 on failure. Every bullet at L2/L3 is strictly checked against cited sources from the same role or project (cross-section sources reject at L2 and flag at L3); duplicate bullets reject; words lacking cited support flag as claims; and technologies only present in the skills inventory flag `skill_placement`. Fallbacks are recorded with explicit reasons (`model_failed`, `invalid_answer`, `failed_verification`, `coverage_floor`) in `TailoringOutcome.fallback_reason` and stored in `verification.tailoring` along with `jd_sha256` and `jd_truncated` (True when `len(jd_text.strip()) > tailor.JD_PROMPT_CHARS`). Calls to Bedrock Converse catch `ValidationException` mentioning sampling and retry once without `temperature`/`top_p` via `_converse_tolerant`. `headline_for` keeps the headline from outranking the seniority of the latest real title (it falls back to that title). Skills print `"Long (short)"` when the JD names a skill only by its other acronym form, and the decomposition's acronyms reach the synthesis prompt. Tailoring meters every Bedrock call of the run: the reported input and output tokens are summed over all of them, with the last call's model id (a user-key row counts the whole run). A recency-weighted length budget with JD requirement-relevance scoring caps bullets at 20 in total: hero roles 6, other roles 4, roles ended 8+ years ago 2, projects 3, trimming lowest-relevance bullets first while keeping at least one bullet per section |
| `budget.py`, `fit.py` | The `ai_usage` reservation ledger and metered calls; the deterministic fit score. `run_metered(db, profile, estimate, call, *, needs_documents=False)` asks `ai_keys.active_target` first: with a user's own key active it skips the ledger, still takes a background slot, passes the `BedrockTarget` to `call(target)`, counts usage on the key's row and turns a `BedrockKeyError` into `ai_keys.AIKeyFailed` (never retried on the System key); `needs_documents` refuses a key whose model cannot read files (`ai_key_no_documents`) before Bedrock. `REFUSED` is the tuple of refusals a caller catches, and `as_http` maps them to 429 (`ai_budget_exhausted`, `ai_busy`, `ai_key_throttled`) or 502 (any other `ai_key_*`) |
| `ai_keys.py` | A user's own Bedrock API keys (ADR-030): `list_keys`, `create` (registers the key with the log redactor, validates label, region in `REGIONS`, model id and key syntax, enforces `MAX_KEYS` (10), the unique label and `PROBES_PER_HOUR` (10, counted from `hunter.ai_key.probed` audit rows), probes, then seals under the `model` purpose with a context bound to user, row, version and region), `activate` (one transaction; `None` is the System key), `delete`, `test` (a re-probe whose failure is a 200 with `last_error`), and for the metered path `active_target`, `has_active_key`, `record_use` and `record_error`. Must not import `budget`, which imports it |
| `links.py`, `fetch.py`, `postings.py` | Link normalisation and canonical keys (`classify` also knows iCIMS, SuccessFactors, Taleo and Oracle job URLs; `TARGETS` gains `successfactors` and `oracle`; a Workday career site's own page classifies with its tenant and site as `board` and `site`); the allowlisted, SSRF-guarded fetch, whose `host_allowed` admits one non-ATS path - `en.wikipedia.org/api/rest_v1/page/summary/` for company briefs - and whose one POST, `guarded_post_json(url, body)`, sends a JSON body of at most 1 KB only where `workday_search_allowed(url)` holds (a `*.myworkdayjobs.com` or `*.myworkdaysite.com` host, the path `/wday/cxs/{tenant}/{site}/jobs`, no query), refuses any 3xx rather than follow it, and shares `guarded_get`'s pinning, size and time caps through one `_guarded` request path (`check_destination` and `_guarded` take the `allowed` predicate, and `_guarded` raises `ValueError` if extra headers would ride a redirect-following request); `guarded_get(..., headers=)` accepts extra headers only where `jsearch_allowed(url)` holds (https on 443, host `jsearch.p.rapidapi.com`, path exactly `/search`, no credentials or fragment) and only `X-RapidAPI-*` names (`[A-Za-z0-9-]`, any case) with printable-ASCII values of 1 to 512 characters - anything else is `FetchRefused` `headers_not_allowed` or `header_not_allowed` - and such a request refuses any 3xx (`redirect_refused`); the JSearch host is not on `host_allowed`'s list, so without those headers it is refused like any other; job-description extraction and intake, including `ingest_discovered` (a polled job becomes a posting and an application, with the filters applied, `sponsors.filter_reason` last; `source_kind` is `board_poll` or `search_api` - the latter stores `source='search'` and may have no board - and `queue=False` leaves a job `discovered`), `DISCOVERED_KINDS` (`board_poll`, `job_alert`, `search_api`, the operator's daily cap), `SEARCH_KINDS` (`board_poll`, `search_api`, a search's own caps) and `label_ghost` |
| `states.py`, `pipeline.py`, `applications.py`, `metrics.py` | The transition tables as data; the compare-and-set transition and the events ledger; the application actions, including scheduling an approval, resolving a `submit_uncertain` one, board moves and corrections, `fetch_job_description` (re-attempting intake scrape for blocked applications in `needs_input`), and `undo`; the funnel, replayed from the ledger as one effective path per application |
| `portal_vendors.py` | Phase 3's one portal table, standard library only and shared with the worker: `VENDORS` (`workday` - Phase 2's hosts, sender domains and consent text verbatim -, `icims`, `successfactors`, `taleo`, `oracle`, `mygreenhouse`), each with its host rule (Oracle also a `/hcmUI/CandidateExperience/` path), `auth` (`password` or `email_code`), `applies`, `creates_accounts`, `verify_by_mail`, DKIM sender domains and its own consent text; `vendor_for_url`, `current_version` (date plus 8 hex of the text's sha256), `signs_in_by_mail`, `APPLYING` and `CONSENTABLE`. Every vendor but Workday is modelled from documentation and fixtures and marked experimental |
| `executors.py` | Who can submit: `form_bot` for an exact Greenhouse, Lever or Ashby apply host, `portal_bot` for a portal vendor's tenant (`PORTAL_HOST_SUFFIXES` and `portal_vendor` derived from the registry's applying vendors) when that vendor is in `executor_for`'s `portal_vendors` set - the old `portal_automation=True` still means `{'workday'}` -, otherwise the user |
| `pace.py` | The pure slot calculation: active window and days, daily cap (the lower of the user's and the admin's, 25 when unset), minimum interval, `next_eligible_at` and the per-company caps, in the user's time zone with the DST rules |
| `leases.py` | The API's side of scheduling: pace inputs read from the ledger, consent state, pause and resume, anomaly detection, the lease reaper, `GET /automation/status` |
| `autopilot.py` | The `hunter-autopilot` loop: twelve isolated steps that reap, sweep, tailor, auto-approve and promote. Under `autonomous` only, `auto_approve` also takes a portal-vendor job whose vendor's Autonomous opt-in holds (`_autonomous_vendor`) and routes it through `applications._portal_route` - `scheduled (portal_bot)` or `awaiting_verification (portal_account_pending)`, `approved_by = 'system'` - skipping one that would create an account once `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` `bot_created` accounts were made in the last rolling 24 hours (`_accounts_created_recently`, counted from `hunter.vault.account_created` audit rows, a revived account included) |
| `broker_protocol.py`, `broker.py` | The worker's wire format; the secrets broker the API serves on a Unix socket. Phase 3: the portal gate is checked per `account.vendor`; `portal_credentials` for a `magic_link` account returns the login email with no password, still spending the one attempt first; `portal_account_created` goes to `awaiting_verification` only for a `verify_by_mail` vendor; `mail_code` takes one code per sign-in attempt and refuses one whose host is not the tenant's (`code_host_mismatch`); and the new op `portal_status_rows` (MyGreenhouse only, ≤ 100 rows, live lease) matches rows to the user's Greenhouse applications - by job id at 1.00, by company key and title at 0.60 - and inserts pending `portal` suggestions (`rule_id='mygreenhouse'`) |
| `portal_gate.py`, `portal_accounts.py` | Whether a vendor's portal automation is available to a user - `available(profile, vendor='workday', now)`: the operator's switch, the per-vendor opt-in and a consent to that vendor's current version within 30 days (Workday's in its two columns, the others' in `portal_automation[vendor]`), and `record` to store it (which keeps the Autonomous keys only over a re-enable while the vendor's opt-in and consent were still live, and drops them on disable); the Autonomous account-creation opt-in (ADR-034) - `autonomous_accounts_available(profile, vendor, now)` (`available` plus `autonomous_version` equal to `portal_vendors.autonomous_version(vendor)` and `autonomous_at` within 30 days), `autonomous_enabled`, `autonomous_expires_at` and `record_autonomous`, kept as `AUTONOMOUS_KEYS` in `portal_automation[vendor]`; the portal accounts the bot uses - a `pending_creation` account with a sealed generated password for a vendor that creates accounts, an `active` `magic_link` one with no secret for Oracle |
| `discovery.py`, `alerts.py`, `filters.py` | The `hunter-discovery` loop that polls shared boards (its Greenhouse parser stores `board_registry.vendor_apply_url`, Greenhouse's embed form, as the apply URL). `staff_searches` lists every valid, unpaused staff search, oldest first, and `interests` is that list filtered to a search that names boards or whose scope is `known` or `all`; and `wants_board` gives a board to a search that lists it or, for those scopes, whose owner follows it unmuted (`followers_of`); `register_boards` also follows each listed board for its owner (`origin='search'`), and `lease_due` leases only a board somebody follows unmuted - no Workday board while `HUNTER_WORKDAY_DISCOVERY_ENABLED` is off. `run_pass` polls the leased boards in an `asyncio.TaskGroup` under `Semaphore(POLL_CONCURRENCY)` (4), each board in sessions of its own and no transaction open across a request; `poll_board` sends a form vendor's board to `_poll_list` (one conditional GET) and a Workday site to `poll_workday`, which sends at most `HUNTER_WORKDAY_MAX_PAGES` POSTs of 20 results a poll, shared first page first by the distinct search texts (the roles, ≤ 100 characters) with the first text rotating hourly (`_workday_searches`; a text that fails costs only itself, and the board fails only when every POST did), matches the results without keywords, reads each new match's description (and re-reads postings the results no longer show) through the job GET (`workday_job`, only for a Workday link on a Workday host), at most `HUNTER_WORKDAY_JD_PER_POLL` shared across the poll's users, matches again with keywords, and closes a posting only on its own 404 - never for absence from the results. With `HUNTER_DIRECTORY_SWEEP_PER_HOUR` above 0 and a `scope='all'` search, `run_pass` also leases `directory_budget()` (`ceil(per_hour * interval / 3600)`) directory boards through `lease_directory` (origin `directory`, no unmuted follower, not polled within `DIRECTORY_RECHECK` 24 h, never-polled first; no Workday while it is off) and polls them in the same task group, tallied as `directory_<outcome>`: every `scope='all'` search whose owner has not muted the board is interested, a user it creates an application for follows the board (`postings.ingest_discovered(..., board_origin='directory_match')`), and a board nobody wants waits 24 h rather than 60 min. The pass then runs the paid keyword search (`job_search_api.run`, tallied as `search_api_<outcome>`), the employer match and then the enrichment sweep, each isolated; `_caps` and the status's found counts count `postings.SEARCH_KINDS`, and `GET /discovery/status` adds `employer_match_status` and `job_search_api.status`; the job links in a job-alert mail (read only from a job-board or ATS sender domain), found without fetching anything - `extract_jobs` returns each as a `JobHint(url, title, company, location)` read from the layout (plain-text lines above the URL, or the anchor text and the blocks after it; a layout it does not know gives the URL alone), which `mail_rules.parse` carries as `MailFacts.job_hints` and `postings.ingest_alert_link(hint=)` stores with no request; the pure ghost-job and salary filters |
| `board_registry.py` | Which public boards a user is known to care about (ADR-034): `harvest(db, user, link, origin)`, called from link intake, board-poll intake and alert intake, keeps one shared `boards` row per Greenhouse, Lever or Ashby board, keyed `(ats, region, token)`, and from Phase B per Workday career site, keyed `(workday, tenant, site)` with its `host` - `workday_site(link)` keeps one only when the host is Workday's own (`portal_vendors.vendor_for_host`) and on the fetch allowlist and tenant and site are single path segments - plus one `user_boards` row per user and board (EU Greenhouse is skipped; a repeat is a no-op); `board_key`, `find_board`, `ensure_board` (`site`/`host` for Workday; a targetless `ON CONFLICT DO NOTHING` either partial unique index absorbs), `ensure_link_board`, `follow`; the user's own boards - `known_boards(db, user)` (newest first, at most `KNOWN_BOARDS_LIMIT` 500, for `GET /discovery/status`), `add_board` (`POST /boards`: classify the URL, 422 `unknown_board`; return an existing follow as it is, unmuted; a Workday row that is not healthy - disabled, failing, or never answered 200 - takes the added URL's host and is re-enabled and made due (`_rehost`; a healthy row's host never moves, and harvest never rewrites one); otherwise `BOARDS_PER_USER` 500 → 422 `boards_limit` and `BOARD_ADDS_PER_HOUR` 60 manual follows → 429 `too_many_boards`, then follow with `origin='manual'`; nothing fetched), with a `CAPPED_ORIGINS` (`directory_match`, `search_api`) harvest never following past `BOARDS_PER_USER`, and `set_muted` (`PATCH /boards/{id}`, the caller's own `user_boards` row or 404); and `vendor_apply_url(link)`, the vendor's own apply page - Greenhouse's `boards.greenhouse.io/embed/job_app?for={token}&token={id}` (EU: `boards.eu.greenhouse.io`), Lever's and Ashby's job page, Workday's canonical posting URL - which classifies back to the same canonical key |
| `board_directory.py` | The board directory (ADR-034, Phase C): the operator CLI `python -m server.services.hunter.board_directory import --file PATH [--source common_crawl\|csv]` (`csv` by default for a `.csv`/`.csv.gz` name, `common_crawl` otherwise; a `.gz` is read through gzip). CDX JSON lines and CDXJ lines (`urlkey timestamp {json}`) are read by their `url`; a CSV has a `url` column or `ats,token[,site,host]`, and an ats/token row is turned into the vendor's board URL so both layouts pass the same `links.classify` and `board_registry` harvest rules (and must classify back to their own token and site). Bad and non-board lines are counted in `skipped` by reason. The missing boards are inserted with `origin='directory'` in one transaction, in batches of `INSERT_BATCH` (1000) with `ON CONFLICT DO NOTHING ... RETURNING`, and an existing board is never changed; every run writes one `board_imports` row. No network call. Exit 0 with one JSON line (`source`, `filename`, `sha256`, `rows_read`, `boards_seen`, `boards_added`, `skipped`); 2, with nothing written, for an unreadable file (missing, not UTF-8, broken gzip, a CSV error), a CSV of unknown layout or a usage error |
| `job_search_api.py` | The paid keyword search (ADR-034, Phase D): JSearch on RapidAPI. `run(session_factory, now, transport, resolver)`, called by `discovery.run_pass` after the board polls and before the employer match, does nothing unless `enabled()` (`HUNTER_JOB_SEARCH_API_KEY` non-empty and `HUNTER_JOB_SEARCH_CALLS_PER_DAY` above 0). It takes `discovery.staff_searches` with `criteria.use_search_api` and a query (`query_for`: the roles joined by ` OR `, ` in ` and the first location, at most `QUERY_MAX_CHARS` 200, later roles dropped first; no role, no query), oldest first, skips one `searched_today` in its owner's local day (an `audit_events` row `hunter_search_api_call`, `{search_id, provider}`), and stops once the cap is reached. `reserve_call` is one transaction: one UPDATE that raises `search_api_usage.calls` for `(jsearch, UTC day)` only while below the cap, plus that audit row, so a failed call counts. The request is `guarded_get` of `/search?query=...&page=1&num_pages=1&date_posted=3days` with `X-RapidAPI-Key` and `X-RapidAPI-Host`. `parse_results` reads at most 20 results and 10 apply options each (https, at most 2048 characters, no credentials, whitespace or control character); each must pass `discovery.matches`. `choose` prefers a form vendor's or portal vendor's (`portal_vendors.APPLYING`) apply link. `ingest` works in three steps so no transaction is open across a request: what is new and fits (a vendor result matched without its keywords), then each vendor job read from its own ATS (`postings.fetch_description`, at most `VENDOR_READS_PER_CALL` 10 a call), then the writes. A vendor job takes the ATS's text, title, company and pay, never JSearch's, is matched again in full, and is ingested with `source_kind='search_api'` on the vendor's own apply URL (`vendor_apply_url`), attached to its board when Hunter keeps one and followed with `origin='search_api'`; one whose ATS cannot be read (or past the read budget) falls back to the result's LinkedIn or Indeed link, then its `other` link, or is dropped; a LinkedIn- or Indeed-only result becomes that posting with the result's title, company, locations and description, `queue=False`, for the employer match; anything else an `other` posting. Salary is kept only for an annual or unstated period, and the usual daily caps apply. Logs carry provider, search id, status, counts and `loggable(url)`, never the key, the query or the job text. `status(db, now)` is the discovery status's `search_api {enabled, calls_today, cap}` |
| `board_resolver.py` | From a company name to its boards: `slug_candidates(company)` (at most 3, from `links.company_key`, each matching `BOARD_TOKEN_PATTERN`; none for `unknown`, `confidential`, `stealth`) and `resolve(session_factory, company, ...)`, which probes each slug on the Greenhouse, Lever and Ashby board APIs through `fetch.guarded_get` only. A Greenhouse board is `confirmed` only when its name keys to the company; a Lever or Ashby one is a `candidate`. Answers are cached globally in `company_lookups` for `HUNTER_COMPANY_LOOKUP_TTL_DAYS` (an `error` for an hour); probes over `HUNTER_RESOLVER_PROBES_PER_HOUR` in the last hour give `deferred` with no request, and a 429 gives `throttled`, which ends resolving for the pass. No transaction is held across a request |
| `employer_match.py` | The employer match (ADR-034, behind `HUNTER_EMPLOYER_MATCH_ENABLED`): `run` checks up to `HUNTER_EMPLOYER_MATCH_PER_PASS` LinkedIn/Indeed postings per pass (`select_candidates`: no alias yet, an application movable or late, an active, unpaused staff owner with job checking on; `unchecked`, `no_match` under 3 checks and 24 h old, or `no_board` past the lookup TTL), finds the twin - a direct one from the apply link, or the one listing job on the owner's `user_boards` or the resolver's boards whose `title_key` and `locations_compatible` match (a followed Workday site, listed only while `HUNTER_WORKDAY_DISCOVERY_ENABLED` is on, is searched for P1's title, one page through `discovery.workday_search`; a Workday board is never guessed) - and applies the wrong-employer guard (Greenhouse's board name; a guessed or followed Lever/Ashby board needs the company named in the description; a direct twin from LinkedIn's offsite apply link needs a board already followed from another job, a company that keys to the LinkedIn one, or a description that names it). It then creates P2 (`source_kind = 'employer_match'`) and moves a movable application onto it by one compare-and-set UPDATE and queues it (`employer_matched` event), records a late one's twin (`employer_twin`, state `late`; `switch` moves it, by itself in Autonomous mode), or skips it as `duplicate_posting` when P2 already has one, then aliases P1 (`duplicate_of_id`). Each stage opens its own session |
| `enrichment.py` | Guest LinkedIn job enrichment for `needs_input` applications through `postings.fetch_description` (Hunter's own User-Agent): one attempt per application ever, `HUNTER_ENRICH_PER_HOUR` attempts an hour counted from `enrich_attempted` events, the first 999/429/403 ends the sweep; manual batch auto-fill, and `auto_enrich_sweep`, run only from `discovery.run_pass` after the employer match |
| `followups.py`, `export.py` | Follow-up reminders with a drafted text Hunter never sends; the CSV and XLSX applications export |
| `mail_connect.py`, `mail_sync.py`, `mail_auth.py`, `mail_rules.py`, `mail_classify.py`, `suggestions.py` | Gmail and Microsoft Graph OAuth, IMAP and forwarding; polling (Gmail, Graph delta, IMAP) and the SES queue - the Gmail and Graph readers return `(found, cursor)` and the cursor (`gmail_after`, `graph_delta` / `graph_next`) is stored only after the whole batch is processed, a failed fetch raises instead of skipping a message, and IMAP advances `imap_last_uid` per message; DMARC-aligned DKIM, read from `Authentication-Results` by an RFC 8601 tokenizer (`mail_auth.dkim_pass_domains`); the rules, matching and redaction, where an exact match moves an application only from a plausible sender (`mail_rules.plausible_status_sender`: a known ATS, the inbound-forward domain or the employer, never a consumer mailbox) and is otherwise a suggestion; the Bedrock fallback (no daily cap, an accepted risk in `SECURITY.md`); status suggestions. `mail_sync` stores portal verification links and sign-in codes for every registry vendor, by a DKIM-aligned sender in that vendor's `sender_domains` (Phase 2's `PORTAL_SENDER_DOMAINS` is gone) |
| `variants.py`, `abstats.py`, `retarget.py` | Phase 3 resume experiments: create and stop (adopting the leader through `documents.activate`), and `pick_master`, which `applications._master_for` asks only when neither the request nor the search names a master - the variant with the fewest assigned applications, ties by `sha256(application_id:document_id)`, setting `resume_experiment_id`; the pure statistics (Wilson 95% intervals, a two-sided two-proportion z-test against the best variant, Bonferroni by `k - 1`, verdict `collecting`/`leader`/`no_clear_winner`); and the seven deterministic retargeting rules over the user's last `HUNTER_RETARGET_PERIOD_DAYS`, generated lazily on read. No Bedrock call |
| `contacts.py`, `outreach.py` | The contacts CRM: list, CRUD, the interaction log, the CSV import (Hunter's or LinkedIn's `Connections.csv` header, 1 MB and 2,000 rows, dedupe by email else name plus `company_key`) and the 2,000-contact cap; fixed `mailto:` draft templates (`referral_request`, `informational`, `reconnect`, `thank_you`). No contact reaches Bedrock and nothing is fetched or sent |
| `prep.py`, `briefs.py`, `citations.py` | Text-only mock interviews (questions and per-answer feedback through `budget.run_metered`, any `answer`/`sample_answer` key dropped, `HUNTER_PREP_SESSIONS_PER_DAY` counted from audit rows); cited company briefs from the job description, pasted notes and optionally the Wikipedia summary through `fetch.guarded_get` (`HUNTER_BRIEFS_PER_DAY`); and the pure citation check that keeps a bullet only when its 8-300-character quote is in the named source's text after whitespace and case folding |
| `sponsors.py` | H-1B / LCA sponsor data: the pure CSV parser (`HEADER_ALIASES` for both Employer Data Hub layouts and the LCA disclosure layout, H-1B rows only, wages annualised, refusing an unknown layout), the operator CLI `python -m server.services.hunter.sponsors import --source uscis_hub\|dol_lca --fiscal-year YYYY --file PATH [--dry-run]` (replaces that source and year in one transaction; exit 0 with a JSON line of counts, 2 for `unknown_layout` or a usage error, 1 for an unreadable file; it runs only under `__main__`), the lookup over each source's newest three years (`exact`/`likely`/`none` on `links.company_key`) and `filter_reason` (`sponsor_unknown`, only while data is loaded) |
| `translate.py`, `translate_check.py`, `linkedin_text.py` | Translating a structured resume or a text into one of 12 `LANGUAGES` with the immutables and skills as a do-not-translate glossary, rendered to DOCX on demand; the pure consistency check (numbers in locale-normalised form, protected entities verbatim, a length ratio with denser bands for `ja`, `ko`, `zh`); and LinkedIn headline (≤ 220) and About (≤ 2,600) text checked for invented numbers and organisations. A failed check stores `passed=false`; the two share `HUNTER_TRANSLATIONS_PER_DAY`, counted from the rows |
| `retention.py`, `lifecycle.py` | The retention sweep; pausing, unscheduling and disconnecting when an account is deleted or loses the Hunter permission (`on_account_inactive`), lifting that pause when it is granted again (`on_account_active`), and `reconcile(db, dry_run)` behind the operator CLI `python -m server.services.hunter.lifecycle reconcile [--dry-run]`: every account not at `ADMIN_EMAIL` whose stored `perm_hunter` is false and that still has an unpaused profile, a `scheduled` application or a mail connection; exit 3, acting on nothing, under the kill switch |

`bedrock_service.converse_json` is their one way to the model: non-streaming,
on the server-owned `HUNTER_MODEL_ID`, returning parsed JSON and token counts.
Each of the eight metered call sites (`documents`, `applications`, `postings`,
`mail_classify`, `prep`, `briefs`, `translate`, `linkedin_text`) hands
`budget.run_metered` a `call(target)` that forwards `target` to
`converse_json`, so a user's own active key reaches every AI feature; only the
resume parse passes `needs_documents=True`. The autopilot's tailoring step
skips its budget-headroom gate for a user with an active key
(`ai_keys.has_active_key`).

`states.py`, `executors.py`, `pace.py`, `broker_protocol.py` and
`portal_vendors.py` import the standard library and nothing else, because the browser worker imports them
([`hunter_worker/`](#hunter_worker)); an import added to one is a change to the
worker's trust boundary.

**The state machine and who moves it.** `states.TRANSITIONS` is the Phase-1
table (`discovered` through `offer`), open to every actor but the worker; no path
in it enters a Phase-2 status. `PHASE2_TRANSITIONS` adds the moves into and out
of `scheduled`, `submitting`, `submit_uncertain` and `awaiting_verification`,
keyed by the actor allowed to make each one, and `pipeline.transition` refuses
anything else with 409 `invalid_transition`:

| Actor | Moves it may make in addition to `TRANSITIONS` |
| :--- | :--- |
| `user` | `ready_for_review` to `scheduled` or `awaiting_verification`; `scheduled` back to `ready_for_review`; `submit_uncertain` to `submitted`, `ready_for_review` or `skipped`; `awaiting_verification` to `ready_for_review` or `skipped` |
| `system` | The autopilot, the reaper and the broker: `ready_for_review` to `scheduled` or `awaiting_verification`; `scheduled` to `ready_for_review` or `awaiting_submission`; `submitting` to `submitted`, `scheduled`, `needs_input`, `awaiting_submission`, `awaiting_verification` or `submit_uncertain`; `awaiting_verification` to `scheduled` or `awaiting_submission` |
| `worker` | Only its own row, no Phase-1 move: `scheduled` to `submitting` or `ready_for_review`; `submitting` to `scheduled`, `needs_input`, `awaiting_submission`, `submit_uncertain` or `awaiting_verification`. Never `submitted` |

`submit_uncertain` is left only by the user: nothing automatic guesses whether
a click it cannot confirm reached the employer. `LIFECYCLE_TRANSITIONS`
(`scheduled` to `ready_for_review`) is the account lifecycle's own table, passed
to `transition` as `allowed=`. Every transition writes one `application_events`
row; `EVENT_DETAIL_KEYS` is the allowlist for its `details`, and
`WORKER_EVENT_DETAIL_KEYS` and `WORKER_EVENT_TYPES` are the subsets the worker
may write itself. `pipeline._clean` keeps numbers and booleans as they are and
flattens every other value to a string, except a key in
`STRUCTURED_DETAIL_KEYS = {"unconfirmed_claims"}`, which stays a list: the one
place the ledger holds user-written text (ADR-032).

**Board corrections and undo.** `states.CORRECTIONS` holds the moves
`TRANSITIONS` refuses that a person may still make from the board: any
post-submission status (`POST_SUBMISSION`: `submitted`, `responded`,
`interviewing`, `offer`, `rejected`, `withdrawn`) to any other, `queued` from
`skipped` or `failed`, and un-apply (`submitted` to `awaiting_submission`). No
actor's `allowed_moves()` includes them, so a mail suggestion, `record_outcome`
or the worker can never make one; only `applications.move` and
`applications.undo` pass them to `pipeline.transition` as `allowed=`.
`applications.allowed_moves` offers un-apply only for a `user_reported`
submission with `submitted_via = "user"` (the server's column, so a worker-written
proof cannot claim it), adds `ready_for_review` from Applying, and never offers `scheduled`,
`submitting` or `tailoring`. A correction clears the `{from}_at` of the outcome
it leaves, keeps or sets the `{to}_at` it enters, and back in `submitted`
re-arms `follow_up_due_at` unless the follow-up was dismissed or sent twice.
Un-apply clears the submission record and the sealed answers snapshot but keeps
the tailored document, its lock and the approval. `tailor_application` from
Applying first moves to `ready_for_review` with the approval cleared. Board
moves record `details.via = "board"` and `/skip` records `"skip"`;
`applications.undo` reverses the latest event only when it is such a user
transition, at most `UNDO_WINDOW` (10 minutes) old, still current, and in
`states.UNDOABLE`. The undo writes `via: "undo"`, so it is never undoable, and
restores the block reason the move cleared, which the move or skip recorded as
`details.prior_block_reason` (an `EVENT_DETAIL_KEYS` code).

**Metrics.** `metrics.effective_paths` replays the transition ledger in
`(created_at, id)` order into one path per application. A correction truncates
the path to the last time the application held the status it returns to, or
replaces the last step when it never did; the funnel, `response_rate`, ghosting
and the group rates all come from those paths. With no correction in the ledger
the figures equal counting every event.

**Scheduling.** With `HUNTER_WORKER_ENABLED` on, approving an application in
`review_each`, `review_documents`, `auto_strong` or `auto_all` (not `copilot` or
`paused`) whose apply URL has an executor schedules it at the next slot
`pace.next_slot` gives; a pace refusal ends in `awaiting_submission` with the
refusal as `block_reason` (`window_empty`, `company_cap`), and anything else
ends there as `adapter_not_available`, which is also the whole result with the
switch off. A Workday application approved before its portal account exists
waits in `awaiting_verification (portal_account_pending)` instead. The slot is
ledger-based: the daily count and the minimum interval come from
`submit_clicked` events in the user's local day, and `leases.pace_inputs` reads
them.

`leases.reap` handles a `submitting` row whose lease expired: with a click
journaled it becomes `submit_uncertain` and pauses the user's automation, and is
never retried; without one it is rescheduled at the next slot, or sent back as
`awaiting_submission` once `HUNTER_MAX_ATTEMPTS` (3) is spent or the pace
refuses. Three consecutive outcomes from `leases.ANOMALY_REASONS`
(`adapter_error`, `form_changed`, `page_timeout`, `navigation_blocked`,
`confirmation_missing`, `captcha_present`, `login_wall`, `portal_login_failed`),
or any move into `submit_uncertain`, pause automation (`auto_anomaly`) and hand
every `scheduled` row back for review; resuming from that pause restarts a short
warm-up.

**The loops.** Each takes its session from a factory, so a test drives one pass
directly, and a failure in one user or one step is logged by type and stops
nothing else.

| Loop | Interval | Does |
| :--- | :--- | :--- |
| `autopilot.run_autopilot` | `HUNTER_AUTOPILOT_INTERVAL_SECONDS` (30) | In order: reap expired leases and time out unverified Workday accounts; pause on an anomaly or an uncertain click, keep nothing `scheduled` while paused, fail closed on a sign-in whose result never arrived (a spent login attempt unreported for 15 minutes), hand work waiting on an account that needs attention to the user; return system approvals whose 30-day consent lapsed (`HUNTER_CONSENT_MAX_AGE_DAYS`) and keep one pending portal suggestion per move; tailor one queued application per user; auto-approve up to five per user, never a row with a journaled click (`first_click_at`); promote Workday applications whose account became `active`, a clicked one going to `awaiting_submission (confirmation_missing)` instead of being scheduled; apply exact portal status matches, only to `interviewing`, `offer`, `rejected` or `withdrawn` and only for a portal application still in the suggestion's `from_state` |
| `discovery.run_discovery` | `HUNTER_DISCOVERY_INTERVAL_SECONDS` (300) | Register the shared `boards` rows that unpaused searches name (and follow them for their owners), lease the due ones somebody follows unmuted (`FOR UPDATE SKIP LOCKED` on PostgreSQL, a compare-and-set everywhere), poll at most 4 at once - each form vendor's board with a conditional GET through `fetch.py`'s guard, a Workday career site with its job-search POST behind `HUNTER_WORKDAY_DISCOVERY_ENABLED` - and match the results per interested user; with `HUNTER_DIRECTORY_SWEEP_PER_HOUR` above 0 and a `scope='all'` search, also sweep a budgeted number of unfollowed directory boards not polled for 24 h. A failure backs off `min(6 h x 2^n, 24 h)` and the tenth in a row disables the board; at most `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` (50) new postings per user per local day. After the polls, the same pass runs `job_search_api.run` (the paid keyword search, off unless `HUNTER_JOB_SEARCH_API_KEY` and `HUNTER_JOB_SEARCH_CALLS_PER_DAY` are set; each opted-in search at most once a local day), then `employer_match.run` (so a twin listed this pass, or a LinkedIn job the keyword search found, is found) and then `enrichment.auto_enrich_sweep` (so a matched job is never sent to LinkedIn for its text), each isolated so its failure does not fail the pass |

`autopilot.auto_approve_reason` names the first condition that keeps an
application for the user: not an auto mode, consent expired, paused, still in
warm-up, unverified claims, a rewrite level above 2, a failed verification, an
unresolved answer, no executor, a fit under `auto_min_fit_score` (or no fit
score; `auto_strong` and `autonomous` only), or a full `max_ready_backlog`. An
approval it does make is `approved_by = 'system'` with an `auto_approved` event.

**Autonomous (ADR-032).** Under `apply_mode = 'autonomous'` the same function
skips the unverified-claims and rewrite-level checks and accepts a document
verified `pass` or `flagged` (`AUTONOMOUS_VERIFICATIONS`); a `rejected`,
unverified or missing document still gives `verification`. Every other reason
is unchanged, and a paused profile reads as `not_auto_mode`. Its
`auto_approved` event adds `autonomous: true` and `unconfirmed_claims`, built by
`autopilot.claim_log`: `{id, text, reason}` per claim, at most 200
(`CLAIM_LOG_LIMIT`), `text` and `reason` each cut to 500 characters
(`CLAIM_TEXT_LIMIT`). The application detail returns them as
`events[].details`, which `applications` fills for `auto_approved` events only.
`autonomous` is in `leases.AUTO_MODES`, `profile.AUTO_MODES` (so turning it on
takes the step-up and consent) and `applications.SCHEDULING_MODES`.
Under `autonomous` alone, "no executor" does not stop a portal-vendor job whose
vendor's Autonomous opt-in holds (ADR-034): it is routed through its portal account
as a user's approval would be, under the rolling 24-hour account cap.

**The broker.** `broker.serve` binds the socket at `HUNTER_BROKER_SOCKET` in a
`0750` directory, as `0660`, both in `HUNTER_BROKER_GROUP`, and closes any
connection whose `SO_PEERCRED` uid is not `HUNTER_BROKER_WORKER_UID`. A frame is
a 4-byte big-endian length and UTF-8 JSON, at most 262,144 bytes, with a
10-second read timeout; a peer that cannot frame a message is disconnected, not
answered. `broker_protocol.OPS` is the closed set of eleven operations, each
dispatched in a session of its own:

| Operation | What it releases or records |
| :--- | :--- |
| `ping` | The worker's liveness (online when it pinged within 60 seconds), served by `GET /automation/status` |
| `profile_fields`, `resolve_fields` | Identity fields from the profile; answers for the form's questions, a special-category one only when its mode is `saved`, and a match by wording only against answers that may speak for the application's company (`answers.hash_index`) |
| `report_needs_input` | Adds each form question outside the plan to the plan and to the answer bank as `ask`, recomputes the package hash, clears the approval and the lease, and moves `submitting` to `needs_input` (`form_question_unanswered`); refused (`BAD_ARGS`) once `submit_clicked_at` is set, because after a click only `submit_uncertain` can follow |
| `pre_click` | Checks the locked document and the package hash against the approved snapshot |
| `complete_submission` | Seals the answers as sent (the resolved values only when they were resolved for this application, otherwise the plan alone), then `submitting` to `submitted` as actor `system` with `submitted_via = 'auto'`, merging `followups.due_values`; idempotent for the same token |
| `mail_code` | A sealed code or link from `mail_codes`, consumed on release: an ATS's post-submit security code for the `submitting` application, a portal account's verification link, released only for the expected host, or (Phase 3) an email-code vendor's sign-in code (`otp`), released only within the one sign-in attempt `portal_credentials` just spent and, for an application subject, only when the account's tenant host is the apply host |
| `portal_credentials`, `portal_account_created`, `portal_account_verified`, `portal_login_result` | Every registry vendor's (Workday, iCIMS, SuccessFactors, Taleo, Oracle, MyGreenhouse): a credential released only to the tenant's own origin - for an email-code (`magic_link`) account the login email with no password, the attempt still spent before the reply -, `portal_account_created` moving the account to `awaiting_verification` only for a vendor that verifies by mail (else `active`), and what happened on the portal |
| `portal_status_rows` | Phase 3, MyGreenhouse only: up to 100 `{company, title, status, url}` rows from its applications list, matched API-side to the user's Greenhouse applications (by job id at 1.00, by company and title at 0.60) and written as pending `status_suggestions` for the user, never auto-applied |

Every operation but `ping` names a subject and its lease token and is checked
in a fixed order: the token (constant-time), the lease unexpired, the status
the operation expects, the user active and still staff, the profile neither
paused nor suspended. A failure answers `lease_invalid`, `paused` or
`not_staff` (`broker_protocol.STOP_CODES`), and the worker stops the job. The
other codes are `unknown_op`, `bad_args`, `code_host_mismatch`,
`origin_mismatch`, `bot_access_disabled`, `login_blocked`, `not_available` and
`internal_error`. With `HUNTER_PORTAL_AUTOMATION_ENABLED` off every portal
operation answers `not_available`; with it on, the ones that release something
also need the profile's opt-in with a current consent and the account's
`bot_access_enabled`. The broker logs the operation, the subject id, the code
and the duration, never its arguments or result.

### `quant/` (package)

Quant's API services (ADR-035, the spec's "PR 3 contract"). From the worker
package they may import only `server.quant_worker.catalog.{base, params,
registry, preregistration, family}`, `server.quant_worker.alloc.policy` and
`server.quant_worker.data.calendar` (the alert watcher's market hours), all
standard library and Pydantic, so the API never loads NumPy, Polars or DuckDB
(R4). Every owner write commits one `audit_events` row, `quant.<action>`, ids
only.

| Module | Holds |
| :--- | :--- |
| `common.py` | The reason codes, `quant_enabled()` and `paper_trading_enabled()` (read through `settings` at call time), `DERIVED_SOURCE` (a derived list's `universe_provenance.source`) and `OVERRIDE_REASON_MIN` (20), `dec()` (exact `Decimal` from a stored `NUMERIC`), `invalid()` / `pydantic_errors()` (422 lists with no input echoed), `audit()`, `get_deployment()` (with a row lock on PostgreSQL) and `current_version()` (the highest). The clock, `coded`, `conflict`, `not_found` and the audit writer are Hunter's (`services/hunter/common.py`), reused |
| `presets.py` | The frozen universes (`multi_asset_20`, `sector_spdrs_11`, the `us_stocks_rule` rule preset; created 2026-11-30, immutable structures - `test_presets_frozen` pins a digest), `catalog_out()` and `presets_out()` |
| `instruments_catalog.py` | The curated facts the lake lacks: `LEVERAGED_INVERSE` and the cash-like list, and `ASSET_CLASS_BY_TICKER` for the presets' members and common ETFs. **Not exhaustive** - the lake has no fund name; an addition is a reviewed code change |
| `tickers.py` | Ticker search and the §8 rules against `quant.instruments` (refuse, warn, per-list), symbol resolution (the listed permaticker, else the latest delisted), and the asset-class decision (the owner's override wins; a stock is `equity`; an unknown fund is assumed `equity` with a warning; a curated cash-like fund stays refused for trend templates whatever class it is given). `RULES` maps each issue code to its rule family (`TickerIssue.rule`: `list`, `reference`, `history`, `liquidity`, `fund_type`, `broker`, `asset_class`), and `blocking_first()` orders refusals before warnings |
| `deployments.py` | Create, edit and version (A8: version n+1 only when the canonical `config_hash` or `offline_trials` changed; `config_hash` is `registry.config_hash`, the worker's own), pre-register, `stage` (A6: `backtested` is derived), `readiness()` in the contract's order, and the lifecycle - shadow, activate (stores `activation_label` and `activation_backtest_run_id`; on a `rejected` run requires `ActivateIn.override_reason`, 20-500 characters after trimming, checked after readiness, stored as `activation_reason` and audited with `verdict` and `override`, else 422 `override_reason_required` - R141; writes `state.ramp = policy.ramp_initial(today)` at the first paper activation), pause, stop (`state.stop`; liquidate-now spends a step-up). The API owns `state.ramp` and `state.stop`; the worker merges its own keys. Universes: `resolve_universe()` takes a preset, a custom list or a derived one (R137) - `_resolve_derived()` re-derives the refused set server-side through `derive()` (a `Derivation`: the preset without every ticker it is refused over, the rest re-validated with the preset's asset classes) and refuses 422 `preset_not_refused`, `universe_drop_stale` or `ticker_validation_failed`; the result is stored as a hindsight-selected custom list with `universe_provenance`. `check_universe()` backs `POST /quant/universe/check`, judging a universe as Create would and writing nothing; `_ticker_refusal()` builds the 422 detail, blocking issues first, with `refusals` and `warnings` split |
| `preset_check.py` | The read-only CLI `python -m server.services.quant.preset_check` (R136): every list preset against every template it fits, or a typed `--tickers` list, through `check_universe()`; one JSON line per check with each rule family `passed` / `warned` / `refused` and the derivable list; exit 0, 1 (anything refused) or 2 (usage). Opens nothing on import ([`OPERATIONS.md`](OPERATIONS.md#set-up-the-quant-worker)) |
| `limits.py` | Per-deployment dollar limits and risk thresholds, global limits, portfolio limits (the C2 values are ceilings, A10), budgets and the kill switch. Each write compares the request with the stored row - or the §10 defaults and the C2 table - as exact Decimals and calls `spend_step_up` only when something moves toward more risk, after validation and before the write. "Committed capital" is the paper book: `paper`, or `paused` with `mode = paper`. Also the API's arming (R95): `api_armed()` is `quant_enabled() and paper_trading_enabled()`, `publish_arming()` writes it to `controls.api_paper_armed` / `api_armed_at` (dark or not - going dark disarms the worker), and `run_arming_publisher()` is the `quant-arming` lifespan task that calls it at start-up and every `ARMING_REFRESH_SECONDS` (60), retrying a failure after `ARMING_RETRY_SECONDS` (5, 15, 30) then every 60 s, for as long as the API runs (R111) |
| `research.py` | Queues `backtest` jobs with exactly the payload the worker's `parse_backtest` accepts, one active job per dedupe key (`backtest:<mode>:<version>`, `backtest:combined:<sha256[:32] of the sorted ids>`, `holdout:<version>`); the holdout; run and job reads, passed through as the worker stored them (a job error cut to 500 characters); `ready_run()`, the succeeded run of the version's exact hash on a passed snapshot. `verdict_state()` gives each run `judged`, `pending` or `not_judged` with the reason from `NOT_JUDGED_NOTES` (a failed run or grid, a walk-forward or combined run, or a single run with no grid job, R139); `run_snapshot_out()` the snapshot a run read and its non-blocking issues (R140); `family_holdout()` the first holdout run in the version's trial family, keyed by `catalog.family.family_key` as the worker keys it (R141), and `source_holdout()` the same for the source preset's family of a derived list, display only (R137), both through `_first_holdout()`; `data_quality_out()` a factor-family run's data-quality flag from its snapshot's issue counts against row counts (`DQ_RULES`: `unexplained_moves` over 0.5% of `sep` rows, `unresolved_ticker_rows` over 1% of any of `sep`, `daily`, `sf1`, `actions`; display only, R140); `enqueue_broker_check()` queues one `broker_check` job (dedupe key `broker_check`) for the requested tickers `quant.instruments` lists, normalised and deduplicated, 422 `broker_check_nothing_to_check` when none is, audited `quant.broker_check.requested` (R138) |
| `monitoring.py` | Bounded reads of what the worker writes - overview, exposure, orders, fills, NAV (756 sessions), risk events, data health (the newest 20 snapshots, the instrument count and as-of date, the heartbeat with the jobs it reported running) - the latest snapshot's issue-example tickers looked up in one read of at most `TICKERS_LOOKED_UP` (200) permatickers - and the alert inbox with its acknowledgement. The ledgers fill as the worker's trading cycle runs: shadow deployments write NAV rows only, paper deployments also orders, fills and sub-ledger positions |
| `alerts.py` | The alert watcher (R72), a lifespan task (`quant-alert-watcher`) started only when `QUANT_ENABLED`; the worker has no SMTP credential. Every `WATCH_INTERVAL_SECONDS` (60), each step in its own session closed before any mail goes out: (1) during NYSE regular hours (09:30-16:00 New York on a `data/calendar` session day) a newest `worker_heartbeats.beat_at` older than 2 minutes, or none, opens or bumps the `api:heartbeat` P1 (`source = 'api'`, the same open-incident upsert as `db.raise_alert`), and outside those hours a newest beat over 10 minutes old (a clean stop included; an empty table is left to the P1) opens or bumps the `api:heartbeat_gap` P2; (2) every unacknowledged P1 is emailed at once and again every 30 minutes until acknowledged; (3) every unacknowledged P2 never emailed, once; (4) after 18:00 New York, one P3 digest per New York date - the latest account NAV (equity, day return, drawdown), the day's order and fill counts, the open allocation proposals and up to 50 un-emailed P3 alerts - de-duplicated by an `events` row `alert_digest_sent`; a day with nothing to report sends nothing. At most `MAX_EMAILS_PER_TICK` (20) sends a tick, P1 first; each send's bookkeeping (`last_emailed_at`, `email_count`) is its own commit, so a crash re-sends at most one message, and a failed send changes nothing. A mail carries severity, title, kind, counts and times - never `detail`, a credential or a broker account id. Single instance (ADR-012): two watchers would each email the same incident |

---

## `auth/`

### `security.py` (238 lines)

`ALGORITHM = "HS256"`, `ACCESS_TOKEN_EXPIRE_MINUTES = 30`,
`REFRESH_TOKEN_EXPIRE_DAYS = 30`.

Passwords are **bcrypt over a SHA-256 hex digest**, which sidesteps bcrypt's
72-byte truncation. `verify_password_scheme` returns `(matched, needs_rehash)`
so a legacy row (bcrypt over the raw password) can be migrated on the one
occasion the plaintext is available — a successful login. Without that flag the
fallback would be permanent and no row would ever migrate.

`spend_verification_time(rounds=1)` burns `rounds` bcrypt verifications,
building its dummy hash lazily on first use so the cost lands on a request
rather than every process start. Every login refusal that skips the real check
calls it with `rounds=2`, which is what a wrong password costs.

None of these runs on the event loop. `auth_service` hands each one to
`run_bcrypt(fn, *args)`, which runs it on an anyio worker thread under a
limiter of one fewer than the core count. bcrypt releases the GIL, so the loop
keeps serving chat and SSE while it hashes. Inline, one password change -
fourteen checks, since every history miss also tries the legacy scheme -
froze the worker for about four seconds. The reuse check is one
`matches_any(password, hashes)` call, so it takes one thread hop, not six. Call
sites pass the function they imported, so a test that patches that name still
sees the call.

Token constructors: `create_access_token`, `create_refresh_token`,
`create_password_reset_token`, `create_pre_auth_token` (which records a `via`
claim, `"password"` from `authenticate_user` or `"magic_link"` from
`verify_magic_link`), `create_magic_link_token` (which takes an optional
display-only `hint` claim).
`verify_token(token, expected_type)` decodes and enforces the `type` claim,
mapping expiry and invalidity to 401 with `WWW-Authenticate: Bearer`.

### `dependencies.py` (216 lines)

`get_current_user` — decodes the bearer token, parses `sub` as a UUID, loads the
user, and rejects a missing (404) or inactive (400) account. Exception chaining
is suppressed with `from None` so parser internals never reach an
unauthenticated caller; the cause is logged instead.

`get_optional_current_user` — same, but returns `None` instead of raising. This
is what makes `POST /chat` (also served as `/chat/stream`) and
`POST /chat/summarize` work for both anonymous and signed-in callers.

`resolve_role(user)` - `admin` for the verified `ADMIN_EMAIL` account,
`superuser` for a `superuser_granted_at` row, else `user`; everyone is `user`
under the kill switch (empty `ADMIN_EMAIL`). `role_condition(role)` is its SQL
mirror. On top of it (ADR-037): `has_permission(user, p)` - the admin holds all
five permissions, a superuser exactly its true `perm_*` columns, anyone else
none - `permissions_of(user)` (the held set in canonical order, what `/auth/me`
and the user list return) and `permission_condition(p)` (the SQL mirror, the
admin included). `require_admin` gates admin-only routes;
`require_permission(p)` is `functools.cache`d, so each permission has one
dependency object that a router-level and a route-level use share, and it
answers 403 `"Not permitted."` whichever permission is missing.

### `permissions.py` (37 lines)

Pure data, importable by the schemas, the dependencies and the migration test
without a cycle: `Permission` (`StrEnum`, canonical order `owner_analytics`,
`client_errors`, `visitor_ips`, `hunter`, `quant`), `PERMISSION_COLUMNS` (each
value's `users` column) and `ADMIN_PAGE_PERMISSIONS` (the three that open
something on `/admin` itself).

### `session_token.py` (122 lines)

Capability tokens for anonymous analytics sessions.
`sign_session(session_id)` = `hmac_sha256(JWT_SECRET, "analytics-session:{id}")`
— a domain separator so a value signed here can never be mistaken for one signed
elsewhere under the same key. `token_matches` uses `hmac.compare_digest`, since
a plain `==` leaks the shared prefix length through timing.

`_extract` reads header → cookie → query parameter, in that order.
`assert_session_access` raises 403 with a body identical whether or not the
session exists. `require_session_access` is the FastAPI dependency form.
`verified_session_id(request)` is the optional form, for the chat routes: the
`X-Session-ID` header's UUID when the caller also holds its token, otherwise
`None` rather than a 403, because the chat is anonymous by design.

---

## `middlewares/`

All four are **pure ASGI** (`__call__(scope, receive, send)`) rather than
`BaseHTTPMiddleware`, so they add no per-request `Request` construction on the
hot event-ingest path.

| Module | Behaviour |
| :--- | :--- |
| `request_id.py` | Sets `scope["request_id"]` and appends `X-Request-ID` |
| `body_size.py` | 413 on an oversized `Content-Length`, and again mid-stream via a wrapped `receive` that raises `BodyTooLargeError` |
| `rate_limit.py` | Sliding windows (chat / contact / auth / username check / admin logs at 120/min / general) keyed by `_rate_bucket(client IP)` - the address for IPv4, the /64 for IPv6 - with `_normalise_path` stripping the `/api` mount prefix; 1-in-100 probabilistic pruning bounds memory. No-op when `TESTING=true` |
| `server_timing.py` | Appends `Server-Timing: app;dur=<ms>` measuring handler time only; left off `/auth/*`, where it would time an enumeration attack |

---

## `utils/`

| Module | Contents |
| :--- | :--- |
| `ip_utils.py` | `parse_proxy_networks` (CIDR list from `TRUSTED_PROXY_IPS`, invalid entries logged and skipped), `is_trusted_proxy`, `client_ip_from_request` (walks `X-Forwarded-For` right-to-left for the first non-proxy address, only when the direct peer is itself trusted) |
| `role_utils.py` | `ensure_alternating_roles` — drops empty messages, merges consecutive same-role turns, prepends a synthetic user turn if the conversation starts with an assistant, and preserves the Converse `[{"text": …}]` shape when the input used it. `_extract_text` normalises string / list / dict content |
| `logging_config.py` | `setup_logging()` — structlog with ISO timestamps, exception formatting and a JSON renderer, plus stdlib `basicConfig` at `LOG_LEVEL`. Called once from `main.py`; without it the library ran on its defaults and `LOG_LEVEL` did nothing. `register_secret(value)` adds a value the `redact_registered_secrets` processor then replaces in every later line; Hunter registers each secret it handles |

---

## `hunter_worker/`

Hunter's browser worker (ADR-028): `python -m server.hunter_worker`, a separate
process under its own systemd unit and database role. It drives headless
Chromium through employer-hosted application forms and nothing else, so it holds
little worth stealing: no AWS credential, no JWT secret, no KMS key id and no
access to a secret table. What it needs beyond that, it asks the API's broker
for, one operation at a time, bound to a live lease.

| It needs | It gets it from |
| :--- | :--- |
| The next application to run, its lease, the click journal, its non-secret terminal moves | The database, as the `hunter_worker` role: column-level grants plus four guard triggers, which also make the click journal append-only for it ([`DATABASE.md`](DATABASE.md#the-hunter_worker-role)) |
| Identity fields, answers, a mailed code, a portal credential | The broker, which checks the lease before it releases a value |
| Recording a submission, sealing the answers sent, appending a form question | The broker; the worker has no path to `submitted` |
| The transition tables, the executor table, the pace calculation, the frame format | The four standard-library-only modules of `services/hunter/` ([above](#hunter-package)) |

What the package may import is fixed (R48) and held by an AST scan in
`tests/backend/unit/test_hunter_worker_isolation.py`: the standard library,
SQLAlchemy and asyncpg, Playwright, `server.db.database`, `server.models.hunter`,
`server.config.env`, and `states`, `pace`, `executors`, `broker_protocol` and `portal_vendors`.
Never `server.config.settings`, boto3, botocore, the sealer or any other API
service. A second test imports every module in a subprocess and fails if any of
those ended up loaded.

| Module | Role |
| :--- | :--- |
| `__main__.py` | The entry point. Refuses to start, exit code 78, while its environment holds `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_SECURITY_TOKEN`, `AWS_PROFILE`, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`, `AWS_CONTAINER_AUTHORIZATION_TOKEN`, `AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE`, `AWS_WEB_IDENTITY_TOKEN_FILE`, `AWS_ROLE_ARN`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `JWT_SECRET` or any `HUNTER_*KMS_KEY_ID`; and, on PostgreSQL, while its database user is not `hunter_worker` or that role is a member of another (`db.confinement_problem`: the guard triggers bind `current_user = 'hunter_worker'` and are inert for anyone else, so the API's `DATABASE_URL` in its env file would switch them off). SIGTERM and SIGINT stop it between jobs |
| `config.py` | The variables it reads and nothing else (`READS`): `DATABASE_URL` (naming the `hunter_worker` role), `HUNTER_BROKER_SOCKET` (default `/run/hunter-broker/broker.sock`), `HUNTER_WORKER_ID`, `HUNTER_WORKER_POLL_SECONDS` (15), `HUNTER_LEASE_SECONDS` (90, at least 30), `HUNTER_CODE_WAIT_SECONDS` (240), `HUNTER_CONSENT_MAX_AGE_DAYS` (30), `HUNTER_MAX_ATTEMPTS` (3), `HUNTER_PORTAL_AUTOMATION_ENABLED`, `HUNTER_BROWSER_EXECUTABLE`, `HUNTER_PORTAL_CONSENT_SHA256`, `HUNTER_PORTAL_STATUS_INTERVAL_HOURS` (12), `HUNTER_SHUTDOWN_GRACE_SECONDS` (60, and a larger value is lowered to 60) |
| `db.py` | Its own async engine: a pool of two plus one overflow, pre-ping because it idles between jobs; and `confinement_problem`, the startup check that the connection is the confined role |
| `store.py` | Every statement it issues. Core statements that name their columns, never an ORM load of a whole `profiles` row and never `RETURNING`, so each fits the role's grants. Every write after the claim is fenced by the lease token and `status = 'submitting'` |
| `runner.py` | The loop: ping the broker every 20 seconds, then claim one job and run it; a registry of job kinds (`application`, then the three portal account kinds); a portal application's vendor comes from the registry (`executors.portal_vendor`) |
| `broker_client.py` | The worker's side of the socket: one request in flight, reconnect on demand with a short backoff, `BrokerError(code)`, whose `stop` is true for `lease_invalid`, `paused` and `not_staff` |
| `browser.py`, `guard.py` | Chromium with its own sandbox on by default (`launch(sandbox=True)`; the runner and `__main__` never pass `False`, which exists for the tests and the spike's `--unsandboxed` in a root shell), launched with `--force-webrtc-ip-handling-policy`, `--webrtc-ip-handling-policy=disable_non_proxied_udp`, `--disable-background-networking`, `--disable-sync` and `--no-pings`, so it makes no WebRTC/UDP or background request the route handler never sees, and every context gets an init script (`NO_WEBRTC`) that removes `RTCPeerConnection`, whose TCP/TURN path the UDP policy does not cover; a fresh context per job with no stored state, downloads, service workers or permissions; every request through `guard.allowed` with the adapter's declared hosts, aborting the 16th main-frame navigation and every WebSocket. Playwright's route handler sees only the first URL of a redirect chain, so a context `request` listener (`BrowserJob.on_request`) re-checks each redirected request: one that fails the guard sets `navigation_limit_hit`, freezes the job's egress and closes the page. Adapters also require the main frame to be on the vendor's apply host (`guard.on_hosts`: `https`, port 443 or none, no userinfo, no IP literal; the tenant host for Workday) before typing and before the click, else `Retry('navigation_blocked')` or `Manual('form_changed')`. The guard is pure: `https` on the default port without userinfo, `data:` only for images and fonts, never an IP-literal host |
| `adapters/` | One module per vendor behind an `ADAPTER` instance: `greenhouse`, `lever`, `ashby`, `workday` and, from Phase 3, `icims`, `successfactors`, `taleo` and `oracle` - profiles of the generic `portal.py` driver (`PortalProfile` selectors and flags; `PortalDriver` with Workday's sign-in, create-account, verify and candidate-home rules, plus Oracle's email-code sign-in through the broker's `mail_code` within the one attempt; `PortalAdapter` for the stage walk), all experimental and modelled from documentation and fixtures. `mygreenhouse.py` holds only a profile (it reads statuses, never applies). `base.py` is the contract and the outcomes (`Submitted`, `NeedsInput`, `Manual`, `Retry`, `Uncertain`, `StopJob`); `form.py` is the engine the form vendors share: a label over `LABEL_LIMIT` (1,000) characters ends in an ellipsis (which a wording hash drops, so `plan_fill` never sends a cut consent, attestation or special-category label for an answer: a required one gives `Manual('form_changed')`, an optional one stays blank), stale `data-hunter-ref` / `data-hunter-option` marks are cleared before the controls are enumerated, a form over `MAX_CONTROLS` (400) gives `Manual('form_changed')`, and the job's egress is frozen before it reports 'not sent'. The vendors are exactly `executors.FORM_VENDORS` plus the registry's applying portal vendors, and a test holds the two equal |
| `jobs.py`, `drivers.py` | The portal account jobs, claimed under their own lease: `account_create` (vendors that create accounts), `account_verify` (vendors that verify by mail) and `status_check`, through `drivers.driver_for(vendor)` - Workday's module unchanged, or a profile-bound `PortalDriver`; MyGreenhouse's status check hands its rows to the broker's `portal_status_rows`. Only for a user whose opt-in for that vendor and 30-day consent to its current text hold: `store._account_candidates` filters on it in SQL per vendor, so lapsed rows cannot fill the page, and `claim_account` re-checks the chosen row (`portal_consent.automation_open(..., vendor)`). The create click is journaled first (`portal_account_created`), so a creation with no visible result stays `awaiting_verification` |
| `portal_consent.py`, `portal_status.py` | The sha256s of reviewed consent texts (the shipped list is empty on purpose) and the per-vendor consent rule; each vendor's candidate-facing status phrases (`to_state(text, vendor='workday')`, `VENDOR_STATUS_MAPS`) mapped to an application status, exact matches only |
| `spike.py` | `python -m server.hunter_worker.spike`: launches Chromium exactly as the worker does, fills a fixture form through the request guard, and prints one JSON line. `--probe-egress` fails if a connection to the metadata service or a private range succeeds |
| `deploy/` | `hunter-worker.service`, the systemd unit template (`IPAddressDeny` over the metadata service and every private range, `ProtectHome=tmpfs`, `RestartPreventExitStatus=78`, `TimeoutStopSec=120`, which the stop budget is sized against), and `hunter-worker.Containerfile`, the rootless Podman fallback for a host whose kernel forbids unprivileged user namespaces. The repo-root `.containerignore` and `.dockerignore` keep every `.env` file, key and virtualenv out of its build context, and the Containerfile fails the build if a `.env*` file, an `id_rsa*` / `id_ed25519*` key, a `.venv`, or a `.pem`, `.key` or `.p12` file is in the image anyway |

**One application job.** `store.claim_next` takes the oldest due `scheduled` row
(`FOR UPDATE SKIP LOCKED` on PostgreSQL, a compare-and-set on `(status,
version)` everywhere), re-reads the pace from the ledger, and moves a system
approval whose consent lapsed back to `ready_for_review`. A pace that is not yet
open pushes `scheduled_at` on and claims nothing. A claim for a user who already
has a `submitting` row trips `uq_hunter_applications_one_submitting` and is
skipped. The claim writes the lease, counts the attempt and appends `transition`
and `lease_claimed` events. While the adapter runs, a heartbeat extends the lease
every third of its length and a lost lease cancels the adapter. The click is
reachable only through `prepare_click`, which runs the broker's `pre_click`,
commits the journal (`first_click_at`, `submit_clicked_at` and a
`submit_clicked` event) and refuses with less than 20 seconds of lease left.
Then:

| Outcome | Result |
| :--- | :--- |
| `Submitted` | The broker's `complete_submission`, retried for up to 60 seconds inside the lease (on a stop, cut to the 100-second stop budget less one broker call's timeout); if the record cannot be made, `submit_uncertain` |
| `NeedsInput` before the click | The broker's `report_needs_input`: `needs_input` with the approval cleared |
| `Manual(reason)` | `awaiting_submission` with that reason: a closed posting, a visible CAPTCHA, a form that changed; 'not sent' is only reported after the job's egress is frozen, and becomes `Uncertain` if a request left meanwhile |
| `Retry(reason)` | `scheduled` again, ten minutes times the attempt later; `awaiting_submission (attempts_exhausted)` at `HUNTER_MAX_ATTEMPTS`; `submit_uncertain` once a click is journaled |
| Anything after the click that cannot be confirmed | `submit_uncertain`, which only the user resolves and which is never retried |

A job that stops without a click (a lost lease, a stop code from the broker) is
left to the API's reaper, which knows the pause and attempt rules; the one
exception is `package_changed` or `document_mismatch`, which the worker settles
itself as `awaiting_submission`. On SIGTERM the worker
stops claiming; a job that has not journaled its click goes back to `scheduled`
with its attempt refunded, and one that has gets `HUNTER_SHUTDOWN_GRACE_SECONDS`
(at most 60) to record what happened. Its completion retry is held to
`runner.STOP_BUDGET_SECONDS` (100) less one broker call's timeout, inside the
unit's `TimeoutStopSec=120`; a record that cannot be made in time ends
`submit_uncertain` by the worker's own hand rather than being killed mid-retry.

Logs carry ids, kinds, outcomes and reason codes, never an answer, a code, a URL's
query string, a lease token or an exception message.

---

## `quant_worker/`

Quant's research and paper-trading worker (ADR-035): `python -m
server.quant_worker`, a separate process under its own systemd unit
(`deploy/quant-worker.service`) and the `quant_worker` database role. It drains
`quant.jobs`, each job in its own capped child process (at most
`QUANT_MAX_HEAVY_JOBS` heavy ones, plus one light one beside them), writes its
heartbeat from its own thread, and holds the numerics
stack (Polars, DuckDB, NumPy) the API never loads. It runs six job kinds:
`ingest` (PR 1), `backtest` and `sensitivity_grid` (PR 2), `trading_cycle`
and `monitoring` (PR 4), and `broker_check` (R138). Since PR 3 the
admin API ([`services/quant/`](#quant-package), `routes/quant_routes.py`)
queues the research jobs and writes the deployment versions they read; the
worker in turn writes `quant.instruments`, which the API reads to validate
tickers. The API reads `QUANT_ENABLED` (404 on every `/quant` route while off,
and the `quant-alert-watcher` lifespan task only while on) and
`QUANT_PAPER_TRADING_ENABLED` (the `paper_trading_disabled` readiness code)
from `config/settings.py`; the worker reads its own copy of the paper flag
before it builds a broker client (CB12), so arming paper trading takes both.
The API's copy also reaches the worker through `quant.controls.api_paper_armed`,
which the `quant-arming` lifespan task writes, with a fresh `api_armed_at`,
at start-up and every 60 s; the worker treats it as a lease, armed only while
`api_armed_at` is at most five minutes behind its clock and at most 60 s ahead. Both copies
parse through `server.config.env.flag_value` (only `true` is on).

What it may import is fixed: the standard library, SQLAlchemy, asyncpg, httpx,
Polars, DuckDB, NumPy, Pydantic (the templates' parameter schemas),
`server.db.database`, `server.db.schemas`, `server.db.types`,
`server.db.quant_worker_grants`, `server.models.quant`, `server.config.env` and
itself - never `server.config.settings`, boto3, botocore or an API service
(`tests/backend/quant/test_quant_worker_guard.py`). `catalog/base.py`,
`params.py`, `registry.py`, `preregistration.py` and `family.py` import no NumPy, Polars or
DuckDB, and neither does `alloc/policy.py`, so the API reads the catalog,
validates parameters, computes `config_hash` and writes a pre-registration
without the numerics (`test_quant_catalog.py` checks the
first three in a fresh interpreter).

| Module | Holds |
| :--- | :--- |
| `__init__.py` | `VERSION` and the contract above, including the exit codes |
| `guard.py` | `FORBIDDEN_VARIABLES` and `FORBIDDEN_PATTERN` (`HUNTER_*KMS_KEY_ID`), `forbidden_credentials()`, and the exit codes: 78 refused to start, 75 second instance, 69 lock lost. Standard library only |
| `config.py` | `READS` (the worker's variables), `WorkerConfig` (secrets `repr=False`), `load()` (validates, raising with the name and never the value) and `bind_orm_database_url()`, which overwrites `DATABASE_URL` with `QUANT_DATABASE_URL` before any model is imported |
| `db.py` | The worker's own engine (pool 3, pre-ping), `confinement_problem()` (the user must be `quant_worker`, a member of no role, with none of `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, `REPLICATION` and no `CREATE` on the database or on schema `quant` or `public`), `AdvisoryLock` (`pg_try_advisory_lock` on a dedicated connection, `alive()` polled before each claim), `raise_alert()` (an upsert on the open incident's `incident_key`) and the second-instance P1 |
| `jobs.py` | `enqueue()` (priority stamped from `JOB_PRIORITIES`; Core `insert()` of the granted columns, as for `alerts` and `risk_events`, because the ORM's `session.add` lists every nullable no-default column and the role's `INSERT` is column-limited), `JobRejected` (a job refused for its payload, whose message is a fixed sentence), `JobFailed` (a job that ran and failed with its outcome recorded elsewhere; its message is built from ids, dates and fixed codes), `claim_next()` (`priority DESC, created_at ASC`, `FOR UPDATE SKIP LOCKED`), `signals_blocked()` (the newest data snapshot must have passed, or no `trading_cycle` is claimed), `finish()`, `preempt_requested()` (for PR 2's long jobs), `fail_orphans()`, and `HeartbeatThread`, which upserts `worker_heartbeats` from its own thread, event loop and engine, so it beats while a job runs; its `state` is `phase` (`running`, `idle`, `stopped` - written only by a stop that ran its course), `job_kind` and `jobs` (id, kind, weight, deployment, start, child pid, memory cap, peak MB) |
| `child.py` | `run_in_child()`: each claimed job in a `spawn` child that raises its own `oom_score_adj`, ignores SIGTERM and SIGINT (a stop lets the job finish) and runs the kind's handler; the parent samples the child's `RssAnon` and kills it past its cap. `weight()` (`HEAVY_KINDS` `backtest`, `sensitivity_grid`, `ingest`, `trading_cycle` under `QUANT_JOB_MEMORY_MB`; `LIGHT_KINDS` `monitoring` and `broker_check` under `QUANT_LIGHT_JOB_MEMORY_MB`; an ingest never runs beside a research job). Every ending is an `Outcome`: the handler's result or error, `MemoryCapExceeded`, `JobProcessKilled` (a signal, SIGKILL most likely the kernel's OOM killer), `JobProcessExited`, `JobProcessFailed` (the child could not be started or followed; the job fails and the worker runs on), `JobResultTooLarge` (a result over `RESULT_MAX_BYTES`, 8 MB, refused before it is read) or `JobResultUnreadable` |
| `handlers.py` | The job kinds, one function each, called in the child: each imports its module lazily, so a child loads only the code its kind needs |
| `broker_check.py` | The `broker_check` job (R138): `run_broker_check_job()` parses `{"symbols": [...]}` (1-`MAX_SYMBOLS` (100) US-equity symbols, else `JobRejected`), builds `broker.factory.make_assets_client` (refused without both paper keys), and records Alpaca's flags through `broker.assets.refresh_alpaca_flags` with `Paced` requests at least `REQUEST_INTERVAL` (1.0 s) apart, in one commit (`__main__.free_kinds` never starts one beside a running `trading_cycle`); a `BrokerError` fails the job "BrokerCheckFailed: the broker did not answer (<code>); nothing was recorded". Result `{symbols, checked, tradable, fractionable, unknown, rows}` |
| `runs.py` | `close_orphaned_runs()` (R121): a backtest run still `running` whose job is no longer queued or running becomes `failed` with the job's error and `finished_at`; a succeeded run with no verdict whose newest grid job failed or was cancelled gets `sensitivity = {"status": "failed", "job_id", "error"}`, its verdict NULL. Run at start (after `fail_orphans()`), after every job and every `SWEEP_SECONDS` (600); idempotent |
| `incidents.py` | The worker's own incidents (R129-R131), each through `db.raise_alert` and best effort: `worker:snapshot:<kind>` (P1 while a deployment is in the paper book, else P2), `worker:restart` (P2, a start that finds the last beat not `stopped` or jobs left running), `worker:job_failed:<kind>[:<deployment id>]` (P1 for `trading_cycle`, else P2; abandoned jobs included) and `worker:job_refused:<kind>[:<deployment id>]` (a `JobRejected`: P3, P2 for `trading_cycle`). An ingest whose snapshot failed raises only the snapshot's |
| `scheduler.py` | `tick(session, *, now, ingest_at, market=None)`: the daily ingest on weekdays after `QUANT_INGEST_AT` New York time, deduped by `ingest:daily:<date>`, at most three attempts a day 30 minutes apart; and, only while a deployment is `shadow`, `paper` or `paused`, the `trading_cycle` jobs keyed `cycle:<kind>:<date>` (Q10) - `post_close` once session D's daily snapshot has passed (3 attempts, 10 min apart), `protective` at open + 10 min (3 attempts), `rebalance` at close − 15 min (never retried), `intraday:HHMM` every 2 min from open + 12 to close − 17 min while a paper-book deployment has `stop_check = 'intraday'` (never retried) - and `monitoring` (`monitoring:<YYYY-MM>`) once the month's last `post_close` has succeeded. Each fires only inside its window. Open and close come from the broker's `MarketClock` when it speaks about today (half-days; a clock read after the close means no session is left), else 09:30 / 16:00 on `data/calendar.is_session_day` |
| `__main__.py` | The CLI: guard → `config.load()` → `bind_orm_database_url()` → `run` (the default: role check, lock, orphans, the restart incidents and `runs.close_orphaned_runs()`, heartbeat, then tick-claim-run until SIGTERM, each job through `child.run_in_child()`; `default_handlers` maps `ingest`, `backtest`, `sensitivity_grid`, `trading_cycle` (`cycle.runner.run_cycle_job`) and `monitoring` (`monitor.job.run_monitoring_job`), each loading its package lazily, and a handler result of `{"yielded": True}` - a pre-empted grid that requeued itself - records nothing; `MarketClocks` builds the broker only while a deployment is in the paper book and `make_broker` arms one, reads its clock at most every 30 minutes, logs a failure by type only and hands the scheduler the last good clock), `ingest --backfill / --daily / --tbill <CSV>`, `repair-runs [--apply]` (R123: lists, as JSON lines, what `runs.py` would close; `--apply` takes the lock, exiting 75 while the worker holds it, and closes them), or `cycle --kind {post_close,protective,rebalance} --date YYYY-MM-DD [--dry-run]` (Q14: one cycle, then a one-line JSON summary; exit 0 when it ran, even if it stopped at a gate, 2 for a refused payload, 1 for a crash). Both one-shots take the same role check and lock. A failed job stores only `<ExceptionType>: the job failed; the worker log has the detail` in `jobs.error` (a `JobRejected` or `JobFailed` stores its own message); the full text goes to the worker log only, after `redact()` scrubs configured secrets and `api_key=`-style query values |

The data layer, `data/`, loads lazily (only an `ingest` job or subcommand pulls
in Polars). Every function is keyed on `permaticker`, never the ticker, and
the synchronous ones run through `asyncio.to_thread`:

| Module | Holds |
| :--- | :--- |
| `sharadar.py` | Every vendor assumption in one place, each marked "to confirm (§20)": the datatable codes `SHARADAR/{SEP,SFP,SF1,DAILY,TICKERS,ACTIONS}`, `lastupdated.gte` for the daily pull and `FULL_DAILY_DATASETS` (TICKERS, ACTIONS) that never take it, `closeadj` / `closeunadj`, DAILY market cap assumed in $M and stored in $, the delisting-code classes, NYSE as `exchange == "NYSE"`, BIL looked up in SFP, `VENDOR_READY_TIME` 20:00 ET. Downstream code sees only the lake's own column names |
| `fetch.py` | `NasdaqDataLinkClient`, the httpx bulk-export client: https only, hosts limited to `data.nasdaq.com` ∪ `BULK_EXPORT_HOSTS` (`aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com`), port 443 only, redirects followed by hand under the same rule, `Retry-After` clamped (a non-finite value falls back to the default backoff), a free-disk check (the expected size plus 1 GiB) before each download and extraction, the key only as the datatables `api_key` parameter and never in a log or `FetchError`, the `httpx` / `httpcore` loggers held at `WARNING`, timeouts and bounded retries |
| `lake.py` | The Parquet lake under `<QUANT_DATA_DIR>/lake/`: `parts/<dataset>/<year or all>-<sha256[:20]>.parquet` (content-addressed), `manifests/<snapshot id>.json`, `CURRENT` (the newest passed version only), `tmp/`. Temp file + `os.replace` for every write; `prune` keeps the newest five manifests and `CURRENT`. Polars lazy scans to read, DuckDB for validation SQL |
| `calendar.py` | Sessions: weekdays minus NYSE's regular holidays, Good Friday included; `expected_latest_session()` for the staleness check. Standard library only, so the API's alert watcher imports it too. At trading time the broker's `MarketClock` is authoritative: the scheduler takes open and close from it when it speaks about today (half-days included) and falls back to this calendar otherwise, and the cycle stops a batch when the broker says the market is closed |
| `pit.py` | `prices_asof`, `total_return_index`, `median_dollar_volume`, `fundamentals_asof` (ART/ARQ only, usable `lag` sessions after `datekey`, report period at most 15 months old), `universe_asof` (common stock, one class per issuer by the first six CUSIP characters, $5 price and $5M median dollar volume, top-N with an 1,100 buffer for holdings), `etf_eligible` (252 sessions, $5M) |
| `delisting.py` | Delisting returns: −30% performance-related or unknown, 0% merger, −50% under stress |
| `cash.py` | The cash index: the 3-month T-bill at ACT/360 spliced before BIL with no jump |
| `factors.py` | In-house monthly MKT, SMB and HML: NYSE breakpoints, lagged point-in-time book equity, value-weighted legs |
| `snapshots.py` | One `data_snapshots` row per ingest: checksum, row counts, issues and the diff against the previous passed snapshot. Blocking: duplicate keys, no price data, a stale session (behind the expected one; ahead of it is not stale), a dataset under 95% of its previous count, over 2% of held symbols missing, any fetch, parse or build failure. Warnings only: gaps, unexplained >50% moves, unresolved tickers. An issue records `<ExceptionType>: <fixed sentence>`, never exception text |
| `ingest.py` | The `ingest` subcommand and job: base snapshot → fetch or parse → build a lake version → validate → insert one row → move `CURRENT` only if it passed, then refresh `quant.instruments` from it (a failure is logged and recorded, never fails the snapshot) → prune. CLI exit 0 passed, 1 failed, 78 a backfill or daily without `NASDAQ_DATA_LINK_API_KEY` (nothing fetched, no row). `run_job` accepts only `backfill` and `daily`: the T-bill load is CLI-only, and a queued `tbill` job is a `JobRejected`. A daily fetches TICKERS and ACTIONS in full and replaces them, the rest `lastupdated ≥` the base's session, merged. A failed snapshot raises `IngestFailed` after its row is written, so the job is `failed` and the scheduler retries it |
| `instruments.py` | `quant.instruments` (R80, A1): `build_instruments` (pure Polars, run in a thread) takes one row per SEP or SFP `permaticker` from the new lake version - ticker, table, category, exchange, sector, industry, delisted flag, first and last price dates, calendar `sessions` between them (`count_sessions`), and the 63-session median dollar volume to the snapshot's last session; `refresh_instruments` upserts them in batches of 1,000 in one transaction, never deleting and never writing the Alpaca columns (`broker/assets.py` owns them); `record_refresh_failure` writes the `events` row (`kind = "instruments_refresh_failed"`, the exception type only) |

The strategy catalog, `catalog/`: six reviewed templates, code and never
uploaded. Each is a `TemplateSpec`, a Pydantic parameter model and a strategy
module that turns point-in-time data into target weights:

| Module | Holds |
| :--- | :--- |
| `base.py` | `TemplateSpec` (key, family, universe kind, list bounds, schedule, warm-up, optional rules, edge source, failure regimes), `OptionalRule` and the `Strategy` protocol. Standard library only |
| `params.py` | One Pydantic model per template (`PARAMS_MODELS`): the published Appendix A defaults, the bounds the API and the B3 grid may reach, and the 18 optional exits and filters, every one off by default. `extra="forbid"`, so an unknown key is an error |
| `registry.py` | `TEMPLATES` (exactly six), `spec`, `defaults`, `validate_params`, `changed_from_default`, `enabled_optional_rules`, `validate_members` / `refused_members` (cash-like ETFs refused for trend templates) and `strategy()`, which imports a strategy module lazily. No NumPy. Also `config_hash(template, params, tickers, universe)`: the sha256 of the canonical JSON (params with every default applied, tickers sorted, keys sorted, no whitespace, NaN refused) - the one definition the API stores in `deployment_versions.config_hash` and the simulator stamps on a run (R81, A2) |
| `preregistration.py` | A version's pre-registration (`Preregistration`): hypothesis, the metrics committed to, gate thresholds that may only tighten, a required `max_drawdown_limit`, and an optional `published_sharpe` with its `published_source` for §7's 50%-of-published prior. `write_once()` is the service half of R37 (the trigger is the other); `PreregistrationLocked` on a rewrite. No NumPy |
| `family.py` | `family_key()`, the trial family (R30): template + preset key, else template + the sorted ticker set, else template + the custom rule's canonical JSON. Standard library only; `engine/research.py` re-exports it and the API's `services/quant/research.py` imports it, so both key a family the same way |
| `context.py` | The data contract between the engine and a strategy: `Panel` (dense session × symbol float64 market data, `panel_from_closes` for tests and placebos), `FundamentalsTable`, `SignalContext` (a strategy reads rows `0..t` only) and `TargetResult` |
| `primitives.py` | Appendix A0's causal primitives: log returns, EMA, σ* (blended EWMA vol, 4% floor), median dollar volume (split-adjusted close × split-adjusted volume; a session with no bar counts as $0, a symbol with no bar in the window stays NaN), A0 status (DELISTED from the last bar on) and non-OK streaks, list eligibility, the tie-broken `rank_order`, month- and week-end indices |
| `cross_section.py` | What the factor templates share: the Uv stock universe with its rank buffer, winsorise / z-score / sector z-score, hysteresis, the `max(2%, 1.5/n)` name cap, the sector cap, and the STALE / HALTED / DELISTED guards |
| `trend_ensemble.py` · `sma_timing.py` · `momentum_rotation.py` | T1-T3 (Appendix A1-A3): nine vol-normalised trend rules vol-targeted per asset-class bucket; the L-month SMA timing switch; top-K momentum rotation over cash, monthly in one to four tranches |
| `multi_factor.py` · `conservative_formula.py` · `residual_momentum.py` | F1-F3 (Appendix A4-A6): sector-neutral value, momentum, quality and low-vol with hysteresis; the low-volatility, momentum and net-payout formula, quarterly; residual momentum against the in-house MKT, SMB and HML |

The engine, `engine/`, and its validation protocol (intent §6-§7,
Appendix B). Simulation and statistics are pure and run in
`asyncio.to_thread`:

| Module | Holds |
| :--- | :--- |
| `panel.py` | `build_panel`: one `Panel` per backtest job from the lake - the calendar's sessions, columns keyed by `permaticker` (a reused ticker becomes `TICKER.<permaticker>`), SEP/SFP prices on the adjusted basis plus the split-adjusted `close` as `close_split` (the dollar-volume basis, as `pit.median_dollar_volume`; a panel without it uses the adjusted close), the cash index, fundamentals, market caps and factors |
| `scratch.py` | `Scratch`: a rule-universe job's wide (T, N) arrays (panel fields, market caps, memoised template arrays) as shared maps of files under `<QUANT_DATA_DIR>/research/scratch/`, each unlinked as soon as it is made, so its space goes with the array or the process; `reserve()` claims the space up front with `posix_fallocate`, so a full disk raises `OSError` at allocation rather than crashing the job later |
| `costs.py` | The fixed §6 cost table: no commission, 0.3 bp sell fee, half-spread tiers (ETF by liquidity, stocks by market-cap rank, the safe asset 1 bp), the stock spread floor at half the Corwin-Schultz estimate, √-impact on 20-session ADV, a short borrow fee (`SHORT_BORROW_BP_YEAR`, 100 bp a year accrued at each close on the short book's absolute value ÷ 252, scaled by the cost multiplier, reported as `cost_breakdown["borrow"]`), era multipliers (×3 before April 2001, ×2 in 2008-09 and spring 2020) and the 2× / 3× stress multipliers |
| `fills.py` | Rebalances fill at the close of t + lag (lag 1, 2, 5 or 10); protective exits at the next open with 3× the half-spread; no bar or zero volume drops the order; a delisted position closes at the last close × (1 + delisting return) |
| `simulator.py` | `simulate` (one deployment) and `simulate_combined` (several, orders netted into one book and allocated back pro rata, R40), the day loop through the template's own strategy, the cost table, the fills and `alloc/`; `DeploymentConfig`; stamps each run with `registry.config_hash`, imported from the catalog since PR 3 (A2) |
| `result.py` | `SimResult` (NAV, the frictionless NAV for the cost identity, weights, turnover, targets, signals, round trips, risk events, combined components) and `RoundTrip` |
| `metrics.py` | The B2 diagnostics (`diagnostics()`, every key in `B2_KEYS` always written, `None` when an input is missing), Newey-West regressions, PSR, DSR and MinTRL (with more than one trial and no trial-Sharpe variance, the DSR and expected maximum Sharpe are `None`, so the DSR gate fails) |
| `validation/` | `pbo.py` (CSCV over 16 blocks, over the grid points at the default run settings only), `bootstrap.py` (seeded stationary block bootstrap, trade-order resampling for T2/T3 only), `sensitivity.py` (B3's one-at-a-time sweeps, heatmaps and 200 Latin-hypercube draws, the plateau reading; `params_key()` and `stress_keys()` for trial counting), `gates.py` (hard gates, thresholds that only tighten, the `validated` / `unvalidated` / `rejected` verdict; each result's `status` is `passed`, `failed`, `pending` or `not_applicable` - the backtest's provisional table names `pending` the gates whose input it has not computed (`GRID_GATES`, the DSR while its variance waits for the grid, a walk-forward run's `WALK_FORWARD_SKIPS`; `protocol.provisional_pending`), and `verdict()` refuses a table that still holds one, R133), `placebos.py` (random walk, block-shuffled returns, shuffled scores, 1,000 random-signal portfolios), `robustness.py` (lag, costs, delisting, fundamentals lag, ex-sector-neutral, leave-one-out - a removal giving a non-finite Sharpe counts as 0.0 under `flat`, only one below the template minimum or refused by it is `skipped` - 80% subsamples, and §10's drawdown ladder with and without), `benchmarks.py` (trend and factor benchmarks, an in-house UMD for the four-factor regression), `walkforward.py` (consecutive 12-month out-of-sample windows after a 36-month warm-up), `protocol.py` (one backtest through every section, then the grid; `FamilyTrials.sharpes` / `variance_with` give the trial-Sharpe variance - ddof 1 over the run's own Sharpe and the latest Sharpe of every other config hash in the family - and `grid_deflation` recomputes the DSR from the default-settings grid points when that variance is missing; `diagnostics.trials.variance_source` names the source) |
| `research.py` | The two research jobs. `backtest` (modes `single`, `walk_forward`, `combined`, `holdout`): refuses, with a fixed sentence, a version without a valid pre-registration or a max-drawdown limit, an unknown or failed snapshot, a snapshot whose lake version was pruned, and a second holdout; pins the given or latest passed snapshot; pins the family's holdout boundary (`family_window` -> `FamilyWindow(pin, seen)`): every non-holdout run, and the grid rebuilding one, ends at the earlier of the snapshot's last session − `HOLDOUT_SESSIONS` (756) and the earliest `end_date` of the family's succeeded runs, and a `holdout` runs from the session after the latest such `end_date` to the snapshot's last session, refused (`R_HOLDOUT_SEEN`) when that leaves fewer than 756 sessions; counts trials per family (R126, R127: `count_trials` over the distinct config hashes, each hash's largest `offline_trials` (`offline_by_hash`), later holdouts, and per B3 a finished grid's points once a version whose hash is new to the family (`first_seen`) is created after it - `grid_trial_points` over `GridRecord`s gives `GridTrials`, each grid configuration once with its latest Sharpe, never the default point, a cost-stress point (`sensitivity.stress_keys`) or a counted version's own parameters (`sensitivity.params_key`), and n_run − 1 for a grid stored without results; `family_trials` reports `distinct_configs`, `offline_trials`, `holdouts`, `grid_trials` and `versions`, and its trial-Sharpe variance covers the other hashes' and the counted grid points' Sharpes plus the run's own); inserts `backtest_runs` rows `running` and updates them within `BACKTEST_UPDATE_COLUMNS`, or inserts the one `holdout_runs` row; a `single` run enqueues `sensitivity_grid:<run id>`. `sensitivity_grid`: runs the B3 grid at the lowest priority, saving each point under `QUANT_DATA_DIR/research/grid/<run id>/`; when `preempt_requested` sees a higher-priority job it sets its own row back to `queued` and yields, and resumes from the saved points on its next claim; at the end it stores the plateau, PBO, the DSR recomputed from its points when the backtest had no trial variance (also written to `backtest_runs.metrics`), final gates and verdict, and removes the directory |

`alloc/` is the risk layer the simulator and the live cycle share (R27) - pure
functions, no I/O, clock or randomness; the cycle calls `thresholds.py` through
`alloc/risk.py`, by module attribute, so a live stop fires exactly when the
backtest's would. `monitor/kill.py`
computes A7's kill statistics; `monitor/job.py` writes them and acts on them:

| Module | Holds |
| :--- | :--- |
| `alloc/limits.py` | The three dollar layers (deployment, global, `QUANT_MAX_*` env ceilings; the tightest binds), clip-and-carry, the daily cap in A0 priority order, position limits, refusal of increases past the caps, the $25 minimum order |
| `alloc/thresholds.py` | §10's per-deployment thresholds: stop-loss and trailing stops, re-entry cool-down (longer after a losing stop in a taxable account), the drawdown ladder, daily loss, realised-vol scaling, `breakdown_multiple` and `active_breakdown` |
| `alloc/budgets.py` | `min(1, budget_vol / ex-ante vol)`, de-lever only, with the ex-ante vol from a zero-mean EWMA covariance (span 125) |
| `alloc/policy.py` | Shared policy constants, standard library only (A5) - the API and the cycle both import it: `THRESHOLD_DEFAULTS` (§10), the C2 limit table (`PORTFOLIO_LIMITS`, indexed as `key → (soft, hard, direction)`, `direction` `max` for an upper bound or `loss` for a negative trigger) and the ramp (`RAMP_START = RAMP_STEP = 0.25`; `ramp_initial(on)`, `ramp_advance(state, month_end, tracking_in_band)`: +0.25 per completed month in band, held out of band, capped at 1.0). `alloc/__init__.py` imports nothing, so importing it loads no NumPy |
| `alloc/netting.py` | `net_intents(intents)`: one `NetOrder` per permaticker - opposite intents matched first as the **internal cross** (booked at the official close, never sent), the rest one external `net_qty` with per-deployment `allocations` - and `allocate_fill(net_order, fill_qty)`, pro rata to the same-sign remaining intents. Signed `Decimal` shares, exact to 1e-8 by largest remainder, so the parts always sum to the whole (R59) |
| `alloc/clusters.py` | C1's hierarchical risk budgets (R61): `assign_clusters` (126-day ρ ≥ 0.6, or same family and universe type, transitively; the owner's `cluster_override` wins), `cluster_budgets` (equal per cluster, equal inside, against the 10% account vol target; the owner's `budget_vol` only lowers one), `risk_contributions`, `cluster_parity_weights` (cyclical coordinate descent, no SciPy), `correlation_rule` (mean pairwise ρ > 0.7 → budgets × 1/√k) and `drift_breach` (a realised risk share above 1.5× budget for 21 sessions → a *proposal*; nothing here moves capital) |
| `alloc/portfolio.py` | C2's portfolio limits on the netted combined paper book (R62): gross, short gross, net beta, asset class, country, per-ticker by kind, sector, top 10, order and position ADV, ex-ante vol, `stress_replay` (Oct 2008, Mar 2020, 2022) and `gap_loss`. `check` splits each order as `limits.split_reduction` does: the risk-reducing part always passes, the growing part is refused if it pushes a measure it raises past the soft level (or the hard one where there is no soft); the resulting book's soft breaches are `warnings`, its hard ones `derisk` |
| `alloc/account.py` | §9's account triggers (R63, CB8) as `account_actions(...) -> AccountAction`: intraday −4% reduce-only and −7% kill, rolling 21-day −12% budgets × 0.5 held until the loss recovers above −6%, drawdown −15/−20/−25% (× 0.75, × 0.5, kill), realised 20-day vol > 18% de-gross to 10%, mean pairwise correlation > 0.7 one cluster. Loss triggers fire at equality, the two `max` triggers strictly above; multipliers compose by `min`. A kill is reported, not engaged: the cycle engages it |
| `alloc/risk.py` | The live wrappers over `thresholds.py` (R64-R66): `evaluate_position` (stop and trailing stop on one long), `cooldown_after_stop` / `reentry_ok` (5 sessions, 31 after a losing stop when `account_type == "taxable"`), `deployment_scale` (risk scale × ladder × vol scaling × account multiplier × ramp, never above 1), `deployment_triggers`, the protective exit (`confirm_price` on two polls ≥ 30 s apart within 2%, `exit_limit_price` = confirmed × 0.98, `protective_exit_qty` ≤ held) and `kill_switch_effects` (cancel open buys, keep sells, liquidate nothing) |
| `monitor/kill.py` | The bootstrap envelope (max drawdown, time under water, cumulative return), a one-sided CUSUM calibrated to an ARL of 240 months under H0, the per-template mechanism statistic's Newey-West t, the implementation statistics, and `classify` into A7's tiers and actions |
| `monitor/job.py` | The `monitoring` job (R74, Q11), payload `{"month": "YYYY-MM"}`: per running deployment's active version, observed `deployment_nav_daily` returns against its latest succeeded backtest on the exact `config_hash` - compared **weekly**, since only `weekly_series` is stored - written as one `kill_stats` row per statistic (`as_of` the month's last day; the mechanism row says `computed: false` until a signal panel is stored; cost per turnover only when the NAV rows carry `costs`, `traded_notional`, `model_costs`). `pause` pauses it (`kill_criteria_implementation`) and raises a P2; `halve` inserts a `risk_events` proposal (`scope = 'allocation'`, `kind = 'kill_halve'`, the suggested capital) for the owner; `stop` pauses it (`kill_criteria_stop`) and raises P1 `worker:kill_stop:<id>`; `review` a P2. A `paper` deployment's `state.ramp` advances by `policy.ramp_advance` when the month's tracking error (paper vs. the ramp-scaled shadow) is within its 2% band, merged into `state`. Idempotent per month |

The broker seam, `broker/` (PR 4 contract Q1-Q2): paper trading only, and the
package `__init__` imports nothing, so loading it never builds an HTTP client:

| Module | Holds |
| :--- | :--- |
| `base.py` | Standard library only. Frozen value types with `Decimal` money and quantities and aware UTC times (`MarketClock`, `Account`, `Position`, `Asset`, `OrderRequest` - which refuses any `time_in_force` but `"day"` and a limit order without a price - `BrokerOrder`, `FillActivity`, `CashActivity`), the `Broker` protocol, and the errors: `BrokerAuthError` (401/403), `BrokerRateLimited` (429, `retry_after`), `BrokerUnavailable` (5xx, or the connection never opened), `BrokerRejected` (other 4xx) and `SubmitOutcomeUnknown` (a submit that may have reached the broker). No error text ever holds a key, a header or a query string. `BrokerHost` is an `Enum` whose only member is `PAPER = "paper-api.alpaca.markets"` (R56) |
| `alpaca.py` | `AlpacaPaperBroker`, the one client that talks to a real broker: httpx on `https://<BrokerHost member>` (a string is a `TypeError`, so the live host cannot be configured), keys only in the `APCA-API-KEY-ID` / `APCA-API-SECRET-KEY` headers, `follow_redirects=False`, no retry (the cycle's breakers decide), a `repr` that shows the host only, and error text built from a fixed label, the status and the vendor's message with both keys scrubbed. On `submit_order`, a 403 about buying power or held quantity is that order's `BrokerRejected`, and a 5xx or a lost response is `SubmitOutcomeUnknown` |
| `fake.py` | `FakeBroker`, the in-memory paper account the cycle and fault tests drive: assets, orders keyed by `client_order_id` (a reuse is a 422), partial and auto fills, splits, spin-offs, cash mergers and credits, a dropped position (the unexplained mismatch), a settable clock, and one-shot fault injection (`fail_next`, `timeout_on_submit`, `reject_symbol`); every call is recorded |
| `factory.py` | `needs_broker` (only a deployment in the paper book needs one; shadow deployments never call the factory), `make_broker(cfg, *, dry_run=False)` - `None` unless the worker's `QUANT_PAPER_TRADING_ENABLED` is on **and** both paper keys are set, so the Alpaca class is never constructed otherwise (R57) - `make_assets_client(cfg)`, the broker check's client, built whenever both paper keys are set (paper trading on or off) and wrapped in `AssetsOnly`, which exposes `asset` alone (R138) - and `DryRunBroker`: reads go to the real paper account, `submit_order` and `cancel_order` are recorded and never sent (R56) |
| `assets.py` | `refresh_alpaca_flags(session, broker, symbols, *, now)`: Alpaca's tradable and fractionable flags onto `quant.instruments`, naming only the granted Alpaca columns, one commit; a symbol Alpaca does not know is recorded as neither |

The daily trading cycle, `cycle/` (intent §11, Appendix C3; PR 4 contract
Q4-Q9, Q13). One entry point, `runner.run_cycle_job(payload, ...)`, payload
`{"kind", "session_date", "dry_run"}` with `kind` one of `post_close`,
`protective`, `rebalance` or `intraday:HHMM`. It runs `STEPS` - `ingest`,
`targets`, `risk`, `net`, `pre_trade`, `submit`, `allocate`, `reconcile`,
`update` - in order and stops at the first that fails, writing an `events` row
`cycle_stopped` with the step and reason (R58); a step with nothing to do for a
kind passes. Every `events` row carries the `cycle_id` (`<kind>:<date>`) and
`code_version`, and a resumed cycle picks up from the journal. Pre-trade runs
§11's chain: deployment $ → global $ → portfolio limits → env ceilings → paper
host → data freshness → kill switch (a filter: buys and crosses dropped, sells
and exits kept) → price collar → CB3 (50 orders a cycle, 200 a day, a cycle's
notional ≤ account equity; a batch over any is stopped whole) → the
reconciliation gate → the broker clock (drift > 2 s, or a closed market, stops
the batch; R73). The dollar layers hold at the limit price: the deployment
layer clips on close × 1.05 for a buy (the close for a sell), the global and
env layers on each netted order's `qty × limit_price` (R96). A shadow-only cycle never calls the broker factory; paper
deployments with no broker (the flag off or no keys) are skipped with one P2
(`worker:paper_disabled`), and with the API's arming off - `controls.api_paper_armed`
false, or its `api_armed_at` lease more than five minutes behind the worker's
clock or more than 60 s ahead of it (`cycle/context.py::api_arming`,
`API_ARMING_LEASE`, `API_ARMING_SKEW`) - no broker is built
either (an `events` row `paper_disabled` with `disarmed_by: "api"` and
`lease_lapsed`, P2 `worker:paper_disarmed_by_api`). `submit` re-reads
`controls` before every order: disarmed, the batch stops (`paper_disarmed`,
saying whether the lease lapsed); the row gone, it stops as `controls_missing` (P1);
the kill switch engaged, no further buy goes out, the batch's open buys are
cancelled once and the held-back buys are one `kill_switch` blocked risk
event (R93, R95). An order-sending, non-dry cycle that stops at any step with
the switch engaged still cancels open buys (`_kill_effects_on_stop`, R94),
building the broker if it had not and needing only the worker's flag and keys. A dry run journals nothing and sends nothing: the
would-be orders, crosses and cancels go into one `events` row `cycle_dry_run`.
The first rebalance after every activation is forced dry (`cycle_dry_run_forced`,
and `dry_run_forced` in the job result) until a rebalance dry run that reached
the broker is newer than the paper book's latest `activated_at`; exits never
are. A missing `controls` row reads as the kill switch engaged, raises the P1
`worker:controls_missing` and stops an order-sending batch. A `post_close`
whose reconciliation finds only a quantity mismatch or an unknown open order
(no cash gap) still runs the update for every deployment holding no
mismatched symbol, writes no account row when any was left out, proposes no
re-allocation, records a `partial_update` event and stops at `reconcile`
(R99). Each Appendix C3 failure mode has a fixed response and alert, raised between
steps so no alert waits on a step's transaction.

| Module | Holds |
| :--- | :--- |
| `runner.py` | `STEPS`, `StepResult`, `parse_payload` (anything else is a `JobRejected`) and `run_cycle_job`; what each step does per kind |
| `context.py` | What a cycle reads - running deployments (`shadow`, `paper`, `paused`) with their active version, limits, thresholds, budgets and funding, the global and portfolio limits, the kill switch, the latest snapshot, the paper sub-ledgers - and its three writes, each inside the grants: `update_state` (merges `WORKER_STATE_KEYS` - strategy, risk, paper, carry, shadow - and never `ramp` or `stop`), `pause` (from `shadow` or `paper` only) and `engage_kill_switch` (never release; R66) |
| `market.py` | The panel loader (the research jobs' panel from the snapshot's lake version, so a live signal sees a backtest's history) and the corporate-action loader over the lake's ACTIONS, whose vendor semantics are still marked to confirm |
| `targets.py` | The template's targets on a signal day, mirroring the simulator's `_Book._signal` |
| `risk_layer.py` | Per paper deployment: the exposure scale (`alloc.risk.deployment_scale`; a NULL `budget_vol` is derived from the cluster budget), targets in dollars, the guards (frozen symbol, queued exit, open order, already ordered this session, re-entry block, kill switch, reduce-only) and the deployment dollar layer with its carry; then, on the netted orders, the global dollar layer, the C2 portfolio limits and the env ceilings |
| `orders.py` | Q5: `cycle_id`, `client_order_id` (`"q"` + the first 31 hex of `sha256("<cycle_id>\|<permaticker>\|<side>")`), the ±5% collar limit rounded to Alpaca's tick toward the close, quantity rounding (8 dp when fractionable, else whole shares), the A0 priority (risk exits → sells → buys, \|delta $\| descending) and the CB3 constants; an unknown broker status counts as open |
| `execution.py` | Journal-before-submit (R67: the `orders` row and its `order_allocations` committed before `submit_order`), the unknown-outcome lookup (Q6, R68: `submit_unknown`, then `order_by_client_id` backing off 1 … 120 s; still unknown → symbol frozen, P1, never resent), the open-order match (CB4), the kill switch's effects (R66) and the broker-error breaker (CB7: three errors in 10 minutes or any 429 stop the cycle with a P2; a 401/403 stops all trading with a P1) |
| `ledger.py` | The paper sub-ledgers (Q7): `book_broker_fill` (deduplicated on `broker_fill_id`, split by `netting.allocate_fill`, one transaction), `book_cross` (an `internal_cross` fill at the official close) and `apply_delta`, which keeps `virtual_positions`, `position_risk_state` and the sub-ledger cash in step. Never touches `engine/costs.py` (R75) |
| `reconcile.py` | Q8, R69, CB6: corporate actions first (splits scale positions **and** `position_risk_state` levels; spin-offs pro rata to the parent's holders; cash mergers and delistings booked as sales), then quantity per symbol (1e-6 shares; unexplained → holders paused with `reconciliation_mismatch`, symbol frozen, P1), unknown open orders (P1) and cash (±$1; a gap over 0.5% of equity engages the kill switch). In full at `post_close`; `gate` before every batch |
| `nav.py` | `post_close`'s update step (Q4): the shadow book re-run with `engine.simulator.simulate` from `state.shadow.started_on`, `deployment_nav_daily` (a paper row is its sub-ledger with `detail.shadow_nav` / `shadow_return`; a shadow row is its shadow book; `peak_nav` moves with funding transfers, `max(base + transfer, nav)` with `peak_base` / `peak_day` in `state.risk` so a re-run applies a transfer once), close-based stops queued for the next protective cycle, deployment triggers (pause), `account_nav_daily` and the account triggers (a kill trigger engages the switch; drawdown from the all-time peak equity, `account_peak`) |
| `events.py` | `write_event` and `write_risk_event` (a Core INSERT of `RISK_EVENT_INSERT_COLUMNS` only) |

**→ Setup and the runbook: [`OPERATIONS.md`](OPERATIONS.md#set-up-the-quant-worker)**

---

## `alembic/`

`env.py` puts the repository root on `sys.path`, loads `.env` and `server/.env`
with python-dotenv (no shell sourcing, so unquoted values cannot break it),
reads `Base.metadata` from `server.models`, and refuses to run without
`DATABASE_URL`. It normalises the URL like the engine does and escapes `%` for
the config parser, so a percent-encoded password reaches the engine intact.
Online migrations run through an async engine with `NullPool`.

`alembic.ini` sets `script_location = %(here)s/alembic`, `prepend_sys_path = .`
and a placeholder `sqlalchemy.url` that `env.py` always overwrites.

**→ The migration chain: [`DATABASE.md`](DATABASE.md#migrations)**

---

## Dependencies

Direct runtime dependencies (`server/requirements.in`):

| Group | Packages |
| :--- | :--- |
| Web | `fastapi`, `uvicorn[standard]` |
| Database | `asyncpg`, `sqlalchemy`, `alembic` |
| Validation | `pydantic`, `python-multipart`, `email-validator` |
| AWS | `boto3`, `botocore` |
| Auth | `bcrypt` (called directly; passlib is gone), `pyjwt`, `pyotp`, `qrcode`, `pillow` |
| Ingest | `aiokafka` |
| Outbound | `httpx`, `aiosmtplib` |
| Logging | `structlog` |
| Quant | `polars`, `duckdb`, `numpy` - the Quant worker's numerics. Nothing outside `server/quant_worker/` imports them, and the API loads neither Polars nor DuckDB (NumPy may arrive through fpdf2, accepted by ADR-035); held by `test_quant_worker_guard.py` |
| Hunter | `cryptography` (AES-GCM for the vault), `python-docx` (DOCX rendering; brings `lxml`), `tzdata` (pace time zones on any host), `playwright` (the worker's Python driver only; Chromium is installed by an operator step, never by pip) |

Dev additions (`server/requirements-dev.in`): `pytest`, `pytest-asyncio`,
`pytest-cov`, `aiosqlite`, `ruff`, plus the whole runtime set via
`-r requirements.in` so both are resolved together and CI can never install a
different version of a shared package than production.

`aiokafka` is imported defensively — `KAFKA_AVAILABLE` is `False` if the import
fails, and the consumer falls back to the simulator. `python-dotenv` is used by
`alembic/env.py` and arrives transitively through `uvicorn[standard]`.

Both `.txt` locks are `uv pip compile --universal --generate-hashes` output,
installed with `--require-hashes` by CI and the deploy.
`tests/backend/unit/test_dependency_locks.py` asserts every direct dependency is
pinned, every pin carries a hash, the two locks agree on shared packages, and
the locks target the supported Python floor.
