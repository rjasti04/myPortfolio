"""Helpers for the Hunter Phase 2 scheduler suites (R55-R63): rows written
straight to the database, so each case sets up exactly the state it tests."""

import hashlib
import uuid
from datetime import datetime, timezone

from sqlalchemy import select

from server.config import settings
from server.models.hunter import HunterApplicationEvent, HunterDocument, HunterProfile
from tests.backend.hunter_helpers import db_session, make_application

GREENHOUSE_URL = "https://boards.greenhouse.io/acme/jobs/12345"
WORKDAY_URL = "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Austin/Engineer_R1"
EMPLOYER_URL = "https://careers.acme.example/jobs/12345"
# Monday 2026-10-05, 10:00 UTC: inside the default window (09:00-18:00 UTC, Mon-Fri).
MONDAY_10 = datetime(2026, 10, 5, 10, 0, tzinfo=timezone.utc)

READY_PROFILE = {
    "legal_first_name": "Ada", "legal_last_name": "Example", "phone_e164": "+15125550100",
    "country": "US", "regions": ["US"],
}


def enable_worker(monkeypatch, enabled: bool = True) -> None:
    monkeypatch.setattr(settings, "HUNTER_WORKER_ENABLED", enabled)


async def set_profile(user_id, **values) -> None:
    """Create or update the user's profile with `values`."""
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == user_id))
        if profile is None:
            profile = HunterProfile(
                user_id=user_id, contact_email=f"{uuid.uuid4().hex[:8]}@example.com", regions=[],
                skills_inventory=[], links=[],
            )
            db.add(profile)
        for name, value in values.items():
            setattr(profile, name, value)
        await db.commit()


async def get_profile(user_id) -> HunterProfile:
    async with db_session() as db:
        return await db.scalar(select(HunterProfile).where(HunterProfile.user_id == user_id))


async def add_master(user_id, *, active: bool = False):
    content = b"master resume bytes " + uuid.uuid4().bytes
    async with db_session() as db:
        document = HunterDocument(
            id=uuid.uuid4(), user_id=user_id, kind="master_resume", mime="application/pdf", filename="master.pdf",
            content=content, size_bytes=len(content), sha256=hashlib.sha256(content).hexdigest(),
            active_since=datetime.now(timezone.utc) if active else None,
        )
        db.add(document)
        await db.commit()
        return document.id


async def make_package(
    user_id,
    *,
    status: str = "ready_for_review",
    verification_status: str = "pass",
    rewrite_level: int = 1,
    target: str = "greenhouse",
    apply_url: str = GREENHOUSE_URL,
    company: str = None,
    **values,
):
    """A tailored package awaiting review: a locked-in-waiting document, its
    hash, an empty answers plan and no claims. Returns the application id."""
    master_id = await add_master(user_id)
    content = b"tailored resume bytes " + uuid.uuid4().bytes
    async with db_session() as db:
        document = HunterDocument(
            id=uuid.uuid4(), user_id=user_id, kind="tailored_resume", parent_id=master_id, mime="application/pdf",
            filename="tailored.pdf", content=content, size_bytes=len(content),
            sha256=hashlib.sha256(content).hexdigest(), rewrite_level=rewrite_level,
            verification={"status": verification_status, "level": rewrite_level, "diff": []},
        )
        db.add(document)
        await db.commit()
        document_id = document.id
    defaults = {
        "document_id": document_id, "package_sha256": hashlib.sha256(document_id.bytes).hexdigest(),
        "rewrite_level": rewrite_level, "answers_plan": [], "unverified_claims": [], "apply_url": apply_url,
        "fit_score": 90,
    }
    defaults.update(values)
    return await make_application(
        user_id, status=status, target=target, company=company or f"Company {uuid.uuid4().hex[:6]}", **defaults
    )


async def events(application_id) -> list[tuple]:
    async with db_session() as db:
        return (
            await db.execute(
                select(
                    HunterApplicationEvent.event_type, HunterApplicationEvent.to_status,
                    HunterApplicationEvent.actor, HunterApplicationEvent.reason_code,
                )
                .where(HunterApplicationEvent.application_id == application_id)
                .order_by(HunterApplicationEvent.id)
            )
        ).all()


async def add_event(application_id, user_id, event_type="transition", *, created_at=None, **values) -> None:
    async with db_session() as db:
        db.add(HunterApplicationEvent(
            application_id=application_id, user_id=user_id, event_type=event_type,
            created_at=created_at or datetime.now(timezone.utc), **values,
        ))
        await db.commit()
