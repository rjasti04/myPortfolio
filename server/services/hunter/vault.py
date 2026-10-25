"""The credential vault for job-portal accounts (R21).

What it holds: logins for employer portals (Workday and the like) that the user
created with a generated password or imported. What it refuses: LinkedIn and
Indeed logins (a non-goal - Hunter never signs in there), and the user's own
rjasti.com password reused as a portal password.

Every secret is sealed under the portal key (`vault_crypto`). Reading one back
needs a fresh step-up (`step_up.require_step_up`), is limited per user per hour,
leaves an `audit_events` row and mails the owner.
"""

import csv
import io
import secrets
import string
import uuid
from datetime import timedelta
from typing import Optional
from urllib.parse import parse_qsl, urlsplit

import structlog
from fastapi import BackgroundTasks, Request
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.security import run_bcrypt, verify_password
from server.config.settings import HUNTER_REVEALS_PER_HOUR
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterMailCode, HunterPortalAccount, HunterPortalSecret
from server.models.user import User
from server.schemas.hunter import (
    PortalAccountCreatedOut,
    PortalAccountIn,
    PortalAccountOut,
    PortalAccountsOut,
    RevealOut,
    RotateIn,
)
from server.services.hibp_service import check_password_breached
from server.services.hunter import portal_vendors
from server.services.hunter.step_up import spend_step_up
from server.services.hunter.common import (
    conflict,
    not_found,
    too_many,
    unavailable,
    unprocessable,
    utcnow,
    write_audit,
)
from server.services.hunter.vault_crypto import (
    SealedBlob,
    SealerUnavailable,
    build_context,
    sealer_for,
)
from server.services.notification_service import send_security_notification_email
from server.utils.logging_config import register_secret

logger = structlog.get_logger(__name__)

PURPOSE = "portal"
RETIRED_SECRET_TTL = timedelta(days=30)
REVEAL_EVENT = "hunter.vault.secret_revealed"

# Stated on the vault screen before anything is stored (spec §5).
OPERATOR_ACCESS_NOTICE = (
    "Passwords saved here are encrypted with AWS KMS and only ever shown to you after you "
    "re-enter your password. The operator of this server runs the service and its KMS keys, "
    "so they can technically access what is stored. Save only portal-specific passwords - "
    "never your email password or the password of this account."
)

# Never stored, never signed in to (intent, non-goals).
REFUSED_LOGIN_HOSTS = ("linkedin.com", "indeed.com")

GENERATED_LENGTH = 20
GENERATED_SYMBOLS = "!@#$%*-_"

BITWARDEN_COLUMNS = (
    "folder", "favorite", "type", "name", "notes", "fields", "reprompt",
    "login_uri", "login_username", "login_password", "login_totp",
)
# A spreadsheet treats a cell starting with one of these as a formula.
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def generate_password() -> str:
    """20 characters, a letter first, at least one upper, lower, digit and one
    symbol from `!@#$%*-_` - a set every portal password policy seen so far
    accepts."""
    letters = string.ascii_letters
    alphabet = letters + string.digits + GENERATED_SYMBOLS
    rng = secrets.SystemRandom()
    required = [
        rng.choice(string.ascii_uppercase),
        rng.choice(string.ascii_lowercase),
        rng.choice(string.digits),
        rng.choice(GENERATED_SYMBOLS),
    ]
    rest = [rng.choice(alphabet) for _ in range(GENERATED_LENGTH - 1 - len(required))]
    tail = required + rest
    rng.shuffle(tail)
    return rng.choice(letters) + "".join(tail)


def csv_safe(value: Optional[str]) -> str:
    """Neutralise spreadsheet formula injection in an exported cell."""
    text = "" if value is None else str(value)
    return "'" + text if text.startswith(FORMULA_PREFIXES) else text


def _host_is(host: str, domain: str) -> bool:
    return host == domain or host.endswith("." + domain)


