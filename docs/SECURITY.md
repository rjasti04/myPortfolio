# Security Reference

The controls actually implemented in this repository, where they live, and what
each one is defending against.

- [Threat model](#threat-model)
- [Account authentication](#account-authentication)
- [Password handling](#password-handling)
- [Account lockout](#account-lockout)
- [Two-factor authentication](#two-factor-authentication)
- [Account enumeration resistance](#account-enumeration-resistance)
- [Anonymous session capability tokens](#anonymous-session-capability-tokens)
- [Rate limiting and cost controls](#rate-limiting-and-cost-controls)
- [Input validation](#input-validation)
- [Output encoding and XSS](#output-encoding-and-xss)
- [Content Security Policy](#content-security-policy)
- [Transport and headers](#transport-and-headers)
- [Secrets handling](#secrets-handling)
- [Supply chain](#supply-chain)
- [Logging and privacy](#logging-and-privacy)
- [Hunter](#hunter)
- [Quant](#quant)
- [Known limitations](#known-limitations)
- [Checklist for changes](#checklist-for-changes)

---

## Threat model

This is a personal portfolio with a public API. The assets worth protecting, in
order:

1. **The AWS bill.** `/chat` spends money per call and takes no authentication.
2. **Visitor behavioural data.** An analytics session records paths, clicks,
   device metadata and IP.
3. **User accounts.** Small in number, but they hold email addresses, password
   hashes and saved conversations.
   Hunter's staff users also keep job-portal passwords, a mailbox token and
   special-category answers here, each one a credential or a disclosure
   elsewhere (see [Hunter](#hunter)).
4. **Site integrity.** A compromised script or a stored injection reaches every
   visitor.

The realistic adversaries are automated: credential stuffers, scrapers, and
anyone who notices an unauthenticated LLM endpoint. Hunter adds one that is
not: a hostile page in the Chromium its browser worker drives, which is why that
process holds no credential (see [Hunter](#hunter)).

---

## Account authentication

JWT bearer tokens, HS256, signed with `JWT_SECRET`
(`server/auth/security.py`).

| Token | Lifetime | Revocable | Single-use |
| :--- | :--- | :--- | :--- |
| Access | 30 min | no (short-lived by design) | no |
| Refresh | 30 days | yes — `refresh_tokens.is_revoked` | effectively: rotation revokes on use |
| 2FA pre-auth | 5 min | yes — `one_time_tokens` | **yes** |
| Password reset | 15 min | yes — `one_time_tokens` | **yes** |
| Magic link | 10 min | yes — `one_time_tokens` | **yes** |

**Rotation.** `/auth/refresh` revokes the presented `jti` and issues a new one.
A reused, revoked or expired token is rejected. Clients must serialise
concurrent refreshes; `js/auth.js` does so with a single-flight guard inside a
tab and a Web Lock across tabs. Tabs share the stored pair, so without the lock
two tabs spent the same token, and the loser's sign-out deleted the pair the
winner had just stored.

**Purpose binding.** Every single-use token carries a `jti` recorded in
`one_time_tokens` with a `purpose`. `consume_one_time_token` checks the purpose,
so a token minted for a password reset cannot be redeemed as a magic link. It
also sets `used_at` (a timestamp, not a boolean) so the audit trail keeps *when*.

Before `one_time_tokens` existed these rows lived in `refresh_tokens`, which
conflated three unrelated things: nothing recorded what a row was for, and
`revoke_user_tokens` swept pending password resets away as if they were
sessions.

**Type binding.** `verify_token(token, expected_type)` enforces the `type` claim,
so a refresh token cannot be presented as an access token.

**A redeemed reset link confirms the address; a magic link does not.**
Redeeming a password-reset link is the same proof of inbox control that clicking
the verification link is, and it also replaces the password, so
`reset_password_with_token` records it through `confirm_address_if_unverified`.
A magic link proves the inbox too, but nothing about the password the account
already has, so it neither confirms the address nor signs in an account that
has never been verified. `request_magic_link` sends such an account a "finish
setting up" mail instead (`send_account_setup_email`): its link is an ordinary
password-reset token with the same 15-minute TTL as forgot-password, landing on
the existing `#reset_token=` page. Choosing a password there confirms the
address, replaces the sign-up password and revokes every outstanding token, as
any reset does. `verify_magic_link` refuses a never-verified account itself with
a 400 telling the visitor to request a new sign-in link, so a magic token minted
before this change cannot get round it.

The reason is account pre-hijacking. An attacker registers someone else's
address with a password they know and leaves it unverified. When the inbox owner
later signed in by magic link, the redemption confirmed the address and so
vouched for the attacker's password, which then passed the `email_verified_at`
gate at login and gave the attacker a lasting session on the victim's account -
one a victim who only ever uses magic links had no reason to notice. A password
now only works once someone has proven control of the inbox *while that
password was in force*.

History: confirming on redemption was added to fix a dead end. An account that
registered but never clicked the confirmation link could not diagnose why it
was stuck: the magic link signed them in while `authenticate_user` kept answering
403 to their password, and a password reset reported success and still left them
unable to log in, which reads as the new password not having taken. The setup
flow keeps that dead end closed: a genuine registrant who asks for a sign-in
link gets the setup mail, chooses a password and can sign in. They may choose
their sign-up password again - while the account is unverified the reuse check
leaves out the current hash (the history hashes still count), because nobody
has vouched for it. The one path still open is the verification link in a
sign-up mail the attacker triggered; see "Known limitations".

**A magic link asks before it signs in.** This guards against login CSRF. An
attacker can request a link for their own account and send it to a victim. If it
were redeemed when the page opened, the victim would be signed in as the
attacker, and could replace a session they already had. Whatever they then typed
into the AI chat would be saved to the attacker's history. So the SPA redeems
nothing until the visitor answers a "Finish signing in?" `confirmAction` dialog.
The dialog names the account through the token's `hint` claim: the full
address, with an internationalised domain shown as punycode so a look-alike
domain the attacker owns cannot render as the real one. Masks were tried and
were impersonable - `r***@gmail.com` matched every Gmail address starting with
`r`, and `ra***ev@gmail.com` still matched any `ra…ev@gmail.com` an attacker who
knew the victim's address registered, because a mask hides the length. Showing
the address costs nothing: the token reaches only that inbox, or the attacker
who minted it for their own account. If the token has no hint or cannot be
decoded, it says "the account it was sent for". It also warns when a stored
session would be replaced. "Not now" makes no verify request, leaves the stored
tokens alone and removes the token from the address bar, so the link stays
unspent. The hint is plain ASCII, so `atob` decodes it exactly. It is
display-only: the client reads it without verifying the signature and writes it
with `textContent`, and it authorises nothing. The server still verifies the
whole token at `/auth/magic-link/verify`. It appears only inside the mailed
token and in no HTTP response, so the request endpoint's single response is
unchanged. The prompt does not bind the link to the browser that requested it,
so a link opened on another device still works. Links minted before the hint
existed get the fallback wording.

**Blast radius of a revocation.** `revoke_user_tokens` revokes all refresh
tokens **and** voids unused one-time tokens — a pending reset link is a
credential too. It runs on password change, password reset and account deletion.

**Logout ends one device, authenticated by its refresh token.** `POST
/auth/logout` revokes the single `refresh_tokens` row named by the refresh token
in the body, scoped to that token's own `sub`, and leaves other devices and
pending links alone. This is a deliberate exception to the rule that a write to
a user's own data takes `get_current_user`: the credential being ended is the
proof, as it is on `/auth/refresh`. Requiring a live access token meant a
visitor whose token had expired got a 401, nothing was revoked, and the 30-day
refresh token outlived the sign-out. The signature and `type` are verified;
expiry is not, because revoking a dead token is harmless. A bearer without a
body still works (its `sid` names the session), and the response is identical
whether or not a row matched.

---

## Password handling

**bcrypt over a SHA-256 hex digest** (`get_password_hash`). The pre-hash
sidesteps bcrypt's 72-byte truncation, under which two long passwords sharing a
72-byte prefix are the same password.

`verify_password_scheme` returns `(matched, needs_rehash)`, so a legacy row
(bcrypt over the raw password) is transparently upgraded on the one occasion the
plaintext is available — a successful login. Without that flag the fallback
branch would be load-bearing forever and no row would ever migrate.

**Breach checking** — `hibp_service.check_password_breached` uses the Have I Been
Pwned range API with k-anonymity: only the first 5 characters of the SHA-1 hash
leave the process. 5-second timeout, and it **fails open** so an HIBP outage
does not block password changes. Applied on `/auth/change-password` and
`/auth/reset-password`; **not** on `/auth/register`.

**Reuse prevention** — a new password is checked against the current hash plus
the last `PASSWORD_HISTORY_LIMIT` (5) archived hashes, which are pruned after
each change.

**Minimum length** — 8 characters, enforced by the Pydantic schema. There is no
complexity rule; `auth-ui.js` shows a strength meter and checklist as guidance.

---

## Account lockout

Two tallies, each `LOCKOUT_THRESHOLD` (5) attempts before it locks for
`LOCKOUT_DURATION` (15 minutes):

| Tally | Columns | Counts a wrong… | Cleared by |
| :--- | :--- | :--- | :--- |
| **Password** | `failed_login_attempts`, `locked_until` | password at login, and on every route that re-checks one: change-password, delete-account, 2FA enable, 2FA disable, recovery-code regeneration | any correct password; a password reset; a completed 2FA sign-in |
| **Code** | `totp_failed_attempts`, `totp_locked_until` | TOTP code at `/2fa/verify`, 2FA enable, 2FA disable and recovery-code regeneration, including a replayed code; a wrong or already-spent **recovery code** at `/2fa/verify` or 2FA disable | a correct, unreplayed code (TOTP or recovery code) |

**Reserve before verify.** `reserve_attempt` numbers the attempt with an atomic
`UPDATE … RETURNING` and commits it *before* the credential is checked, and
refuses without checking once the number passes the threshold. The count used
to be taken after a wrong answer, as a read-modify-write on the row the request
loaded first: parallel guesses all read the same count, so N of them recorded
about one, and all N had passed the lock check before any was recorded, so
every one was checked. Guarded by `test_parallel_guesses_are_not_all_checked`.

**Why two tallies.** One tally used to hold both, which was itself the fix for a
real bug: the second factor was once outside the lockout entirely, so a
six-digit secret could be walked through at will. Separate tallies keep that
fix and close two holes the sharing opened:

- `verify_2fa_login` could not tell a lock from password guesses from one from
  code guesses, so five wrong passwords from anywhere locked the owner out of
  the magic-link route too. It now checks only the code tally: a pre-auth token
  already proves the password or the inbox.
- A password reset cleared the shared tally, so anyone holding the inbox could
  reset, sign in, try five codes and reset again. The reset clears the password
  tally only.

A correct password clears the password tally even when a code is still owed.
The old rule kept the tally until the code checked out, because clearing it let
an attacker who knew the password reset the code count by logging in again.
The code count is separate now, and a correct password does not touch it.

**An expired lock returns a full set of attempts.** A lapsed `until` resets its
tally, which is the half that used to be missing: the count only ever reset on a
*successful* sign-in, so someone who had been locked out came back fifteen
minutes later still carrying five, and one more mistyped password locked them
out again. The reset is keyed on the `until` the request saw, so when several
arrive together only one resets and the rest count on from it.

**A lock is invisible at login.** `/auth/login` answers a locked account with
the same 401 and body as a wrong password or an unknown address (see below).
The routes behind a bearer or pre-auth token still say "locked", because their
caller has already proven the account exists.

The cost is bounded and deliberate: a guessing attacker gets 5 attempts per
15-minute window per tally, however many requests run in parallel, under an
auth rate budget of 5 requests a minute per client.

---

## Two-factor authentication

TOTP via `pyotp`, enrolled with a QR code returned as a base64 data URI.

- `/auth/2fa/setup` **refuses** when 2FA is already enabled. Re-enrolling would
  overwrite the secret the authenticator already holds without clearing
  `is_totp_enabled`, locking the account behind a factor nobody can produce —
  and would let anyone holding a stolen access token swap the second factor for
  one of their own.
- `/auth/2fa/enable` and `/auth/2fa/disable` both require the current password
  **and** a valid code. Re-authentication is the point: an access token is not a
  password, so without it a stolen token could bind an attacker's authenticator
  to an account that had no second factor — locking the owner out rather than
  merely reading their data.
- Both run the same order — **password (on the password tally) → state → code
  (on the code tally) → mutate → revoke → notify**. A wrong password or a wrong
  code counts toward its tally; a *state* error ("2FA is not enabled") does not,
  because it refuses every caller equally and counting it would let a prober
  lock arbitrary accounts.
- A code is **single-use within its 30-second step** (RFC 6238 §5.2).
  `consume_totp` claims the step with a conditional `UPDATE` on
  `users.totp_last_step`, so a code seen over a shoulder or relayed by a
  phishing proxy cannot be used again, and two requests presenting the same
  code cannot both win. A replay counts as a wrong code.
- Turning the second factor on or off revokes every **other** session
  (`revoke_all_other_sessions`, so the caller keeps the session they are working
  in) and emails the account owner, matching what a password change already did.
- The pre-auth token issued between password and code is single-use, and is
  burned **before** the code is checked. Without that, capturing one bought
  unlimited attempts at a six-digit code for its full five-minute life. The
  consequence is that every failed challenge is terminal — the client starts the
  sign-in again rather than retrying on a spent token.
- **A deleted account comes back only with every factor it had.** A password
  login to an account deleted within `ACCOUNT_REACTIVATION_WINDOW` reactivates
  it, but with 2FA on the password is only half of that: `authenticate_user`
  answers `requires_2fa` and leaves `deleted_at` and `is_active` as they are,
  and `verify_2fa_login` reactivates the account (`_reactivate`, logged as
  `account_auto_reactivated`) only after a code passes (a TOTP or a recovery code). A wrong
  code leaves it deleted. The pre-auth token records where it came from in a
  `via` claim - `"password"` from `authenticate_user`, `"magic_link"` from
  `verify_magic_link` - and `verify_2fa_login` admits a deleted account only
  when `via == "password"`. A magic-link pre-auth token therefore cannot
  reactivate one, which closes the race where a link redeemed while the account
  was being deleted would otherwise bring it back; a token with no `via`
  (minted before the claim existed) counts as not `"password"`. Before this, the password alone cleared `deleted_at`
  and committed before any code was checked, so someone holding only the
  password could undo the owner's deletion and stop the 30-day purge. A deleted
  account without 2FA still reactivates on the password alone, and
  `verify_2fa_login` still refuses an inactive account that was never deleted.
- `/auth/2fa/verify`, `/auth/2fa/enable` and `/auth/2fa/disable` are on the
  strict 5/min auth rate budget, alongside `/auth/magic-link/request`.
  `/auth/2fa/setup` is deliberately **not**: it guesses nothing, and the budget
  is shared across every path on it, so putting setup there would spend the
  allowance the enable step needs seconds later.
- Every TOTP-only code field (enable, recovery-code regeneration, Hunter
  step-up) is bounded to exactly six digits at the schema, so a malformed code
  is refused before it reaches `pyotp`. The sign-in and disable fields also take
  a recovery code (below); anything that is neither is a 422 before it reaches
  the lockout tally.

### Recovery codes

A lost authenticator no longer needs an operator: enabling 2FA returns a set of
single-use recovery codes (`server/services/recovery_codes.py`, table
`user_recovery_codes`, `docs/DATABASE.md`).

- **The set.** Ten codes, each ten characters of Crockford base32 drawn with
  `secrets` (50 bits), shown as `xxxxx-xxxxx`. The plaintext exists only in the
  response body of `/auth/2fa/enable` and `/auth/2fa/recovery-codes`; it is
  never stored or logged, and the SPA shows it once and drops it from the DOM
  when the owner dismisses it or closes the dialog.
- **Normalisation.** Whitespace and `-` are stripped, case folds, and `o`→`0`,
  `i`/`l`→`1`, so a code copied off paper in any of the usual ways still
  matches. Raw input over 16 characters, or anything that does not normalise to
  ten alphabet characters, is a 422 at the schema.
- **Hashing.** Only an HMAC-SHA256 of the normalised code is stored, keyed on
  `HMAC(JWT_SECRET, "2fa-recovery-codes-v1")`. A 50-bit code under plain SHA-256
  could be walked offline from a database dump; with a server-side key a dump
  alone gives nothing. The cost: **rotating `JWT_SECRET` voids every account's
  recovery codes.** The TOTP keeps working, and each owner regenerates
  (`docs/CONFIGURATION.md`).
- **Where a code is accepted.** `/auth/2fa/verify` and `/auth/2fa/disable`
  only. Six digits are always a TOTP; anything else the schema let through is
  checked as a recovery code (`consume_second_factor`). Enable, regeneration
  and Hunter's `POST /hunter/step-up` take a TOTP only: a recovery code exists to
  get the owner back in, not to re-authenticate a sensitive action, so one
  leaked code cannot quietly mint a set its holder knows or unlock Hunter's
  vault.
- **Same lockout.** A recovery code is checked inside the existing code tally:
  a wrong or spent code counts as a wrong code, a locked account refuses even a
  valid one, and the detail stays `"Invalid 2FA code"` either way, so the
  response never says which kind of code was tried.
- **Single use, race-safe.** `consume_recovery_code` is one conditional
  `UPDATE … SET used_at` on the unused row with a matching hash, succeeding only
  when `rowcount == 1`, so two requests presenting the same code cannot both
  win.
- **Lifecycle.** The set is written in the same commit that turns 2FA on (so 2FA
  is never on without one), deleted in the same commit that turns it off (a set
  outliving its factor would be a second factor for an account that has none),
  and replaced wholesale by `POST /auth/2fa/recovery-codes` - password **and** a
  TOTP, on the strict auth budget, 400 if 2FA is off. Regeneration revokes
  every other session, as enable and disable do, so a session minted with a
  leaked code does not outlive the set; both code-bearing responses are
  `Cache-Control: no-store`. `scripts/clear_2fa.py` deletes the
  set too. The rows cascade with the user.
- **Notifications.** A sign-in with a recovery code emails the owner how many
  codes remain, and is audited as sign-in method `2fa_recovery_code`;
  regeneration sends its own "recovery codes regenerated" mail; disabling with a
  recovery code sends both the 2FA-disabled mail and the used-code mail (0
  remaining). No mail ever carries a code, and these senders log the user id,
  never the address, and only the exception type and SMTP code on failure.

---

## Account enumeration resistance

| Surface | Defence |
| :--- | :--- |
| `/auth/login` | One 401 and one body (`LOGIN_FAILED_DETAIL`) for an unknown address or username, a wrong password, a soft-deleted account past its window **and a locked account**, and **two** bcrypt verifications on every one of those paths - which is what a wrong password costs (the prehash check, then the legacy one). Both email and username logins share this identical timing parity |
| `/auth/register` | One 202 and one body whether or not the address has an account, at the cost of one bcrypt hash either way. An existing address is mailed a "you already have an account" note instead of a link. "Email already registered" was a direct oracle. Username availability is validated upfront or upon form submission |
| `/auth/username-available` | Public endpoint returning boolean availability. Rate-limited to 20/min/IP to prevent handle scraping. Unverified accounts hold handles for 7 days before squatting takeover is permitted |
| `/auth/forgot-password` | One generic 200 for every outcome: unknown address, inactive user, success |
| `/auth/magic-link/request` | Same generic 200 contract, for an unknown address, a verified account and a never-verified one. The never-verified branch mails the account-setup link instead of a magic link but does the same request-path work: one token insert, one commit, one background mail |
| Email delivery failures | Logged, never surfaced — "your mail server is down" through that channel would also leak which addresses are real |
| `Server-Timing` | Left off `/auth/*`. It is exposed cross-origin, and a millisecond-accurate handler time with the network jitter taken out is exactly what a timing attack wants |
| Session-scoped endpoints | 403 with an identical body whether or not the session exists |
| `/chat/history/{id}` | Ownership is part of the `WHERE` clause, so another user's conversation is indistinguishable from a missing one |

Guarded by `test_forgot_password_does_not_reveal_whether_an_account_exists`,
`test_magic_link_does_not_reveal_whether_an_account_exists`,
`test_registration_answers_the_same_whether_or_not_the_address_has_an_account`,
`test_every_login_refusal_costs_the_same_two_verifications` and
`test_an_unknown_session_is_indistinguishable_from_a_forbidden_one`.

---

## Anonymous session capability tokens

`server/auth/session_token.py`.

Activity endpoints identified a visitor only by the `session_id` in the URL and
checked nothing else. Anyone holding or guessing an id could read that visitor's
full behavioural trail and device metadata, or write events attributed to them —
and `POST /events` answered 404 for an unknown session and 201 for a real one,
which turns the id space into something you can probe.

Requiring a login is not an option: these sessions exist precisely so an
anonymous visitor can be tracked. So the session is handed a capability token at
creation and must present it afterwards:

```
token = hmac_sha256(JWT_SECRET, "analytics-session:" + session_id)
```

- **Domain separator** — the `analytics-session:` prefix means a value signed
  here can never be mistaken for one signed elsewhere under the same key.
- **Stateless** — an HMAC over the id needs no storage and cannot be derived
  from the id alone.
- **Constant-time comparison** — `hmac.compare_digest`; a plain `==` leaks the
  shared prefix length through timing.
- **Transport** — `X-Session-Token` header (preferred), an `HttpOnly;
  SameSite=Strict` cookie named per session, `rj_session_token_<session_id>`
  (automatic, and the only option for `EventSource`), or
  a deprecated `?session_token=` query parameter kept only for clients cached
  from before the cookie existed. The query form put a bearer credential into
  the web server's access log, browser history and any `Referer` the page
  emitted.
- **`HttpOnly`** keeps the cookie out of reach of any script on the page,
  including a compromised third-party bundle.
- **Batch integrity** — `create_events_bulk` asserts access for **every** row.
  One batch, one session: this stays a hard failure for the whole request,
  because it is an authorisation boundary rather than a vocabulary mismatch.

Rotating `JWT_SECRET` invalidates every live session token as well as every JWT.

---

## Routes without a login

Every route whose dependencies include neither `get_current_user` (which `require_admin`,
`require_permission` and `require_step_up` all reach) nor `require_session_access`. A
route that is not here and takes no guard is a bug. `test_public_routes.py` works the
list out from the application and compares it with this table, both ways. All of them
sit under the per-IP rate limits [below](#rate-limiting-and-cost-controls); the last
column says what else stands in for a login.

| Route | Why it has none | What guards it |
| :--- | :--- | :--- |
| `POST /chat`, `POST /chat/stream`, `POST /chat/summarize` | The visitor-facing demo; a signed-in user is recognised, never required | Chat rate budget, free-message cap, Bedrock concurrency, conversation size |
| `POST /sessions` | Creates the anonymous visit itself | A token is worth one session's own trail, and the stream cap bounds what it can hold open |
| `POST /events`, `POST /events/bulk` | Record an anonymous visit | The session's capability token, checked in the handler (`assert_session_access`) because the id is in the body: the write is refused without it |
| `POST /contact` | The contact form | Length-bounded fields and a honeypot; the inbox that reads them is admin-only |
| `GET /theme` | Every visitor needs the site's default theme (ADR-033) | Read-only, three colours and a mode; the writes take `require_admin` |
| `GET /health` | The deploy gate and an outside probe have no account | Read-only: `ok`, or a fixed 503 text. The cause of a failure goes to the log |
| `GET /system/pipeline` | A probe has no account, and a visitor's dashboard gets the same figures on its own stream | Read-only counters from memory: no database query, no session, address or account. An error is a fixed text or the exception's type, never its message, which could name the broker |
| `GET /analytics/app/overview`, `GET /analytics/app/funnel`, `GET /analytics/app/locations`, `GET /analytics/app/llm` | The SPA's App activity tab | Aggregates only, cached for a minute; whole-week windows for places ([Owner analytics](#owner-analytics)) |
| `POST /auth/register`, `POST /auth/login`, `POST /auth/2fa/verify`, `POST /auth/magic-link/request`, `POST /auth/magic-link/verify`, `POST /auth/verify-email`, `POST /auth/resend-verification`, `POST /auth/forgot-password`, `POST /auth/reset-password` | Signing in, or getting back in, comes before having a token | The password, code or mailed single-use token each one checks; the account lockout; one answer for known and unknown addresses |
| `POST /auth/refresh`, `POST /auth/logout` | The access token may already have expired | The refresh token in the body, which is the credential being rotated or ended. Sign-out without a body falls back to the bearer token |
| `GET /auth/username-available` | Asked while signing up | Its own rate budget; it says whether a name is free, and nothing about who holds it |
| `GET /hunter/mail/oauth/google/callback`, `GET /hunter/mail/oauth/microsoft/callback` | The provider's redirect carries no bearer token | A transaction cookie, a single-use state, the PKCE verifier and the account's own verified address ([Hunter](#hunter)) |
| `POST /dev/seed` | Seeds a developer's empty database | Not mounted unless `TESTING` or `ALLOW_DEV_SEED` is `true` when the API starts, and refused with 403 while `ENVIRONMENT` or `APP_ENV` is `production`. Nothing else guards it: whoever reaches it gets verified accounts with a password of their choice, so neither flag belongs on a reachable host |

---

## Rate limiting and cost controls

| Control | Value | Guards |
| :--- | :--- | :--- |
| Auth rate budget | 5/min per client | Credential stuffing on login, register, reset, 2FA verify, magic link, and the re-authentication/account routes (change-password, change-username, delete-account, 2FA enable/disable), and the Hunter and Quant step-ups (`/hunter/step-up`, `/quant/step-up`) |
| Username check budget | 20/min per client | Dedicated sliding-window rate limit on `/auth/username-available` to prevent automated handle scraping while accommodating debounced UI checks |
| Chat rate budget | `CHAT_RATE_LIMIT_PER_MINUTE` (60/min) | The only endpoint that spends money per call and takes no authentication |
| Admin logs budget | 120/min per client (`ADMIN_LOGS_RATE_LIMIT_PER_MINUTE`) | `GET /admin/logs` is admin-only, but each request may scan 5,000 buffered entries and live tail polls every 3 s; its own bucket keeps that out of, and bounded apart from, the general budget |
| General budget | `RATE_LIMIT_PER_MINUTE` (1000/min) per client | Everything else |
| Free-message cap | `CHAT_FREE_MESSAGE_LIMIT` (6) | Unlimited anonymous inference. The browser enforced this first; the server now does too, because calling the API directly bypassed it entirely |
| Bedrock concurrency | `CHAT_MAX_CONCURRENCY` (8) | Unbounded parallel inference. `/chat/summarize` takes a slot too — it once took none and could drive concurrency straight past the cap |
| SSE stream cap | `MAX_STREAMS_PER_SESSION` (2) | Worker-slot exhaustion. A session token costs one unauthenticated POST |
| Body size | `MAX_BODY_BYTES` (1 MiB) | Memory exhaustion and oversized payloads |
| Conversation size | 60 messages / 8,000 chars each / 24,000 total | Token-cost inflation |

`_normalise_path` strips the optional `/api` mount prefix **before** matching, so
the strict budgets cannot be sidestepped by adding four characters to the URL.
Guarded by `test_auth_routes_are_strict_limited_under_both_mount_prefixes`.

"Per client" means per IPv4 address, or per **/64** for IPv6 (`_rate_bucket`).
Keyed on the full address, one ordinary IPv6 allocation handed an attacker 2^64
separate 5/min auth budgets. An IPv4-mapped address counts as its IPv4.

`system_prompt` is not accepted from callers. It was once passed straight to
Bedrock, unauthenticated and unbounded, which both turned the site's AWS account
into a free general-purpose LLM and allowed up to `MAX_BODY_BYTES` of input
tokens per request — `CHAT_FREE_MESSAGE_LIMIT` counts *messages*, so one short
message carrying a megabyte of system prompt passed every check.

`model_id` is ignored for the same reason. The allowlist always carried a
Sonnet-class id whatever the environment said, so an anonymous caller could
upgrade every request to several times the default's price. Every turn runs on
`DEFAULT_MODEL_ID`, and there is no allowlist left to configure. A Bedrock
failure reaches the client as fixed text plus a request id; the raw message,
which carries the account id and role ARN, is only logged.

---

## Input validation

- **Pydantic v2 everywhere.** Types, lengths, literals and enum-style unions on
  every request body.
- **`role` is `Literal["user","assistant"]`.** It was a bare `str`, so any value
  round-tripped into the Bedrock payload.
- **`event_data` ≤ 4096 bytes serialised**, `page_path` ≤ 256 characters,
  enforced by a validator shared between the single and bulk schemas so the cap
  cannot drift.
- **UUID path parameters** are parsed by FastAPI; a malformed id is a 422 before
  any handler runs.
- **SQL** is entirely SQLAlchemy ORM/Core with bound parameters. There is no
  string-built SQL in the codebase.
- **Client IP** is resolved server-side and never accepted from a body.
  `X-Forwarded-For` is honoured only when the direct peer is in
  `TRUSTED_PROXY_IPS`, and the walk takes the rightmost non-proxy address.
  That setting defaults to loopback, so a directly-reachable API ignores the
  header entirely and a remote caller cannot choose its own rate-limit bucket
  or forge the `ip_address` recorded on a session. It was empty, which was not
  a spoofing risk but collapsed every rate-limit bucket into one for the whole
  site, since every proxied request resolved to the proxy's own address.

---

## Output encoding and XSS

- **`escapeHTML()`** escapes all five significant characters, including **both**
  quote forms, by regex rather than a `textContent → innerHTML` round-trip. The
  round-trip left `"` untouched, and six call sites interpolate into
  double-quoted attributes — where a quote closes the attribute early and
  anything after it parses as further attributes, `onmouseover` included. One of
  those sites is fed by `page_path`, which is visitor-controlled **and
  persisted**, so it was a stored injection.
- **Terminal output is structural.** Every builder in `js/terminal/output.js`
  writes through `textContent`, so a command handler cannot inject markup even
  if it forgets to sanitise.
- **Markdown is sanitised, and carries no images, form controls or inline
  styles.** `renderBotHTML()` is `finishCodeBlocks(sanitizeReply(marked.parse(text)))`;
  `sanitizeReply` runs `DOMPurify.sanitize(…, RENDER_SANITIZE_CONFIG)`, which
  sets `FORBID_TAGS` to `img`, `image`, `form`, `input`, `button`, `textarea`,
  `select`, `option` and `style`, and `FORBID_ATTR` to `style`, `hidden` and `id`. A marked renderer turns a markdown image into a
  link, and the whole thing degrades to escaped plain text with `<br>` if either
  global is missing. DOMPurify's default kept `<img>`, so a reply could make the
  page fetch any URL it named - a tracking pixel, or conversation text carried
  out in the URL; `img-src 'self' data:` backs that. It also kept form controls
  and `style` attributes, which `style-src-attr 'unsafe-inline'` lets through,
  so a prompt-injected reply could draw a full-page "session expired" form
  posting a password to any path on `formsubmit.co`. `marked` emits neither, so
  no legitimate answer loses anything, and the pinned `form-action` (below)
  backs it. A DOMPurify `uponSanitizeAttribute` hook, added and removed around
  that one call (other `DOMPurify.sanitize` callers are untouched), keeps
  `class` only when every token matches `^(language-|hljs)`; `FORBID_ATTR`
  drops `hidden` and `id`, so a reply
  cannot borrow the site's own classes to draw a convincing panel or hide
  content from the reader.
- **Site theme colours** (ADR-033) reach CSS custom properties only after
  matching `^#[0-9a-fA-F]{6}$`: on the server (`server/schemas/theme.py`, 422
  otherwise, stored lower-cased) and again on the client (`isHexColor` in
  `theme-customizer.js`, used by `site-theme.js` and the admin Theme tab).
  `theme-bootstrap.js` re-checks the cached `rj_theme_default` before first
  paint and pattern-checks each derived palette value (no `:` or `/`, so no
  `url()`), because `localStorage` can be edited.
- **Code copy buttons** are added by `renderBotHTML` after `DOMPurify.sanitize`,
  only to a `<pre>` whose sole element child is one `<code>`, and copy that
  `pre > code`'s `textContent`; a `<pre>` carrying a hidden extra `<code>` gets
  no button, and a decorated `<code>` is flattened to plain text first, since a
  reply's raw block could otherwise keep `<rp>` or a closed `<details>` - kept
  by DOMPurify, hidden by the browser - so the copied text is the text on screen. The copy and retry click
  handlers match only `button.code-copy-btn` and `button.retry-btn`, and every
  `<button>` in a reply was built by the module, so a reply's
  `<span class="code-copy-btn">` or `<span class="retry-btn" data-retry-text>`
  does nothing. Syntax highlighting is applied after sanitizing too, so its
  classes come only from the module; the language name, which the highlighter
  interpolates unescaped, is accepted only if it matches `^[a-z0-9+#-]{0,20}$`.
  The one piece of module-built chat HTML that must keep a button - the failed
  turn's error card and its Retry - skips the reply sanitizer through
  `appendMessage(…, { trusted: true })`, with both interpolations escaped. The
  renderer used to emit them with the source URI-encoded in a `data-code`
  attribute; once the sanitizer began forbidding `button`, that would have
  stripped them, and a sanitizer that let them through would also let a reply
  forge one carrying any clipboard text it liked. Now no button comes from the
  model at all, and no code content is ever interpolated as markup.

---

## Content Security Policy

Two policies apply.

**Page-level** (`<meta>` in `index.html`) — see
[`FRONTEND.md`](FRONTEND.md#content-security-policy) for the full text.
Highlights: `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`,
`form-action https://formsubmit.co/inboxtorj@gmail.com`, `script-src 'self'`
plus three `sha256-` pinned inline scripts, `font-src 'self'`,
`img-src 'self' data:`. The shipped copy (`dist/index.html`) drops the two
loopback `connect-src` origins that local development needs.

`form-action` names the exact URL the no-JS contact form (`#contact-form`)
posts to, not the bare host, so a form injected into the page cannot post to
another path on `formsubmit.co`; a test asserts the directive equals the
form's `action`, in `frontend/` and in `dist/`, so the two cannot drift. The
JavaScript path posts with `fetch` and needs only `connect-src`.

**Server-level** (`.htaccess`) — `Content-Security-Policy: frame-ancestors
'self'`, which a `<meta>` CSP cannot express.

The pinned inline hashes are enforced in CI by `scripts/check_csp_hashes.py`,
which fails both on a script with no matching hash and on a declared hash that
matches no script. `frontend/index.html` is in `.prettierignore` so `npm run
format` cannot silently break them.

---

## Transport and headers

From `frontend/.htaccess`:

| Header | Value |
| :--- | :--- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `SAMEORIGIN` |
| `X-XSS-Protection` | `0` - the auditor it enabled is gone, and `mode=block` could itself be abused |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Content-Security-Policy` | `frame-ancestors 'self'` |
| `Permissions-Policy` | `camera=(), geolocation=(), microphone=(self)` - the chat's voice input keeps the mic |

Every one is `Header always set`, so Apache's own error pages carry them too.

From the API: `X-Request-ID` and `Server-Timing` on every response, both
explicitly CORS-exposed. CORS allows credentials, so the origin list is the
control that matters — it is never `*`. Localhost origins, a dev list and a
localhost-only regex, apply only while `CORS_ORIGINS` is unset, and the API logs
a warning at startup when it is, so production must set it
(`cors_policy()` in `server/config/settings.py`; `docs/CONFIGURATION.md`).

The session cookie is `Secure` only over HTTPS, so plain-HTTP local development
still works while production always gets it.

> HSTS is not set in `.htaccess`. If TLS termination is entirely under your
> control, adding `Strict-Transport-Security` is a cheap win.

---

## Secrets handling

- **No secret has a fallback.** `JWT_SECRET` is required, must be ≥ 32
  characters with at least 10 distinct, and is rejected if it equals the
  placeholder that shipped in this repository — which is public in the git
  history, so any token signed with it must be treated as forgeable — or
  contains `replace-me` / `change-me` / `changeme`. `.env.example` leaves it
  empty: its old placeholder was 35 characters, passed every check, and would
  have let anyone reading the repository mint a token for any user.
- **`.env*` (bar `.env.example`), `*.pem`, `*.key` and SSH keys are gitignored**,
  and the deploy's rsync **excludes `.env*`**, so a deploy can never overwrite
  host configuration or publish a local file.
- **The deploy key never shares a job with package code.** `frontend-check`
  builds `dist/` with no secrets in reach and hands it over as an artifact; the
  deploy job writes the key and runs no `npm` at all. Secrets reach the shell
  through `env:`, never `${{ }}` inside `run:`, where a quote or `$(` in a value
  would be evaluated.
- **AWS credentials** come from the instance profile in production; none are in
  the repository.
- **Hunter's keys have no fallback either.** An unset `HUNTER_*_KMS_KEY_ID`
  makes that purpose answer 503 rather than seal under anything else, and an
  unset `GOOGLE_OAUTH_CLIENT_SECRET` or `MICROSOFT_OAUTH_CLIENT_SECRET` leaves
  that provider unavailable. Sealed values and the client secrets are never
  logged (see [Hunter](#hunter)).
- **The browser worker has a file of its own.** `/etc/hunter-worker/worker.env`
  holds the `hunter_worker` role's `DATABASE_URL` and the worker's settings,
  and must never hold an AWS credential, `JWT_SECRET` or a
  `HUNTER_*_KMS_KEY_ID`: the worker exits 78 naming any it finds
  (`docs/CONFIGURATION.md`, "The browser worker's environment").
- **Reset and magic-link tokens are never logged in full** — only a 12-character
  SHA-256 prefix, enough to correlate log lines without putting a working
  account-takeover credential into the log stream.
- **JWT parse errors are raised `from None`**, so parser internals never reach
  an unauthenticated caller. The cause is logged instead.
- **CI's `JWT_SECRET`** is an explicit test-only value; production reads its own
  from the service environment.

---

## Agent guardrails

Coding agents (Claude Code under `.claude/`, Antigravity under `.agents/`) run
with the repository's `.env` on disk. These hooks hold the line around it;
`scripts/check_agent_config.py` fails CI if any of the wiring goes missing.

- **Reading secrets.** `.claude/settings.json` denies `Read` and `Edit` on
  `.env` and `.env.*` (bar `.env.example`), and `protect-bash-writes.py` refuses
  the same files from the shell, as Antigravity's guard does from its own: any
  `.env*` at any depth (bar the committed templates), named literally or by a
  glob or brace whose last part starts with a dot and could name one
  (`cat .e*v`, `.e{n,}v`, inside `$(...)`, after a `cd`), judged by name, not
  by the tree - unless single quotes stop the shell expanding it (weekly audit
  20261122-S4 and its security review). It is a tripwire for the agent, not a boundary - a name built
  at run time is not something a reading of the command text can follow.
  `.antigravityignore` must ignore `.env*` and carve `!.env.example` back out.
- **Writing credentials.** `.claude/hooks/_secret_patterns.py` holds six
  vendor-prefixed shapes - an AWS access key id (`AKIA` or `ASIA` followed by 16
  characters), a private key block, a GitHub token, a Slack token, an Anthropic
  API key and a Bedrock API key - with no entropy heuristic. Every guard reads
  that one list: `protect-secrets.py` (Claude Code `PreToolUse` on `Write`,
  `Edit` and `NotebookEdit`), and, through `.claude/hooks/_shell_rules.py`,
  `protect-bash-writes.py` and `.agents/hooks/pre_tool_guard.py` for both tools'
  shells; Antigravity's guard reads it for file edits too. For `Edit` and
  multi-edits `protect-secrets.py` also scans the file as it will read after the
  replacements and refuses what the edit adds, so a key cannot be assembled from
  a prefix already on disk (Antigravity's guard still scans the new text only).
  On the shell path the
  rule covers a command that writes a tracked, non-test file and one that keeps
  or publishes its own text: `git commit -m`, `git notes`, `gh pr create --body`,
  a diff handed to `git apply` or `patch`. `tests/**`, `frontend/tests/**` and
  `scripts/tests/**` are exempt, and nothing else is: no inline comment clears a
  line, because a refusal that named one would teach an agent to append it. A
  refusal names the rule, the file and the line, and shows at most the
  four-character prefix, never the value.
- **Live migrations.** `alembic upgrade`, `downgrade` and `stamp` migrate
  whichever database `DATABASE_URL` names. `_shell_rules.live_migration` reads
  the utility each part of a command really runs - through `timeout`, `sudo -u`,
  `env`, `uv run`, `python -m`, `bash -c` and the like - so both tools give one
  answer. In Claude Code, `protect-bash-writes.py` turns it into a `PreToolUse`
  `permissionDecision: "ask"`, so the person confirms each one; Antigravity's
  guard, which has no documented "ask", denies with the reason. The offline
  `--sql` form, read-only subcommands and text that merely mentions the words
  pass. `readonly-bash.py` still refuses them to read-only agents.
- **Read-only agents run only the repository's code.** `readonly-bash.py` lets the
  verifier and the reviewers run `npm`, `node --test`, `pytest`, `python` and
  `alembic` only from the repository root (Alembic also from `server/`), on
  nothing outside it, and with no variable set that could load something else
  (`NODE_OPTIONS`, `HOME`, `npm_config_*`). git reads this repository only. Such an
  agent can redirect output to `/tmp` and nowhere else, so a tool pointed there would
  run code nobody reviewed; the tools themselves write only their usual ignored
  output (`dist/`, `.coverage`, caches). `xargs` feeds only tools that cannot write,
  and a word that the shell still has to expand is refused where it could become an
  option or a script. **This is not a sandbox**: an allowed `npm test` runs project
  code, so what bounds a hostile agent is the session it runs in. In Antigravity,
  `.agents/hooks/pre_tool_guard.py` applies the same policy to the shell of every
  subagent (`check_subagent_command`). Its hook input says that a subagent is calling
  (`rootConversationId` differs from `conversationId`, sent from App 2.38.0 and CLI
  1.5.22) but not which one, so an implementer is held to it too. Three commands that
  regenerate files stay open, each in one exact form (`REGENERATORS`): `npm run
  format`, `python3 scripts/check_docs.py --fix` and `alembic revision -m '...'`. The
  message of the last is plain words only, since Alembic copies it into the new file as it
  is and a quote in it could start code. An
  older Antigravity sends no such field, and there the rule does nothing. The main
  agent is not restricted.
- **Migrations and templates.** A committed migration under
  `server/alembic/versions/` or any file under `.claude/templates/` is never
  changed, moved or deleted through the shell, and neither is a folder that holds
  one (`rm -rf server/alembic/versions`). `_shell_rules.immutable_write` makes the
  call for both tools' guards, `protect-bash-writes.py` and
  `.agents/hooks/pre_tool_guard.py`. It follows a `cd`, the folder the tool runs in,
  `git -C`, `~`, wrappers such as `timeout`, `bash -c`, a `find` or a listing piped into
  `xargs`, a script's own calls, and PowerShell's cmdlets. It reads the command and does
  not run it, so a name built at run time, or files found by content (`grep -l … | xargs
  sed -i`), get past it: `git diff` and review are what catch those. A hook that runs
  into its `timeout` lets the command through, so both guards refuse one they have not
  read in ten seconds. Reading or copying one stays possible, and so
  does a migration git does not track yet: that is new work. A schema change is a
  new revision (ADR-014); a spec or intent is a new dated file.
- **The Bash guards split a command line where bash does.** They share one lexer
  (`_bash_targets.py`), which `test_bash_lexer.py` compares with bash. Before it, a
  comment with an apostrophe could hide the commands after it from every guard. In a
  heredoc, a shell's script is read as commands, and another interpreter's or a patch
  only for the paths it names. Code that bash runs while it evaluates a word, such as
  arithmetic on a variable read from a file, is out of the lexer's sight.
- **Unreviewed security code.** A turn that changes a security-sensitive path in
  `.claude/hooks/_risk_paths.py`, or a page's CSP or anything above it, with no
  `security-reviewer` run over that state of the code gets one reminder at the
  end of the turn, verifier PASS or not. It reminds; it never blocks. The list
  covers the SPA modules that sanitise, escape or check outside text as well, and
  `test_workflow_gate.py` fails when a module that names a sanitiser is missing from
  it. A module that puts outside text into `innerHTML` and names none is a reviewer's
  to find.
- **MCP servers.** Every server in `.agents/**/mcp_config.json` or a root
  `.mcp.json` must be a loopback URL or be named in `PERMITTED_MCP_SERVERS` in
  `scripts/check_agent_config.py` (empty today). The one committed server is
  `supabase-local`, the local Supabase CLI stack's own endpoint
  (`http://localhost:54321/mcp`), which carries no credential. An unpermitted
  entry may hold an address and nothing else - no `command`, `args`, `env` or
  `headers`, each of which is somewhere a token ends up committed - and the same
  rule reaches `.vscode/mcp.json`, `.cursor/mcp.json`, `.amazonq/mcp.json` and
  `.gemini/settings.json` should one appear. A hosted project
  belongs in the owner's user-level configuration, read-only, never in the
  repository. Agent configuration may also not carry a `file://` URL or an
  absolute home-directory path.
- **The wide net.** The guards are a tripwire for the obvious paste; CI's
  `secret-scan` job runs gitleaks' full rule set over every pull request's tree
  (`docs/OPERATIONS.md`, "`secret-scan`").

---

## PR Autopilot

PR Autopilot (ADR-036) lets an agent push to, and merge, a pull request, so it
adds trust boundaries that `ci.yml` does not have; the full model is
[`AUTOPILOT.md`](AUTOPILOT.md#security-model). `ci.yml` is unchanged: it still
runs untrusted pull request code with no secrets.

- **Only `main`'s code holds a token.** The reconciler (`pr-autopilot.yml`)
  sparse-checks-out `main`'s `scripts/pr_autopilot/` and
  `.github/pr-autopilot.json`; `pull_request_target` never checks out the pull
  request. Its `reconcile` job holds only `GITHUB_TOKEN`; the GitHub App key
  lives in the `pr-autopilot` environment, restricted to `main`, and reaches
  only the `merge` and `publish` jobs. The Anthropic key lives in a separate
  `pr-autopilot-agent` environment, so the job that runs branch code never
  shares one with the key that can push.
- **The agent cannot write.** The `agent` job runs Claude Code with a read-only
  `GITHUB_TOKEN` and `ANTHROPIC_API_KEY` alone (scrubbed from its subprocesses
  by `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`) and produces a patch artifact. A
  separate `publish` job re-validates the repository, pull request number,
  branch and head SHA, re-sanitises the report (branch code can write that
  artifact), applies the patch, runs the path guard on git's own record of the
  staged change rather than on the patch text, and only then pushes with the
  App token.
- **Agents act only for trusted authors.** Remediation runs only on a pull
  request whose author has write access or is a trusted bot, and the
  development agent takes a task only from an issue opened (or a dispatch run)
  by such a user. Reviews count only from write-access people, never a bot,
  and an approval must be of the head commit. A change to a security-sensitive
  path, a page that declares a CSP or the review policy (`REVIEW.md`) needs one.
- **No cache crosses into a release.** The agent job runs on `main`, so it
  saves no cache, and `deploy.yml`'s build restores none.
- **Merges are exact and never privileged.** A merge goes through the REST API
  with the head `sha` the gate checked, so a push in between fails it. It never
  approves, never bypasses branch protection, never pushes to `main`, and never
  edits workflows, lockfiles, lint configuration or `scripts/check_*.py`. A
  security-finding failure (gitleaks, the CSP hash check, the audits) is never
  remediated; the pull request goes to `BLOCKED`.
- **The label is the trust gate.** Only a same-repository pull request labelled
  `autopilot` by a user with write access is managed; `autopilot:merge`
  authorises the merge, and `autopilot:hold` or `PR_AUTOPILOT_MODE=off` stops
  it.
- **Residual risk: the Anthropic key.** The agent job runs a model over
  repository content while holding `ANTHROPIC_API_KEY`, so a prompt injection in
  that content could exfiltrate the key or spend its budget, and code the
  agent runs as the runner user can read it from the agent process, so anyone
  who can push a branch a maintainer then labels can reach it. It is bounded by
  `--max-budget-usd`, by the secret being scoped to the `pr-autopilot-agent`
  environment, by remediating only trusted authors' pull requests, and by
  refusing fork pull requests.
- **Residual risk: the App key and caches.** With no branch protection on
  `main`, the App key can push to `main`; it reaches only the two jobs that
  run no branch code. Code in the agent job could write main-scoped caches
  through the runner's own token and skew another pull request's CI, but not
  a release.

---

## Supply chain

- **Hash-pinned Python locks.** `server/requirements*.txt` are `uv pip compile
  --generate-hashes` output installed with `--require-hashes` by both CI and the
  deploy, so an unpinned or substituted artifact is a hard failure rather than a
  silent upgrade. `test_dependency_locks.py` asserts every direct dependency is
  pinned and every pin carries a hash.
- **`npm ci`** in CI, from the committed `package-lock.json`. The deploy job
  installs nothing.
- **Shipped npm packages are audited, blocking.** `dompurify`, `marked` and Font
  Awesome are `dependencies` because their bytes reach visitors, so
  `npm audit --omit=dev --audit-level=high` covers exactly them; a test holds
  the vendored copies byte-identical to `node_modules`, so that audit is of what
  ships. An unreachable advisory endpoint is a warning, not a failure.
- **`npm run audit`** (everything) runs in CI at `--audit-level=high`,
  non-blocking (`continue-on-error`) because a transitive dev-tooling advisory
  should not stop a deploy — visible rather than silently unrun. It currently
  passes; what remains below that level is a moderate `glob` chain under
  ESLint 8, which only an ESLint 10 upgrade clears.
- **`pip-audit`** checks the production lock, blocking, in `backend-check` and
  the weekly audit. One advisory is ignored, by ID: `CVE-2026-137940`, a crash
  in Pillow's `ImageMath` division with no fixed release as of 2026-12-22.
  Nothing here calls `ImageMath`, neither do `fpdf2` and `qrcode`, and the
  server opens no image files. Remove `--ignore-vuln` from both workflows when
  a fixed Pillow is pinned.
- **Actions are pinned to commit SHAs**, with the release in a comment and
  Dependabot moving them, and every workflow's token is `contents: read`,
  except PR Autopilot's, whose jobs are granted only what each needs
  ([PR Autopilot](#pr-autopilot)).
- **gitleaks** scans every pull request's tree (`secret-scan`), built from
  source at a pinned version that the Go checksum database verifies. Dependabot
  does not track it.
- **Vendored libraries** are copied verbatim from pinned npm packages, not
  fetched from a CDN. With them local, `script-src` is `'self'` alone and there
  is no third-party origin that could be compromised or blocked.
- **Fonts are self-hosted and subset** for the same reason.
- **`ruff`** lints the backend with the defect-finding rule families
  (`F`, `E`, `W`, `B`, `ASYNC`, `C4`). `F821` alone would have caught five auth
  routes that shipped calling service functions that do not exist.

---

## Logging and privacy

Structured JSON via structlog, with `request_id` on every line.

| Practice | Where |
| :--- | :--- |
| IP addresses truncated in log lines | `session_controller.create_session` |
| Tokens logged only as a 12-char digest | `notification_service._token_fingerprint` |
| Client error reports carry `pathname + hash`, never the query string | `error-handler.reportClientError` — this payload is persisted. Mailed tokens now travel in the fragment, and the inline pre-boot script strips them before any module runs, so the hash is clean by the time this or analytics' `page_path` reads it |
| Mailed tokens stay out of server logs and caches | Reset, verification and sign-in links carry the token in the fragment (`/#magic_token=…`), which never reaches Apache's access log; the service worker caches navigations by path, so a query-string token from an older link is not persisted either |
| Client error reports capped and deduplicated | 10 per page load, deduplicated by `name:message` |
| API responses never cached by the service worker | `sw.js` skips `/api/` |
| Bedrock invocation logs get the analytics session id only — never its token, a user id or an IP | `bedrock_service.stream_chat_response` (`requestMetadata`) |
| Analytics click tracking records shape, not content | tag name, whether an id exists, link origin — not text or href |
| A deleted account is deleted | `auth_service.run_account_purger` — 30 days after deletion the row and everything cascading from it goes. "Scheduled for deletion" used to delete nothing |
| Contact-form messages are stored, with nothing about the sender beyond what they typed | `contact_messages` (`POST /contact`) keeps the name, address and message only - no IP, user agent, session or user link. Rows are deleted 365 days after they arrived (`contact_service.run_contact_retention`), and no contact log line - route, service or `send_contact_email` - carries the name, address or message: they log ids, statuses, exception types, the SMTP host and code, never an exception's text (a driver or SMTP error can echo bound parameters or the address). Storage is capped at `CONTACT_STORE_DAILY_CAP` (200) rows per rolling 24 hours, beyond which nothing is stored (`contact_store_capped`, email still sent), and the count and insert are bounded by `CONTACT_PERSIST_TIMEOUT_SECONDS` (2.0) - the global guard on what an anonymous writer can store, alongside the per-IP `CONTACT_RATE_LIMIT_PER_HOUR`. A honeypot hit stores nothing. Disclosed on `/privacy` ("If you use the contact form") |
| An account's chat history leaves the browser at sign-out | `chat.js` `dropForeignSessions()` — rows are tagged with the owning account; anonymous conversations stay |
| Log lines shown in the admin Logs tab are redacted server-side, before serialization | `log_service.sanitize_text` / `sanitize_data`: whole `Authorization`/`Cookie` values, bearer tokens, bare JWTs, AWS key ids, and password/token/secret/api-key values and keys, applied to the message, host and `raw` alike. It is pattern redaction, so a secret in an unrecognised shape can still show. The API's own lines also pass `redact_registered_secrets` before they are written; the Hunter worker's (`hunter-worker.service`, shipped by Vector since 2026-11-03) and httpd's do not, so the patterns are their only filter. Admin-only (`require_admin`) |

The `robots.txt` disallows `/api/`.

---

## Owner analytics
`/admin/analytics/{overview,funnel,locations,llm}` reads across every visitor's
session and takes `require_permission(Permission.OWNER_ANALYTICS)` (ADR-037).
The configured admin and superusers granted **Owner analytics** may see these
aggregates. Role and permissions are read from the live user row on each
request; they are never trusted from a JWT claim, so a revoke takes effect on
the target's next request.

The same four aggregates are also served at `/analytics/app/*` without
authentication (no login required), for the SPA's App activity tab. That
is a deliberate widening: totals, device split, section paths, AI usage and
approximate visitor and session counts per city (or region or country, where
GeoJS gives no city) from stored `ip_locations` rows, but no IP
address, account or per-session row. A city with a single visitor is still
listed: the owner declined merging small counts, so a lone visitor's
approximate city is public, though never their address. The public
`locations` twin therefore answers only rolling windows of whole weeks: `days`
must be a multiple of 7 (`APP_LOCATIONS_MIN_DAYS`; default 28) and a custom
`start_date`/`end_date` is refused, both with 422. Over one quiet day a place
with a single visitor is that visitor's visit record - city, date and session
count. A 7-day floor alone (the owner's decision of 2026-11-14) did not stop
that, because the counts are additive: `days=8` minus `days=7`, or two custom
ranges a day apart, rebuilt any single day (weekly audit 20261122-S1). Two
windows requested at the same moment differ by whole weeks; the same window
polled over time still shows arrivals and departures, at the cache's minute
(Known limitations). Staff keep every window on `/admin`. What a week-long window still lets an observer infer is listed
under "Known limitations". The routes run the same handlers
behind a different gate (overview's and locations' through a thin wrapper), and they sit outside `/admin`, so the generated matrix
still holds every `/admin` route to the admin or its one permission, and the
`ADMIN_EMAIL` kill switch, which is about roles, does not reach them. `page_path` is
visitor-supplied (≤ 256 characters) and the report sets it with `textContent`,
so it can put arbitrary words in front of readers but never markup.
A report not already cached is a windowed scan of up to a year, so the public
twins answer from an in-process cache: each report is computed at most once a
minute per window and `limit`, concurrent misses compute once, and at most 64
answers are held. Repeating a request costs nothing; cycling windows still
costs one scan per new window, on the general per-IP budget.

The admin is identified by a **verified** email matching `ADMIN_EMAIL`
(ADR-026). Unset, it defaults to `inboxtorj@gmail.com` - already public as the
contact address, and useless to anyone who cannot read that inbox, since an
unverified account at the address resolves to `user`. Delegated access uses
`users.superuser_granted_at` plus five permission columns (`perm_*`, ADR-037):
a superuser holds exactly the permissions the admin granted, at least one - a
CHECK (`ck_users_superuser_permissions`) makes a superuser with none, or a user
with one, impossible - and the admin holds all five. `has_permission` in
`server/auth/dependencies.py` is the one predicate every guard, Hunter job and
page gate asks, and `require_permission(p)` answers the same 403
`"Not permitted."` whichever permission is missing, so a probing account learns
nothing about which areas exist. The guard **fails closed**: an explicitly empty
`ADMIN_EMAIL=` is the kill switch, denying the admin and every superuser, with
grants and permission columns kept but ignored until it is set again.

The analytics window is capped at 365 days. The date columns are indexed, but
a year-long window is still a year-long scan of a table that never shrinks.

`GET /admin/analytics/errors` groups visitors' `client_error` events by name,
message and path, with counts, distinct sessions, last seen and the newest stack
head. It takes its own permission, **Client error report** (`client_errors`),
and has no `/analytics/app` twin: stack traces
and paths are owner diagnostics, so the App activity tab never fetches or draws
them. Every field is whatever a page POSTed as an event, so the server caps each
one (name 100, message 300, path 256, stack head 1000 characters) before
grouping and returns at most 50 groups, and `admin-overview.js` renders all of
it through `textContent` - a crafted report can put words on the admin page,
never markup.

`GET /admin/analytics/ip-activity` is more sensitive than those aggregates. It
takes its own permission, **Visitor IP activity** (`visitor_ips`), so only that
grant - not Owner analytics - shows a superuser every visitor's full address;
the admin's confirmation names it as exposing full IP addresses, and `/privacy`
says who can see them. Unlike the aggregates it has no `/analytics/app` twin,
so it never leaves the admin and that permission's holders. It reads only anonymous
visitor sessions (`user_sessions.user_id IS NULL`, ADR-015) and returns full
addresses with first and last seen, session and event counts, devices and
sign-in counts from `audit_events`. It returns no user agent and no account
identity, and never joins an account to its browsing.

Each address's `location` adds a server-side egress to GeoJS.
`server/services/geoip_service.py` sends the page's public addresses that have
no `ip_locations` row - at most 100, in one HTTPS `GET` to the fixed URL
`https://get.geojs.io/v1/ip/geo.json`, no redirects followed, 3 s timeout, body
capped at 256 KB - and stores the answer. An address is re-sent on later views
only until an answer for it is stored: after a failed lookup, a failed write,
or a reply that leaves it out. `httpx` and `httpcore` log at `WARNING`, so the
request URL, which carries the addresses, never reaches the log. It runs server-side
only: the SPA's CSP and `connect-src` are untouched. Private, loopback,
link-local, reserved and unparseable addresses are never sent. The response is
untrusted: only entries for a requested address are stored, strings are
stripped and capped at 128 characters, `country_code` is kept only as two
letters, and the admin page renders the result as text. A failure is logged
without the addresses and leaves `location` `null`; it never changes the
status code. `/privacy` names GeoJS among the recipients, and
`IP_GEOLOCATION_ENABLED=false` stops every request while stored locations
still show. The `locations` report and its public twin read stored rows only
and send nothing to GeoJS, so the Visitors tab stays the one place an address
leaves the server; its place names are rendered as text.

`GET /admin/users` and `PUT /admin/users/{user_id}/permissions` also require
`require_admin`; no permission opens user management. The list serializes an
explicit allowlist plus each account's held `permissions`; password hashes,
TOTP secrets and counters, the lockout tallies and token data are excluded -
only a derived status and when a lock ends. The PUT replaces the whole set (an
empty list revokes): it writes `users.superuser_granted_at`, the five
permission columns and one `audit_events` row (`admin_superuser_granted`,
`admin_superuser_permissions_changed` or `admin_superuser_revoked`; actor,
subject, IP, user agent, previous and new role and permission set) in one
transaction, and an unchanged set writes nothing. The configured admin cannot
be changed through the API, and a non-empty set for an unverified, inactive or
deleted account is refused (409). Deleting an account clears its grant and
every permission, so reactivation never restores a privilege. Revision
`e8f9a0b1c2d3` cleared every superuser grant that predated the permissions,
each with an audit row (actor NULL, reason `permissions_migration`). Frontend hiding is only
presentation; these route dependencies are the security boundary, and
`test_admin_management.py` generates its auth matrix from every `/admin` route
so an ungated one fails CI.

The contact inbox - `GET /admin/contact`, `PATCH` and `DELETE
/admin/contact/{message_id}` - is also `require_admin`, deliberately under no
permission: its rows are third parties' names, addresses and free text, and a
superuser's permissions are for the areas above, not for strangers' messages. The Inbox tab (`admin-inbox.js`) renders every field through
`textContent`, and its Reply link is a fixed `mailto:` scheme with the address
and subject percent-encoded, so stored input can neither inject markup nor
change the link's scheme or add a header. Archiving, unarchiving and deleting
each write an `audit_events` row in the same commit
(`admin_contact_archived` / `admin_contact_unarchived` /
`admin_contact_deleted`) with the admin as actor, IP and user agent, and
`details` holding the `contact_id` alone - never the message's fields, which
the audit log would otherwise keep past the row's deletion or retention. An
unknown id (404) writes none.

What the site records, who sees it and for how long is published at
[`/privacy`](../frontend/privacy.html). `tests/backend/unit/test_privacy_note.py`
fails if an event type or the session cookie is missing from it.

---

## Hunter

Hunter (ADR-027) is the one part of this service that holds a credential for
somewhere else: staff users' job-portal passwords, a read-only mailbox token or
app password, the special-category answers (EEO, veteran, disability) that
application forms ask for, and - optionally - a user's own Amazon Bedrock API
key (ADR-030). It is open to the admin and superusers granted Hunter
(ADR-037) only, and each control below is sized
to that. With `HUNTER_WORKER_ENABLED` it can also submit applications by driving
headless Chromium on pages the user does not control (ADR-028): the least
trusted process in the project, which the worker, broker and database controls
below keep away from every secret.

**Access.** Every `/hunter` route takes `require_permission(Permission.HUNTER)`,
set on each router so a new route inherits it (the two OAuth callbacks, which
carry no bearer token, are bound by a transaction cookie, a single-use
state and PKCE instead, and the connect re-checks the permission), and every query is scoped to the caller's
`user_id`; another user's id answers 404. The `hunter` tables reference their
parents through composite `(id, user_id)` foreign keys, so even background code
cannot attach one user's row to another user's parent. Removing the Hunter
permission (a change to any other permission leaves Hunter alone) or deleting
the account runs `services/hunter/lifecycle.py` at once: the profile is paused,
nothing stays scheduled, and the Gmail grant is revoked at Google before its
sealed copy is deleted; granting Hunter again lifts only that pause. Discovery,
mail sync, enrichment, the employer match and mail connect each check
`has_permission(user, HUNTER)` before acting for an account. The broker re-reads
the user on every operation, so a worker job for a user who has since lost the
permission, been deactivated or been paused is refused (`not_staff` - the code
predates ADR-037 - or `paused`) and stops. Accounts left holding Hunter state
without the permission (the superusers revision `e8f9a0b1c2d3` cleared) are
stopped by the operator CLI `python -m server.services.hunter.lifecycle
reconcile` (`docs/OPERATIONS.md`). `test_hunter_access.py` enumerates
every `/api/hunter` route from the OpenAPI schema, so an ungated one fails CI.

**Sealing.** `services/hunter/vault_crypto.py` is KMS envelope encryption with
one customer-managed key per purpose - portal, mail, answers and model (users'
own Bedrock API keys) - so a key policy or a CloudTrail query can tell a
portal-password decrypt from a mailbox one. Each value gets its own data key from `GenerateDataKey` and is sealed with
AES-256-GCM; only the wrapped key is stored. The encryption context
`{app, purpose, user_id, owner_id, secret_id, version, tenant_hash}` is also
the AES-GCM associated data, so a sealed value copied onto another user's,
account's, version's or tenant's row fails to open twice over: KMS will not
unwrap the key and GCM will not authenticate. On open the context is rebuilt
from the row's own columns, never read back from storage. A purpose without a
key answers 503 instead of falling back, and `LocalTestSealer` refuses to
construct unless `TESTING=true`.

**Step-up.** A bearer token alone never reads a stored password, and never
learns the account's. Reveal, export, forget and saving a password the user
typed (an import, or a rotation to one) need `POST /hunter/step-up` first: the account password, and
the TOTP code when 2FA is on (never a recovery code - `StepUpIn` refuses one with 422), checked under the same lockout tallies as login
and on the 5/min per-IP auth budget, so the step-up is no cheaper a place to
guess either. The grant is written to the caller's own `refresh_tokens` row,
found through the access token's `sid`, so it cannot travel to another device
and dies with the session. It lasts `HUNTER_STEP_UP_MAX_AGE_SECONDS` (300) and
authorises **one** action: the first that uses it clears it with a
compare-and-set, so two racing requests cannot both spend it. The same grant
gates every step that widens what software may do on the user's behalf, each
spending it last, after every other check, so a refusal costs none: turning an
automatic mode on (`PUT /profile`, a search's mode override, or the consent
refresh `POST /automation/confirm`), resuming a paused automation, enabling
Workday automation (`PUT /portal-automation`), enabling a vendor's Autonomous
account creation (`PUT /portal-automation/autonomous`) and enabling bot access on a
portal account. Saving your own Bedrock API key (`POST /hunter/ai-keys`) needs
one too, since it decides where the user's resumes and job descriptions are
sent: there the grant is a route dependency, checked and spent before the
request's other refusals. Narrowing is free: pausing, unscheduling, disabling Workday or an
Autonomous opt-in and turning bot access off need none.

**Vault.**

- Reveal is capped at 10 an hour per user, counted from `audit_events`. It is
  served `Cache-Control: no-store`, writes a `hunter.vault.secret_revealed`
  row and emails the account through `send_security_notification_email`, so a
  thief holding both a session and the password is still noticed. Export is
  audited and emailed the same way.
- The CSV export uses Bitwarden's columns, and any non-password cell a
  spreadsheet would read as a formula (`=`, `+`, `-`, `@`, tab, CR) is prefixed
  with `'`.
- A generated password is 20 characters from `secrets`. An imported one is
  screened against HIBP (breached → `rotation_recommended`), and the account's
  own rjasti.com password is refused outright, so a portal breach cannot become
  a takeover here. That refusal is itself an answer to "is this the account
  password?", which is why a typed password needs a step-up first: without
  one, the account's own password and any other get the same 403, and a
  stolen bearer token has no bcrypt oracle outside the lockout tallies.
  LinkedIn and Indeed logins are never stored.
- Forget deletes every sealed version and keeps an emptied tombstone, because
  applications still point at the account. A rotated-out version is purged 30
  days after it is retired.

**Mail.** Hunter never takes a mailbox password.

- **Gmail OAuth** asks for exactly `openid email gmail.readonly`; a wider grant
  is revoked and refused. The callback is the one Hunter route without a bearer
  token, because Google's redirect cannot carry one, so it is bound three ways:
  an HttpOnly, Secure, SameSite=Lax transaction cookie scoped to the callback
  path; a single-use state that expires in 10 minutes and is burned with a
  compare-and-set; and the verified email in Google's id_token, which must be
  the account's or the profile's own address. PKCE (S256) binds the code
  exchange to the same pair. The id_token's signature is not checked - it comes
  straight from Google's token endpoint over TLS, which OpenID Connect Core
  §3.1.3.7 accepts - but its issuer, audience, expiry and `email_verified` are.
- **Microsoft Graph OAuth** (Outlook) is bound the same way - its own state
  purpose and transaction cookie, PKCE - and asks for exactly
  `openid email offline_access Mail.Read`; a grant carrying any other scope
  (`profile` aside) is refused. With the `common` authority any tenant may
  answer, so the tenant is read from the id_token and its issuer must be that
  tenant's own v2 issuer; the audience must be `MICROSOFT_OAUTH_CLIENT_ID` and
  the address the account's or the profile's. Mail is read through Graph's delta
  query, following only `nextLink` and `deltaLink` values that point back at
  Graph. Microsoft has no per-app revoke endpoint for a refresh token, so
  disconnecting deletes the sealed token and tells the user to remove the app at
  Microsoft.
- **IMAP** takes an app password only for a host in
  `HUNTER_IMAP_ALLOWED_HOSTS`, on 993 with certificate verification, and opens
  the inbox with `EXAMINE`, read-only.
- **Forward-only** issues a random `u-<10 base32>` alias. SES stores each
  message in S3, and the API reads it through SQS and deletes the object
  whatever it matched.
- Mail that would change an application's state - a recruiter's reply
  included - or carries a verification code, counts only with a
  **DMARC-aligned DKIM pass**. Hunter reads the verdict from
  `Authentication-Results`, which a sender can also write, claiming any
  provider's id. So only the **topmost** header counts, since the receiving
  provider prepends its own, and only with exactly the authserv-id that this
  mailbox's provider writes (`HUNTER_MAIL_AUTHSERV_IDS`, per source: Gmail,
  Outlook, SES, or an IMAP host). The header is split into RFC 8601 clauses with
  quoted strings and comments removed, so text a sender gets echoed into it (a
  local-part, a DKIM `i=` tag) cannot pass for a `dkim=pass` clause. A provider
  with no known id fails closed: its state-changing mail is ignored, and
  forwarding to the SES alias is the authenticated route for it. Outlook is the
  one deliberate exception: Exchange Online often writes its verdict with no id,
  so for that source alone an id-less topmost header counts, while one that
  names an id must name the configured one. A forged rejection is ignored.
- **A status change also needs a plausible sender.** A DKIM pass from any domain
  is not enough: `mail_rules.plausible_status_sender` must accept the sender, a
  known ATS or Hunter's own inbound domain, or the employer's organisational
  domain matched against the application's company key. A consumer mailbox
  provider is never accepted, and when the posting was found at a company-hosted
  URL the sender must be on that URL's own domain. Only an exact match (an ATS
  id, a known thread) from such a sender moves an application; anything else is
  at most a suggestion the user approves.
- **Job-alert mail** is read only from a DKIM-aligned sender whose organisational
  domain is a known job board or ATS (`mail_rules.JOB_ALERT_SENDER_DOMAINS`):
  signing with its own key proves the sender's domain, not that it is a job
  board, and without the second test anyone could fill the apply list. Hunter
  takes the job links out of the body in memory (at most 25 a message), unwraps a
  click-tracking link only where the destination sits in the link itself, and
  never follows one. The title, company and location printed beside each link
  are read from the layout as hints (`alerts.extract_jobs`; title ≤ 300 and the
  others ≤ 200 characters, control characters stripped), so an alert job needs
  no LinkedIn or Indeed request to be stored and matched. The body is not stored, and the daily
  `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` caps what alerts and board polls together
  may create.
- **Minimisation.** Mail that matches nothing stores nothing. A kept row has a
  redacted subject and excerpt (addresses, phone numbers, links and long
  numbers removed), and the excerpt is nulled after 30 days. Verification codes
  are sealed, their rows keep no subject or excerpt, and they are deleted once
  used or after 900 seconds. Credential and sensitive mail (background checks,
  drug screens, medical, immigration) never reaches Bedrock; other job mail
  reaches it only when the rules find nothing. There is no daily cap on that
  fallback (see Known limitations).

**Egress.** Hunter adds server-side destinations only. The browser still talks
to nothing but the API: `hunter.html`'s CSP is `connect-src 'self'` plus the
API origins, with `form-action 'none'`, `object-src 'none'` and no inline
script.

| Destination | Why | Guard |
| :--- | :--- | :--- |
| `boards-api.greenhouse.io`, `api.lever.co`, `api.eu.lever.co`, `api.ashbyhq.com`, `api.smartrecruiters.com`, `*.myworkdayjobs.com`, `*.myworkdaysite.com`, `*.icims.com`, `*.taleo.net` | The job description behind a shared link; for the first four, the public list API a board poll reads (`services/hunter/discovery.py`, one conditional GET per due board, including the directory sweep's polls of imported boards, ADR-034 Phase C, held to `HUNTER_DIRECTORY_SWEEP_PER_HOUR` and off by default); and, with `HUNTER_EMPLOYER_MATCH_ENABLED` (ADR-034), the employer match's reads of the same Greenhouse, Lever and Ashby APIs: one listing GET per candidate board per pass (Greenhouse without `content=true`), and the resolver's probes of `boards-api.greenhouse.io/v1/boards/{t}`, `api.lever.co/v0/postings/{t}?mode=json&limit=1` and `api.ashbyhq.com/posting-api/job-board/{t}` for at most 3 slugs per company, each checked against `BOARD_TOKEN_PATTERN` (`services/hunter/board_resolver.py`) | `services/hunter/fetch.py`, for both: https on 443 only and no credentials in the URL; every resolved address must be public (private, loopback, link-local - `169.254.169.254` among them - multicast, reserved and CGNAT refused; a mapped or NAT64 address is judged by the IPv4 address it reaches, and 6to4 and Teredo are refused); the connection is pinned to the checked address, so DNS rebinding cannot redirect it; at most 3 redirects, each re-checked; 2 MB on the wire and again once decoded, so a compressed body cannot inflate past the cap; 10 s. The resolver adds no host: its probes are held to `HUNTER_RESOLVER_PROBES_PER_HOUR` (60) across all users, counted in `hunter.company_lookups`, every answer is cached there for `HUNTER_COMPANY_LOOKUP_TTL_DAYS` (30), and a 429 from any vendor ends the pass's resolving |
| `POST https://{host}/wday/cxs/{tenant}/{site}/jobs` on `*.myworkdayjobs.com` or `*.myworkdaysite.com` | Hunter's only POST (ADR-034, Phase B), and only while `HUNTER_WORKDAY_DISCOVERY_ENABLED` is on: a followed Workday career site's public job search, which has no GET. A board poll sends `{appliedFacets: {}, limit: 20, offset, searchText}` (the search's roles, at most 100 characters) in at most `HUNTER_WORKDAY_MAX_PAGES` (5, never above 10) POSTs per poll, shared by its search texts, then reads each new match's description with the existing job GET, at most `HUNTER_WORKDAY_JD_PER_POLL` (10, never above 50) per poll, and only for a Workday link on a Workday host; the employer match sends one page for a LinkedIn job's title, to a site the user already follows | `fetch.guarded_post_json`: refused (`post_not_allowed`) unless the URL passes `host_allowed`, its host ends in one of the two Workday suffixes with a label before it, its path matches `^/wday/cxs/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/jobs$`, and it contains no `?` or `#`; the body is UTF-8 JSON, and over 1 KB of the bytes sent is refused (`post_body_too_large`), as is one with no UTF-8 form (`post_body_unencodable`); any 3xx is refused (`redirect_refused`), never followed, and `_guarded` refuses a body on any request that would follow redirects; otherwise the same pinning, public-address check, 2 MB cap and 10 s as a GET. Tenant, site and host come from a `boards` row and are re-checked before the URL is built; a tenant is never guessed - a Workday board exists only because a user shared, saw or added a link to it |
| `GET https://jsearch.p.rapidapi.com/search` | The paid keyword search (JSearch on RapidAPI, ADR-034 Phase D, `services/hunter/job_search_api.py`), only while `HUNTER_JOB_SEARCH_API_KEY` is set and `HUNTER_JOB_SEARCH_CALLS_PER_DAY` is above 0: at most once a local day for each staff search that opts in (`use_search_api`) and names a role. It sends `query` (the search's roles joined by ` OR `, ` in ` and its first location, at most 200 characters), `page=1`, `num_pages=1`, `date_posted=3days`, and the key in `X-RapidAPI-Key` with `X-RapidAPI-Host` | Not on `fetch.host_allowed`'s list: `guarded_get` reaches it only with extra headers, which it accepts for this host and the exact path `/search` alone (https, port 443, no credentials or fragment), only `X-RapidAPI-*` names with printable-ASCII values of 1 to 512 characters, and with any 3xx refused (`redirect_refused`), so the key never follows a `Location`. Otherwise the GET's pinning, size and time caps. Each call is reserved first against the global per-UTC-day cap in `hunter.search_api_usage`, a failed one included; the key is never logged or returned |
| `www.linkedin.com/jobs-guest/jobs/api/jobPosting/*` | One public guest GET per link; from the same GET, the page's offsite apply link, which the employer match may take as a direct twin (ADR-034); and enrichment's one attempt per job (`services/hunter/enrichment.py`) | The same guard and Hunter's own `fetch.USER_AGENT`. A 999, 429, 403 or sign-in wall ends it with no retry, and ends an enrichment sweep. The offsite apply link is parsed, never fetched or followed, and only a link that classifies to a known vendor is kept, rebuilt from that classification rather than stored raw. An alert job gets this GET only after the match, at most once; enrichment makes at most `HUNTER_ENRICH_PER_HOUR` (30) attempts an hour. `indeed.com` is never fetched |
| AWS KMS | Seal and open | The instance role, scoped by key and encryption context (`docs/OPERATIONS.md`) |
| `oauth2.googleapis.com`, `gmail.googleapis.com` | Token exchange, refresh and revoke; read-only Gmail | Fixed URLs |
| `login.microsoftonline.com`, `graph.microsoft.com` | Token exchange and refresh; read-only Outlook mail (`Mail.Read`) | Fixed URLs; a delta `nextLink` or `deltaLink` is followed only if it points back at Graph |
| The hosts in `HUNTER_IMAP_ALLOWED_HOSTS` | App-password mailboxes | The allowlist and port 993 |
| SQS and S3 | Forward-only inbound mail | The configured queue, and the bucket its notifications name |
| `en.wikipedia.org/api/rest_v1/page/summary/*` | Phase 3's one new egress: the company's summary as an optional source of a company brief (`services/hunter/briefs.py`) | The same guard; `fetch.host_allowed` admits that host for that path prefix only, and nothing at all while `HUNTER_WIKIPEDIA_ENABLED` is off. A disambiguation page, a non-200, a refusal or any failure means the brief is built without it. A note's `url` and a contact's `linkedin_url` are stored as labels and never fetched |
| Bedrock | Resume parse, tailoring, the mail fallback, and Phase 3's practice questions and feedback, briefs, translations and LinkedIn text | On the **System key**: the instance role, `HUNTER_MODEL_ID` and server-owned prompts (ADR-023), the per-user budget ledger, and never the last 2 of the shared chat slots. On a user's **own key** (ADR-030): `bedrock-runtime.<region>.amazonaws.com` only, the region taken from the server's fixed list, bearer auth on a private botocore session with no credential provider, the model the user named, the same server-owned prompts and token ceilings and the same background-slot rule; no budget ledger and no fallback to the System key |
| The employer's application page (Greenhouse, Lever, Ashby and Workday hosts, and with Phase 3 the experimental iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud and MyGreenhouse hosts in `portal_vendors.py`), from the **worker**, not the API | Filling and submitting an approved application | The adapter's declared hosts only, enforced on each request and redirect hop and again on the page itself - see **Browser worker** below |

**AI.** A job description is untrusted text. The tailoring prompt quotes it
between markers as data, the model's output is schema-validated, and the
deterministic verifier (`services/hunter/verify.py`) holds every rewrite level
to the master: employers, dates, degrees, certifications and titles never
change, and an L3 claim the source does not support blocks approval until the
user ticks it. At L2 and L3, bullets are held strictly to their cited sources;
foreign-section citations and duplicate bullets are rejected or flagged,
unsupported phrases become claims, and a technology found only in the skills
inventory flags `skill_placement`. If Bedrock rejects sampling parameters
(`temperature`/`top_p`), Hunter retries once without sampling so models are
supported safely without degrading prompt ceilings. When model synthesis fails or
falls below the L1 coverage floor, the fallback to L1 reordering is recorded
transparently with its reason in `verification.tailoring`, and logged with reason
codes only (no resume or job text). Tailoring prompts carry no contact details - only the one-time
parse sends the resume file itself - and special-category answers never reach
Bedrock or a log. Every call records its estimated cost in `ai_usage`
for telemetry, but no daily budget refuses a call any more (the 2026-10-26
spec removed the cap); a background call takes a Bedrock slot only while 2
remain for visitor chat.

**Own Bedrock API keys.** A user may run Hunter's AI on their own AWS account
(ADR-030, `services/hunter/ai_keys.py`), and the key is the most sensitive thing
they hand over after a portal password, so:

- **Write-only.** `api_key` arrives as a `SecretStr`, is passed to
  `register_secret` once it is well-formed (the redactor is process-wide and
  bounded, and a refused value is never echoed), and is never returned,
  logged, exported or written to an audit row - a response carries only
  `key_hint`, its last four characters, and the `hunter.ai_key.*` audit rows
  name the key's id, label, model and region. A 422 on `/hunter/ai-keys*`
  never echoes the request: the router strips FastAPI's `input` and `ctx`.
  Every response is `no-store`.
- **Sealed under its own purpose.** `model`, under `HUNTER_MODEL_KMS_KEY_ID`,
  with the context bound to the user, the row, its version and its region, so
  a ciphertext copied onto another row or re-pointed at another region will not
  open. Unset key → 503 `ai_keys_not_configured`, never a fallback purpose.
- **Step-up to add, probe before storing.** Saving needs a fresh step-up, so a
  stolen bearer token cannot route the user's resumes to an attacker's AWS
  account; switching, testing and deleting need none. Before anything is
  stored, a probe proves the key, region and model answer Hunter's longest call
  (and whether the model reads documents); a refused probe stores nothing.
  Probes are capped at 10 per user per hour, counted from audit rows under a
  per-user lock so concurrent requests cannot race past it, and each takes a
  background Bedrock slot (none free → 429 `ai_busy`), so probes cannot crowd
  out visitor chat; a user at 10 keys is refused.
- **One destination.** The region must be one of the server's fixed list, and
  the client pins `endpoint_url` with `ignore_configured_endpoint_urls`, so the
  key is only ever sent to `bedrock-runtime.<region>.amazonaws.com` whatever
  `AWS_ENDPOINT_URL*` or a config file says. The
  call runs on a private botocore session whose credential resolver has no
  providers and whose token provider reads a dict of its own: the instance
  role never signs a user-key call, a missing token fails instead of falling
  back to SigV4, and `os.environ` is never written, so two users' calls cannot
  race on a process-global variable. `setup_logging` holds the `botocore` and
  `urllib3` loggers at INFO or above even under `LOG_LEVEL=DEBUG`, since their
  debug output carries request headers - the bearer key among them - and the
  redactor only sees structlog.
- **No fallback.** A user-key failure answers its `ai_key_*` code (502, or 429
  for a throttle) and is stored on the key; it is never retried on the System
  key.
  A user-key call skips the daily budget ledger - it bills the user's account -
  but still takes a background slot, so visitor chat keeps its last 2.
- **The worker never sees one.** `ai_keys` is in `worker_grants.FORBIDDEN`, and
  the worker also exits 78 if `AWS_BEARER_TOKEN_BEDROCK` reaches its
  environment.

**Browser worker.** `server/hunter_worker/` (ADR-028, `hunter-worker.service`)
drives Chromium on employer pages, so it is built to be compromised without
losing anything that matters.

- **No API credential.** The package imports neither `server.config.settings`,
  boto3 nor the sealer (`test_hunter_worker_isolation.py` proves it in a
  subprocess). It reads its own `EnvironmentFile`, never the API's `.env`, and
  refuses to start - exit **78**, which the unit's
  `RestartPreventExitStatus=78` honours, since a restart would only repeat
  it - if its environment holds a variable in `config.FORBIDDEN_VARIABLES` (an
  AWS key or token - `AWS_BEARER_TOKEN_BEDROCK`, a Bedrock API key, among them -
  or one that points at credentials: `AWS_PROFILE`, the
  `AWS_CONTAINER_*` endpoint and token variables, `AWS_WEB_IDENTITY_TOKEN_FILE`,
  `AWS_ROLE_ARN`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`), `JWT_SECRET`
  or a `HUNTER_*KMS_KEY_ID`. It names the variable, never the value. Chromium
  inherits a scrubbed environment (a short allowlist: `PATH`, `HOME`, locale,
  cache and font settings), so a renderer exploit cannot read the worker's
  `DATABASE_URL`.
- **The unit.** Its own system user, `NoNewPrivileges`, an empty capability
  set, `ProtectSystem=strict`, `PrivateTmp`, `MemoryMax=1G` and `LimitCORE=0`.
  `ProtectHome=tmpfs` hides the deploy user's home and binds back only `server/`
  and `.venv`, read-only, so the API's `.env` is not there to read.
  `IPAddressDeny` refuses link-local (the metadata service), loopback and every
  private and CGNAT range, enforced per cgroup by the kernel and so holding
  even if the in-browser guard has a bug. The database host and the resolver
  are allowed by an operator drop-in; without it the worker cannot work and
  fails closed.
- **Chromium keeps its sandbox.** `launch` passes `chromium_sandbox=True`;
  only the tests and the spike's `--unsandboxed` flag, both as root, turn it
  off. `RestrictNamespaces` is deliberately unset because the sandbox needs
  unprivileged user namespaces; a host that forbids them uses the Podman
  fallback (`hunter-worker.Containerfile`) rather than a weaker unit. The image
  holds no secret in any layer: `.containerignore` and `.dockerignore` keep every
  `.env` file (and keys and virtualenvs) out of the build context, and the
  Containerfile fails the build if a `.env`, `.env.*`, `.venv`, `*.pem` or
  `*.key` is in `/app` anyway. Chromium's launch flags also close paths the
  request guard cannot see: WebRTC is held to proxied UDP
  (`--webrtc-ip-handling-policy=disable_non_proxied_udp`), and background
  networking, sync and pings are off.
- **A request guard in the browser.** Each job gets a fresh context: no stored
  state, downloads off, service workers blocked, no permissions, certificate
  errors fatal. Every request the route handler sees goes through
  `guard.allowed`: https on 443, no credentials in the URL, no IP-literal host in
  any spelling, `data:` only for images and fonts, and a host the adapter
  declared (`*.example.com` never covers the apex). A refused request is aborted
  and counted, as is every
  WebSocket and any navigation past the 15th. Playwright's route handler sees
  only the first URL of a redirect chain, so a context-level `request` listener
  (`BrowserJob.on_request`) checks each later hop: one that fails the guard
  freezes the job's egress and closes the page, and the adapter reads the
  tripped navigation limit as `navigation_blocked`. Before it types and before
  it clicks, each adapter also checks that the main frame itself is on the
  vendor's apply hosts (`guard.on_hosts`: https, port 443, no userinfo, no IP
  literal, no `data:`; the Workday adapter holds it to the tenant's own host). A
  main frame anywhere else ends the run `navigation_blocked` or `form_changed`.
- **What the host proves.** The egress block, the sandboxed launch and the
  unit's namespaces cannot be tested where the code is written; the operator
  validates them on the host with `python -m server.hunter_worker.spike
  --probe-egress` (`docs/OPERATIONS.md`).

**Broker.** The worker asks the API for a secret through `services/hunter/
broker.py`, one operation at a time.

- **Peer check.** It listens on the Unix socket `HUNTER_BROKER_SOCKET` (directory
  `0750`, socket `0660`, both in `HUNTER_BROKER_GROUP`) and closes, without a
  reply, any connection whose `SO_PEERCRED` uid is not
  `HUNTER_BROKER_WORKER_UID`. The API refuses to start with the socket set and no
  positive uid: root is never a valid peer.
- **A closed protocol.** Frames are a 4-byte length and UTF-8 JSON, at most
  256 KiB, with a 10 s read timeout; a frame that is oversize, truncated or
  malformed closes the connection. The 11 operations are the tuple
  `broker_protocol.OPS`, an unknown one answers `unknown_op`, and an error reply
  carries a code and nothing else.
- **Bound to a lease.** Every operation but `ping` names its subject (an
  application, or a Workday account) and the live lease token the worker holds,
  checked in order: the token (constant-time), the lease not expired, the
  status the operation expects, the user active and still holding Hunter (ADR-037), the profile
  neither paused nor suspended. A failure answers `lease_invalid`, `paused` or
  `not_staff`, and the worker stops the job. A reply never carries a value for
  another subject, a sealed blob, or a special-category answer whose mode is not
  `saved`.
- **Logic stays in the API.** Sealing the answers sent with an application,
  appending a form question to the plan (`report_needs_input`) and recording a
  submission (`complete_submission`, the only path to `submitted`) are broker
  operations, not worker writes. `report_needs_input` is refused (`bad_args`)
  once `submit_clicked_at` is set, so a clicked row cannot go back to
  `needs_input` for an approval and a second click. Saved answers are matched to
  a form's wording per company (`answers.hash_index`): an answer saved for one
  company never fills another's, and `complete_submission` seals the resolved
  values held for a lease only when they were resolved for that application.
  `pre_click` refuses unless the document is locked and unchanged and the
  package hash still equals the approved snapshot's. The submission proof is a fixed key set, its URL path loses any
  query, and each text is cut to 200 characters.
- **Mail codes.** A code or link is released once (the row is consumed on read)
  and only to the application or account it was mailed for; an `origin_host` that
  is not that vendor's or tenant's answers `code_host_mismatch`, and a link to
  any other host is consumed and refused.
- **Logging.** The broker logs the operation, subject id, code and duration,
  never `args` or `result`.

**Database role.** The worker connects as `hunter_worker`, with its own
`DATABASE_URL`. `server/db/worker_grants.py` is the single source for what that
role may touch: column-level grants on the application's lease, click journal and
status columns, and on a portal account's `state`, lease, last-login and
status-check columns; `SELECT` on the non-identity profile columns (the pace
columns, and `portal_automation`, `portal_consent_version` and
`portal_consent_at`, so it can stop visiting a tenant for a user who withdrew or
whose consent lapsed) and the locked resume's bytes; `INSERT` on the append-only
`application_events` and `status_suggestions`; and `SELECT` of `users` `id`,
`is_active` and `deleted_at`. It has no `UPDATE` on `profiles`, no privilege of
any kind on `answers`, `portal_secrets`, `mail_*`, `ai_usage`, `boards` or
`searches`, and never `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER`. Grants cannot restrict
values, so four row triggers (migration `r1a2b3c4d5e6`, tightened by `s2b3c4d5e6f7`) that act only when
`current_user` is `hunter_worker` confine them:

- **`applications` and `portal_accounts`, `BEFORE UPDATE`.** Exactly the moves
  `states.PHASE2_TRANSITIONS['worker']` allows: never `submitted`, never a lease
  token forged or swapped, the lease and schedule columns frozen on a row that
  is neither `scheduled` nor `submitting`, and a portal account's state moved
  only to `needs_attention`. The click journal is append-only: once
  `first_click_at` is set it cannot change, on a `submitting` row
  `submit_clicked_at` cannot change and `attempt_count` cannot fall, and a
  `submitting` row whose click is journaled cannot be rescheduled, so a click
  cannot be unsaid and the row sent for a second one.
- **`application_events`, `BEFORE INSERT`.** Only actor `worker` and event type
  `lease_claimed`, `submit_clicked` or `transition`, for an application of the
  same user.
- **`status_suggestions`, `BEFORE INSERT`.** Only a pending `portal` suggestion
  at confidence 1.00 or 0.60, to `interviewing`, `offer`, `rejected` or
  `withdrawn`, for a portal application of that user that is in the `from_state`
  it names. The autopilot applies the exact ones by itself and re-checks the
  same four states and `from_state`, so a forged row stays pending for the user.

Each trigger function pins `search_path = pg_catalog, pg_temp`, so an operator
or object the worker could create cannot shadow what a guard calls. The role
owns neither the tables nor the functions and holds no `TRIGGER`, so it cannot
drop or disable a trigger. Every Hunter table is in exactly one of the granted
and forbidden sets (a test), so a new table is invisible to the worker until
someone decides. `scripts/check_hunter_worker_grants.py` asserts all of it
against a migrated PostgreSQL in CI: the grants, per table and per column; each
trigger's existence, event and timing (`BEFORE ... FOR EACH ROW`), function,
owner and pinned `search_path`; and that the role is no superuser and holds no
`CREATEROLE`, `BYPASSRLS` or `REPLICATION`, is a member of no role (a `SET ROLE`
would change `current_user` and switch the guards off) and has no `CREATE` on
`public`, on `hunter` or on the database. SQLite, which runs the unit tests, has
neither roles nor this attack, and the Python layer enforces the same rules.

**Submission.**

- **The click is journaled first.** Before the click, the worker commits
  `first_click_at` (if unset), `submit_clicked_at` and a `submit_clicked` ledger
  row, fenced on its lease and only with 20 s of lease left; `version` moves
  with it so the API's reaper cannot settle the row as unclicked. The database
  holds the journal append-only (see **Database role**). A lease that then
  expires, a shutdown that outlasts `HUNTER_SHUTDOWN_GRACE_SECONDS` (default 60,
  capped at 60), or a missing confirmation after the vendor's submit request was
  seen leave the browser, ends in `submit_uncertain`: never retried, and left
  only by the user (submitted, or not). A stopping worker holds its completion
  retry to a 100 s budget (`runner.STOP_BUDGET_SECONDS`) inside the unit's
  `TimeoutStopSec=120`, so it settles the row itself instead of being killed
  mid-retry. "Not submitted" is claimed only after the page's egress is frozen
  and the request log read once more.
- **The autopilot never re-runs a clicked row.** `auto_approve` skips any row
  with `first_click_at`, and `promote_verified` hands a clicked row waiting on
  verification to `awaiting_submission` (`confirmation_missing`) for the user
  instead of scheduling another run.
- **Nothing unreviewed is sent.** The approval pins a hash over the locked
  document, rewrite level, unverified claims and answers plan. A required form
  field outside that plan sends the application back to `needs_input` and
  clears the approval. A CAPTCHA ends the job as manual (`captcha_present`); the
  worker never solves one.
- **A mistake pauses everything.** Any move into `submit_uncertain` pauses the
  user's automation at once and writes `hunter.worker.submit_uncertain`.

**Automatic modes.** `auto_strong`, `auto_all` and `autonomous` exist only with
`HUNTER_WORKER_ENABLED` (409 `phase_unavailable` otherwise).

- **Unlock.** A complete profile, an active resume, the terms acknowledged
  (`terms_not_acknowledged`) and a step-up for `enable_auto_mode`. A search's
  mode override needs the same live consent and step-up.
- **Consent.** `HUNTER_CONSENT_MAX_AGE_DAYS` (30), shown as `expiring` for the
  last 5 days. After it the effective mode is `review_each`, and an application
  the autopilot approved goes back for review. `POST /automation/confirm`
  renews it with a step-up.
- **Warm-up.** A first unlock needs 5 user approvals before the autopilot
  approves anything; resuming from an anomaly pause restarts a warm-up of 3.
- **What the autopilot may approve.** An application with no unverified claims,
  a rewrite level of 2 or less, a document that passed the deterministic
  verifier, every answer settled (none left to ask, none drafted by the model),
  an executor, a fit score at the profile's minimum for `auto_strong`, and room
  under the ready backlog. At most 5 per user per pass; the approval is recorded
  as `system`. Submission is paced by the profile's daily cap, minimum interval
  and active window, under an admin ceiling and suspension the broker also
  honours.
- **Autonomous (ADR-032).** The one mode that may auto-submit unverified L3
  claims: it waives the unverified-claims, rewrite-level and verification-pass
  brakes (a `flagged` document may go; `rejected`, unverified or missing still
  blocks) and requires a fit score at or above `auto_min_fit_score` instead.
  Unlock, consent, pause, warm-up, answers, executor and caps are unchanged. An
  unconfirmed claim can therefore reach an employer under the user's name, so
  **the claim text is stored in the event ledger**: the `auto_approved` event's
  `details` carry `unconfirmed_claims` (`{id, text, reason}`, at most 200, `text`
  and `reason` cut to 500 characters). It is the one exception to the
  `EVENT_DETAIL_KEYS` rule that details hold only ids, levels and codes
  (`STRUCTURED_DETAIL_KEYS`); it is the user's own text, returned only to them
  in the application detail and rendered through `textContent`.
- **Autonomous portal approvals (ADR-034).** A portal-vendor job has no form
  executor, so `auto_strong` and `auto_all` always leave it to the user.
  Autonomous mode alone may approve one and route it through its portal account
  as a user's approval would: `scheduled (portal_bot)` when the account is
  usable, else `awaiting_verification (portal_account_pending)` until the account
  is `active`. That includes creating the account. It needs the vendor's own
  portal automation available (the operator switch, its opt-in and live consent)
  **and** a second per-vendor opt-in, "Let Autonomous mode create employer
  accounts", set with `PUT /hunter/portal-automation/autonomous`. That opt-in has
  its own consent text and version, needs a step-up spent last, lasts 30 days,
  and is dropped when the vendor's portal automation is disabled or re-enabled
  after its consent lapsed. Each change is audited as
  `hunter.portal.autonomous_changed`. An approval that would create an account is
  skipped once `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` (3) `bot_created` accounts
  were created in the previous rolling 24 hours, counted from the
  `hunter.vault.account_created` audit rows. A forgotten account brought back
  counts, so forgetting one buys no extra allowance.
- **Employer match (ADR-034).** A LinkedIn or Indeed job reaches automation
  only once it has been found again on the employer's own ATS, and a wrong match
  would apply to the wrong employer. So a Greenhouse board's name must key to
  the company. A guessed or followed Lever or Ashby board needs a unique title
  match, compatible locations and the company named in the job's description. A
  direct twin from LinkedIn's offsite apply link counts only when its board is
  already followed from another job, its company keys to the LinkedIn company,
  or its description names it. A Workday tenant is never guessed: with
  `HUNTER_WORKDAY_DISCOVERY_ENABLED` on, only a Workday site the user already
  follows unmuted is searched, by the job's title, and a twin there still needs
  a unique title match with compatible locations. Only an
  application before tailoring is moved, by a compare-and-set on its version
  and status; an already-tailored one waits for "Switch to employer site".
  `POST /hunter/applications/{id}/employer-switch`,
  `POST /hunter/applications/{id}/fetch-jd` and
  `PUT /hunter/portal-automation/autonomous` sit on the Hunter-permission
  routers and touch only the caller's own rows (another user's id is 404).
- **Auto-pause.** Three worker outcomes in a row from the anomaly set
  (`adapter_error`, `form_changed`, `page_timeout`, `navigation_blocked`,
  `confirmation_missing`, `captcha_present`, `login_wall`,
  `portal_login_failed`), or any `submit_uncertain`, pause the user and hand
  every `scheduled` application back. Pausing is free; resuming needs a
  step-up, and the account lifecycle's pause is never the user's to clear.

**Workday (experimental).** A Workday application is automated only when the
operator's `HUNTER_PORTAL_AUTOMATION_ENABLED` is on, the user has opted in with
`PUT /portal-automation` (a step-up and the current consent version, a hash of
the server's own wording, so an older consent stops counting the moment the text
changes; it lasts 30 days) and the portal account's `bot_access_enabled` is on.
Otherwise it ends `awaiting_submission (adapter_not_available)`.

- **Consent texts.** The worker ticks a tenant's consent or terms box only if
  the SHA-256 of its normalised text (NFKC, case-folded, punctuation and
  whitespace folded away) is in `HUNTER_PORTAL_CONSENT_SHA256`. The shipped list
  is empty, so by default none is ticked and account creation ends
  `consent_text_unrecognised`. An attestation in an application stage also needs
  an answer the user saved to that exact question.
- **Account creation is journaled first.** The create-account click is preceded
  by the broker's `portal_account_created` (the adapter's `journal` callback), so
  from the click on the account may exist on the tenant: the generated password
  is promoted to current and the account waits as `awaiting_verification`. A
  creation with no visible result stays there for its verification mail (or the
  24 h timeout) instead of being retried, so a second account is never created
  blind.
- **Credentials.** A per-site password is generated and sealed in the vault, never
  the account's own. The broker releases it only for the tenant's exact origin
  (`origin_mismatch`), the worker re-checks the origin before **each** credential
  it types and types only into the main frame, and every release writes
  `hunter.portal.credentials_released`.
- **One attempt.** A login counts and commits its attempt before the reply; a
  second needs a clean failure count. The outcome is reported on every path, and
  the API backs the report up: `autopilot.unreported_login_sweep` treats a spent
  attempt still unreported after 15 minutes as a failure, never as a chance for
  a second one. A wrong password, an MFA prompt or a CAPTCHA turns the account's
  bot access off, sets it `needs_attention`, and hands every application waiting
  on it back (`portal_login_failed`); enabling it again takes a step-up.
- **Only consented users' accounts are claimed.** The worker claims an account
  job only for a user whose Workday opt-in is on and whose 30-day consent still
  holds, and the query filters that in SQL (`store._account_candidates`), so a
  user who withdrew or whose consent lapsed cannot fill a page and starve
  everyone behind. The broker re-checks the exact consent version before it
  releases anything.
- **Never solved.** CAPTCHAs and one-time codes are not solved, bypassed or
  waited out. A mailed verification link or code is released only when its mail
  passed the DKIM-aligned check and matches the tenant's host.
- **Reach.** The guard's hosts are the tenant's own plus declared asset hosts,
  never every tenant; the Candidate Home reader takes at most 100 rows of title,
  requisition id and status text, and a status it finds is a suggestion.

**Export.** `GET /hunter/applications/export` (CSV or XLSX) writes a fixed column
list: no answers, credentials, vault or portal data, resume contents or mail.
Every text cell goes through the vault's `csv_safe` in both formats, so a title
scraped as `=HYPERLINK(...)` is text in a spreadsheet. It holds at most 5,000
rows (`X-Hunter-Truncated` says when it cut), is limited to
`HUNTER_EXPORTS_PER_HOUR` counted from `audit_events` (429 `export_limit`),
writes `hunter.export.applications`, and is served `no-store`. The XLSX writer is
in-repo on `zipfile`, so it adds no dependency.

**Discovery.** `hunter-discovery` polls the public list API of a Greenhouse,
Lever or Ashby board that an unpaused staff search names, through `fetch.py`'s
guard. The URL is built from a board token re-checked against the schema's
pattern, so it can name only a path segment; the only request headers added are
the two conditional validators, printable ASCII and bounded. A failing board
backs off `min(6 h x 2^n, 24 h)` and is disabled on the tenth failure in a row.
At most 500 listed jobs are considered per poll. The board directory adds no
host: its operator import reads a local file and makes no request, and the
sweep that polls its boards is off until `HUNTER_DIRECTORY_SWEEP_PER_HOUR` is
above 0, then capped at that many polls an hour (at most 600).

**Keyword search (ADR-034, Phase D).** JSearch is a third-party paid provider,
and the one Hunter egress that carries an operator credential to a host outside
the vendors' own. What leaves the server is the search terms only - an
opted-in search's roles and first location - with no user id, email, name,
resume or application data, and the key as a header. Its results are untrusted
like any job description: each is matched against the search's criteria; a
vendor job is taken only once its own ATS has described it, so its text,
company and form are the ATS's and never JSearch's (an auto mode would
otherwise apply with a third party's description); an apply link is kept only
if it is https, at most 2048 characters and free of
credentials, whitespace and control characters, and a LinkedIn or Indeed link
is never fetched - its result waits for the employer match. Logs carry the
provider, search id, status, counts and the URL without its query string, never
the key, the query or the job text.

**Logging.** Each secret Hunter handles is passed to
`logging_config.register_secret` as soon as it is read or generated, and the
`redact_registered_secrets` processor replaces it in every later log line.
Fetched URLs are logged without their query strings. The worker logs ids,
kinds, outcomes and reason codes, never an answer, a code, a URL query string, a
lease token or an exception message, which may quote any of them.

**Phase-3 portal vendors (experimental).** `services/hunter/portal_vendors.py`
adds iCIMS, SAP SuccessFactors, Oracle Taleo, Oracle Recruiting Cloud and
MyGreenhouse to the machinery above and widens none of its controls. Each is
dark until the operator's `HUNTER_WORKER_ENABLED` and
`HUNTER_PORTAL_AUTOMATION_ENABLED`, then needs the user's own opt-in **per
vendor** with a consent to that vendor's own wording (its version is a date plus
8 hex of the text's sha256, it lasts 30 days, and a consent to one vendor never
counts for another), a step-up to enable, and the account's bot access, itself
a step-up. One login attempt per task, reported on every path; no CAPTCHA or
second factor is ever solved; consent boxes on a portal are ticked only for an
operator-reviewed text hash. Oracle and MyGreenhouse sign in with a code the
portal mails to the user's connected mailbox, and their accounts hold no
password at all (`auth_kind='magic_link'`). The worker gets that code only
through the broker's `mail_code`, and the controls do not rest on anything the
worker can write:

- **One code per attempt.** `portal_credentials('login')` stamps
  `portal_accounts.sign_in_started_at` in the same conditional UPDATE that spends
  the attempt; neither it nor `sign_in_code_taken_at` is in any worker column
  grant. A code is released only if it was received after that stamp, within 15
  minutes of it, and only by an atomic stamp of `sign_in_code_taken_at` (one row
  or `login_blocked`), so two concurrent requests, or a worker that rewrites its
  own `last_login_at`, still get at most one code. The unreported-login sweep
  ages a spent attempt by the same broker stamp.
- **The right tenant.** An Oracle code mail is attributed to an account only when
  its DKIM-aligned sender is in Oracle's domains **and** it names that account's
  full tenant host; a mail naming more than one is stored for none.
- **The right host.** Oracle's host rule is Recruiting Cloud's tenant shape
  (`{pod}.fa.{dc}.oraclecloud.com`), refuses Object Storage and other shared OCI
  service hosts, and needs a path starting with `/hcmUI/CandidateExperience/`, so
  a pre-authenticated object URL cannot pose as a tenant; SuccessFactors, whose
  `careerN` hosts serve every SAP customer, also binds the page to the account's
  `company` before anything is typed or clicked.

MyGreenhouse is status-only: its rows go to the broker's `portal_status_rows`,
which passes the same per-vendor gate (switch, opt-in and consent, bot access),
matches them to the user's own Greenhouse applications and writes **pending**
suggestions the autopilot never applies. Every non-Workday host rule and sender
domain is modelled from public documentation and fixtures, never a live tenant.

**Browser extension (ADR-029).** `extension/hunter/` is a Manifest V3 extension
that holds **no credential**. Its permissions are exactly `activeTab`,
`contextMenus` and `storage`, with no host permissions, content scripts,
`scripting`, web-accessible resources or `externally_connectable`, and its
pages' CSP is `script-src 'self'; object-src 'none'`. The toolbar button or a
right-clicked link opens `{origin}/hunter.html?url=&title=&source=extension` - the
existing share target - in a new tab, where the page's own session and role gate
do the intake (`via: "extension"`). It makes no request, injects no script and
reads no page on any site, LinkedIn and Indeed included; only the tab's URL and
title, granted for that click, leave the browser. The origin it opens is set in
its options (`chrome.storage.sync`): `https://` hosts, or `http://localhost` and
`127.0.0.1` for development.

**Contacts (third-party personal data).** The Network tab's contacts are people
the user knows, entered by the user or imported from a CSV the user exported
(LinkedIn's `Connections.csv` included). Hunter finds no one: there is no email
finder or enrichment. A contact never reaches Bedrock, a `linkedin_url` (exactly
`https://www.linkedin.com/in/…`) is stored and never fetched, outreach is a
fixed-template draft with a `mailto:` the user sends from their own client, and
nothing is sent by Hunter. The import is capped at 1 MB and 2,000 rows (and
2,000 contacts per user), decoded as UTF-8 only and parsed by the stdlib `csv`
module; cells are stored as typed, so any future contact export must neutralise
formula-leading cells as the vault export does. Every contact response is
`no-store`, and the tables are forbidden to `hunter_worker`.

**Deterministic checks on AI output.** Phase 3's model output is advisory and
checked by code, not by another model: a brief keeps a bullet only when its
quote (8-300 characters) is found in the named source's stored text
(`citations.py`); a translation is checked for every number (locale forms
normalised), every protected entity verbatim and a length ratio
(`translate_check.py`); LinkedIn text is checked for numbers and organisations
the resume does not contain and for its length limits (`linkedin_text.py`). A
failed translation or LinkedIn check stores `passed=false` with its issues
rather than blocking. Practice feedback has no answer field, and an `answer` or
`sample_answer` key from the model is dropped. Every prompt is server-owned
(ADR-023) and every call goes through the per-user budget plus the per-day caps
`HUNTER_PREP_SESSIONS_PER_DAY`, `HUNTER_BRIEFS_PER_DAY` and
`HUNTER_TRANSLATIONS_PER_DAY`.

**Sponsor data.** `hunter.sponsor_imports` and `sponsor_employers` hold public
USCIS and DOL figures, global and written only by the operator's CLI
(`python -m server.services.hunter.sponsors import`, run in a shell on the API
host with the API's environment; no route writes them and no upload exists). The
CLI streams a local CSV, refuses an unknown header layout without writing, and
replaces one source and year in a transaction. The lookup returns a labelled
`exact`/`likely` match with a disclaimer that it is not legal advice.

**Operator access.** The operator runs the service and its KMS keys, so they
can technically decrypt what is stored - portal passwords, mailbox tokens,
special-category answers and users' own Bedrock API keys. Hunter does not
pretend otherwise: the vault and mail screens show `operator_access_notice` before anything is saved,
the Profile tab's AI model section says it beside the key form, and `/privacy`
says the same.

---

## Quant

Quant ([ADR-035](ADR.md)) is an admin-only research and paper-trading
workspace. All four PRs have shipped dark: the database layer, the worker, the
admin API (`/api/quant`) with its page (`/quant.html`), and the Alpaca
**paper** broker client, the trading cycle and the API's alert watcher.
`QUANT_ENABLED` and `QUANT_PAPER_TRADING_ENABLED` default to off, and the
worker makes the first rebalance after every activation a dry run (below).

**The admin API.** `server/routes/quant_routes.py` is one router with two
router-level dependencies, in this order: `quant_enabled`, which answers 404
`not_found` on every route while `QUANT_ENABLED` is off - before auth is
consulted, so a disabled deployment does not even reveal that the routes need
a login - and `require_permission(Permission.QUANT)`, so every route, including
one added later, is the configured admin's or a superuser's granted Quant
(ADR-037); anyone else, a superuser holding every other permission included, is
403. A Quant superuser gets **research access** to the owner's one shared
workspace: every read, plus creating and editing deployments,
pre-registration, shadow, backtests and the holdout run, each audited under
their own id. Every trading control keeps a route-level `require_admin` on top:
`POST /quant/step-up`, `/activate` (through its step-up `gate`), `/pause`,
`/stop`, a deployment's `limits` and `risk`, `PUT /quant/limits`,
`/portfolio-limits` and `/budgets`, `POST /quant/kill-switch` and alert
acknowledgement - a route added later that can move money must take it too.
Resuming a paused deployment is a trading control as well: `POST
/quant/deployments/{id}/shadow` on a `paused` deployment lifts the pause (and
clears `paused_at`, `paused_by` and `pause_reason`), so the service refuses it
with 403 `"Not permitted."` for anyone but the admin; a Quant superuser can
still start shadow from `draft` or `backtested`, or move a running shadow
deployment to a newer version, and the page offers no Shadow on a paused one
in research mode. Shadow never starts from `paper` and an edit never moves a paper deployment's
pinned version, so research writes cannot change trading. One accepted cost:
the holdout run is single-use, so a Quant superuser can spend a deployment's
holdout; it is audited, and the admin can revoke Quant. Role and permissions
are read from the live row on every request (ADR-026).
`tests/backend/quant/test_quant_routes.py` builds its auth and 404 matrices
from the OpenAPI schema - a Quant-only superuser is 403 on exactly its
`ADMIN_ONLY` set - so a route without the gate fails CI. Every write
commits an `audit_events` row (`quant.<action>`, ids and kinds only, except
that `quant.deployment.activated` also keeps the verdict and, when a Rejected
version is activated, the owner's written override reason, at most 500
characters); no response
carries a secret, and a 422 never echoes the request's input.

**Step-up follows risk.** Anything that raises risk needs a fresh step-up;
anything that reduces it never does, so a stale grant can never stand between
the owner and pausing, stopping, engaging the kill switch or tightening a
limit. Always: `/activate` (paper activation). Conditionally, decided by the
service against the stored row (or the §10 defaults and the C2 table): raising
a dollar limit (the first set is free), loosening a risk threshold or a
portfolio limit (a move back toward C2 included), any budget change but
lowering an existing `budget_vol`, releasing the kill switch, and liquidate-now
on `/stop`. Never: everything else - create, edit, pre-register, backtest,
shadow, pause, a plain stop, engaging the kill switch, acknowledging an alert,
every read. A conditional grant is spent after validation and readiness and
just before the write, so a refused request costs nothing; `/activate` takes
the dependency form and spends its grant first, so the page enables Activate
only when the readiness list is empty.

- **The `gate` parameter.** `require_step_up(action,
  gate=require_permission(Permission.HUNTER))`
  (`server/services/hunter/step_up.py`) checks an access dependency before it
  spends anything. Hunter keeps the default; Quant's `/activate` passes
  `gate=require_admin`, so a superuser holding a grant (taken on
  `/hunter.html`) - or the Quant permission - still cannot spend it on an
  admin action.
- **One grant per session, shared.** `POST /quant/step-up` is Hunter's
  `grant_step_up` with Quant's own audit event (`quant.step_up.granted`) and
  lockout tag (`quant_step_up`): the same password and TOTP re-check under the
  login lockout tallies, a TOTP only (no recovery code), and 403
  `totp_required_for_step_up` without 2FA. The grant lives on the session row
  (`refresh_tokens.step_up_at`), so one taken on either page is spendable on
  either, within `HUNTER_STEP_UP_MAX_AGE_SECONDS`, and each spend consumes it.
- **On the strict auth budget.** `/quant/step-up` is in
  `AUTH_RATE_LIMITED_PATHS` (5/min per client, both mount prefixes), so it is
  no cheaper a place to guess a password than the login form.

**Ticker refusals are a curated floor.** The API validates tickers against
`quant.instruments`, the worker's copy of the lake's listings, because it
cannot read the lake (R4). The lake carries no fund *name*, so leveraged and
inverse funds and cash-like funds are refused from curated lists in
`server/services/quant/instruments_catalog.py`, and **those lists are not
exhaustive**: a fund missing from them passes. The page says so; an addition
is a reviewed code change. A curated cash-like fund stays refused for a trend
template whatever asset class the owner claims for it.

**The page.** `/quant.html` carries Hunter's CSP unchanged - `default-src
'self'`, `script-src 'self'` with no inline hash (it has no inline script),
`object-src 'none'`, `form-action 'none'`, `connect-src 'self'` plus the
first-party API origins (the loopback pair is stripped from `dist/`) - and no
third-party origin (ADR-016); `scripts/tests/build.test.js` checks the shipped
copy. It is `noindex`, `no-referrer`, in neither the sitemap, `robots.txt` nor
the service worker's precache, and linked only from the staff nav on `/admin`
and `/hunter.html` (`#nav-menu-quant`), the `/admin` account menu, and the
account menu on `/` and `/hunter.html` (`#nav-quant-btn`), each rendered only
for an account holding Quant (`permissions` from `/auth/me`). Those links are UI
only, never the control: an account without it who types the URL meets the
page's own gate and the router's `require_permission`. Its gate asks
`/auth/me` and admits the admin and a Quant superuser; for the latter the page
shows a "Research access" notice, draws no trading control and never opens
step-up. The server enforces the same rule regardless. Every owner- or server-supplied string - deployment
names, hypotheses, pause reasons, alert titles and notes, diagnostics, run
errors - is rendered as text: there is no `innerHTML` or other markup sink
under `frontend/js/quant/` (`frontend/tests/quant-sanitize.test.js`), and
nothing Quant shows is written to web storage.

**The worker is a separate process.** `server/quant_worker/`
(`quant-worker.service`) owns the numerics, the market data and every vendor
call, under its own system user and the least-privilege `quant_worker` role;
the API and the worker meet only in the `quant` schema. It holds no SMTP
credential (alerts are `quant.alerts` rows the API emails), no JWT secret, no
AWS credential and no Hunter key:

- **Exit 78 on the API's secrets.** `guard.forbidden_credentials` refuses to
  start, for every subcommand and before anything that touches the database is
  imported, while `JWT_SECRET`, `SMTP_PASSWORD`, `HUNTER_JOB_SEARCH_API_KEY`,
  `GOOGLE_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_CLIENT_SECRET`,
  any AWS credential variable or any `HUNTER_*KMS_KEY_ID` is set
  (`docs/CONFIGURATION.md#the-quant-workers-environment`). It names the
  variables, never their values.
- **Its own `DATABASE_URL`.** Models import `server/db/database.py`, which builds
  an engine from `DATABASE_URL` at import; the worker overwrites that variable
  with `QUANT_DATABASE_URL` first, so the API's full-privilege URL can never
  reach its ORM even if the environment held it.
- **It refuses the wrong role.** At start the worker checks `current_user` is
  `quant_worker` and that the role is a member of no other role (a membership
  would let it `SET ROLE` out of the guards), holds none of `SUPERUSER`,
  `BYPASSRLS`, `CREATEROLE`, `CREATEDB` or `REPLICATION` (each lifts it past
  the grants or the triggers), and has no `CREATE` on the database or on
  schema `quant` or `public` (where it could shadow what a guard calls);
  otherwise it exits 78. A
  non-PostgreSQL URL exits 78 too.
- **Import isolation, both ways.** The worker imports only the standard
  library, SQLAlchemy, asyncpg, httpx, Polars, DuckDB, NumPy, Pydantic (the
  strategy templates' parameter schemas) and a fixed list of `server.db.*`, `server.models.quant` and `server.config.env` - never
  `server.config.settings`, boto3, botocore or any API service. Nothing outside
  `server/quant_worker/` imports Polars, DuckDB or NumPy, and the API process
  loads neither Polars nor DuckDB (NumPy may arrive through fpdf2, accepted by
  ADR-035). `tests/backend/quant/test_quant_worker_guard.py` holds this with an
  AST scan and subprocess imports, and holds the worker to the variables in
  `config.READS`.
- **Secrets stay out of output.** The database URL and the vendor and broker
  keys are `repr=False`. `jobs.error` stores only `<ExceptionType>: the job
  failed; the worker log has the detail` (a `JobRejected` stores its fixed
  sentence, and a failed ingest's `IngestFailed` its snapshot id, session and
  blocking issue codes), and a snapshot issue `<Type>: <fixed sentence>` - never exception
  text. The full error goes to the worker log only, with every configured
  secret and any `api_key=`-style query credential redacted.
- **One worker.** It takes `pg_try_advisory_lock` on a dedicated connection and
  exits 75 if another holds it, raising a P1 alert; it re-checks the lock
  before every claim and exits 69 if the connection was lost. The key is not
  secret: any role that can connect can hold it and keep the worker in an
  exit-75 restart loop. Accepted, because it fails safe - nothing
  runs twice, nothing runs at all ([Known limitations](#known-limitations)).

**Database role.** `quant_worker` holds `USAGE` on `quant` only, nothing in
`public` or `hunter`, no `CREATE`, column-level grants, and never `DELETE`,
`TRUNCATE`, `REFERENCES` or `TRIGGER` (`server/db/quant_worker_grants.py`;
the matrix is in `docs/DATABASE.md#the-quant_worker-role`). The owner's
limits, risk thresholds, budgets, capital movements and versions are read-only
to it, and no column naming an account is writable by it (its `jobs`,
`alerts` and `risk_events` `INSERT`s are column lists). Three triggers bind
only `quant_worker`: two `BEFORE UPDATE` let it pause a `shadow` or `paper`
deployment and engage the kill switch, but never set any other status, release
the switch or rewrite an engagement; one `BEFORE INSERT OR UPDATE` on `alerts`
lets it raise and bump only `source = 'worker'` alerts, and raise them only
under an `incident_key` starting `worker:`, so it cannot open an incident ahead
of a key the API's alert watcher uses (`api:heartbeat`) and then rewrite its
detail; the watcher's own keys must therefore never start with `worker:`. Two more bind every
role, the API included: a deployment version is immutable (its
`offline_trials` never falls, `hindsight_selected` is never cleared) and its
pre-registration write-once, and a pre-registered version is never deleted,
nor its deployment by cascade. The functions are `SECURITY INVOKER` with a
pinned `search_path`, owned by the migration role. `migration-check` runs
`scripts/check_quant_worker_grants.py`, which asserts the privileges in both
directions and proves each refusal under `SET ROLE quant_worker` in a
rolled-back transaction.

**Egress (the worker only).** The API makes no Quant request beyond its alert
mail to the owner. The worker's data
fetcher (`server/quant_worker/data/fetch.py`) is https-only and refuses any
host outside `ALLOWED_HOSTS`, redirects included:

| Host | Why | Status |
| :--- | :--- | :--- |
| `data.nasdaq.com` | Sharadar datasets through Nasdaq Data Link; the API key goes only here, as the `api_key` query parameter | Live |
| `aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com` | The presigned bulk-export link the datatables API returns (`BULK_EXPORT_HOSTS`); never receives the API key | Live |
| `paper-api.alpaca.markets` | Alpaca **paper** trading, through the broker client (`server/quant_worker/broker/alpaca.py`), not the fetcher | Live, but dark: trading only while the worker's `QUANT_PAPER_TRADING_ENABLED` is on, both paper keys are set, the API has published `controls.api_paper_armed` and a deployment is in the paper book. A `broker_check` job needs only the two keys: its client (`broker/factory.make_assets_client`) exposes the read-only asset lookup and nothing else |

Both worker HTTP clients (the fetcher and the broker) are built with
`trust_env=False`, so `HTTPS_PROXY`, `ALL_PROXY`, `SSL_CERT_FILE` and the like
in the worker's environment are ignored: no proxy or substituted CA bundle
ever sees a key. Redirects are followed by hand and each hop is held to the
same allowlist.
The key never reaches the download host, a log line or an exception:
`FetchError` carries the dataset and a status only, and the `httpx` and
`httpcore` loggers are held at `WARNING` because `httpx` logs full URLs. Every
request has a timeout and bounded retries, only port 443 is accepted,
`Retry-After` is clamped (a non-finite value falls back to the default
backoff), and free disk is checked - the expected size plus 1 GiB - before each
download and extraction. Any link or redirect to a host outside
`ALLOWED_HOSTS` is refused and ends in a `failed` snapshot.

systemd filters by IP, not name, so the host allowlist lives in code. The unit
holds the floor: `IPAddressDeny` covers instance metadata (`169.254.0.0/16`),
loopback and every private range, and `IPAddressAllow` for the database host
and resolver goes in an operator drop-in, so a host without it fails closed.

**The broker client is paper-only by construction.** Its host is
`BrokerHost`, an `Enum` whose one member is `paper-api.alpaca.markets`, and
`AlpacaPaperBroker` accepts a member and nothing else - a string, the live
`api.alpaca.markets` included, is a `TypeError`, so the live host cannot be
configured, mistyped or injected through the environment; a live key does not
authenticate on the paper host either. It never follows a redirect and never
retries on its own. The keys travel only in the `APCA-API-KEY-ID` /
`APCA-API-SECRET-KEY` headers, never in a URL; its `repr` shows the host only,
and every `BrokerError` is built from a fixed label, the status and the
vendor's message with both keys scrubbed - never a header or a query string.
`broker/factory.py::make_broker` returns nothing, and never constructs the
client, unless the worker's own `QUANT_PAPER_TRADING_ENABLED` is on and both
keys are set; a deployment reaches the paper book only through the step-up
`/activate`, which the API refuses while *its* copy of the flag is off, so
arming takes both (CB12). The one client built without the flag is
`make_assets_client`, the `broker_check` job's (R138): whenever both keys are
set it wraps the same paper client in `AssetsOnly`, which has `asset` and
nothing else, so it can read whether a fund is tradable but never the account,
a position or an order. A research user can queue one (`require_quant`), so the
worker never starts one beside a trading cycle, paces it to one request a
second, claims it after monitoring, and the API queues at most six an hour,
by anyone. The API's copy also reaches the worker directly: its
`quant-arming` lifespan task writes `quant.controls.api_paper_armed =
QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED` with a fresh `api_armed_at` at
start-up and every 60 s, and the arming is a lease: the worker counts it only
while it is true and `api_armed_at` is at most five minutes behind its own
clock and at most 60 s ahead of it,
builds no broker for a cycle that finds it otherwise and stops a batch
(`paper_disarmed`) when its re-check before an order does. The column defaults
false, sits outside the worker's `UPDATE` grant, and the controls guard trigger
refuses the worker any write to `api_paper_armed` or `api_armed_at` (42501)
even if a grant were widened, so the worker cannot arm itself; switching the
API flag off (or the surface dark) followed by an API restart disarms trading,
and so does stopping it, within five minutes - in every API process, since
each one publishes and any left running keeps the lease fresh. Both copies parse through one
function, `server.config.env.flag_value`: only `true` is on. Shadow deployments never call the factory. A
`--dry-run` cycle wraps the client in `DryRunBroker`: reads go to the paper
account, `submit_order` and `cancel_order` are recorded and never sent, and the
would-be orders land in one `events` row. The dry run is not optional: until a rebalance
dry run that reached the broker is newer than the latest activation in the
paper book, the cycle forces the rebalance to run dry, so no new paper risk is
sent before the owner has had one session to read the would-be orders
(protective exits, which only reduce risk, are never held back). A missing
`controls` row reads as the kill switch engaged (and the API disarmed): P1
`worker:controls_missing`, and the batch stops. `controls` is re-read before
every order, so a switch engaged mid-batch sends no further buy and cancels every
open buy at the broker as soon as it is seen, sells left in the batch or not; an order-sending cycle that stops early with the switch
engaged still cancels open buys, which needs only the worker's own flag and
keys. Every per-order and daily dollar cap is held at the order's limit price
(close × 1.05 for a buy at the deployment layer), not the reference close. A 401/403 from the broker halts all
trading for the cycle with a P1 (CB7). The kill switch can be engaged by the
worker but never released by it, and nothing - the switch included - ever
liquidates automatically.

**Alert mail.** The worker holds no SMTP credential; the API's
`quant-alert-watcher` (`server/services/quant/alerts.py`, started only while
`QUANT_ENABLED`) emails the worker's alerts through
`notification_service.send_quant_alert` to `ADMIN_EMAIL` and nowhere else. A
mail carries an alert's severity, title, kind, counts and times, or the daily
digest's figures - never the alert's `detail`, a credential or a broker
account identifier. Titles are the worker's text and so treated as untrusted:
HTML-escaped in the HTML part, and the subject reduced to one printable line
so no CR/LF can start a second header. A failed send is logged by exception
type and SMTP code only, never the recipient, subject or exception text. The
watcher sends at most 20 mails a tick and runs in one API process (ADR-012);
two would each mail the same incident.

**systemd hardening** (`server/quant_worker/deploy/quant-worker.service`):
its own user, `EnvironmentFile=/etc/quant-worker/worker.env` (root-owned
`0600`), `NoNewPrivileges`, an empty capability set, `ProtectSystem=strict`
with only `/var/lib/quant` writable (`StateDirectoryMode=0700`),
`ProtectHome=tmpfs` with only the code and virtualenv bound back read-only and
`server/.env` made inaccessible, `PrivateTmp`, `PrivateDevices`, the kernel and
`/proc` protections, `RestrictNamespaces`, `SystemCallFilter=@system-service`,
`UMask=0077`, and `MemoryMax=2G`, `CPUQuota=100%`, `Nice=10` so a backtest
cannot starve the API. `MemoryDenyWriteExecute` is deliberately not set:
Polars' import-time CPU check needs a writable-then-executable page.

**Keys.** The Nasdaq Data Link key and the Alpaca paper keys
(`QUANT_ALPACA_KEY_ID`, `QUANT_ALPACA_SECRET_KEY`) live only in the worker's
`EnvironmentFile`, never in the API `.env` or the
database; there is no KMS envelope for them (ADR-035).

---

## Known limitations

| Limitation | Impact | Path forward |
| :--- | :--- | :--- |
| In-memory rate limiting | Budgets are per process; N instances means N× the limit | Redis-backed limiter (ADR-012) |
| `POST /sessions` is unauthenticated | Session tokens are free to mint; each costs a row | Acceptable — the stream cap and chat budgets bound what a token is worth |
| `POST /chat`, `POST /chat/summarize` and `POST /sessions` take no login | Outside the application, the reverse proxy, the host's security groups, CORS and the trusted-proxy setting (`TRUSTED_PROXY_IPS`) are what shield them | Acceptable — inside the application, the per-IP rate limits, the free-message and conversation caps and the stream limits are the guard |
| `GET /api/theme` is unauthenticated | Deliberately anonymous (ADR-033): read-only, non-sensitive config every visitor needs before they could sign in; one primary-key read per call | Acceptable — `Cache-Control: public, max-age=300` and the general per-IP rate limit bound it; the writes (`PUT`/`DELETE /api/admin/theme`) and the saved-theme library (`/api/admin/theme/presets`, which never changes what `GET /api/theme` serves) take `require_admin` |
| A Quant superuser can spend a deployment's single-use holdout, and queue backtests without a per-account cap | The holdout run counts as research (ADR-037), so a superuser granted Quant can use up the owner's one out-of-sample look at a deployment; backtest and sensitivity jobs queue on the shared worker with no per-account quota. Each request is audited under the caller's id | Accepted - the admin revokes Quant from the Users tab; add a per-account job cap if a grantee floods the queue |
| Editing a live deployment still rewrites its universe row fields | An edit to a deployment that is already shadow or paper rewrites `universe_kind` / `universe_preset` on its row. Those fields feed only the research `family_key` (how trials are grouped), never trading targets, which come from the pinned `active_version` | Accepted - freeze the fields once a deployment leaves research if the family grouping ever matters for a live one |
| No CAPTCHA anywhere | Automated registration is possible within the 5/min budget | Add one if abuse appears |
| No CSRF tokens | Mitigated: the API is JSON + bearer token, and the only cookies, one per analytics session, are `SameSite=Strict`. Login CSRF through a mailed sign-in link is closed separately by the confirmation prompt ("A magic link asks before it signs in") | Revisit if cookie-authenticated state-changing routes are added |
| No HSTS header | A first plain-HTTP request is possible | Add `Strict-Transport-Security` to `.htaccess` |
| Account audit log covers sign-ins and admin actions only | `audit_events` records each completed sign-in, each superuser grant, permission change or revoke, the admin's site-theme changes and each contact-inbox archive, unarchive or delete; failed sign-ins, password and 2FA changes are in application logs only | Extend `audit_events` - failure rows must not store the typed address, and must be written for known and unknown addresses alike (S5) |
| The public city report leaks three coarse signals | Even over a week, `/analytics/app/locations` and its siblings let a poller infer: (a) when a returning visitor - one whose address already has a stored location - arrives, to about the cache's minute, because that place's `sessions` rises in the rolling window; (b) how many addresses were seen only signed in, as public `overview.distinct_ips` (every session) minus `total_visitors` (anonymous sessions) over the same window; (c) that a member of staff has just opened the Visitors tab, when `located_visitors` jumps without `total_visitors`. None reveals an address or an identity | (a) accepted by the owner on 2026-11-14 with the 7-day minimum, now whole-week rolling windows only: windows requested at the same moment cannot be differenced below a week (20261122-S1), but polling the same window over time still reveals arrivals and departures at cache-minute granularity; (b) and (c) are left as they are. Dropping `sessions` from the twin would narrow (a) further |
| Anyone can keep *password* sign-in locked | Five wrong passwords a quarter-hour, from anywhere, keep the password tally locked | Accepted: the lock is invisible at login, and the emailed sign-in link - with the code tally for a 2FA account - still gets the owner in |
| A sign-up verification link can confirm someone else's password | An attacker registers the victim's address with a password they know. If the victim clicks "Confirm your email" in the sign-up mail the attacker triggered, despite its "if you did not create an account, ignore this message", the address is confirmed and the attacker's password works. The magic-link path to the same outcome is closed ("A redeemed reset link confirms the address; a magic link does not") | Accepted by the owner 2026-11-06. Remedy: password-bound verification, where `/auth/verify-email` also requires the account password |
| Accounts confirmed by a magic link before the pre-hijacking fix keep their sign-up password | From #198 until the fix, redeeming a magic link confirmed a never-verified account and left its sign-up password valid. The fix stops new cases but does not repair existing ones: if an attacker chose that password, it still logs in, and nothing in the fix revokes their sessions | Accepted by the owner 2026-11-06. Remedy: a one-off operator script (like `scripts/clear_2fa.py`) that finds accounts whose first sign-in in `audit_events` was a magic link at about their `email_verified_at` and that have no `password_history` row, then revokes their tokens, makes the password unusable and mails a reset link |
| `totp_secret` stored in plaintext | A database read discloses every enrolled account's second factor | Encrypt at rest under a new required secret, with a migration to re-wrap existing rows (`docs/review/2fa.md`, finding 10) |
| Anonymous chat ceilings are generous | Since the 2026-10-26 spec, one client IP may make 60 chat requests a minute, up to 8 streams run at once, and each reply (`/chat` and `/chat/summarize`) may run to 4,096 output tokens; the free-message cap (6), the stream cap and the conversation-size caps still apply | Accepted to keep the visitor demo unconstrained. Lower `CHAT_RATE_LIMIT_PER_MINUTE` or `max_tokens` in `routes/chat_routes.py` if Bedrock spend climbs |
| Hunter's mail classification fallback is uncapped | Anyone who can email a connected Hunter inbox can cause one small Bedrock call (about 2,200 characters in, 300 tokens out) per job mail the rules cannot match, with no daily limit; credential-class and sensitive mail never reaches Bedrock | Accepted (owner decision, 2026-11-10); background calls still yield a Bedrock slot to visitor chat. Reinstate a per-connection daily cap if inbox spam drives cost |
| Hunter's narrative-anchor seed was not per-user | Migration `d0e1f2a3b4c5` wrote the owner's four career pillars into every `hunter.profiles` row that existed when it ran, with no user filter, and `tailor.py` feeds those pillars into tailoring and outreach prompts. A migration runs once, so profiles created later start empty | Accepted (owner decision, 2026-11-10; audit finding 20261109-C1): the owner was the only Hunter user, so the seed reached only the owner's own profile. If another staff user's profile predates that migration, clear its `narrative_anchors` |
| HIBP fails open | An HIBP outage lets a breached password through | Deliberate; failing closed would block all password changes |
| Deploy host key is TOFU without `EC2_HOST_KEY` | A first-run MITM on the deploy channel | Set the `EC2_HOST_KEY` secret |
| Hunter's secrets are open to the operator | Whoever runs the host and its KMS keys can decrypt the vault, mailbox tokens, special-category answers and users' own Bedrock API keys | Disclosed on the vault and mail screens and on `/privacy`; every decrypt is a CloudTrail event carrying its encryption context |
| Any site can hand Hunter a link | The share target and the bookmarklet ingest what they are given once the staff gate passes, so a page the user visits can add a posting - fetched only from an allowlisted host, or kept as pasted text - and spend some of the daily AI budget. Its apply link is kept only on a known ATS or the posting's own host, and, outside the automatic modes, nothing is submitted without the user | Confirm before ingesting, if junk postings appear |
| Hunter's non-browser background work runs in the API process | The mail sync, retention, autopilot, discovery and broker loops share the API's instance role, so a compromise of any reaches KMS. Only the browser is outside it | The one process that runs untrusted pages is outside it (ADR-028); a separate unit for the rest is not planned |
| A compromised worker can still act on what is already approved | It can fill and submit applications the user has approved and scheduled, early, read the documents and plans of every user, and write ledger rows of the few kinds the insert trigger allows. It cannot approve, resubmit, write `submitted` itself (only the broker's `complete_submission` does, and it takes the worker's report on trust), read a mailbox token or a vault entry other than a portal credential (next row), or reach the API's environment | The grants and triggers bound it; an application is sent only with the user's own approval or an autopilot approval inside the auto-mode gates |
| A compromised worker can lease and drive any consented portal account | Its database role can claim an account job (`UPDATE` of a `portal_accounts` row's lease columns), and the broker releases a credential to whoever holds a live lease on the account, so a worker that is not running a real job can obtain the per-site password of any account whose user has Workday automation on with live consent and bot access enabled | Off unless the operator, the user and the account each opt in; the release is for the tenant's exact origin only, the password is generated for that site and never the account's own, a login spends the account's one attempt, and every release writes `hunter.portal.credentials_released` |
| Phase-3 portal checks race the page | The worker re-checks the origin, SuccessFactors' `company` and a consent box's text immediately before each credential, field, tick and click, but a hostile page can still act in the gap between a check and the action after it | The same model as Phase 2's origin re-check; the unit's `IPAddressDeny`, one attempt per task and per-vendor consent bound what a lost race can reach. Workday's own create-account consent tick still reads its label once, before the credentials are typed (a Phase-2 path the generic driver no longer shares) |
| A hand-written portal consent can be refused or skipped | The store claims account work only for a consent stored as the API writes it (`isoformat()` UTC, at most 40 characters, not in the future); a non-UTC or junk value is never claimed, and more than 8 such rows ahead in the queue can delay one pass | Fails closed by design: only the API writes `portal_automation`, and always in that form |
| Dynamic portal pages go to the user more often | The stage walk re-scans an agreement before ticking it and ends with `form_changed` on any shift, and a status check releases its account with the next check on every path after its one sign-in | Accepted: a manual application is the cheaper failure than an unreviewed tick or a second mailed code |
| A DKIM pass proves a signing domain, not a recipient or freshness | A genuine message from a plausible sender can be replayed to a connected mailbox and pass, and there is no check of the To address | Accepted: a status change still needs an exact match from a plausible sender, so a replay can at most repeat what a real mail said, and a code is single-use and expires after 900 seconds |
| The form security-code heuristic is a guess | `mail_rules._wordish` and `_looks_like_code` decide what a code looks like: a digit-less code counts only when the mail labels it and it is a 6-12 letter mixed-case run that does not read as words, so an unusual code can be missed and an odd token accepted | A code is read only from a DKIM-aligned sender on a vendor's allowlist, for exactly one submitting application, and released once to that application (`code_host_mismatch` otherwise) |
| Workday data entered in the portal cannot be recalled | Each stage is saved to the tenant (Save and Continue) before the adapter's `pre_click` check, so a refusal there, or a failed submit, leaves what was typed on the employer's side | No application is submitted before the final click, which is journaled first; the values entered are those the user's profile and saved answers supply |
| The worker is trusted to report click outcomes truthfully | The database limits which values the worker may write (the click journal is append-only, and `submitted` is never its to write), not whether a click happened or what the page showed, and `complete_submission` takes a live lease and a locked document on its word, so a compromised worker can report a submission that never went out | Bounded to approved, scheduled applications under a live lease; the proof it reports is a fixed key set cut to length, and an unconfirmed outcome ends `submit_uncertain` for the user to settle |
| The worker's isolation is proven only on the host | The egress block, the sandboxed launch and the unit's namespaces cannot be tested where the code is written | `python -m server.hunter_worker.spike --probe-egress` on the host after install (`docs/OPERATIONS.md`) |
| Quant's leveraged, inverse and cash-like lists are curated | The lake has no fund name, so `instruments_catalog.py` lists them by ticker; an unlisted leveraged, inverse or cash-like fund passes ticker validation | Additions are reviewed code changes; the page states the lists are not exhaustive |
| The Quant worker's network floor is proven only on the host | The unit's `IPAddressDeny` and the operator's `IPAddressAllow` drop-in cannot be tested where the code is written, and systemd cannot filter by host name, so the vendor allowlist is enforced only in the worker's fetcher | Fails closed without the drop-in; the fetcher's allowlist and redirect refusal are unit-tested (`test_quant_ingest.py`) |
| Anyone who can connect can stall the Quant worker | `ADVISORY_LOCK_KEY` is a constant, and any role that can connect to the database can take `pg_advisory_lock` on it, so the worker exits 75 and systemd restarts it into the same refusal, each time raising the P1 alert | Accepted: it fails safe (nothing runs twice; nothing runs), and the P1 alert says so. Revisit if the database gains roles outside the owner's |
| The broker is host-local and single-instance | Its Unix socket serves one worker on the API's host; a second API instance or a worker on another host cannot use it | Single host only, like the in-memory limiter (ADR-012) |
| Workday automation is experimental | It drives a portal whose terms restrict automated access, its selectors model the public candidate UI and were never run against a live tenant, and the consent-text allowlist ships empty | Off unless the operator, the user and the account each opt in; every failure, CAPTCHA or unknown consent text stops it and returns the application |
| Microsoft cannot revoke Hunter's token | Disconnecting Outlook deletes the sealed refresh token but the grant stays in Microsoft until the user removes the app there | The status says so; Gmail is revoked at Google |
| Outlook's `Authentication-Results` may carry no id | For that source alone an id-less topmost header counts toward the DKIM-aligned check, so the check trusts that Exchange Online writes the topmost header | Accepted for `outlook`; every other source needs its configured id (`HUNTER_MAIL_AUTHSERV_IDS`) |
| A job-alert sender's domain is not proof it sent a real alert | A job board's own mail passes the DKIM-aligned and sender-domain checks, so a link inside it is ingested; at most 25 per message and `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` per day | Each link goes through the shared-link intake and none is queued; Hunter never follows a link from mail |
| An off-host redirect hop is detected, not prevented | Playwright's route handler sees only the first URL of a redirect chain, so the second guard is the context's `request` event, which fires as Chromium sends the hop. Script on a declared host plus an open redirect on a declared host could carry data in a query string to a third host before the job is frozen and its page closed | The run stops there (no further typing or click), a hostile page on a vendor's own host is the precondition, WebRTC and background fetches are off, and the unit's `IPAddressDeny` holds the private ranges. The hard control is Chromium behind an egress proxy that names only the declared hosts; that is not built |
| The database confines the kinds of rows the worker writes, not their contents | A worker with its own credentials can append a `transition` event naming any statuses (the metrics and the anomaly sweep read the ledger), and can set `attempt_count` back on a `scheduled` row (the cap on retries is a robustness limit, not an authority) | Bounded by the same trust as the row above; nothing it can write approves, schedules or submits an application |
| An employer sender is recognised by its name | For an application found through an ATS link the employer's own domain is unknown, so `mail_rules.plausible_status_sender` accepts a DKIM-signed sender whose domain label equals the company key (or its first word), such as `acme.xyz` for `acme`; a third party who guesses a company the owner applied to can register that name | A status mail still needs an exact match with the application, a consumer mailbox provider never qualifies, and a company-hosted apply URL pins the exact domain; the owner confirms a status the pipeline does not apply by itself |

---

## Checklist for changes

Before merging anything that touches these areas:

- [ ] **New endpoint?** Does it need `get_current_user` or
      `require_session_access`? Which rate budget does it land on — and is that
      the one you want?
- [ ] **New endpoint the frontend calls?** Add it to
      `test_frontend_api_contract.py`.
- [ ] **New request field?** Is it length-bounded? Could a caller make it
      expensive?
- [ ] **New event type?** Add it to `EventTypeName` in `schemas/event.py`, or the
      batch carrying it loses that event - and describe it in
      `frontend/privacy.html`, or `test_privacy_note.py` fails.
- [ ] **New stored field, cookie or third party?** Does the privacy note still
      tell the truth? Every claim on `/privacy` names the code behind it.
- [ ] **New `/admin` route?** Which gate - `require_admin` or
      `require_permission(p)` for one of the three `/admin` permissions? A
      permission-gated route must be added to `ROUTE_PERMISSIONS` in
      `test_admin_management.py`; anything else is held to admin-only by the
      generated matrix. A new permission is an ADR-037 amendment: the enum, a
      column, the CHECK and the Users panel all move together.
- [ ] **Rendering user-controlled text?** Build DOM nodes, or `escapeHTML()`
      first.
- [ ] **Touched `index.html`?** Run `npm run check:csp`.
- [ ] **Emailing a link?** Put the token in the fragment, not the query string,
      and add its key to the pre-boot script's list in `index.html`.
- [ ] **New third-party origin?** It needs a CSP `connect-src`/`script-src`
      entry — and a reason it cannot be vendored.
- [ ] **New secret?** Required with no fallback, documented in
      `CONFIGURATION.md` and `.env.example`, never logged.
- [ ] **A fake credential in a fixture or doc?** Under a test directory;
      otherwise the agent guards and `secret-scan` refuse it, and an inline
      `gitleaks:allow` comment clears neither. A reviewed exception is a
      fingerprint in `.gitleaksignore`. A real one that reached a branch is
      rotated first.
- [ ] **New MCP server in agent configuration?** A loopback URL, or an entry in
      `PERMITTED_MCP_SERVERS` with its reason, pinned and with no credential in
      its arguments.
- [ ] **New dependency?** Edit the `.in` file and regenerate **both** locks with
      `uv pip compile --universal --generate-hashes`.
- [ ] **Model or schema change?** Ship the Alembic migration; `alembic check`
      gates the deploy.
- [ ] **New `/hunter` route?** It inherits `require_permission(Permission.HUNTER)`
      from the router;
      if it reveals, exports or destroys a secret it also needs
      `require_step_up`. A route the page calls goes in `HUNTER_PATHS` in
      `test_frontend_api_contract.py`.
- [ ] **New Hunter secret or sealed field?** Seal it under its purpose's key
      with the full encryption context, `register_secret` it, and never return
      it outside a step-up route served `no-store`.
- [ ] **New outbound host for Hunter?** Add it to the allowlist in
      `services/hunter/fetch.py` (or `HUNTER_IMAP_ALLOWED_HOSTS`) and to the
      egress table above; the browser stays on `connect-src 'self'`. A new
      caller or path on an allowed host (as the resolver's probes are) goes
      through `fetch.guarded_get` with a budget, and into the table too.
      Hunter's one POST is `fetch.guarded_post_json`, held to Workday's job
      search path; any other method or path is a new egress decision, not a
      widening of that one. Extra request headers are `guarded_get`'s
      `jsearch_allowed` path only (one host, `/search`, `X-RapidAPI-*`, no
      redirect); a credential for another provider is a new decision too, and
      goes on the worker's `FORBIDDEN_VARIABLES`.
- [ ] **Widening what the autopilot may approve?** Name the apply mode it is
      limited to, give it its own consent text and version and a step-up, and
      cap anything it creates (Autonomous account creation is capped by
      `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY`). A rule that could send an
      application to the wrong employer needs the employer match's proofs.
- [ ] **New Hunter mail rule?** Anything that changes state or reads a code
      must require a DMARC-aligned DKIM pass, and credential or sensitive mail
      must never reach Bedrock. A new job-alert sender goes in
      `mail_rules.JOB_ALERT_SENDERS`, and a new mail source needs its entry in
      `HUNTER_MAIL_AUTHSERV_IDS`.
- [ ] **Touching `server/hunter_worker/`?** It must still import neither
      `server.config.settings`, boto3 nor the sealer, and read only the
      variables in `config.READS`; `test_hunter_worker_isolation.py` holds both.
      Never add a setting that turns the Chromium sandbox off, and a new host a
      page may reach is declared by its adapter, not allowed globally.
- [ ] **New broker operation?** Add it to `broker_protocol.OPS` and check it in
      the order `_verify` runs (token, expiry, status, staff, pause).
      It returns only the calling subject's data, never a sealed blob or a
      special answer whose mode is not `saved`, and logs no `args` or `result`.
- [ ] **New `hunter` table or worker-written column?** Add the table to
      `GRANTED` or `FORBIDDEN` in `server/db/worker_grants.py` and ship a
      revision that grants or revokes the difference; if the worker may write
      a new status move, add it to `states.PHASE2_TRANSITIONS['worker']` and the
      trigger in the same revision. `scripts/check_hunter_worker_grants.py` runs
      in CI.
- [ ] **New automatic-mode or Workday step?** Anything that widens what runs
      without a per-application review spends a step-up and the live consent,
      and a refusal must cost no grant (spend it last). A new condition for the
      autopilot is one named reason in `autopilot.auto_approve_reason`. A
      consent text is never added to `HUNTER_PORTAL_CONSENT_SHA256` unread, and
      nothing may solve a CAPTCHA or retry a login.
- [ ] **New portal vendor?** One entry in `portal_vendors.VENDORS` with its own
      consent text (never reuse another vendor's), a host rule that refuses the
      vendor's own marketing hosts, and a matching worker adapter; it stays
      `experimental`, dark behind both switches, per-vendor consent and step-up,
      and an email code only ever comes through the broker's `mail_code`.
- [ ] **Touching `extension/hunter/`?** Permissions stay exactly `activeTab`,
      `contextMenus`, `storage`, with no host permission, content script,
      `scripting` or credential; it opens the share target and reads no page
      (`frontend/tests/hunter-extension.test.js`, ADR-029).
- [ ] **Touching contacts?** No contact field reaches Bedrock or any outbound
      request, a URL is stored and never fetched, drafts are never sent, the
      import caps hold, and any new export neutralises formula-leading cells.
- [ ] **New AI feature or source?** A server-owned prompt through
      `budget.run_metered`, a per-day cap, and a deterministic check of the
      output; a new fetched source is one allowlisted host and path in
      `fetch.host_allowed` behind its own switch, added to the egress table.
- [ ] **Touching the sponsor CLI or tables?** Operator-run only, public data
      only, no HTTP write path, an unknown layout refused before anything is
      written.
- [ ] **New export column or format?** Every text cell goes through
      `vault.csv_safe`, and the column list stays free of answers, credentials,
      vault or portal data and mail.
- [ ] **Touching `server/quant_worker/`?** It must still import neither
      `server.config.settings`, boto3, botocore nor an API service, read only
      the variables in `config.READS`, and refuse the API's secrets with exit
      78; nothing outside it imports Polars, DuckDB or NumPy, and the API loads
      neither Polars nor DuckDB. `test_quant_worker_guard.py` holds all of it.
      A new vendor or broker credential is a worker variable only, never in the
      API's `.env`; a new outbound host is added to the fetcher's
      `ALLOWED_HOSTS` and to the egress table above.
- [ ] **New or changed `/api/quant` route?** It inherits the router's
      `quant_enabled` and `require_quant` (the admin, or a superuser granted
      Quant); a trading control, or anything that can move money, adds a
      route-level `require_admin` itself; anything that raises risk spends a
      step-up (after validation, before the write) and anything that lowers
      it never does; a route that always needs one uses
      `require_step_up(action, gate=require_admin)`. Write an `audit_events`
      row with ids only, and render any new owner text on `/quant.html` with
      `textContent`. `test_quant_routes.py`'s matrices must still pass.
- [ ] **New `quant` table or worker-written column?** Put the table in
      `QUANT_GRANTS` or `FORBIDDEN` in `server/db/quant_worker_grants.py` and
      ship a revision that grants or revokes the difference; a new status move
      for the worker goes in the guard trigger in the same revision.
      `scripts/check_quant_worker_grants.py` runs in CI.
- [ ] **Touching `.github/workflows/pr-autopilot*.yml`,
      `.github/pr-autopilot.json` or `scripts/pr_autopilot/`?** The reconciler
      still runs only `main`'s code and never checks out the pull request, the
      `agent` job still holds no write credential, and `publish` and `merge`
      still check the repository, pull request, branch and head SHA before
      they push or merge. `test_pr_autopilot_workflows.py` and
      `test_pr_autopilot_guard.py` must still pass.
- [ ] Run `ruff check server tests`, `PYTHONPATH=. pytest`, `npm run lint`,
      `npm test`.
