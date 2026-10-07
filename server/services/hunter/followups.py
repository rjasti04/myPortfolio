"""Follow-up reminders and drafted texts (R81, spec Revision 3).

Hunter never sends mail: a follow-up is an in-app reminder with a drafted text
the user sends from their own mail client (the standing non-goal "no auto-sent
email of any kind"). The draft names no recipient and there is no email
finder: the `mailto:` link opens a blank "To" line.

`due_values` is the one interface every path into `submitted` shares - the
user's "I applied", the broker's `complete_submission`, "it was submitted" on a
`submit_uncertain` - so each merges it into its own `pipeline.transition`
`values` and a follow-up is scheduled the same way whoever submitted. Clearing
is `pipeline.transition`'s: a response outcome, `withdrawn` or `rejected`
nulls `follow_up_due_at` in the same UPDATE.
"""

import re
from datetime import datetime, timedelta
from typing import Any, Optional
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterPosting, HunterProfile
from server.models.user import User
from server.schemas.hunter_export import FollowUpDraft, FollowUpOut, FollowUpsOut, FollowUpStateOut
from server.services.hunter.common import as_utc, conflict, not_found, utcnow

DEFAULT_AFTER_DAYS = 7
MAX_SENT = 2
LIST_LIMIT = 200

# Every interpolated value is bounded and stripped of control characters, so a
# title scraped from a posting cannot stretch the draft or break its lines.
FIELD_MAX_CHARS = 120
SUBJECT_MAX_CHARS = 200
BODY_MAX_CHARS = 1500
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")
_MONTHS = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)


def due_values(follow_up_after_days: int, submitted_at: datetime) -> dict[str, Any]:
    """The application columns that schedule the first follow-up."""
    return {
        "follow_up_due_at": submitted_at + timedelta(days=follow_up_after_days),
        "follow_up_count": 0,
        "follow_up_dismissed_at": None,
    }


def _plain(value: Optional[str]) -> str:
    text = _CONTROL.sub(" ", value or "")
    return " ".join(text.split())[:FIELD_MAX_CHARS].strip()


def _date(value: Optional[datetime]) -> Optional[str]:
    value = as_utc(value)
    if value is None:
        return None
    return f"{_MONTHS[value.month - 1]} {value.day}, {value.year}"


def mailto(subject: str, body: str) -> str:
    """`mailto:` with no address; subject and body percent-encoded, line
    breaks as CRLF (RFC 6068)."""
    return (
        "mailto:?subject=" + quote(subject, safe="")
        + "&body=" + quote(body.replace("\r\n", "\n").replace("\n", "\r\n"), safe="")
    )


def draft(application: HunterApplication, posting: HunterPosting, profile: Optional[HunterProfile]) -> dict[str, str]:
    """The deterministic follow-up text: {subject, body, mailto}. Plain text
    only; the same rows always give the same draft."""
    name = _plain(profile.preferred_name or profile.legal_first_name) if profile else ""
    title = _plain(posting.title)
    company = _plain(posting.company)
    when = _date(application.submitted_at)

    role = f"the {title} role" if title else "the open role"
    where = f" at {company}" if company else ""
    subject = (f"Following up on my application: {title}" if title else "Following up on my application")
    subject = (subject + where)[:SUBJECT_MAX_CHARS]
    applied = f"I applied for {role}{where}" + (f" on {when}" if when else "")
    lines = [
        "Hello,",
        "",
        f"{applied}, and I wanted to follow up to say that I remain very interested in the position.",
        "",
        "I would welcome the chance to talk about how my experience fits what the team needs. "
        "Please let me know if there is anything else I can provide.",
        "",
        "Thank you for your time.",
        "",
        "Best regards,",
    ]
    if name:
        lines.append(name)
    body = "\n".join(lines)[:BODY_MAX_CHARS]
    return {"subject": subject, "body": body, "mailto": mailto(subject, body)}


async def _profile(db: AsyncSession, user_id) -> Optional[HunterProfile]:
    return (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))).scalar_one_or_none()


async def list_due(db: AsyncSession, user: User, now: Optional[datetime] = None) -> FollowUpsOut:
    """GET /follow-ups: the user's due, undismissed follow-ups, oldest first."""
    now = now or utcnow()
    rows = (
        await db.execute(
            select(HunterApplication, HunterPosting)
            .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
            .where(
                HunterApplication.user_id == user.id,
                HunterApplication.follow_up_due_at.is_not(None),
                HunterApplication.follow_up_due_at <= now,
                HunterApplication.follow_up_dismissed_at.is_(None),
            )
            .order_by(HunterApplication.follow_up_due_at, HunterApplication.id)
            .limit(LIST_LIMIT)
        )
    ).all()
    profile = await _profile(db, user.id)
    return FollowUpsOut(
        items=[
            FollowUpOut(
                application_id=application.id,
                title=posting.title,
                company=posting.company,
                status=application.status,
                submitted_at=as_utc(application.submitted_at),
                follow_up_due_at=as_utc(application.follow_up_due_at),
                follow_up_count=application.follow_up_count or 0,
                draft=FollowUpDraft(**draft(application, posting, profile)),
            )
            for application, posting in rows
        ]
    )


async def _scheduled(db: AsyncSession, user: User, application_id) -> HunterApplication:
    """The user's application with a live follow-up; 404 for another user's id,
    409 when none is scheduled."""
    application = (
        await db.execute(
            select(HunterApplication).where(
                HunterApplication.id == application_id, HunterApplication.user_id == user.id
            )
        )
    ).scalar_one_or_none()
    if application is None:
        raise not_found()
    if application.follow_up_due_at is None or application.follow_up_dismissed_at is not None:
        raise conflict("invalid_transition")
    return application


def _state(application: HunterApplication) -> FollowUpStateOut:
    return FollowUpStateOut(
        application_id=application.id,
        follow_up_due_at=as_utc(application.follow_up_due_at),
        follow_up_count=application.follow_up_count or 0,
        follow_up_dismissed_at=as_utc(application.follow_up_dismissed_at),
    )


async def mark_sent(db: AsyncSession, user: User, application_id, now: Optional[datetime] = None) -> FollowUpStateOut:
    """POST /follow-ups/{id}/sent: the user sent it themselves. The next one is
    due `follow_up_after_days` on; after the second there is no third."""
    application = await _scheduled(db, user, application_id)
    now = now or utcnow()
    profile = await _profile(db, user.id)
    after_days = (profile.follow_up_after_days if profile else None) or DEFAULT_AFTER_DAYS
    count = (application.follow_up_count or 0) + 1
    application.follow_up_count = count
    application.follow_up_due_at = None if count >= MAX_SENT else now + timedelta(days=after_days)
    await db.commit()
    return _state(application)


async def dismiss(db: AsyncSession, user: User, application_id, now: Optional[datetime] = None) -> FollowUpStateOut:
    """POST /follow-ups/{id}/dismiss: no more reminders for this application."""
    application = await _scheduled(db, user, application_id)
    application.follow_up_dismissed_at = now or utcnow()
    await db.commit()
    return _state(application)