def portal_identity(vendor: str, login_url: str) -> tuple[str, Optional[str], str, str]:
    """(portal_key, tenant_id, tenant_host, site_path) for a login URL.

    One account per portal (R93): a Workday tenant's career site is its own
    portal (`acme.wd5.myworkdayjobs.com/External`), as are a Taleo career
    section, a SuccessFactors `company` and an Oracle site on their hosts; an
    iCIMS portal and every other vendor are keyed on host, and MyGreenhouse is
    one account per user.
    """
    parts = urlsplit(login_url)
    host = (parts.hostname or "").lower()
    segments = [segment for segment in parts.path.split("/") if segment]
    query = {key.lower(): value for key, value in parse_qsl(parts.query)}
    tenant_id: Optional[str] = None
    site_path = ""
    if vendor == "workday":
        if _host_is(host, "myworkdaysite.com") and len(segments) >= 3 and segments[0] == "recruiting":
            tenant_id, site_path = segments[1].lower(), segments[2]
        elif _host_is(host, "myworkdayjobs.com"):
            tenant_id = host.split(".")[0]
            # An optional locale segment (en-US) comes before the site name.
            candidates = [s for s in segments if not (len(s) == 5 and s[2] == "-")]
            site_path = candidates[0] if candidates else ""
    elif vendor == portal_vendors.MYGREENHOUSE:
        host = portal_vendors.VENDORS[vendor].single_host
    elif vendor in ("icims", "taleo"):
        tenant_id = host.split(".")[0] or None
        if vendor == "taleo" and len(segments) >= 2 and segments[0].lower() == "careersection":
            site_path = segments[1]
    elif vendor == "successfactors":
        site_path = (query.get("company") or "")[:120]
        tenant_id = site_path.lower() or None
    elif vendor == "oracle":
        tenant_id = host.split(".")[0] or None
        lowered = [segment.lower() for segment in segments]
        if "sites" in lowered and lowered.index("sites") + 1 < len(segments):
            site_path = segments[lowered.index("sites") + 1]
    return f"{vendor}:{host}:{site_path.lower()}", tenant_id, host, site_path


def _account_out(account: HunterPortalAccount, current: Optional[HunterPortalSecret]) -> PortalAccountOut:
    return PortalAccountOut(
        id=account.id,
        vendor=account.vendor,
        company_name=account.company_name,
        tenant_host=account.tenant_host,
        login_url=account.login_url,
        login_email=account.login_email,
        username=account.username,
        origin=account.origin,
        state=account.state,
        auth_kind=account.auth_kind,
        rotation_recommended=bool(account.rotation_recommended),
        has_password=current is not None,
        secret_version=current.version if current else None,
        created_at=account.created_at,
        last_login_at=account.last_login_at,
        purged_at=account.purged_at,
        bot_access_enabled=bool(account.bot_access_enabled),
        status_checks_enabled=bool(account.status_checks_enabled),
        last_status_check_at=account.last_status_check_at,
        next_status_check_at=account.next_status_check_at,
    )


def _context(account: HunterPortalAccount, secret_id, version: int) -> dict[str, str]:
    return build_context(
        purpose=PURPOSE,
        user_id=account.user_id,
        owner_id=account.id,
        secret_id=secret_id,
        version=version,
        tenant=account.tenant_host,
    )


def _sealer():
    try:
        return sealer_for(PURPOSE)
    except SealerUnavailable:
        raise unavailable("vault_not_configured") from None


async def _seal_password(
    account: HunterPortalAccount, password: str, version: int, created_by: str, status: str = "current"
) -> HunterPortalSecret:
    """One sealed password version. `status="pending"` is a password generated
    for an account the worker has yet to create on the portal (R70): it is not
    revealed or exported until `portal_account_created` makes it current."""
    secret_id = uuid.uuid4()
    blob = await _sealer().seal(password.encode("utf-8"), _context(account, secret_id, version))
    return HunterPortalSecret(
        id=secret_id,
        user_id=account.user_id,
        account_id=account.id,
        kind="password",
        label="",
        version=version,
        status=status,
        created_by=created_by,
        activated_at=utcnow() if status == "current" else None,
        **blob.columns(),
    )


async def _current_password(db: AsyncSession, account: HunterPortalAccount) -> Optional[HunterPortalSecret]:
    return (
        await db.execute(
            select(HunterPortalSecret).where(
                HunterPortalSecret.account_id == account.id,
                HunterPortalSecret.user_id == account.user_id,
                HunterPortalSecret.kind == "password",
                HunterPortalSecret.status == "current",
            )
        )
    ).scalar_one_or_none()


