from datetime import datetime, timezone

import structlog
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from server.db.database import get_db
from server.schemas.contact import ContactRequest
from server.services import contact_service
from server.services.notification_service import send_contact_email

router = APIRouter(tags=["Contact"])
# Never log the name, the address or the message: only ids, statuses and an
# exception's type (a driver error's text can echo the bound parameters).
logger = structlog.get_logger("server.contact_routes")


@router.post("/contact", summary="Deliver a contact-form message")
@router.post("/contact/", include_in_schema=False)
async def submit_contact(payload: ContactRequest, db: AsyncSession = Depends(get_db)):
    """First-party replacement for the form's POST to formsubmit.co.

    Anonymous by necessity - a stranger reaching out is the point - so the
    guards are the schema's length bounds, the honeypot, and the hourly
    per-IP budget in the rate-limit middleware, not a login.
    """
    if payload.honeypot:
        # A field no human sees was filled in. Answer exactly as success does:
        # telling a bot it was detected only teaches it which field to leave
        # alone next time. Nothing is sent, and nothing is stored.
        logger.info("contact_honeypot_triggered")
        return {"detail": "Message sent successfully."}

    # Written, and committed, before the send: a message the SMTP relay drops
    # is still in the owner's inbox. A database failure must not take away the
    # delivery path that already worked without one, so it is logged and the
    # email is attempted regardless. The same goes for a slow one: inside
    # record_pending the cap check and the insert share one bounded wait
    # (TimeoutError lands below), and the commit runs outside it, so a row
    # that lands is never mistaken for a failure (weekly audit 20261122-C1).
    # None back means the global daily cap was reached and nothing was stored.
    message_id = None
    try:
        message_id = await contact_service.record_pending(
            db,
            name=payload.name,
            email=str(payload.email),
            message=payload.message,
            now=datetime.now(timezone.utc),
        )
    except Exception as exc:  # noqa: BLE001 - durability is best-effort here
        await _rollback_quietly(db)
        logger.error("contact_persist_failed", error=type(exc).__name__)

    delivered = await send_contact_email(
        name=payload.name,
        email=str(payload.email),
        message=payload.message,
    )

    if message_id is not None:
        try:
            await contact_service.record_outcome(
                db, message_id, delivered=delivered, now=datetime.now(timezone.utc)
            )
        except Exception as exc:  # noqa: BLE001 - the send already happened
            # The row stays `pending`; the visitor is still answered by what
            # the send did, not by the bookkeeping after it.
            await _rollback_quietly(db)
            logger.error(
                "contact_status_update_failed",
                contact_id=str(message_id),
                delivered=delivered,
                error=type(exc).__name__,
            )

    if not delivered:
        # Surfaced, unlike the account-recovery senders: there is no address to
        # enumerate on a form anyone may submit, and a visitor told "sent" when
        # nothing was is the failure this endpoint exists to prevent. The client
        # falls back to FormSubmit on this status.
        raise HTTPException(
            status_code=502,
            detail="Could not deliver the message. Please try again shortly.",
        )
    return {"detail": "Message sent successfully."}


async def _rollback_quietly(db: AsyncSession) -> None:
    """A rollback on a connection that has already failed can raise too; the
    request carries on to (or past) the send either way."""
    try:
        await db.rollback()
    except Exception as exc:  # noqa: BLE001
        logger.warning("contact_rollback_failed", error=type(exc).__name__)
