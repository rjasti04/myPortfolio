import os
from typing import Optional

import structlog
from pydantic import SecretStr
from server.config.env import env_int as _env_int, flag_value as _flag_value, required_env as _required_env
from server.utils.ip_utils import parse_proxy_networks

logger = structlog.get_logger(__name__)

# The value that used to be `security.py`'s fallback. It is public in the repo
# history, so any token signed with it must be treated as forgeable.
_LEGACY_JWT_SECRET = "supersecret_default_key_change_in_production"
JWT_SECRET_MIN_LENGTH = 32
# `openssl rand -hex 32` draws from 16 symbols over 64 characters, so a real key
# has about that many distinct characters. Ten is far below that and far above
# a repeated one ("aaaa...") or a keyboard run.
JWT_SECRET_MIN_DISTINCT = 10
# Placeholder shapes. `.env.example` shipped `replace-me-with-openssl-rand-hex-32`,
# which is 35 characters and passed the length check, so a `.env` copied as-is
# started cleanly with a signing key anyone reading the repository could use.
# Narrower than "contains change": a passphrase may say that legitimately.
_PLACEHOLDER_MARKERS = ("replace-me", "change-me", "changeme")


def _required_secret(name: str) -> str:
    """A required env var that must not be the published placeholder.

    There is deliberately no default: an unset signing key previously fell back
    to a constant checked into a public repository, which let anyone mint a
    valid token for any user id. Failing at import is the only safe behaviour.
    """
    value = _required_env(name)
    if value == _LEGACY_JWT_SECRET:
        raise RuntimeError(
            f"{name} is set to the placeholder value that shipped in the repository. "
            "Generate a fresh one with `openssl rand -hex 32`."
        )
    if any(marker in value.lower() for marker in _PLACEHOLDER_MARKERS):
        raise RuntimeError(
            f"{name} is still a placeholder. Generate one with `openssl rand -hex 32`."
        )
    if len(value) < JWT_SECRET_MIN_LENGTH:
        raise RuntimeError(
            f"{name} must be at least {JWT_SECRET_MIN_LENGTH} characters. "
            "Generate one with `openssl rand -hex 32`."
        )
    if len(set(value)) < JWT_SECRET_MIN_DISTINCT:
        raise RuntimeError(
            f"{name} has too few distinct characters to be a random key. "
            "Generate one with `openssl rand -hex 32`."
        )
    return value


DATABASE_URL = _required_env("DATABASE_URL")
AWS_REGION = _required_env("AWS_REGION")
DEFAULT_MODEL_ID = _required_env("DEFAULT_MODEL_ID")
JWT_SECRET = _required_secret("JWT_SECRET")

_DEV_ORIGINS = (
    "http://localhost:1111",
    "http://127.0.0.1:1111",
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://localhost:3000",
    "http://localhost:5173",
    "http://localhost:5500",
    "http://127.0.0.1:5500",
    # scripts/serve.py and the predictors' local servers
    "http://localhost:8888",
    "http://127.0.0.1:8888",
    "http://localhost:8889",
    "http://127.0.0.1:8889",
)
_DEV_ORIGIN_REGEX = r"^https?://(localhost|127\.0\.0\.1)(:[0-9]+)?$"
_PRODUCTION_ORIGINS = ("https://rjasti.com", "https://www.rjasti.com")


def cors_policy(raw_origins: Optional[str], raw_regex: Optional[str]) -> tuple[list[str], str]:
    """(allowed origins, origin regex) from the two env values (R46).

    Localhost is a development default only: with `CORS_ORIGINS` unset the dev
    list and the localhost regex apply; with it set, exactly those origins and
    no regex. The production domains are always appended. An explicitly set
    `CORS_ORIGIN_REGEX` wins either way, and an empty one disables the regex.
    """
    configured = [o.strip() for o in (raw_origins or "").split(",") if o.strip()]
    if configured:
        candidates, regex = configured, ""
    else:
        candidates, regex = list(_DEV_ORIGINS), _DEV_ORIGIN_REGEX
    allowed: list[str] = []
    for origin in [*candidates, *_PRODUCTION_ORIGINS]:
        if origin not in allowed:
            allowed.append(origin)
    if raw_regex is not None:
        regex = raw_regex.strip()
    return allowed, regex


origins, CORS_ORIGIN_REGEX = cors_policy(os.getenv("CORS_ORIGINS"), os.getenv("CORS_ORIGIN_REGEX"))
if not (os.getenv("CORS_ORIGINS") or "").strip():
    logger.warning("CORS_ORIGINS unset: allowing localhost origins (development default); set it in production")

