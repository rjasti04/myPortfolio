# API Reference

FastAPI service `rjWebApp API`, version 2.0.0 (`server/main.py`).

- **Production base**: `https://rjasti.com/api`
- **Local base**: `http://localhost:8000`
- **Interactive docs**: `<base>/docs` · **Schema**: `<base>/openapi.json`

Every router is mounted **twice** — at `/api/...` and at `/...` — because
whether the reverse proxy strips the `/api` prefix decides which copy serves
production. The root copy is excluded from the OpenAPI schema, so each endpoint
is documented once while both continue to route.

- [Authentication models](#authentication-models)
- [Rate limits](#rate-limits)
- [Common headers](#common-headers)
- [System endpoints](#system-endpoints)
- [Auth endpoints](#auth-endpoints)
- [Analytics session endpoints](#analytics-session-endpoints)
- [Event endpoints](#event-endpoints)
- [Live activity stream (SSE)](#live-activity-stream-sse)
- [Chat endpoints](#chat-endpoints)
- [Error shapes](#error-shapes)
- [Endpoint / caller matrix](#endpoint--caller-matrix)

---

## Authentication models

The API uses **two independent** credential systems. They do not overlap and
neither substitutes for the other.

### 1. JWT bearer tokens — user accounts

`Authorization: Bearer <access_token>`, HS256, signed with `JWT_SECRET`.

| Token type | `type` claim | Lifetime | Carries `jti` | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| Access | `access` | 30 minutes | no | Authenticates account-scoped calls |
| Refresh | `refresh` | 30 days | yes (in `refresh_tokens`) | Exchanged for a new pair; rotated and revoked on use |
| 2FA pre-auth | `2fa_pre_auth` | 5 minutes | yes (in `one_time_tokens`) | Half-authenticated state between password and TOTP |
| Password reset | `password_reset` | 15 minutes | yes (in `one_time_tokens`) | Emailed reset link |
| Magic link | `magic_link` | 10 minutes | yes (in `one_time_tokens`) | Emailed passwordless sign-in |

Single-use tokens are validated **and** burned against `one_time_tokens`, with a
`purpose` check, so a token minted for one flow cannot be redeemed in another.

### 2. Session capability tokens — anonymous analytics

Activity endpoints track visitors who are not signed in, so they cannot require
a login. `POST /sessions` issues an HMAC-SHA256 capability token over the
session id (`hmac(JWT_SECRET, "analytics-session:{session_id}")`), returned in
the response body **and** set as a cookie:

```
Set-Cookie: rj_session_token_<session_id>=<hex>; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400
```

Present it on every session-scoped call, in this precedence order:

1. `X-Session-Token: <token>` — preferred for `fetch`
2. `rj_session_token_<session_id>` cookie — automatic, and the only option for
   `EventSource`. Named per session because each tab starts its own session and
   a single name let the newest tab overwrite the others' tokens. Creating a
   session keeps the 20 newest and retires the rest, which holds the Cookie
   header well under the web server's 8 KB limit. The bare `rj_session_token`
   issued before per-session names is still read
3. `?session_token=<token>` — **deprecated**, still accepted for clients cached
   from before the cookie existed; nothing issues one any more

A missing or wrong token returns **403 with an identical body whether or not the
session exists**, so the endpoint cannot be used to discover valid session ids.

---

## Rate limits

Sliding windows keyed by client IP (`server/middlewares/rate_limit.py`). The
path is normalised first, so `/api/auth/login` and `/auth/login` share a budget.
Client IP honours `X-Forwarded-For` only when the direct peer is in
`TRUSTED_PROXY_IPS`, which defaults to loopback — with it empty every proxied
request resolves to the proxy and each budget below becomes one shared bucket
for the whole site rather than one per client.

| Budget | Paths | Limit | Configurable |
| :--- | :--- | :--- | :--- |
| Chat | `/chat`, `/chat/`, `/chat/stream`, `/chat/summarize` | `CHAT_RATE_LIMIT_PER_MINUTE` (default **12/min**) | yes |
| Auth | `/auth/login`, `/auth/register`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/2fa/verify`, `/auth/magic-link/request`, `/auth/resend-verification`, `/auth/verify-email`, `/auth/2fa/enable`, `/auth/2fa/disable`, `/auth/change-password`, `/auth/delete-account`, `/auth/account`, `/auth/username`, `/hunter/step-up` | **5/min** | no (hardcoded) |
| Username check | `/auth/username-available` | **20/min** | no (hardcoded) |
| Contact | `/contact`, `/contact/` | `CONTACT_RATE_LIMIT_PER_HOUR` (default **5/hour**) | yes |
| General | everything else | `RATE_LIMIT_PER_MINUTE` (default **1000/min**) | yes |

The general budget is deliberately loose — it covers the analytics session,
event and dashboard routes, which are cheap session-scoped database calls — and
raising it does **not** touch the three above it. Those bound Bedrock spend,
credential guessing and outbound mail respectively.

All limiting is skipped when `TESTING=true`. Additional ceilings:

- Request bodies above `MAX_BODY_BYTES` (default 1 MiB) → **413**
- Concurrent Bedrock streams above `CHAT_MAX_CONCURRENCY` (default 4) → **429**
- Concurrent SSE streams per session above `MAX_STREAMS_PER_SESSION` (default 2) → **429**

---

## Common headers

| Header | Direction | Meaning |
| :--- | :--- | :--- |
| `X-Request-ID` | response | UUID assigned by the outermost middleware; appears in every structured log line for that request |
| `Server-Timing: app;dur=<ms>` | response | Handler wall time only, excluding the middleware above it. Explicitly CORS-exposed |
| `X-Session-Token` | request | Analytics session capability token |
| `X-Session-ID` | request | Optional on `/chat/stream` and `/chat/summarize`; honoured only with that session's token (`X-Session-Token` or the cookie). Attributes LLM telemetry to the session and tags the Bedrock invocation log |
| `Last-Event-ID` | request | Sent automatically by `EventSource` on reconnect; drives SSE replay |
| `X-Hunter-Truncated: true` | response | Only on `GET /hunter/applications/export`, and only when the file was cut at 5,000 rows |

CORS: `settings.origins` (from `CORS_ORIGINS`, plus a localhost dev list when
unset) with `https://rjasti.com` and `https://www.rjasti.com` always appended.
Credentials allowed; all methods and headers allowed; `Server-Timing`,
`X-Request-ID`, `Content-Disposition` and `X-Hunter-Truncated` exposed (the last
two are the Hunter export's filename and its truncation flag).

---

## System endpoints

### `GET /health`

Liveness plus a real database round trip (`SELECT 1`). The deploy gates on this.

**200**
```json
{ "status": "ok", "db": "connected" }
```

**503**
```json
{ "status": "error", "detail": "Database unavailable" }
```

---

### `GET /system/pipeline`

Per-stage health of the activity ingest pipeline, read from in-process counters
— no database round trip, safe to poll. Clients holding an SSE connection get
the same payload pushed on the `pipeline` channel and need not call this.

**Top-level fields**

| Field | Values |
| :--- | :--- |
| `mode` | `kafka` (a broker is attached) · `simulator` (mock generator running) · `simulated` (no broker; figures modelled — default) · `bypass` (no broker, modelling disabled) |
| `fanout` | `postgres` when cross-instance `LISTEN/NOTIFY` relay is active, else `local` |
| `generated_at` | ISO-8601 UTC |
| `stages` | `ingress`, `kafka`, `fastapi`, `postgres` |

**Stage fields**

| Stage | Fields |
| :--- | :--- |
| `ingress` | `health`, `events`, `last_event_at`, `flush_reasons` |
| `kafka` | `health`, `mode`, `simulated`, `messages`, `lag`, `topic`; in `simulated` mode also `throughput`, `consumer_group`, `partitions[]` |
| `fastapi` | `health`, `listeners`, `queued_frames`, `dropped_frames` |
| `postgres` | `health`, `rows_written`, `buffer_depth`, `flushes`, `flush_failures`, `last_flush_ms`, `last_error`, `dropped_overflow`, `dropped_rejected` |

In `simulated` mode the numbers are **derived from real throughput**, not
invented: `messages` is the true count of events processed, partition offsets
sum to it, `throughput` is the observed rolling-minute rate, and `lag` rises
with arrivals then drains geometrically against wall time (so poll rate does not
move it). The stage always carries a `simulated` boolean so a consumer can tell
modelled figures from broker-reported ones.

---

`GET /models` has been removed. It was anonymous, nothing called it, and it
drove Bedrock's `ListFoundationModels` at the general budget, which spent the
account's control-plane quota and published its model inventory. It now 404s.

---

## Auth endpoints

All under `/auth`. Bodies are JSON. `🔒` marks endpoints requiring a bearer
access token.

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| POST | `/auth/register` | — | Create an account |
| POST | `/auth/login` | — | Password sign-in; may return a 2FA challenge |
| GET | `/auth/username-available` | — | Check if a username is available |
| PATCH | `/auth/username` | 🔒 | Change the current account's username |
| POST | `/auth/refresh` | refresh token in body | Rotate the token pair |
| GET | `/auth/me` | 🔒 | Current user, with its resolved `role` (`admin`, `superuser` or `user`) |
| POST | `/auth/logout` | refresh token in body (🔒 fallback) | End this device's session |
| POST | `/auth/2fa/setup` | 🔒 | Generate a TOTP secret + QR code |
| POST | `/auth/2fa/enable` | 🔒 | Confirm a code and enable TOTP (password **and** code required) |
| POST | `/auth/2fa/disable` | 🔒 | Disable TOTP (password **and** code required) |
| POST | `/auth/2fa/verify` | pre-auth token in body | Complete a 2FA sign-in |
| POST | `/auth/magic-link/request` | — | Email a passwordless sign-in link |
| POST | `/auth/magic-link/verify` | token in body | Redeem a magic link; also confirms the address |
| POST | `/auth/change-password` | 🔒 | Change password |
| POST | `/auth/forgot-password` | — | Email a reset link |
| POST | `/auth/reset-password` | token in body | Complete a reset |
| DELETE | `/auth/account` | 🔒 | Soft-delete the account |
| POST | `/auth/delete-account` | 🔒 | Same handler; the path the frontend uses |
| GET | `/auth/sessions` | 🔒 | List the caller's active sessions |
| POST | `/auth/sessions/revoke-others` | 🔒 | End every session except the named one |
| DELETE | `/auth/sessions/{session_id}` | 🔒 | End one named session |

### `POST /auth/register` → 202 `RegisterResponse`

```json
{ "email": "you@example.com", "password": "at least 8 chars", "username": "optional, 3-50" }
```
```json
{ "message": "Check your inbox to finish setting up your account." }
```

The **same 202 and the same body whether or not the address already has an
account**, at the cost of one bcrypt hash either way. A new address is mailed a
verification link; one that already has an account (or was soft-deleted within
30 days) is mailed a "you already have an account" note instead, with no token.
It used to answer **400** `"Email already registered"` and return the created
`UserResponse`, which told anyone which addresses have accounts. Email is
normalised to lowercase. An account soft-deleted more than 30 days ago is purged
and the address freed.

Registering does **not** sign the caller in, and returns no tokens. The account
is created with `email_verified_at` NULL, and `POST /auth/login` answers **403**
until the mailed link is redeemed — so a client must not chase a 202 here with a
login. `auth.js` did, and painted the resulting 403 as a registration failure.

> Registration does **not** run the Have I Been Pwned check. That check applies
> to `/auth/change-password` and `/auth/reset-password`.

### `POST /auth/login` → 200 `TokenResponseOr2FA`

> Returns **403** when the address has not been confirmed — which redeeming a
> magic link or completing a password reset also clears, since both prove
> control of the same inbox. The check sits
> *after* the password comparison deliberately: answering 403 to a wrong
> password would make the status code an account-enumeration oracle, whereas
> here it reveals nothing a successful login would not have. Accounts created
> before verification shipped are backfilled as verified by migration
> `j3e4f5a6b7c8`.

```json
{ "identifier": "you@example.com or username", "password": "…" }
```
*(Accepts either `identifier` or legacy `email`).*

### `GET /auth/username-available` → 200 `UsernameAvailabilityResponse`

Anonymous query to check username availability:
`GET /auth/username-available?u=myhandle`

```json
{ "available": true, "reason": null }
```

When unavailable:
```json
{ "available": false, "reason": "Username is already taken" }
```
*(Unverified accounts created > 7 days ago yield `available: true` per the anti-squatting takeover policy).*

### `PATCH /auth/username` 🔒 → 200 `UserResponse`

Updates the authenticated user's handle.
```json
{ "username": "new_handle" }
```
Returns 409 if the username is taken by a verified user or a fresh unverified account (<= 7 days).


Without 2FA:
```json
{ "requires_2fa": false, "access_token": "…", "refresh_token": "…", "token_type": "bearer" }
```
With 2FA:
```json
{ "requires_2fa": true, "pre_auth_token": "…" }
```

- **401** `"Incorrect email or password. After 5 failed attempts, password
  sign-in pauses for 15 minutes; a sign-in link from your email still works."`
  — for a wrong password, an unknown address, an account soft-deleted past its
  window, **and a locked account** (5 wrong passwords → 15-minute lock). All of
  them spend two bcrypt verifications, so neither the body nor the response
  time says which. A locked account used to answer 400 "Account is temporarily
  locked", which only real accounts can say.
- **400** — inactive user, after a correct password.
- Every attempt is counted on the password tally *before* the password is
  checked, so parallel guesses cannot all be checked
  ([`SECURITY.md`](SECURITY.md#account-lockout)).
- A legacy password hash (bcrypt over the raw password) is transparently
  upgraded to the current scheme on a successful login.
- A correct password clears the password tally even when 2FA is pending. The
  **code** tally is separate, and only a correct code at `/auth/2fa/verify`
  clears it, so failed second factors still accumulate.

### `POST /auth/refresh` → 200 `Token`

`{"refresh_token": "…"}`. Rotates: the presented `jti` is revoked and a new pair
issued. **401** if revoked, expired, unknown, or the user is inactive. Because
rotation is destructive, clients must serialise concurrent refreshes —
`js/auth.js` does this with a single-flight guard inside a tab and a Web Lock
(`rj-auth-refresh`) across tabs, which share the stored pair. A tab that finds
the pair already rotated when it gets the lock retries with the new access
token rather than spending the refresh token again.

### `POST /auth/logout` → 200

`{"refresh_token": "…"}`, optional. Ends **this device's** session: the one
`refresh_tokens` row the token names, scoped to its own `sub`. The refresh token
is the credential here, as on `/auth/refresh`, so an expired access token does
not stop a sign-out — requiring one did, and left the 30-day refresh token live
behind a UI that said "Signed out." Its signature and `type` are checked; its
expiry is not, since revoking a dead token is harmless.

With no body, a valid bearer is used instead: its `sid` claim names the session,
and a token minted before that claim ends every session, as this route always
used to. **401** when neither names a session (no body and no valid bearer, or a
body whose token fails verification). The 200 body is the same whether or not a
row matched. Other devices, and pending reset and magic links, are left alone;
"sign out everywhere" is `/auth/sessions/revoke-others` followed by this.

### `POST /auth/2fa/setup` → 200 `Setup2FAResponse`

`{"secret": "BASE32", "qr_code": "data:image/png;base64,…"}`.
**400** if 2FA is already enabled — re-enrolling would overwrite the secret the
authenticator already holds and lock the account behind a factor nobody can
produce. Disable first. Deliberately *not* on the strict auth budget: it guesses
nothing, and that budget is shared across every path on it, so spending it here
would starve the `/2fa/enable` call moments later.

### `POST /auth/2fa/enable` → 200

`{"current_password": "…", "code": "123456"}`. Confirms the secret handed out by
`/2fa/setup` and turns the second factor on. **Both** credentials are required:
without the password an access token alone could bind an attacker's
authenticator to an account that had none, locking the owner out rather than
merely reading their data. **400** on a wrong password, on a wrong code, or when
no setup was initiated. A wrong password counts on the password tally and a
wrong code on the code tally, each 5 → 15-minute lock, and a locked tally
answers 400 with "locked" in the detail. The code that enables 2FA is spent: it
cannot sign in within its 30-second step. On success every *other* session is
revoked and the account owner is emailed. On the strict 5/min auth budget.

### `POST /auth/2fa/disable` → 200

`{"current_password": "…", "code": "123456"}`. Clears `totp_secret` and
`is_totp_enabled`, so the authenticator entry stops working and `/2fa/setup`
becomes available again — this is the only supported way to move to a new
authenticator. Same credential rules, lockout behaviour, session revocation,
notification and rate budget as `/2fa/enable`. **400** with "2FA is not enabled"
when it is already off; that state error does *not* count toward the lockout,
since it refuses every caller equally.

### `POST /auth/2fa/verify` → 200 `TokenResponseOr2FA`

`{"pre_auth_token": "…", "code": "123456"}`. The pre-auth `jti` is burned on
use — **before** the code is checked, so a failed attempt spends the token and
the client must start the sign-in over rather than retry on the same challenge.
Failed codes count on the **code** tally only; 5 → 15-minute lock, answered
with **400** `"Two-factor verification is temporarily locked…"`. A password
lock does not apply here, so the emailed sign-in link still reaches a 2FA
account while someone is guessing at its password. A code is single-use within
its step: a replay is **400** `"Invalid 2FA code"` and counts as a wrong code.
**400** — `"This sign-in attempt has expired. Please log in again."` on replay
of the pre-auth token.

### `POST /auth/verify-email` → 200

Confirms the address a registration was made with. Takes no credential: the
token in the mailed link **is** the credential — single-use through
`one_time_tokens` and purpose-checked (`email_verify`), so a reset or
magic-link token cannot be spent here. Valid for 24 hours.

```json
{ "token": "<jwt from the emailed link>" }
```

A second visit to an already-confirmed address returns **200**, not an error:
mail clients prefetch links and people click twice, and the address is
confirmed either way. An invalid, expired or wrong-purpose token is **400**.

### `POST /auth/resend-verification` → 200

Issues a fresh link. Answers **identically** for an unknown address, an
already-verified one and a genuine resend — the same generic response
`POST /auth/forgot-password` gives, for the same reason: the endpoint takes no
credential, so distinguishing the cases would let anyone enumerate addresses.

### `POST /auth/magic-link/request` · `POST /auth/forgot-password` → 200

Both answer with a generic message regardless of whether the address exists or
is active, so neither can be used to enumerate accounts. Email delivery is a
background task and its failure is never surfaced to the caller.

### `POST /auth/reset-password` → 200

`{"token": "…", "new_password": "…"}`. In order: verify and burn the one-time
token → HIBP breach check → reuse check against the current hash plus the last
5 in `password_history` → archive the old hash → set the new one → clear lockout
→ **confirm the address if it was still unverified** → revoke all refresh
tokens, end sessions and void pending one-time tokens → email a security
notification.

The confirmation step is there because the link was mailed to that address and
has just been redeemed, which is the same proof clicking the verification link
gives. Without it a reset could report success and still leave the caller unable
to log in, which reads as the new password not having taken.

### `POST /auth/change-password` → 200

`{"current_password": "…", "new_password": "…"}`. Same pipeline as above, with
the current password verified first instead of a token. **400**
`"Incorrect current password"` when it does not match. The check counts on the
password tally exactly as login does - five misses lock it and a locked tally
answers **400** "Account is temporarily locked…" - and the route is on the
strict 5/min auth budget. Neither was true before, so a stolen access token
could guess at the password about a thousand times a minute.

A wrong current password is a **400** on all four routes that re-check one
(this, delete-account and 2FA enable/disable), never a 401. `authenticatedFetch`
reads every 401 as an expired bearer, rotates the refresh token and re-sends the
same body, so a 401 here spent a rotation per typo and, on the 2FA routes,
counted each typo twice toward the lockout. 403 would be worse: the client
treats it as a refused credential and signs the visitor out.

### `DELETE /auth/account` · `POST /auth/delete-account` → 200

`{"current_password": "…", "confirmation_phrase": "DELETE"}` (case-insensitive,
trimmed). Soft delete: `deleted_at` set, `is_active` cleared, all tokens
revoked. Signing in within 30 days automatically reactivates the account; after
that the account and everything attached to it is purged by a daily job.
**400** on a wrong current password or confirmation phrase. The password check
is held to the password tally and the strict auth budget, as change-password is.

### `GET /auth/sessions` → 200 `[UserSessionResponse]`

The caller's live sessions — one per unrevoked, unexpired `refresh_tokens` row,
newest first. `session_id` is the row id, not the `jti`, which is a credential.
`is_current` marks the session the request was made from, resolved from the
`sid` claim in the caller's access token.

These read `refresh_tokens`, not `user_sessions`. The latter is written only by
the anonymous `POST /sessions` and never carries a `user_id`, so the list was
permanently empty and revoking from it ended nothing — one `refresh_tokens` row
*is* one live login, so revoking one signs that device out as soon as its access
token expires (≤30 min).

### `POST /auth/sessions/revoke-others` → 200

No body. Ends every session but the caller's own, identified by the `sid` claim
in their access token — it used to be an optional `current_session_id` body
parameter the client had no way to fill in, so the call signed the caller out
too. An access token minted before that claim shipped resolves to no session and
ends everything, which stays the safe reading. Declared before
`DELETE /auth/sessions/{session_id}` so the literal path segment is not captured
as a UUID.

### `DELETE /auth/sessions/{session_id}` → 200

Revokes one of the caller's sessions. **404** when the id is unknown, already
revoked, or belongs to another account — it used to report success for all
three.

---

## Analytics session endpoints

### `POST /sessions` → 201

```json
{ "user_agent": "Mozilla/5.0…", "device_type": "desktop" }
```
`device_type` ∈ `desktop` · `mobile` · `tablet` · `unknown` (optional).
`user_agent` is capped at 2048 characters by the schema and truncated to 512
before storage.

```json
{ "session_id": "550e8400-…", "session_token": "9f2c…e41a", "started_at": "2026-01-15T10:30:00Z" }
```

Also sets the `rj_session_token_<session_id>` cookie. Client IP is resolved server-side
(`X-Forwarded-For` honoured only from a trusted proxy) — it is never accepted
from the body. **The token is issued exactly once, here.** Store it with the id.

### `PATCH /sessions/{session_id}/heartbeat` → 200

Requires the session token. Bumps `last_active_at`, re-marks the session active
and clears `ended_at`/`end_reason`. Call roughly every 60s.
`{"status": "ok", "last_active_at": "…"}`. **404** if the session does not exist.
Also sets the `rj_session_token_<session_id>` cookie again, same token and
attributes with a fresh `Max-Age`: a tab that stays open past a day keeps its
session, and without this its `EventSource` - cookie only - was refused once
the cookie expired. A cookie the browser no longer sends is set again only
while it holds fewer than 20 session cookies, so renewal never undoes the cap
that session creation enforces.

### `PATCH /sessions/{session_id}/end` → 200

Requires the session token. Body: `{"end_reason": "tab_closed_or_hidden"}` —
one of `logout`, `timeout`, `closed`, `tab_closed_or_hidden`, `unknown`.
`{"status": "ended", "ended_at": "…"}`.

### `GET /sessions/{session_id}` → 200

Requires the session token. Returns `session_id`, `started_at`, `ended_at`,
`is_active`, `device_type`, `user_agent`, `last_active_at`, `end_reason`.

---

## Event endpoints

### Event vocabulary

Declared in `server/schemas/event.py` as `EVENT_TYPES`:

| Type | Emitted by |
| :--- | :--- |
| `page_view` | `analytics.js` on session start, reload and `hashchange` |
| `click` | delegated handler on `a`, `button`, `[data-track]` |
| `scroll_depth` | 25 / 50 / 75 / 90 / 100 % thresholds, once each |
| `terminal_command` | `js/terminal/index.js` |
| `theme_change` | `js/theme.js` |
| `copy_email` | `js/form.js` |
| `copy_phone` | `js/form.js`, the Contact card's phone copy button |
| `contact_submission` | `js/form.js` |
| `contact_prompt` | `js/form.js` when a prompt chip is used |
| `ai_llm_telemetry` | written **server-side** by `chat_routes` after a stream completes |
| `client_error` | `js/error-handler.js` — uncaught errors and unhandled rejections |

`event_data` must serialise to ≤ 4096 bytes; `page_path` ≤ 256 characters.

### `POST /events` → 201

Requires the session token for `payload.session_id`.

```json
{ "session_id": "…", "event_type": "click", "page_path": "/#about",
  "event_data": { "element_id": "cta" } }
```
→ `{"event_id": 10432, "created_at": "…"}`. Broadcasts to live SSE listeners.
**404** if the session row does not exist. **422** for an undeclared
`event_type` — this endpoint types it as a strict `Literal`. An optional
`client_event_id` (UUID) makes a retry safe: sent again for the same session,
it stores nothing and answers with the original row's `event_id`.

### `POST /events/bulk` → 201 `BulkEventResult`

```json
{ "events": [ … 1-500 items … ], "client_ts": 1756570000123, "flush_reason": "timer" }
```

- `client_ts` — client clock at flush time. **Diagnostic only**, never trusted
  for ordering.
- `flush_reason` ∈ `threshold` · `timer` · `unload` · `hidden` · `manual`.
  Tallied per reason and reported by `GET /system/pipeline`; a high `unload`
  share means the timed flush is not keeping up and data is riding the
  unreliable path.
- `client_event_id` (per item, optional UUID) — set by `analytics.js` when it
  queues the event and kept across retries. The insert skips an event whose key
  the session already stored, so a batch re-sent after its response was lost (a
  proxy 502, a dropped connection after the commit) is a no-op: the replayed
  events are neither written nor broadcast again, and `inserted` still counts
  them, because they are saved. Keyless events are stored every time.

```json
{ "inserted": 9, "rejected": [ { "index": 4, "event_type": "wat", "reason": "unknown event_type" } ] }
```

**Partial acceptance is deliberate.** `BulkEventItem` types `event_type` as a
plain string so an unrecognised value costs *that one event* rather than
returning 422 for the whole request — a client running ahead of a server deploy
would otherwise lose every valid event flushed alongside it, and `analytics.js`
only re-queues on 5xx/429.

Everything structural stays strict: **400** for an empty list or more than 500
items, **403** if any row names a session the caller does not hold the token for
(one batch, one session — an authorisation boundary, not schema drift),
**422** for structurally invalid rows or an insert a constraint refused (an
unknown `session_id`), and **503** when the database is unreachable or drops
the connection. That split is what decides whether the client keeps the batch:
every insert failure used to be a 422, so a transient database blip
permanently lost everything `analytics.js` had buffered. Once the rows are
committed, a failure in the live broadcast or the flush metric no longer
changes the answer: a 5xx would have the client re-send rows already saved.

### `GET /sessions/{session_id}/events` → 200

Requires the session token.

| Query | Default | Range |
| :--- | :--- | :--- |
| `limit` | 100 | 1–500 |
| `offset` | 0 | 0–1,000,000 |
| `event_type` | — | must be a declared type, else **422** |

Ordered by `created_at DESC, event_id DESC` — the tiebreak matters because bulk
inserts share a `created_at`, and without it the same row can appear on two
pages. The composite index `ix_events_session_created` mirrors this ordering
exactly, so pagination is an index scan.

Returns an array of `{event_id, event_type, page_path, event_data, created_at}`.

### `GET /sessions/{session_id}/events/summary` → 200 `SessionEventSummary`

Requires the session token. Two indexed round trips: one `GROUP BY` for
per-type counts, one scalar row for the session-wide span.

```json
{ "session_id": "…", "total_events": 128, "distinct_paths": 6,
  "first_event_at": "…", "last_event_at": "…",
  "by_type": [ { "event_type": "page_view", "count": 12, "last_at": "…" } ] }
```

Every declared type is **zero-filled** so the client tile grid does not reflow
as counts land; legacy or since-removed types already in the table are appended
after the known ones.

### `GET /sessions/{session_id}/events/funnel` → 200

Requires the session token. `limit` (1–25, default 8) caps the returned paths.

Computed in a single window-function pass (`LEAD` over `created_at, event_id`),
which is what makes the transition edges computable without pulling the whole
event set into the application. Steps, transitions and the total are three
branches of **one statement** over that pass, so it runs once per request.

```json
{ "session_id": "…", "total_hits": 91,
  "steps": [ { "path": "/#about", "hits": 40, "first_at": "…", "last_at": "…", "share": 0.4396 } ],
  "transitions": [ { "from": "/#about", "to": "/#ai", "weight": 7 } ] }
```

---

## Live activity stream (SSE)

### `GET /sessions/{session_id}/stream`

`text/event-stream`. Requires the session token — cookie for `EventSource`, or
the header/deprecated query parameter. Three named channels share one
connection:

| Channel | Payload |
| :--- | :--- |
| `hello` | Bootstrap: `server_time`, `resumed_from`, `pipeline` snapshot |
| `activity` | One event in compact form, carrying an `id:` for resume |
| `pipeline` | Per-stage health snapshot, every 2s |

The compact activity frame drops `session_id` (implicit in the stream) and sends
epoch millis rather than an ISO string:

```
id: 10432
event: activity
data: {"i":10432,"t":1756570000123,"e":"click","p":"/#activity","d":{"element_id":"cta"}}
```

Field map: `i` = `event_id`, `t` = epoch ms, `e` = `event_type`,
`p` = `page_path`, `d` = `event_data`.

- **Reconnect** — `retry: 3000` is advertised on connect. The browser sends
  `Last-Event-ID` automatically and the server replays the gap from a
  per-session ring buffer (`SSE_REPLAY_BUFFER` entries, retained for
  `SSE_REPLAY_TTL` seconds after disconnect).
- **Keep-alive** — a `: keep-alive` comment after `SSE_KEEPALIVE_SECONDS` (15s)
  of genuine silence.
- **Backpressure** — each listener queue is bounded by `SSE_QUEUE_MAXSIZE`; at
  the cap the **oldest** frame is dropped and `frames_dropped` increments.
- **429** — the session already holds `MAX_STREAMS_PER_SESSION` open streams.
  429 rather than 403: the caller is authorised, just over its allowance, and
  `EventSource` will retry on its own backoff.

> Historical note: an unnamed `data:` frame carrying the verbose shape was once
> emitted alongside each `activity` frame for clients using
> `EventSource.onmessage`. It has been removed — the only client subscribes to
> the named channels.

---

## Chat endpoints

### `POST /chat` · `POST /chat/` · `POST /chat/stream`

Three paths, one handler. Streams a Bedrock completion as SSE. Authentication is
**optional**; a bearer token lifts the free-message cap and enables transcript
persistence.

**Request** (`ChatStreamRequest`)

```json
{ "messages": [ { "role": "user", "content": "…" } ],
  "conversation_id": "optional-uuid-string",
  "stream": true }
```

| Constraint | Value | Source |
| :--- | :--- | :--- |
| Messages per request | 1–60 | `MAX_MESSAGES` |
| Characters per message | ≤ 8,000 | `MAX_MESSAGE_CHARS` |
| Total characters | ≤ 24,000 | `MAX_TOTAL_CONTENT_CHARS` |
| `role` | `user` or `assistant` only | `Literal` |
| Anonymous user-role messages | ≤ `CHAT_FREE_MESSAGE_LIMIT` (6) | server-enforced |
| Concurrent streams | ≤ `CHAT_MAX_CONCURRENCY` (4) | semaphore |

`system_prompt` is **not accepted**. It was once passed straight through,
unauthenticated and unbounded, which both replaced the portfolio persona and
billed arbitrary input tokens. The server owns the persona
(`bedrock_service.DEFAULT_SYSTEM_PROMPT`).

`model_id` is **ignored** for the same reason (ADR-023). Any allowlisted model
could once be named, and the allowlist always carried a Sonnet-class id, so an
anonymous caller could upgrade every request. Every turn now runs on
`DEFAULT_MODEL_ID`. The field is dropped rather than refused, so an old client
that still sends it gets an answer, not a 422.

Roles are normalised before dispatch (`ensure_alternating_roles`): empty
messages dropped, consecutive same-role turns merged with a blank line, and a
synthetic `[conversation context]` user turn prepended if the conversation
starts with an assistant message.

**Response** — `text/event-stream` with `Cache-Control: no-cache`,
`X-Accel-Buffering: no`:

```
data: {"text": "Hello"}
data: {"text": " there"}
data: {"type":"metrics","metrics":{"model_id":"…","input_tokens":812,"output_tokens":140,
       "cache_read_tokens":768,"cache_creation_tokens":0,"cache_hit":true,"latency_ms":1834.2}}
```
An in-band error frame carries a Bedrock failure; the HTTP status is still 200
because the stream has already begun. The text is fixed:

```
data: {"error": "The assistant is unavailable right now.", "request_id": "<uuid>"}
```

The raw exception is logged against `request_id`, which matches the response's
`X-Request-ID`. It used to be forwarded verbatim, and botocore's messages carry
the AWS account id and role ARN.

**Errors** — **400** a blank conversation or a malformed `conversation_id`,
**401** anonymous free-message limit reached (`WWW-Authenticate: Bearer`), **422**
schema violation, **429** over the chat rate budget or all concurrency slots
busy.

**Side effects**
- If `X-Session-ID` names a session and the caller holds its token, an
  `ai_llm_telemetry` activity event records the metrics.
- If the caller is signed in and produced text, the transcript is zlib-compressed
  and upserted into `ai_conversations`.

**Model routing** — models whose id starts with `anthropic.`, `us.anthropic.` or
`eu.anthropic.` use `invoke_model_with_response_stream` (the API that supports
ephemeral prompt caching for the system prompt); everything else uses
`converse_stream`. `max_tokens` 2048, `temperature` 0.7. A verified session id
goes to Bedrock as `requestMetadata: {"session_id": …}`, which only labels the
call in the account's model invocation logs.

### `POST /chat/summarize` → 200

Same request schema. Takes a concurrency slot exactly like the streaming route,
and applies the same anonymous free-message cap first (**401** past
`CHAT_FREE_MESSAGE_LIMIT` user turns, before a slot is taken) - it used to skip
it, so the two routes enforced different contracts for one anonymous caller.

```json
{ "summary": "…" }
```
Falls back to `"Summary of preceding conversation."` if the model returns
nothing. `chat.js` calls this once its own token estimate crosses
`SUMMARIZE_TOKEN_THRESHOLD` (~6000).

### `GET /chat/history` 🔒 → 200

`limit` (1–100, default 50). Summaries only — the compressed payload is never
sent:

```json
{ "conversations": [ { "id": "…", "title": "…", "model_id": "…",
                       "message_count": 12, "created_at": "…", "updated_at": "…" } ] }
```

### `GET /chat/history/{conversation_id}` 🔒 → 200

Full transcript, decompressed. **404** if it does not exist *or* belongs to
another user — ownership is part of the `WHERE` clause, so the two are
indistinguishable.

### `DELETE /chat/history/{conversation_id}` 🔒 → 200

`{"detail": "Conversation deleted successfully"}`. **404** as above.

### `DELETE /chat/history` 🔒 → 200

`{"deleted": 7}` — every conversation the caller owns, in one statement.
Idempotent: an already-empty account returns `{"deleted": 0}` rather than a
404. Backs the rail's **Delete all**, which used to clear only `localStorage`
and left the server copies for the next `syncServerHistory()` to list straight
back. A client-side loop cannot replace it — `GET /chat/history` is capped at
100 rows and the rail truncates at `MAX_SESSIONS`, so older conversations are
not reachable from the browser to delete one by one.

---

## Owner analytics 🔒

Aggregate reads across **every** visitor session are gated by
`require_superuser` (`server/auth/dependencies.py`): the configured admin and
accounts with an admin-granted superuser flag may read the aggregates. An
explicitly empty `ADMIN_EMAIL` denies both roles; unset, it defaults to
`inboxtorj@gmail.com` (`docs/CONFIGURATION.md`). Raw IP analytics takes the same
gate; account management remains configured-admin-only through `require_admin`.
`tests/backend/integration/test_admin_management.py` generates its auth matrix
from every `/admin` route in the OpenAPI schema, so a new route without a gate
fails CI.

Every route takes `days` (1–365, default 30) or an explicit custom range via
`start_date` and `end_date` (ISO `YYYY-MM-DD`). Supplying custom dates requires
both parameters, enforces `start_date <= end_date`, disallows future dates, and
caps the span at 365 days (`MAX_WINDOW_DAYS = 365`). The ceiling is deliberate:
these are aggregates over a table that never shrinks: `ix_events_created_type` and
`ix_user_sessions_started_at` let each one skip what falls before the window,
but a year-long window is still a year-long scan, and an unbounded range is the
query that eventually times out.

| Route | Returns |
| :--- | :--- |
| `GET /admin/analytics/overview` | Session and distinct-IP counts, device split, event mix, a daily event series |
| `GET /admin/analytics/funnel` | Cross-session path funnel and transition edges (`limit` 1–25, default 10) |
| `GET /admin/analytics/commands` | `terminal_command` counts by name, with recognised vs. mistyped (`limit` 1–100, default 25) |
| `GET /admin/analytics/llm` | Bedrock tokens, cache-hit rate, mean latency, and a per-model breakdown |
| `GET /admin/analytics/ip-activity` | One row per IP address that opened an anonymous session in the window: `first_seen_at` (all time), `last_seen_at`, `is_new`, `sessions`, `live`, `devices`, `events`, `share`, `sign_ins` (in the window), `last_sign_in_at`, `is_loopback`. Optional `q` (an IP prefix, `[0-9A-Fa-f:.]`, ≤ 64), `sort` (`last_seen` default, `first_seen`, `sessions`, `events`), `offset` 0–1,000,000, `limit` 1–100 (default 25) |

The four aggregates - overview, funnel, commands and llm - are also served at
`GET /analytics/app/{overview,funnel,commands,llm}` **without authentication**
(no login required) for the SPA's Activity → App activity tab. Each is the same
handler registered on both routers with a different gate, so the parameters and
payload are identical and cannot drift. They sit outside `/admin` on purpose:
the generated `/admin` matrix keeps every staff route staff-only. `ip-activity`
has no such twin. Being public, the twins answer from an in-process cache: each
report is computed at most once a minute per window and `limit` (at most 64
answers held), so their figures can be up to 60 s old; errors are never cached.
The `/admin` routes are not cached.

The IP endpoint counts only anonymous sessions (`user_sessions.user_id IS
NULL`, ADR-015) started in the window, the same definition as the overview's
`distinct_ips`, so `total_ips` agrees with it. `first_seen_at` is the earliest
session ever recorded from the address, so a returning address never reads as
new; `ix_user_sessions_ip_started` serves it. Sign-ins come from
`audit_events` (`event_type = 'sign_in'`) and count only from the day that
table shipped; a sign-in is never tied to a session. The share's denominator
is every qualifying event in the window, not just the returned page and not
narrowed by `q`. `is_loopback` marks rows recorded before the trusted-proxy fix,
which carry the proxy's address. No user agent or account identity is
returned.

`distinct_ips` is a **floor on people, not a count of them**: an office NATs to
one address and a phone roams across several.

The funnel's `LEAD` is partitioned by `session_id`. Without the partition the
last event of one session pairs with the first of the next, inventing a
transition nobody made; the per-session version in `event_controller` needs no
partition because its `WHERE` already guarantees one session. Both are one
statement: the window-function pass is a CTE that the steps, transitions and
total branches all read.

`GET /admin/analytics/llm` is the first reader `ai_llm_telemetry` has ever had.
`chat_routes` has written those rows after every completed stream since the
telemetry landed, and the chat UI reports per-conversation totals from its own
metrics frames, so the monthly figure existed only in the table.

## Admin user management 🔒

These routes require the configured admin, not a delegated superuser:

| Route | Returns or changes |
| :--- | :--- |
| `GET /admin/users` | Allowlisted fields: identity, `role`, a derived `status` (`deleted` > `inactive` > `unverified` > `locked` > `active`), `is_totp_enabled`, `locked_until` (the later lock, only while in force), `live_sessions` (unrevoked, unexpired refresh tokens) and `superuser_granted_at`. Optional `search` (case-insensitive over email and username; `%` and `_` are literal), `role` (`admin`, `superuser`, `user`), `status`, `offset` 0–1,000,000, `limit` 1–100 (default 25) |
| `PATCH /admin/users/{user_id}/superuser` | Sets `{"enabled": true}` to grant or `false` to revoke; a request that changes nothing writes nothing and returns `changed: false`. 404 for an unknown id; 409 for the configured admin, and for a grant to an unverified, inactive or deleted account. A revoke is always allowed |

The list includes soft-deleted rows. Password hashes, TOTP secrets and
counters, the lockout tallies and token data are never serialized. The `role`
filter is `role_condition()`, the SQL mirror of `resolve_role()`, and a test
checks the two agree. Each real grant or revoke writes one `audit_events` row -
actor, subject, IP address, user agent, previous and new role - in the same
transaction. Deleting an account clears its grant (with its own audit row), so
reactivating it within 30 days signs back in as `user`. Effective roles are
resolved from the live user row on each request, so a change takes effect on
the target's next request.

---

## Hunter 🔒

Hunter is the staff job-application copilot (ADR-027): a separate page,
`/hunter.html`, over four routers: `server/routes/hunter_routes.py`;
`hunter_automation_routes.py` (automatic submission: status, consent, pause,
portal automation, and the unschedule and resolve-uncertain moves);
`hunter_discovery_routes.py` (board-polling status and poll-now); and
`hunter_export_routes.py` (the export and the follow-ups). Its tables live in
their own `hunter` schema (`docs/DATABASE.md`), and its threat model is the
"Hunter" section of `docs/SECURITY.md`.

**Automatic submission is a switch, not a route set.** Every route below is
always mounted. The API schedules work for the isolated browser worker that
submits (ADR-028) only while the operator has set `HUNTER_WORKER_ENABLED`
(default `false`), and Workday portal automation additionally needs
`HUNTER_PORTAL_AUTOMATION_ENABLED` (default `false`). With the first off, `available_modes` omits `auto_strong` and
`auto_all`, and approving an application leaves it in `awaiting_submission`
(`adapter_not_available`) for the user to submit. Board polling is not behind
it: the discovery loop has no switch of its own and runs whatever
`HUNTER_WORKER_ENABLED` is set to. The worker calls none of these
routes: it reaches the API process through a Unix-socket secrets broker, which
is not HTTP and is not in the OpenAPI schema.

**Gate.** `require_superuser` is set once on each of the four Hunter routers, so
a route added later inherits it: anonymous → 401, a regular user → 403, the
configured admin and delegated superusers → 2xx. The role is read from the live
user row on every request (ADR-026), and revoking the grant or deleting the
account pauses Hunter (`account_inactive`), returns every `scheduled`
application to `ready_for_review` and disconnects its mailbox at once. Every
query is scoped to the caller's `user_id`, so another user's id is **404, never
403**.
`tests/backend/integration/test_hunter_access.py` enumerates every
`/api/hunter` path from the OpenAPI schema, so a route without the gate fails
CI.

| Tier | What it takes |
| :--- | :--- |
| **Staff** | `require_superuser` — every route below that is not marked otherwise |
| **Step-up** | Staff, plus a grant from `POST /hunter/step-up` on the same session, no older than `HUNTER_STEP_UP_MAX_AGE_SECONDS` (default 300). One grant authorises one action - a reveal, a vault export, a forget, saving a password the user typed, turning an automatic mode on (from a non-automatic one, on the profile or as a search's override) or confirming it, resuming a paused automation, enabling Workday automation, or turning an account's bot access on - and is spent by it; without one → 403 `step_up_required`. A route that needs one only for some requests checks its other refusals first and spends the grant last |
| **Cookie-bound** | No bearer token. Only the Gmail and Microsoft OAuth callbacks, each bound to the browser that started the flow |

The per-user limits are counted in the database rather than by the per-IP
middleware, because they bound a signed-in user, not an address: link intake
`HUNTER_LINKS_PER_HOUR` (60/hour), reveals `HUNTER_REVEALS_PER_HOUR`
(10/hour), application exports `HUNTER_EXPORTS_PER_HOUR` (10/hour), "poll now"
(one request per search per 10 minutes), and each user's daily AI budget under
`HUNTER_AI_DAILY_CEILING_CENTS`. `POST /hunter/step-up` is on the per-IP auth
budget as well. Error `detail`s are stable codes, not prose, so the page can
branch on them; the automation ones are tabulated under
[Automation codes](#automation-codes).

### Step-up and vault

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `POST /hunter/step-up` | Staff · auth budget | `{password, code?}`, checked under the login lockout tallies; `code` is required when 2FA is on. Marks the calling session (`refresh_tokens.step_up_at`) and returns `step_up_expires_at`. 400 for a wrong password or code; 403 `step_up_required` for a token without a `sid`, or a revoked or expired session |
| `GET /hunter/vault/accounts` | Staff | Portal accounts without any secret material, plus `operator_access_notice`. Each carries `state` (`pending_creation`, `awaiting_verification`, `active`, `needs_attention`, `locked_out`, `user_managed` or `deletion_requested`; a forgotten account is not listed), `bot_access_enabled`, `status_checks_enabled`, `last_status_check_at` and `next_status_check_at` |
| `POST /hunter/vault/accounts` → 201 | Staff; **step-up** for `mode: "import"` | `mode: "import"` seals the password given; `"generate"` makes a 20-character one and returns it once as `generated_password`. LinkedIn and Indeed → 422 `unsupported_portal`; a duplicate → 409 `portal_account_exists`, both checked before the grant is spent; then the caller's own rjasti.com password → 422 `password_reuse_refused`. The step-up comes first so that refusal cannot be used to test guesses at the password. A breached import sets `rotation_recommended` |
| `POST /hunter/vault/accounts/{id}/rotate` | Staff; **step-up** for `mode: "import"` | Seals a new version and retires the old one, which is purged after 30 days. Rotating to a typed password is held to the same rules as an import |
| `POST /hunter/vault/accounts/{id}/reveal` | **Step-up** · 10/hour | `login_url`, `login_email`, `username`, `password`, with `Cache-Control: no-store`. Audited, and emailed to the account. Over the limit → 429 `reveal_rate_limited`; 404 for an account with no current password, such as one generated for a Workday account the worker has yet to create (neither reveal nor export reads a `pending` secret) |
| `POST /hunter/vault/export` | **Step-up** | A Bitwarden-format CSV attachment, `no-store`, with formula-leading cells neutralised. Audited and emailed |
| `DELETE /hunter/vault/accounts/{id}` → 204 | **Step-up** | Forget: deletes every sealed secret of the account and keeps an emptied tombstone, because applications still point at it. Any lease a worker holds on the account is cleared, and applications waiting on it (`awaiting_verification`, `scheduled`) go back to `awaiting_submission (adapter_not_available)` |
| `POST /hunter/vault/accounts/{id}/bot-access` | Staff; **step-up** to turn on | `{enabled}` → the account. Whether the worker may sign in to the portal with it. Turning it on clears the one-attempt failure counter and returns an account a failed sign-in left in `needs_attention` to `active`; one that timed out or met an unrecognised consent text stays where it is. Turning it off is free. 404 for another user's or a forgotten account; 409 `invalid_transition` for one in `deletion_requested`. The route does not consult `HUNTER_PORTAL_AUTOMATION_ENABLED`; the broker refuses every portal operation while it is off. Bot access alone starts nothing: the worker claims an account's jobs (`account_create`, `account_verify`, `status_check`) only for a user whose own Workday opt-in and unexpired 30-day portal consent hold, who is active and not deleted, and whose profile is not paused or admin-suspended - all judged in the claim query - and `account_create` and `status_check` also need this switch on |
| `PATCH /hunter/vault/accounts/{id}/status-checks` | Staff | `{enabled}` → the account. Whether the worker reads the account's Candidate Home on a schedule (`HUNTER_PORTAL_STATUS_INTERVAL_HOURS`, default 12) and records the status changes it finds as suggestions. While `HUNTER_WORKER_ENABLED` is on, the autopilot applies a pending `portal` suggestion at confidence exactly 1.00 only when it moves a portal application (one with a portal account) from the status the suggestion names to `interviewing`, `offer`, `rejected` or `withdrawn` and the state machine allows it; `submitted` and `responded` are never applied, and everything else waits in `GET /hunter/suggestions`. Turning it on for an `active` account makes the first check due now; turning it off clears `next_status_check_at`. A check is claimed only while the account's bot access is on and under the user-side conditions of `bot-access`, so with bot access off a scheduled check never runs. Audited. The 404 and 409 of `bot-access` |

Anything that seals or opens a portal password answers 503
`vault_not_configured` until `HUNTER_PORTAL_KMS_KEY_ID` is set.

### Profile, catalog, answers and resumes

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/setup` | Staff | The Home checklist, read-only - it never creates the profile. `{profile_ready, profile_missing[], active_resume {id, name} or null, resumes, core_answers {answered, total, missing[]}, mail {connected, state, provider}, applications, complete}`. `profile_missing` names, in order, whichever of `legal_first_name`, `legal_last_name`, `contact_email`, `phone_e164`, `country` and `regions` are empty. `resumes` counts non-archived masters; `name` is the label, else the filename. `core_answers` covers the core questions for the profile's regions (13 for US, 7 for GB, 14 with none), counting global-scope answers by key without decrypting; an unanswered special-category question counts as answered, since it declines by default. `complete` = profile ready, a default resume, no missing core answer and at least one application; mail is optional |
| `GET /hunter/profile` · `PUT /hunter/profile` | Staff; **step-up** to turn an automatic mode on | `no-store`. The profile, created on first read: identity and contact fields, `apply_mode`, `auto_min_fit_score` (0–100, the floor `auto_strong` approves at), default rewrite level (0–3), `cover_letter_mode` (`off`, `when_required` or `always`), regions, skills inventory, `follow_up_after_days` (1–60, default 7) and daily AI budget. The pace is `pace_max_per_day` (1–25), `pace_min_interval_minutes` (15–1440), `pace_active_start_min` (0–1380) and `pace_active_end_min` (60–1440) as minutes into the local day, `pace_timezone` (an IANA zone, up to 64 characters; anything else → 422) and `pace_active_days` (1–127, a weekday bitmask with Monday as bit 0; default 31). With `per_company_cap_30d` (1–5) and `max_open_per_company` (1–10) these decide the slot and the `company_cap` and active-hours refusals at approval; `max_ready_backlog` (1–100) bounds how many applications the autopilot drafts and keeps scheduled, and `ghost_after_days` (7–180) is when a submitted application with no response reads as ghosted. `auto_mode_confirmed_at`, `warmup_remaining`, `paused_at` and `paused_reason` are read-only, and `available_modes` lists the modes this deployment runs: all six with the worker enabled, else without `auto_strong` and `auto_all`. A PUT is refused in this order: an automatic mode without the worker → 409 `phase_unavailable`; a budget above the ceiling → 422 `ai_budget_above_ceiling`; an active-hours window that comes out empty once an end the PUT leaves out is taken from the stored profile → 422 `pace_window_empty` (a PUT that sends both ends with the start not before the end fails earlier, in validation, as a generic 422 without that code). Moving to `auto_strong` or `auto_all` from a non-automatic mode then also needs, in order, a complete profile (the fields `/hunter/setup` names, judged as this PUT would leave them) → 422 `profile_incomplete`; an active resume → 422 `no_active_resume`; `automation_terms_ack: true` → 422 `terms_not_acknowledged`; and last a step-up → 403 `step_up_required`. It records the 30-day consent, and the first time a warm-up of 5 user approvals before the autopilot approves anything itself. Moving between `auto_strong` and `auto_all` needs none of these checks and leaves the consent as it was |
| `GET /hunter/catalog?regions=` | Staff | The question catalog for comma-separated region codes; `core: bool` marks the core questions for those regions - the same set `/hunter/setup` counts and an application plans when its form's own questions are unknown; without the parameter, the profile's own regions; with neither, every question |
| `GET /hunter/answers` · `PUT /hunter/answers/{question_key}` | Staff | `no-store`. The answer bank. Modes `saved`, `ask` and `decline`; scope `global` or `company:<key>`; a `custom:<slug>` key needs `question_text`. A special-category value is stored only as ciphertext under the answers key and is returned only to its owner (503 `answers_vault_not_configured` without the key) |
| `POST /hunter/documents` → 201 | Staff | Multipart `file`, optional `label` and `activate`. PDF or DOCX up to 900 KB, checked by magic bytes: 415 `unsupported_file_type`, 413 `file_too_large`, 422 for a DOCX with over 1,000 entries or 20 MB uncompressed. Parsed once by Bedrock when the AI budget allows, otherwise at the first tailoring |
| `GET /hunter/documents` · `GET /hunter/documents/{id}/file` | Staff | The list, whose items add to the document: `application {id, title, company, status}` or null (tailored copies: the application that sent it, else the one using it); `state` - `draft`, `approved` or `sent`, tailored copies only, null otherwise; `tailored_count` (masters); `deletable`; and `delete_blocked` - `kept_as_record` (locked, or pinned by a submitted or approved application), `has_kept_copies` (a master with such a copy) or null. Both come from the same rule `DELETE` applies. Upload, rename and activate return the plain document without these. One file as an attachment, `private, no-store`, `nosniff` |
| `PATCH /hunter/documents/{id}` | Staff | `{label}`, stripped, then 1–120 characters (a blank label → 422). Masters only: a tailored copy → 409 `not_a_master`; a locked master → 409 `document_locked`; someone else's → 404. Returns the document |
| `POST /hunter/documents/{id}/activate` | Staff | Makes a master the one active master, in one transaction |
| `DELETE /hunter/documents/{id}` → 204 | Staff | Takes its unlocked tailored copies with it and clears references from searches and unapproved applications; a job in `ready_for_review` or `needs_input` whose draft is deleted moves back to `queued` (an event with `via: document_deleted`). Deleting the default resume leaves none active. 409 `document_in_use` when the list says `deletable: false` |
| `GET /hunter/searches` · `POST /hunter/searches` → 201 · `PATCH` / `DELETE /hunter/searches/{id}` | Staff; **step-up** to turn an automatic override on | Saved search criteria, and the public job boards discovery polls for new matches - only while the search is not paused and the user's Hunter profile is neither paused nor admin-suspended, so pausing automation stops board discovery too. `criteria` adds `boards` (up to 50 of `{ats, token, region}`: `ats` is `greenhouse`, `lever` or `ashby`; `token` 1–100 letters, digits, `-` or `_`, starting alphanumeric, lower-cased for Greenhouse and Lever; `region` is `global` or `eu`, and only Lever accepts `eu`: a Greenhouse or Ashby board with any other region → 422; duplicates collapse), `hide_ghost` (default true) and `require_salary` (default false). A stored row without them reads with those defaults. `poll_interval_minutes` is 60–1440, default 360 (a board polled for several searches uses the shortest); `PATCH` takes `paused`. An `apply_mode_override` of `auto_strong` or `auto_all` needs the worker (409 `phase_unavailable`) and a live automation consent (422 `terms_not_acknowledged`), and setting an automatic override on a search that did not already have one spends a step-up, last. 409 `search_name_taken`; 422 `master_document_not_found` |

### Intake and applications

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `POST /hunter/links` → 201 | Staff · 60/hour | `{url, title?, text?, apply_href?, via}` from a paste, the share target or the bookmarklet. Normalises and classifies the link to a canonical key; a link Hunter already has → **200** with the existing application's status. An `apply_href` is kept as the posting's apply link only when it leads to a known ATS or stays on the shared link's host. The job description is fetched only from the allowlisted ATS hosts (`docs/SECURITY.md`); LinkedIn gets one guest GET, Indeed is never fetched, and either can land in `needs_input` for pasted text. Over the limit → 429 `link_rate_limited` |
| `GET /hunter/postings` | Staff | Postings with their fit score and its reasons |
| `GET /hunter/applications?status=` · `GET /hunter/applications/{id}` | Staff | The list (an unknown `status` → 422 `unknown_status`) is the Kanban board's data: up to 500 applications, most recently changed first, and `counts` per status over all of the user's applications. Each item carries `allowed_moves`, the targets of the board's "Move to" menu (see `…/move`). One application comes with its posting, package, diff, answers plan, events, `executor` (`user`, `form_bot` or `portal_bot`), `scheduled_at`, `allowed_actions` (which can include `unschedule` and `resolve_uncertain`) and `allowed_outcomes` - the outcomes the state machine allows from the current status (`outcome` is in `allowed_actions` exactly when this is non-empty). Each diff item carries `section_label`, computed when read from the tailored resume: `Summary`, `{title} · {employer}` (else `Experience {n}`) or `Project · {name}` (else `Project {n}`) |
| `POST /hunter/applications/{id}/tailor` | Staff · AI budget | `{rewrite_level?, master_document_id?, jd_text?, version?}`. Builds the package: the tailored resume, verified for its level, plus the answers plan. Output the verifier rejects builds nothing and parks the application in `needs_input` (`tailoring_rejected`). 409 `no_master_resume`; 429 `ai_budget_exhausted`, or `ai_busy` when the Bedrock slots are taken; 502 `tailoring_failed` when the model call or its output's shape fails |
| `POST /hunter/applications/{id}/approve` | Staff | `{package_sha256, accepted_claims[], version?}`: the hash of the package as reviewed, and a tick for every unverified L3 claim. 409 `snapshot_mismatch` or `l3_claims_unacknowledged`. The approval locks the document and then hands the submission on, by the effective mode (the search's `apply_mode_override`, else the profile's; `paused` while paused; `review_each` for an automatic mode whose consent lapsed). With the worker enabled and `review_each`, `review_documents`, `auto_strong` or `auto_all`: `scheduled` at the pace's next slot (`scheduled_at`) for an employer-hosted Greenhouse, Lever or Ashby form (`executor` `form_bot`) or, with `portal_automation_available`, a Workday application whose portal account is `active` with bot access on (`portal_bot`); `awaiting_verification (portal_account_pending)` for that Workday application when its account is still to be created (approval writes it, with a generated password) or verified; `awaiting_submission (company_cap)` when the pace refuses for the company's caps (`adapter_not_available` for an empty active-hours window). Anything else - the worker off, `copilot`, a pause, a LinkedIn, Indeed or embedded form, a Workday gate that is closed - is `awaiting_submission (adapter_not_available)`, for the user to submit. Under an automatic mode each approval counts down `warmup_remaining` |
| `POST /hunter/applications/{id}/applied` | Staff | "I applied" → `submitted`: pins the exact locked document and seals the answers sent (503 `answers_vault_not_configured` without the answers key) |
| `POST /hunter/applications/{id}/outcome` · `POST /hunter/applications/{id}/skip` | Staff | Records an outcome, or skips |
| `POST /hunter/applications/{id}/unschedule` | Staff | `{version?}` → the application. `scheduled` → `ready_for_review`, clearing the approval (snapshot hash, `approved_at`, `approved_by`, `scheduled_at`; `executor` back to `user`) and writing an `unscheduled` event; approving again schedules afresh. Any other status, `submitting` above all, where the worker already holds the lease → 409 `not_scheduled` |
| `POST /hunter/applications/{id}/resolve-uncertain` | Staff | `{outcome, version?, note?}` (`outcome` is `submitted` or `not_submitted`; `note` ≤ 500 characters) → the application. For a `submit_uncertain` one, where Hunter clicked submit but could not confirm it, the user says which happened; nothing automatic ever leaves that status. `submitted` seals the locked document and the answers sent, as "I applied" does (503 `answers_vault_not_configured` without the answers key). `not_submitted` returns it to `ready_for_review` with the approval cleared (as `unschedule` clears it), `submit_clicked_at` cleared and its attempts reset; `first_click_at` stays set, so the autopilot never approves that application again and only a user approval sends it again. Any other status → 409 `not_uncertain` |
| `POST /hunter/applications/{id}/move` | Staff | `{to, version?}` (`to` 1–24 characters) → the application: one board move, and never an approval, a schedule or a submission. `to` must be in the application's own `allowed_moves`: `queued` (from `filtered_out`, `ready_for_review` and `needs_input`; clears the approval), the outcomes (`responded`, `interviewing`, `offer`, `rejected`, `withdrawn`) the state machine allows from its status, and `skipped` wherever the user may skip, `submit_uncertain` and `awaiting_verification` included. Anything else, an unknown status included, → 409 `move_not_allowed`, not 422 |

Every transition is a compare-and-set on `(status, version)` that writes one
`application_events` row: a stale `version` → 409 `version_conflict`, a move
the state machine does not allow → 409 `invalid_transition`. The statuses
automatic submission adds are `scheduled`, `awaiting_verification` (waiting for
a Workday account), `submitting` (the worker holds the lease; no user route
touches it) and `submit_uncertain`. Reaching `responded`, `interviewing`, `offer`,
`rejected` or `withdrawn` by any route ends the application's follow-up
reminders.

### Automation

The status, consent and pause controls for automatic submission. Each route
returns the same `AutomationStatusOut` as `GET /hunter/automation/status`.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/automation/status` | Staff | `no-store`. `worker_enabled` (the operator's switch); `worker_online` and `last_ping_at` (the worker's last ping through the broker, online within 60 seconds); `consent_state` - `ok`, `expiring` (5 days or fewer left) or `expired`, which is also what a user who never confirmed gets - with `consent_expires_at` (null when never confirmed); `paused_at` and `paused_reason`; `warmup_remaining`; `effective_mode` - the profile's `apply_mode`, `paused` while the mode, a pause or an admin suspension says so, and `review_each` for an automatic mode whose consent lapsed; `next_slot`, when the pace next allows a submission (null when the pace refuses or the worker is off); `clicks_today`, the submit clicks in the user's local day. Workday's gate: `portal_automation_offered` (the operator's `HUNTER_PORTAL_AUTOMATION_ENABLED`), `portal_automation_enabled` (the user's own opt-in), `portal_automation_available` (both, plus an unexpired consent), and the consent the user must accept - `portal_consent_text`, `portal_consent_version` and `portal_consent_expires_at` |
| `POST /hunter/automation/confirm` | **Step-up** | `{automation_terms_ack}`. Refreshes the automatic-mode consent, which lasts `HUNTER_CONSENT_MAX_AGE_DAYS` (default 30), without changing `apply_mode`; the first confirmation also starts a warm-up of 5 user approvals. Refused in order: the worker off → 409 `phase_unavailable`; `automation_terms_ack` not `true` → 422 `terms_not_acknowledged`; no fresh step-up → 403 `step_up_required`. Audited |
| `POST /hunter/automation/pause` | Staff | Always allowed and idempotent: stopping is never the risky direction. Sets `paused_at` with `paused_reason` `user` and returns every `scheduled` application to `ready_for_review` (an `unscheduled` event each). A pause already set for `account_inactive` or `auto_anomaly` keeps its reason |
| `POST /hunter/automation/resume` | **Step-up** when paused | Not paused → the status, no step-up. Paused for `account_inactive`, the account lifecycle's pause, → 409 `paused`. Otherwise clears the pause, audited; clearing an `auto_anomaly` pause - any uncertain submission, or three worker anomalies in a row - restarts a warm-up of 3 approvals |
| `PUT /hunter/portal-automation` | **Step-up** to enable | `{vendor: "workday", enabled, consent_version?}`; any other `vendor` → 422. Enabling is refused in order: the operator's switch off → 409 `portal_automation_disabled`; `consent_version` not the current `portal_consent_version` → 422 `portal_consent_required`; no fresh step-up → 403. It stores the opt-in and the consent, which lasts 30 days and stops counting the moment the consent wording changes (the version is derived from it). Disabling is free. Audited |

The vault's `bot-access` and `status-checks` switches are under
[Step-up and vault](#step-up-and-vault).

### Discovery, follow-ups and export

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/discovery/status` | Staff | `no-store`. `{items[]}`, one per saved search by name: `{search_id, name, paused, boards, last_polled_at, next_poll_at, last_error, found_last_24h, last_matched_at}`. `boards` counts the boards the search names; `last_polled_at` is the latest poll of any, `next_poll_at` the earliest upcoming one among boards not disabled; `last_error` is `board_disabled` (ten failures in a row), `board_http_error` (the vendor answered with an error status), `board_unreachable` (it did not answer) or null; `found_last_24h` counts the postings board polling created for the search in the last day |
| `POST /hunter/searches/{id}/poll-now` → 202 | Staff · 1 per search per 10 minutes | `{search_id, boards, next_poll_at}`. Makes the search's boards due now - a disabled one re-enabled - for the discovery loop's next tick (`HUNTER_DISCOVERY_INTERVAL_SECONDS`, default 300); it polls nothing in the request. It does not check for a pause: for a paused search or a paused or suspended profile it still answers 202, but the tick finds no search interested in the board, fetches nothing and pushes the board an hour on. Again within 10 minutes → 429 `poll_too_soon`; 404 for another user's search |
| `GET /hunter/follow-ups` | Staff | `no-store`. `{items[]}`: applications whose follow-up is due and not dismissed, oldest first, up to 200. Each is `{application_id, title, company, status, submitted_at, follow_up_due_at, follow_up_count, draft}` with `draft = {subject, body, mailto}` - plain text drafted the same way every time, and a `mailto:` link that names no recipient. Hunter sends no mail |
| `POST /hunter/follow-ups/{application_id}/sent` | Staff | `{application_id, follow_up_due_at, follow_up_count, follow_up_dismissed_at}`. The user sent it from their own mail client: the next is due `follow_up_after_days` on, and after the second there is no third (`follow_up_due_at` null). 404 for another user's application; 409 `invalid_transition` when none is scheduled or it was dismissed |
| `POST /hunter/follow-ups/{application_id}/dismiss` | Staff | The same body: sets `follow_up_dismissed_at`, so no more reminders. The same 404 and 409 |
| `GET /hunter/applications/export?format=&status=&since=` | Staff · 10/hour | The user's applications as a download: `format` is `csv` (default) or `xlsx` (anything else → 422), `status` one application status (unknown → 422 `unknown_status`), `since` an ISO 8601 time keeping applications created at or after it. Over `HUNTER_EXPORTS_PER_HOUR` in the last hour → 429 `export_limit` |

A discovered posting becomes an application in `discovered`, in `queued` when
the search has `auto_queue` and the description is in, or in `filtered_out`
with `block_reason` `ghost_suspected`, `salary_below_min` or `salary_missing`
when the search's `hide_ghost` or salary settings refuse it. A job found in a
job-alert email waits in `discovered` (`needs_input` when no description could
be read); alerts are read only from mail whose sender is a known job-board or
ATS domain, and mail from any other sender is never parsed as one. A link the
user pastes is labelled for ghost risk but never filtered. Board polls and
alerts together create at most `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` (default 50)
postings per user and local day. A follow-up is scheduled `follow_up_after_days` (profile; default 7) after
an application is submitted, whoever submitted it.

**Export file.** `Content-Disposition: attachment;
filename="hunter-applications-YYYYMMDD.csv"` (or `.xlsx`), `Cache-Control:
no-store`, `Pragma: no-cache`, and `text/csv; charset=utf-8` or the
spreadsheetml media type. Rows are oldest-created first, at most 5,000;
a longer result is cut and flagged with `X-Hunter-Truncated: true`. The
columns, fixed and in order: Company, Title, Status, Target, Source, Apply
mode, Rewrite level, Fit score, Ghost score, Submitted at, Responded at,
Interviewing at, Offer at, Rejected at, Withdrawn at, Applied via, Job URL,
Notes (cut at 2,000 characters). Timestamps are UTC, `YYYY-MM-DDTHH:MM:SSZ`.
Every text cell goes through the same formula neutralisation as the vault
export, in both formats. The CSV is UTF-8 with a byte-order mark and CRLF line
ends; the XLSX has one sheet named `Applications` and a bold header row. No
answer, credential, vault or portal data, resume content or mail is in it, and
each export is audited. The route is mounted ahead of
`GET /hunter/applications/{id}` so that `export` is not read as an id.

### Mail and suggestions

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/mail` · `DELETE /hunter/mail` → 204 | Staff | Connection status, which providers this deployment offers (`providers_available`, an object that always has the four keys `google`, `imap`, `forward` and `ms_graph_oauth`, each a boolean: `google` when its OAuth client id and secret are set, `imap` always true, `forward` when `HUNTER_INBOUND_MAIL_DOMAIN` is set, `ms_graph_oauth` when the Entra app is configured), the IMAP host allowlist and `operator_access_notice`; disconnect revokes the Google grant at Google and deletes the sealed secret. `provider_revoked_on_disconnect` is true for Google, false for Microsoft, which has no per-app revoke, and null otherwise; for Microsoft `disconnect_notice` tells the user where to remove the grant |
| `POST /hunter/mail/google/start` | Staff | `{auth_url}` for Google's consent screen with a single-use state (10 minutes) and PKCE, plus the `hunter_oauth_txn` transaction cookie (HttpOnly, Secure, SameSite=Lax, scoped to the callback path). 503 `gmail_not_configured` |
| `GET /hunter/mail/oauth/google/callback` | **Cookie-bound** | Google's redirect. Needs the cookie and the unused state, and the id_token's verified email must be the account's or the profile's address; the granted scopes must be exactly `openid email gmail.readonly`. Always answers 303 to `HUNTER_APP_URL` with `?mail=connected` or `?mail=error&reason=…` |
| `POST /hunter/mail/microsoft/start` | Staff | `{auth_url}` for Microsoft's consent screen (the `HUNTER_MS_AUTHORITY` authority, default `common`): delegated `Mail.Read` with `openid email offline_access`, a single-use state (10 minutes) and PKCE, plus the `hunter_ms_oauth_txn` transaction cookie (HttpOnly, Secure, SameSite=Lax, scoped to the callback path); `Cache-Control: no-store`. 503 `microsoft_not_configured` without the Entra app's client id and secret, then 503 `mail_vault_not_configured` without `HUNTER_MAIL_KMS_KEY_ID` |
| `GET /hunter/mail/oauth/microsoft/callback` | **Cookie-bound** | Microsoft's redirect, bound as Gmail's is: the cookie, the unused state and PKCE, and an id_token that has not expired, whose address (its `email` claim, else `preferred_username`) is the account's or the profile's, whose issuer is the v2 issuer of its own tenant and whose audience is this app. The granted scopes must include `Mail.Read` and nothing beyond `openid`, `email`, `offline_access` and `profile`, and a refresh token must come back. Always answers 303 to `HUNTER_APP_URL` with `?mail=connected` or `?mail=error&reason=…`, the reasons being those of the Gmail callback: `missing_state`, `invalid_state`, `denied`, `not_permitted`, `token_exchange_failed`, `email_mismatch`, `scope_mismatch`, `no_refresh_token` |
| `POST /hunter/mail/imap` | Staff | `{host, port, username, app_password}`: a host in `HUNTER_IMAP_ALLOWED_HOSTS` on port 993 only (422 `imap_host_not_allowed` / `imap_port_not_allowed`), probed read-only; 400 `imap_login_failed` |
| `POST /hunter/mail/forward` → 201 | Staff | A random forwarding alias on `HUNTER_INBOUND_MAIL_DOMAIN`; 503 `forwarding_not_configured` |
| `GET /hunter/mail/messages` | Staff | The redacted rows kept for matched job mail |
| `GET /hunter/suggestions` · `POST /hunter/suggestions/{id}/approve` · `…/decline` | Staff | Status changes proposed from fuzzy mail matches and from a Workday account's status checks (`source` is `mail` or `portal`); approving applies the transition. 409 `suggestion_decided` |
| `GET /hunter/metrics?days=` | Staff | The caller's own funnel and response rates by apply mode, rewrite level, source and master variant, from the events ledger; `days` 1–365, default 30. Each row is `{key, submitted, responded, response_rate, label}`; `by_master_variant` rows are keyed by the master's id, with `label` its label, else its filename, else `Deleted resume` (null on the other groups and on `unknown`) |

### Automation codes

The `detail` codes the automation, discovery, follow-up, export and Microsoft
mail routes add, or use in a new place. Codes already tabulated in the rows
above (`snapshot_mismatch`, `version_conflict`, `link_rate_limited` and the
rest) are not repeated.

| Status | `detail` | Meaning |
| :--- | :--- | :--- |
| 403 | `step_up_required` | A route marked **step-up** had no grant on this session, or a spent, expired or revoked one |
| 409 | `phase_unavailable` | An automatic mode (profile or search override), or `POST /automation/confirm`, while `HUNTER_WORKER_ENABLED` is off |
| 409 | `portal_automation_disabled` | Enabling Workday automation while `HUNTER_PORTAL_AUTOMATION_ENABLED` is off |
| 409 | `paused` | `POST /automation/resume` on the `account_inactive` pause, which the account lifecycle owns |
| 409 | `not_scheduled` | `…/unschedule` on an application that is not `scheduled` |
| 409 | `not_uncertain` | `…/resolve-uncertain` on one that is not `submit_uncertain` |
| 409 | `move_not_allowed` | `…/move` to a status outside the application's `allowed_moves` |
| 409 | `invalid_transition` | Also: `bot-access` or `status-checks` on an account in `deletion_requested`; a follow-up that is not scheduled or was dismissed |
| 422 | `profile_incomplete` | Turning an automatic mode on with a required profile field empty |
| 422 | `no_active_resume` | Turning an automatic mode on with no active master resume |
| 422 | `terms_not_acknowledged` | Turning an automatic mode on, or confirming it, without `automation_terms_ack: true`; an automatic search override while the automatic-mode consent is missing or lapsed |
| 422 | `portal_consent_required` | Enabling Workday automation with a `consent_version` that is not the current `portal_consent_version` |
| 422 | `unknown_status` | `status=` on the application list or export is not an application status |
| 422 | `master_document_not_found` | A search's `master_document_id` is not one of the user's master resumes |
| 429 | `poll_too_soon` | A second `poll-now` for one search within 10 minutes |
| 429 | `export_limit` | More than `HUNTER_EXPORTS_PER_HOUR` application exports in the last hour |
| 503 | `microsoft_not_configured` | Microsoft mail start without the Entra app's client id and secret |
| 503 | `mail_vault_not_configured` | Connecting any mailbox without `HUNTER_MAIL_KMS_KEY_ID` |
| 503 | `answers_vault_not_configured` | Also `…/resolve-uncertain` with `submitted`, which seals the answers sent |

An application's `block_reason` is a code too, never prose. The ones the routes
above leave are `adapter_not_available` and `company_cap` (approval),
`portal_account_pending` (a Workday application waiting for its account),
`portal_login_failed` and `verification_timeout` (the account needed the user,
so the application came back), `confirmation_missing` (the autopilot's hand-back
of an application that had already been clicked when it reached
`awaiting_verification`, for the user to decide), and the discovery filters'
`ghost_suspected`, `salary_below_min` and `salary_missing`. The worker adds its
own failure reasons, `confirmation_missing` among them; the page's label map is
`BLOCK_REASONS` in `frontend/js/hunter/hunter-labels.js`.

---

## Contact endpoint

### `POST /contact` · `POST /contact/` → 200

Delivers one contact-form message to `CONTACT_EMAIL`. Anonymous by necessity —
a stranger reaching out is the point — so the guards are the schema's length
bounds, the honeypot, and an **hourly** per-IP budget
(`CONTACT_RATE_LIMIT_PER_HOUR`, default 5), not a login.

```json
{
  "name": "Ada Lovelace",
  "email": "ada@example.com",
  "message": "I would like to talk about a role.",
  "_honey": ""
}
```

| Field | Bound |
| :--- | :--- |
| `name` | 1–100 chars, no CR/LF (it is interpolated into the `Subject`) |
| `email` | `EmailStr` |
| `message` | 1–5,000 chars |
| `_honey` | ≤ 150 chars; **any value at all** means nothing is sent |

A filled honeypot returns the **same 200 and the same body** as a success. A
bot that is told which field gave it away only learns to leave that field
alone.

| Status | Meaning |
| :--- | :--- |
| `200` | Delivered — or silently dropped as a honeypot hit |
| `422` | Failed a schema bound |
| `429` | Hourly budget spent |
| `502` | SMTP itself failed; **nothing was sent** |

`502` is load-bearing: it is the one status `form.js` treats as permission to
retry against FormSubmit, because it is the only response that proves the
message was not delivered. A timeout does not, so it is never retried.

---

## Error shapes

FastAPI's default envelope throughout:

```json
{ "detail": "Human-readable message" }
```

Validation errors carry the standard array form:

```json
{ "detail": [ { "type": "…", "loc": ["body", "messages", 0, "content"], "msg": "…" } ] }
```

| Status | Typical cause |
| :--- | :--- |
| 400 | Bad request state — a locked tally on a re-authenticated or 2FA route, spent token, wrong current password on a re-authenticated route, empty or oversized bulk list |
| 401 | Missing/invalid/expired bearer token, wrong credentials, anonymous free-message limit |
| 403 | Missing or wrong analytics session token (identical body whether or not the session exists); a staff-only route for a regular user; `step_up_required` on a Hunter action that needs a step-up |
| 404 | Unknown session, user, or conversation; another user's Hunter resource |
| 409 | A state conflict: a superuser grant that cannot apply, or a Hunter compare-and-set, transition or approval refused (`version_conflict`, `invalid_transition`, `snapshot_mismatch`, `l3_claims_unacknowledged`, `phase_unavailable`, `not_scheduled`, `not_uncertain`, `move_not_allowed`, `paused`, `portal_automation_disabled`) |
| 413 | Body above `MAX_BODY_BYTES`, or a Hunter resume above 900 KB |
| 415 | A Hunter resume that is neither PDF nor DOCX by its magic bytes |
| 422 | Pydantic validation failure, unknown `event_type` on the single-event route, a bulk insert refused by a constraint; a coded Hunter refusal such as `profile_incomplete`, `terms_not_acknowledged`, `portal_consent_required` or `unknown_status` |
| 429 | Rate budget exceeded, Bedrock slots saturated, or too many SSE streams for the session; a Hunter per-user limit (`link_rate_limited`, `reveal_rate_limited`, `export_limit`, `poll_too_soon`) or `ai_budget_exhausted` |
| 500 | Unhandled server error |
| 503 | Database unreachable — `/health`, and `POST /events/bulk` so the client re-queues the batch; a Hunter feature whose KMS key or provider is not configured |

---

## Endpoint / caller matrix

Which endpoints the deployed frontend actually calls.
`tests/backend/integration/test_frontend_api_contract.py` asserts that every
endpoint in the left column exists on the backend.

| Endpoint | Called by |
| :--- | :--- |
| `GET /health` | `analytics.js` (localhost fallback probe) |
| `POST /sessions` · `PATCH …/heartbeat` · `PATCH …/end` | `analytics.js` |
| `POST /events/bulk` | `analytics.js` |
| `GET /sessions/{id}/events` · `…/summary` · `…/funnel` · `…/stream` | `activity.js` |
| `POST /chat/stream` · `POST /chat/summarize` | `chat.js` |
| All 21 `/auth/*` routes | `auth.js` / `auth-ui.js` |
| `POST /contact` | `form.js` — tried first; FormSubmit is reached only when this is unreachable or answers 502 |
| `GET /admin/analytics/{overview,funnel,commands,llm}` | `admin-overview.js` on `/admin`; configured admin and delegated superusers |
| `GET /admin/analytics/ip-activity` | `admin-visitors.js` on `/admin`; configured admin and delegated superusers |
| `GET /admin/users*` | `admin-users.js` on `/admin`; configured admin only |
| `/hunter/*` except `GET /hunter/postings` and the two OAuth callbacks | `frontend/js/hunter/*.js` on `/hunter.html`; configured admin and delegated superusers. The contract test pins the exact set in `HUNTER_PATHS` |
| `GET /hunter/mail/oauth/google/callback` · `GET /hunter/mail/oauth/microsoft/callback` | — the provider's redirect, not a `fetch` |
| `POST /events` (single) | — server/API consumers only |
| `GET /system/pipeline` | — the dashboard reads pipeline health from the SSE `pipeline` channel instead |
| `GET/DELETE /chat/history*` | `chat.js` — `syncServerHistory()` lists on load and on `auth-changed`, `hydrateSession()` fetches one transcript when its rail row is opened, `deleteRemoteConversation()` removes one server copy and `deleteAllRemoteConversations()` empties the account behind **Delete all** |