async def _owned_account(db: AsyncSession, user: User, account_id: uuid.UUID) -> HunterPortalAccount:
    account = (
        await db.execute(
            select(HunterPortalAccount).where(
                HunterPortalAccount.id == account_id,
                HunterPortalAccount.user_id == user.id,
                HunterPortalAccount.state != "purged",
            )
        )
    ).scalar_one_or_none()
    if account is None:
        raise not_found()
    return account


async def _typed_password(db: AsyncSession, user: User, sid: Optional[str], password: str) -> str:
    """A password the user typed, once a step-up is spent and it is not the
    account's own.

    The own-password refusal stops a portal breach from handing over this
    account too - but it is also an answer to "is this the account password?".
    The step-up comes first, so only a caller who has just re-entered that
    password can ask, and a stolen bearer token gets no bcrypt oracle that
    sits outside every lockout tally.
    """
    await spend_step_up(db, user, sid)
    if await run_bcrypt(verify_password, password, user.hashed_password):
        raise unprocessable("password_reuse_refused")
    return password


async def list_accounts(db: AsyncSession, user: User) -> PortalAccountsOut:
    accounts = (
        await db.execute(
            select(HunterPortalAccount)
            .where(HunterPortalAccount.user_id == user.id, HunterPortalAccount.state != "purged")
            .order_by(HunterPortalAccount.created_at, HunterPortalAccount.id)
        )
    ).scalars().all()
    current = {
        secret.account_id: secret
        for secret in (
            await db.execute(
                select(HunterPortalSecret).where(
                    HunterPortalSecret.user_id == user.id,
                    HunterPortalSecret.kind == "password",
                    HunterPortalSecret.status == "current",
                )
            )
        ).scalars()
    }
    return PortalAccountsOut(
        items=[_account_out(account, current.get(account.id)) for account in accounts],
        operator_access_notice=OPERATOR_ACCESS_NOTICE,
    )


async def create_account(
    db: AsyncSession, user: User, data: PortalAccountIn, request: Optional[Request] = None,
    sid: Optional[str] = None,
) -> PortalAccountCreatedOut:
    """Import (`mode="import"`, which spends a step-up) or generate a portal
    login. Everything that can refuse without the password runs first, so a
    refusal does not cost the user their step-up."""
    login_url = str(data.login_url)
    host = (urlsplit(login_url).hostname or "").lower()
    if any(_host_is(host, refused) for refused in REFUSED_LOGIN_HOSTS):
        raise unprocessable("unsupported_portal")
    _sealer()

    portal_key, tenant_id, tenant_host, site_path = portal_identity(data.vendor, login_url)
    account = (
        await db.execute(
            select(HunterPortalAccount).where(
                HunterPortalAccount.user_id == user.id, HunterPortalAccount.portal_key == portal_key
            )
        )
    ).scalar_one_or_none()
    if account is not None and account.state != "purged":
        raise conflict("portal_account_exists")

    generated: Optional[str] = None
    password: Optional[str] = None
    # An email-code portal's account (Oracle, MyGreenhouse; R92) signs in with
    # a mailed code, so an imported one may carry no secret at all: it is
    # `active` with `auth_kind='magic_link'`, and the bot may use it only once
    # the user turns bot access on (a step-up, R72).
    by_mail = data.mode == "import" and not data.password and portal_vendors.signs_in_by_mail(data.vendor)
    if by_mail:
        origin, created_by = "user_imported", None
    elif data.mode == "generate":
        password = generated = generate_password()
        origin, created_by = "user_created_with_generated_password", "generator"
    else:
        password = await _typed_password(db, user, sid, data.password or "")
        origin, created_by = "user_imported", "user"
    if password is not None:
        register_secret(password)

    if account is None:
        account = HunterPortalAccount(id=uuid.uuid4(), user_id=user.id, portal_key=portal_key)
        db.add(account)
    # A forgotten account's tombstone is brought back rather than duplicated:
    # the portal is the same one, and the key is unique per user.
    account.vendor = data.vendor
    account.tenant_id = tenant_id
    account.tenant_host = tenant_host
    account.site_path = site_path or None
    account.company_name = data.company_name
    account.login_url = login_url
    account.login_email = str(data.login_email)
    account.username = data.username
    account.origin = origin
    account.state = "active" if by_mail else "user_managed"
    account.auth_kind = "magic_link" if by_mail else "password"
    if by_mail:
        account.bot_access_enabled = False
    account.purged_at = None
    account.rotation_recommended = bool(
        password is not None and data.mode == "import" and await check_password_breached(password)
    )
    await db.flush()

    secret = None
    if password is not None:
        secret = await _seal_password(account, password, version=1, created_by=created_by)
        db.add(secret)
    write_audit(
        db, user.id, "hunter.vault.account_created", request,
        {"account_id": str(account.id), "vendor": account.vendor, "origin": origin},
    )
    await db.commit()
    logger.info("hunter_vault_account_created", user_id=str(user.id), account_id=str(account.id))
    return PortalAccountCreatedOut(account=_account_out(account, secret), generated_password=generated)