MAX_BODY_BYTES = _env_int("MAX_BODY_BYTES", 1_048_576)  # 1 MB
CHAT_MAX_CONCURRENCY = _env_int("CHAT_MAX_CONCURRENCY", 8)
CHAT_STREAM_QUEUE_SIZE = _env_int("CHAT_STREAM_QUEUE_SIZE", 128)  # bedrock_service stream queue
BEDROCK_TIMEOUT_SECONDS = _env_int("BEDROCK_TIMEOUT_SECONDS", 30)
BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS = _env_int("BEDROCK_QUEUE_PUT_TIMEOUT_SECONDS", 10)

# User messages an unauthenticated caller may send before being asked to log
# in. chat.js enforces the same number client-side and already handles the 401,
# but nothing enforced it server-side, so calling the API directly bought
# unlimited Bedrock inference.
CHAT_FREE_MESSAGE_LIMIT = _env_int("CHAT_FREE_MESSAGE_LIMIT", 6)

# Requests per minute per client IP on everything that is not chat, auth or
# contact - the analytics session, event and dashboard routes. It was a
# hardcoded constructor default of 60, which the activity dashboard alone could
# exhaust: one load fires the session create or heartbeat, a bulk event flush,
# three `/sessions/{id}/…` reads and the SSE stream, then a flush and an end
# call on unload, and the page keeps a 2-second flush timer and a 15-second
# clock tick running on top of that. A few refreshes reached 60 and the whole
# API started answering 429.
#
# These are cheap authenticated or session-scoped database calls, not
# inference, so the budget only has to stop a runaway client. The three
# endpoints that actually need a tight bound keep their own, far stricter ones
# below and are unaffected by this number.
RATE_LIMIT_PER_MINUTE = _env_int("RATE_LIMIT_PER_MINUTE", 1000)

# Requests per minute per IP against the Bedrock-backed chat routes.
CHAT_RATE_LIMIT_PER_MINUTE = _env_int("CHAT_RATE_LIMIT_PER_MINUTE", 60)

# Where POST /contact delivers. The contact form used to post to formsubmit.co,
# the SPA's only third-party runtime egress; the address was already public in
# the markup, so it is not a secret and has a default.
CONTACT_EMAIL = os.getenv("CONTACT_EMAIL", "inboxtorj@gmail.com")

# Contact submissions per hour per IP. An hour, not a minute: a human sends one
# message and a spam run sends thousands, so the window that separates them is
# the long one. The general 60/min budget would have allowed 3,600 an hour.
CONTACT_RATE_LIMIT_PER_HOUR = _env_int("CONTACT_RATE_LIMIT_PER_HOUR", 5)

# Who holds the admin role. The match requires a verified address, so
# registering the address without inbox access gains nothing - and this one is
# already public as the CONTACT_EMAIL default above, so defaulting to it gives
# nothing away either (ADR-026).
#
# Resolution order - the first variable that is *set* wins, even when empty:
#   1. ADMIN_EMAIL
#   2. OWNER_EMAIL, the pre-roles name, honoured for existing deployments
#   3. DEFAULT_ADMIN_EMAIL
#
# An explicitly empty value is the kill switch: no admin, and superuser grants
# resolve to 'user' too, so nobody can reach the admin panel or its routes.
DEFAULT_ADMIN_EMAIL = "inboxtorj@gmail.com"


def _resolve_admin_email(env) -> str:
    for name in ("ADMIN_EMAIL", "OWNER_EMAIL"):
        value = env.get(name)
        if value is not None:
            return value.strip().lower()
    return DEFAULT_ADMIN_EMAIL


ADMIN_EMAIL: str = _resolve_admin_email(os.environ)

# Concurrent SSE connections one analytics session may hold open. A session
# token is free - POST /sessions is unauthenticated by design - and an open
# stream costs a worker slot for as long as it lasts, so without a cap a caller
# could hold every one of them. Two is enough for a real visitor with the
# dashboard open in a second tab.
MAX_STREAMS_PER_SESSION = _env_int("MAX_STREAMS_PER_SESSION", 2)

