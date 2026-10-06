"""Aggregated setup state for Hunter's first-run checklist (R33).

One read-only summary, so the Home tab can show setup progress without a
request per section. It never creates the profile: a first visit with no row
is simply "not ready, everything missing". Answers are counted by key from
global-scope rows and never decrypted, so the checklist needs no KMS key.
"""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import (
    HunterAnswer,
    HunterApplication,
    HunterDocument,
    HunterMailConnection,
)
from server.models.user import User
from server.schemas.hunter import (
    ActiveResumeOut,
    CoreAnswersOut,
    MailSetupOut,
    SetupOut,
)
from server.services.hunter import answers as answers_service
from server.services.hunter import catalog
from server.services.hunter import documents as documents_service
from server.services.hunter import profile as profile_service

# The profile fields the checklist asks for, in display order.
PROFILE_FIELDS = ("legal_first_name", "legal_last_name", "contact_email", "phone_e164", "country", "regions")


def _profile_missing(profile) -> list[str]:
    if profile is None:
        return list(PROFILE_FIELDS)
    missing = []
    for name in PROFILE_FIELDS:
        value = getattr(profile, name)
        if name == "regions":
            filled = bool(value)
        else:
            filled = bool((value or "").strip())
        if not filled:
            missing.append(name)
    return missing


async def _core_answers(db: AsyncSession, user: User, regions) -> CoreAnswersOut:
    keys = answers_service.core_keys_for(regions)
    answered_keys = set(
        (
            await db.execute(
                select(HunterAnswer.question_key).where(
                    HunterAnswer.user_id == user.id,
                    HunterAnswer.scope == "global",
                    HunterAnswer.question_key.in_(keys),
                )
            )
        ).scalars()
    )
    # A special-category question declines by default (catalog rule), so
    # leaving it unanswered is a complete answer.
    missing = [key for key in keys if key not in answered_keys and not catalog.is_special(key)]
    return CoreAnswersOut(answered=len(keys) - len(missing), total=len(keys), missing=missing)


async def get_setup(db: AsyncSession, user: User) -> SetupOut:
    profile = await profile_service.find(db, user.id)
    profile_missing = _profile_missing(profile)

    active_doc = await documents_service.active_master(db, user.id)
    active_resume = (
        ActiveResumeOut(id=active_doc.id, name=(active_doc.label or "").strip() or active_doc.filename)
        if active_doc is not None
        else None
    )

    resumes = (
        await db.scalar(
            select(func.count(HunterDocument.id)).where(
                HunterDocument.user_id == user.id,
                HunterDocument.kind == "master_resume",
                HunterDocument.archived_at.is_(None),
            )
        )
    ) or 0

    core_answers = await _core_answers(db, user, (profile.regions if profile is not None else None) or [])

    connection = await db.scalar(select(HunterMailConnection).where(HunterMailConnection.user_id == user.id))
    mail = MailSetupOut(
        connected=connection is not None and connection.state == "active",
        state=connection.state if connection is not None else None,
        provider=connection.provider if connection is not None else None,
    )

    applications = (
        await db.scalar(select(func.count(HunterApplication.id)).where(HunterApplication.user_id == user.id))
    ) or 0

    profile_ready = not profile_missing
    return SetupOut(
        profile_ready=profile_ready,
        profile_missing=profile_missing,
        active_resume=active_resume,
        resumes=resumes,
        core_answers=core_answers,
        mail=mail,
        applications=applications,
        # Email is optional.
        complete=profile_ready and active_resume is not None and not core_answers.missing and applications > 0,
    )
