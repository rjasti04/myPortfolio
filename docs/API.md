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
| 2FA pre-auth | `2fa_pre_auth` | 5 minutes | yes (in `one_time_tokens`) | Half-authenticated state between password and TOTP. Carries `via` (`password` or `magic_link`), the step that minted it |
| Password reset | `password_reset` | 15 minutes | yes (in `one_time_tokens`) | Emailed reset link |
| Magic link | `magic_link` | 10 minutes | yes (in `one_time_tokens`) | Emailed passwordless sign-in. Also carries a display-only `hint` claim, the account's full address with its domain in ASCII (punycode), which the SPA shows before redeeming |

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
| Chat | `/chat`, `/chat/`, `/chat/stream`, `/chat/summarize` | `CHAT_RATE_LIMIT_PER_MINUTE` (default **60/min**) | yes |
| Auth | `/auth/login`, `/auth/register`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/2fa/verify`, `/auth/magic-link/request`, `/auth/resend-verification`, `/auth/verify-email`, `/auth/2fa/enable`, `/auth/2fa/disable`, `/auth/2fa/recovery-codes`, `/auth/change-password`, `/auth/delete-account`, `/auth/account`, `/auth/username`, `/hunter/step-up`, `/quant/step-up` | **5/min** | no (hardcoded) |
| Username check | `/auth/username-available` | **20/min** | no (hardcoded) |
| Contact | `/contact`, `/contact/` | `CONTACT_RATE_LIMIT_PER_HOUR` (default **5/hour**) | yes |
| Admin logs | `/admin/logs`, `/admin/logs/` | **120/min** (`ADMIN_LOGS_RATE_LIMIT_PER_MINUTE`), outside the general bucket | no (hardcoded) |
| General | everything else | `RATE_LIMIT_PER_MINUTE` (default **1000/min**) | yes |

The general budget is deliberately loose — it covers the analytics session,
event and dashboard routes, which are cheap session-scoped database calls — and
raising it does **not** touch the three above it. Those bound Bedrock spend,
credential guessing and outbound mail respectively.

All limiting is skipped when `TESTING=true`. Additional ceilings:

- Request bodies above `MAX_BODY_BYTES` (default 1 MiB) → **413**
- Concurrent Bedrock streams above `CHAT_MAX_CONCURRENCY` (default 8) → **429**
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
| `mode` | `kafka` (a broker is attached) · `failed` (a broker is configured and not connected) · `simulator` (mock generator running) · `simulated` (no broker; figures modelled — default) · `bypass` (no broker, modelling disabled) |
| `fanout` | `postgres` when cross-instance `LISTEN/NOTIFY` relay is active, else `local` |
| `generated_at` | ISO-8601 UTC |
| `stages` | `ingress`, `kafka`, `fastapi`, `postgres` |

**Stage fields**

| Stage | Fields |
| :--- | :--- |
| `ingress` | `health`, `events`, `last_event_at`, `flush_reasons` |
| `kafka` | `health`, `mode`, `simulated`, `messages`, `lag`, `topic`; in `failed` mode also `last_error`, the exception's type (its message goes to the log only); in `simulated` mode also `throughput`, `consumer_group`, `partitions[]` |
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
| GET | `/auth/me` | 🔒 | Current user, with its resolved `role` (`admin`, `superuser` or `user`) and `permissions` - the permissions it holds right now, in canonical order (`owner_analytics`, `client_errors`, `visitor_ips`, `hunter`, `quant`; all five for the admin, `[]` for a user and for everyone under the `ADMIN_EMAIL` kill switch, ADR-037). Every `UserResponse` (`PATCH /auth/username` too) carries it; the login response has no user object |
| POST | `/auth/logout` | refresh token in body (🔒 fallback) | End this device's session |
| POST | `/auth/2fa/setup` | 🔒 | Generate a TOTP secret + QR code |
| POST | `/auth/2fa/enable` | 🔒 | Confirm a code and enable TOTP (password **and** code required); returns the recovery codes |
| POST | `/auth/2fa/disable` | 🔒 | Disable TOTP (password **and** a TOTP or recovery code required) |
| POST | `/auth/2fa/verify` | pre-auth token in body | Complete a 2FA sign-in with a TOTP or a recovery code |
| POST | `/auth/2fa/recovery-codes` | 🔒 | Replace the recovery-code set (password **and** TOTP required) |
| POST | `/auth/magic-link/request` | — | Email a passwordless sign-in link; a never-verified account gets an account-setup (reset) link instead |
| POST | `/auth/magic-link/verify` | token in body | Redeem a magic link. **400** for a never-verified account, which it neither signs in nor confirms |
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

> Returns **403** when the address has not been confirmed — which completing a
> password reset also clears, since it proves control of the same inbox and
> replaces the password. A magic link does not clear it (see
> `POST /auth/magic-link/request`). The check sits
> *after* the password comparison deliberately: answering 403 to a wrong
> password would make the status code an account-enumeration oracle, whereas
> here it reveals nothing a successful login would not have. Accounts created
> before verification shipped are backfilled as verified by migration
> `j3e4f5a6b7c8`.

```json
{ "identifier": "you@example.com or username", "password": "…" }
```
*(Accepts either `identifier` or legacy `email`).*

A correct password for an account deleted within the 30-day window reactivates
it, unless the account has 2FA. Then the response is `requires_2fa: true` with a
pre-auth token and the account stays deleted: reactivation waits for a valid
code at `POST /auth/2fa/verify`. Past the window the answer is the generic 401.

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

### `POST /auth/2fa/enable` → 200 `Enable2FAResponse`

`{"current_password": "…", "code": "123456"}` - a TOTP only. Confirms the secret handed out by
`/2fa/setup` and turns the second factor on. **Both** credentials are required:
without the password an access token alone could bind an attacker's
authenticator to an account that had none, locking the owner out rather than
merely reading their data. **400** on a wrong password, on a wrong code, or when
no setup was initiated. A wrong password counts on the password tally and a
wrong code on the code tally, each 5 → 15-minute lock, and a locked tally
answers 400 with "locked" in the detail. The code that enables 2FA is spent: it
cannot sign in within its 30-second step. On success every *other* session is
revoked and the account owner is emailed. On the strict 5/min auth budget.

```json
{ "message": "2FA successfully enabled", "recovery_codes": ["abcde-fghjk", "…"] }
```

`recovery_codes` is the set of ten single-use codes (`xxxxx-xxxxx`, Crockford
base32), written in the same commit as the flag. This response is the only time
they are sent; the server keeps an HMAC of each and nothing else
(`docs/SECURITY.md`, "Recovery codes").

### `POST /auth/2fa/disable` → 200

`{"current_password": "…", "code": "123456"}`, where `code` is a six-digit TOTP
**or** a recovery code (as `/2fa/verify` takes it). Clears `totp_secret` and
`is_totp_enabled` and deletes the recovery-code set in the same commit, so the authenticator entry stops working and `/2fa/setup`
becomes available again — this is the only supported way to move to a new
authenticator. Same credential rules, lockout behaviour, session revocation,
notification and rate budget as `/2fa/enable`. **400** with "2FA is not enabled"
when it is already off; that state error does *not* count toward the lockout,
since it refuses every caller equally. Disabling with a recovery code also
sends the used-code notification (0 remaining).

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

`code` is a six-digit TOTP **or** a recovery code. Six digits are always
checked as a TOTP; anything else must be at most 16 raw characters that
normalise (whitespace and `-` dropped, lowercased, `o`→`0`, `i`/`l`→`1`) to ten
Crockford base32 characters, else **422** - before the pre-auth token is spent
or the code tally touched; the body is FastAPI's standard validation detail,
echoing only the caller's own rejected input. A recovery code shares the code
tally: a wrong or already-spent one is **400** `"Invalid 2FA code"` and counts,
and a locked account refuses even a valid one. A code that passes is spent
(single-use), the sign-in is audited as method `2fa_recovery_code`, and the
owner is emailed how many codes remain.

An account deleted within the 30-day reactivation window is accepted here
only when the pre-auth token's `via` claim is `"password"`, and is reactivated
only once the code passes (`deleted_at` cleared, `is_active` set); a wrong code
leaves it deleted. A pre-auth token from `POST /auth/magic-link/verify`
(`via: "magic_link"`), or one with no `via`, cannot reactivate a deleted
account: **400**, and it stays deleted. An inactive account that was never
deleted is still refused with **400**. The response shape is unchanged.

### `POST /auth/2fa/recovery-codes` → 200 `RecoveryCodesResponse`

`{"current_password": "…", "code": "123456"}` - a TOTP only: a recovery code is
**422**, so one leaked code cannot mint a set its holder knows. Deletes the
account's recovery codes, used or not, and returns a fresh set of ten:

```json
{ "recovery_codes": ["abcde-fghjk", "…"] }
```

Same order and tallies as `/2fa/disable` - password (password tally), state,
code (code tally), mutate, notify. **400** on a wrong password, a wrong code, a
locked tally, or `"2FA is not enabled"` (which does not count). Every other session
is revoked, as on enable and disable - a session minted with a leaked code must
not outlive the set - while the caller's own stays. The response carries
`Cache-Control: no-store` (so does `/2fa/enable`'s). The owner is emailed that the codes
were regenerated; the mail carries no code. On the strict 5/min auth budget.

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

A magic-link request for an active account that has never confirmed its address
(`email_verified_at IS NULL`) sends no magic link. It mails a "finish setting
up" link instead (`send_account_setup_email`), which is a password-reset token -
the same `password_reset` type, `one_time_tokens` purpose and 15-minute TTL as
forgot-password - pointing at the existing `#reset_token=` page. Redeeming it at
`POST /auth/reset-password` confirms the address and replaces the sign-up
password, which a magic link would otherwise have vouched for without anyone
proving it (account pre-hijacking; `docs/SECURITY.md`, "A redeemed reset link
confirms the address; a magic link does not"). The response is the same generic
200, and the branch does the same work: one token insert, one commit, one
background mail.

`POST /auth/magic-link/verify` refuses a never-verified account with **400**
("Finish setting up your account first: request a new sign-in link and follow
it to choose a password."). It issues no tokens and leaves `email_verified_at`
unset, so a magic token minted before this branch existed cannot sign in or
confirm such an account either. Verified accounts behave as before, including
the 2FA challenge.

The mailed magic-link token carries a `hint` claim: the account's full
address, with an internationalised domain in its ASCII (punycode) form so a
look-alike domain cannot pass for the real one. It was masked at first, and
every mask was impersonable - it hides the length, so an attacker who knew the
victim's address registered `raXXXXev@gmail.com` and got `rajeev@gmail.com`'s
hint. The full address hides nothing worth hiding: the token reaches only that
inbox, or the attacker who minted it for their own account. It appears in no HTTP response, so the request's single generic 200 is
unchanged. The SPA reads it, without verifying it, to label a "Finish signing
in?" confirmation before it calls `/auth/magic-link/verify`, which closes login
CSRF through a link minted for someone else's account (`docs/SECURITY.md`, "A
magic link asks before it signs in"). Verification ignores the claim, and a
token minted before it existed still redeems.

### `POST /auth/reset-password` → 200

`{"token": "…", "new_password": "…"}`. In order: verify and burn the one-time
token → HIBP breach check → reuse check against the current hash plus the last
5 in `password_history` (the current hash is left out while the account is still
unverified: nobody has vouched for the sign-up password, so a registrant
finishing setup may choose it again) → archive the old hash → set the new one → clear lockout
→ **confirm the address if it was still unverified** → revoke all refresh
tokens, end sessions and void pending one-time tokens → email a security
notification.

The confirmation step is there because the link was mailed to that address and
has just been redeemed, which is the same proof clicking the verification link
gives, and the reset has just replaced the password. Without it a reset could
report success and still leave the caller unable to log in, which reads as the
new password not having taken. This is also how a never-verified account
finishes setup after asking for a sign-in link.

### `POST /auth/change-password` → 200

`{"current_password": "…", "new_password": "…"}`. Same pipeline as above, with
the current password verified first instead of a token. **400**
`"Incorrect current password"` when it does not match. The check counts on the
password tally exactly as login does - five misses lock it and a locked tally
answers **400** "Account is temporarily locked…" - and the route is on the
strict 5/min auth budget. Neither was true before, so a stolen access token
could guess at the password about a thousand times a minute.

A wrong current password is a **400** on all five routes that re-check one
(this, delete-account, 2FA enable/disable and recovery-code regeneration), never a 401. `authenticatedFetch`
reads every 401 as an expired bearer, rotates the refresh token and re-sends the
same body, so a 401 here spent a rotation per typo and, on the 2FA routes,
counted each typo twice toward the lockout. 403 would be worse: the client
treats it as a refused credential and signs the visitor out.

### `DELETE /auth/account` · `POST /auth/delete-account` → 200

`{"current_password": "…", "confirmation_phrase": "DELETE"}` (case-insensitive,
trimmed). Soft delete: `deleted_at` set, `is_active` cleared, all tokens
revoked. Signing in within 30 days automatically reactivates the account - for
a 2FA account, only once the code passes at `/auth/2fa/verify`; after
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
| Concurrent streams | ≤ `CHAT_MAX_CONCURRENCY` (8) | semaphore |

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
`converse_stream`. `max_tokens` 4096 (the stream and `/chat/summarize` alike), `temperature` 0.7. A verified session id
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

Each route is gated by `require_permission(p)` (`server/auth/dependencies.py`,
ADR-037): the configured admin, or a superuser the admin granted that
permission. `overview`, `funnel`, `locations` and `llm` take `owner_analytics`;
`errors` takes `client_errors`; `ip-activity` takes `visitor_ips`. A missing
permission is 403 `"Not permitted."`, the same body whichever it is. An
explicitly empty `ADMIN_EMAIL` denies both roles; unset, it defaults to
`inboxtorj@gmail.com` (`docs/CONFIGURATION.md`). Account management remains
configured-admin-only through `require_admin`.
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
| `GET /admin/analytics/overview` | Session and distinct-IP counts, `active_sessions` (live now), device split, event mix, a daily event series. Optional `compare` (bool, default `false`; the `/admin` dashboard sends `true`) adds `previous: {sessions, distinct_ips, events}` over the window of equal length that ends where this one starts (half-open, so a row at the boundary counts once, in the current window); without it the payload has no `previous` key. The public twin `/analytics/app/overview` ignores `compare` and never returns `previous` |
| `GET /admin/analytics/funnel` | Cross-session path funnel and transition edges (`limit` 1–25, default 10) |
| `GET /admin/analytics/locations` | Visitors by stored place: `total_visitors` (distinct addresses of anonymous sessions in the window), `located_visitors` (those with a stored country) and `locations`, one `{city, region, country, country_code, visitors, sessions}` row per place ordered by `visitors` (distinct addresses) descending (`limit` 1–100, default 25; it cuts rows, never the two totals). Reads `ip_locations` joined to `user_sessions` on `ip_address` and makes no GeoJS request: only an address already looked up for `ip-activity` has a location, and a stored row with no country counts as not located. Anonymous sessions only (ADR-015); the payload never carries an address. The public twin `/analytics/app/locations` refuses a window under 7 days (`APP_LOCATIONS_MIN_DAYS`, rolling or custom, counted inclusively) with 422; this route takes any window |
| `GET /admin/analytics/llm` | Bedrock tokens, cache-hit rate, mean latency, and a per-model breakdown |
| `GET /admin/analytics/ip-activity` | One row per IP address that opened an anonymous session in the window: `first_seen_at` (all time), `last_seen_at`, `is_new`, `sessions`, `live`, `devices`, `events`, `share`, `sign_ins` (in the window), `last_sign_in_at`, `is_loopback`, `location` (`{city, region, country, country_code}`, each a string or `null`, or `null` when there is none: looked up server-side from GeoJS for the page's public addresses not yet stored in `ip_locations`, in one batch request with a 3 s timeout; private, loopback and unparseable addresses always get `null`, and a failed lookup gives `null`, never an error). Optional `q` (an IP prefix, `[0-9A-Fa-f:.]`, ≤ 64), `sort` (`last_seen` default, `first_seen`, `sessions`, `events`), `offset` 0–1,000,000, `limit` 1–100 (default 25) |
| `GET /admin/analytics/errors` | Client errors grouped: `total` (every `client_error` event in the window, including those in groups past the cap) and `groups`, at most 50 `{name, message, path, count, sessions, last_seen, stack_head}` rows, one per distinct (`name`, `message`, `path`), ordered by `count` descending then `last_seen` descending. `sessions` is distinct sessions that reported it; `stack_head` comes from the group's newest report. Window parameters only (`days` or `start_date`/`end_date`, as above); no `limit`. No public twin: `/analytics/app/errors` does not exist (404) |

The four aggregates - overview, funnel, locations and llm - are also served at
`GET /analytics/app/{overview,funnel,locations,llm}` **without authentication**
(no login required) for the SPA's Activity → App activity tab. Funnel and llm
are the same handler registered on both routers with a different gate, so their
parameters and payload are identical and cannot drift. Overview's and locations'
twins are thin wrappers that call the same handler: `app_overview` forces
`compare` off, so it never returns `previous`; `app_locations` takes only a
rolling `days` that is a whole number of weeks (a multiple of
`APP_LOCATIONS_MIN_DAYS`, 7; default 28, where the other twins default to 30)
and answers 422 for any other `days` and for any `start_date`/`end_date`,
before the report runs, so no two public windows differ by less than a week
(weekly audit 20261122-S1). Otherwise it returns the same payload. They sit outside `/admin` on purpose:
the generated `/admin` matrix holds every `/admin` route to the admin or its
one permission. `ip-activity`
and `errors` have no such twin. Being public, the twins answer from an in-process cache: each
report is computed at most once a minute per set of query parameters - window
and `limit` - (at most 64
answers held), so their figures can be up to 60 s old; errors are never cached.
The `/admin` routes are not cached.

A session is **live** when `is_active` is set *and* its `last_active_at`
heartbeat is within `LIVE_WINDOW_SECONDS` (180 s, three missed 60 s beats) - a
tab closed without `/end` reaching the server leaves the flag set for good. The
overview's `active_sessions` and the IP endpoint's `live` share that one test
(`_is_live` in `analytics_routes.py`).

The IP endpoint counts only anonymous sessions (`user_sessions.user_id IS
NULL`, ADR-015) started in the window. The overview's `distinct_ips` counts
every session, signed in or not, so for the same window `total_ips` can be lower
than it, never higher. `first_seen_at` is the earliest session ever recorded
from the address, so a returning address never reads as new;
`ix_user_sessions_ip_started` serves it. `is_new` means first seen within the
last 7 days (`NEW_IP_DAYS`), or within the window if that is shorter. Sign-ins come from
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

`GET /admin/analytics/errors` reads the `client_error` rows of
`user_activity_events` (written by `error-handler.js` through the ordinary event
routes) and groups them in one windowed statement served by
`ix_events_created_type`. Each `event_data` field is visitor-supplied text, so the
server cuts it **before** grouping - `name` to 100 characters, `message` to 300,
`path` to 256, `stack_head` to 1000 (`CLIENT_ERROR_CAPS`) - and two reports that
differ only past a cap are one group; a missing field reads as `""`. Ties after
`count` and `last_seen` break on name, message and path, so the order is stable.
An empty window answers `{total: 0, groups: []}`. Errors: 401 without a token,
403 for a signed-in account that is neither the configured admin nor a
superuser holding `client_errors` (and for every caller when `ADMIN_EMAIL` is
empty), 422 for an invalid window
(`days` outside 1–365, a half-given, reversed, future or over-365-day custom
range). Stack traces and paths are owner diagnostics, not an aggregate, which is
why the route has no `/analytics/app` twin and the App activity tab neither asks
for nor draws it.

## Admin user management 🔒

These routes require the configured admin (`require_admin`); no permission
opens them:

| Route | Returns or changes |
| :--- | :--- |
| `GET /admin/users` | Allowlisted fields: identity, `role`, a derived `status` (`deleted` > `inactive` > `unverified` > `locked` > `active`), `is_totp_enabled`, `locked_until` (the later lock, only while in force), `live_sessions` (unrevoked, unexpired refresh tokens), `superuser_granted_at` and `permissions` (held right now, canonical order: all five for the admin, `[]` for a user). Optional `search` (case-insensitive over email and username; `%` and `_` are literal), `role` (`admin`, `superuser`, `user`), `permission` (one of the five; accounts holding it, the admin included - `permission_condition()`; an unknown value is 422), `status`, `offset` 0–1,000,000, `limit` 1–100 (default 25) |
| `PUT /admin/users/{user_id}/permissions` | Replaces the account's whole permission set: `{"permissions": [...]}`, at most the five values, no extra field. Returns `{user_id, role, superuser_granted_at, permissions, changed}`. None → some makes it a superuser (sets `superuser_granted_at`); some → another some keeps that date; some → none (`[]`) revokes it. A set equal to the stored one writes nothing and returns `changed: false`. 422 for an unknown or repeated value; 404 for an unknown id; 409 for the configured admin, and for a non-empty set on an unverified, inactive or deleted account. An empty set is always allowed for anyone else |

The list includes soft-deleted rows. Password hashes, TOTP secrets and
counters, the lockout tallies and token data are never serialized. The `role`
filter is `role_condition()`, the SQL mirror of `resolve_role()`, and a test
checks the two agree. Each real change writes one `audit_events` row in the same
transaction - `admin_superuser_granted`, `admin_superuser_permissions_changed`
or `admin_superuser_revoked` - with actor, subject, IP address, user agent and
`details` `{previous_role, new_role, previous_permissions, new_permissions}`.
After the commit, removing `hunter` runs the Hunter lifecycle (paused, nothing
scheduled, Gmail revoked) and adding it lifts that pause; a change to any other
permission leaves Hunter alone. `PATCH /admin/users/{user_id}/superuser` no
longer exists. Deleting an account clears its grant and every permission (with
its own audit row), so reactivating it within 30 days signs back in as `user`. Effective roles are
resolved from the live user row on each request, so a change takes effect on
the target's next request.

## Admin logs 🔒

The admin page's Logs tab (`frontend/js/admin-logs.js`) reads the server's
recent logs through one route, `server/routes/admin_log_routes.py` →
`server/services/log_service.py`. Its guard is tier 1, `require_admin`: the
configured admin only, so a superuser gets 403 whatever it holds.

### `GET /admin/logs` 🔒 → 200

Vector appends every journald and log-file line to the Valkey list `logs:list`
with `RPUSH` (`deploy/vector/vector.yaml`), so the newest entry is at the
**tail**. The service reads tail-first, in chunks of 200, and returns entries
**newest first**. A request examines at most 5,000 entries (`SCAN_BUDGET`), so a
filter that matches nothing cannot walk the whole buffer. The store is reached
through `LOGS_REDIS_URL` (`docs/CONFIGURATION.md#admin-logs`), under one
`LOGS_REDIS_TIMEOUT_SECONDS` deadline per request.

| Param | Type | Default | Notes |
| :--- | :--- | :--- | :--- |
| `service` | `fastapi` \| `httpd` \| `alembic` \| `worker` \| `system` \| `all` | `all` | Only entries from this service |
| `level` | `DEBUG` \| `INFO` \| `WARNING` \| `ERROR` \| `CRITICAL` \| `ALL` | `ALL` | Minimum severity |
| `query` | string, ≤ 200 | – | Case-insensitive substring of the message, host, request id or `raw` JSON |
| `request_id` | string, `^[A-Za-z0-9-]{1,64}$` | – | Exact match |
| `limit` | int, 1–200 | 100 | Max entries returned |
| `before` | string, ≤ 128, `^\d{1,12}\.[0-9a-f]{16}$` | – | A `next_cursor` from an earlier page: the next **older** page |
| `after` | string, ≤ 64, `^[0-9a-f]{16}(-\d{1,6})?$` | – | An entry `id`: only entries **newer** than it (live tail) |

The cursor is `"<head index>.<entry id>"` and is minted by the server; treat it
as opaque. An entry `id` is the first 16 hex characters of the SHA-1 of the
entry's bytes, with a `-n` suffix on byte-identical repeats within one response,
so it survives the head being trimmed between requests.

**422** for an unknown `service` or `level`, a `limit` outside 1–200, a `query`
over 200 characters, a `request_id`, `before` or `after` that fails its pattern,
and for `before` and `after` together (`"Pass either before or after, not
both."`).

**Response** (`AdminLogsResponse`, `server/schemas/admin_logs.py`):

| Field | Meaning |
| :--- | :--- |
| `status` | `connected`, `empty`, `unconfigured` or `error` (below) |
| `detail` | One of the fixed strings below when `status` is `error` or `unconfigured`, else `null` |
| `key` | Always `logs:list` |
| `total_buffered` | Entries in the list now |
| `scanned` | Entries examined for this response |
| `oldest_scanned_at` | Timestamp of the oldest examined entry that has one |
| `has_more` | Older entries exist beyond the oldest one examined |
| `next_cursor` | Pass as `before` for the next older page; `null` when `has_more` is false |
| `gap` | Live tail only (see below) |
| `summary` | Newest page only: `[{service, warnings, errors}]` over the newest 1,000 entries, unfiltered; `errors` counts `ERROR` plus `CRITICAL` |
| `summary_scanned` | Entries the summary was counted over |
| `logs` | `[{id, timestamp, service, level, message, host, request_id, raw}]`, newest first. `timestamp` is the source's own time or `null`; `message` and `raw` are redacted (bearer tokens, `Authorization` headers, password/token/secret/cookie values, AWS key ids), and `raw` drops journald noise fields |

| `status` | When | `detail` |
| :--- | :--- | :--- |
| `connected` | The list has entries | `null` |
| `empty` | The list is empty or absent | `null` |
| `unconfigured` | `LOGS_REDIS_URL=off` | `"Log store is switched off (LOGS_REDIS_URL=off)."` |
| `error` | The store could not answer | `"Log store unreachable."`, `"Log store timed out."`, `"Log store rejected the credentials."` or `"Log store returned an error."` |

A store failure is a 200 with `status: "error"`, never a 5xx, and the `detail`
strings are fixed so a failure cannot echo the URL, host or a credential.

**`gap`** is set on an `after` request when the client's view has a hole that
prepending cannot fill: either the `after` entry was not found within the 5,000
entries the request may examine, or more new entries matched than `limit`
holds. Either way the client reloads the newest page. A `before` cursor whose
anchor has been trimmed away returns no entries and no cursor.

**Errors:** 401 without a token, 403 for anyone but the configured admin, 422
as above, and **429** (`"Too many log requests. Try again in a minute."`) past
the route's dedicated budget of 120 requests per minute per IP
(`ADMIN_LOGS_PATHS` in `server/middlewares/rate_limit.py`, under either mount
prefix and outside the general bucket): live tail polls every 3 s and each
request may scan 5,000 entries.

## Admin contact inbox 🔒

The admin page's Inbox tab (`frontend/js/admin-inbox.js`) reads what visitors
sent through [`POST /contact`](#post-contact--post-contact--200).
`server/routes/admin_contact_routes.py` → `server/services/contact_service.py`.
Every route is tier 1, `require_admin`: the configured admin only, so a
superuser gets 403 whatever it holds - the rows are third parties' names, addresses and
messages. A malformed `message_id` is FastAPI's 422; an unknown one is 404
`{"detail": "Message not found."}`. Each `PATCH` and `DELETE` that finds its
row writes an [`audit_events`](DATABASE.md#audit_events) row in the same commit
- `admin_contact_archived`, `admin_contact_unarchived` or
`admin_contact_deleted` - naming the admin as actor, with IP address, user
agent and `details = {"contact_id": "<uuid>"}` only (never the name, address or
message, which the audit log would otherwise outlive). A 404 writes none;
re-archiving an archived row still writes one.

| Route | Request / response |
| :--- | :--- |
| `GET /admin/contact?include_archived=false&limit=50&offset=0` | `include_archived` (default `false`) adds archived rows; `limit` 1–100 (default 50); `offset` ≥ 0. 200 `{total, items: [ContactMessageOut]}`, newest first (`created_at`, then `id`), `total` counting the same filter. `ContactMessageOut` is `{id, name, email, message, status, created_at, delivered_at, archived_at}`, `status` one of `pending`, `sent`, `failed` |
| `PATCH /admin/contact/{message_id}` | `{archived: bool}` - any other key is 422 (`extra: forbid`). Archiving sets `archived_at` (archiving an archived row keeps its first time); `false` clears it. 200 with the item |
| `DELETE /admin/contact/{message_id}` | Deletes the row for good. 204; 404 for an unknown id |

Rows are also deleted 365 days after `created_at` by the `contact-retention`
lifespan task, archived or not.

## Site theme

The site default theme (ADR-033): the admin's palette and light/dark mode, worn
by every visitor who has not chosen their own. `server/routes/theme_routes.py`.

| Route | Guard | Request / response |
| :--- | :--- | :--- |
| `GET /theme` | **Deliberately anonymous** (no auth dependency; the general per-IP rate limit is its guard) | 200 `{mode, primary, secondary, accent, updated_at}` - `mode` is `light`, `dark` or `null` (follow the visitor's system preference), each colour `#rrggbb` lower-case, `updated_at` ISO 8601 - or 200 `{"theme": null}` when no default is saved. Both answers carry `Cache-Control: public, max-age=300` |
| `PUT /admin/theme` | `require_admin` (the configured admin only) | `{mode, primary, secondary, accent}`: `mode` `light`, `dark` or `null`; each colour must match `^#[0-9a-fA-F]{6}$` and is stored lower-cased. Upserts the single row, sets `updated_by`, writes an `admin_theme_updated` audit event, and returns 200 with the `GET` shape. 401 without a token, 403 for anyone but the admin (every superuser included), 422 for a bad colour or mode |
| `DELETE /admin/theme` | `require_admin` | Removes the row, so every visitor falls back to the built-in theme, and writes `admin_theme_reset`. 204, including when no theme was saved (then nothing is written) |
| `GET /admin/theme/presets` | `require_admin` | The admin's saved themes, oldest first (`created_at`, then `id`): 200 `{items: [{id, name, mode, primary, secondary, accent, created_at, updated_at}], limit}`, `limit` being `PRESET_LIMIT` (24). `created_by` is never returned |
| `POST /admin/theme/presets` | `require_admin` | `{name, mode, primary, secondary, accent}`: `name` whitespace-stripped, 1-40 characters, no Unicode category C (control/format) character; `mode` and colours as `PUT /admin/theme`. 201 with one item's shape and an `admin_theme_preset_created` audit event. **409** `{detail, code: "preset_exists", preset_id}` when a theme of that name exists (case-insensitive - `preset_id` lets the client offer to replace it), or `{detail, code: "preset_limit"}` at 24 saved themes. Never touches the published `site_theme` row |
| `PUT /admin/theme/presets/{preset_id}` | `require_admin` | Same body; replaces the named preset's name, mode and colours (a rename to its own name in another case is not a clash) and writes `admin_theme_preset_updated`. 200 with the item; 404 for an unknown id; 409 `preset_exists` when another preset holds the name |
| `DELETE /admin/theme/presets/{preset_id}` | `require_admin` | Deletes it and writes `admin_theme_preset_deleted`. 204, idempotent: an unknown id is also 204 and writes nothing |

The client fetches `GET /theme` after `DOMContentLoaded` and caches it in
`localStorage` (`rj_theme_default`); the admin's Theme tab reads it with
`cache: "no-store"` so it never edits a five-minute-old copy.

---

## Hunter 🔒

Hunter is the job-application copilot for the admin and superusers granted Hunter (ADR-027, ADR-037): a separate page,
`/hunter.html`, over ten routers: `server/routes/hunter_routes.py`;
`hunter_automation_routes.py` (automatic submission: status, consent, pause,
portal automation, and the unschedule and resolve-uncertain moves);
`hunter_discovery_routes.py` (board-polling status, poll-now, and the boards a
user follows);
`hunter_export_routes.py` (the export and the follow-ups); and Phase 3's five -
`hunter_insights_routes.py` (resume experiments and retargeting),
`hunter_network_routes.py` (contacts), `hunter_prep_routes.py` (interview
practice and company briefs), `hunter_sponsor_routes.py` (H-1B / LCA sponsor
data) and `hunter_language_routes.py` (translation and LinkedIn text) - plus
`hunter_ai_routes.py`, a user's own Bedrock API keys (ADR-030). Its tables live in
their own `hunter` schema (`docs/DATABASE.md`), and its threat model is the
"Hunter" section of `docs/SECURITY.md`.

**Automatic submission is a switch, not a route set.** Every route below is
always mounted. The API schedules work for the isolated browser worker that
submits (ADR-028) only while the operator has set `HUNTER_WORKER_ENABLED`
(default `false`), and portal automation (Workday, and Phase 3's experimental
iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud and MyGreenhouse)
additionally needs `HUNTER_PORTAL_AUTOMATION_ENABLED` (default `false`) and the
user's own opt-in and consent per vendor. With the first off, `available_modes` omits `auto_strong`,
`auto_all` and `autonomous`, and approving an application leaves it in `awaiting_submission`
(`adapter_not_available`) for the user to submit. Board polling is not behind
it: the discovery loop has no switch of its own and runs whatever
`HUNTER_WORKER_ENABLED` is set to. The worker calls none of these
routes: it reaches the API process through a Unix-socket secrets broker, which
is not HTTP and is not in the OpenAPI schema.

**Gate.** `require_permission(Permission.HUNTER)` is set once on each Hunter
router, so a route added later inherits it: anonymous → 401, a regular user and
a superuser without `hunter` → 403 `"Not permitted."`, the configured admin and
superusers holding `hunter` → 2xx. Role and permissions are read from the live
user row on every request (ADR-026), and removing `hunter` or deleting the
account pauses Hunter (`account_inactive`), returns every `scheduled`
application to `ready_for_review` and disconnects its mailbox at once. Every
query is scoped to the caller's `user_id`, so another user's id is **404, never
403**.
`tests/backend/integration/test_hunter_access.py` enumerates every
`/api/hunter` path from the OpenAPI schema, so a route without the gate fails
CI.

| Tier | What it takes |
| :--- | :--- |
| **Staff** | `require_permission(Permission.HUNTER)` - the admin or a superuser granted Hunter (the tier keeps its pre-ADR-037 name); every route below that is not marked otherwise |
| **Step-up** | Staff, plus a grant from `POST /hunter/step-up` on the same session, no older than `HUNTER_STEP_UP_MAX_AGE_SECONDS` (default 300). One grant authorises one action - a reveal, a vault export, a forget, saving a password the user typed, turning an automatic mode on (from a non-automatic one, on the profile or as a search's override) or confirming it, resuming a paused automation, enabling a portal vendor's automation, turning an account's bot access on, or saving your own Bedrock API key - and is spent by it; without one → 403 `step_up_required`. A route that needs one only for some requests checks its other refusals first and spends the grant last |
| **Cookie-bound** | No bearer token. Only the Gmail and Microsoft OAuth callbacks, each bound to the browser that started the flow |

The per-user limits are counted in the database rather than by the per-IP
middleware, because they bound a signed-in user, not an address: link intake
`HUNTER_LINKS_PER_HOUR` (60/hour), reveals `HUNTER_REVEALS_PER_HOUR`
(10/hour), application exports `HUNTER_EXPORTS_PER_HOUR` (10/hour), "poll now"
(one request per search per 10 minutes), and a ceiling of 2,000 contacts per
user. Every Hunter Bedrock call is recorded in the user's daily AI usage
ledger, but since the 2026-10-26 spec no cap refuses one: there is no per-day
limit on practice sessions, briefs, translations or LinkedIn text, and the
daily AI budget (`ai_daily_budget_usd`, floored at
`HUNTER_AI_DAILY_CEILING_CENTS`) only paces the autopilot's background
tailoring. A user with their own Bedrock API key active bills their own AWS
account and skips the ledger (see [Your own AI keys](#your-own-ai-keys)). `POST /hunter/step-up` is on the per-IP auth
budget as well. Error `detail`s are stable codes, not prose, so the page can
branch on them; the automation ones are tabulated under
[Automation codes](#automation-codes).

### Step-up and vault

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `POST /hunter/step-up` | Staff · auth budget | `{password, code?}`, checked under the login lockout tallies; `code` is required when 2FA is on and is a six-digit TOTP only - a recovery code is 422. Marks the calling session (`refresh_tokens.step_up_at`) and returns `step_up_expires_at`. 400 for a wrong password or code; 403 `step_up_required` for a token without a `sid`, or a revoked or expired session |
| `GET /hunter/vault/accounts` | Staff | Portal accounts without any secret material, plus `operator_access_notice`. Each carries `state` (`pending_creation`, `awaiting_verification`, `active`, `needs_attention`, `locked_out`, `user_managed` or `deletion_requested`; a forgotten account is not listed), `bot_access_enabled`, `status_checks_enabled`, `last_status_check_at` and `next_status_check_at` |
| `POST /hunter/vault/accounts` → 201 | Staff; **step-up** for `mode: "import"` | `mode: "import"` seals the password given; `"generate"` makes a 20-character one and returns it once as `generated_password`. LinkedIn and Indeed → 422 `unsupported_portal`; a duplicate → 409 `portal_account_exists`, both checked before the grant is spent; then the caller's own rjasti.com password → 422 `password_reuse_refused`. The step-up comes first so that refusal cannot be used to test guesses at the password. A breached import sets `rotation_recommended`. For an email-code vendor (`oracle`, `mygreenhouse`) an import may carry no password: it spends no step-up, seals nothing, and writes an `active` account with `auth_kind: "magic_link"` and bot access **off** - turning that on is the step-up |
| `POST /hunter/vault/accounts/{id}/rotate` | Staff; **step-up** for `mode: "import"` | Seals a new version and retires the old one, which is purged after 30 days. Rotating to a typed password is held to the same rules as an import |
| `POST /hunter/vault/accounts/{id}/reveal` | **Step-up** · 10/hour | `login_url`, `login_email`, `username`, `password`, with `Cache-Control: no-store`. Audited, and emailed to the account. Over the limit → 429 `reveal_rate_limited`; 404 for an account with no current password, such as one generated for a Workday account the worker has yet to create (neither reveal nor export reads a `pending` secret) |
| `POST /hunter/vault/export` | **Step-up** | A Bitwarden-format CSV attachment, `no-store`, with formula-leading cells neutralised. Audited and emailed |
| `DELETE /hunter/vault/accounts/{id}` → 204 | **Step-up** | Forget: deletes every sealed secret of the account and keeps an emptied tombstone, because applications still point at it. Any lease a worker holds on the account is cleared, and applications waiting on it (`awaiting_verification`, `scheduled`) go back to `awaiting_submission (adapter_not_available)` |
| `POST /hunter/vault/accounts/{id}/bot-access` | Staff; **step-up** to turn on | `{enabled}` → the account. Whether the worker may sign in to the portal with it. Turning it on clears the one-attempt failure counter and returns an account a failed sign-in left in `needs_attention` to `active`; one that timed out or met an unrecognised consent text stays where it is. Turning it off is free. 404 for another user's or a forgotten account; 409 `invalid_transition` for one in `deletion_requested`. The route does not consult `HUNTER_PORTAL_AUTOMATION_ENABLED`; the broker refuses every portal operation while it is off. Bot access alone starts nothing: the worker claims an account's jobs (`account_create`, `account_verify`, `status_check`) only for a user whose own opt-in and unexpired 30-day consent for the account's vendor hold, who is active and not deleted, and whose profile is not paused or admin-suspended - all judged in the claim query - and `account_create` and `status_check` also need this switch on |
| `PATCH /hunter/vault/accounts/{id}/status-checks` | Staff | `{enabled}` → the account. Whether the worker reads the account's Candidate Home on a schedule (`HUNTER_PORTAL_STATUS_INTERVAL_HOURS`, default 12) and records the status changes it finds as suggestions. While `HUNTER_WORKER_ENABLED` is on, the autopilot applies a pending `portal` suggestion at confidence exactly 1.00 only when it moves a portal application (one with a portal account) from the status the suggestion names to `interviewing`, `offer`, `rejected` or `withdrawn` and the state machine allows it; `submitted` and `responded` are never applied, and everything else waits in `GET /hunter/suggestions`. Turning it on for an `active` account makes the first check due now; turning it off clears `next_status_check_at`. A check is claimed only while the account's bot access is on and under the user-side conditions of `bot-access`, so with bot access off a scheduled check never runs. Audited. The 404 and 409 of `bot-access` |

Anything that seals or opens a portal password answers 503
`vault_not_configured` until `HUNTER_PORTAL_KMS_KEY_ID` is set.

### Profile, catalog, answers and resumes

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/setup` | Staff | The Home checklist, read-only - it never creates the profile. `{profile_ready, profile_missing[], active_resume {id, name} or null, resumes, core_answers {answered, total, missing[]}, mail {connected, state, provider}, applications, complete}`. `profile_missing` names, in order, whichever of `legal_first_name`, `legal_last_name`, `contact_email`, `phone_e164`, `country` and `regions` are empty. `resumes` counts non-archived masters; `name` is the label, else the filename. `core_answers` covers the core questions for the profile's regions (13 for US, 7 for GB, 14 with none), counting global-scope answers by key without decrypting; an unanswered special-category question counts as answered, since it declines by default. `complete` = profile ready, a default resume, no missing core answer and at least one application; mail is optional |
| `GET /hunter/profile` · `PUT /hunter/profile` | Staff; **step-up** to turn an automatic mode on | `no-store`. The profile, created on first read: identity and contact fields, `job_checking_enabled` (boolean, default true; master toggle controlling whether Hunter checks or ingests new jobs from mail alerts or board discovery), `jobs_per_day_searches` (1–50, default 10; max new postings per local day from board discovery searches), `jobs_per_day_alerts` (0–50, default 10; max new postings per local day from email job alerts; 0 turns alert capture off), `auto_enrich_enabled` (boolean, default false; automatically enriches `needs_input` LinkedIn jobs in background sweeps), `enrich_batch_size` (1–50, default 20; default batch size for manual auto-fill), `enrich_retry_minutes` (15–1440, default 60; accepted for client compatibility and ignored - enrichment never retries), `apply_mode`, `auto_min_fit_score` (0–100, the floor `auto_strong` and `autonomous` approve at), default rewrite level (0–3), `cover_letter_mode` (`off`, `when_required` or `always`), regions, skills inventory, `follow_up_after_days` (1–60, default 7), daily AI budget ($5.00 to $100.00, default $5.00, with the operator ceiling as its floor; it now only paces the autopilot's background tailoring and refuses no call), and optional output token limits `parse_max_tokens` and `tailor_max_tokens` (1000–32000, or null; default 8000, clamped to [1000, 8192] on System key and [1000, 32000] on own key; ADR-031). The pace is `pace_max_per_day` (1–25), `pace_min_interval_minutes` (15–1440), `pace_active_start_min` (0–1380) and `pace_active_end_min` (60–1440) as minutes into the local day, `pace_timezone` (an IANA zone, up to 64 characters; anything else → 422) and `pace_active_days` (1–127, a weekday bitmask with Monday as bit 0; default 31). With `per_company_cap_30d` (1–5) and `max_open_per_company` (1–10) these decide the slot and the `company_cap` and active-hours refusals at approval; `max_ready_backlog` (1–100) bounds how many applications the autopilot drafts and keeps scheduled, and `ghost_after_days` (7–180) is when a submitted application with no response reads as ghosted. `auto_mode_confirmed_at`, `warmup_remaining`, `paused_at` and `paused_reason` are read-only, and `apply_mode` is one of `copilot`, `review_each`, `review_documents`, `auto_strong`, `auto_all`, `autonomous` or `paused`. `autonomous` (ADR-032) is the one mode whose approvals may carry unconfirmed L3 claims: it auto-approves at or above `auto_min_fit_score` and logs every claim it sends. `available_modes` lists the modes this deployment runs: all seven with the worker enabled, else without `auto_strong`, `auto_all` and `autonomous`. A PUT is refused in this order: an automatic mode without the worker → 409 `phase_unavailable`; an active-hours window that comes out empty once an end the PUT leaves out is taken from the stored profile → 422 `pace_window_empty` (a PUT that sends both ends with the start not before the end fails earlier, in validation, as a generic 422 without that code). Moving to `auto_strong`, `auto_all` or `autonomous` from a non-automatic mode then also needs, in order, a complete profile (the fields `/hunter/setup` names, judged as this PUT would leave them) → 422 `profile_incomplete`; an active resume → 422 `no_active_resume`; `automation_terms_ack: true` → 422 `terms_not_acknowledged`; and last a step-up → 403 `step_up_required`. It records the 30-day consent, and the first time a warm-up of 5 user approvals before the autopilot approves anything itself. Moving between the automatic modes needs none of these checks and leaves the consent as it was |
| `GET /hunter/catalog?regions=` | Staff | The question catalog for comma-separated region codes; `core: bool` marks the core questions for those regions - the same set `/hunter/setup` counts and an application plans when its form's own questions are unknown; without the parameter, the profile's own regions; with neither, every question |
| `GET /hunter/answers` · `PUT /hunter/answers/{question_key}` | Staff | `no-store`. The answer bank. Modes `saved`, `ask` and `decline`; scope `global` or `company:<key>`; a `custom:<slug>` key needs `question_text`. A special-category value is stored only as ciphertext under the answers key and is returned only to its owner (503 `answers_vault_not_configured` without the key) |
| `POST /hunter/documents` → 201 | Staff | Multipart `file`, optional `label` and `activate`. PDF or DOCX up to 900 KB, checked by magic bytes: 415 `unsupported_file_type`, 413 `file_too_large`, 422 for a DOCX with over 1,000 entries or 20 MB uncompressed. Parsed once by Bedrock when a background slot is free, otherwise at the first tailoring |
| `GET /hunter/documents` · `GET /hunter/documents/{id}/file` | Staff | The list, whose items add to the document: `application {id, title, company, status}` or null (tailored copies: the application that sent it, else the one using it); `state` - `draft`, `approved` or `sent`, tailored copies only, null otherwise; `tailored_count` (masters); `deletable`; and `delete_blocked` - `kept_as_record` (locked, or pinned by a submitted or approved application), `has_kept_copies` (a master with such a copy) or null. Both come from the same rule `DELETE` applies. Upload, rename and activate return the plain document without these. One file as an attachment, `private, no-store`, `nosniff` |
| `PATCH /hunter/documents/{id}` | Staff | `{label}`, stripped, then 1–120 characters (a blank label → 422). Masters only: a tailored copy → 409 `not_a_master`; a locked master → 409 `document_locked`; someone else's → 404. Returns the document |
| `PATCH /hunter/documents/{id}/target-title` | Staff | `{target_title}`, stripped, then 1–200 characters. Renders a tailored copy again with this line under the name, and brings the package hash of the application that uses it up to date, so an approval names the new file. The application's `version` goes up by one. 409 `not_a_tailored_resume` for a master, `document_locked` for an approved or sent copy, also one approved meanwhile, `document_not_structured` for one without sections, `invalid_transition` while the application is being tailored again, `version_conflict` when it changed meanwhile. Returns the document |
| `POST /hunter/documents/{id}/activate` | Staff | Makes a master the one active master, in one transaction |
| `DELETE /hunter/documents/{id}` → 204 | Staff | Takes its unlocked tailored copies with it and clears references from searches and unapproved applications; a job in `ready_for_review` or `needs_input` whose draft is deleted moves back to `queued` (an event with `via: document_deleted`). Deleting the default resume leaves none active. 409 `document_in_use` when the list says `deletable: false` |
| `GET /hunter/searches` · `POST /hunter/searches` → 201 · `PATCH` / `DELETE /hunter/searches/{id}` | Staff; **step-up** to turn an automatic override on | Saved search criteria, and the public job boards discovery polls for new matches - only while the search is not paused and the user's Hunter profile is neither paused nor admin-suspended, so pausing automation stops board discovery too. `criteria` adds `boards` (up to 50 of `{ats, token, region}`: `ats` is `greenhouse`, `lever` or `ashby`; `token` 1–100 letters, digits, `-` or `_`, starting alphanumeric, lower-cased for Greenhouse and Lever; `region` is `global` or `eu`, and only Lever accepts `eu`: a Greenhouse or Ashby board with any other region → 422; duplicates collapse), `hide_ghost` (default true), `require_salary` (default false) and `require_sponsor` (default false: with sponsor data loaded, a discovered posting whose company has no `exact` or `likely` sponsor match is `filtered_out (sponsor_unknown)`; with none loaded it does nothing - see [Sponsor data](#sponsor-data)) and `scope` (`listed`: only the boards the search names; `known`: those and every board the user follows unmuted - see `POST /hunter/boards`; `all`: as `known`, the board directory sweep being Phase C) and `use_search_api` (default false: also look the search up once a local day on the paid keyword search, ADR-034 Phase D, while the operator has it on; a search with no role is never sent). A stored row without them reads with those defaults; one without `scope` reads `listed` when it names boards and `known` when it names none. A write stores `criteria_version` 3, and version 1 and 2 rows still parse. `boards` takes the three form vendors only: a Workday career site is followed through `POST /hunter/boards`, never listed here. `poll_interval_minutes` is 60–1440, default 360 (a board polled for several searches uses the shortest); `max_new_per_day` is an optional daily intake cap on captured jobs for this search (1–50, or `null` for uncapped; on `PATCH`, sending `null` clears the per-search cap); `PATCH` takes `paused`. An `apply_mode_override` of `auto_strong`, `auto_all` or `autonomous` needs the worker (409 `phase_unavailable`) and a live automation consent (422 `terms_not_acknowledged`), and setting an automatic override on a search that did not already have one spends a step-up, last. 409 `search_name_taken`; 422 `master_document_not_found` |

### Intake and applications

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `POST /hunter/links` → 201 | Staff · 60/hour | `{url, title?, text?, apply_href?, via}` from a paste, the share target, the bookmarklet or the browser extension (`via: "extension"`, which reaches this route through the share target, never by itself - ADR-029). Normalises and classifies the link to a canonical key; a link Hunter already has → **200** with the existing application's status (a LinkedIn or Indeed link the employer match aliased (ADR-034) follows `duplicate_of_id` one hop, so it returns the application now on the employer's posting). An `apply_href` is kept as the posting's apply link only when it leads to a known ATS or stays on the shared link's host. The job description is fetched only from the allowlisted ATS hosts (`docs/SECURITY.md`); LinkedIn gets one guest GET (whose offsite apply link, when it classifies to a known ATS or portal, is parsed and kept as the apply link, rebuilt from the classified link - never fetched or followed), Indeed is never fetched, and either can land in `needs_input` for pasted text. Over the limit → 429 `link_rate_limited` |
| `GET /hunter/postings` | Staff | Postings with their fit score and its reasons |
| `GET /hunter/applications?status=` · `GET /hunter/applications/{id}` | Staff | The list (an unknown `status` → 422 `unknown_status`) is the Kanban board's data: up to 500 applications, most recently changed first, and `counts` per status over all of the user's applications. Each item carries `allowed_moves`, the targets of the board's "Move to" menu (see `…/move`), `company_key`, the per-company key the review card uses for its contact count and sponsor chip, and `source` (`link`, `board`, `search`, `mail_alert`) and `source_kind` (`paste`, `share_target`, `bookmarklet`, `extension`, `job_alert`, `board_poll`, `employer_match`, or `search_api` with `source` `search` for a job the paid keyword search found), how the job entered the pipeline, copied from the posting and each `null` when unknown. The employer match (ADR-034) adds three optional fields, also on `GET /hunter/postings` items: `employer_match_state` (`unchecked`, `matched`, `duplicate`, `late`, `no_board`, `no_match`, `ambiguous`; set on LinkedIn and Indeed postings), `employer_target` (the employer ATS found, on an aliased or `late` posting) and `found_on` (the original `linkedin` or `indeed` target, on a posting the match created). One application comes with its posting, package (whose `verification` carries `coverage`, the same six keys as the tailor response's, or `null` when the document has none), diff, answers plan, events (each `{event_type, …, details}`; `details` is `null` except on `auto_approved`, where an `autonomous` approval carries `autonomous: true` and `unconfirmed_claims` - up to 200 `{id, text, reason}`, `text` and `reason` each at most 500 characters), `executor` (`user`, `form_bot` or `portal_bot`), `scheduled_at`, `allowed_actions` (which can include `unschedule`, `resolve_uncertain`, `undo` - exactly when `…/undo` would succeed - and `reopen` - for a `skipped`, `failed`, `rejected` or `withdrawn` application with any `allowed_moves`) and `allowed_outcomes` - the outcomes the state machine allows from the current status (`outcome` is in `allowed_actions` exactly when this is non-empty). Each diff item carries `section_label`, computed when read from the tailored resume: `Summary`, `{title} · {employer}` (else `Experience {n}`) or `Project · {name}` (else `Project {n}`) |
| `POST /hunter/applications/{id}/tailor` | Staff · AI usage | `{rewrite_level?, master_document_id?, jd_text?, version?}`. Builds the package: the tailored resume, verified for its level, plus the answers plan. From Applying (`awaiting_submission`, `awaiting_verification`) it first moves the application back to `ready_for_review`, clearing the approval as `unschedule` does, so the new package is reviewed again. Output the verifier rejects builds nothing and parks the application in `needs_input` (`tailoring_rejected`). At levels 1-3 the tailored document's `verification` carries `coverage` (`supported`, `covered`, `in_bullets`, `missing`, `score`, `bullet_score`). At requested levels 2-3 it also carries `tailoring` (`requested_level`, `applied_level`, `fallback_reason`: `null` on model success, or `model_failed`, `invalid_answer`, `failed_verification`, `coverage_floor` on fallback to L1; `jd_sha256`, `jd_truncated`: `true` when the job description text exceeded 30,000 characters). 409 `no_master_resume`; 429 `ai_budget_exhausted`, or `ai_busy` when the Bedrock slots are taken; 502 `tailoring_failed` when the model call or its output's shape fails |
| `POST /hunter/applications/{id}/fetch-jd` | Staff | Re-attempts fetching the job description for a stalled application in `needs_input` (`jd_text_required`) using the posting's URL and the allowlisted ATS/guest fetchers. On success (`status: "ok"`), stores `posting.jd_text`, `posting.jd_sha256`, re-scores fit, clears `block_reason` and transitions the application to `queued` (actor `user`). If the site blocks automated retrieval or yields text under 100 characters, returns `status: "blocked"` with reason and message without altering application status. 404 for another user's application |
| `POST /hunter/applications/{id}/approve` | Staff | `{package_sha256, accepted_claims[], version?}`: the hash of the package as reviewed, and a tick for every unverified L3 claim. 409 `snapshot_mismatch` or `l3_claims_unacknowledged`. The approval locks the document and then hands the submission on, by the effective mode (the search's `apply_mode_override`, else the profile's; `paused` while paused; `review_each` for an automatic mode whose consent lapsed). With the worker enabled and `review_each`, `review_documents`, `auto_strong`, `auto_all` or `autonomous`: `scheduled` at the pace's next slot (`scheduled_at`) for an employer-hosted Greenhouse, Lever or Ashby form (`executor` `form_bot`) or, with that vendor's portal automation available, a portal application (Workday, iCIMS, SuccessFactors, Taleo or Oracle) whose portal account is `active` with bot access on (`portal_bot`) - an Oracle account, which signs in by mailed code, is written `active` (`magic_link`, no secret) on the spot; `awaiting_verification (portal_account_pending)` for an application on a vendor that creates accounts when its account is still to be created (approval writes it, with a generated password) or verified; `awaiting_submission (company_cap)` when the pace refuses for the company's caps (`adapter_not_available` for an empty active-hours window). Anything else - the worker off, `copilot`, a pause, a LinkedIn, Indeed or embedded form, a portal vendor whose gate is closed - is `awaiting_submission (adapter_not_available)`, for the user to submit. Under an automatic mode each approval counts down `warmup_remaining` |
| `POST /hunter/applications/{id}/employer-switch` | Staff | `{version}` → the application detail. Moves a **late** LinkedIn or Indeed application - `ready_for_review`, never approved or clicked, whose posting's `employer_match_state` is `late` - onto the employer's own posting the match recorded (ADR-034), back to `queued` (actor `user`) with `package_sha256`, `answers_plan` and `unverified_claims` cleared, so it is tailored again for the employer's form; the LinkedIn posting becomes an alias. Anything else → 409 `invalid_transition`; a stale `version` → 409 `version_conflict`; the employer's job could not be read → 503 `employer_unreadable` (nothing changes); another user's id → 404. In Autonomous mode the match pass makes the same switch itself, as actor `system` |
| `POST /hunter/applications/{id}/applied` | Staff | "I applied" → `submitted`: pins the exact locked document and seals the answers sent (503 `answers_vault_not_configured` without the answers key) |
| `POST /hunter/applications/{id}/outcome` · `POST /hunter/applications/{id}/skip` | Staff | Records an outcome, or skips (the skip event carries `via: "skip"`, so `…/undo` can reverse it). An outcome never makes a board correction: an outcome the state machine does not allow → 409 |
| `POST /hunter/applications/{id}/unschedule` | Staff | `{version?}` → the application. `scheduled` → `ready_for_review`, clearing the approval (snapshot hash, `approved_at`, `approved_by`, `scheduled_at`; `executor` back to `user`) and writing an `unscheduled` event; approving again schedules afresh. Any other status, `submitting` above all, where the worker already holds the lease → 409 `not_scheduled` |
| `POST /hunter/applications/{id}/resolve-uncertain` | Staff | `{outcome, version?, note?}` (`outcome` is `submitted` or `not_submitted`; `note` ≤ 500 characters) → the application. For a `submit_uncertain` one, where Hunter clicked submit but could not confirm it, the user says which happened; nothing automatic ever leaves that status. `submitted` seals the locked document and the answers sent, as "I applied" does (503 `answers_vault_not_configured` without the answers key). `not_submitted` returns it to `ready_for_review` with the approval cleared (as `unschedule` clears it), `submit_clicked_at` cleared and its attempts reset; `first_click_at` stays set, so the autopilot never approves that application again and only a user approval sends it again. Any other status → 409 `not_uncertain` |
| `POST /hunter/applications/{id}/move` | Staff | `{to, version?}` (`to` 1–24 characters) → the application: one board move, and never an approval, a schedule or a submission. `to` must be in the application's own `allowed_moves`: `queued` (from `filtered_out`, `ready_for_review` and `needs_input`; clears the approval), the outcomes (`responded`, `interviewing`, `offer`, `rejected`, `withdrawn`) the state machine allows from its status, and `skipped` wherever the user may skip, `submit_uncertain` and `awaiting_verification` included, `ready_for_review` from Applying (`awaiting_submission`, `awaiting_verification`; clears the approval), and the **corrections**: from any post-submission status (`submitted`, `responded`, `interviewing`, `offer`, `rejected`, `withdrawn`) to any other the state machine refuses, `queued` from `skipped` or `failed`, and **un-apply** (`submitted` → `awaiting_submission`) only when the submission was `user_reported` with `submitted_via` `user`. Never `scheduled`, `submitting` or `tailoring`. Corrections are made here only - never by a mail suggestion, `…/outcome` or the worker. A correction clears the timestamp of the outcome it leaves, keeps (or sets) the one it enters, and back in `submitted` re-arms the follow-up unless it was dismissed or both were sent. Un-apply clears the submission record (`submitted_at`, `submitted_via`, the submitted document and its hash, `submission_proof`, `confirmation`, the sealed answers snapshot, `follow_up_due_at`, `follow_up_count`) but keeps the tailored document, its lock and the approval, so "I applied" works again at once. Every move event carries `via: "board"`. Anything else, an unknown status included, → 409 `move_not_allowed`, not 422 |
| `POST /hunter/applications/{id}/undo` | Staff | `{version?}` → the application. Reverses the application's latest event when it is a user `transition` with `via` `board` or `skip`, at most 10 minutes old, whose `to_status` is still the current status and whose pair is in `states.UNDOABLE` (any post-submission pair but un-apply; into `skipped` from `discovered`, `filtered_out`, `needs_input`, `ready_for_review` or `awaiting_submission`; into `queued` from `filtered_out`, `needs_input`, `ready_for_review`, `skipped` or `failed`). It returns to the event's `from_status` with `via: "undo"`, restores the block reason the move cleared (recorded on the move or skip as `details.prior_block_reason`), and applies the correction rules above when the reverse is one. An undo is never itself undoable. Anything else → 409 `undo_not_available`; a stale `version` → 409 `version_conflict`; another user's id → 404 |
| `POST /hunter/enrich` | Staff | `{application_id?, limit?}` (limit 1–50, optional; defaults to profile's `enrich_batch_size`, or 20) → `{processed, enriched, failed, throttled, message}`. Programmatically fetches titles, companies, locations, workplace types, and descriptions from LinkedIn guest endpoints for applications in `needs_input` (or a specified `application_id`), re-scores fit, and transitions them to `queued`. Each application gets one attempt ever (`enrich_attempts` 0 → 1, recorded as an `enrich_attempted` event), at most `HUNTER_ENRICH_PER_HOUR` attempts an hour across all users; the fetch is `postings.fetch_description` with Hunter's own User-Agent, and a missing title or company stays empty. A 999, 429 or 403 counts as the attempt and ends the pass, returning `throttled: true`; a 404 or 410 closes the posting. `enrich_retry_minutes` is accepted and ignored |

Every transition is a compare-and-set on `(status, version)` that writes one
`application_events` row: a stale `version` → 409 `version_conflict`, a move
the state machine does not allow → 409 `invalid_transition`. The statuses
automatic submission adds are `scheduled`, `awaiting_verification` (waiting for
a portal account), `submitting` (the worker holds the lease; no user route
touches it) and `submit_uncertain`. Reaching `responded`, `interviewing`, `offer`,
`rejected` or `withdrawn` by any route ends the application's follow-up
reminders.

### Automation

The status, consent and pause controls for automatic submission. Each route
returns the same `AutomationStatusOut` as `GET /hunter/automation/status`.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/automation/status` | Staff | `no-store`. `worker_enabled` (the operator's switch); `worker_online` and `last_ping_at` (the worker's last ping through the broker, online within 60 seconds); `consent_state` - `ok`, `expiring` (5 days or fewer left) or `expired`, which is also what a user who never confirmed gets - with `consent_expires_at` (null when never confirmed); `paused_at` and `paused_reason`; `warmup_remaining`; `effective_mode` - the profile's `apply_mode`, `paused` while the mode, a pause or an admin suspension says so, and `review_each` for an automatic mode whose consent lapsed; `next_slot`, when the pace next allows a submission (null when the pace refuses or the worker is off); `clicks_today`, the submit clicks in the user's local day. Workday's gate: `portal_automation_offered` (the operator's `HUNTER_PORTAL_AUTOMATION_ENABLED`), `portal_automation_enabled` (the user's own opt-in), `portal_automation_available` (both, plus an unexpired consent), and the consent the user must accept - `portal_consent_text`, `portal_consent_version` and `portal_consent_expires_at`, kept for Workday as in Phase 2. `portal_vendors[]`, Workday first then `icims`, `successfactors`, `taleo`, `oracle` and `mygreenhouse`: `{vendor, label, applies (false for MyGreenhouse, which only reads statuses), experimental, enabled, available, consent_text, consent_version, consent_expires_at, autonomous_enabled, autonomous_consent_text, autonomous_consent_version, autonomous_expires_at}` - each vendor's own consent wording and the version `PUT /hunter/portal-automation` expects back, then the Autonomous account-creation opt-in (ADR-034): whether it is recorded, its own wording, the version `PUT /hunter/portal-automation/autonomous` expects back, and when it lapses (null without a live one). MyGreenhouse's are `false`, `""`, null and null |
| `POST /hunter/automation/confirm` | **Step-up** | `{automation_terms_ack}`. Refreshes the automatic-mode consent, which lasts `HUNTER_CONSENT_MAX_AGE_DAYS` (default 30), without changing `apply_mode`; the first confirmation also starts a warm-up of 5 user approvals. Refused in order: the worker off → 409 `phase_unavailable`; `automation_terms_ack` not `true` → 422 `terms_not_acknowledged`; no fresh step-up → 403 `step_up_required`. Audited |
| `POST /hunter/automation/pause` | Staff | Always allowed and idempotent: stopping is never the risky direction. Sets `paused_at` with `paused_reason` `user` and returns every `scheduled` application to `ready_for_review` (an `unscheduled` event each). A pause already set for `account_inactive` or `auto_anomaly` keeps its reason |
| `POST /hunter/automation/resume` | **Step-up** when paused | Not paused → the status, no step-up. Paused for `account_inactive`, the account lifecycle's pause, → 409 `paused`. Otherwise clears the pause, audited; clearing an `auto_anomaly` pause - any uncertain submission, or three worker anomalies in a row - restarts a warm-up of 3 approvals |
| `PUT /hunter/portal-automation` | **Step-up** to enable | `{vendor, enabled, consent_version?}`. `vendor` is any registry vendor Hunter applies through - `workday`, `icims`, `successfactors`, `taleo`, `oracle` - or `mygreenhouse` (status checks only); anything else → 422 `unknown_vendor`, checked first. Enabling is refused in order: the operator's switch off → 409 `portal_automation_disabled`; `consent_version` not that vendor's current version (its `portal_vendors[].consent_version`) → 422 `portal_consent_required`; no fresh step-up → 403. It stores the opt-in and the consent - Workday's in `portal_consent_version` / `portal_consent_at` as before, every other vendor's in `portal_automation[vendor]` - which lasts 30 days and stops counting the moment that vendor's wording changes (the version is its date plus 8 hex of the text's sha256). A consent to one vendor is never a consent to another. Disabling is free. Audited |
| `PUT /hunter/portal-automation/autonomous` | **Step-up** to enable | `{vendor, enabled, consent_version?}` → the automation status. "Let Autonomous mode create employer accounts" for one vendor Hunter applies through (`workday`, `icims`, `successfactors`, `taleo`, `oracle`; anything else, `mygreenhouse` included → 422 `unknown_vendor`, checked first). With it, Autonomous mode approves that vendor's jobs itself and creates their portal accounts, at most `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` new accounts in any rolling 24 hours. Enabling is refused in order: the operator's switch off → 409 `portal_automation_disabled`; the vendor's own portal automation not available (its opt-in off or its consent lapsed) → 409 `portal_automation_off`; `consent_version` not that vendor's `autonomous_consent_version` → 422 `portal_consent_required`; no fresh step-up → 403 `step_up_required`, spent last. The opt-in lasts 30 days, stops counting when its wording changes, and is dropped when the vendor's portal automation is disabled or re-enabled after its consent lapsed. Disabling is free. Audited as `hunter.portal.autonomous_changed` |

The vault's `bot-access` and `status-checks` switches are under
[Step-up and vault](#step-up-and-vault).

### Discovery, follow-ups and export

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/discovery/status` | Staff | `no-store`. `{items[]}`, one per saved search by name: `{search_id, name, paused, boards, last_polled_at, next_poll_at, last_error, found_last_24h, found_today, daily_cap, last_matched_at}`. `boards` counts the boards the search names; `last_polled_at` is the latest poll of any, `next_poll_at` the earliest upcoming one among boards not disabled; `last_error` is `board_disabled` (ten failures in a row), `board_http_error` (the vendor answered with an error status), `board_unreachable` (it did not answer) or null; `found_last_24h` counts the postings board polling created for the search in the last day; `found_today` counts postings created for this search in the current local day, against `daily_cap` (the per-search cap or null). `employer_match {enabled, matched_7d, pending, late, unmatched}` counts the caller's LinkedIn and Indeed postings for the employer match (ADR-034): `enabled` is `HUNTER_EMPLOYER_MATCH_ENABLED`; `matched_7d` moved to the employer's ATS in the last 7 days; `pending` not checked yet, or `no_match` with checks left; `late` found but already tailored (waiting for `…/employer-switch`); `unmatched` `no_board`, `ambiguous` or `no_match` with its 3 checks spent, which stay for the user to submit. `known_boards[]` lists the boards the caller follows, newest first, at most 500, each a `BoardOut` as `POST /hunter/boards` returns it. `search_api {enabled, calls_today, cap}` is the paid keyword search (ADR-034, Phase D): `enabled` is true while `HUNTER_JOB_SEARCH_API_KEY` is set and `HUNTER_JOB_SEARCH_CALLS_PER_DAY` is above 0; `calls_today` counts the calls made in the current UTC day across all users, against `cap`. The key itself is never returned. `found_last_24h` and `found_today` count the keyword search's postings for the search too |
| `POST /hunter/boards` | Staff · 60 manual adds per hour · 500 followed boards | `{url}` (http or https): a Greenhouse, Lever or Ashby board or job URL, or a Workday career site's own page or job (its host Workday's own and on the fetch allowlist). Follows that board for the caller (`user_boards`, `origin` `manual`), creating the shared `boards` row if new, and returns `BoardOut {id, ats, token, site, company_name, origin, muted}` - `id` is the board's, `token` a Workday board's tenant, `site` its career site (null for the form vendors). Nothing is fetched. A board the caller already follows comes back as it is, unmuted if it was muted, with no limit counted. A URL that names no such board → 422 `unknown_board`; a 501st followed board → 422 `boards_limit`; a 61st manual add within the hour (counted from `user_boards.created_at`) → 429 `too_many_boards` |
| `PATCH /hunter/boards/{id}` | Staff | `{muted: bool}` → `BoardOut`. Mutes or unmutes the caller's own follow of the board; a board nobody follows unmuted is not polled, and a muted one is skipped by the employer match. 404 when the caller does not follow it, another user's follow included |
| `POST /hunter/searches/{id}/poll-now` → 202 | Staff · 1 per search per 10 minutes | `{search_id, boards, next_poll_at}`. Makes the search's boards due now - a disabled one re-enabled - for the discovery loop's next tick (`HUNTER_DISCOVERY_INTERVAL_SECONDS`, default 300); it polls nothing in the request. Refuses with 409 `job_checking_disabled` if `job_checking_enabled` is false on the user's profile. It does not check for a pause: for a paused search or a paused or suspended profile it still answers 202, but the tick finds no search interested in the board, fetches nothing and pushes the board an hour on. Again within 10 minutes → 429 `poll_too_soon`; 404 for another user's search |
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
| `GET /hunter/suggestions` · `POST /hunter/suggestions/{id}/approve` · `…/decline` | Staff | Status changes proposed from fuzzy mail matches and from a portal account's status checks (`source` is `mail` or `portal`; a MyGreenhouse row the broker matches to a Greenhouse application is a `portal` suggestion with `rule_id` `mygreenhouse`, and always waits here for the user); approving applies the transition. 409 `suggestion_decided` |
| `GET /hunter/metrics?days=` | Staff | The caller's own funnel and response rates by apply mode, rewrite level, source and master variant, from the events ledger; `days` 1–365, default 30. Each row is `{key, submitted, responded, response_rate, label}`; `by_master_variant` rows are keyed by the master's id, with `label` its label, else its filename, else `Deleted resume` (null on the other groups and on `unknown`) |

### Experiments and retargeting

`hunter_insights_routes.py`. Resume A/B tests between two or three master
resumes, and deterministic retargeting advice over the user's own outcomes. No
route here calls Bedrock.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/experiments` · `GET /hunter/experiments/{id}` | Staff | `no-store`. `{items[]}` newest first, or one `ExperimentOut`: `{id, name, status (active/stopped), search_id, min_per_variant, started_at, stopped_at, winner_document_id, verdict, leader_document_id, p_value, variants[], created_at}`. Each variant is `{document_id, label, assigned, submitted, responded, response_rate, ci_low, ci_high, p_value}` - Wilson 95% intervals, and for every variant but the best a two-sided two-proportion z-test against the best, Bonferroni-adjusted by `k - 1`. `verdict` is `collecting` while any variant has fewer than `min_per_variant` submitted, `leader` when the best's largest adjusted p-value is below 0.05, else `no_clear_winner` |
| `POST /hunter/experiments` → 201 | Staff | `{name (1-80), variant_document_ids[], search_id?, min_per_variant (10-200, default 20)}` → the experiment. `search_id` null means every search. One running experiment per user → 409 `experiment_active`; anything but two or three distinct, owned, unarchived masters → 422 `invalid_variant`; another user's search → 404. While it runs, tailoring that names no master on an application whose search has no `master_document_id` takes the variant with the fewest assigned applications (ties to the lowest `sha256(application_id:document_id)`) and sets `resume_experiment_id`; a master the user picks by hand takes the application out |
| `POST /hunter/experiments/{id}/stop` | Staff | `{adopt_winner (default false)}` → the experiment. A stopped one → 409 `invalid_transition`; adopting without verdict `leader` → 409 `no_winner`. Adopting records `winner_document_id` and makes it the active master, in the same transaction. While an experiment runs, `DELETE /hunter/documents/{id}` on one of its variants (or a master whose copy is one) → 409 `variant_in_experiment` |
| `GET /hunter/insights/retargeting` | Staff | `no-store`. The newest report, generated first for `[now - HUNTER_RETARGET_PERIOD_DAYS, now)` (14 days) when there is none or the newest ended a period or more ago - lazily, so nothing runs for a user who never asks. `{id, period_start, period_end, created_at, suggestions[], dismissed_count}`; at most 8 suggestions in rule order (`experiment_leader`, `search_no_response`, `title_family`, `rewrite_level`, `fit_threshold`, `low_volume`, `ghosting`), each `{id ("{rule}:{subject}", stable across reports), rule, title, detail, evidence (counts only), action {kind, target_id?, value?}}`. Dismissed ones are left out |
| `POST /hunter/insights/retargeting/{report_id}/dismiss` | Staff | `{suggestion_id (1-120)}` → the report without it. Idempotent; another user's report, or an id the report does not carry → 404 |

### Contacts

`hunter_network_routes.py`. The user's own network - third-party personal data
the user typed or imported. Nothing is fetched (a `linkedin_url` is stored and
shown as a link, never visited), nothing is sent, and no contact reaches
Bedrock. Every response carrying a contact is `no-store`.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/contacts?q=&company_key=&due=&archived=` | Staff | `{items[]}`, at most 500, follow-ups due first, then by name. `q` (≤ 100) is a case-insensitive substring of the name, company or title; `company_key` (≤ 200) is an exact match - the review card's "You know N people at …"; `due=true` keeps unarchived contacts whose `next_follow_up_at` has passed; `archived=true` lists the archived contacts instead of the active ones. A contact is `{id, full_name, email, company_name, company_key, title, relationship, linkedin_url, notes, tags[], source (manual/csv_import), last_contacted_at, next_follow_up_at, archived_at, created_at, updated_at}` |
| `POST /hunter/contacts` → 201 · `GET` / `PATCH` / `DELETE /hunter/contacts/{id}` (`DELETE` → 204) | Staff | `{full_name (1-120), email?, company_name? (≤ 200), title? (≤ 200), relationship (former_colleague, friend, alumni, recruiter, hiring_manager, referral, other; default other), linkedin_url?, notes? (≤ 4,000), tags? (≤ 20 of ≤ 40), next_follow_up_at?}`. `email` is validated (≤ 255); `linkedin_url` must be `https://www.linkedin.com/in/<handle>`; a blank optional string reads as none. `company_key` is derived from `company_name`. `PATCH` changes only the fields sent, `null` clears an optional one, and `archived: true/false` sets or clears `archived_at`. Over 2,000 contacts → 422 `contacts_limit` |
| `POST /hunter/contacts/import` | Staff · 1 MB, 2,000 rows | Multipart `file`: a UTF-8 CSV, with or without a BOM, whose header (found in the first 10 lines, so the notes LinkedIn puts above it are skipped) is Hunter's own (`name,email,company,title,relationship,linkedin_url,notes`) or LinkedIn's `Connections.csv` (`First Name, Last Name, URL, Email Address, Company, Position, Connected On`). One transaction. A row matches an existing contact on its lower-cased email, else on name plus `company_key` against one with no email, and then only fills empty fields. `{created, updated, skipped, errors[≤ 20] {row, code}}`. Over the size or row cap → 413 `import_too_large`; not UTF-8, unparseable or no recognised header → 422 `invalid_csv`. Cells are stored as typed: there is no contact export to neutralise them for. Declared ahead of `/contacts/{id}` |
| `GET /hunter/contacts/{id}/interactions` · `POST …/interactions` → 201 | Staff | The log, at most 500, and `{kind, occurred_at?, note? (≤ 2,000), application_id?}` with `kind` one of `email_drafted`, `email_sent`, `call`, `meeting`, `message`, `referral_requested`, `referral_given`, `note`. An `application_id` must be the user's own (404). The POST returns `{interaction, contact}`: `email_sent`, `call`, `meeting` and `message` move the contact's `last_contacted_at` |
| `POST /hunter/contacts/{id}/draft` | Staff | `{template (referral_request, informational, reconnect, thank_you), application_id?}` → `{subject, body, mailto}`, `no-store`: a fixed template filled with the contact's first name, the user's preferred name, the company and, with an application, its title; `mailto:` addressed to the contact's own email (or to no one), every value URL-encoded. Nothing is sent and nothing goes to Bedrock; logging `email_sent` is the user's own step |

### Interview practice and briefs

`hunter_prep_routes.py`. Text-only practice and cited company research for one
of the user's applications, both recorded in the user's daily AI usage, with
server-owned prompts (ADR-023). A posting with no job description → 422
`jd_text_required`; another user's application → 404. A malformed or failed
model reply → 502 `prep_failed`; `ai_busy` (429, no Bedrock slot free) and
`ai_budget_exhausted` (429, the day's usage row could not be updated) apply as
for tailoring.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/prep/sessions?application_id=` | Staff | `{items[]}`, at most 50: `{id, application_id, kind, status, question_count, answered, mean_score, created_at, completed_at}` |
| `POST /hunter/prep/sessions` → 201 | Staff · AI usage | `{application_id, kind (behavioral, technical, role_fit), question_count (3-8, default 5)}` → the session: `{id, application_id, kind, status (active), questions[] {id, text, competency}, turns[], summary, created_at, completed_at}`. Questions come from the posting's job description and the active master's titles and skills. There is no per-day limit on sessions |
| `GET` / `DELETE /hunter/prep/sessions/{id}` (`DELETE` → 204) | Staff | One session, or delete it |
| `POST /hunter/prep/sessions/{id}/answers` | Staff · AI usage | `{question_id (1-8), answer (1-4,000)}` → `{question_id, answer, feedback {strengths[≤ 3], improvements[≤ 3], score (1-5), outline_hint}, answered_at}`. Answering a question again replaces its turn. There is no answer field in the feedback, and an `answer` or `sample_answer` key in the model's reply is dropped: practice, never a script. A completed session → 409 `invalid_transition`; an unknown `question_id` → 404 |
| `POST /hunter/prep/sessions/{id}/complete` | Staff | `{question_count, answered, mean_score, weakest_competency}`: arithmetic, not a model call; completing again returns the same summary |
| `GET /hunter/prep/briefs?application_id=` | Staff | `{items[]}`, at most 50: `{id, application_id, company_name, status, bullets, dropped, created_at}` |
| `POST /hunter/prep/briefs` → 201 | Staff · AI usage | `{application_id, notes[≤ 5] {title (1-120), text (1-8,000), url? (https, a label - never fetched)}, include_wikipedia (default true)}` → `{id, application_id, company_name, status (ready/empty), sources[] {id, kind (job_description, note, wikipedia), title, url, text}, sections[] {heading, bullets[] {text, source_id, quote}}, dropped, created_at}`. Sources are `S1` the job description, `S2…` the notes and, when asked and `HUNTER_WIKIPEDIA_ENABLED`, the company's Wikipedia REST summary (a disambiguation page, a non-200 or a refused fetch means none). A bullet is kept only when its `source_id` names a source and its `quote` (8-300 characters) is in that source's text after whitespace and case folding; the rest are counted in `dropped`, and a brief with none left is `empty`. Each source's text is stored (≤ 20,000) so the quote can be shown in context. There is no per-day limit on briefs |
| `GET` / `DELETE /hunter/prep/briefs/{id}` (`DELETE` → 204) | Staff | One brief, or delete it |

### Sponsor data

`hunter_sponsor_routes.py`. Public USCIS H-1B Employer Data Hub and DOL LCA
figures, loaded by the operator's CLI ([OPERATIONS.md](OPERATIONS.md)) into
two global tables - no route writes them. Both answers are `no-store`.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/sponsors/status` | Staff | `{data_loaded, imports[] {source (uscis_hub/dol_lca), fiscal_year, imported_at, employers}}`, by source then newest year. What Searches shows beside `require_sponsor` |
| `GET /hunter/sponsors/lookup?company=` · `?application_id=` | Staff | Exactly one of the two (else 422); another user's application → 404. Over each source's newest three fiscal years: `{data_loaded, imports[], company, company_key, match (exact/likely/none), employers[≤ 5], disclaimer}`. `exact` when an employer's `name_key` equals the company's key; else `likely` when one extends it by whole `-` tokens or it extends one (`acme` ~ `acme-payments`), ordered by approvals then LCAs certified. Each employer is `{name_key, display_name, state, match, approvals, denials, initial_*, continuing_*, lca_certified, lca_denied, lca_withdrawn, wage_median, top_titles[], years[]}`, totalled over the window, with the newest LCA year's annualised median wage and top titles. `disclaimer` says the figures are public government data, may be incomplete or wrong in the match, and are not legal advice |

### Translation and LinkedIn text

`hunter_language_routes.py`. Drafts the user copies: Hunter never posts to
LinkedIn or reads it. `target_lang` is one of `es`, `fr`, `de`, `pt`, `it`,
`nl`, `pl`, `sv`, `hi`, `ja`, `ko`, `zh` (plus `en` for LinkedIn text);
anything else → 422 `unsupported_language`. Every request is recorded in the
daily AI usage ledger; a failed or unusable model reply → 502
`translation_failed`. There is no per-day limit on translations or LinkedIn
text (the 2026-10-26 spec removed it). A failed check never
blocks: the row is stored with `passed: false` and its issues in
`check_result`, and the user decides.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/translations?document_id=` | Staff | `no-store`. `{items[]}`, at most 50, without `output`: `{id, kind (translation, linkedin_headline, linkedin_about), source_kind (document/text), source_document_id, target_lang, passed, check_result, created_at}` |
| `POST /hunter/translations` → 201 | Staff · AI usage | `{source (document/text), document_id?, text? (1-20,000), target_lang}` - `document_id` for a document source, `text` for a text one (else 422). A document is its structured resume (parsed on first use; none to read → 422 `no_structured_resume`), translated section by section with employers, schools, degrees, certifications, dates and skills given as a do-not-translate glossary and copied, not translated. → the row with `output` (`{resume}` or `{text}`) and `check_result {passed, numbers {missing, extra}, entities {missing}, length_ratio}` |
| `GET` / `DELETE /hunter/translations/{id}` (`DELETE` → 204) | Staff | One row with its `output` (`no-store`), or delete it |
| `GET /hunter/translations/{id}/docx` | Staff | A document translation rendered on the fly as a DOCX attachment (`resume-{lang}.docx`), with section headings in the target language; `Cache-Control: no-store`. A text or LinkedIn row → 409 `docx_unavailable` |
| `POST /hunter/linkedin-text` → 201 | Staff · shares the 20 | `{document_id?, target_lang (default en), tone (neutral, confident, warm)}` → `{headline, about}`, two stored rows. From the active master, or the named one (not a master → 422 `not_a_master`; none active → 422 `no_master_resume`). Each is checked: no number the resume lacks, no employer, school or certification it does not name, the headline within 220 and the About within 2,600 characters (an over-long text is cut at a word boundary and flagged), and for another language the translation check against the English the same call returns |

### Your own AI keys

`hunter_ai_routes.py` (ADR-030). A user may save up to 10 Amazon Bedrock API
keys of their own, each with a label, a region and a model id, and make one of
them active. None active is the **System key**: the instance role and
`HUNTER_MODEL_ID`, recorded in the daily AI usage ledger, exactly as before. While a key
is active, every Hunter AI feature (resume parsing, tailoring, the mail
fallback, job-description extraction, practice, briefs, translation and
LinkedIn text) runs on it, in its region and on the model the user named, and
skips the daily AI usage ledger; prompts and token ceilings stay server-owned
(ADR-023). A failure on the user's key is never retried on the System key: the
feature answers with the key's code instead - 429 `ai_key_throttled`, or 502
`ai_key_refused`, `ai_key_model_unavailable`, `ai_key_unreadable` or
`ai_key_no_documents` (a resume parse on a model that cannot read files) - and
the code is stored on the key as `last_error`. A tailoring job refused this way
parks with that code as its `block_reason`.

Every response is `no-store`, and the key is **write-only**: no response field
carries it (`key_hint` is its last four characters), and a 422 on these routes
never echoes the request - FastAPI's `input` and `ctx` are stripped from every
validation error. Another user's key id → 404. Everything that seals or opens
a key answers 503 `ai_keys_not_configured` until `HUNTER_MODEL_KMS_KEY_ID` is
set; the list still answers, with `configured: false`.

Adding or testing a key **probes** it before anything is stored: one Converse
call with a system prompt at Hunter's longest answer ceiling (8,000 tokens),
which must succeed, then one with a tiny PDF attached, whose success sets
`reads_documents`. Probes, from either route, are limited to 10 per user per
hour, counted from their audit rows and checked under a per-user lock → 429
`ai_key_rate_limited`. A probe takes a background Bedrock slot like any Hunter
call; none free → 429 `ai_busy`, before Bedrock and without counting.

| Route | Tier | Returns or changes |
| :--- | :--- | :--- |
| `GET /hunter/ai-keys` | Staff | `{configured, active_key_id (null = System key), system_model_id, max_keys, regions[], model_suggestions[], keys[]}`, keys oldest first. Each key is `{id, label, region, model_id, key_hint, reads_documents, active, created_at, last_used_at, last_checked_at, last_error, calls, input_tokens, output_tokens}`. `regions` is the server's fixed list, the only regions a key may name; `model_suggestions` are suggestions only - the probe decides |
| `POST /hunter/ai-keys` → 201 | **Step-up** | `{label (1-60, stripped), region, model_id, api_key (20-4,096 printable ASCII, no whitespace), activate?}` → the key. The step-up is a route dependency, so it is checked and spent first (→ 403 `step_up_required`); then, in order: a syntax error → 422 (no `input`); a user at 10 keys → 409 `ai_key_limit`; a label the user already has → 409 `ai_key_label_taken`; no `HUNTER_MODEL_KMS_KEY_ID` → 503 `ai_keys_not_configured`; over the probe limit → 429 `ai_key_rate_limited`. A refused probe stores nothing → 422 with its `ai_key_*` code (a timeout or unreachable endpoint reads as `ai_key_throttled`). `activate: true` makes it the active key in the same request |
| `PUT /hunter/ai-keys/active` | Staff | `{key_id}` → the list, as `GET`. `null` makes the System key active; activation clears the previous key and sets the new one in one transaction |
| `POST /hunter/ai-keys/{id}/test` | Staff · shares the 10 probes/hour | Re-probes a saved key → the key. A failed probe is a **200** with `last_error` set (`ai_key_unreadable` when its seal will not open); only the probe limit (429), a busy Bedrock (429 `ai_busy`) and an unconfigured server (503) refuse. A passing probe refreshes `reads_documents` and clears `last_error` |
| `DELETE /hunter/ai-keys/{id}` → 204 | Staff | Deletes the key; deleting the active one leaves the System key active |

Creating, activating, probing and deleting a key are audited
(`hunter.ai_key.created`, `.activated`, `.probed`, `.deleted`) with the key's
id, label, model and region and the probe's result - never the key, its hint or
its ciphertext.

### Automation codes

The `detail` codes the automation, discovery, follow-up, export, Microsoft
mail and Phase-3 routes add, or use in a new place. Codes already tabulated in the rows
above (`snapshot_mismatch`, `version_conflict`, `link_rate_limited` and the
rest) are not repeated.

| Status | `detail` | Meaning |
| :--- | :--- | :--- |
| 403 | `step_up_required` | A route marked **step-up** had no grant on this session, or a spent, expired or revoked one |
| 409 | `phase_unavailable` | An automatic mode (profile or search override), or `POST /automation/confirm`, while `HUNTER_WORKER_ENABLED` is off |
| 409 | `portal_automation_disabled` | Enabling any portal vendor's automation, or its Autonomous account creation, while `HUNTER_PORTAL_AUTOMATION_ENABLED` is off |
| 409 | `portal_automation_off` | `PUT /portal-automation/autonomous` enabling a vendor whose own portal automation is not available (its opt-in off or its consent lapsed) |
| 409 | `paused` | `POST /automation/resume` on the `account_inactive` pause, which the account lifecycle owns |
| 409 | `not_scheduled` | `…/unschedule` on an application that is not `scheduled` |
| 409 | `not_uncertain` | `…/resolve-uncertain` on one that is not `submit_uncertain` |
| 409 | `move_not_allowed` | `…/move` to a status outside the application's `allowed_moves` |
| 409 | `undo_not_available` | `…/undo` when the latest event is not a board move or skip from the last 10 minutes that `states.UNDOABLE` reverses |
| 409 | `invalid_transition` | Also: `bot-access` or `status-checks` on an account in `deletion_requested`; a follow-up that is not scheduled or was dismissed; `…/employer-switch` on an application that is not late or whose posting's match state is not `late` |
| 503 | `employer_unreadable` | `…/employer-switch` when the employer's posting could not be fetched; nothing changes |
| 422 | `profile_incomplete` | Turning an automatic mode on with a required profile field empty |
| 422 | `no_active_resume` | Turning an automatic mode on with no active master resume |
| 422 | `terms_not_acknowledged` | Turning an automatic mode on, or confirming it, without `automation_terms_ack: true`; an automatic search override while the automatic-mode consent is missing or lapsed |
| 422 | `portal_consent_required` | Enabling a vendor's automation (or its Autonomous account creation) with a `consent_version` that is not that vendor's current one (or its `autonomous_consent_version`) |
| 422 | `unknown_vendor` | `PUT /portal-automation` with a vendor outside the registry's applying vendors and `mygreenhouse`; `PUT /portal-automation/autonomous` with one outside the applying vendors |
| 409 | `experiment_active` | Starting a resume experiment while one runs |
| 422 | `invalid_variant` | An experiment's variants are not two or three distinct, owned, unarchived masters |
| 409 | `no_winner` | Stopping an experiment with `adopt_winner` when its verdict is not `leader` |
| 409 | `variant_in_experiment` | Deleting a master that is a variant of the running experiment |
| 422 | `contacts_limit` | A 2,001st contact |
| 422 | `invalid_csv` | A contacts import that is not UTF-8, cannot be parsed, or has no recognised header |
| 413 | `import_too_large` | A contacts import over 1 MB or 2,000 rows |
| 422 | `jd_text_required` | A practice session or brief for a posting with no job description (also a block reason) |
| 502 | `prep_failed` | A failed or malformed model reply for a practice session, an answer's feedback or a brief |
| 422 | `unsupported_language` | A `target_lang` outside the supported list |
| 422 | `no_structured_resume` | Translating a document with no structured resume to read |
| 502 | `translation_failed` | A failed or unusable model reply for a translation or LinkedIn text |
| 409 | `ai_key_limit` | Saving an 11th Bedrock API key |
| 409 | `ai_key_label_taken` | Saving a key under a label the user already has |
| 422 | `ai_key_refused` · `ai_key_model_unavailable` · `ai_key_throttled` | A save-time probe AWS refused: the key itself; the model in that region; a throttle, quota, timeout or unreachable endpoint |
| 429 | `ai_key_rate_limited` | More than 10 key probes (saves and tests) in the last hour |
| 502 / 429 | `ai_key_refused` · `ai_key_model_unavailable` · `ai_key_unreadable` · `ai_key_no_documents` / `ai_key_throttled` | Any Hunter AI feature while the user's own key is active and failed; never retried on the System key |
| 503 | `ai_keys_not_configured` | Saving or testing a key without `HUNTER_MODEL_KMS_KEY_ID` |
| 409 | `docx_unavailable` | A DOCX asked of a text or LinkedIn row |
| 422 | `unknown_status` | `status=` on the application list or export is not an application status |
| 422 | `master_document_not_found` | A search's `master_document_id` is not one of the user's master resumes |
| 429 | `poll_too_soon` | A second `poll-now` for one search within 10 minutes |
| 422 | `unknown_board` | `POST /boards` with a URL that names no Greenhouse, Lever or Ashby board and no Workday career site Hunter can poll |
| 422 | `boards_limit` | `POST /boards` when the user already follows 500 boards |
| 429 | `too_many_boards` | More than 60 manual board adds in the last hour |
| 429 | `export_limit` | More than `HUNTER_EXPORTS_PER_HOUR` application exports in the last hour |
| 503 | `microsoft_not_configured` | Microsoft mail start without the Entra app's client id and secret |
| 503 | `mail_vault_not_configured` | Connecting any mailbox without `HUNTER_MAIL_KMS_KEY_ID` |
| 503 | `answers_vault_not_configured` | Also `…/resolve-uncertain` with `submitted`, which seals the answers sent |

An application's `block_reason` is a code too, never prose. The ones the routes
above leave are `adapter_not_available` and `company_cap` (approval),
`portal_account_pending` (a portal application waiting for its account),
`portal_login_failed` and `verification_timeout` (the account needed the user,
so the application came back), `confirmation_missing` (the autopilot's hand-back
of an application that had already been clicked when it reached
`awaiting_verification`, for the user to decide), and the discovery filters'
`ghost_suspected`, `salary_below_min`, `salary_missing` and `sponsor_unknown`
(a search's `require_sponsor` with sponsor data loaded); tailoring also parks the
budget's `ai_budget_exhausted` and `ai_busy` and, with the user's own Bedrock key
active, its `ai_key_refused`, `ai_key_throttled`, `ai_key_model_unavailable`,
`ai_key_unreadable` or `ai_key_no_documents`. The worker adds its
own failure reasons, `confirmation_missing` among them; the page's label map is
`BLOCK_REASONS` in `frontend/js/hunter/hunter-labels.js`.

---

## Quant 🔒

Quant is the admin's research and paper-trading desk (ADR-035), with research
access for superusers granted Quant (ADR-037): a separate
page, `/quant.html`, over one router, `server/routes/quant_routes.py`, whose
handlers are thin and whose work is in `server/services/quant/`. Its tables
live in the `quant` schema (`docs/DATABASE.md`) and its threat model is the
"Quant" section of `docs/SECURITY.md`. `server/schemas/quant.py` is the wire
contract. The API never runs a backtest and never reads market data: it queues
`quant.jobs` rows the Quant worker drains, and reads what the worker writes
(`instruments`, `backtest_runs`, `data_snapshots`, heartbeats, alerts, and the
trading cycle's orders, fills, NAVs and risk events). It never talks to the
broker; its one Quant background task, the alert watcher, emails the owner
what the worker raises (`docs/BACKEND.md`).

**Gate.** Two router-level dependencies, in this order:
`quant_enabled`, which answers **404 `not_found`** on every route while
`QUANT_ENABLED` is off - before any auth is consulted - and then
`require_permission(Permission.QUANT)`, so every route, including one added
later, needs Quant: anonymous → 401, a regular user **and a superuser without
`quant`** → 403 `"Not permitted."`, the configured admin and a superuser holding
`quant` → past the gate. For that superuser it is research access: every read,
and creating and editing deployments, pre-registration, shadow, backtests and
the holdout run (single-use, so they can spend it; audited under their id).
The trading controls keep a route-level **`require_admin`** on top, so they are
403 for every superuser: `POST /quant/step-up`, `POST
/quant/deployments/{id}/activate` (its step-up `gate` is `require_admin`),
`…/pause`, `…/stop`, `PUT …/limits`, `PUT …/risk`, `PUT /quant/limits`,
`PUT /quant/portfolio-limits`, `PUT /quant/budgets`, `POST /quant/kill-switch`
and `POST /quant/alerts/{id}/ack`. Role and permissions are read from the live
row on every request (ADR-026). `tests/backend/quant/test_quant_routes.py`
enumerates every `/api/quant` path from the OpenAPI schema, and pins the
admin-only set as `ADMIN_ONLY`, so a route without the gate fails CI.
Error `detail`s are bare reason codes, as Hunter's, except ticker validation,
whose 422 `detail` is `{"code": "ticker_validation_failed", "issues":
[TickerIssue…], "refusals": […], "warnings": […]}` - `issues` blocking
refusals first, then warnings, and the same issues split in two. A field error is Pydantic's list with no input echoed.
Every write commits one `audit_events` row named `quant.<action>`, carrying
ids and kinds only - except `quant.deployment.activated`, which also carries
the run's `verdict`, `override` and, for an override, its `override_reason`
text.

**Step-up.** The rule is risk: anything that raises it needs a grant, anything
that lowers it never does. A grant comes from `POST /quant/step-up` (or
`POST /hunter/step-up`: both mark the same session row, so a grant from either
page is spendable by either, and each spend consumes it), no older than
`HUNTER_STEP_UP_MAX_AGE_SECONDS`. Without one → 403 `step_up_required`.
`/activate` always needs one and takes it as a dependency
(`require_step_up("quant_activate", gate=require_admin)`), so it is spent before
the readiness checks - the page offers Activate only when
`readiness.activate` is empty. Every **conditional** step-up is decided by the
service against the stored row (or, with none, the §10 defaults and the C2
table in `server/quant_worker/alloc/policy.py`), and spent **after** validation
and readiness and just before the write, so a refused request costs no grant.

| Route | Body → response | Step-up | Refusals |
| :--- | :--- | :--- | :--- |
| `POST /quant/step-up` | `StepUpIn` → `StepUpOut` | — · **auth budget** | Hunter's: 400 wrong password or code, `code_required`; 403 `totp_required_for_step_up`, `step_up_required` (no live session). Audited `quant.step_up.granted`; lockout entries tagged `quant_step_up` |
| `GET /quant/catalog` | → `CatalogOut` | — | The six templates, their parameter JSON Schemas and defaults, universe kinds and bounds, optional rules, pre-registration rules |
| `GET /quant/presets` | → `PresetsOut` | — | The frozen universes: `multi_asset_20`, `sector_spdrs_11`, `us_stocks_rule` (created 2026-11-30) |
| `GET /quant/tickers/search?q=&template=` | → `TickerSearchOut` | — | ≤ 20 results from `quant.instruments`, exact match first; `Cache-Control: private, max-age=3600`. 422 for a `q` outside 1–16 characters of `[A-Za-z0-9.-]` |
| `POST /quant/tickers/validate` | `TickerValidateIn` → `TickerValidateOut` | — | `valid`, the normalised tickers, the resolved asset classes and the `issues` (rules below) |
| `POST /quant/universe/check` | `UniverseCheckIn` `{template, universe}` → `UniverseCheckOut` | — | Read-only: the universe judged as create would judge it. `{valid, kind, preset, hindsight_selected, tickers, asset_classes, refusals, warnings, derivable?, reference_as_of?}` - refusals and warnings apart, each a `TickerIssue` with its `code` and `rule`; `hindsight_selected` is what create would label it (false for a preset, true for a typed or derived list); `reference_as_of` the session the instrument reference was last refreshed from (NULL: never). `derivable` (`DerivableOut {preset, preset_created, drop, tickers, asset_classes, dropped: [DroppedTicker], warnings}`) is set only for a list preset refused over named tickers whose remainder passes; `drop` is what to send back as a derived universe. A derived universe answers `valid` or the same 422s as create. 422 `preset_not_for_template` |
| `POST /quant/tickers/broker-check` → 202 | `BrokerCheckIn` `{tickers}` (1–100) → `JobOut` | — | Queues a `broker_check` job: the worker's read-only lookup of Alpaca's tradable and fractionable flags for the tickers `quant.instruments` lists (normalised, deduplicated, in order; the others dropped). One at a time under the dedupe key `broker_check`: 200 with the job already queued or running. 422 `broker_check_nothing_to_check` (no ticker is known), 422 for a bad body, 429 `broker_check_rate_limited` once six checks (`common.BROKER_CHECK_PER_HOUR`) were queued in the last hour, by anyone - each spends the paper account's rate budget, which the trading cycle shares. Audited `quant.broker_check.requested` (`job_id`, symbol count) when it queues |
| `GET /quant/deployments` | → `DeploymentsOut` | — | Each `DeploymentSummary` carries its latest run's `verdict_state` and `verdict_note` (as in `BacktestSummary`; `none` with no run) |
| `POST /quant/deployments` → 201 | `DeploymentCreate` → `DeploymentOut` | — | 409 `name_taken`; 422 `preset_not_for_template`, `ticker_validation_failed`, `universe_drop_stale`, `preset_not_refused` (a derived universe, below), parameter errors |
| `POST /quant/deployments/preview` | `DeploymentCreate` → `DeploymentPreviewOut` | — | 422 as create (the name is left to create). Writes nothing: answers the `config_hash` create would store and `duplicates`, every deployment version already holding it (`deployment_id`, `name`, `version`, `stage`; at most 20). A create's `DeploymentOut` carries the same `duplicates`, the new deployment left out (R128) |
| `GET /quant/deployments/{id}` | → `DeploymentOut` | — | 404 `not_found`. `version.universe_provenance`, `family_holdout`, `source_holdout` and the activation override fields as below |
| `PATCH /quant/deployments/{id}` | `DeploymentPatch` → `DeploymentOut` | — | 409 `name_taken`, `deployment_stopped`; 422 as create. Editing params, universe or `offline_trials` writes version n+1 only when the canonical config or `offline_trials` changed |
| `PUT /quant/deployments/{id}/preregistration` | `PreregistrationIn` → `DeploymentOut` | — | 409 `preregistration_locked`, `deployment_stopped` (the row is locked first) |
| `PUT /quant/deployments/{id}/limits` | `DollarLimitsIn` → `DeploymentOut` | **Conditional:** any value above the stored row (the first set is free) | 422 `order_above_daily`, `position_above_capital`, `above_global_limit` |
| `PUT /quant/deployments/{id}/risk` | `RiskThresholdsIn` → `DeploymentOut` | **Conditional:** any loosening against the stored row, else the §10 defaults | 422 field bounds. `daily_loss_pct` is a positive magnitude (default 0.05) |
| `POST /quant/deployments/{id}/shadow` | → `DeploymentOut` | — | 409 the first readiness code; 403 `"Not permitted."` resuming a `paused` deployment as anyone but the admin |
| `POST /quant/deployments/{id}/activate` | `ActivateIn` `{override_reason?}` (optional) → `DeploymentOut` | **Always** | 409 the first readiness code; 422 `override_reason_required` when the run it rests on is `rejected` and the trimmed reason is under 20 characters (500 at most) - checked after readiness, so after the step-up is spent; the page checks first. Stores the run's verdict as `activation_label` (shown, not gated) and, for a `rejected` run, the reason as `activation_reason` (a reason sent otherwise is ignored and not stored); audited with `verdict` and `override`, sets `mode = "paper"`, `active_version`, `activated_at`, clears the pause and writes `state.ramp` at the first paper activation, its `started_on` the New York session date |
| `POST /quant/deployments/{id}/pause` | `PauseIn` (optional) → `DeploymentOut` | — | 409 `invalid_status` (only `shadow` or `paper`) |
| `POST /quant/deployments/{id}/stop` | `StopIn` → `DeploymentOut` | **Conditional:** `mode = "liquidate"` with `immediate = true` | 409 `invalid_status`; 422 `immediate_needs_liquidate`. Writes `state.stop = {immediate}` |
| `GET` · `PUT /quant/limits` | `GlobalLimitsIn` → `GlobalLimitsOut` | **Conditional** (PUT): any value above the stored row (the first set is free) | 422 `order_above_daily` (`max_order_notional` above `max_daily_notional`, checked before the step-up) |
| `GET` · `PUT /quant/portfolio-limits` | `PortfolioLimitsIn` → `PortfolioLimitsOut` | **Conditional** (PUT): any value looser than the stored one, a move back toward C2 included | 422 `looser_than_default` (the C2 values are ceilings), `soft_looser_than_hard`, `unknown_limit`, `duplicate_limit`, a `max` limit ≤ 0 or a `loss` limit ≥ 0. A level sent as NULL means its C2 value; a key back at C2 drops its row |
| `GET` · `PUT /quant/budgets` | `BudgetsIn` → `BudgetsOut` | **Conditional** (PUT): anything but lowering an existing `budget_vol` with the cluster unchanged | 404 an unknown deployment; 422 repeated deployment ids |
| `GET` · `POST /quant/kill-switch` | `KillSwitchIn` → `ControlsOut` | **Conditional** (POST): a release (engaged → off). Engaging is free | |
| `POST /quant/backtests` → 202 | `BacktestRequest` → `JobsOut` | — | 409 `preregistration_missing`; 422 `combined_needs_two`. Modes `single`, `walk_forward`, `combined`; one active job per dedupe key, so asking again returns the queued one |
| `GET /quant/backtests?deployment_id=&limit=` | → `BacktestsOut` | — | `limit` 1–200, default 50. Each `BacktestSummary` carries `mode` (`single`, `walk_forward`, `combined`; read off the succeeded run's stored diagnostics, NULL before then) and `sensitivity_status` (`pending`, `in_progress`, `done`, `failed` when the run's newest grid job failed - its `sensitivity` then holds `{status: "failed", job_id, error}` and the verdict stays NULL - or `none` for a run no grid follows: a failed, walk-forward or combined one, or a succeeded single run with no grid job at all), and `verdict_state` with `verdict_note` (below). A run still stored `running` whose job is no longer queued or running reads `failed`, with the job's error; a job's error is truncated to 500 characters |
| `GET /quant/backtests/{id}` | → `BacktestOut` | — | 404. The summary's `mode`, `sensitivity_status`, `verdict_state` and `verdict_note` as in the list; `metrics`, `weekly_series`, `gate_results`, `sensitivity` and `diagnostics` passed through as the worker stored them; any may be NULL. Each gate result carries `status`: `passed`, `failed`, `pending` or `not_applicable`; before the sensitivity grid has run, the grid's gates (PBO and the three plateau criteria), the DSR while its trial-Sharpe variance waits for the grid, and a walk-forward run's robustness and placebo gates read `pending` with `passed` and `value` NULL - not computed, not passed. `snapshot` (`RunSnapshotOut {id, kind, status, session_date, warnings: [{code, dataset?, count}]}`, NULL if the row is gone) is the data snapshot the run read with its non-blocking issues only, text cut to 64 characters. `family_holdout` and `source_holdout` as below. `data_quality` (`DataQualityOut {flagged, reasons: [{code, dataset, count, rows, share, threshold}]}`) is set only for a `factor`-family run whose snapshot has row counts, else NULL: flagged when `unexplained_moves` in `sep` exceed 0.5% of its rows, or `unresolved_ticker_rows` in any of `sep`, `daily`, `sf1`, `actions` exceed 1% of that dataset's rows (strictly over; per row, as the snapshot records rows). Display only: no verdict, gate or readiness rule reads it (`DQ_*` in `server/services/quant/research.py`) |
| `POST /quant/backtests/{id}/holdout` → 202 | → `JobOut` | — | 409 `holdout_done`, `holdout_queued`, `backtest_not_succeeded`, `not_current_version` (a combined run included) |
| `GET /quant/jobs/{id}` | → `JobOut` | — | 404. A failed job's `error` is the worker's fixed sentence, cut to 500 characters. `kind` is one of `trading_cycle`, `ingest`, `backtest`, `sensitivity_grid`, `monitoring`, `broker_check`; a succeeded `broker_check` job's `result` is `{symbols, checked, tradable, fractionable, unknown, rows}`, and one the broker did not answer fails with "BrokerCheckFailed: the broker did not answer (<code>); nothing was recorded" |
| `GET /quant/overview` | → `OverviewOut` | — | Kill switch, paper flag, committed capital and active count against their caps, `traded_today` (dollars on the New York session date, `MARKET_TZ`), alerts, recent risk events, heartbeat, latest snapshot, one summary per deployment. The heartbeat's `running` lists the jobs the worker reported at its last beat (`worker_heartbeat.state.jobs`), in its order, read from the first 10 it listed, each `{id, kind, deployment_id?, deployment_name?, started_at?}` (`RunningJobOut`); an unreadable entry is skipped. `latest_snapshot.tickers` is `{}` here: the status card prints no issue examples |
| `GET /quant/exposure` · `/orders` · `/fills` · `/nav` · `/risk-events?limit=` · `/data/health` | → `ExposureOut`, `OrdersOut`, `FillsOut`, `NavOut`, `RiskEventsOut`, `DataHealthOut` | — | Bounded reads (200 rows; NAV 756 sessions). The worker's trading cycle fills the ledgers: a shadow deployment writes NAV rows only, a paper one also orders, fills and sub-ledger positions, and the tables stay empty while no deployment is running. `/data/health` carries the same heartbeat `running` list and fills `tickers` on `latest` only - each issue example's leading permaticker mapped to the ticker `quant.instruments` lists, one read of at most `TICKERS_LOOKED_UP` (200) permatickers, an unknown one with no entry; every snapshot in the history list has `tickers: {}` |
| `GET /quant/alerts?state=open\|all` · `POST /quant/alerts/{id}/ack` | → `AlertsOut`; `AlertAckIn` (optional) → `AlertOut` | — | 409 `already_acknowledged` |

**Readiness.** `DeploymentOut.readiness.shadow` and `.activate` list the
blocking codes, and `/shadow` and `/activate` refuse with the first.
Both: `invalid_status`, `preregistration_missing`, `backtest_missing` (no
succeeded run of the current version's exact `config_hash` on a passed
snapshot; the newest that is not walk-forward, among the ten newest, else the
newest). `/activate` only, in this order: `paper_trading_disabled`
(`QUANT_PAPER_TRADING_ENABLED` off), `kill_switch_engaged`,
`validation_pending` (the run's verdict is NULL: the sensitivity grid has not
finished), `limits_missing` (no dollar-limit row, or zero capital),
`global_limits_missing`, `capital_unavailable` (the paper book's allocated
capital - `paper`, or `paused` with `mode = paper` - plus this one's exceeds
`total_capital_cap`) and `max_active_deployments`. `/shadow` is allowed from
draft, a paused shadow deployment, or shadow on an older version - resuming
a `paused` one lifts the pause, so it is a trading control: 403 `"Not
permitted."` for anyone but the admin, while a Quant superuser may still shadow
from draft or backtested or move a running shadow to a newer version; `/activate`
from draft, shadow, paused, or paper on an older version. `stage` reads
`backtested` for a draft whose current version has a ready run.

**Ticker rules** (`TickerIssue.code`). Refused per ticker: `duplicate_ticker`,
`unknown_ticker`, `delisted`, `insufficient_history` (fewer sessions than the
template's warm-up), `etf_too_new` (a fund with < 252 sessions),
`etf_illiquid` (a fund whose 63-session median dollar volume is under $5M or
unknown), `leveraged_or_inverse` and `cash_like` (curated, **not exhaustive**
lists - `server/services/quant/instruments_catalog.py`), `alpaca_not_tradable`.
Warned: `alpaca_not_fractionable`, `alpaca_unchecked` (NULL until the worker's
broker client records Alpaca's flags, `broker/assets.py` - the trading cycle,
or a `broker_check` job queued by `POST /quant/tickers/broker-check`), `asset_class_assumed`. Refused per list:
`list_not_allowed`, `list_too_short`, `list_too_long`. A symbol held by several
permatickers resolves to the listed one, else the latest delisted.
Each issue also carries `rule`, its family (`TickerRule`; `RULES` in
`server/services/quant/tickers.py`): `list` (the three list codes and
`duplicate_ticker`), `reference` (`unknown_ticker`, `delisted`), `history`
(`insufficient_history`, `etf_too_new`), `liquidity` (`etf_illiquid`),
`fund_type` (`leveraged_or_inverse`, `cash_like`), `broker` (the three
`alpaca_*` codes) and `asset_class` (`asset_class_assumed`).

**Universes.** `DeploymentCreate.universe` (and a PATCH's) is one of
`{kind: "preset", preset}`, `{kind: "custom", tickers, asset_classes}` or
`{kind: "derived", preset, drop: [tickers]}` - "use this preset without the
refused tickers". The server re-derives the refused set itself and never takes
it from the client: 422 `preset_not_refused` when the preset passes as it is
(or is the rule preset), `universe_drop_stale` when `drop` is not exactly the
set the preset is refused over now, and `ticker_validation_failed` when a
refusal is about the list rather than a ticker or the remainder is refused too.
A derived list is stored as a custom list, labelled `hindsight_selected`, and
so is its own trial family. `VersionOut.universe_provenance` records where it
came from - `{source: "preset_without_refused_tickers", preset,
preset_created, dropped: [DroppedTicker {ticker, code, rule, message,
median_dollar_volume?, sessions?}], reference_as_of}` - and is NULL for a preset
or a typed list; it is outside the config hash and immutable.

**Verdict state** (`VerdictState`, on `BacktestSummary` and
`DeploymentSummary`): `judged` (the verdict is set), `pending` (one can still
come), `not_judged` (none ever will) or `none` (no run). `verdict_note` says
why a run is not judged: the backtest failed, its sensitivity grid failed, it
is a walk-forward or combined run, or no grid was queued for it
(`NOT_JUDGED_NOTES` in `server/services/quant/research.py`).

**Family holdout.** `DeploymentOut.family_holdout` and
`BacktestOut.family_holdout` (`FamilyHoldoutOut {used_at, deployment_id,
deployment_name, version, count, own}`, or NULL) name the first one-time
holdout run anywhere in the version's trial family (the worker's
`family_key`), `count` every holdout in the family, and `own` whether it was
this version's. `DeploymentOut.source_holdout` and `BacktestOut.source_holdout`
(`SourceHoldoutOut`: the same fields plus `preset`, or NULL) name, for a list
derived from a preset only, the first holdout of the source preset's family -
display only: the derived list keeps its own trial family and holdout.

**Activation override.** `DeploymentOut.activation_override_required` is true
when the run activation would rest on is `rejected`, so `/activate` needs
`override_reason`; `activation_reason` is the reason stored at the last
activation (NULL when it needed none, and for activations before the column
existed).

## Contact endpoint

### `POST /contact` · `POST /contact/` → 200

Stores one contact-form message and delivers it to `CONTACT_EMAIL`. Anonymous by necessity —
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
alone. Nothing is sent and nothing is stored.

Every other submission is written to [`contact_messages`](DATABASE.md#contact_messages)
as `pending` and **committed before the SMTP send**, so a message the relay
drops is still in the owner's [inbox](#admin-contact-inbox-). After the send the
row is marked `sent` (with `delivered_at`) or `failed`. Storage is best-effort
and never decides the answer:

- If the insert fails, the request rolls back, logs `contact_persist_failed`
  (the exception's type only - never the name, address or message) and still
  attempts the email. The cap check and the insert share one bounded wait,
  `CONTACT_PERSIST_TIMEOUT_SECONDS` (2.0 s); a timeout is handled the same way.
  The COMMIT runs outside that wait (on PostgreSQL the same figure is its
  `statement_timeout`), so a row that lands always gets its outcome recorded.
- Storage is capped globally at `CONTACT_STORE_DAILY_CAP` (200) rows created in
  the last 24 hours (a soft cap: concurrent posts can overshoot it, bounded by
  the per-IP contact limit). At or above it nothing is stored, `contact_store_capped` is
  logged (the cap only, nothing personal), the email is still sent and the
  response is unchanged. This bounds what the anonymous route can write; the
  per-IP `CONTACT_RATE_LIMIT_PER_HOUR` bounds a single sender.
- If the status update after the send fails, the row stays `pending` and
  `contact_status_update_failed` is logged with the row id, `delivered` and the
  exception type.

No IP address, user agent or session is stored with the message.

| Status | Meaning |
| :--- | :--- |
| `200` | Delivered (and stored, when the database write succeeded) — or silently dropped as a honeypot hit |
| `422` | Failed a schema bound |
| `429` | Hourly budget spent |
| `502` | SMTP itself failed; **nothing was sent**. The message is still stored, as `failed`, when the database write succeeded |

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
| 403 | Missing or wrong analytics session token (identical body whether or not the session exists); a permission-gated or admin-only route for an account without it (`"Not permitted."`, whichever permission is missing); `step_up_required` on a Hunter action that needs a step-up |
| 404 | Unknown session, user, or conversation; another user's Hunter resource |
| 409 | A state conflict: a permission set that cannot apply (the configured admin as target, or a non-empty set for an unverified, inactive or deleted account), or a Hunter compare-and-set, transition or approval refused (`version_conflict`, `invalid_transition`, `snapshot_mismatch`, `l3_claims_unacknowledged`, `phase_unavailable`, `not_scheduled`, `not_uncertain`, `move_not_allowed`, `paused`, `portal_automation_disabled`) |
| 413 | Body above `MAX_BODY_BYTES`, or a Hunter resume above 900 KB |
| 415 | A Hunter resume that is neither PDF nor DOCX by its magic bytes |
| 422 | Pydantic validation failure, unknown `event_type` on the single-event route, a bulk insert refused by a constraint; a coded Hunter refusal such as `profile_incomplete`, `terms_not_acknowledged`, `portal_consent_required` or `unknown_status` |
| 429 | Rate budget exceeded, Bedrock slots saturated, or too many SSE streams for the session; a Hunter per-user limit (`link_rate_limited`, `reveal_rate_limited`, `export_limit`, `poll_too_soon`, `too_many_boards`, `ai_key_rate_limited`), `ai_budget_exhausted`, or `ai_key_throttled` on the user's own Bedrock key |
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
| `GET /admin/analytics/{overview,funnel,locations,llm,errors}` | `admin-overview.js` on `/admin`; configured admin, and superusers holding `owner_analytics` (the four aggregates) or `client_errors` (`errors`) - the page requests only the panels the account holds |
| `GET /admin/analytics/ip-activity` | `admin-visitors.js` on `/admin`; configured admin and superusers holding `visitor_ips` |
| `GET /admin/users*` · `PUT /admin/users/{user_id}/permissions` | `admin-users.js` on `/admin`; configured admin only |
| `GET /theme` | `site-theme.js` on the SPA, `/admin` and `/hunter.html` (anonymous); `admin-theme.js` on `/admin` (`no-store`). `/quant.html` loads the site theme too |
| `PUT /admin/theme` · `DELETE /admin/theme` | `admin-theme.js` on `/admin`; configured admin only |
| `GET /admin/logs` | `admin-logs.js` on `/admin`; configured admin only |
| `GET /admin/contact` · `PATCH` / `DELETE /admin/contact/{message_id}` | `admin-inbox.js` on `/admin`; configured admin only |
| `/hunter/*` except `GET /hunter/postings` and the two OAuth callbacks | `frontend/js/hunter/*.js` on `/hunter.html`; configured admin and superusers holding `hunter`. The contract test pins the exact set in `HUNTER_PATHS` |
| `/quant/*` | `frontend/js/quant/*.js` on `/quant.html`; the configured admin, and superusers holding `quant` for everything but the trading controls (`ADMIN_ONLY`). The contract test pins every (method, path) the page sends through `api.js`'s `send()` as `QUANT_CALLS`, and `test_quant_routes.py` holds the gate on every path |
| `GET /hunter/mail/oauth/google/callback` · `GET /hunter/mail/oauth/microsoft/callback` | — the provider's redirect, not a `fetch` |
| `POST /events` (single) | — server/API consumers only |
| `GET /system/pipeline` | — the dashboard reads pipeline health from the SSE `pipeline` channel instead |
| `GET/DELETE /chat/history*` | `chat.js` — `syncServerHistory()` lists on load and on `auth-changed`, `hydrateSession()` fetches one transcript when its rail row is opened, `deleteRemoteConversation()` removes one server copy and `deleteAllRemoteConversations()` empties the account behind **Delete all** |
