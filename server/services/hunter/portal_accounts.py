"""Portal accounts the bot creates and signs in to (R70-R72, R74, R95).

The account is the unit of portal work, not the application (spec, design
decisions): approving an application on a vendor that creates accounts
(Workday, iCIMS, SuccessFactors, Taleo) with no usable account creates a
`portal_accounts` row in `pending_creation` with a pre-generated password
sealed as a `pending` secret, and the application waits in
`awaiting_verification (portal_account_pending)`. The worker then walks the
account through `pending_creation -> [awaiting_verification ->] active` with
broker operations (`broker.py`; the middle state only for a vendor that
confirms by mail), and the autopilot schedules the waiting applications once
it is `active` (`autopilot.promote_verified`). An email-code vendor (Oracle)
has no password to create: its account is written `active` with
`auth_kind='magic_link'` and no secret, and the application is scheduled at
once (R95).

The password is generated, never the user's own (a non-goal), and is released
only by the broker to the tenant's own origin. Nothing here logs a password,
an email address or a link.
"""

import uuid
from datetime import datetime, timedelta
from typing import Optional
from urllib.parse import urlsplit

import structlog
from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.security import run_bcrypt, verify_password
from server.models.hunter import (
    HunterApplication,
    HunterPortalAccount,
    HunterPortalSecret,
    HunterPosting,
    HunterProfile,
)
from server.models.user import User
from server.schemas.hunter import PortalAccountOut
from server.services.hunter import executors, pipeline, portal_vendors
from server.services.hunter import vault
from server.services.hunter.common import as_utc, conflict, utcnow, write_audit
from server.services.hunter.step_up import spend_step_up
from server.services.hunter.vault_crypto import sealer_for
from server.utils.logging_config import register_secret

logger = structlog.get_logger(__name__)

VENDOR = "workday"
# The account the bot may drive right now.
USABLE_STATE = "active"
# The account is still being created or verified: an application waits on it.
CREATING_STATES = frozenset({"pending_creation", "awaiting_verification"})
# Never touched again: the user asked for deletion, or it is a tombstone.
CLOSED_STATES = frozenset({"deletion_requested", "purged"})
VERIFICATION_TIMEOUT = timedelta(hours=24)
PASSWORD_ATTEMPTS = 3
CREATED_AT_KEY = "created_at"
BOT_ACCESS_AUDIT = "hunter.vault.bot_access_changed"
STATUS_CHECKS_AUDIT = "hunter.vault.status_checks_changed"


def usable(account: Optional[HunterPortalAccount]) -> bool:
    """R69's fourth condition plus R72's state: the bot may sign in."""
    return account is not None and account.state == USABLE_STATE and bool(account.bot_access_enabled)


def waiting_on(account: Optional[HunterPortalAccount]) -> bool:
    """An application approved now would wait for this account to be created."""
    return account is not None and account.state in CREATING_STATES and bool(account.bot_access_enabled)


def origin_matches(origin, tenant_host: Optional[str]) -> bool:
    """`origin` is exactly `https://{tenant_host}`: scheme `https`, the
    tenant's host, the default port, no userinfo, path, query or fragment."""
    if not isinstance(origin, str) or not tenant_host or len(origin) > 300:
        return False
    try:
        parts = urlsplit(origin)
        port = parts.port
    except ValueError:
        return False
    return (
        parts.scheme == "https"
        and parts.username is None
        and parts.password is None
        and port in (None, 443)
        and parts.path == ""
        and not parts.query
        and not parts.fragment
        and (parts.hostname or "") == tenant_host.lower().rstrip(".")
    )


# --- account creation on approval (R70) ------------------------------------------------------


async def _generated_password(user: User) -> str:
    """A generated password that is not the user's own account password -
    refused as the vault refuses a typed one, then generated again."""
    for _ in range(PASSWORD_ATTEMPTS):
        password = vault.generate_password()
        if not user.hashed_password or not await run_bcrypt(verify_password, password, user.hashed_password):
            return password
    raise RuntimeError("could not generate a portal password")


async def account_for(db: AsyncSession, user_id, portal_key: str) -> Optional[HunterPortalAccount]:
    return (
        await db.execute(
            select(HunterPortalAccount).where(
                HunterPortalAccount.user_id == user_id, HunterPortalAccount.portal_key == portal_key
            )
        )
    ).scalar_one_or_none()