async def rotate(
    db: AsyncSession, user: User, account_id: uuid.UUID, data: RotateIn, request: Optional[Request] = None,
    sid: Optional[str] = None,
) -> PortalAccountCreatedOut:
    """A new password version; the old one is retired and purged after 30 days.
    Rotating to a password the user typed spends a step-up, as an import does."""
    account = await _owned_account(db, user, account_id)
    _sealer()
    generated: Optional[str] = None
    if data.mode == "generate":
        password = generated = generate_password()
        created_by = "generator"
    else:
        password = await _typed_password(db, user, sid, data.password or "")
        created_by = "user"
    register_secret(password)

    now = utcnow()
    latest = (
        await db.execute(
            select(func.max(HunterPortalSecret.version)).where(
                HunterPortalSecret.account_id == account.id,
                HunterPortalSecret.user_id == user.id,
                HunterPortalSecret.kind == "password",
            )
        )
    ).scalar_one()
    current = await _current_password(db, account)
    if current is not None:
        current.status = "retired"
        current.retired_at = now
        current.purge_after = now + RETIRED_SECRET_TTL
        # Retire first: the partial unique index allows one current version.
        await db.flush()
    secret = await _seal_password(account, password, version=(latest or 0) + 1, created_by=created_by)
    db.add(secret)
    account.rotation_recommended = bool(data.mode == "import" and await check_password_breached(password))
    write_audit(
        db, user.id, "hunter.vault.secret_rotated", request,
        {"account_id": str(account.id), "version": secret.version},
    )
    await db.commit()
    return PortalAccountCreatedOut(account=_account_out(account, secret), generated_password=generated)


REVEAL_EVENT = "hunter.vault.secret_revealed"
EXPORT_EVENT = "hunter.vault.exported"
HUNTER_VAULT_EXPORTS_PER_HOUR = 5


async def _reveals_in_last_hour(db: AsyncSession, user: User) -> int:
    since = utcnow() - timedelta(hours=1)
    return (
        await db.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.subject_user_id == user.id,
                AuditEvent.event_type == REVEAL_EVENT,
                AuditEvent.created_at >= since,
            )
        )
    ).scalar_one()


async def _exports_in_last_hour(db: AsyncSession, user: User) -> int:
    since = utcnow() - timedelta(hours=1)
    return (
        await db.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.subject_user_id == user.id,
                AuditEvent.event_type == EXPORT_EVENT,
                AuditEvent.created_at >= since,
            )
        )
    ).scalar_one()


async def _open_password(account: HunterPortalAccount, secret: HunterPortalSecret) -> str:
    blob = SealedBlob.from_row(secret)
    plaintext = await _sealer().open(blob, _context(account, secret.id, secret.version))
    value = plaintext.decode("utf-8")
    register_secret(value)
    return value


async def reveal(
    db: AsyncSession,
    user: User,
    account_id: uuid.UUID,
    request: Optional[Request] = None,
    background_tasks: Optional[BackgroundTasks] = None,
) -> RevealOut:
    if await _reveals_in_last_hour(db, user) >= HUNTER_REVEALS_PER_HOUR:
        raise too_many("reveal_rate_limited")
    account = await _owned_account(db, user, account_id)
    secret = await _current_password(db, account)
    if secret is None:
        raise not_found()
    password = await _open_password(account, secret)
    write_audit(
        db, user.id, REVEAL_EVENT, request,
        {"account_id": str(account.id), "vendor": account.vendor, "version": secret.version},
    )
    await db.commit()
    if background_tasks is not None:
        background_tasks.add_task(
            send_security_notification_email, user.email, str(user.id), "hunter_vault_revealed"
        )
    logger.info("hunter_vault_secret_revealed", user_id=str(user.id), account_id=str(account.id))
    return RevealOut(
        login_url=account.login_url or "",
        login_email=account.login_email,
        username=account.username,
        password=password,
    )


