"""What happens to Hunter when its user loses the Hunter permission (R7, ADR-037).

Soft-deleting the account, or the admin removing its Hunter permission, stops
Hunter at once rather than at the next request: the profile is paused
(`account_inactive`), nothing is left scheduled for the Phase-2 worker, and
the Gmail grant is revoked at Google and its token deleted. The permission
check on every route already refuses the user's requests; this covers the
parts that run without one.

Called by `auth_service.delete_user_account` and the admin's permissions PUT,
after their own commit. A failure here is logged, never raised: it must not
undo the deletion or the change that called it.

`reconcile` is the operator's sweep for accounts left holding Hunter state
without the permission - the superusers whose grants revision `e8f9a0b1c2d3`
cleared, above all. It is a CLI rather than a start-up task on purpose: under
a mistyped ADMIN_EMAIL a sweep would pause the owner's own profile and revoke
his Gmail grant at Google. Run it after the deploy:

    python -m server.services.hunter.lifecycle reconcile [--dry-run]
"""

import argparse
import asyncio
import sys
from typing import Callable, Optional, Sequence

import structlog
from fastapi import HTTPException
from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth import dependencies
from server.auth.permissions import Permission
from server.models.hunter import HunterApplication, HunterMailConnection, HunterProfile
from server.models.user import User
from server.services.hunter import mail_connect, pipeline
from server.services.hunter.common import utcnow

logger = structlog.get_logger(__name__)

INACTIVE = "account_inactive"
RECONCILE_REASON = "permissions_reconcile"


RETURN_ATTEMPTS = 3


async def _unschedule(db: AsyncSession, user_id, reason: str) -> int:
    """Every `scheduled` row back to review, each committed on its own and
    re-read when a worker's claim moved it meanwhile (as `leases.return_to_review`
    does for a pause). One that left `scheduled` is left alone."""
    ids = (
        await db.execute(
            select(HunterApplication.id).where(
                HunterApplication.user_id == user_id, HunterApplication.status == "scheduled"
            )
        )
    ).scalars().all()
    moved = 0
    for application_id in ids:
        for _ in range(RETURN_ATTEMPTS):
            application = await db.get(HunterApplication, application_id, populate_existing=True)
            if application is None or application.status != "scheduled":
                break
            try:
                await pipeline.transition(
                    db, application, "ready_for_review", actor="system", reason_code=INACTIVE,
                    details={"lifecycle_reason": reason}, allowed=pipeline.LIFECYCLE_TRANSITIONS,
                )
                await db.commit()
                moved += 1
                break
            except HTTPException:
                # `transition` rolled back its compare-and-set; read again.
                await db.rollback()
    return moved


async def on_account_inactive(db: AsyncSession, user_id, reason: str = INACTIVE) -> None:
    """Three steps, each committed before the next, so a row racing the
    unscheduling can never roll the pause or the mailbox disconnect back."""
    unscheduled = 0
    try:
        profile = (
            await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))
        ).scalar_one_or_none()
        if profile is not None and profile.paused_at is None:
            profile.paused_at = utcnow()
            profile.paused_reason = INACTIVE
        # An existing pause (`user`, `auto_anomaly`) keeps its reason: the
        # re-grant below lifts only the pause this function set, so it must
        # not take over one the user or an anomaly set (review #6). The
        # permission check on every route and broker operation stops the account
        # either way.
        await db.commit()
    except Exception as exc:  # noqa: BLE001 - see the module docstring
        await db.rollback()
        logger.error("hunter_lifecycle_failed", step="pause", user_id=str(user_id), error=type(exc).__name__)
    try:
        unscheduled = await _unschedule(db, user_id, reason)
    except Exception as exc:  # noqa: BLE001 - see the module docstring
        await db.rollback()
        logger.error("hunter_lifecycle_failed", step="unschedule", user_id=str(user_id), error=type(exc).__name__)
    try:
        await mail_connect.disconnect(db, user_id, reason=reason)
        await db.commit()
    except Exception as exc:  # noqa: BLE001 - see the module docstring
        await db.rollback()
        logger.error("hunter_lifecycle_failed", step="mail", user_id=str(user_id), error=type(exc).__name__)
    logger.info("hunter_account_inactive", user_id=str(user_id), reason=reason, unscheduled=unscheduled)


