# Configuration Reference

Every environment variable the backend reads, plus the CI/CD secrets and the
frontend's (buildless) configuration. `.env.example` is the annotated template;
this is the exhaustive list.

- [How configuration is loaded](#how-configuration-is-loaded)
- [Required](#required)
- [Networking and CORS](#networking-and-cors)
- [Request limits](#request-limits)
- [Chat and Bedrock](#chat-and-bedrock)
- [Activity ingest pipeline](#activity-ingest-pipeline)
- [Server-sent events](#server-sent-events)
- [Multi-instance fan-out](#multi-instance-fan-out)
- [Outbound email](#outbound-email)
- [Admin access](#admin-access)
- [Admin logs](#admin-logs)
- [Contact form](#contact-form)
- [Hunter](#hunter)
- [Quant](#quant)
- [Logging and test mode](#logging-and-test-mode)
- [AWS credentials](#aws-credentials)
- [CI/CD secrets and variables](#cicd-secrets-and-variables)
- [Frontend configuration](#frontend-configuration)
- [Client/server values that must agree](#clientserver-values-that-must-agree)

---

## How configuration is loaded

- **The API** reads `os.environ` directly. It does **not** load `.env` itself —
  in production `systemd` supplies the environment. For local development,
  export the variables or use a `.env` loader in your shell/process manager.
- **Alembic** does load `.env` — `server/alembic/env.py` calls
  `load_dotenv()` on the repository root `.env` and then `server/.env`, because
  the deploy runs migrations over SSH without the service's environment.
- **Validation is at import time and fatal.** `server/config/settings.py` raises
  `RuntimeError` for a missing required value, a `JWT_SECRET` that is too short
  or is the published placeholder, and any integer setting that is non-numeric
  or ≤ 0 (`config/env.py::env_int`). There are no fallbacks.
- Booleans are read as case-insensitive `"true"`; anything else is false.
- **Hunter's browser worker is a separate process** with its own environment
  file and its own validation (`server/hunter_worker/config.py`); it never reads
  this file's `.env`. Its variables are under
  [Hunter](#the-browser-workers-environment).

---

## Required

The service refuses to start without all four.

| Variable | Example | Notes |
| :--- | :--- | :--- |
| `DATABASE_URL` | `postgresql+asyncpg://user:pass@host:5432/db` | A hosted console's `postgres://` or `postgresql://` URL is accepted as pasted: the app and Alembic rewrite it to the `+asyncpg` driver, and libpq's `sslmode=` to asyncpg's `ssl=` (`config/env.py::normalise_database_url`). Percent-encode special characters in the password. The `LISTEN/NOTIFY` fan-out reads the variable as written, with `+asyncpg` stripped |
| `AWS_REGION` | `us-east-1` | Region for both Bedrock clients |
| `DEFAULT_MODEL_ID` | `us.anthropic.claude-3-5-sonnet-20241022-v2:0` | Default chat model; always added to the allowlist |
| `JWT_SECRET` | `openssl rand -hex 32` | Signs **every** token: access, refresh, password reset, magic link, 2FA pre-auth — **and** the HMAC analytics session tokens |

`JWT_SECRET` is rejected if it is unset/blank, shorter than 32 characters,
equal to the placeholder that once shipped in this repository (any token signed
with that value must be treated as forgeable), contains `replace-me`,
`change-me` or `changeme`, or has fewer than 10 distinct characters.
`.env.example` leaves it **empty**, so a `.env` copied as-is refuses to start:
its old placeholder was 35 characters and passed every check. **Rotating it invalidates every
outstanding token, logs everyone out, and invalidates every live analytics
session token.** It also voids every account's 2FA recovery codes: they are stored
as an HMAC keyed on a value derived from `JWT_SECRET`
(`server/services/recovery_codes.py`), so no stored code matches afterwards.
TOTP keeps working; tell 2FA users to generate a new set (**Manage 2FA →
Regenerate recovery codes**), and treat the rotation as a deliberate, announced event rather
than a routine one.

**A hosted Postgres for local development (Supabase).** Use the **Session
pooler** connection string (Dashboard → Connect → Session pooler, port 5432).
The transaction pooler on port 6543 cannot keep asyncpg's prepared statements,
and the direct `db.<ref>.supabase.co` host is IPv6-only unless the project has
the IPv4 add-on. Three traps:

- The API never reads `.env` itself: start it with `--env-file .env`
  (`README.md`). Alembic does read `.env`, but a `DATABASE_URL` already
  exported in the shell wins over it, for both.
- Never point `TEST_DATABASE_URL` at it: the test harness drops and recreates
  every table.
- Supabase serves new `public` tables through its Data API. Run the lock-down
  in `docs/OPERATIONS.md` ("Use Supabase as a development database") after
  migrating.

---

## Networking and CORS

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `CORS_ORIGINS` | a localhost dev list | Comma-separated allowed browser origins. **Production must set it**: unset means development, which allows the localhost list below and the localhost regex, and logs a warning at startup. When set, exactly these origins apply and no localhost is added. `https://rjasti.com` and `https://www.rjasti.com` are **always** appended |
| `CORS_ORIGIN_REGEX` | the localhost regex only when `CORS_ORIGINS` is unset; otherwise none | An origin regex, `^https?://(localhost\|127\.0\.0\.1)(:[0-9]+)?$` by default in development. An explicitly set value wins either way, and setting it to an empty string disables the regex |
| `TRUSTED_PROXY_IPS` | `127.0.0.1,::1` | Comma-separated IPs/CIDRs whose `X-Forwarded-For` is honoured. Invalid entries are logged and skipped |

When `CORS_ORIGINS` is unset the default list is
`http://localhost:{1111,8080,8000,3000,5173,5500,8888,8889}` and the matching
`127.0.0.1` forms (except 3000 and 5173, which are `localhost` only).
`cors_policy()` in `server/config/settings.py` is the one place that decides
this.

`TRUSTED_PROXY_IPS` matters for two things: the `ip_address` stored on a session
row, and the key the rate limiter buckets by. With it empty, both use the direct
peer — which behind a reverse proxy means every request looks like one client,
so every budget below becomes one shared bucket for the whole site. It therefore
defaults to loopback, matching the documented topology of Apache proxying `/api`
to Uvicorn on the same host. Override it only when the proxy runs elsewhere.

The default is safe because the header is honoured **only** when the request
actually arrives from a trusted peer: an API reachable directly from the
internet still ignores `X-Forwarded-For` entirely, so a remote caller cannot
choose its own rate-limit bucket.

---

## Request limits

| Variable | Default | Purpose |
| :--- | ---: | :--- |
| `MAX_BODY_BYTES` | `1048576` | Request body ceiling; over it → **413** |
| `MAX_STREAMS_PER_SESSION` | `2` | Concurrent SSE connections one analytics session may hold; over it → **429** |
| `RATE_LIMIT_PER_MINUTE` | `1000` | General budget, **per client IP**, for everything that is not chat, auth, contact or admin logs; over it → **429** |

`RATE_LIMIT_PER_MINUTE` covers the analytics session, event and dashboard
routes. It was a hardcoded `60`, which the activity dashboard alone could
exhaust in a few refreshes: one load fires the session create or heartbeat, a
bulk event flush, three `/sessions/{id}/…` reads and the SSE stream, then a
flush and an end call on unload, with a 2-second flush timer and a 15-second
clock tick running throughout. These are cheap session-scoped database calls,
not inference, so the budget only has to stop a runaway client.

The three endpoints that need a tight bound keep their own and are **not**
affected by this number — `CHAT_RATE_LIMIT_PER_MINUTE` (60), the hardcoded 5/min
on the credential-guessing auth routes, and `CONTACT_RATE_LIMIT_PER_HOUR` (5).
`GET /admin/logs` likewise has a hardcoded 120/min of its own
(`ADMIN_LOGS_RATE_LIMIT_PER_MINUTE`), sized for a 3-second live tail.
Raising any of those trades away a cost or brute-force control, so they are
deliberately separate knobs.

`MAX_STREAMS_PER_SESSION` exists because a session token is free (`POST
/sessions` is unauthenticated by design) and an open stream holds a worker slot
for as long as it lasts. Two is enough for a real visitor with the dashboard
open in a second tab.

The general (60/min) and auth (5/min) rate budgets are **not** environment
configurable — they are the `RateLimitMiddleware` constructor default and a
hardcoded constant respectively.

---

## Chat and Bedrock

| Variable | Default | Purpose |
| :--- | ---: | :--- |
| `CHAT_MAX_CONCURRENCY` | `8` | Concurrent Bedrock streams across the process; over it → **429** |
| `CHAT_FREE_MESSAGE_LIMIT` | `6` | User-role messages an unauthenticated caller may send before **401** |
| `CHAT_RATE_LIMIT_PER_MINUTE` | `60` | Per-IP requests/min against `/chat`, `/chat/`, `/chat/stream`, `/chat/summarize` |
| `CHAT_STREAM_QUEUE_SIZE` | `128` | Bounded queue between the Bedrock reader thread and the SSE response |
| `BEDROCK_TIMEOUT_SECONDS` | `30` | Bedrock read timeout (connect timeout is a fixed 10 s) |
| `BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS` | `10` | How long the reader thread waits for queue room before concluding the client is gone |

There is no model allowlist. Every chat turn runs on `DEFAULT_MODEL_ID`, and a
`model_id` in the request body is ignored (ADR-023). An `ALLOWED_MODEL_IDS` left
in an old `.env` is read by nothing.

`CHAT_RATE_LIMIT_PER_MINUTE` paired with the size ceilings in
`server/schemas/chat.py` (60 messages, 8,000 chars each, 24,000 total) is what
bounds the worst case an anonymous IP can bill to the Bedrock account. Roughly
one message every five seconds — no real conversation exceeds it.

---

## Activity ingest pipeline

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `KAFKA_BOOTSTRAP_SERVERS` | *(empty)* | Broker list. Empty → the consumer falls back to the simulator/modelled mode |
| `KAFKA_TOPIC` | `session-activity` | Activity topic |
| `KAFKA_BATCH_SIZE` | `10` | Rows buffered before an eager flush |
| `KAFKA_BATCH_TIMEOUT` | `3.0` | Periodic flush interval, seconds — this is what writes any batch smaller than `KAFKA_BATCH_SIZE` |
| `KAFKA_LAG_SAMPLE_INTERVAL` | `5.0` | How often consumer lag is sampled. Diagnostic only; sampled on a timer because measuring per message cost more than consuming |
| `MAX_BUFFERED_EVENTS` | `10000` | Ceiling on events held in memory awaiting a write. At the cap the **oldest** are dropped and counted |
| `ENABLE_EVENT_SIMULATOR` | `false` | Generate mock events when no broker is configured. Only emits while there are active SSE listeners |
| `SIMULATE_KAFKA_METRICS` | `true` | Model the Kafka stage's figures from real throughput. `false` reports an honest `bypass` |
| `SIMULATED_KAFKA_PARTITIONS` | `3` | Partitions the modelled topic presents |
| `SIMULATED_KAFKA_GROUP` | `activity-dashboard` | Modelled consumer group name |

Browser events reach PostgreSQL through `POST /events/bulk` whether or not a
broker exists — Kafka is an optional additional source, never the only path.

`MAX_BUFFERED_EVENTS` guards the one failure mode guaranteed to take the API
down alongside the database: a failed flush returns its events to the buffer, so
without a cap a database outage grows it until the process runs out of memory.
Losing the tail of a backlog beats losing the service; the drops are counted and
surfaced by `/system/pipeline`.

---

## Server-sent events

| Variable | Default | Purpose |
| :--- | ---: | :--- |
| `SSE_QUEUE_MAXSIZE` | `100` | Per-listener frame backlog. At the cap the oldest frame is dropped |
| `SSE_REPLAY_BUFFER` | `200` | Per-session `Last-Event-ID` resume ring |
| `SSE_REPLAY_TTL` | `300` | Seconds a disconnected session's resume ring is kept |

`SSE_REPLAY_TTL` is comfortably longer than the 3 s client reconnect delay and
short enough to bound memory. Non-configurable companions live in
`event_controller`: keep-alive at 15 s, pipeline frames every 2 s,
`retry: 3000` advertised on connect.

---

## Multi-instance fan-out

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ENABLE_PG_FANOUT` | `false` | Relay SSE broadcasts between API instances over Postgres `LISTEN/NOTIFY` |
| `PG_FANOUT_CHANNEL` | `activity_events` | `NOTIFY` channel name |
| `HOSTNAME` | process id | Read to build `INSTANCE_ID`, which stops a process delivering its own notification twice |

Only needed with more than one API process serving the same clients. On a single
instance it is **pure overhead** — the in-memory registry already fans out.
Payloads above 7800 bytes stay local rather than killing the notification
(PostgreSQL caps `NOTIFY` payloads at 8000 bytes).

---

## Outbound email

Password-reset and magic-link delivery, the password-change security
notification, and contact-form messages.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `SMTP_HOST` | `127.0.0.1` | Relay host |
| `SMTP_PORT` | `25` | Relay port |
| `SMTP_USER` | *(unset)* | With `SMTP_PASSWORD`, enables STARTTLS + certificate validation |
| `SMTP_PASSWORD` | *(unset)* | See above |
| `EMAILS_FROM_EMAIL` | `inboxtorj@gmail.com` | `From` header |
| `CONTACT_EMAIL` | `inboxtorj@gmail.com` | Where `POST /contact` delivers |

Certificate validation is **on for anything that is not loopback**, whether or
not credentials are supplied. These messages carry live account-recovery
credentials, so a man-in-the-middle on the relay is an account takeover.

A send failure is logged and swallowed, never surfaced: the recovery endpoints
answer identically whether or not an address exists, and "your mail server is
down" through that channel would leak which addresses are real. Tokens are
logged only as a 12-character digest.

`send_contact_email` is the exception to that last paragraph, and deliberately
so: there is no address to enumerate on a form anyone may submit, and a visitor
told "sent" when nothing was is the failure the endpoint exists to prevent. It
returns a bool, the route turns `False` into **502**, and `form.js` treats that
one status as permission to retry against FormSubmit. It is also the only
sender whose body is written by a stranger, so it is the only one that escapes
its HTML part and builds `Reply-To` with `formataddr` rather than an f-string.

---

## Admin access

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ADMIN_EMAIL` | `inboxtorj@gmail.com` | The verified account that holds the admin role. Unset means the default; an explicitly empty value is the kill switch and disables the admin and every superuser's permissions |
| `OWNER_EMAIL` | *(legacy fallback)* | The pre-roles name, read only when `ADMIN_EMAIL` is not set at all; an explicitly empty value is also the kill switch |
| `IP_GEOLOCATION_ENABLED` | `true` | Whether the Visitors tab (`GET /admin/analytics/ip-activity`) may look up the page's unseen public addresses at GeoJS (`get.geojs.io`). Off → no GeoJS request is made; locations already stored in `ip_locations` are still shown, and unseen addresses show none. `tests/backend/conftest.py` sets it `false`, so no test reaches the network |

The configured admin can read aggregate analytics, the client-error report and
raw visitor IP activity; a superuser reads only what the admin granted it from
five permissions (ADR-037). Only the configured admin can list users or change
their permissions. A grant is stored on the user row and is ignored
while `ADMIN_EMAIL` resolves to an empty value; no database role migration is
required. The default is safe to ship because the match needs a *verified*
account: registering the address without access to its inbox resolves to
`user`. After a deploy with neither variable set, that address is the admin in
every environment, staging included.

---

## Admin logs

The admin page's Logs tab (`GET /admin/logs`, `docs/API.md` "Admin logs") reads
the Valkey list `logs:list` that Vector appends to (`deploy/vector/vector.yaml`,
`docs/OPERATIONS.md#deploy-the-vector-config-by-hand`). All four are read in
`server/config/settings.py`.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `LOGS_REDIS_URL` | `REDIS_URL`, else `redis://127.0.0.1:6379/0` | The Valkey/Redis store. `redis://` or `rediss://` (TLS, certificate verified). A password or `user:password` in the URL sends `AUTH`; a path `/n` selects database *n*. `AUTH` travels in clear over `redis://`, so a store anywhere but loopback (ElastiCache, say) should be `rediss://`. `off`, in any case, switches the Logs tab and the trimmer off: the route answers `status: "unconfigured"` instead of reporting an outage. Unset or empty falls back to `REDIS_URL`, then to the default |
| `LOGS_MAX_ENTRIES` | `50000` | Entries the `log-trimmer` lifespan task keeps (`LTRIM logs:list -N -1`, the newest *N*). Floor **1000**: a smaller value is raised to it |
| `LOGS_TRIM_INTERVAL_SECONDS` | `60` | Seconds between trims. Floor **10** |
| `LOGS_REDIS_TIMEOUT_SECONDS` | `2.0` | One deadline over connect, `AUTH` and every read of a request (fractions allowed). Must be a number greater than zero, or the API refuses to start |

Vector's redis sink can append but not trim, which is why retention lives in the
API. The trimmer assumes a single API instance, like the rate limiter
(ADR-012). A store failure never surfaces its URL, host or credentials: the
route returns one of four fixed `detail` strings, and the trimmer logs once per
outage and once on recovery.

---

## Contact form

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `CONTACT_EMAIL` | `inboxtorj@gmail.com` | Recipient for `POST /contact` |
| `CONTACT_RATE_LIMIT_PER_HOUR` | `5` | Submissions per hour per IP |

An **hourly** budget, unlike every other bucket in the limiter. A human sends
one message and a spam run sends thousands, so the long window is the one that
separates them; the general 60/min budget would have allowed 3,600 an hour.

---

## Hunter

Hunter (ADR-027) reads the variables below at import, and none is required for
the API to start. A feature whose key or provider is unset answers **503** with
a stable code until it is configured, and the rest of Hunter works without it.
The keys, the Google and Microsoft clients, SES inbound and the browser
worker's user, database role and environment file are provisioned by hand;
`docs/OPERATIONS.md` has the steps and the IAM policy, and
`docs/SECURITY.md#hunter` the threat model.

Automatic submission (ADR-028) is **dark** until two switches are turned on:
with `HUNTER_WORKER_ENABLED` and `HUNTER_PORTAL_AUTOMATION_ENABLED` both false,
no browser automation runs and approving an application ends in
`awaiting_submission`, with the user submitting. Variables the worker also reads
are marked *Also read by the worker*; set them to the same value in both
environments.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `HUNTER_STEP_UP_MAX_AGE_SECONDS` | `300` | How long a step-up grant (password, plus TOTP when enabled) stays usable. Each grant is spent by one action: a vault reveal, export or forget; saving a typed password (a vault import or rotation); switching a Workday account's bot access on; or, when the move needs one, enabling an automatic mode (`PUT /profile`, `POST /automation/confirm`, a search's mode override) or resuming paused automation; and saving your own Bedrock API key (`POST /hunter/ai-keys`, ADR-030) |
| `HUNTER_PORTAL_KMS_KEY_ID` | *(unset)* | KMS key (id, ARN or alias) that wraps job-portal passwords. Unset → the vault's sealing routes answer 503 `vault_not_configured` |
| `HUNTER_MAIL_KMS_KEY_ID` | *(unset)* | KMS key for mailbox refresh tokens, app passwords and verification codes. Unset → connecting a mailbox answers 503 `mail_vault_not_configured` |
| `HUNTER_ANSWERS_KMS_KEY_ID` | *(unset)* | KMS key for special-category answers and the sealed snapshot of the answers sent with an application. Unset → saving a special answer, or "I applied", answers 503 `answers_vault_not_configured` |
| `HUNTER_MODEL_KMS_KEY_ID` | *(unset)* | KMS key for users' own Bedrock API keys (the `model` purpose, ADR-030). Unset → personal keys are off: saving or testing one answers 503 `ai_keys_not_configured`, the Profile tab's AI model section says personal keys are not set up, and every Hunter AI call runs on the System key |
| `HUNTER_KMS_REGION` | *(unset)* | AWS region for KMS operations. Unset → `AWS_REGION`. A key given as a full ARN always uses the ARN's own region, whatever this says |
| `HUNTER_MODEL_ID` | `DEFAULT_MODEL_ID` | The **System key's** model: Hunter's AI features (resume parsing, tailoring, the mail fallback and the rest) on the instance role. Server-owned, like the chat model (ADR-023). A user's own active Bedrock API key overrides it for that user only, with the model id they named (ADR-030) |
| `HUNTER_RESUME_MODEL_ID` | *(unset)* | A fallback name for `HUNTER_MODEL_ID`, read only when `HUNTER_MODEL_ID` is unset. It does not select a separate model for any task |
| `HUNTER_AI_DAILY_CEILING_CENTS` | `500` | The ceiling, in whole cents, over every user's own daily AI budget. A profile asking for more → 422 `ai_budget_above_ceiling` |
| `HUNTER_AI_INPUT_MICRO_USD_PER_1K` | `3000` | What the budget ledger charges per 1,000 input tokens, in micro-dollars |
| `HUNTER_AI_OUTPUT_MICRO_USD_PER_1K` | `15000` | The same for output tokens. Both defaults price high, so the ledger over-counts rather than under-counts |
| `HUNTER_LINKS_PER_HOUR` | `60` | Links one user may submit an hour; over it → 429 |
| `HUNTER_REVEALS_PER_HOUR` | `10` | Vault reveals one user may make an hour; over it → 429 |
| `HUNTER_IMAP_ALLOWED_HOSTS` | the Gmail, Office 365, Yahoo, Fastmail, iCloud, Zoho and AOL IMAP hosts | Comma-separated. The only hosts an app password may be used against, on port 993 |
| `HUNTER_MAIL_AUTHSERV_IDS` | `gmail=mx.google.com,imap.gmail.com=mx.google.com,forward=amazonses.com` | Comma-separated `source=authserv-id` pairs, one per mail source: `gmail` (OAuth), `outlook` (Microsoft Graph), `forward` (SES inbound) or an IMAP host. For the DMARC-aligned DKIM check, Hunter believes only a message's topmost `Authentication-Results` header, and only when it carries exactly its source's id. A source with no entry fails closed, so its status-changing mail, job alerts and login codes are ignored; add an IMAP host only with the id its provider is known to write on every message. `outlook` is the one exception: Exchange Online often writes its verdict with no id, so for that source alone an id-less topmost header counts, while one that carries an id must carry the configured `outlook` value (the default has none, so such a header is refused) |
| `HUNTER_INBOUND_MAIL_DOMAIN` | *(unset)* | The domain forward-only aliases live on (SES inbound). Unset → forward-only answers 503 `forwarding_not_configured` |
| `HUNTER_INBOUND_SQS_QUEUE_URL` | *(unset)* | The SQS queue SES notifies for that domain. Unset → nothing is polled |
| `GOOGLE_OAUTH_CLIENT_ID` | *(unset)* | The Google Cloud OAuth client for Gmail. Unset, or without its secret → 503 `gmail_not_configured` |
| `GOOGLE_OAUTH_CLIENT_SECRET` | *(unset)* | **Secret.** That client's secret. Never logged |
| `HUNTER_GOOGLE_REDIRECT_URI` | `https://rjasti.com/api/hunter/mail/oauth/google/callback` | Must be registered on the OAuth client exactly as written. Its path also scopes the transaction cookie |
| `HUNTER_APP_URL` | `https://rjasti.com/hunter.html` | Where the OAuth callback sends the browser back to |
| `HUNTER_MAIL_SYNC_INTERVAL_SECONDS` | `300` | Period of the `hunter-mail-sync` loop: Gmail, Microsoft Graph and IMAP polling, and the SES queue |
| `HUNTER_RETENTION_INTERVAL_SECONDS` | `3600` | Period of the `hunter-retention` loop: excerpts, used or expired codes, and retired secrets |

Three loops start from the lifespan whatever the switches say -
`hunter-mail-sync`, `hunter-retention` and `hunter-discovery` - and two more
only when configured: `hunter-autopilot` with `HUNTER_WORKER_ENABLED`, and
`hunter-broker` with `HUNTER_BROKER_SOCKET`. All are skipped under `TESTING`,
which also swaps the KMS sealer for a throwaway local key so the suite needs no
AWS.

### Automation, discovery and export

Read by the API at import. Every integer here must be a whole number greater
than zero, or the API refuses to start. The two switches are on only when their
value is `true` (any case) - `1`, `yes` or `on` leaves them off in the API.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `HUNTER_WORKER_ENABLED` | `false` | Master switch for automatic submission. Off → the `hunter-autopilot` task is not started, `PUT /profile` and `POST /automation/confirm` refuse an automatic mode with 409 `phase_unavailable`, the profile offers only `copilot`, `review_each`, `review_documents` and `paused`, and approving an application ends in `awaiting_submission (adapter_not_available)`. On, a worker also needs the broker below |
| `HUNTER_PORTAL_AUTOMATION_ENABLED` | `false` | The operator's switch for portal automation (experimental) - Workday and Phase 3's iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud and MyGreenhouse alike - on top of `HUNTER_WORKER_ENABLED`. Off → every broker `portal_*` operation answers `not_available`, enabling any vendor in `PUT /portal-automation` answers 409 `portal_automation_disabled`, and a portal application keeps `awaiting_submission (adapter_not_available)`. On, each user still opts in separately per vendor, with a consent to that vendor's own text that lasts 30 days. *Also read by the worker*, which claims no portal job while its own copy is off. The two parse differently: the API accepts only `true`, the worker also `1`, `yes` and `on`, so `1` in the API's `.env` means off there and on in the worker's. Write `true` in both |
| `HUNTER_BROKER_SOCKET` | *(unset)* | Filesystem path of the Unix socket the API serves the secrets broker on. Unset → the `hunter-broker` task is not started, so no worker job gets past its first operation. The socket's directory is created `0750` and the socket `0660`, both in `HUNTER_BROKER_GROUP`. *Also read by the worker*, whose default when unset is `/run/hunter-broker/broker.sock` |
| `HUNTER_BROKER_GROUP` | `hunter-broker` | Group that owns the broker socket and its directory; the worker's unit lists it in `SupplementaryGroups`. A group that does not exist is logged and skipped, and an empty value makes no group change |
| `HUNTER_BROKER_WORKER_UID` | *(unset)* | Numeric uid of the worker's system user (`id -u hunter-worker`). The broker serves only a peer whose `SO_PEERCRED` uid is this one and closes every other connection. A positive integer is required whenever `HUNTER_BROKER_SOCKET` is set - root is never a valid peer, so unset counts as 0 - and the API refuses to start without it; a non-numeric or negative value is refused in any case |
| `HUNTER_LEASE_SECONDS` | `90` | Length of the lease the worker takes on an application or a Workday account, renewed every third of its length while the job runs. *Also read by the worker*, which takes it from its own environment and requires at least 30 (the click path needs 20 s left); the API validates its copy but does not use it |
| `HUNTER_MAX_ATTEMPTS` | `3` | Attempts an application gets (the count restarts at each approval). At this count a lease the API's reaper finds expired, or a retry the worker would make, hands the application back as `awaiting_submission (attempts_exhausted)`. *Also read by the worker* |
| `HUNTER_CONSENT_MAX_AGE_DAYS` | `30` | How long an automatic mode's consent lasts after the user gave it (unlocking the mode, or `POST /automation/confirm`). The last 5 days read `expiring`; after it lapses the effective mode is `review_each`, and an application the autopilot approved is handed back for review, by the API's sweep or by the worker at claim. *Also read by the worker*. The Workday opt-in's 30-day consent is fixed and has no setting |
| `HUNTER_AUTOPILOT_INTERVAL_SECONDS` | `30` | Period of the `hunter-autopilot` pass, which runs these 12 steps in order, each isolated so one failing does not stop the next: reap expired leases; time out Workday accounts whose verification mail never came; the anomaly sweep (a `submit_uncertain` pauses automation at once, a run of anomalies pauses it too); the pause sweep; the unreported-login sweep (a spent login attempt whose result stays unreported for 15 minutes fails closed: the account goes to `needs_attention`); the portal-attention sweep (applications waiting on such an account go back to the user as `awaiting_submission (portal_login_failed)`); the consent sweep; superseding older pending portal suggestions; background tailoring (one application per user per pass); auto-approval (at most 5 per user per pass, never a row that has a first click); promotion of Workday applications whose account became active (a row already clicked goes to `awaiting_submission (confirmation_missing)`); and applying portal status suggestions - only at confidence 1.00, only `interviewing`, `offer`, `rejected` or `withdrawn`, and only to a portal application that is still in the suggestion's `from_state` |
| `HUNTER_DISCOVERY_INTERVAL_SECONDS` | `300` | Period of the `hunter-discovery` loop. Each pass polls up to 25 due boards, at most 4 at once - the public Greenhouse, Lever or Ashby list API of a board an unpaused search of a staff user names, or (scope `known`/`all`) one its owner follows unmuted, with one conditional GET each; a Workday career site is searched instead, behind `HUNTER_WORKDAY_DISCOVERY_ENABLED`. A board nobody follows unmuted is not polled; a board is due again after its most frequent search's `poll_interval_minutes`. With `HUNTER_DIRECTORY_SWEEP_PER_HOUR` above 0 it also sweeps directory boards. After the polls the same pass runs the paid keyword search (when a key and a cap are set), then the employer match (when on) and then the enrichment sweep. The loop has no switch of its own |
| `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` | `50` | New postings that board polls, the keyword search and job-alert mail together may create for one user per local day; past it nothing more is created that day |
| `HUNTER_EMPLOYER_MATCH_ENABLED` | `false` | The employer match (ADR-034). On, each discovery pass, after the board polls, looks LinkedIn and Indeed postings up on the employer's own Greenhouse, Lever or Ashby board (or the Workday or other portal posting its apply link names; a Workday tenant is never guessed), moves an application not yet tailored onto that posting and queues it, and marks an already-tailored one `late` for "Switch to employer site". Off, no posting is read for matching and no request is made; `GET /hunter/discovery/status` reports `employer_match.enabled: false` |
| `HUNTER_EMPLOYER_MATCH_PER_PASS` | `10` | LinkedIn/Indeed postings the employer match checks per discovery pass, oldest first. A `no_match` is checked again after 24 hours, at most 3 times; a `no_board` after `HUNTER_COMPANY_LOOKUP_TTL_DAYS` |
| `HUNTER_RESOLVER_PROBES_PER_HOUR` | `60` | Requests the company-to-board resolver may make in any hour across all users, summed from `hunter.company_lookups.probes`. Over it a lookup is deferred to a later pass with no request. A 429 from any vendor ends resolving for the pass |
| `HUNTER_COMPANY_LOOKUP_TTL_DAYS` | `30` | How long the resolver's answer for a company (`found` or `none`) is reused from `hunter.company_lookups` before it is probed again. An `error` answer is retried after an hour |
| `HUNTER_WORKDAY_DISCOVERY_ENABLED` | `false` | Workday career-site search (ADR-034, Phase B). On, a followed Workday board is leased and searched with `fetch.guarded_post_json` (`POST /wday/cxs/{tenant}/{site}/jobs`, the only POST Hunter makes), and the employer match may search a followed Workday board by the LinkedIn job's title (one page). Off, no Workday board is leased or searched and the employer match lists none; Workday boards are still harvested and can still be followed |
| `HUNTER_WORKDAY_MAX_PAGES` | `5` | Search POSTs (pages of 20 results) one Workday poll may send in total, at most 10. The poll's distinct search texts (a search's roles, space-joined, at most 100 characters) share them first page first, and which text goes first rotates hourly, so every search is reached when there are more texts than pages |
| `HUNTER_WORKDAY_JD_PER_POLL` | `10` | Job-description GETs one Workday poll may make, at most 50, shared between new matches and re-reading postings the results no longer show. Absence from the results never closes a posting; only a 404 on its own GET does |
| `HUNTER_DIRECTORY_SWEEP_PER_HOUR` | `0` | Directory boards (ADR-034, Phase C: boards only the operator's `board_directory` import knows) the discovery loop may poll per hour; 0 turns the sweep off, and the value is clamped to 0..600 (a non-integer refuses to start). Above 0, and only while at least one `scope='all'` search exists, each pass also leases `ceil(per_hour * HUNTER_DISCOVERY_INTERVAL_SECONDS / 3600)` directory boards nobody follows unmuted and not polled in the last 24 hours (Workday ones only with `HUNTER_WORKDAY_DISCOVERY_ENABLED`), never-polled first - 60 at the default interval is 5 a pass. Any value above 0 sweeps at least one board a pass, so below 12 at the default interval it is in effect 12 an hour. A board the sweep finds a job on for a user becomes one they follow (`directory_match`, until they follow 500); one nobody wants, or whose poll raised, waits 24 hours |
| `HUNTER_JOB_SEARCH_API_KEY` | *(empty)* | The RapidAPI key for JSearch, the paid keyword search (ADR-034, Phase D). Read as a pydantic `SecretStr`; sent only as the `X-RapidAPI-Key` header to `jsearch.p.rapidapi.com/search`, and never logged or returned (the discovery status shows only whether the search is on). Empty leaves the search off whatever the cap says. API only: it is on the worker's forbidden list, so setting it in the worker's environment makes the worker exit 78 |
| `HUNTER_JOB_SEARCH_CALLS_PER_DAY` | `0` | JSearch calls the API may make per UTC day across all users, counted in `hunter.search_api_usage`; 0 turns the search off, and the value is clamped to 0..1000 (a non-integer refuses to start). With the key set and this above 0, each discovery pass searches every unpaused staff search with `use_search_api` on and at least one role that was not searched yet in its owner's local day, oldest first, until the cap is reached. A call is counted before it is sent, so a failed one counts too. Each call is billed by RapidAPI |
| `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` | `3` | Employer portal accounts Autonomous mode may create for one user in any rolling 24 hours (not a calendar or local day), behind the per-vendor "Let Autonomous mode create employer accounts" opt-in. Counted from the `hunter.vault.account_created` audit rows for `bot_created` accounts, a revived forgotten account included. Over it the approval is skipped and the job stays `ready_for_review` |
| `HUNTER_ENRICH_PER_HOUR` | `30` | LinkedIn guest-page enrichment attempts allowed an hour across all users, counted from `enrich_attempted` events. Each application is tried once ever; the sweep runs inside the `hunter-discovery` pass, after the employer match, and stops at the first 999, 429 or 403 |
| `HUNTER_PORTAL_STATUS_INTERVAL_HOURS` | `12` | Fixed interval, with no jitter, between two Candidate Home status checks of one Workday account. *Also read by the worker*, which takes it from its own environment; the API validates its copy but does not use it |
| `HUNTER_EXPORTS_PER_HOUR` | `10` | Application exports (CSV or XLSX) one user may make an hour, counted from `audit_events`; over it → 429 `export_limit` |
| `HUNTER_PREP_SESSIONS_PER_DAY` | `10` | Interview-practice sessions one user may start per local day (`pace_timezone`); the next is 429 `prep_limit`. Counted from an audit row per start, so deleting a session frees no slot. Each question and feedback call still spends the AI budget |
| `HUNTER_BRIEFS_PER_DAY` | `10` | Company briefs one user may build per local day, counted like practice sessions; the next is 429 `brief_limit` |
| `HUNTER_TRANSLATIONS_PER_DAY` | `20` | Translation and LinkedIn-text requests together, per user per local day (a LinkedIn request writes two rows but counts once); the next is 429 `translation_limit`. Counted from the `hunter.language.requested` audit row each request writes, so deleting a translation does not free a slot |
| `HUNTER_RETARGET_PERIOD_DAYS` | `14` | The retargeting window, and how old the newest report may get: `GET /insights/retargeting` generates a new report for the last N days when there is none or the newest ended N days ago or more |
| `HUNTER_WIKIPEDIA_ENABLED` | `true` | Whether company briefs may read the company's Wikipedia REST summary (`en.wikipedia.org/api/rest_v1/page/summary/…`, through `fetch.py`'s guard) - Phase 3's one new egress. Only the exact string `true` (any case) is on, so an unset variable is on and anything else, `1` included, is off; off, briefs cite the job description and the user's notes only |

### Microsoft Graph mail

Outlook and Microsoft 365 mail, read through Graph with the delegated
`Mail.Read` scope (plus `openid email offline_access`). The Entra app is
registered by hand. Unset, or without its secret, connecting Outlook answers 503
`microsoft_not_configured`.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `MICROSOFT_OAUTH_CLIENT_ID` | *(unset)* | The Entra app's application (client) ID. A sign-in whose id_token is not addressed to it is refused |
| `MICROSOFT_OAUTH_CLIENT_SECRET` | *(unset)* | **Secret.** That app's client secret. Never logged |
| `HUNTER_MS_REDIRECT_URI` | `https://rjasti.com/api/hunter/mail/oauth/microsoft/callback` | Must be registered on the Entra app exactly as written. Its path also scopes the transaction cookie |
| `HUNTER_MS_AUTHORITY` | `common` | The path segment of the `login.microsoftonline.com` authorize and token URLs, with surrounding slashes stripped: `common`, `organizations`, `consumers`, a tenant ID or a domain. Whatever it is, the id_token's issuer must be its own tenant's |

### The browser worker's environment

`python -m server.hunter_worker` (`hunter-worker.service`, ADR-028) reads its own
`EnvironmentFile`, `/etc/hunter-worker/worker.env`, and never the API's `.env`.
`server/hunter_worker/config.py` is the whole list. The worker does not import
`server.config.settings`, so `AWS_REGION`, `DEFAULT_MODEL_ID` and `JWT_SECRET` are
neither required nor allowed.

- **`DATABASE_URL` is required and is the `hunter_worker` role's**, not the API's;
  it is normalised the way the API's is (see [Required](#required)). The role is
  created by hand and holds column-level grants only (`docs/DATABASE.md`).
- **It refuses to start, with exit code 78, while any of these is set and
  non-empty:** `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`,
  `AWS_SECURITY_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK` (a Bedrock API key; the API never sets it), `AWS_PROFILE`, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`,
  `AWS_CONTAINER_CREDENTIALS_FULL_URI`, `AWS_CONTAINER_AUTHORIZATION_TOKEN`,
  `AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE`, `AWS_WEB_IDENTITY_TOKEN_FILE`,
  `AWS_ROLE_ARN`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`, `JWT_SECRET`,
  `HUNTER_JOB_SEARCH_API_KEY`, or any `HUNTER_*KMS_KEY_ID` (a bare `HUNTER_KMS_KEY_ID` matches too).
  It names them, never their values, and checks before importing anything that
  touches the database. An invalid worker value below exits 78 too. The unit sets
  `RestartPreventExitStatus=78`, so systemd does not restart it.
- **Integers** are whole numbers of at least 1 (`HUNTER_LEASE_SECONDS`, at least
  30). Unset or blank means the default; anything else non-numeric or too small
  is fatal. The variables marked *Also read by the worker* above belong in this
  file too, with the same values.
- **Chromium does not inherit this environment.** Playwright's default hands the
  browser the whole process environment, which here holds `DATABASE_URL`; the
  worker passes it only `PATH`, `HOME`, `XDG_CACHE_HOME`, `XDG_CONFIG_HOME`,
  `XDG_RUNTIME_DIR`, `LANG`, `LC_ALL`, `TZ`, `TMPDIR`, `PLAYWRIGHT_BROWSERS_PATH`,
  `FONTCONFIG_PATH` and `FONTCONFIG_FILE`.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `HUNTER_WORKER_ID` | `hunter-worker@<hostname>` | The name the worker takes leases under and reports to the broker, cut to 64 characters |
| `HUNTER_WORKER_POLL_SECONDS` | `15` | Seconds between claim attempts when there is nothing to run |
| `HUNTER_CODE_WAIT_SECONDS` | `240` | How long a job polls the broker for a mailed verification code before giving up. Added to the adapter's own job budget, 240 s for the form vendors and 600 s for Workday |
| `HUNTER_BROWSER_EXECUTABLE` | *(unset)* | Path of the Chromium binary Playwright launches. Unset → Playwright's own browser, installed with `python -m playwright install chromium` and never by pip. Chromium always runs with its sandbox on; the worker has no setting that turns it off |
| `HUNTER_PORTAL_CONSENT_SHA256` | *(empty)* | Comma-separated SHA-256 hex digests of the Workday consent or terms texts an operator has read and approved the worker to tick for the user. The hash is of the normalised text (NFKC, case-folded, punctuation, symbols and whitespace folded away; `portal_consent.consent_sha256` computes it). The shipped list is empty, so with this unset the worker ticks none and a tenant's create-account form ends `consent_text_unrecognised`. A malformed entry exits 78 |
| `HUNTER_SHUTDOWN_GRACE_SECONDS` | `60` | After SIGTERM, how long a job that has already journaled its click may take to record its result; a larger value is lowered to 60. The completion retry is also held to a 100 s stop budget, so the whole stop fits the unit's `TimeoutStopSec` of 120. A clicked job that has not recorded its result by then is settled by the worker itself as `submit_uncertain (confirmation_missing)`, so the reaper never settles it later with an auto-pause the user did not earn |

`HUNTER_REQUIRE_BROWSER` is read by the backend tests only: set, a missing or
unlaunchable Chromium fails the browser tests instead of skipping them. CI sets
it.

---

## Quant

Quant ([ADR-035](ADR.md)) is the admin's (research access is grantable to a superuser, ADR-037) and ships dark. The API reads two flags
at import, both default off; neither is required to start.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `QUANT_ENABLED` | `false` | The admin research API and page. While off, **every** `/api/quant` route answers 404 `not_found` - the router's first dependency, checked before auth - and `/quant.html` shows "Quant is not available". Read per request (`services/quant/common.quant_enabled()`), so a test or reload sees the current value. Also read once at start-up: only while it is on does `lifespan` start the `quant-alert-watcher` task, which emails the owner (`ADMIN_EMAIL`, over the SMTP settings above) the worker's alerts - so a flip needs a restart for the emails to follow. The worker never reads it |
| `QUANT_PAPER_TRADING_ENABLED` | `false` | Paper-trading activation, separate from the above. While off, `POST /quant/deployments/{id}/activate` refuses with 409 `paper_trading_disabled` (a readiness code, listed in `readiness.activate`, so the page disables Activate); shadow deployments, backtests and everything else still work. The worker reads its own copy from its environment file, never this module: arming paper trading takes both, this one to let `/activate` put a deployment in the paper book and the worker's to build the broker client at all (CB12). The API also publishes its half to the worker: at start-up and every 60 s (dark or not) the `quant-arming` lifespan task writes `quant.controls.api_paper_armed = QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED` and a fresh `api_armed_at`, and the worker sends no order while that column is false or `api_armed_at` is more than five minutes from its clock - so turning either flag off and restarting the API disarms paper trading, the worker stopping at its next order, and stopping the API disarms it within five minutes. The column is false until the API has written it once |

Only `true` (any case, surrounding whitespace ignored) is on; `1`, `yes`, `on` and anything else are off. The API and the Quant worker read every such flag through one parser, `server.config.env.flag_value`, so the same value means the same thing in both files.

### The Quant worker's environment

`python -m server.quant_worker` (`quant-worker.service`) reads its own
`EnvironmentFile`, `/etc/quant-worker/worker.env` (root-owned, `0600`), and
never the API's `.env`. `server/quant_worker/config.py`'s `READS` is the whole
list. The worker never imports `server.config.settings`, so `AWS_REGION`,
`DEFAULT_MODEL_ID` and `JWT_SECRET` are neither required nor allowed.

- **It refuses to start, with exit code 78, while any of these is set and
  non-empty** (`server/quant_worker/guard.py`): Hunter's list above
  (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`,
  `AWS_SECURITY_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`, `AWS_PROFILE`,
  `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`,
  `AWS_CONTAINER_AUTHORIZATION_TOKEN`, `AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE`,
  `AWS_WEB_IDENTITY_TOKEN_FILE`, `AWS_ROLE_ARN`, `AWS_SHARED_CREDENTIALS_FILE`,
  `AWS_CONFIG_FILE`, `JWT_SECRET`, `HUNTER_JOB_SEARCH_API_KEY`, any
  `HUNTER_*KMS_KEY_ID`) plus `SMTP_PASSWORD` - the worker sends no mail; alerts
  are rows the API's watcher emails - and the API's OAuth client secrets,
  `GOOGLE_OAUTH_CLIENT_SECRET` and `MICROSOFT_OAUTH_CLIENT_SECRET`. It names them, never their values, and
  checks before importing anything that touches the database, for every
  subcommand.
- **Any invalid value below exits 78 too**, naming the variable and never its
  value; so does a `QUANT_DATABASE_URL` that is not PostgreSQL (the
  single-worker lock is an advisory lock), and a database user that is not
  `quant_worker` or is a member of another role, holds `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB` or `REPLICATION`, or holds `CREATE` on the database or on schema `quant` or `public`. The unit sets
  `RestartPreventExitStatus=78`.
- **`DATABASE_URL` is overwritten, not read.** `server/db/database.py` builds an
  engine from `DATABASE_URL` at import and every model imports it, so before any
  model is imported the worker sets `DATABASE_URL` to its own
  `QUANT_DATABASE_URL` (`config.bind_orm_database_url`), whatever the
  environment held. A full-privilege URL left there can never reach the ORM. The
  worker queries through an engine of its own (pool of 3, pre-ping).
- The database URL, the vendor key and the broker keys are `repr=False`.
  `jobs.error` holds only the exception type and a fixed sentence (a failed
  ingest's names its snapshot, session and blocking issue codes); the full
  error goes to the worker log with every configured secret and any
  `api_key=`-style query credential redacted.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `QUANT_DATABASE_URL` | *(required)* | The `quant_worker` role's URL, normalised as the API's is ([Required](#required)). Must be PostgreSQL |
| `QUANT_DATA_DIR` | `/var/lib/quant` | The Parquet lake (`lake/`: content-addressed parts, one manifest per snapshot, `CURRENT`), in-flight downloads (`downloads/`) and research jobs' scratch arrays (`research/scratch/`, unlinked as soon as they are made). Must be writable by the worker and on a disk, never `tmpfs` (scratch pages are page cache the kernel writes back under pressure); the unit's `StateDirectory` is this path |
| `QUANT_WORKER_ID` | `quant-worker@<hostname>` | The heartbeat row's key and `jobs.claimed_by`, cut to 128 characters |
| `QUANT_WORKER_POLL_SECONDS` | `15` | Seconds between claim attempts when nothing is queued; an integer ≥ 1 |
| `QUANT_HEARTBEAT_SECONDS` | `15` | Seconds between heartbeat upserts; an integer ≥ 5. The beat runs in its own thread, with its own event loop and engine, so it keeps beating while a job runs |
| `QUANT_JOB_MEMORY_MB` | `1536` | The anonymous-memory cap, in MB, of each heavy job's child process (`backtest`, `sensitivity_grid`, `ingest`, `trading_cycle`), sampled from the child's RSS; an integer ≥ 64. Past it the worker kills the child and fails the job `MemoryCapExceeded`, and keeps claiming |
| `QUANT_LIGHT_JOB_MEMORY_MB` | `256` | The same cap for the light kind (`monitoring`); an integer ≥ 64 |
| `QUANT_MAX_HEAVY_JOBS` | `1` | Heavy jobs run at once; one light job may run beside them. Keep this many heavy caps, one light cap and about 200 MB for the worker under the unit's `MemoryMax`, and raise `MemoryMax` first |
| `QUANT_INGEST_AT` | `20:00` | `HH:MM`, 24-hour, `America/New_York`: on a weekday after this time the scheduler queues that day's ingest. The default is after SEP/SFP (about 17:30) and DAILY (about 19:00) publish, and is the hour from which validation expects the day's session (`VENDOR_READY_TIME`) |
| `NASDAQ_DATA_LINK_API_KEY` | *(unset)* | Sharadar via Nasdaq Data Link, sent only to `data.nasdaq.com` as the `api_key` query parameter. Unset, the worker still starts, but `ingest --backfill` / `--daily` exit 78 without fetching or writing a snapshot (an `ingest` job fails); `--tbill` needs no key |
| `QUANT_ALPACA_KEY_ID`, `QUANT_ALPACA_SECRET_KEY` | *(unset)* | Alpaca **paper** keys, sent only to `paper-api.alpaca.markets` in the `APCA-API-KEY-ID` / `APCA-API-SECRET-KEY` headers. With either unset, `broker/factory.make_broker` returns nothing: paper deployments are skipped with one P2 (`worker:paper_disabled`) and shadow deployments run as before. Both set are also enough, with `QUANT_PAPER_TRADING_ENABLED` off, for the read-only `broker_check` job (`broker/factory.make_assets_client`, `asset` lookups only); with either unset that job is refused |
| `QUANT_PAPER_TRADING_ENABLED` | `false` | The worker's own copy of the paper flag, parsed as the API's (only `true` is on; `1`, `yes` and `on` are off). Off, the Alpaca client is never constructed, a `cycle --dry-run` included; on, with both keys set **and** the API's `controls.api_paper_armed` true with an `api_armed_at` within five minutes of the worker's clock (the lease), a cycle with a deployment in the paper book builds it. A disarmed API skips the paper deployments with one P2 (`worker:paper_disarmed_by_api`) and stops a batch it interrupts (`paper_disarmed`). Cancelling open buys under the kill switch needs only this flag and the keys |
| `QUANT_MAX_ORDER_NOTIONAL`, `QUANT_MAX_DAILY_NOTIONAL`, `QUANT_MAX_GROSS` | *(unset)* | The env ceilings, the last of the three dollar layers (deployment → global → env; the tightest binds): dollars per order, dollars per session across its cycles, and gross exposure as a fraction of account equity. Unset means no ceiling at this layer; otherwise a positive finite number. A breach refuses the increase, never trims a risk-reducing order |

---

## Logging and test mode

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `LOG_LEVEL` | `INFO` | `DEBUG` / `INFO` / `WARNING` / `ERROR` / `CRITICAL`. Applied by `setup_logging()`, called from `main.py`. `DEBUG` adds a line per ingested event (`broadcasting_event`, `kafka_message_received`, `simulated_event_generated`); at `INFO` the pipeline counters in `GET /system/pipeline` carry those figures |
| `TESTING` | *(unset)* | `true` disables rate limiting, stops the three background pipeline tasks and Hunter's loops (mail sync, retention, discovery, and the autopilot and broker when enabled) from starting, and lets Hunter seal with a local test key instead of KMS |
| `TEST_DATABASE_URL` | `sqlite+aiosqlite:///:memory:?cache=shared` | Read by `tests/backend/conftest.py` only |

**Never set `TESTING=true` in production.** It disables the rate limiter
entirely.

Logs are structlog → JSON, so every line carries `request_id`, `event`,
`timestamp` and `level` and is aggregator-ready.

---

## AWS credentials

Not read directly by application code — boto3 resolves them through its standard
chain (environment variables, shared credentials file, or the EC2 instance
profile, which is what production uses).

Required permissions:

| Action | Used by |
| :--- | :--- |
| `bedrock:InvokeModelWithResponseStream` | Anthropic models on `/chat/stream` |
| `bedrock:InvokeModel` / Converse stream | Non-Anthropic models on `/chat/stream` |
| `bedrock:InvokeModel` (Converse) | Hunter's AI features on the System key, on `HUNTER_MODEL_ID`. A call on a user's own Bedrock API key (ADR-030) is authorised by that key in the user's AWS account, never by the instance role |
| `kms:GenerateDataKey`, `kms:Decrypt` | Hunter's vault, mailbox secrets and sealed answers - and users' own Bedrock API keys - on the four Hunter keys only, conditioned on the encryption context (`docs/OPERATIONS.md`) |
| `sqs:ReceiveMessage`, `sqs:DeleteMessage`; `s3:GetObject`, `s3:DeleteObject` | Hunter's forward-only inbound mail, on its queue and bucket only |

These are the API's. Hunter's browser worker holds no AWS credential: it refuses
to start if one reaches its environment, and its unit denies it the instance
metadata service (ADR-028). It asks the API's broker for the one secret a job
needs.

---

## CI/CD secrets and variables

Consumed by `.github/workflows/deploy.yml`.

### Secrets

| Name | Purpose |
| :--- | :--- |
| `EC2_HOST` | Deployment target hostname |
| `EC2_USERNAME` | SSH user; also derives `REMOTE_APP_DIR` (`/home/<user>/fastapi`) |
| `EC2_SSH_KEY` | Private key |
| `EC2_HOST_KEY` | **Optional but recommended.** Pinned host key. Without it the workflow falls back to `ssh-keyscan` — trust-on-first-use on every run — and emits a warning. Capture it with `ssh-keyscan -H <host>` |

### Repository variables

| Name | Default | Purpose |
| :--- | :--- | :--- |
| `HEALTH_CHECK_URL` | `https://rjasti.com/api/health` | Probed after restart; the site URL for the smoke test is derived from it |

### On the deployment host

The API's own environment (including `JWT_SECRET`) is supplied by `systemd`, not
by the workflow. The deploy's rsync explicitly **excludes `.env*`**, so host
configuration is never overwritten by a deploy. A virtualenv is expected at
`$REMOTE_APP_DIR/.venv` with `pip` and `alembic` on hand.

---

## Frontend configuration

There is no build-time configuration and no `window.APP_CONFIG`. Two values are
resolved at runtime:

| Value | Source |
| :--- | :--- |
| API base | `getApiBaseUrl()` in `frontend/js/analytics.js`, from `window.location.hostname` |
| Contact address | `CONTACT_EMAIL` in `frontend/js/config.js` |

| Hostname | API base |
| :--- | :--- |
| `localhost`, `127.0.0.1`, `[::1]` | `http://localhost:8000`, falling back to production if `/health` fails |
| contains `staging` | `https://staging-api.rjasti.com/api` |
| origin contains `www.` | `https://www.rjasti.com/api` |
| anything else | `https://rjasti.com/api` |

`CONTACT_EMAIL` is **also hardcoded** in `index.html` — in the mailto links, the
JSON-LD structured data, the connect menu and the FormSubmit `action`. Changing
it means changing both.

Adding a new API origin also requires adding it to the `connect-src` directive
of the CSP in `index.html`, and in each standalone page that calls the API
(`admin.html` and `hunter.html` among them).

---

## Client/server values that must agree

| Client | Server | Consequence of drift |
| :--- | :--- | :--- |
| `FREE_MESSAGE_LIMIT = 6` (`chat.js`) | `CHAT_FREE_MESSAGE_LIMIT` | The UI either asks for a login too early, or lets the user type a message the API will reject with 401 |
| `SUMMARIZE_TOKEN_THRESHOLD = 6000` (`chat.js`) | `MAX_TOTAL_CONTENT_CHARS = 24000` | If the client threshold rises above the server cap, long conversations start failing with 422 |
| `SESSION_FETCH_LIMIT = 500` (`activity.js`) | `limit` ≤ 500 on the events list | A larger client value yields 422 |
| Event type strings emitted by the frontend | `EVENT_TYPES` in `schemas/event.py` | The event is counted in `rejected[]` and lost; the rest of the batch survives |
| API origins in `getApiBaseUrl()` | `CORS_ORIGINS` + the always-appended production domains | The browser blocks the request |
| API origins in `getApiBaseUrl()` | `connect-src` in the `index.html` CSP | The browser blocks the request before it is sent |
| The worker's `HUNTER_BROKER_SOCKET` | The API's `HUNTER_BROKER_SOCKET` | The worker cannot reach the broker, so no job gets past its first operation |
| The worker's real uid | `HUNTER_BROKER_WORKER_UID` | The broker closes every connection from the worker without a reply |
| The worker's `HUNTER_MAX_ATTEMPTS`, `HUNTER_CONSENT_MAX_AGE_DAYS` and `HUNTER_PORTAL_AUTOMATION_ENABLED` | The API's | The worker's retry and claim disagree with the API's reaper and sweep, or it claims no portal job the API scheduled |
