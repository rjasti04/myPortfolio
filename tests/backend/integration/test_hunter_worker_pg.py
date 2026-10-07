"""The claim race under PostgreSQL's real row locks (R57), as the worker's role.

Optional: skipped unless `HUNTER_TEST_PG_URL` names a migrated scratch
database (`alembic upgrade head`). `HUNTER_TEST_PG_ROLE` (for example
`hunter_worker`) makes every worker statement run under `SET ROLE`, which
proves the role's grants (R50) cover what `server/hunter_worker/store.py`
issues; the connecting user must be a member of that role. Seeding uses the
connecting user's own privileges.
"""

import asyncio
import hashlib
import os
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import event, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from server.hunter_worker import store
from server.models.hunter import HunterApplication, HunterDocument, HunterProfile
from server.services.hunter.common import utcnow

PG_URL = os.getenv("HUNTER_TEST_PG_URL")
PG_ROLE = os.getenv("HUNTER_TEST_PG_ROLE")
pytestmark = pytest.mark.skipif(not PG_URL, reason="HUNTER_TEST_PG_URL is not set")


def _factory(role=None):
    engine = create_async_engine(PG_URL, poolclass=NullPool)
    if role:
        @event.listens_for(engine.sync_engine, "connect")
        def _set_role(dbapi_connection, _record):
            cursor = dbapi_connection.cursor()
            cursor.execute(f'SET ROLE "{role}"')
            cursor.close()
    return engine, async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


async def _seed(factory, users: int, rows_per_user: int):
    ids = []
    async with factory() as db:
        for _ in range(users):
            user_id = uuid.uuid4()
            await db.execute(text(
                "INSERT INTO users (id, email, hashed_password, is_active, created_at, failed_login_attempts,"
                " is_totp_enabled, totp_failed_attempts) VALUES (:id, :email, 'x', true, now(), 0, false, 0)"
            ), {"id": user_id, "email": f"{user_id.hex[:12]}@example.com"})
            db.add(HunterProfile(
                id=uuid.uuid4(), user_id=user_id, contact_email="a@example.com", pace_active_start_min=0,
                pace_active_end_min=1440, pace_active_days=127, pace_min_interval_minutes=15, pace_max_per_day=25,
                per_company_cap_30d=5, max_open_per_company=10,
            ))
            await db.flush()
            master_id, document_id = uuid.uuid4(), uuid.uuid4()
            db.add(HunterDocument(id=master_id, user_id=user_id, kind="master_resume", mime="application/pdf",
                                  filename="m.pdf", content=b"m", size_bytes=1, sha256=hashlib.sha256(b"m").hexdigest()))
            await db.flush()
            db.add(HunterDocument(id=document_id, user_id=user_id, kind="tailored_resume", parent_id=master_id,
                                  mime="application/pdf", filename="r.pdf", content=b"r", size_bytes=1,
                                  sha256=hashlib.sha256(b"r").hexdigest(), locked_at=utcnow()))
            await db.flush()
            for _ in range(rows_per_user):
                application_id = uuid.uuid4()
                await db.execute(text(
                    "INSERT INTO hunter.postings (id, user_id, canonical_key, source, target)"
                    " VALUES (:id, :user_id, :key, 'link', 'greenhouse')"
                ), {"id": application_id, "user_id": user_id, "key": f"url:{application_id.hex}"})
                db.add(HunterApplication(
                    id=application_id, user_id=user_id, posting_id=application_id, status="scheduled",
                    target="greenhouse", apply_url="https://boards.greenhouse.io/acme/jobs/1",
                    company_key=f"c-{application_id.hex[:8]}", document_id=document_id,
                    approved_snapshot_sha256="0" * 64, approved_by="user",
                    scheduled_at=utcnow() - timedelta(minutes=1), version=1,
                ))
            ids.append(user_id)
        await db.commit()
    return ids


@pytest.mark.asyncio
async def test_skip_locked_claim_race_under_the_worker_role():
    owner_engine, owner = _factory()
    worker_engine, worker = _factory(PG_ROLE)
    try:
        users = await _seed(owner, users=3, rows_per_user=2)
        jobs = await asyncio.gather(*(
            store.claim_next(worker, f"w{i}", 90, only_users=users) for i in range(6)
        ))
        winners = [job for job in jobs if job is not None]
        assert sorted(str(job.user_id) for job in winners) == sorted(str(user) for user in users)
        async with owner() as db:
            submitting = (await db.execute(select(HunterApplication.user_id).where(
                HunterApplication.user_id.in_(users), HunterApplication.status == "submitting"))).scalars().all()
        assert sorted(map(str, submitting)) == sorted(map(str, users))
        # Every other statement the worker issues, under the same role.
        job = winners[0]
        assert await store.extend_lease(worker, job, 90) is not None
        document = await store.read_document(worker, job)
        assert document is not None and document.locked
        assert await store.read_posting(worker, job) is not None
        assert await store.journal_click(worker, job) is True
        assert await store.finish(worker, job, "submit_uncertain", reason="confirmation_missing") is True
        assert await store.finish(worker, winners[1], "awaiting_submission", reason="captcha_present") is True
        assert await store.retry_later(worker, winners[2], "page_timeout") == "scheduled"
    finally:
        await owner_engine.dispose()
        await worker_engine.dispose()