async def ensure_for_application(
    db: AsyncSession, user: User, application: HunterApplication, posting: Optional[HunterPosting]
) -> Optional[HunterPortalAccount]:
    """The portal account an application on a portal vendor will use (R70, R95).

    An existing account for the posting's `portal_key` is returned as it is,
    whatever its state - the caller decides whether it is usable. None exists
    (or only a forgotten tombstone): for a vendor that creates accounts, a
    `bot_created` account in `pending_creation` is written, with a
    pre-generated password sealed as a `pending` secret; for an email-code
    vendor, an `active` `magic_link` account with no secret. None for an apply
    URL that is not a portal tenant Hunter applies through.

    Raises `SealerUnavailable` before writing anything when the portal key is
    needed and not configured. Flushes; the caller commits.
    """
    apply_url = application.apply_url or (posting.apply_url if posting is not None else None)
    vendor = executors.portal_vendor(apply_url)
    if vendor is None:
        return None
    entry = portal_vendors.VENDORS[vendor]
    by_mail = entry.auth == portal_vendors.EMAIL_CODE
    if not entry.creates_accounts and not by_mail:
        return None
    portal_key, tenant_id, tenant_host, site_path = vault.portal_identity(vendor, apply_url)
    account = await account_for(db, user.id, portal_key)
    if account is not None and account.state != "purged":
        return account
    if not by_mail:
        sealer_for(vault.PURPOSE)

    profile = (
        await db.execute(select(HunterProfile).where(HunterProfile.user_id == user.id))
    ).scalar_one_or_none()
    password = None if by_mail else await _generated_password(user)
    if password is not None:
        register_secret(password)
    if account is None:
        account = HunterPortalAccount(id=uuid.uuid4(), user_id=user.id, portal_key=portal_key)
        db.add(account)
    # A forgotten account's tombstone is brought back, as `vault.create_account`
    # does: the portal is the same one, and the key is unique per user.
    account.vendor = vendor
    account.tenant_id = tenant_id
    account.tenant_host = tenant_host
    account.site_path = site_path or None
    account.company_name = posting.company if posting is not None else None
    account.login_url = apply_url
    account.login_email = (profile.contact_email if profile is not None else None) or user.email
    account.username = None
    account.origin = "bot_created"
    account.state = "active" if by_mail else "pending_creation"
    account.auth_kind = "magic_link" if by_mail else "password"
    account.bot_access_enabled = True
    account.status_checks_enabled = False
    account.consecutive_login_failures = 0
    account.locked_until = None
    account.details_used = None
    account.purged_at = None
    account.rotation_recommended = False
    await db.flush()
    if password is not None:
        db.add(await vault._seal_password(account, password, version=1, created_by="generator", status="pending"))
    write_audit(
        db, user.id, "hunter.vault.account_created", None,
        {"account_id": str(account.id), "vendor": vendor, "origin": "bot_created"},
    )
    await db.flush()
    logger.info("hunter_portal_account_pending", user_id=str(user.id), account_id=str(account.id))
    return account


# --- secrets the broker releases ------------------------------------------------------------