async def on_account_active(db: AsyncSession, user_id, reason: Optional[str] = None) -> None:
    """The Hunter permission is granted again: lift the pause the lifecycle
    set, and only that one - and only while the account still holds Hunter.

    The hooks run after their caller's commit, outside its row lock, so two
    quick changes can run them out of order: a removal that committed after
    this grant may already have run its own hook (security review, ADR-037).
    Re-reading the live row means a late grant hook cannot unpause an account
    that no longer holds Hunter. The other order fails closed - a paused
    profile for an account that holds Hunter, lifted by removing and granting
    Hunter again."""
    user = await db.get(User, user_id, populate_existing=True)
    if user is None or not user.is_active or not dependencies.has_permission(user, Permission.HUNTER):
        logger.info("hunter_account_active_skipped", user_id=str(user_id))
        return
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))).scalar_one_or_none()
    if profile is not None and profile.paused_reason == INACTIVE:
        profile.paused_at = None
        profile.paused_reason = None
        await db.commit()


class KillSwitchOn(RuntimeError):
    """ADMIN_EMAIL is empty: nobody holds any permission, so `reconcile` cannot
    tell the owner from anyone else and refuses to act."""


async def reconcile(db: AsyncSession, *, dry_run: bool = False) -> list:
    """Run `on_account_inactive` for every account still holding Hunter state
    without the stored Hunter permission; returns their ids, in id order.

    Candidates are non-admin accounts whose `perm_hunter` column is false and
    that still have an unpaused profile, a `scheduled` application or a mail
    connection. The stored column is read, not `has_permission`, which the
    refusal below already makes equivalent for everyone but the admin. Any
    account at the configured address is skipped, verified or not, so a run can
    never touch the owner. Idempotent: what `on_account_inactive` leaves behind
    - a paused profile, nothing scheduled, no connection - matches nothing here,
    so a second run finds nobody unless a step failed the first time.
    """
    admin_email = dependencies.ADMIN_EMAIL
    if not admin_email:
        raise KillSwitchOn("ADMIN_EMAIL is empty")
    holds_state = or_(
        exists().where(HunterProfile.user_id == User.id, HunterProfile.paused_at.is_(None)),
        exists().where(HunterApplication.user_id == User.id, HunterApplication.status == "scheduled"),
        exists().where(HunterMailConnection.user_id == User.id),
    )
    user_ids = list(
        (
            await db.execute(
                select(User.id)
                .where(
                    User.perm_hunter.is_(False),
                    func.lower(func.trim(User.email)) != admin_email,
                    holds_state,
                )
                .order_by(User.id)
            )
        ).scalars()
    )
    if not dry_run:
        for user_id in user_ids:
            await on_account_inactive(db, user_id, reason=RECONCILE_REASON)
    logger.info("hunter_reconcile", accounts=len(user_ids), dry_run=dry_run)
    return user_ids


# --- the CLI (R16) ----------------------------------------------------------------


def _arguments(argv: Optional[Sequence[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m server.services.hunter.lifecycle",
        description="Stop Hunter for accounts that hold Hunter state without the Hunter permission.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("reconcile", help="pause, unschedule and disconnect each such account")
    run.add_argument("--dry-run", action="store_true", dest="dry_run", help="list the accounts, act on none")
    return parser.parse_args(argv)


async def _run(session_factory: Callable, dry_run: bool) -> list:
    async with session_factory() as db:
        return await reconcile(db, dry_run=dry_run)


def main(argv: Optional[Sequence[str]] = None, session_factory: Optional[Callable] = None) -> int:
    """Exit 0 after one line per account (its id, never an address) and a
    total; 3 without acting when ADMIN_EMAIL is empty; 2 on a usage error."""
    arguments = _arguments(argv)
    if not dependencies.ADMIN_EMAIL:
        # Checked before a session is opened, so nothing is read either.
        print("admin_email_unset: the kill switch is on; nothing was done", file=sys.stderr)
        return 3
    if session_factory is None:
        # The API's own session factory and environment; imported here so that
        # importing this module opens nothing.
        from server.db.database import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    user_ids = asyncio.run(_run(session_factory, arguments.dry_run))
    for user_id in user_ids:
        print(user_id)
    suffix = " (dry run, nothing done)" if arguments.dry_run else ""
    print(f"total: {len(user_ids)}{suffix}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