# Whose X-Forwarded-For is believed. This defaulted to empty, which meant
# `client_ip_from_request` fell back to the direct peer - and the documented
# production topology is Apache proxying `/api` to Uvicorn on the same host, so
# the direct peer is the loopback address for *every* visitor. Every rate
# limit was therefore one shared bucket for the whole site rather than one per
# client, and every `user_sessions.ip_address` recorded the proxy.
#
# Loopback is the safe default for that topology: X-Forwarded-For is honoured
# only when the request actually arrives from the local proxy, so an API
# exposed directly to the internet still ignores the header entirely and
# cannot be spoofed by a remote caller. Deployments with the proxy on another
# host must name it here.
TRUSTED_PROXY_NETWORKS = parse_proxy_networks(
    os.getenv("TRUSTED_PROXY_IPS", "127.0.0.1,::1")
)



# --- Hunter (ADR-027) ---------------------------------------------------------
# The job-application copilot for staff users. None of these is required: the
# API starts without every one of them, and each Hunter feature that needs one
# answers 503 until it is set. docs/CONFIGURATION.md describes each variable.


def _env_text(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _env_list(name: str, default: str) -> tuple[str, ...]:
    raw = os.getenv(name, default)
    return tuple(item.strip().lower() for item in raw.split(",") if item.strip())


def _env_pairs(name: str, default: str) -> dict[str, str]:
    """`key=value,key=value`, lower-cased; an entry without both halves is skipped."""
    pairs = {}
    for item in os.getenv(name, default).split(","):
        key, _, value = item.partition("=")
        if key.strip() and value.strip():
            pairs[key.strip().lower()] = value.strip().lower()
    return pairs


# How long a password-and-TOTP re-entry authorises one vault action.
HUNTER_STEP_UP_MAX_AGE_SECONDS = _env_int("HUNTER_STEP_UP_MAX_AGE_SECONDS", 300)

# One customer-managed KMS key per purpose, so a policy or an audit can tell a
# portal-password decrypt from a mailbox-token one. Unset: the vault, the mail
# connector and special-category answers answer 503 (TESTING uses a local
# sealer instead - services/hunter/vault_crypto.py).
HUNTER_PORTAL_KMS_KEY_ID = _env_text("HUNTER_PORTAL_KMS_KEY_ID")
HUNTER_MAIL_KMS_KEY_ID = _env_text("HUNTER_MAIL_KMS_KEY_ID")
HUNTER_ANSWERS_KMS_KEY_ID = _env_text("HUNTER_ANSWERS_KMS_KEY_ID")
# A user's own Bedrock API keys (ADR-030). Unset: personal keys answer 503
# `ai_keys_not_configured` and every Hunter AI call stays on the System key.
HUNTER_MODEL_KMS_KEY_ID = _env_text("HUNTER_MODEL_KMS_KEY_ID")
HUNTER_KMS_REGION = _env_text("HUNTER_KMS_REGION")

# The model Hunter's parsing, tailoring and mail fallback run on. Server-owned
# like the chat model (ADR-023); the client never names one.
HUNTER_MODEL_ID = _env_text("HUNTER_MODEL_ID") or _env_text("HUNTER_RESUME_MODEL_ID") or DEFAULT_MODEL_ID

# The ceiling above every user's own daily AI budget, in whole cents, and the
# prices the budget ledger estimates with, in micro-dollars per 1,000 tokens.
# The defaults price conservatively high, so the ledger overestimates spend.
HUNTER_AI_DAILY_CEILING_CENTS = _env_int("HUNTER_AI_DAILY_CEILING_CENTS", 500)
HUNTER_AI_INPUT_MICRO_USD_PER_1K = _env_int("HUNTER_AI_INPUT_MICRO_USD_PER_1K", 3000)
HUNTER_AI_OUTPUT_MICRO_USD_PER_1K = _env_int("HUNTER_AI_OUTPUT_MICRO_USD_PER_1K", 15000)

# Per-user limits, enforced in the services against the database rather than by
# the per-IP middleware - they bound a signed-in user, not an address.
HUNTER_LINKS_PER_HOUR = _env_int("HUNTER_LINKS_PER_HOUR", 60)
HUNTER_REVEALS_PER_HOUR = _env_int("HUNTER_REVEALS_PER_HOUR", 10)

# IMAP servers an app password may be used against. Allowlisted so the connect
# route cannot be pointed at an arbitrary host.
HUNTER_IMAP_ALLOWED_HOSTS = _env_list(
    "HUNTER_IMAP_ALLOWED_HOSTS",
    "imap.gmail.com,outlook.office365.com,imap.mail.yahoo.com,imap.fastmail.com,"
    "imap.mail.me.com,imap.zoho.com,imap.aol.com",
)
# Forward-only mail: the domain the per-user aliases live on (SES inbound), and
# the SQS queue SES notifies. Unset: the forward-only option is unavailable.
HUNTER_INBOUND_MAIL_DOMAIN = _env_text("HUNTER_INBOUND_MAIL_DOMAIN").lower()
HUNTER_INBOUND_SQS_QUEUE_URL = _env_text("HUNTER_INBOUND_SQS_QUEUE_URL")
# Whose Authentication-Results header is believed when deciding whether a
# message passed DMARC-aligned DKIM, per mail source: `source=authserv-id`
# pairs, the source being `gmail`, `forward` (SES inbound) or an IMAP host.
# Only the topmost header counts, and only with exactly the id its source's
# provider writes, so a header a sender added is never the one read. A source
# with no entry fails closed: its state-changing mail is ignored.
HUNTER_MAIL_AUTHSERV_IDS = _env_pairs(
    "HUNTER_MAIL_AUTHSERV_IDS",
    "gmail=mx.google.com,imap.gmail.com=mx.google.com,forward=amazonses.com",
)

# Gmail OAuth (read-only scope). The redirect URI must be registered on the
# Google Cloud OAuth client exactly as written here.
GOOGLE_OAUTH_CLIENT_ID = _env_text("GOOGLE_OAUTH_CLIENT_ID")
GOOGLE_OAUTH_CLIENT_SECRET = _env_text("GOOGLE_OAUTH_CLIENT_SECRET")
HUNTER_GOOGLE_REDIRECT_URI = _env_text(
    "HUNTER_GOOGLE_REDIRECT_URI", "https://rjasti.com/api/hunter/mail/oauth/google/callback"
)
# Where the OAuth callback sends the browser back to.
HUNTER_APP_URL = _env_text("HUNTER_APP_URL", "https://rjasti.com/hunter.html")

# Background loops started from the lifespan (skipped under TESTING).
HUNTER_MAIL_SYNC_INTERVAL_SECONDS = _env_int("HUNTER_MAIL_SYNC_INTERVAL_SECONDS", 300)
HUNTER_RETENTION_INTERVAL_SECONDS = _env_int("HUNTER_RETENTION_INTERVAL_SECONDS", 3600)


# --- Hunter Phase 2: auto-submission (spec Revision 3) --------------------------
# Delivered dark: with both switches off, approval ends in `awaiting_submission`
# exactly as in Phase 1 and no browser automation runs.


def _env_flag(name: str, default: bool = False) -> bool:
    return _flag_value(os.getenv(name, "true" if default else "false"))


def _env_uid(name: str) -> int:
    """A POSIX uid, or 0 for "unset". Root is never a valid peer, so 0 can mean
    nothing else."""
    raw = _env_text(name, "0") or "0"
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer uid") from exc
    if value < 0:
        raise RuntimeError(f"{name} must not be negative")
    return value


def _env_count(name: str, default: int) -> int:
    """An integer that may be 0 (`_env_int` refuses it); the caller clamps it."""
    raw = _env_text(name, str(default)) or str(default)
    try:
        return int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc


# The autopilot schedules approved applications for the browser worker only
# while this is on (R55); Workday additionally needs the second switch (R69).
HUNTER_WORKER_ENABLED = _env_flag("HUNTER_WORKER_ENABLED")
HUNTER_PORTAL_AUTOMATION_ENABLED = _env_flag("HUNTER_PORTAL_AUTOMATION_ENABLED")

# The secrets broker (R51): a Unix socket the API serves and the worker
# connects to. Empty: no broker task, so no worker job can get past its first
# operation. A connection is accepted only from HUNTER_BROKER_WORKER_UID
# (SO_PEERCRED), so the uid is required whenever the socket is set.
HUNTER_BROKER_SOCKET = _env_text("HUNTER_BROKER_SOCKET")
HUNTER_BROKER_GROUP = _env_text("HUNTER_BROKER_GROUP", "hunter-broker")
HUNTER_BROKER_WORKER_UID = _env_uid("HUNTER_BROKER_WORKER_UID")
if HUNTER_BROKER_SOCKET and HUNTER_BROKER_WORKER_UID <= 0:
    raise RuntimeError("HUNTER_BROKER_WORKER_UID must be the worker's positive uid when HUNTER_BROKER_SOCKET is set")

# Leases, retries and the loops' cadence (R57-R59, R62, R77).
HUNTER_LEASE_SECONDS = _env_int("HUNTER_LEASE_SECONDS", 90)
HUNTER_MAX_ATTEMPTS = _env_int("HUNTER_MAX_ATTEMPTS", 3)
HUNTER_AUTOPILOT_INTERVAL_SECONDS = _env_int("HUNTER_AUTOPILOT_INTERVAL_SECONDS", 30)
HUNTER_DISCOVERY_INTERVAL_SECONDS = _env_int("HUNTER_DISCOVERY_INTERVAL_SECONDS", 300)
HUNTER_DISCOVERY_MAX_NEW_PER_DAY = _env_int("HUNTER_DISCOVERY_MAX_NEW_PER_DAY", 50)
# The employer match (spec 2026-10-28, R4, R8): off by default. On, each
# discovery pass looks up to PER_PASS LinkedIn/Indeed postings up on the
# employer's own ATS; the company-name resolver spends at most
# PROBES_PER_HOUR vendor requests an hour and keeps an answer for TTL_DAYS.
HUNTER_EMPLOYER_MATCH_ENABLED = _env_flag("HUNTER_EMPLOYER_MATCH_ENABLED")
HUNTER_EMPLOYER_MATCH_PER_PASS = _env_int("HUNTER_EMPLOYER_MATCH_PER_PASS", 10)
HUNTER_RESOLVER_PROBES_PER_HOUR = _env_int("HUNTER_RESOLVER_PROBES_PER_HOUR", 60)
HUNTER_COMPANY_LOOKUP_TTL_DAYS = _env_int("HUNTER_COMPANY_LOOKUP_TTL_DAYS", 30)
# Workday career-site search (spec 2026-10-28, R28): off, no Workday board is
# searched and the employer match lists none. On, a poll reads at most
# MAX_PAGES pages of 20 (its search POSTs, shared by all its searches; at
# most 10) and fetches at most JD_PER_POLL job descriptions (at most 50).
HUNTER_WORKDAY_DISCOVERY_ENABLED = _env_flag("HUNTER_WORKDAY_DISCOVERY_ENABLED")
HUNTER_WORKDAY_MAX_PAGES = min(_env_int("HUNTER_WORKDAY_MAX_PAGES", 5), 10)
HUNTER_WORKDAY_JD_PER_POLL = min(_env_int("HUNTER_WORKDAY_JD_PER_POLL", 10), 50)
# The board directory sweep (spec 2026-10-28, R32): 0, the default, polls no
# directory board. Above 0, with a `scope='all'` search, each pass polls up to
# ceil(PER_HOUR x interval / 3600) of them; clamped to 0..600. `_env_int`
# refuses 0, so this reads through `_env_count`.
HUNTER_DIRECTORY_SWEEP_PER_HOUR = min(max(_env_count("HUNTER_DIRECTORY_SWEEP_PER_HOUR", 0), 0), 600)
# The paid keyword search, JSearch on RapidAPI (spec 2026-10-28, R33-R36): off
# unless the key is set and CALLS_PER_DAY is above 0. Then each search that
# opts in is searched at most once a local day, and at most CALLS_PER_DAY calls
# are made a UTC day across all users (clamped to 0..1000). The key is a
# SecretStr, sent only as a header to jsearch.p.rapidapi.com, never logged, and
# on the browser worker's forbidden environment (exit 78).
HUNTER_JOB_SEARCH_API_KEY = SecretStr(_env_text("HUNTER_JOB_SEARCH_API_KEY"))
HUNTER_JOB_SEARCH_CALLS_PER_DAY = min(max(_env_count("HUNTER_JOB_SEARCH_CALLS_PER_DAY", 0), 0), 1000)
# LinkedIn guest-page enrichment (spec 2026-10-28, R16): one attempt per
# posting ever, and at most this many attempts an hour.
HUNTER_ENRICH_PER_HOUR = _env_int("HUNTER_ENRICH_PER_HOUR", 30)
# Autonomous mode may create employer portal accounts itself behind a
# per-vendor opt-in (spec 2026-10-28, R18-R20): at most this many in any rolling
# 24 hours (not a calendar or local day, which the user's pace timezone could shift).
HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY = _env_int("HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY", 3)
HUNTER_PORTAL_STATUS_INTERVAL_HOURS = _env_int("HUNTER_PORTAL_STATUS_INTERVAL_HOURS", 12)
# How long an auto mode's consent lasts before the user must confirm it again (R61).
HUNTER_CONSENT_MAX_AGE_DAYS = _env_int("HUNTER_CONSENT_MAX_AGE_DAYS", 30)
HUNTER_EXPORTS_PER_HOUR = _env_int("HUNTER_EXPORTS_PER_HOUR", 10)

# --- Hunter Phase 3: reach (spec Revision 4) ----------------------------------------
# Per user per local day (R113, R115, R119-R121); translations and LinkedIn text
# share one allowance. Each call still goes through the AI budget.
HUNTER_PREP_SESSIONS_PER_DAY = _env_int("HUNTER_PREP_SESSIONS_PER_DAY", 10)
HUNTER_BRIEFS_PER_DAY = _env_int("HUNTER_BRIEFS_PER_DAY", 10)
HUNTER_TRANSLATIONS_PER_DAY = _env_int("HUNTER_TRANSLATIONS_PER_DAY", 20)
# How old the newest retargeting report may get before a new one is due (R108).
HUNTER_RETARGET_PERIOD_DAYS = _env_int("HUNTER_RETARGET_PERIOD_DAYS", 14)
# Company briefs may read the company's Wikipedia summary, the one new egress
# (R115). Off: briefs cite the job description and the user's notes only.
HUNTER_WIKIPEDIA_ENABLED = _env_flag("HUNTER_WIKIPEDIA_ENABLED", default=True)

# Quant (ADR-035): the admin research UI and API (`/quant/*` answers 404 while
# off), and, separately, paper-trading activation. Both default off; the worker
# reads its own copy of the paper flag from its env file, never this module.
QUANT_ENABLED = _env_flag("QUANT_ENABLED")
QUANT_PAPER_TRADING_ENABLED = _env_flag("QUANT_PAPER_TRADING_ENABLED")

# The admin Visitors tab looks each unseen public address up once from GeoJS
# (geoip_service) and stores the answer. Off: stored locations are still shown,
# and no address leaves the server.
IP_GEOLOCATION_ENABLED = _env_flag("IP_GEOLOCATION_ENABLED", default=True)

# Microsoft Graph mail (R75), delegated Mail.Read. Unset: Outlook is not
# offered. The redirect URI must be registered on the Entra app exactly.
MICROSOFT_OAUTH_CLIENT_ID = _env_text("MICROSOFT_OAUTH_CLIENT_ID")
MICROSOFT_OAUTH_CLIENT_SECRET = _env_text("MICROSOFT_OAUTH_CLIENT_SECRET")
HUNTER_MS_REDIRECT_URI = _env_text(
    "HUNTER_MS_REDIRECT_URI", "https://rjasti.com/api/hunter/mail/oauth/microsoft/callback"
)
HUNTER_MS_AUTHORITY = _env_text("HUNTER_MS_AUTHORITY", "common")

# --- Admin Logs tab -----------------------------------------------------------
# The Valkey list Vector appends to (`logs:list`). `redis://` or `rediss://`
# (TLS, certificate verified); a password or `user:password` sends AUTH and a
# path `/n` selects db n. `off`, in any case, switches the tab and the trimmer
# off, so a host without Valkey reports "unconfigured" instead of an outage.
LOGS_REDIS_URL = _env_text("LOGS_REDIS_URL") or _env_text("REDIS_URL", "redis://127.0.0.1:6379/0")
LOGS_ENABLED = LOGS_REDIS_URL.lower() != "off"
# Vector cannot trim a list, so the API's trimmer keeps the newest N entries.
# The floors stop a typo from emptying the buffer or hammering Valkey.
LOGS_MAX_ENTRIES = max(_env_int("LOGS_MAX_ENTRIES", 50_000), 1_000)
LOGS_TRIM_INTERVAL_SECONDS = max(_env_int("LOGS_TRIM_INTERVAL_SECONDS", 60), 10)


def _env_seconds(name: str, default: float) -> float:
    """A positive number of seconds; fractions allowed, unlike `_env_int`."""
    raw = _env_text(name, str(default)) or str(default)
    try:
        value = float(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be a number of seconds") from exc
    if not value > 0:
        raise RuntimeError(f"{name} must be greater than zero")
    return value


# One deadline over connect, AUTH and every read of a request, so a store that
# accepts and never answers costs the admin this long, not a hung tab.
LOGS_REDIS_TIMEOUT_SECONDS = _env_seconds("LOGS_REDIS_TIMEOUT_SECONDS", 2.0)