async def pending_password(db: AsyncSession, account: HunterPortalAccount) -> Optional[HunterPortalSecret]:
    return (
        await db.execute(
            select(HunterPortalSecret)
            .where(
                HunterPortalSecret.account_id == account.id,
                HunterPortalSecret.user_id == account.user_id,
                HunterPortalSecret.kind == "password",
                HunterPortalSecret.status == "pending",
            )
            .order_by(HunterPortalSecret.version.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def current_password(db: AsyncSession, account: HunterPortalAccount) -> Optional[HunterPortalSecret]:
    return await vault._current_password(db, account)


async def open_password(account: HunterPortalAccount, secret: HunterPortalSecret) -> str:
    """The plaintext, registered with the log redactor before it is returned."""
    return await vault._open_password(account, secret)


async def mark_created(db: AsyncSession, account: HunterPortalAccount, details_used: dict, now: datetime) -> bool:
    """`portal_account_created` (R70, R96): the pending password becomes
    current, `details_used` is recorded, and the account waits for its
    verification mail - or, for a vendor that does not confirm by mail, is
    `active` at once. False when there is no pending password to promote.
    The caller commits."""
    pending = await pending_password(db, account)
    if pending is None:
        return False
    current = await vault._current_password(db, account)
    if current is not None:
        current.status = "retired"
        current.retired_at = now
        current.purge_after = now + vault.RETIRED_SECRET_TTL
        # Retire first: the partial unique index allows one current version.
        await db.flush()
    pending.status = "current"
    pending.activated_at = now
    # When the account entered `awaiting_verification`, for the 24-hour timeout.
    account.details_used = {**details_used, CREATED_AT_KEY: now.isoformat()}
    entry = portal_vendors.VENDORS.get(account.vendor)
    account.state = "awaiting_verification" if entry is None or entry.verify_by_mail else "active"
    return True


# --- handing applications back --------------------------------------------------------------


async def hand_back(
    db: AsyncSession, account: HunterPortalAccount, statuses: tuple, block_reason: str
) -> int:
    """Move every application of `statuses` waiting on `account` to
    `awaiting_submission (block_reason)` as the system, each committed on its
    own so a row changed meanwhile stops nothing else. A `submitting` one is
    the worker's to finish and is never in `statuses`."""
    ids = (
        await db.execute(
            select(HunterApplication.id).where(
                HunterApplication.user_id == account.user_id,
                HunterApplication.portal_account_id == account.id,
                HunterApplication.status.in_(statuses),
            )
        )
    ).scalars().all()
    moved = 0
    for application_id in ids:
        try:
            application = await db.get(HunterApplication, application_id, populate_existing=True)
            if application is None or application.status not in statuses:
                continue
            await pipeline.transition(
                db, application, "awaiting_submission", actor="system", block_reason=block_reason,
                details={"executor": executors.PORTAL_BOT}, values={"scheduled_at": None},
            )
            await db.commit()
            moved += 1
        except Exception as exc:  # noqa: BLE001 - one row must not stop the rest
            await db.rollback()
            logger.error("hunter_portal_hand_back_failed", application_id=str(application_id),
                         error=type(exc).__name__)
    return moved


async def record_login_failure(db: AsyncSession, account: HunterPortalAccount) -> int:
    """`portal_login_result {ok: false}` (R72): the account needs the user,
    the bot loses access until a step-up re-enables it, and the applications
    waiting on it go back to the user. Commits."""
    account.state = "needs_attention"
    account.bot_access_enabled = False
    await db.commit()
    return await hand_back(db, account, ("awaiting_verification", "scheduled"), "portal_login_failed")


def _awaiting_since(account: HunterPortalAccount) -> Optional[datetime]:
    recorded = (account.details_used or {}).get(CREATED_AT_KEY) if isinstance(account.details_used, dict) else None
    if isinstance(recorded, str):
        try:
            return as_utc(datetime.fromisoformat(recorded))
        except ValueError:
            pass
    return as_utc(account.created_at)


async def verification_timeout_sweep(db: AsyncSession, now: datetime) -> int:
    """R71: an account `awaiting_verification` for more than 24 hours becomes
    `needs_attention`, and its waiting applications go back to the user as
    `awaiting_submission (verification_timeout)`. Returns the accounts timed
    out. The account has no reason column: the applications carry it, and a
    timed-out account is told from a failed sign-in by its zero failure count
    (`set_bot_access`)."""
    accounts = (
        await db.execute(
            select(HunterPortalAccount).where(HunterPortalAccount.state == "awaiting_verification")
        )
    ).scalars().all()
    timed_out = 0
    for account in accounts:
        since = _awaiting_since(account)
        if since is None or now - since <= VERIFICATION_TIMEOUT:
            continue
        try:
            account.state = "needs_attention"
            await db.commit()
            await hand_back(db, account, ("awaiting_verification",), "verification_timeout")
            timed_out += 1
            logger.info("hunter_portal_verification_timeout", account_id=str(account.id))
        except Exception as exc:  # noqa: BLE001 - one account must not stop the sweep
            await db.rollback()
            logger.error("hunter_portal_timeout_failed", account_id=str(account.id), error=type(exc).__name__)
    return timed_out


# --- the vault's bot-access and status-check switches (R72, R74) -----------------------------


async def _switchable(db: AsyncSession, user: User, account_id: uuid.UUID) -> HunterPortalAccount:
    account = await vault._owned_account(db, user, account_id)
    if account.state in CLOSED_STATES:
        raise conflict("invalid_transition")
    return account


async def _out(db: AsyncSession, account: HunterPortalAccount) -> PortalAccountOut:
    return vault._account_out(account, await vault._current_password(db, account))


async def set_bot_access(
    db: AsyncSession, user: User, account_id: uuid.UUID, enabled: bool,
    request: Optional[Request] = None, sid: Optional[str] = None,
) -> PortalAccountOut:
    """Turning the bot's access on spends a step-up (R72) and clears the
    one-attempt counter. An account a failed sign-in put in `needs_attention`
    (told by its failure count) becomes `active` again; one that timed out or
    met an unknown consent text stays where it is. Turning it off is free."""
    account = await _switchable(db, user, account_id)
    if enabled:
        await spend_step_up(db, user, sid)
        account = await _switchable(db, user, account_id)
        if account.state == "needs_attention" and (account.consecutive_login_failures or 0) > 0:
            account.state = "active"
        account.consecutive_login_failures = 0
    account.bot_access_enabled = enabled
    write_audit(db, user.id, BOT_ACCESS_AUDIT, request, {"account_id": str(account.id), "enabled": enabled})
    await db.commit()
    return await _out(db, account)


async def set_status_checks(
    db: AsyncSession, user: User, account_id: uuid.UUID, enabled: bool, request: Optional[Request] = None,
) -> PortalAccountOut:
    """R74's switch. Turning it on for an `active` account makes it due now."""
    account = await _switchable(db, user, account_id)
    account.status_checks_enabled = enabled
    if not enabled:
        account.next_status_check_at = None
    elif account.state == USABLE_STATE:
        account.next_status_check_at = utcnow()
    write_audit(db, user.id, STATUS_CHECKS_AUDIT, request, {"account_id": str(account.id), "enabled": enabled})
    await db.commit()
    return await _out(db, account)
