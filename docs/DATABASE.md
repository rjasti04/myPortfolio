# Database Reference

PostgreSQL, accessed through SQLAlchemy 2 ORM with the async `asyncpg` driver.
Schema changes ship as Alembic migrations under `server/alembic/versions/`.

- [Connection](#connection)
- [Entity relationships](#entity-relationships)
- [Tables](#tables)
- [The `hunter` schema](#the-hunter-schema)
- [The `quant` schema](#the-quant-schema)
- [Indexes](#indexes)
- [Migrations](#migrations)
- [Working with migrations](#working-with-migrations)
- [Dialect variants](#dialect-variants)
- [Retention and lifecycle](#retention-and-lifecycle)

---

## Connection

```dotenv
DATABASE_URL=postgresql+asyncpg://user:password@host:5432/dbname
```

The `postgresql+asyncpg://` driver marker is required by SQLAlchemy. One place
strips it: `kafka_stream._asyncpg_dsn()`, which needs a plain
`postgresql://` DSN for the raw asyncpg connection that holds the
`LISTEN/NOTIFY` fan-out.

`server/db/database.py` creates the engine with default pooling and
`expire_on_commit=False`, so objects stay usable after a commit — which the
streaming handlers depend on.

---

## Entity relationships

```
                    ┌─────────────────┐
                    │      users      │
                    │  id (uuid) PK   │
                    └────────┬────────┘
                             │ (all ON DELETE CASCADE)
        ┌──────────────┬─────┴───────┬─────────────────┬──────────────────┐
        ▼              ▼             ▼                 ▼                  ▼
┌───────────────┐ ┌──────────┐ ┌──────────────┐ ┌──────────────┐ ┌────────────────┐
│ user_sessions │ │ refresh_ │ │  password_   │ │     ai_      │ │  one_time_     │
│  session_id PK│ │  tokens  │ │   history    │ │conversations │ │    tokens      │
│  user_id NULL │ │          │ │              │ │              │ │                │
└───────┬───────┘ └──────────┘ └──────────────┘ └──────────────┘ └────────────────┘
        │ ON DELETE CASCADE
        ▼
┌────────────────────────┐
│ user_activity_events   │
│  event_id (bigint) PK  │
└────────────────────────┘
```

`user_recovery_codes` (below) is a sixth cascading child of `users`, left out
of the diagram for width.

`user_sessions.user_id` is **nullable** — that is the whole point of the
analytics session: an anonymous visitor gets a session row and a capability
token without an account. It is populated only when a session belongs to a
signed-in user, which is what `GET /auth/sessions` lists.

---

## Tables

### `users`

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK, `uuid4()` default |
| `email` | `VARCHAR(255)` | no | Unique, indexed, stored lowercase |
| `username` | `VARCHAR(30)` | yes | Unique, indexed lowercase handle; optional display/login identifier |
| `hashed_password` | `VARCHAR(255)` | no | bcrypt over a SHA-256 hex digest |
| `created_at` | `TIMESTAMPTZ` | no | `now()` |
| `updated_at` | `TIMESTAMPTZ` | yes | `onupdate` |
| `is_active` | `BOOLEAN` | no | Default `true` |
| `last_login` | `TIMESTAMPTZ` | yes | Set on a completed sign-in |
| `failed_login_attempts` | `INTEGER` | no | The password tally. Default `0`; 5 triggers a lock |
| `locked_until` | `TIMESTAMPTZ` | yes | Password lock: 15 minutes from the fifth failure |
| `deleted_at` | `TIMESTAMPTZ` | yes | Soft delete; reactivation window is 30 days |
| `email_verified_at` | `TIMESTAMPTZ` | yes | `NULL` until the address is confirmed; login refuses `NULL` |
| `totp_secret` | `VARCHAR(255)` | yes | Base32 TOTP secret |
| `is_totp_enabled` | `BOOLEAN` | no | Default `false` |
| `totp_failed_attempts` | `INTEGER` | no | The code tally: wrong or replayed TOTP codes. Default `0`; 5 triggers a lock |
| `totp_locked_until` | `TIMESTAMPTZ` | yes | Code lock: 15 minutes from the fifth failure |
| `totp_last_step` | `BIGINT` | yes | The 30-second step a code was last accepted for; a code for that step or an earlier one is refused |
| `superuser_granted_at` | `TIMESTAMPTZ` | yes | When the admin granted superuser access; `NULL` means none. Kept while the permission set changes, so it stays the "superuser since" date. Cleared when the account is deleted. The admin role itself is configuration (`ADMIN_EMAIL`), never a column - ADR-026 |
| `perm_owner_analytics`, `perm_client_errors`, `perm_visitor_ips`, `perm_hunter`, `perm_quant` | `BOOLEAN` | no | The superuser's permissions (ADR-037), one column per value of `Permission` in `server/auth/permissions.py` (`PERMISSION_COLUMNS`). Default `false` (server default `false()`). Only `PUT /admin/users/{user_id}/permissions` sets them; account deletion clears all five with the grant. The admin's are never read - it holds all five by configuration - and under the `ADMIN_EMAIL` kill switch they are kept but ignored |

`ck_users_superuser_permissions` ties the two together: either
`superuser_granted_at` is `NULL` and every `perm_*` column is false, or it is set
and at least one is true. A superuser with no permission, or a user holding one,
is refused by the database itself, so a write that changes one without the
other fails rather than granting anything.

Failed second factors have their **own** tally. They used to share
`failed_login_attempts` with passwords, which made a lock from password guesses
indistinguishable from one from code guesses: five wrong passwords shut the
owner out of the magic-link route too, and a password reset cleared the code
guesses with it. A correct password clears only the password tally, so an
attacker who knows the password still cannot reset the code count by logging in
again. See `docs/SECURITY.md`, "Account lockout".

`email_verified_at` is a timestamp rather than a boolean for the same reason
`one_time_tokens.used_at` is one: it keeps *when*, which a bool throws away.
Migration 10 backfills every row that existed at deploy time from its
`created_at` — those accounts predate the check, and defaulting them to `NULL`
would have locked the site's only real account out of it.

### `user_sessions`

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `session_id` | `UUID` | no | PK, `uuid4()` default |
| `user_id` | `UUID` | **yes** | FK → `users.id`, `ON DELETE CASCADE`, indexed |
| `ip_address` | `VARCHAR(64)` | no | Server-resolved; never taken from the body |
| `user_agent` | `VARCHAR(512)` | yes | Truncated on write |
| `device_type` | `VARCHAR(50)` | yes | `desktop` / `mobile` / `tablet` / `unknown` |
| `started_at` | `TIMESTAMPTZ` | no | `now()` |
| `last_active_at` | `TIMESTAMPTZ` | no | Bumped by the heartbeat |
| `ended_at` | `TIMESTAMPTZ` | yes | |
| `is_active` | `BOOLEAN` | no | Default `true` |
| `end_reason` | `VARCHAR(50)` | yes | `logout`, `timeout`, `closed`, `tab_closed_or_hidden`, `unknown`, `password_change`, `user_revoked_others`, `user_revoked_session` |

No token is stored: the capability token is an HMAC over the id, so it needs no
storage and cannot be derived from the id alone.

### `user_activity_events`

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `event_id` | `BIGINT` | no | PK, autoincrement (`Integer` under SQLite) |
| `session_id` | `UUID` | no | FK → `user_sessions.session_id`, `ON DELETE CASCADE`, indexed |
| `event_type` | `VARCHAR(100)` | no | One of the eleven declared types |
| `page_path` | `VARCHAR(256)` | yes | |
| `event_data` | `JSONB` | yes | ≤ 4096 bytes serialised (`JSON` under SQLite) |
| `created_at` | `TIMESTAMPTZ` | no | `now()` |
| `client_event_id` | `UUID` | yes | Set by `analytics.js` when it queues the event and resent unchanged on every retry; unique per session (`ux_events_session_client_id`), so a replayed batch stores nothing new. `NULL` for rows written before the key existed and for writers that send none |

`JSONB` gives binary storage, GIN indexability and the containment operators
payload filtering needs.

### `refresh_tokens`

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK |
| `user_id` | `UUID` | no | FK → `users.id`, `ON DELETE CASCADE`, indexed |
| `token_jti` | `VARCHAR(255)` | no | Unique, indexed — the `jti` claim of the issued token |
| `expires_at` | `TIMESTAMPTZ` | no | 30 days from issue |
| `created_at` | `TIMESTAMPTZ` | no | `now()` |
| `is_revoked` | `BOOLEAN` | no | Set on rotation, logout, password change or delete |
| `ip_address` | `VARCHAR(64)` | yes | Client IP at sign-in, via `client_ip_from_request` |
| `user_agent` | `VARCHAR(512)` | yes | Raw header at sign-in, truncated |
| `device_type` | `VARCHAR(50)` | yes | `desktop` / `mobile` / `tablet`, derived from the header |
| `last_used_at` | `TIMESTAMPTZ` | yes | Bumped on rotation |
| `step_up_at` | `TIMESTAMPTZ` | yes | When this session last re-entered its password (and TOTP) for a Hunter vault action. Spent - cleared - by the first action that uses it; see [SECURITY.md](SECURITY.md#hunter) |

Refresh tokens are **rotated**: a successful `/auth/refresh` revokes the
presented `jti` and issues a new row. The claim and the revocation are one
conditional `UPDATE`, so two requests presenting the same token cannot both
rotate it — reading the row, checking `is_revoked` in Python and writing it back
left a window under READ COMMITTED where both won and one credential became two.

The four context columns are what `GET /auth/sessions` displays: one live row
here **is** one live session, which is why the session panel reads this table
rather than `user_sessions`. They are nullable because tokens issued before they
shipped have no request to read them from.

### `one_time_tokens`

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK |
| `user_id` | `UUID` | no | FK → `users.id`, `ON DELETE CASCADE`, indexed |
| `jti` | `VARCHAR(64)` | no | Unique, indexed |
| `purpose` | `VARCHAR(32)` | no | `password_reset` · `magic_link` · `2fa_pre_auth` · `email_verify` · `hunter_google_oauth` |
| `expires_at` | `TIMESTAMPTZ` | no | 15 / 10 / 5 minutes, 24 hours, and 10 minutes respectively |
| `used_at` | `TIMESTAMPTZ` | yes | Set on redemption — a timestamp, not a boolean, so the audit trail keeps *when* |
| `created_at` | `TIMESTAMPTZ` | no | `now()` |

These three flows previously shared `refresh_tokens`, which conflated unrelated
things: nothing recorded what a row was for, so the type could only be inferred
from the JWT presenting it; `revoke_user_tokens` swept pending password resets
away as if they were sessions; and a table meaning "this user has a live
session" also meant "this user asked for a link". The `purpose` check on
redemption is what stops a token minted for one flow being spent in another.

### `password_history`

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK |
| `user_id` | `UUID` | no | FK → `users.id`, `ON DELETE CASCADE`, indexed |
| `password_hash` | `VARCHAR(255)` | no | An **old** hash, archived on change |
| `created_at` | `TIMESTAMPTZ` | no | `now()` |

Pruned to the most recent `PASSWORD_HISTORY_LIMIT` (5) rows after each change.
A new password is checked against the current hash plus these five.

### `user_recovery_codes`

Single-use 2FA recovery codes, ten per set. A set is written in the same commit
that turns 2FA on (`/auth/2fa/enable`) or replaces the old one
(`/auth/2fa/recovery-codes`), and deleted in the commit that turns 2FA off - by
`/auth/2fa/disable` or by `scripts/clear_2fa.py`. Only an HMAC of each
normalised code is stored, never the code, under a key derived from
`JWT_SECRET`, so rotating that secret leaves every stored set unmatchable
(`docs/SECURITY.md`, "Recovery codes"). Model: `server/models/recovery_code.py`;
service: `server/services/recovery_codes.py`.

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK, `uuid4` default (set by the model) |
| `user_id` | `UUID` | no | FK → `users.id`, `ON DELETE CASCADE`, indexed (`ix_user_recovery_codes_user_id`) |
| `code_hash` | `VARCHAR(64)` | no | Hex HMAC-SHA256 of the normalised code |
| `used_at` | `TIMESTAMPTZ` | yes | Set when the code is spent, by a conditional `UPDATE … WHERE used_at IS NULL` that must touch exactly one row, so two requests with the same code cannot both win |
| `created_at` | `TIMESTAMPTZ` | no | `now()` |

### `ai_conversations`

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK |
| `user_id` | `UUID` | no | FK → `users.id`, `ON DELETE CASCADE`, indexed |
| `title` | `VARCHAR(255)` | no | Derived from the first user message (≤ 45 chars) |
| `model_id` | `VARCHAR(100)` | no | Bedrock model that produced the last turn |
| `compressed_payload` | `BYTEA` | no | zlib level 6 over UTF-8 JSON |
| `message_count` | `INTEGER` | no | Default `0` |
| `created_at` | `TIMESTAMPTZ` | no | `now()` |
| `updated_at` | `TIMESTAMPTZ` | no | `now()`, `onupdate` |

Only written for signed-in callers. List queries deliberately select the summary
columns and never the blob.

### `audit_events`

Append-only: nothing updates or deletes a row except the cascade below.

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `BIGINT` | no | PK (`INTEGER` under SQLite, as `user_activity_events`) |
| `created_at` | `TIMESTAMPTZ` | no | `now()`, indexed |
| `event_type` | `VARCHAR(64)` | no | `sign_in`, `admin_superuser_granted`, `admin_superuser_permissions_changed`, `admin_superuser_revoked`, `admin_theme_updated`, `admin_theme_reset`, `admin_theme_preset_created`, `admin_theme_preset_updated`, `admin_theme_preset_deleted`, `admin_contact_archived`, `admin_contact_unarchived` or `admin_contact_deleted`; indexed |
| `actor_user_id` | `UUID` | yes | FK → `users.id`, `ON DELETE SET NULL`: an admin's action outlives the actor's account |
| `subject_user_id` | `UUID` | yes | FK → `users.id`, `ON DELETE CASCADE`: a purged account takes its own history with it |
| `ip_address` | `VARCHAR(64)` | yes | The request's client address, through the trusted-proxy reader |
| `user_agent` | `VARCHAR(512)` | yes | |
| `details` | `JSONB` | yes | The sign-in method, or a superuser change's `previous_role`, `new_role`, `previous_permissions` and `new_permissions` (a deletion's revoke adds `reason: account_deleted` and only `previous_permissions`; revision `e8f9a0b1c2d3`'s rows carry `reason: permissions_migration`, actor NULL, and no permission lists) |

A `sign_in` row is written where a sign-in completes and mints a token pair -
password, 2FA and magic link - and never by a refresh, which is why the admin's
Visitors tab can count sign-ins per address. Nothing links a row to an
analytics session (ADR-015).

### `ip_locations`

The admin Visitors tab's location cache: one row per public address, keyed by
the address text and joined to `user_sessions.ip_address` (and `audit_events`)
by value, with no FK. `server/services/geoip_service.py` writes a row the first
time an address appears on a Visitors page, from one batch GeoJS lookup; a row
whose four location fields are all `NULL` means GeoJS had no location, and the
address is not queried again. `GET /admin/analytics/locations` and its public twin
`/analytics/app/locations` read these rows as they stand, joined to anonymous
sessions by address, and never look one up: an address has a place there only
once it has appeared on a Visitors page, and a row with no `country` counts as
not located.

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `ip_address` | `VARCHAR(64)` | no | PK |
| `city` | `VARCHAR(128)` | yes | |
| `region` | `VARCHAR(128)` | yes | |
| `country` | `VARCHAR(128)` | yes | |
| `country_code` | `VARCHAR(2)` | yes | |
| `looked_up_at` | `TIMESTAMPTZ` | no | `now()` |

### `site_theme`

The site default theme (ADR-033): at most one row, written by the admin through
`PUT /api/admin/theme`, removed by `DELETE`, and read by every visitor through the
anonymous `GET /api/theme`. No row means the built-in theme. Model:
`server/models/site_theme.py`.

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | no | PK, always 1: `ck_site_theme_single_row` (`id = 1`) |
| `mode` | `VARCHAR(5)` | yes | `light` or `dark`; `NULL` follows each visitor's system preference (`ck_site_theme_mode`) |
| `primary_hex` | `VARCHAR(7)` | no | `#rrggbb`, lower-cased; the pattern is enforced by the API schema, not the table |
| `secondary_hex` | `VARCHAR(7)` | no | As `primary_hex` |
| `accent_hex` | `VARCHAR(7)` | no | As `primary_hex` |
| `updated_at` | `TIMESTAMPTZ` | no | `now()`; set on every save |
| `updated_by` | `UUID` | yes | FK → `users.id`, `ON DELETE SET NULL`: the theme outlives the account that saved it |

### `site_theme_preset`

The admin's library of saved themes: named palettes the Theme tab can load back
into its editor. Saving, renaming or deleting one never publishes anything -
only `PUT /api/admin/theme` writes `site_theme`, and `GET /api/theme` never reads
this table. Every route is `require_admin` (`/api/admin/theme/presets`); the
route refuses a 25th row (`PRESET_LIMIT = 24`, a `409` with `code`
`preset_limit`), so the bound is the API's, not the table's. Model:
`SiteThemePreset` in `server/models/site_theme.py`.

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK, `uuid4` default (set by the model) |
| `name` | `VARCHAR(40)` | no | As typed, whitespace-stripped; `PRESET_NAME_MAX = 40`; the schema refuses Unicode category C (control/format) characters |
| `name_key` | `VARCHAR(40)` | no | `name.lower()`, set by the route; unique (`uq_site_theme_preset_name_key`), so names are unique case-insensitively |
| `mode` | `VARCHAR(5)` | yes | `light`, `dark` or `NULL` (system preference), `ck_site_theme_preset_mode` |
| `primary_hex` | `VARCHAR(7)` | no | `#rrggbb`, lower-cased; pattern enforced by the API schema |
| `secondary_hex` | `VARCHAR(7)` | no | As `primary_hex` |
| `accent_hex` | `VARCHAR(7)` | no | As `primary_hex` |
| `created_at` | `TIMESTAMPTZ` | no | `now()`; the list's sort key (then `id`) |
| `updated_at` | `TIMESTAMPTZ` | no | `now()`; set on every save or replace |
| `created_by` | `UUID` | yes | FK → `users.id`, `ON DELETE SET NULL`: a saved theme outlives the account that saved it. Never returned by the API |

### `contact_messages`

The owner's contact inbox: one row per `POST /contact` submission that passes
the honeypot, written and committed as `pending` *before* the email is
attempted, then marked `sent` (with `delivered_at`) or `failed`. A row left
`pending` is one whose outcome could not be recorded after the send - the email
may still have gone. Read, archived and deleted only by the admin
(`/api/admin/contact`, `require_admin`; a superuser grant does not open it).
It holds a stranger's name, address and message, so it holds nothing else: no
IP, no user agent, no session and no FK to `users`. Model:
`server/models/contact_message.py`; service: `server/services/contact_service.py`.

| Column | Type | Null | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | no | PK, `uuid4` default (set by the model) |
| `name` | `VARCHAR(100)` | no | As validated by `ContactRequest` |
| `email` | `VARCHAR(320)` | no | The sender's address; the admin's Reply is a `mailto:` to it |
| `message` | `TEXT` | no | As validated by `ContactRequest` |
| `status` | `VARCHAR(16)` | no | `pending`, `sent` or `failed`; the set is enforced by the model and API schema, not a `CHECK` |
| `created_at` | `TIMESTAMPTZ` | no | `now()`; indexed (`ix_contact_messages_created_at`): the list's sort key (then `id`) and the retention sweep's cut-off |
| `delivered_at` | `TIMESTAMPTZ` | yes | Set when the send succeeded |
| `archived_at` | `TIMESTAMPTZ` | yes | Set by archiving (the first time is kept), cleared by unarchiving; archived rows are hidden from the default list |

---

## The `hunter` schema

Hunter, the job-application copilot for staff users ([ADR-027](ADR.md)), keeps
its 31 tables in a PostgreSQL schema of its own rather than as `job_*` tables in
`public`: the boundary is visible in every query, the browser worker's role is
granted `USAGE` on `hunter` alone ([below](#the-hunter_worker-role)), and Hunter
can be backed up or purged without touching the site's tables. Revision
`p9e0f1a2b3c4` runs `CREATE SCHEMA IF NOT EXISTS hunter` and creates the first 17
tables; its downgrade drops them and then the schema, without `CASCADE`.
Revision `u4d5e6f7a8b9` (Phase 3) adds nine more
([below](#phase-3-tables)), `x7a8b9c0d1e2` adds `ai_keys`, `y8b9c0d1e2f3` adds
the parse and tailoring token limits on `profiles`, `f6a7b8c9d0e1` adds
`user_boards` and `company_lookups` for the employer match (ADR-034), and
`a7b8c9d0e1f2` lets `boards` hold Workday career sites, `b8c9d0e1f2a3` adds
`board_imports` for the board directory, and `c9d0e1f2a3b4` adds
`search_api_usage` for the paid keyword search. The models are in `server/models/hunter/`.

Shared shape, every table:

- `id UUID` primary key (except `application_events`, a `BIGINT` ledger id),
  `created_at` and `updated_at TIMESTAMPTZ` (except `search_api_usage`, a
  counter keyed by `(provider, day)` with neither).
- `user_id UUID NOT NULL` → `public.users.id ON DELETE CASCADE` (except
  `boards`, `company_lookups`, `sponsor_imports`, `sponsor_employers`, `board_imports` and `search_api_usage`, shared by every user;
  `company_lookups` is also keyed by `company_key`, not an `id`).
  Deleting the account deletes its Hunter data.
- A child references its user-owned parent by the composite `(parent_id,
  user_id) → parent(id, user_id)`, never by `parent_id` alone, and every such
  parent carries `UNIQUE(id, user_id)`: code holding the wrong user's id cannot
  attach a row to someone else's parent. Required parents cascade; optional
  ones are `NO ACTION`, and the owning service clears the reference in the same
  transaction before deleting the parent - `SET NULL` on a composite key would
  null `user_id` too. `tests/backend/unit/test_hunter_schema.py` walks every pair.
- No PostgreSQL `ENUM`s: `VARCHAR` plus a `CHECK` naming the values.
- Sealed columns (`ciphertext`, `nonce`, `wrapped_dek`, `kms_key_arn`, `alg`,
  `enc_context`) hold a KMS envelope ([SECURITY.md](SECURITY.md#hunter)). The
  encryption context is rebuilt from the row's own columns on open; the stored
  copy is only compared.

| Table | Holds | Key constraints |
| :--- | :--- | :--- |
| `profiles` | One per user: legal and preferred name, `contact_email`, phone, address, links, current employer and title; `apply_mode` (`review_each` default; also `copilot`, `review_documents`, `auto_strong`, `auto_all`, `autonomous`, `paused`), `default_rewrite_level` (1), `cover_letter_mode`; pace (`pace_max_per_day` 10, `pace_min_interval_minutes` 60, active window 540-1080 minutes, `pace_timezone`, `pace_active_days` bitmask 31, `per_company_cap_30d` 2, `max_open_per_company` 3, `max_ready_backlog` 15, `next_eligible_at`); automation (`auto_min_fit_score` 75, `auto_mode_confirmed_at` - the consent that lapses after `HUNTER_CONSENT_MAX_AGE_DAYS` -, `automation_terms_ack_at`, `warmup_remaining` 5, `paused_at`/`paused_reason`, the admin ceilings `admin_max_per_day` and `admin_suspended_at`); the Workday opt-in (`portal_automation` JSON, `portal_consent_version`, `portal_consent_at`); `follow_up_after_days` 7; `ai_daily_budget_usd` `NUMERIC(6,2)` 5.00, `ghost_after_days` 30, `skills_inventory`, `regions`, `use_plus_alias`, `job_checking_enabled` (`BOOLEAN`, default `TRUE`); `jobs_per_day_searches` (10), `jobs_per_day_alerts` (10), `auto_enrich_enabled` (`BOOLEAN`, default `FALSE`), `enrich_batch_size` (20), `enrich_retry_minutes` (60; no longer read or written - enrichment never retries, ADR-034); `parse_max_tokens` and `tailor_max_tokens` (nullable integers, 1000..32000, ADR-031) | `UNIQUE(user_id)`; a `CHECK` for every bound (`apply_mode` values, rewrite level 0-3, auto fit score 0-100, pace 1-25 / 15-1440 / 0-1380 / 60-1440, start before end, days 1-127, company cap 1-5, open cap 1-10, backlog 1-100, budget 5-100, ghost days 7-180, follow-up days 1-60, searches intake 1-50, alerts intake 0-50 (`ck_hunter_profiles_jobs_per_day_alerts`; 0 turns alert capture off), batch size 1-50, retry minutes 15-1440) |
| `answers` | The answer bank: `question_key`, `scope` (`global` or `company:<key>`), `answer_mode` (`saved`/`ask`/`decline`), `sensitivity` (`normal`/`special`), `value_json` (`{"value": ...}`), the question's own text and options, `match_hash` (sha256 of the folded text), use counts; sealed columns, nullable | `UNIQUE(user_id, question_key, scope)`; index `(user_id, match_hash)`; `CHECK`: normal ⇒ `value_json` set and `ciphertext` NULL, special ⇒ `ciphertext` set and `value_json` NULL - the database refuses special-category plaintext |
| `documents` | Master and tailored resumes: `kind`, `label`, `parent_id` (the master a tailored copy came from), `mime`, `filename`, `content` (`BYTEA`), `size_bytes` (≤ 921,600), `sha256`, the parsed `structured` JSON, `immutable_fingerprint`, `text_plain`, `rewrite_level`, `verification`, `active_since`, `archived_at`, `locked_at` | `UNIQUE(id, user_id)`; partial `UNIQUE(user_id) WHERE active_since IS NOT NULL` (one active master); index `(user_id, kind)`; `CHECK`s: active ⇒ master and not archived, tailored ⇒ parent. A locked row is never updated (an ORM `before_update` guard) |
| `searches` | Saved searches: `name`, `criteria` JSON (roles, keywords, locations, workplace and employment types, seniority, salary), `auto_queue`, `master_document_id`, `max_new_per_day` (nullable integer, intake cap on captured jobs per day), per-search rewrite-level and apply-mode overrides, `poll_interval_minutes` (360) | `UNIQUE(user_id, name)`, `UNIQUE(id, user_id)`; composite FK to `documents`; `CHECK` interval 60-1440, `max_new_per_day` NULL or 1-50 |
| `boards` | Greenhouse, Lever, Ashby and (from `a7b8c9d0e1f2`) Workday boards (shared by every user) that the discovery loop polls and the employer match lists: `ats` (`CHECK` `ck_hunter_boards_ats`: `greenhouse`, `lever`, `ashby`, `workday`), `region`, `board_token` (a Workday board's tenant), nullable `site` (`VARCHAR(100)`, a Workday career site; NULL for the form vendors) and `host` (`VARCHAR(253)`, the Workday host its search is POSTed to), company, ETag and Last-Modified, poll and lease times, `last_http_status`, failure count, `disabled_at`, and `origin` (nullable `VARCHAR(16)`, how the board first became known: `search`, `harvested`, `resolved`, ..., or `directory` for a board only the operator's directory import knows (`_base.BOARD_ROW_ORIGINS`; no `CHECK`, and an import never changes an existing row's origin); NULL on rows older than `f6a7b8c9d0e1`) | Two partial unique indexes (`a7b8c9d0e1f2`): `uq_hunter_boards_ats_region_token_unsited` `(ats, region, board_token) WHERE site IS NULL` and `uq_hunter_boards_ats_token_site` `(ats, board_token, site) WHERE site IS NOT NULL`; partial indexes `(next_poll_at) WHERE disabled_at IS NULL` and `ix_hunter_boards_directory` ([below](#hunter-indexes)) |
| `postings` | One job as this user found it: `canonical_key`, `source`/`source_kind`, `target` ATS, `external_id`, shared/canonical/apply URLs, title, company, `company_key`, locations, workplace and employment type, salary, `jd_text` (≤ 200,000 characters) and its sha256 and source, `extracted`, `form_schema`, `fit_score` (0-100) and `fit_detail`, `ghost_score` (0-100, NULL until labelled) and `ghost_reasons`, and `first_seen_at`, `last_seen_at` and `closed_at` (the last two moved by board polling); the employer match's `employer_match_state` (`VARCHAR(16)`, server default `unchecked`), `employer_checked_at`, `employer_checks` (smallint, default 0) and `employer_twin` (JSON `{canonical_key, ats, region, board, external_id, apply_url}`, set on a `late` posting). `duplicate_of_id` is now used: a LinkedIn or Indeed posting the match found on the employer's ATS points at that posting (`source_kind = 'employer_match'`), and intake follows the alias one hop | `UNIQUE(user_id, canonical_key)`, `UNIQUE(id, user_id)`; `CHECK` `employer_match_state` in `unchecked`, `matched`, `duplicate`, `late`, `no_board`, `no_match`, `ambiguous` (`ck_hunter_postings_employer_match_state`); partial index `ix_hunter_postings_employer_match` ([below](#hunter-indexes)); composite FKs to `postings` (`duplicate_of_id`), `searches` and `mail_messages` (`source_message_id`, added after both tables exist - the three-table cycle); `board_id` → `boards` `SET NULL`; index `(board_id, external_id)` |
| `applications` | One per posting: `status` and `status_changed_at`, `block_reason`, `target`, `executor`, `apply_mode_at_decision`, `rewrite_level`, fit, `document_id`, `answers_plan` (never a special value), `unverified_claims`, `package_sha256`, the approval, the schedule and the worker's lease (`scheduled_at`, `lease_owner`, `lease_token`, `lease_expires_at`, `attempt_count`), the click journal (`submit_started_at`, `first_click_at`, `submit_clicked_at`, `awaiting_code_until`), the submission (`submitted_at`, `submitted_via`, `submitted_document_id` and its sha256, the sealed `submitted_answers_*` snapshot, `submission_proof`), portal fields (`portal_account_id`, `portal_job_ref`, `portal_status_raw`, `portal_status_at`), `resume_experiment_id` (the [experiment](#phase-3-tables) whose variant it was tailored from, Phase 3), follow-ups (`follow_up_due_at`, `follow_up_count`, `follow_up_dismissed_at`), outcome times, `enrich_attempts` (smallint, default 0; one enrichment attempt ever, so it stops at 1), `enrich_next_at` (nullable timestamptz, no longer read or written), `last_error`, `notes`, `version` | `UNIQUE(posting_id)`, `UNIQUE(id, user_id)`; composite FKs to `postings` (cascade), `searches`, `documents` (three), `portal_accounts` and `resume_experiments`; indexes `(user_id, status)` and five partial ones ([below](#hunter-indexes)), one of them `UNIQUE(user_id) WHERE status = 'submitting'`; `CHECK`s: the status list (19 states, the four Phase-2 ones included), `target` (as on `postings`: `greenhouse`, `lever`, `ashby`, `workday`, `linkedin`, `indeed`, `icims`, `taleo`, `smartrecruiters`, `successfactors`, `oracle`, `other` - the last two before `other` added by `u4d5e6f7a8b9`), executor (`user`, `form_bot`, `portal_bot`), submitting ⇒ lease, scheduled/submitting ⇒ approved hash, an outcome ⇒ `submitted_at`, `enrich_attempts ≥ 0`, `version ≥ 1` |
| `application_events` | The append-only ledger: `event_type` (`created`, `prepared`, `transition`, `lease_claimed`, `lease_expired`, `submit_clicked`, `auto_approved`, `unscheduled`, `auto_paused`, `consent_expired`), `from_status`, `to_status`, `actor` (`user`, `system`, `mail`, `worker`, `admin`), `actor_ref`, `reason_code`, `details` (allowlisted keys only) | composite FK to `applications` (cascade); indexes `(application_id, id)`, `(user_id, created_at)`, and partial `(user_id, created_at)` and `(created_at)` `WHERE event_type = 'submit_clicked'` for the Phase-2 pace counts |
| `ai_usage` | Bedrock spend per user per local day: `usage_date`, `reserved_micro_usd`, `spent_micro_usd`, `calls`, tokens in and out | `UNIQUE(user_id, usage_date)`; `CHECK` both amounts ≥ 0 |
| `portal_accounts` | Job-portal logins: `vendor`, tenant, `portal_key`, company, `login_url`, `auth_kind`, `login_email`, `username`, `origin`, `state` (`pending_creation`, `awaiting_verification`, `active`, `needs_attention`, `locked_out`, `user_managed`, `deletion_requested`, `purged`), `bot_access_enabled`, `status_checks_enabled`, `rotation_recommended`, login fields (`consecutive_login_failures`, `locked_until`, `last_login_at`), the email-code sign-in attempt (`sign_in_started_at`, `sign_in_code_taken_at`: broker-only stamps that bound one code per attempt, added by `v5e6f7a8b9c0` and in no worker grant), status-check fields (`last_status_check_at`, `next_status_check_at`), the worker's lease (`lease_token`, `lease_expires_at`), `password_policy`, `details_used`, `purged_at` | `UNIQUE(user_id, portal_key)`, `UNIQUE(id, user_id)`; partial index `(next_status_check_at) WHERE status_checks_enabled` ([below](#hunter-indexes)); `CHECK`s on origin, state and auth kind. "Forget" keeps the row as a `purged` tombstone |
| `portal_secrets` | A sealed secret for an account: `kind`, `label`, `version`, `status` (`pending`/`current`/`retired`), `created_by`, `retired_at`, `purge_after` | composite FK to `portal_accounts` (cascade); partial `UNIQUE(account_id, kind, label) WHERE status = 'current'`; index `(user_id, account_id)` |
| `mail_connections` | The one connected mailbox (v1): `provider` (`gmail_oauth`, `ms_graph_oauth`, `imap_app_password`, `fastmail_jmap`, `forward_inbound`), `address`, IMAP host and port, `state`, `scopes_granted`, `sync_cursor` (JSON: the Gmail, IMAP or Graph delta position, and the day's Bedrock-fallback count), backfill and sync times, `last_error_code`, `inbound_address` | `UNIQUE(user_id)`, `UNIQUE(id, user_id)`, `UNIQUE(inbound_address)`; `CHECK`s on provider and state |
| `mail_secrets` | The sealed refresh token or app password: `kind`, `version`, `status`, `retired_at` | composite FK to `mail_connections` (cascade); index `(user_id, connection_id)` |
| `mail_codes` | A sealed verification code or link from a portal's mail: `kind`, sender domain, link host, `received_at`, `expires_at` (+900 s), `consumed_at` | composite FKs to `portal_accounts` and `applications` (no action); indexes `(expires_at)`, `(user_id, received_at)` |
| `mail_messages` | A message that matched something, minimised: ids, `thread_key`, `received_at`, sender, `to_tag`, `subject_redacted` (≤ 200), `class`, `class_source`, `confidence`, `application_id`, `portal_account_id`, `extracted`, `excerpt_redacted`, `sensitive_flag`, `dkim_aligned` | `UNIQUE(user_id, internet_message_id)`, `UNIQUE(id, user_id)`; composite FKs to `mail_connections`, `applications` and `portal_accounts` (no action); index `(application_id)` |
| `mail_sender_rules` | A user's own track/ignore rule per sender `pattern` | `UNIQUE(user_id, pattern)` |
| `ai_keys` | A user's own Amazon Bedrock API keys ([ADR-030](ADR.md)): `label` (≤ 60), `region` (one of the server's list), `model_id` (≤ 128), `key_hint` (the last four characters), `reads_documents` (false), `version` (1), `active_since`, `last_used_at`, `last_checked_at`, `last_error` (an `ai_key_*` code, ≤ 48), usage `calls`, `input_tokens` and `output_tokens` (`BIGINT`); the key itself only in the sealed columns, under the `model` KMS purpose with a context bound to user, row, version and region | `UNIQUE(user_id, label)` (`uq_hunter_ai_keys_user_label`); partial `UNIQUE(user_id) WHERE active_since IS NOT NULL` (`uq_hunter_ai_keys_one_active` - at most one active key; none means the System key); `CHECK`s `version ≥ 1`, `calls ≥ 0`. In `worker_grants.FORBIDDEN` |
| `user_boards` | A board a user is known to care about, read by the employer match before the resolver and, for a search whose scope is `known` or `all`, by the discovery loop (a board is leased only while somebody follows it unmuted): `board_id`, `origin` (`VARCHAR(16)`: `search`, `harvested`, `resolved`, `manual`, `directory_match`, `search_api`), `muted_at` | FK `board_id` → `boards` (cascade, `fk_hunter_user_boards_board_id`); `UNIQUE(user_id, board_id)` (`uq_hunter_user_boards_user_board`), `UNIQUE(id, user_id)`; partial index `ix_hunter_user_boards_board` `(board_id) WHERE muted_at IS NULL`; `CHECK` on origin. In `worker_grants.FORBIDDEN` |
| `company_lookups` | The board resolver's cached answer per company, global like `boards`: `company_key` (`VARCHAR(200)`, the primary key), `status` (`found`, `none`, `error`), `boards` JSON (the boards found, each with its confidence), `probes` (smallint, default 0 - the requests the lookup made, summed for the hourly budget), `checked_at` | `CHECK` on status (`ck_hunter_company_lookups_status`). Reused for `HUNTER_COMPANY_LOOKUP_TTL_DAYS`, an `error` for an hour. In `worker_grants.FORBIDDEN` |
| `board_imports` | One run of the operator's board directory import (`b8c9d0e1f2a3`, global like `boards`): `source` (`VARCHAR(12)`), `filename` (`VARCHAR(255)`), `sha256` (`CHAR(64)`), `rows_read`, `boards_seen` and `boards_added` (integers, default 0), `imported_at` | No unique key - every run, a re-run of the same file included, adds a row; `CHECK` `ck_hunter_board_imports_source` (`common_crawl`, `csv`). In `worker_grants.FORBIDDEN` |
| `search_api_usage` | Calls the paid keyword search (ADR-034, Phase D) made to one provider on one UTC day (`c9d0e1f2a3b4`, global like `boards`, no timestamps): `provider` (`VARCHAR(16)`, `jsearch`), `day` (`DATE`), `calls` (`INTEGER`, server default 0). A call is reserved before it is sent by one UPDATE that raises `calls` only while it is below `HUNTER_JOB_SEARCH_CALLS_PER_DAY` | Primary key `(provider, day)`. In `worker_grants.FORBIDDEN` |
| `status_suggestions` | A status change Hunter could not prove: `source` (`mail`, `portal` or `derived`), `source_ref`, `from_state`, `to_state`, `confidence`, `rule_id`, `status` (`pending`/`approved`/`declined`/`auto_applied`/`superseded`) | composite FK to `applications` (cascade); indexes `(user_id, status)`, `(application_id)` |

### Phase-3 tables

Revision `u4d5e6f7a8b9` adds nine tables for Hunter's Phase 3 (resume
experiments, retargeting, contacts, interview practice, company briefs, sponsor
data and translations), the column `applications.resume_experiment_id`, and the
two `target` `CHECK`s rewritten with `successfactors` and `oracle` (dropped and
recreated by name). The shared shape above holds for all of them; the two
sponsor tables are, after `boards`, the second and third with no `user_id` -
public government data, one copy for every user, written only by the operator's
import CLI ([BACKEND.md](BACKEND.md), [OPERATIONS.md](OPERATIONS.md)). All nine
are in `worker_grants.FORBIDDEN` ([below](#the-hunter_worker-role)).

| Table | Holds | Key constraints |
| :--- | :--- | :--- |
| `resume_experiments` | A resume A/B test: `name` (≤ 80), `variant_document_ids` JSON (2-3 masters), `search_id` (NULL = every search), `status` (`active`/`stopped`), `min_per_variant` (20), `started_at`, `stopped_at`, `winner_document_id` | `UNIQUE(id, user_id)`; partial `UNIQUE(user_id) WHERE status = 'active'` (`uq_hunter_resume_experiments_one_active` - one running experiment per user); composite FKs to `searches` and `documents` (no action); `CHECK`s on status and `min_per_variant` 10-200 |
| `retarget_reports` | A retargeting report for one period: `period_start`, `period_end`, `suggestions` JSON (at most 8), `dismissed` JSON (the dismissed suggestion ids) | index `(user_id, period_end)` |
| `contacts` | A person the user knows - third-party personal data the user typed or imported: `full_name` (≤ 120), `email`, `company_name`, `company_key`, `title`, `relationship` (`other`), `linkedin_url` (stored, never fetched), `notes`, `tags` JSON, `source`, `last_contacted_at`, `next_follow_up_at`, `archived_at` | `UNIQUE(id, user_id)`; indexes `(user_id, company_key)` and partial `(user_id, next_follow_up_at) WHERE next_follow_up_at IS NOT NULL`; `CHECK`s: `relationship` in `former_colleague`, `friend`, `alumni`, `recruiter`, `hiring_manager`, `referral`, `other`; `source` `manual`/`csv_import`; `notes` ≤ 4,000 characters. No unique index on the email: dedupe is the service's (a `lower(email)` expression index would not match on SQLite) |
| `contact_interactions` | The log against a contact: `kind`, `occurred_at`, `note`, optional `application_id` | composite FKs to `contacts` (cascade) and `applications` (no action); index `(contact_id, occurred_at)`; `CHECK`s: `kind` in `email_drafted`, `email_sent`, `call`, `meeting`, `message`, `referral_requested`, `referral_given`, `note`; `note` ≤ 2,000 characters |
| `interview_sessions` | A text-only mock interview: `kind` (`behavioral`, `technical`, `role_fit`), `status` (`active`/`completed`), `questions` JSON, `turns` JSON (answer and feedback per question - never a scripted answer), `summary` JSON, `completed_at` | composite FK to `applications` (cascade); index `(user_id, created_at)` (the per-day cap); `CHECK`s on kind and status |
| `company_briefs` | A cited company brief: `company_key`, `company_name`, `status` (`ready`/`empty`), `sources` JSON (each source's text, ≤ 20,000 characters), `sections` JSON (bullets that passed the citation check), `dropped` (bullets removed) | composite FK to `applications` (cascade); index `(user_id, created_at)`; `CHECK` on status |
| `sponsor_imports` | One loaded public file (global): `source` (`uscis_hub`/`dol_lca`), `fiscal_year`, `filename`, `sha256`, `rows_read`, `rows_loaded`, `employers`, `imported_at` | `UNIQUE(source, fiscal_year)` - a re-import replaces that year; `CHECK`s on source and fiscal year 2000-2100 |
| `sponsor_employers` | One employer's aggregate for a source and year (global): `import_id`, `source`, `fiscal_year`, `name_key` (`links.company_key` of the name), `display_name`, `state`, `initial_approvals`, `initial_denials`, `continuing_approvals`, `continuing_denials`, `lca_certified`, `lca_denied`, `lca_withdrawn` (each default 0), `wage_median` `NUMERIC(12,2)`, `top_titles` JSON | FK `import_id` → `sponsor_imports` (cascade); `UNIQUE(name_key, fiscal_year, source)`; index `(name_key)`; `CHECK`s: source, every count ≥ 0 |
| `translations` | A translated resume or text, or a LinkedIn headline or About: `kind` (`translation`, `linkedin_headline`, `linkedin_about`), `source_kind` (`document`/`text`), `source_document_id`, `source_sha256`, `target_lang`, `output` JSON, `check_result` JSON (the deterministic check's issues), `passed` (false) | composite FK to `documents` (no action - `documents.delete` nulls it first); index `(user_id, created_at)`; `CHECK`s on kind and source kind |

Index and constraint names are prefixed `ix_hunter_` / `uq_hunter_` /
`ck_hunter_` / `fk_hunter_`: names are per-schema in PostgreSQL but global in
SQLite, where the test suite maps `hunter` onto the main database (see
[Dialect variants](#dialect-variants)).

### Hunter indexes

The scheduler, the worker and the discovery loop each read a few rows out of
tables that grow, so their indexes are partial, over the rows in the state they
look for:

| Index | Table | Definition | Why |
| :--- | :--- | :--- | :--- |
| `uq_hunter_applications_one_submitting` | `applications` | `(user_id)` unique `WHERE status = 'submitting'` | One browser submission per user at a time. A second claim for a user who has one raises an integrity error, which `store.claim_next` reads as "not claimable now" and skips |
| `ix_hunter_applications_scheduled` | `applications` | `(scheduled_at) WHERE status = 'scheduled'` | The worker's claim of the oldest due row |
| `ix_hunter_applications_lease_expiry` | `applications` | `(lease_expires_at) WHERE status = 'submitting'` | The reaper's sweep for expired leases |
| `ix_hunter_applications_follow_up_due` | `applications` | `(user_id, follow_up_due_at) WHERE follow_up_due_at IS NOT NULL` | The follow-ups due |
| `ix_hunter_applications_resume_experiment` | `applications` | `(resume_experiment_id) WHERE resume_experiment_id IS NOT NULL` | An experiment's results and the balanced assignment read only the applications assigned to it |
| `uq_hunter_ai_keys_one_active` | `ai_keys` | `(user_id)` unique `WHERE active_since IS NOT NULL` | One active Bedrock key per user; activation clears the old one and sets the new one in one transaction |
| `uq_hunter_resume_experiments_one_active` | `resume_experiments` | `(user_id)` unique `WHERE status = 'active'` | One running experiment per user; a second start is `409 experiment_active` |
| `ix_hunter_contacts_follow_up` | `contacts` | `(user_id, next_follow_up_at) WHERE next_follow_up_at IS NOT NULL` | The "Follow-ups due" filter |
| `ix_hunter_application_events_user_clicks`, `ix_hunter_application_events_clicks` | `application_events` | `(user_id, created_at)` and `(created_at)`, both `WHERE event_type = 'submit_clicked'` | The pace counts, which are read from the ledger: clicks in a user's local day and the latest click |
| `ix_hunter_portal_accounts_status_check` | `portal_accounts` | `(next_status_check_at) WHERE status_checks_enabled` | The status-check job's pick of due accounts |
| `ix_hunter_boards_next_poll` | `boards` | `(next_poll_at) WHERE disabled_at IS NULL` | The boards due for a poll |
| `uq_hunter_boards_ats_region_token_unsited`, `uq_hunter_boards_ats_token_site` | `boards` | `(ats, region, board_token)` unique `WHERE site IS NULL`; `(ats, board_token, site)` unique `WHERE site IS NOT NULL` | One row per form-vendor board and one per Workday career site (they replaced `uq_hunter_boards_ats_region_token` in `a7b8c9d0e1f2`). Every insert is a targetless `ON CONFLICT DO NOTHING`, which either index turns into a no-op for a racing insert |
| `ix_hunter_postings_employer_match` | `postings` | `(employer_match_state, created_at) WHERE target IN ('linkedin', 'indeed') AND duplicate_of_id IS NULL` | The employer match's pick of the oldest LinkedIn/Indeed postings not yet aliased, per state |
| `ix_hunter_user_boards_board` | `user_boards` | `(board_id) WHERE muted_at IS NULL` | The users who follow a board, unmuted |
| `ix_hunter_boards_directory` | `boards` | `(last_polled_at) WHERE origin = 'directory' AND disabled_at IS NULL` | The directory sweep's lease of the least recently polled directory boards (`b8c9d0e1f2a3`) |

### The `hunter_worker` role

The browser worker connects as `hunter_worker`, a PostgreSQL role that holds the
least it needs (ADR-028): its own lease and click journal on `applications`, a
read of a profile's pace columns, the locked resume's bytes and an append-only
ledger.
Whatever needs the API's logic - sealing the answers sent, releasing a
credential, editing a plan - is a broker operation instead. The matrix is
`server/db/worker_grants.py`; revision `q0f1a2b3c4d5` renders its `GRANT`
statements from it and a unit test holds it against the models.

| Table | `SELECT` | `INSERT` | `UPDATE` |
| :--- | :--- | :--- | :--- |
| `hunter.applications` | every column | | `status`, `status_changed_at`, `block_reason`, `scheduled_at`, `lease_owner`, `lease_token`, `lease_expires_at`, `attempt_count`, `submit_started_at`, `first_click_at`, `submit_clicked_at`, `awaiting_code_until`, `last_error`, `executor`, `portal_job_ref`, `portal_status_raw`, `portal_status_at`, `version`, `updated_at` |
| `hunter.postings` | every column | | |
| `hunter.portal_accounts` | every column | | `state`, `lease_token`, `lease_expires_at`, `last_login_at`, `last_status_check_at`, `next_status_check_at`, `updated_at` |
| `hunter.application_events` | every column | every column | |
| `hunter.status_suggestions` | | every column | |
| `hunter.profiles` | `user_id`, `apply_mode`, `auto_mode_confirmed_at`, the pace columns (`pace_*`, `per_company_cap_30d`, `max_open_per_company`, `next_eligible_at`), `paused_at`, `admin_max_per_day`, `admin_suspended_at`, `portal_automation`, `portal_consent_version`, `portal_consent_at` | | |
| `hunter.documents` | `id`, `user_id`, `content`, `sha256`, `mime`, `filename`, `locked_at` | | |
| `public.users` | `id`, `is_active`, `deleted_at` | | |

`USAGE` on schema `hunter` (never `CREATE`) and on the sequence behind
`application_events.id`. `updated_at` is in every `UPDATE` list because the
models' `onupdate` sets it on every statement. The role holds **no privilege of
any kind** on `answers`, `portal_secrets`, `mail_connections`, `mail_secrets`,
`mail_codes`, `mail_messages`, `mail_sender_rules`, `ai_usage`, `boards`,
`searches` or any of the nine Phase-3 tables (`resume_experiments`,
`retarget_reports`, `contacts`, `contact_interactions`, `interview_sessions`,
`company_briefs`, `sponsor_imports`, `sponsor_employers`, `translations`), `ai_keys`, `user_boards`, `company_lookups`, `board_imports` or `search_api_usage`, never `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER` on anything, and
no default privileges: every `hunter` table is in exactly one of the granted and
forbidden sets in `worker_grants.py`, so a new table is invisible to the role
until someone decides.

**The role is created by a DBA, not by a migration.** `CREATE ROLE hunter_worker
LOGIN PASSWORD ...` needs `CREATEROLE` and would put a secret in a revision. The
revision's `GRANT` statements run in one PL/pgSQL `DO` block, on PostgreSQL only,
guarded by `IF EXISTS (SELECT 1 FROM pg_roles ...)`: a database without the role
migrates cleanly and grants nothing, and `alembic upgrade --sql` renders the same
guard. A role created after the revision ran gets its grants by re-running that
block. The grants are the one part of the chain a later change to
`worker_grants.py` cannot alter in place: a migration that has run does not run
again, so a change to the matrix needs a new revision that grants or revokes the
difference.

**Four guard triggers bound the values.** A column grant says which columns the
worker may write, not what it may write into them, and says nothing of what it
may append. Revision `r1a2b3c4d5e6` adds two `BEFORE UPDATE ... FOR EACH ROW`
triggers on the rows the worker moves and two `BEFORE INSERT ... FOR EACH ROW`
triggers on the tables it appends to; each acts only when
`current_user = 'hunter_worker'`, and every other role, the API above all,
passes through. They are `SECURITY INVOKER` functions that pin
`SET search_path = pg_catalog, pg_temp` (so an operator or object shadowing one
the guard calls cannot switch it off), owned by the migration role; the worker
owns neither them nor the tables and holds no `TRIGGER` privilege, so it cannot
drop or disable them. Revision `s2b3c4d5e6f7` later replaced the three function bodies (`CREATE OR REPLACE`; the triggers stay) to make the refusals NULL-safe and to add the `needs_input` rule below.

| Trigger (on `hunter.…`) | Function | Allows |
| :--- | :--- | :--- |
| `trg_hunter_worker_application_guard` on `applications` (`BEFORE UPDATE`) | `guard_worker_application_update` | A status change only as `scheduled` to `submitting` or `ready_for_review`, or `submitting` to `scheduled`, `needs_input`, `awaiting_submission`, `awaiting_verification` or `submit_uncertain` - exactly `states.PHASE2_TRANSITIONS['worker']`, so never `submitted`. A claim needs `approved_snapshot_sha256`, a lease token and an expiry. `submitting` back to `scheduled`, or to `needs_input`, is refused once `submit_clicked_at` is set (the second is revision `s2b3c4d5e6f7`; the broker refuses the same question). The click journal is append-only: once set, `first_click_at` cannot be changed or cleared in any state; on a `submitting` row a set `submit_clicked_at` cannot be changed either, the statement that moves the row out of `submitting` included, and `attempt_count` cannot be lowered while the row stays `submitting`. A lease token cannot be replaced on a `submitting` row, and on a row that is neither `scheduled` nor `submitting` the lease, schedule, journal, `executor` and `block_reason` columns cannot change, which leaves the portal status columns the status check writes |
| `trg_hunter_worker_portal_account_guard` on `portal_accounts` (`BEFORE UPDATE`) | `guard_worker_portal_account_update` | A `state` change only to `needs_attention`, and only from `pending_creation`, `awaiting_verification` or `active`; the other states are the broker's, on the API's side |
| `trg_hunter_worker_event_guard` on `application_events` (`BEFORE INSERT`) | `guard_worker_event_insert` | An event only with `actor = 'worker'` and an `event_type` of `lease_claimed`, `submit_clicked` or `transition`, for an application that belongs to the same `user_id` |
| `trg_hunter_worker_suggestion_guard` on `status_suggestions` (`BEFORE INSERT`) | `guard_worker_suggestion_insert` | A suggestion only with `source = 'portal'`, `status = 'pending'`, `confidence` 1.00 or 0.60 (a NULL one is refused too) and a `to_state` of `interviewing`, `offer`, `rejected` or `withdrawn`, for an application of the same `user_id` that has `portal_account_id` set and whose `status` equals the named `from_state`. The autopilot applies the exact ones by itself, so a wider insert would let the worker drive any application |

A refusal is SQLSTATE `42501`. SQLite, which runs the unit tests, has neither
roles nor triggers of this kind, so there the same rules live only in the Python
layer (`hunter_worker/store.py`, `states.py`).

**CI asserts all of it** in the `migration-check` job: the job creates the role
(`CREATE ROLE hunter_worker LOGIN PASSWORD` with a throwaway password) before
`alembic upgrade head`, and after `alembic check` runs
`scripts/check_hunter_worker_grants.py`, which reads the migrated database back
against `worker_grants.py` in both directions:

- `USAGE` on `hunter`, and no `CREATE` on `hunter`, on `public` or on the database
  (a schema or operator the worker could create beside the catalog is what the
  `search_path` pin guards against);
- for every table in `hunter` and `public`, each table-level privilege held
  exactly when the matrix grants it on the whole table, and each column privilege
  held exactly when the matrix grants it on that column - a table the matrix does
  not know is held to nothing at all, so any widening is a failure line;
- on every sequence, `USAGE` only where the matrix names it and never `SELECT` or
  `UPDATE`;
- no default privileges naming the role;
- each guard trigger exists, is enabled, is `FOR EACH ROW` and `BEFORE` the event
  the matrix names (`UPDATE` for the application and portal-account guards,
  `INSERT` for the event and suggestion guards), runs the expected function,
  which is not `SECURITY DEFINER` and pins `search_path = pg_catalog, pg_temp`,
  and the worker owns neither the table nor the function;
- the role is not a superuser and has no `CREATEROLE`, `BYPASSRLS` or
  `REPLICATION`, and belongs to no other role (`SET ROLE` to one would change
  `current_user` and step outside the guards).

It exits non-zero with one line per difference.

---

## The `quant` schema

Quant, the admin-only research and paper-trading workspace
([ADR-035](ADR.md)), keeps its 28 tables in a schema of its own on Hunter's
pattern: the Quant worker's role is granted `USAGE` on `quant` alone
([below](#the-quant_worker-role)), and nothing in `public` or `hunter`.
Revision `c5d6e7f8a9b0` runs `CREATE SCHEMA IF NOT EXISTS quant`, creates every
table, seeds the one `controls` row (kill switch off - the worker has no
`INSERT` there, so the row it engages has to exist), and on PostgreSQL adds
five guard and integrity triggers and the guarded grants; revision
`d6e7f8a9b0c1` (PR 3) adds the 28th, `instruments`, its grant, and two
columns on `deployments`. The models are in
`server/models/quant/` (`_base.py` for the shared value lists, column types and
helpers; `deployment.py`, `research.py`, `trading.py`); `JSONType` is shared
with Hunter from `server/db/types.py`. Market data is not here: years of daily
bars live in a Parquet lake under `QUANT_DATA_DIR` that only the worker reads
(ADR-035), and PostgreSQL holds app state and results.

Where the production app user lacks `CREATE` on the database, a DBA runs
`CREATE SCHEMA quant AUTHORIZATION <app_user>` first and the `IF NOT EXISTS`
makes the revision's statement a no-op. The downgrade revokes, drops the
triggers, the tables and then the schema, without `CASCADE`.

Shared shape:

- Most keys are `id UUID` (Python-side `uuid4`); no key is serial, so there is
  no sequence to grant. The per-deployment tables key on `deployment_id`
  (or `(deployment_id, permaticker)` / `(deployment_id, session_date)`), the
  singletons `global_limits` and `controls` on `id SMALLINT` with
  `CHECK (id = 1)`, `worker_heartbeats` on `worker_id`.
- `deployment_id` → `quant.deployments.id ON DELETE CASCADE`. An owner action's
  author (`created_by`, `updated_by`, `decided_by`, `released_by`, ...) →
  `public.users.id ON DELETE SET NULL`. The worker never sets one, and a
  foreign-key check runs as the referenced table's owner, so it needs no
  privilege on `public`.
- Instruments are keyed by Sharadar's `permaticker` (`BIGINT`), never the
  reusable ticker symbol.
- Money `NUMERIC(18,2)`, quantities `NUMERIC(20,8)`, prices `NUMERIC(18,6)`,
  fractions `NUMERIC(9,6)`.
- No PostgreSQL `ENUM`s: `VARCHAR` plus a `CHECK` built from the lists in
  `_base.py` (`DEPLOYMENT_STATUSES`, `JOB_KINDS`, `JOB_PRIORITIES`, ...), the
  same lists the worker reads.
- Every name is prefixed `ix_quant_` / `uq_quant_` / `ck_quant_` / `fk_quant_`
  (global uniqueness on SQLite, as for Hunter).

| Table | Holds | Worker may |
| :--- | :--- | :--- |
| `deployments` | One strategy instance: `template`, unique `name`, `status` (`draft`, `backtested`, `shadow`, `paper`, `paused`, `stopped`), `mode`, universe, `schedule`, `active_version` (composite FK to one of its own versions, added after `deployment_versions`), the pause, activation and stop columns - including `activation_label` (one of `VALIDATION_VERDICTS`, `CHECK`ed; the verdict the last paper activation rested on, shown, not gated) and `activation_backtest_run_id` (→ `backtest_runs.id ON DELETE SET NULL`, added by `ALTER` because the FK closes a cycle), both written by the API on each `/activate`, and `activation_reason` (`String(500)`, nullable; `d5e6f7a8b9c1`) - the written reason an activation on a `rejected` run needs (R141), NULL for every activation that needed none - and `state` (the API owns its `ramp` and `stop` keys; the worker merges its own) | Read; update `status` (to `paused` only), the pause columns, `state` |
| `deployment_versions` | Immutable params, tickers, universe and `config_hash`; the write-once `preregistration`; nullable `universe_provenance` (JSON, JSONB on PostgreSQL; `b1c2d3e4f5a7`) - for a list derived from a preset without its refused tickers, the preset, its frozen date, each dropped ticker with its rule, and the reference date; NULL for a preset or a typed list, outside the config hash and immutable once written | Read |
| `deployment_limits` | The owner's per-deployment dollar limits | Read |
| `deployment_risk` | The owner's per-deployment risk thresholds (NULL = off). `daily_loss_pct` is a **positive magnitude** (server default `0.05`), as `alloc.thresholds.Thresholds` reads it; `d6e7f8a9b0c1` flipped any stored negative | Read |
| `global_limits` | Account-wide dollar limits (one row) | Read |
| `portfolio_risk_limits` | One soft/hard portfolio limit per `limit_key` | Read |
| `risk_budgets` | The owner's scale-down override of a deployment's risk budget | Read |
| `controls` | The kill switch (one row): engage and release columns, plus the API's half of the paper-trading gate (`api_paper_armed` BOOLEAN NOT NULL, server default false, and `api_armed_at` timestamptz NULL), written by the API's `quant-arming` lifespan task at start-up and every 60 s as `QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED` with a fresh `api_armed_at`, and read by the worker before every cycle and order as a five-minute lease | Read; update the engage columns |
| `capital_movements` | A signed capital move into or out of a deployment's sub-ledger | Read |
| `jobs` | The worker queue: `kind` (`ck_quant_jobs_kind`: `trading_cycle`, `ingest`, `backtest`, `sensitivity_grid`, `monitoring`, and `broker_check` since `c4d5e6f7a8b0`), `priority`, `status`, `payload`, `dedupe_key`, claim, progress, `result`, `error`. A pre-empted `sensitivity_grid` sets its own row back to `queued` (clearing the claim, within `JOB_UPDATE_COLUMNS`) and keeps its `created_at` | Append and advance |
| `worker_heartbeats` | One row per worker id, upserted every `QUANT_HEARTBEAT_SECONDS` (15 s) | Append and advance |
| `data_snapshots` | One ingest's validation result (`passed`/`failed`); the latest gates signals | Append |
| `instruments` | The listings the API validates tickers against (the API cannot read the lake): one row per Sharadar SEP or SFP `permaticker` (`BIGINT` key) - `ticker` (`ix_quant_instruments_ticker`), `table_name` (`SEP`/`SFP`, `CHECK`ed), `category`, `exchange`, `sector`, `industry`, `is_delisted`, `first_price_date`, `last_price_date`, `sessions` (calendar sessions first bar to last, `CHECK >= 0`), `median_dollar_volume` (63 sessions to the snapshot's last), `snapshot_id` → `data_snapshots`, and `alpaca_tradable`, `alpaca_fractionable`, `alpaca_checked_at` (NULL until the worker's broker client records Alpaca's flags, `broker/assets.py`). Upserted by the worker after each passed snapshot, never deleted | Append and advance (every column but the key and `created_at`) |
| `backtest_runs` | One backtest of one version on one snapshot: metrics, weekly series, gates, verdict. The `backtest` job inserts it `running` (one per member version for a combined run) and fills metrics, the weekly series, diagnostics and provisional gates within `BACKTEST_UPDATE_COLUMNS`; its `sensitivity_grid` later adds the grid summary, final gates and the verdict | Append and advance |
| `holdout_runs` | A version's one run on the locked holdout, inserted once by a `holdout` backtest job (a second is refused) | Append |
| `kill_stats` | A monthly kill-criteria statistic for a version | Append |
| `events` | The append-only operations log | Append |
| `target_portfolios` | One deployment's target weights for one cycle | Append |
| `orders` | One netted order per symbol per cycle, journalled before submit | Append and advance |
| `order_allocations` | A deployment's signed share of a netted order | Append |
| `fills` | A broker fill or an internal cross | Append |
| `fill_allocations` | A fill split pro rata across deployments | Append |
| `virtual_positions` | A deployment's sub-ledger holding (kept at 0 when closed: no `DELETE`) | Append and advance |
| `position_risk_state` | Per-position stop state | Append and advance |
| `risk_events` | A threshold or breaker that fired, or a proposed re-allocation the owner decides | Append, without the decision columns |
| `alerts` | An incident for the owner, de-duplicated by `incident_key` while unacknowledged | Raise and bump; never the email or acknowledgement columns |
| `deployment_nav_daily` | A deployment's NAV, exposure and risk use at the close | Append and advance |
| `account_nav_daily` | The paper account at the close, and the broker's own figure | Append and advance |

Quant's partial indexes are on `jobs` (`ix_quant_jobs_queue`:
`(priority DESC, created_at) WHERE status = 'queued'`, the claim; and
`uq_quant_jobs_dedupe_active`: `(dedupe_key)` unique `WHERE dedupe_key IS NOT
NULL AND status IN ('queued', 'running')`, which makes a second scheduled
ingest for the same day a no-op), `alerts` (`uq_quant_alerts_open_incident`,
`(incident_key) WHERE acknowledged_at IS NULL`), `orders`
(`uq_quant_orders_broker_order_id`) and `fills`
(`uq_quant_fills_broker_fill_id`), the last two `WHERE ... IS NOT NULL`.

### The `quant_worker` role

The Quant worker connects as `quant_worker`. The matrix is
`server/db/quant_worker_grants.py` (standard library only); revision
`c5d6e7f8a9b0` renders its `GRANT` statements from it inside the same
role-exists `DO` block Hunter uses, so a database without the role migrates
cleanly and grants nothing. A table a later revision creates is listed in
`GRANTED_LATER` (`instruments` → `d6e7f8a9b0c1`): `c5d6e7f8a9b0`'s rendering
leaves it out, because on a fresh database that revision runs before the table
exists, and the later revision grants it with `table_grant_statements`. The role is created by a DBA, as `hunter_worker` is.

- `USAGE` on `quant`; nothing at all on `public` or `hunter` (`DENIED_SCHEMAS`),
  `CREATE` nowhere, no default privileges.
- Read only: `deployment_versions`, `deployment_limits`, `deployment_risk`,
  `global_limits`, `portfolio_risk_limits`, `risk_budgets`,
  `capital_movements` (`OWNER_ONLY`).
- `deployments`: `SELECT`, and `UPDATE` on `status`, `paused_at`, `paused_by`,
  `pause_reason`, `state`, `updated_at` - never `activation_label`,
`activation_backtest_run_id` or `activation_reason`, which are the API's. `controls`: `SELECT`, and `UPDATE` on
  `kill_switch_engaged`, `engaged_at`, `engaged_by`, `engaged_reason`,
  `updated_at` - the release columns and `api_paper_armed` / `api_armed_at` are not
  granted, so the worker can neither release the switch nor arm itself; the
  controls guard trigger also refuses it any change to the two arming columns,
  even if a grant were widened.
- Append-only (`SELECT`, `INSERT`) and append-and-advance (`SELECT`, `INSERT`,
  column `UPDATE`) as the table above says; `jobs`, `risk_events` and `alerts`
  take a column-limited `INSERT` (`jobs` without `requested_by`). No column
  that names an account is writable by the worker on any `quant` table.
- Never `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER`. `FORBIDDEN` is empty,
  but every `quant` table must be in exactly one of the granted and forbidden
  sets, so a new table forces a decision.
- `ADVISORY_LOCK_KEY` (`0x5155414E54574B52`, "QUANTWKR") is the
  `pg_try_advisory_lock` key that keeps it to one worker.

**Five triggers bound the values** (PostgreSQL only; SQLSTATE `42501` on
refusal). Each function is `SECURITY INVOKER`, pins `SET search_path =
pg_catalog, pg_temp` and is owned by the migration role.

| Trigger (on `quant.…`) | Function | Binds | Allows |
| :--- | :--- | :--- | :--- |
| `trg_quant_worker_deployment_guard` on `deployments` (`BEFORE UPDATE`) | `guard_worker_deployment_update` | `quant_worker` only | A status change only to `paused`, only from `shadow` or `paper`, with `paused_by = 'worker'` and `paused_at` set; the pause columns change only in that statement |
| `trg_quant_worker_controls_guard` on `controls` (`BEFORE UPDATE`) | `guard_worker_controls_update` | `quant_worker` only | Engaging the kill switch (false to true, `engaged_by = 'worker'`, `engaged_at` set); never releasing it, never rewriting an engagement, never touching `released_at` / `released_by`, `api_paper_armed` or `api_armed_at` (42501, `a0b1c2d3e4f5`) |
| `trg_quant_worker_alert_guard` on `alerts` (`BEFORE INSERT OR UPDATE`) | `guard_worker_alert_write` | `quant_worker` only | An insert only with `source = 'worker'` and an `incident_key` starting `worker:` (a namespace the API's watcher never uses); an update only of a row whose `source` is `worker`, and never of `source` itself |
| `trg_quant_deployment_version_immutable` on `deployment_versions` (`BEFORE UPDATE`) | `guard_deployment_version_update` | Every role, the API included | Nothing changes `id`, `deployment_id`, `version`, `params`, `tickers`, `universe`, `config_hash` or `universe_provenance` (the last added by `b1c2d3e4f5a7`); `offline_trials` never falls and `hindsight_selected` is never cleared; once set, `preregistration` and `preregistered_at` never change |
| `trg_quant_deployment_version_retained` on `deployment_versions` (`BEFORE DELETE`) | `guard_deployment_version_delete` | Every role, the API included | Deleting a version only while it has no `preregistration` - so deleting a deployment whose cascade would remove a pre-registered version is refused too |

As with Hunter, a later change to the matrix needs a new revision; SQLite has
none of the roles or triggers, so there the rules live only in the worker's
Python. **CI asserts it** in `migration-check`: the job creates
`quant_worker` before `alembic upgrade head`, asserts 28 tables in `quant` and
none sharing a name with a `public` or `hunter` table, and runs
`scripts/check_quant_worker_grants.py`, which reads the privileges back
against the matrix in both directions (every table in `quant`, `public` and
`hunter`; no sequence privilege; no default privileges; no superuser and no
memberships; every trigger present, enabled, `BEFORE ... FOR EACH ROW`, not
`SECURITY DEFINER`, `search_path` pinned, not owned by the role). It then
proves behaviour inside one rolled-back transaction under `SET LOCAL ROLE
quant_worker` - pause and engage succeed; any other status, a release, arming
paper trading (also through a temporary column grant, which the guard
refuses), a write to an owner-only table, an alert acknowledgement, a risk decision, a `DELETE`
and a read of `public` or `hunter` are refused; a pre-registration is
write-once and a version's universe provenance cannot be rewritten, for the admin role too - and races two connections for the advisory
lock, expecting exactly one winner.

---

## Indexes

| Index | Table | Definition | Why |
| :--- | :--- | :--- | :--- |
| `ix_users_email` | `users` | `(email)` unique | Login lookup |
| `ix_user_sessions_user_id` | `user_sessions` | `(user_id)` | `GET /auth/sessions` |
| `ix_user_sessions_started_at` | `user_sessions` | `(started_at)` | The owner dashboard's date window (`/admin/analytics/overview`, and `/locations`, which narrows its anonymous sessions to the window before joining `ip_locations`) |
| `ix_events_session_created` | `user_activity_events` | `(session_id, created_at DESC, event_id DESC)` | Mirrors the list endpoint's `ORDER BY` exactly, so pagination is an index scan rather than a sort over the session's whole event set. Leading with `session_id`, it also serves the FK cascade, the summary and the per-session funnel |
| `ix_events_created_type` | `user_activity_events` | `(created_at, event_type)` | Every `/admin/analytics` date window over events. The window leads because `/overview` and `/funnel` filter on it alone; the type then narrows `/llm` inside the index, and `/overview`'s per-type and per-day counts are index-only |
| `ux_events_session_client_id` | `user_activity_events` | `(session_id, client_event_id)` unique | The target of the ingest endpoints' `ON CONFLICT DO NOTHING`: a batch sent again after its response was lost is a no-op. `NULL` keys never collide |
| `ix_refresh_tokens_user_id` | `refresh_tokens` | `(user_id)` | Bulk revocation |
| `ix_refresh_tokens_token_jti` | `refresh_tokens` | `(token_jti)` unique | Refresh validation |
| `ix_one_time_tokens_jti` | `one_time_tokens` | `(jti)` unique | Redemption lookup |
| `ix_one_time_tokens_user_purpose` | `one_time_tokens` | `(user_id, purpose)` | Per-purpose sweeps, and bulk voiding on password change or logout through its leading column |
| `ix_password_history_user_created` | `password_history` | `(user_id, created_at DESC)` | Fetch and prune the most recent N |
| `ix_user_recovery_codes_user_id` | `user_recovery_codes` | `(user_id)` | Spend, count, replace and delete a user's set |
| `ix_ai_conversations_user_updated` | `ai_conversations` | `(user_id, updated_at DESC)` | The history list ordering |
| `ix_user_sessions_ip_started` | `user_sessions` | `(ip_address, started_at)` | The Visitors tab's all-time first-seen per address (`/admin/analytics/ip-activity`) |
| `ix_audit_events_*` | `audit_events` | `(created_at)`, `(event_type)`, `(actor_user_id)`, `(subject_user_id)` | Sign-in lookups by type and time, and the two FK cascades |
| `ix_contact_messages_created_at` | `contact_messages` | `(created_at)` | The inbox's newest-first list and the 365-day retention sweep |

The `event_id DESC` tiebreak in `ix_events_session_created` is not cosmetic:
bulk inserts share a `created_at`, and without a stable secondary sort the same
row can appear on two pages.

No index repeats the leading column of a composite on the same table: the
composite already serves that column, so a second index only costs writes.
`tests/backend/unit/test_schema_indexes.py` fails if one comes back. There is
no index on `event_data`: nothing filters with `@>` or `?`, and the analytics
queries' `->>` extraction is not something GIN's `jsonb_ops` indexes.

---

## Migrations

Forty-eight revisions, a single linear chain, one head (`d5e6f7a8b9c1`). CI asserts exactly one head,
applies the chain against `postgres:16`, runs `alembic check` for model/schema
drift, and verifies the chain is reversible (`downgrade base` then `upgrade
head`).

| Order | Revision | Description |
| :--- | :--- | :--- |
| 1 | `1e3ed5a4b44b` | Initial: `user_sessions`, `users`, `user_activity_events` (idempotent — skips tables that already exist) |
| 2 | `d03e3984663b` | `refresh_tokens` |
| 3 | `e7f8a9b0c1d2` | `password_history` |
| 4 | `f8a9b0c1d2e3` | Account lockout: `failed_login_attempts`, `locked_until` |
| 5 | `a9b0c1d2e3f4` | `users.deleted_at` (soft delete) |
| 6 | `c2d3e4f5a6b7` | 2FA (`totp_secret`, `is_totp_enabled`) and `user_sessions.user_id` |
| 7 | `g9b0c1d2e3f4` | `ai_conversations` |
| 8 | `h1c2d3e4f5a6` | `event_data` → `JSONB`, plus `ix_events_session_created` and the GIN index |
| 9 | `i2d3e4f5a6b7` | `one_time_tokens` |
| 10 | `j3e4f5a6b7c8` | `users.email_verified_at`, backfilled from `created_at` |
| 11 | `k4f5a6b7c8d9` | Device context on `refresh_tokens`: `ip_address`, `user_agent`, `device_type`, `last_used_at` |
| 12 | `l5a6b7c8d9e0` | The code tally (`totp_failed_attempts`, `totp_locked_until`) and `totp_last_step` |
| 13 | `m6b7c8d9e0f1` | Drops the GIN index and four single-column indexes a composite already led; adds `ix_events_created_type` and `ix_user_sessions_started_at` |
| 14 | `n7c8d9e0f1a2` | Roles: `users.superuser_granted_at`, the `audit_events` table and `ix_user_sessions_ip_started` |
| 15 | `o8d9e0f1a2b3` | `user_activity_events.client_event_id` and `ux_events_session_client_id`, so a replayed ingest batch is stored once |
| 16 | `p9e0f1a2b3c4` | The [`hunter` schema](#the-hunter-schema) and its 17 tables, and `refresh_tokens.step_up_at`. CI also asserts all 17 landed in `hunter` and none shares a name with a `public` table |
| 17 | `q0f1a2b3c4d5` | Hunter's follow-ups, ghost score and leases: `profiles.follow_up_after_days` (`CHECK` 1-60); `applications.follow_up_due_at`, `follow_up_count` and `follow_up_dismissed_at`; `postings.ghost_score` (`CHECK` 0-100) and `ghost_reasons`; `portal_accounts.lease_token` and `lease_expires_at`; the partial indexes `ix_hunter_applications_follow_up_due`, `_scheduled` and `_lease_expiry` and `ix_hunter_portal_accounts_status_check`; and the [`hunter_worker` grants](#the-hunter_worker-role). Every column is nullable or has a server default, so the previous release runs against it unchanged |
| 18 | `r1a2b3c4d5e6` | The four guard triggers that confine `hunter_worker`'s values - `BEFORE UPDATE` on `applications` and `portal_accounts`, `BEFORE INSERT` on `application_events` and `status_suggestions`, each function with a pinned `search_path` (PostgreSQL only) |
| 19 | `s2b3c4d5e6f7` | Tightens the three guard functions with `CREATE OR REPLACE` (the triggers are untouched): no move to `needs_input` once the click is journaled, and a NULL `confidence` / `to_state` / `actor` / `event_type` no longer slips past a refusal; the downgrade restores the earlier bodies (PostgreSQL only) |
| 20 | `t3c4d5e6f7a8` | `users.username` lower-cased and trimmed, then the unique index `ix_users_username` |
| 21 | `u4d5e6f7a8b9` | Hunter Phase 3: the nine [Phase-3 tables](#phase-3-tables) (26 in `hunter`), `applications.resume_experiment_id` with its composite FK and partial index, and the `target` `CHECK`s on `postings` and `applications` rewritten with `successfactors` and `oracle`. No grants - all nine are forbidden to `hunter_worker`. The new column is nullable, so the previous release runs against it; the downgrade maps a Phase-3-only target to `other` before restoring the old `CHECK`s |
| 22 | `v5e6f7a8b9c0` | `portal_accounts.sign_in_started_at` and `sign_in_code_taken_at` (both nullable `TIMESTAMPTZ`): the broker stamps an email-code sign-in attempt's start in `portal_credentials('login')` and its one code in `mail_code`, replacing the worker-writable `last_login_at` bound (R98). No grant - neither column is in the worker's `portal_accounts` UPDATE list |
| 23 | `w6f7a8b9c0d1` | The [`ip_locations`](#ip_locations) table, the Visitors tab's GeoJS location cache. A new table with no FK and no grant, so the previous release runs against it |
| 24 | `x7a8b9c0d1e2` | [`hunter.ai_keys`](#the-hunter-schema) (27 in `hunter`), a user's own Bedrock API keys (ADR-030), with `uq_hunter_ai_keys_user_label` and the partial `uq_hunter_ai_keys_one_active`. No grants - it is in `worker_grants.FORBIDDEN`. A new table only, so the previous release runs against it |
| 25 | `y8b9c0d1e2f3` | Hunter token limits: `profiles.parse_max_tokens` and `tailor_max_tokens` (ADR-031). Both nullable integers, so the previous release runs against it |
| 26 | `z9c0d1e2f3a4` | Hunter daily AI budget minimum floor ($5.00) and custom cap: migrates existing profiles `< 5.00` to `5.00`, replaces `ck_hunter_profiles_ai_budget` (5..100) and updates server default to `5.00` |
| 27 | `a1b2c3d4e5f6` | Hunter profile master toggle for job checking: adds `profiles.job_checking_enabled` (`BOOLEAN`, not null, default `TRUE`) to allow pausing automated alert ingestion and board discovery from Profile |
| 28 | `b2c3d4e5f6a7` | Hunter intake caps and auto-enrich: adds `profiles.jobs_per_day_searches` (1-50, default 10), `jobs_per_day_alerts` (1-50, default 10), `auto_enrich_enabled` (default false), `enrich_batch_size` (1-50, default 20), `enrich_retry_minutes` (15-1440, default 60); `searches.max_new_per_day` (NULL or 1-50); `applications.enrich_attempts` (default 0) and `enrich_next_at` (timestamptz) |
| 29 | `c3d4e5f6a7b8` | `ix_hunter_applications_user_status_changed` on `hunter.applications (user_id, status_changed_at)`, so the Home pipeline queries avoid an in-memory sort |
| 30 | `d4e5f6a7b8c9` | `profiles.preferred_format` (`VARCHAR(10)`, default `pdf`, `CHECK` `pdf`/`docx`) for dual-format resumes |
| 31 | `e5f6a7b8c9d0` | The [`site_theme`](#site_theme) table (ADR-033); `ck_hunter_profiles_apply_mode` and `ck_hunter_searches_apply_mode` recreated to admit `autonomous` (ADR-032); `ck_hunter_profiles_jobs_per_day_alerts` widened to `BETWEEN 0 AND 50`. Expand only, so the previous release runs against it. The downgrade first rewrites the rows the narrower checks would refuse - `autonomous` to `auto_strong` in `profiles.apply_mode` and `searches.apply_mode_override`, and an alert cap of 0 to 1 - then restores the checks and drops `site_theme` |
| 32 | `f6a7b8c9d0e1` | Hunter employer match (ADR-034): [`hunter.user_boards`](#the-hunter-schema) and `hunter.company_lookups` (29 in `hunter`), `boards.origin`, and on `postings` `employer_match_state` (server default `unchecked`, with `ck_hunter_postings_employer_match_state`), `employer_checked_at`, `employer_checks` (default 0), `employer_twin` and the partial `ix_hunter_postings_employer_match`. No grants - both tables are in `worker_grants.FORBIDDEN`; the worker's table-wide `SELECT` on `postings` covers the new columns. Every column nullable or defaulted, so the previous release runs against it |
| 33 | `a7b8c9d0e1f2` | Hunter Workday boards (ADR-034, Phase B): `ck_hunter_boards_ats` admits `workday`; nullable `boards.host` (`VARCHAR(253)`) and `boards.site` (`VARCHAR(100)`); `uq_hunter_boards_ats_region_token` replaced by the partial unique indexes `uq_hunter_boards_ats_region_token_unsited` (`WHERE site IS NULL`) and `uq_hunter_boards_ats_token_site` (`WHERE site IS NOT NULL`). No grants (`boards` stays in `worker_grants.FORBIDDEN`). Both columns nullable, so the previous release runs against it. The downgrade deletes every Workday (or sited) board first - neither the old CHECK nor the old unique key could hold one; their postings keep their rows (`board_id` ON DELETE SET NULL) and their `user_boards` rows cascade |
| 34 | `b8c9d0e1f2a3` | Hunter board directory (ADR-034, Phase C): [`hunter.board_imports`](#the-hunter-schema) (30 in `hunter`), one row per import run, with `ck_hunter_board_imports_source` and no unique key; the partial `ix_hunter_boards_directory` on `boards (last_polled_at) WHERE origin = 'directory' AND disabled_at IS NULL`. `boards.origin` has no `CHECK`, so its new value needs no column change. No grants (`board_imports` is in `worker_grants.FORBIDDEN`). Nothing existing changes shape, so the previous release runs against it; the downgrade drops the index and the table and leaves directory boards in place |
| 35 | `c9d0e1f2a3b4` | Hunter paid keyword search (ADR-034, Phase D): [`hunter.search_api_usage`](#the-hunter-schema) (31 in `hunter`), `(provider, day)` primary key and a `calls` counter, global with no `user_id`. No grants (`search_api_usage` is in `worker_grants.FORBIDDEN`). Nothing existing changes shape, so the previous release runs against it; the downgrade drops the table |
| 36 | `d0e1f2a3b4c5` | Hunter narrative anchors and outreach: nullable JSON `profiles.narrative_anchors` (existing profiles seeded with the owner's four pillars - copies on other profiles are cleared by revision 40) and `applications.outreach_drafts`. Both nullable, so the previous release runs against it; the downgrade drops both columns |
| 37 | `e1f2a3b4c5d6` | The [`site_theme_preset`](#site_theme_preset) table, the admin's saved themes, with `uq_site_theme_preset_name_key`, `ck_site_theme_preset_mode` and `created_by` FK → `users.id` `ON DELETE SET NULL`. Expand only - the previous release never reads it; the downgrade drops the table and the saved themes with it |
| 38 | `f2a3b4c5d6e7` | The [`contact_messages`](#contact_messages) table, the durable contact inbox, with `ix_contact_messages_created_at`. No FK and no grant. Expand only - the previous release never reads it; the downgrade drops the index and the table, and the stored messages with them |
| 39 | `a3b4c5d6e7f8` | The [`user_recovery_codes`](#user_recovery_codes) table, single-use 2FA recovery codes, with `ix_user_recovery_codes_user_id` and `user_id` FK → `users.id` `ON DELETE CASCADE`. No grant. Expand only - the previous release never reads it; the downgrade drops the index and the table, and every stored code set with them |
| 40 | `b4c5d6e7f8a9` | Data only: clears `hunter.profiles.narrative_anchors` on every profile that is not the owner's (ADMIN_EMAIL / OWNER_EMAIL / default, verified) and still holds exactly the pillars `d0e1f2a3b4c5` seeded; anchors a user wrote stay. The column stays nullable, so the previous release runs against it; the downgrade restores nothing |
| 41 | `c5d6e7f8a9b0` | Quant (ADR-035): the [`quant` schema](#the-quant-schema) and its 27 tables, the seeded `controls` row, and on PostgreSQL the five guard and integrity triggers and the [`quant_worker` grants](#the-quant_worker-role) in a role-exists `DO` block. CI also asserts they landed in `quant` (27 then, 28 with `d6e7f8a9b0c1`) and none shares a name with a `public` or `hunter` table. Every table is new, so the previous release runs against it; the downgrade revokes, drops the triggers, the tables and the schema, without `CASCADE` |
| 42 | `d6e7f8a9b0c1` | Quant PR 3 (R80, R82): the [`instruments`](#the-quant-schema) table and the `quant_worker` grant on it (SELECT, INSERT, column UPDATE; rendered from `quant_worker_grants` in the role-exists block); `deployments.activation_label` (with `ck_quant_deployments_activation_label`) and `activation_backtest_run_id` (`fk_quant_deployments_activation_backtest_run_id`, `SET NULL`), outside the worker's grant; `deployment_risk.daily_loss_pct` server default `0.05`, stored negatives flipped. Expand-only. The downgrade revokes, drops what it added, restores `-0.05` and flips positives back |
| 43 | `e8f9a0b1c2d3` | Superuser permissions (ADR-037): five `users.perm_*` booleans (`NOT NULL`, server default `false`); `clear_superuser_grants` writes one `admin_superuser_revoked` audit row per existing grant (actor NULL, `reason: permissions_migration`) and clears it - existing superusers start with nothing; then `ck_users_superuser_permissions` (batch mode under SQLite). No grant for `hunter_worker` or `quant_worker`. The downgrade drops the CHECK and the columns and does **not** restore the cleared grants. The previous release reads safely against this schema, but its grant route fails closed on the CHECK. Post-deploy, run the Hunter `reconcile` CLI once (`docs/OPERATIONS.md`) |
| 44 | `f9a0b1c2d3e4` | Quant: `quant.controls` gains `api_paper_armed` (`BOOLEAN NOT NULL`, server default `false`) and `api_armed_at` (`timestamptz`, nullable), the API's half of the paper-trading gate. No GRANT runs: the worker's table-level `SELECT` covers the new columns and its column-limited `UPDATE` does not. Expand only - the previous release never reads them, and the column reads false (fail closed) until the API on this code starts once. The downgrade drops both |
| 45 | `a0b1c2d3e4f5` | Quant: replaces `quant.guard_worker_controls_update()` with the same body plus one check - `quant_worker` changing `api_paper_armed` or `api_armed_at` raises 42501 ("quant_worker may not write the API's paper-trading arming"), even if a grant were widened. PostgreSQL only; no table, column or grant change. The downgrade restores the previous body |
| 46 | `b1c2d3e4f5a7` | Quant (R137): nullable `quant.deployment_versions.universe_provenance` (JSON, JSONB on PostgreSQL), where a list derived from a preset came from; NULL for every existing version. On PostgreSQL, replaces `quant.guard_deployment_version_update()` with the same body plus one check, so the column cannot change once written (same pinned `search_path`, still `SECURITY INVOKER`). No grant: the worker's table-level `SELECT` covers the column. Expand only. The downgrade restores the previous body, then drops the column |
| 47 | `c4d5e6f7a8b0` | Quant (R138): `ck_quant_jobs_kind` gains `broker_check`, the worker's read-only lookup of Alpaca's tradable and fractionable flags; every kind it accepted before still passes. No column, grant or data change: the worker's `INSERT` and `UPDATE` grants on `quant.jobs` already cover what the job writes. Additive. The downgrade deletes the `broker_check` jobs (the flags they recorded on `instruments` stay), then narrows the constraint back |
| 48 | `d5e6f7a8b9c1` | Quant (R141): nullable `quant.deployments.activation_reason` (`String(500)`), the written reason an activation on a `rejected` run needs; NULL on every existing row. No grant: the worker's table-level `SELECT` covers it and its column-level `UPDATE` does not name it, so the column is the API's, like `activation_label` (`API_ONLY_DEPLOYMENT_COLUMNS` in `scripts/check_quant_worker_grants.py`). Additive. The downgrade drops the column and every recorded reason; the audit events keep their copies |

---

## Working with migrations

```bash
cd server

# Apply everything
PYTHONPATH=.. alembic upgrade head

# Current revision / full history / heads
PYTHONPATH=.. alembic current
PYTHONPATH=.. alembic history
PYTHONPATH=.. alembic heads

# Generate a revision from model changes — always review the output
PYTHONPATH=.. alembic revision --autogenerate -m "add something"

# Fail if models and schema disagree (what CI runs)
PYTHONPATH=.. alembic check

# Step back one revision
PYTHONPATH=.. alembic downgrade -1
```

`env.py` loads `.env` itself, so only `DATABASE_URL` needs to be present — no
Bedrock or JWT configuration required. `PYTHONPATH=..` is required because
`env.py` imports `server.models`.

### Rules

1. **Every model change ships with a migration.** `alembic check` in CI fails
   the build otherwise, before the deploy step.
2. **Keep one head.** CI counts `(head)` markers and fails on anything but one.
3. **Migrations must be reversible.** CI runs `downgrade base` then `upgrade
   head` on every push.
4. **Migrations must be backward-compatible with the previous release.** The
   deploy's rollback restores code but deliberately **never** downgrades the
   database — `alembic downgrade` can drop columns and lose rows. Expand now,
   contract in a later deploy.
5. **Never edit an applied migration.** Add a new one.
6. **Do not drop a model import from `server/models/__init__.py`.** Autogenerate
   only sees imported models, so a "tidied" import makes the next revision
   propose dropping that table.

---

## Dialect variants

The test harness runs on in-memory SQLite, so two columns carry explicit
variants:

```python
event_id  = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
event_data = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
```

SQLite only autoincrements `INTEGER PRIMARY KEY`, so a `BIGINT` column comes
back `NULL` on insert; and SQLite has no `JSONB`. The variants keep PostgreSQL
on the types it should have while the suite stays fast and dependency-free.

The `hunter` schema needs one more: SQLite has no schemas, so the test engine
maps `hunter` onto the main database with
`execution_options(schema_translate_map={"hunter": None})` - DDL and queries
alike. A PostgreSQL test run (`TEST_DATABASE_URL`) keeps the schema and creates
it first. `alembic/env.py` compares the default schema, `hunter` and `quant` and ignores
any other (`include_schemas=True` with `server/db/schemas.py::include_name`).
The `hunter_worker` grants and guard triggers are PostgreSQL-only: revisions
`q0f1a2b3c4d5`, `r1a2b3c4d5e6` and `s2b3c4d5e6f7` skip them on any other dialect.
The `quant` schema is mapped the same way (`schema_translate_map={"hunter":
None, "quant": None}`; `QUANT_SCHEMA` is in `MANAGED_SCHEMAS`), and revision `c5d6e7f8a9b0` skips its
triggers and `quant_worker` grants off PostgreSQL. `JSONType` (JSON, `JSONB` on
PostgreSQL, `none_as_null=True`) lives in `server/db/types.py` for both
schemas; `server/models/hunter/_base.py` re-exports it, and the move changed no
DDL.

Note the asymmetry this creates: the pytest suite builds its schema with
`Base.metadata.create_all`, so **migrations are never executed by any test**.
That gap is exactly what the separate `migration-check` CI job against real
PostgreSQL exists to close.

---

## Retention and lifecycle

Scheduled jobs that touch the data: `account-purger`
(`auth_service.run_account_purger`) and `contact-retention`
(`contact_service.run_contact_retention`), each at start and every 24 hours; and Hunter's
`hunter-retention` (hourly), `hunter-mail-sync` and `hunter-discovery` (each every
five minutes) and, with the worker switched on, `hunter-autopilot` (every 30
seconds). Growth and lifecycle today:

| Data | Lifecycle |
| :--- | :--- |
| `user_activity_events` | Grows without bound; removed only by cascade when its session is deleted |
| `user_sessions` | Retained; marked inactive by `/end`, the heartbeat's absence, logout or revocation |
| `refresh_tokens` | Retained after revocation or expiry; validity is checked on use, not by deletion |
| `one_time_tokens` | Retained after `used_at` is set, as an audit trail |
| `password_history` | Pruned to the most recent 5 per user on every password change |
| `user_recovery_codes` | A spent code keeps its row (`used_at` set) until the set is replaced; the whole set is deleted when 2FA is turned off (or cleared by `scripts/clear_2fa.py`) and replaced wholesale on regeneration; rows cascade with the account's purge |
| `ai_conversations` | Retained until the owner deletes the conversation or the account |
| `audit_events` | Retained; a purged account's rows as subject cascade with it, and its rows as actor keep a `NULL` actor |
| `contact_messages` | Deleted 365 days after `created_at` (`CONTACT_RETENTION_DAYS`, `contact-retention`), whatever the status or archive state; the admin may delete one sooner. Archiving only hides it |
| `ip_locations` | Never refreshed and never expires: a row, including an all-`NULL` one, stays until removed by hand. Nothing cascades into it, so deleting sessions or accounts leaves their addresses' rows behind |
| Soft-deleted users | Reactivated by signing in within 30 days (`ACCOUNT_REACTIVATION_WINDOW`); **purged** after it, with every row that cascades from `users` - refresh and one-time tokens, password history, recovery codes, conversations. Before the purge existed they were kept for good unless the address registered again |
| `hunter.mail_messages` | Only messages that matched an application or portal account are stored at all; `excerpt_redacted` is nulled 30 days after `received_at` (`hunter-retention`) |
| `hunter.mail_codes` | Deleted once consumed or 900 seconds after arrival |
| `hunter.portal_secrets`, `hunter.mail_secrets` | A retired version is deleted 30 days after it was retired |
| `hunter.boards` | Shared by every user and never deleted; one that fails ten polls in a row gets `disabled_at` and is no longer polled |
| Worker leases | An expired lease on `hunter.applications` is settled and one on `hunter.portal_accounts` is cleared by the autopilot's reaper (`leases.reap`) |
| `one_time_tokens` (`hunter_google_oauth`) | An unused OAuth state is deleted once it expires (10 minutes) |
| Hunter, on account deletion or the Hunter permission's removal | Paused at once (`profiles.paused_reason = account_inactive`), nothing left `scheduled`, the Gmail grant revoked at Google and its token deleted; the rows themselves go with the account's purge |

If event volume becomes a problem, partitioning `user_activity_events` by
`created_at` or adding a retention sweep is the natural next step — neither is
implemented today.
