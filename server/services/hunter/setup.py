"""Aggregated setup state for Hunter's first-run checklist (R33).

Provides a single-query setup summary so the Home tab can determine setup
progress without firing independent requests for each section.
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
from server.services.hunter import documents as documents_service
from server.services.hunter import profile as profile_service


async def get_setup(db: AsyncSession, user: User) -> SetupOut:
    profile = await profile_service.get_or_create(db, user)
    profile_ready = bool(
        (profile.legal_first_name or "").strip()
        and (profile.legal_last_name or "").strip()
        and (profile.contact_email or "").strip()
    )

    active_doc = await documents_service.active_master(db, user.id)
    active_resume = (
        ActiveResumeOut(id=active_doc.id, label=active_doc.label or active_doc.filename)
        if active_doc is not None
        else None
    )

    resumes_count = (
        await db.scalar(
            select(func.count(HunterDocument.id)).where(
                HunterDocument.user_id == user.id,
                HunterDocument.kind == "master_resume",
            )
        )
    ) or 0

    answered_core = (
        await db.scalar(
            select(func.count(func.distinct(HunterAnswer.question_key))).where(
                HunterAnswer.user_id == user.id,
                HunterAnswer.question_key.in_(answers_service.CORE_QUESTION_KEYS),
            )
        )
    ) or 0
    total_core = len(answers_service.CORE_QUESTION_KEYS)
    core_answers = CoreAnswersOut(answered=answered_core, total=total_core)

    mail_conn = await db.scalar(
        select(HunterMailConnection).where(HunterMailConnection.user_id == user.id)
    )
    if mail_conn is not None:
        mail = MailSetupOut(connected=(mail_conn.state == "active"), state=mail_conn.state)
    else:
        mail = MailSetupOut(connected=False, state=None)

    applications_count = (
        await db.scalar(
            select(func.count(HunterApplication.id)).where(HunterApplication.user_id == user.id)
        )
    ) or 0

    return SetupOut(
        profile_ready=profile_ready,
        active_resume=active_resume,
        resumes=resumes_count,
        core_answers=core_answers,
        mail=mail,
        applications=applications_count,
    )