async def export_csv(
    db: AsyncSession,
    user: User,
    request: Optional[Request] = None,
    background_tasks: Optional[BackgroundTasks] = None,
) -> str:
    """Every live account as a Bitwarden-importable CSV.

    Every cell but the password is formula-guarded; the password is exported
    verbatim, because a prefixed one would no longer be the password.
    """
    if await _exports_in_last_hour(db, user) >= HUNTER_VAULT_EXPORTS_PER_HOUR:
        raise too_many("export_rate_limited")
    accounts = (
        await db.execute(
            select(HunterPortalAccount)
            .where(HunterPortalAccount.user_id == user.id, HunterPortalAccount.state != "purged")
            .order_by(HunterPortalAccount.created_at, HunterPortalAccount.id)
        )
    ).scalars().all()
    account_ids = [a.id for a in accounts]
    current_secrets: dict[uuid.UUID, HunterPortalSecret] = {}
    if account_ids:
        secrets = (
            await db.execute(
                select(HunterPortalSecret).where(
                    HunterPortalSecret.user_id == user.id,
                    HunterPortalSecret.account_id.in_(account_ids),
                    HunterPortalSecret.kind == "password",
                    HunterPortalSecret.status == "current",
                )
            )
        ).scalars().all()
        current_secrets = {s.account_id: s for s in secrets}

    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(BITWARDEN_COLUMNS)
    exported = 0
    for account in accounts:
        secret = current_secrets.get(account.id)
        if secret is None:
            continue
        password = await _open_password(account, secret)
        writer.writerow([
            csv_safe("Hunter"),
            "",
            "login",
            csv_safe(account.company_name or account.tenant_host or account.vendor),
            csv_safe(f"{account.vendor} portal account"),
            "",
            "0",
            csv_safe(account.login_url),
            csv_safe(account.username or account.login_email),
            password,
            "",
        ])
        exported += 1
    write_audit(db, user.id, EXPORT_EVENT, request, {"accounts": exported})
    await db.commit()
    if background_tasks is not None:
        background_tasks.add_task(
            send_security_notification_email, user.email, str(user.id), "hunter_vault_exported"
        )
    return buffer.getvalue()


async def forget(db: AsyncSession, user: User, account_id: uuid.UUID, request: Optional[Request] = None) -> None:
    """Delete every secret of the account and keep a tombstone.

    Applications that used the account still point at it as evidence of how
    they were submitted, so the row stays, emptied of anything secret.
    """
    account = await _owned_account(db, user, account_id)
    await db.execute(
        delete(HunterPortalSecret)
        .where(HunterPortalSecret.account_id == account.id, HunterPortalSecret.user_id == user.id)
        .execution_options(synchronize_session=False)
    )
    await db.execute(
        delete(HunterMailCode)
        .where(HunterMailCode.portal_account_id == account.id, HunterMailCode.user_id == user.id)
        .execution_options(synchronize_session=False)
    )
    now = utcnow()
    account.state = "purged"
    account.purged_at = now
    account.bot_access_enabled = False
    account.status_checks_enabled = False
    account.rotation_recommended = False
    account.password_policy = None
    # No worker keeps a lease on a tombstone: a job already running loses it and stops.
    account.lease_token = None
    account.lease_expires_at = None
    write_audit(db, user.id, "hunter.vault.account_forgotten", request, {"account_id": str(account.id)})
    await db.commit()
    # Applications waiting on the account go back to the user rather than waiting
    # for an account that no longer exists. (Imported here: portal_accounts imports
    # this module.)
    from server.services.hunter import portal_accounts

    await portal_accounts.hand_back(db, account, ("awaiting_verification", "scheduled"), "adapter_not_available")
