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
from sqlalchemy.exc import DBAPIError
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


# --- the database refuses the moves the worker must never make (review finding) ----------------


async def _refused(worker, statement: str, **params) -> bool:
    """True when the worker's UPDATE is refused with 42501 (insufficient_privilege)."""
    async with worker() as db:
        try:
            result = await db.execute(text(statement), params)
            await db.commit()
            return result.rowcount == 0 and False
        except DBAPIError as exc:
            await db.rollback()
            assert getattr(exc.orig, "sqlstate", None) == "42501", f"{statement!r} failed for another reason: {exc}"
            return True


async def _allowed(worker, statement: str, **params) -> bool:
    async with worker() as db:
        result = await db.execute(text(statement), params)
        await db.commit()
        return result.rowcount == 1


@pytest.mark.asyncio
async def test_the_worker_role_cannot_make_forbidden_moves():
    owner_engine, owner = _factory()
    worker_engine, worker = _factory(PG_ROLE or "hunter_worker")
    try:
        # Two users: only one application per user may be `submitting` at a time.
        user_id, other_id = await _seed(owner, users=2, rows_per_user=4)
        async with owner() as db:
            ids = (await db.execute(select(HunterApplication.id).where(HunterApplication.user_id == user_id)
                                    .order_by(HunterApplication.id))).scalars().all()
            forged = (await db.execute(select(HunterApplication.id).where(HunterApplication.user_id == other_id)
                                       .limit(1))).scalar_one()
            scheduled, ready, submitted, clicked, account_id = ids[0], ids[1], ids[2], ids[3], uuid.uuid4()
            await db.execute(text("UPDATE hunter.applications SET status='ready_for_review', approved_snapshot_sha256=NULL"
                                  " WHERE id=:id"), {"id": ready})
            await db.execute(text("UPDATE hunter.applications SET status='submitted', submitted_at=now() WHERE id=:id"),
                             {"id": submitted})
            await db.execute(text(
                "UPDATE hunter.applications SET status='submitting', lease_token='tok', lease_owner='w',"
                " lease_expires_at=now() + interval '1 hour', submit_clicked_at=now() WHERE id=:id"), {"id": clicked})
            await db.execute(text(
                "UPDATE hunter.applications SET status='submitting', lease_token='tok2', lease_owner='w',"
                " lease_expires_at=now() + interval '1 hour' WHERE id=:id"), {"id": forged})
            await db.execute(text(
                "INSERT INTO hunter.portal_accounts (id, user_id, vendor, portal_key, login_email, origin, state)"
                " VALUES (:id, :user_id, 'workday', 'acme:ext', 'a@example.com', 'bot_created', 'active')"),
                {"id": account_id, "user_id": user_id})
            await db.commit()

        # Never `submitted` - the broker alone records that.
        assert await _refused(
            worker, "UPDATE hunter.applications SET status='submitted', submitted_at=now() WHERE id=:id", id=clicked)
        assert await _refused(
            worker, "UPDATE hunter.applications SET status='submitted', submitted_at=now() WHERE id=:id", id=scheduled)
        # A submitted application cannot be put back for a second click.
        assert await _refused(
            worker, "UPDATE hunter.applications SET status='scheduled', scheduled_at=now() WHERE id=:id", id=submitted)
        # An unapproved application cannot be claimed, whatever lease the worker invents.
        assert await _refused(
            worker, "UPDATE hunter.applications SET status='submitting', lease_token='x',"
            " lease_expires_at=now() + interval '1 hour' WHERE id=:id", id=ready)
        assert await _refused(
            worker, "UPDATE hunter.applications SET status='scheduled' WHERE id=:id", id=ready)
        # Once the click is journaled the row cannot go back to scheduled ...
        assert await _refused(worker, "UPDATE hunter.applications SET status='scheduled' WHERE id=:id", id=clicked)
        # ... and the journal cannot be unwritten first (the two-statement route to a second click).
        async with owner() as db:
            await db.execute(text("UPDATE hunter.applications SET first_click_at=now(), attempt_count=2 WHERE id=:id"),
                             {"id": clicked})
            await db.commit()
        assert await _refused(
            worker, "UPDATE hunter.applications SET submit_clicked_at=NULL WHERE id=:id", id=clicked)
        assert await _refused(
            worker, "UPDATE hunter.applications SET submit_clicked_at=now() - interval '1 day' WHERE id=:id", id=clicked)
        assert await _refused(worker, "UPDATE hunter.applications SET first_click_at=NULL WHERE id=:id", id=clicked)
        # The click cannot be unwritten in the very statement that leaves `submitting` either: the next
        # transition's own check would otherwise never see it.
        assert await _refused(
            worker, "UPDATE hunter.applications SET status='awaiting_verification', submit_clicked_at=NULL,"
            " lease_token=NULL, lease_expires_at=NULL WHERE id=:id", id=clicked)
        assert await _refused(worker, "UPDATE hunter.applications SET attempt_count=0 WHERE id=:id", id=clicked)
        assert await _refused(
            worker, "UPDATE hunter.applications SET submit_clicked_at=NULL, first_click_at=NULL, attempt_count=0"
            " WHERE id=:id", id=clicked)
        # (Journaling a click that is not yet journaled is the legitimate write; `store.journal_click`
        # runs it under the role in the hardened-statements test below.)
        # A lease on a row cannot be swapped for another.
        assert await _refused(
            worker, "UPDATE hunter.applications SET lease_token='mine' WHERE id=:id", id=forged)
        # The lease and schedule of a row that is neither scheduled nor submitting are frozen ...
        assert await _refused(
            worker, "UPDATE hunter.applications SET lease_token='x', lease_expires_at=now() WHERE id=:id", id=submitted)
        # ... but the portal status columns a status check writes are not.
        assert await _allowed(
            worker, "UPDATE hunter.applications SET portal_status_raw='In review', portal_status_at=now() WHERE id=:id",
            id=submitted)
        # The moves the worker does make are allowed.
        assert await _allowed(worker, "UPDATE hunter.applications SET scheduled_at=now() WHERE id=:id", id=scheduled)
        assert await _allowed(
            worker, "UPDATE hunter.applications SET lease_expires_at=now() + interval '2 hours' WHERE id=:id", id=forged)
        # A question after the click would send the user back through an approval and a second click: the
        # broker refuses it, and so does the database for a worker that talks to it directly.
        assert await _refused(worker, "UPDATE hunter.applications SET status='needs_input' WHERE id=:id", id=clicked)
        assert await _allowed(
            worker, "UPDATE hunter.applications SET status='submit_uncertain' WHERE id=:id", id=clicked)
        assert await _allowed(
            worker, "UPDATE hunter.applications SET status='scheduled', lease_token=NULL, lease_owner=NULL,"
            " lease_expires_at=NULL WHERE id=:id", id=forged)
        assert await _allowed(
            worker, "UPDATE hunter.applications SET status='ready_for_review' WHERE id=:id", id=scheduled)

        # Portal accounts: the state only ever moves to needs_attention.
        assert await _refused(
            worker, "UPDATE hunter.portal_accounts SET state='awaiting_verification' WHERE id=:id", id=account_id)
        assert await _refused(worker, "UPDATE hunter.portal_accounts SET state='user_managed' WHERE id=:id", id=account_id)
        assert await _allowed(
            worker, "UPDATE hunter.portal_accounts SET lease_token='t', lease_expires_at=now() + interval '1 minute'"
            " WHERE id=:id", id=account_id)
        assert await _allowed(
            worker, "UPDATE hunter.portal_accounts SET state='needs_attention' WHERE id=:id", id=account_id)
        assert await _refused(worker, "UPDATE hunter.portal_accounts SET state='active' WHERE id=:id", id=account_id)

        # The owner (the API's role) is untouched by the guard.
        async with owner() as db:
            result = await db.execute(text("UPDATE hunter.applications SET status='submitted', submitted_at=now()"
                                           " WHERE id=:id"), {"id": ready})
            assert result.rowcount == 1
            await db.commit()
    finally:
        await owner_engine.dispose()
        await worker_engine.dispose()


# --- the hardening batch and S22b's account statements, under the role -----------------------


async def _account(owner, user_id, state: str, **flags) -> uuid.UUID:
    account_id = uuid.uuid4()
    async with owner() as db:
        await db.execute(text(
            "INSERT INTO hunter.portal_accounts (id, user_id, vendor, tenant_host, portal_key, login_email, origin,"
            " state, bot_access_enabled, status_checks_enabled, company_name)"
            " VALUES (:id, :user_id, 'workday', 'acme.wd5.myworkdayjobs.com', :key, 'a@example.com', 'bot_created',"
            " :state, :bot, :checks, 'Acme')"),
            {"id": account_id, "user_id": user_id, "key": f"acme:{account_id.hex}", "state": state,
             "bot": flags.get("bot", True), "checks": flags.get("checks", False)})
        await db.commit()
    return account_id


@pytest.mark.asyncio
async def test_the_worker_role_cannot_forge_ledger_rows_or_portal_suggestions():
    owner_engine, owner = _factory()
    worker_engine, worker = _factory(PG_ROLE or "hunter_worker")
    try:
        user_id, other_id = await _seed(owner, users=2, rows_per_user=3)
        account_id = uuid.uuid4()
        async with owner() as db:
            ids = (await db.execute(select(HunterApplication.id).where(HunterApplication.user_id == user_id)
                                    .order_by(HunterApplication.id))).scalars().all()
            other_app = (await db.execute(select(HunterApplication.id).where(HunterApplication.user_id == other_id)
                                          .limit(1))).scalar_one()
            portal_app, plain_app = ids[0], ids[1]
            await db.execute(text(
                "INSERT INTO hunter.portal_accounts (id, user_id, vendor, portal_key, login_email, origin, state)"
                " VALUES (:id, :user_id, 'workday', 'acme:ext', 'a@example.com', 'bot_created', 'active')"),
                {"id": account_id, "user_id": user_id})
            await db.execute(text(
                "UPDATE hunter.applications SET status='submitted', submitted_at=now(), portal_account_id=:a WHERE id=:id"),
                {"a": account_id, "id": portal_app})
            await db.execute(text("UPDATE hunter.applications SET status='submitted', submitted_at=now() WHERE id=:id"),
                             {"id": plain_app})
            await db.commit()

        event = ("INSERT INTO hunter.application_events (application_id, user_id, event_type, actor, created_at, updated_at)"
                 " VALUES (:app, :user, :type, :actor, now(), now())")
        # The ledger: the worker's own lease, click and transition events, for the user the application is.
        assert await _allowed(worker, event, app=portal_app, user=user_id, type="submit_clicked", actor="worker")
        assert await _refused(worker, event, app=portal_app, user=user_id, type="submit_clicked", actor="user")
        assert await _refused(worker, event, app=portal_app, user=user_id, type="auto_approved", actor="worker")
        assert await _refused(worker, event, app=other_app, user=user_id, type="transition", actor="worker")

        suggestion = (
            "INSERT INTO hunter.status_suggestions (id, user_id, application_id, source, source_ref, from_state, to_state,"
            " confidence, rule_id, status, created_at, updated_at) VALUES (gen_random_uuid(), :user, :app, :source, 'x',"
            " :from_state, :to_state, :confidence, 'portal_exact', :status, now(), now())"
        )
        good = {"user": user_id, "app": portal_app, "source": "portal", "from_state": "submitted",
                "to_state": "interviewing", "confidence": 1.00, "status": "pending"}
        assert await _allowed(worker, suggestion, **good)
        assert await _allowed(worker, suggestion, **{**good, "confidence": 0.60, "to_state": "rejected"})
        for bad in (
            {"to_state": "queued"},  # a state the scraper never means: it would re-arm the application
            {"to_state": "submitted"},
            {"source": "mail"},
            {"status": "auto_applied"},
            {"confidence": 0.99},
            {"confidence": None},  # `NULL NOT IN (...)` is NULL, which is no refusal unless named
            {"to_state": None},
            {"from_state": "responded"},  # not the state the application is in
            {"app": plain_app},  # no portal account behind it
            {"app": other_app},  # another user's application
        ):
            assert await _refused(worker, suggestion, **{**good, **bad}), bad
    finally:
        await owner_engine.dispose()
        await worker_engine.dispose()


@pytest.mark.asyncio
async def test_the_guard_functions_pin_their_search_path():
    owner_engine, owner = _factory()
    try:
        async with owner() as db:
            rows = (await db.execute(text(
                "SELECT p.proname, p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace"
                " WHERE n.nspname = 'hunter' AND p.proname LIKE 'guard_worker_%'"))).all()
        assert len(rows) == 4
        for name, config in rows:
            assert "search_path=pg_catalog, pg_temp" in (config or []), name
    finally:
        await owner_engine.dispose()


@pytest.mark.asyncio
async def test_hardened_and_account_statements_under_the_worker_role():
    owner_engine, owner = _factory()
    worker_engine, worker = _factory(PG_ROLE or "hunter_worker")
    try:
        (user_id,) = await _seed(owner, users=1, rows_per_user=2)
        earlier = utcnow() - timedelta(days=2)
        async with owner() as db:
            await db.execute(text("UPDATE hunter.applications SET submit_clicked_at=:t, first_click_at=:t"
                                  " WHERE user_id=:u"), {"t": earlier, "u": user_id})
            await db.commit()

        # 1. The claim clears an earlier attempt's click; first_click_at stays.
        job = await store.claim_next(worker, "w", 90, only_users=[user_id])
        async with owner() as db:
            row = await db.get(HunterApplication, job.subject_id)
        assert row.submit_clicked_at is None and row.first_click_at is not None
        # 4. SIGTERM before the click: back to scheduled, the attempt refunded.
        assert await store.release_for_shutdown(worker, job) is True
        async with owner() as db:
            row = await db.get(HunterApplication, job.subject_id, populate_existing=True)
        assert row.status == "scheduled" and row.attempt_count == 0

        # 2. The click journal moves the version; the Workday job ref is fenced.
        job = await store.claim_next(worker, "w", 90, only_users=[user_id])
        async with owner() as db:
            before = (await db.get(HunterApplication, job.subject_id)).version
        assert await store.record_job_ref(worker, job, "R-77") is True
        assert await store.journal_click(worker, job) is True
        async with owner() as db:
            row = await db.get(HunterApplication, job.subject_id, populate_existing=True)
        assert row.version == before + 1 and row.portal_job_ref == "R-77"
        assert await store.finish(worker, job, "submit_uncertain", reason="confirmation_missing") is True

        # S22b: every account kind is claimed, extended and released as the role.
        create = await _account(owner, user_id, "pending_creation")
        verify = await _account(owner, user_id, "awaiting_verification")
        status = await _account(owner, user_id, "active", checks=True)
        # R69: the worker only claims for a user with Workday automation on and a recent
        # consent; its SELECT grant on those three profile columns is part of what this proves.
        async with owner() as db:
            profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == user_id))
            profile.portal_automation = {"workday": {"enabled": True}}
            profile.portal_consent_version = "v"
            profile.portal_consent_at = utcnow()
            await db.commit()
        jobs = {}
        for kind, account_id in (("account_create", create), ("account_verify", verify), ("status_check", status)):
            jobs[kind] = await store.claim_account(worker, kind, "w", 90, only_users=[user_id])
            assert jobs[kind] is not None and jobs[kind].subject_id == account_id, kind
            assert await store.extend_lease(worker, jobs[kind], 90) is not None
        assert await store.release_account(worker, jobs["account_create"], state="needs_attention") is True
        assert await store.release_account(worker, jobs["account_verify"], hold_seconds=60) is True

        # R74: Candidate Home onto an application with the requisition id.
        async with owner() as db:
            await db.execute(text(
                "UPDATE hunter.applications SET status='submitted', submitted_at=now(), portal_account_id=:a,"
                " portal_job_ref='R-9', lease_token=NULL, lease_owner=NULL, lease_expires_at=NULL"
                " WHERE id=(SELECT id FROM hunter.applications WHERE user_id=:u AND status='scheduled' LIMIT 1)"),
                {"a": status, "u": user_id})
            await db.commit()
        counts = await store.record_portal_statuses(
            worker, jobs["status_check"], [{"ref": "R-9", "status": "Interview", "title": "x"}],
            lambda raw: "interviewing" if raw == "Interview" else None,
        )
        assert counts == {"exact": 1, "fuzzy": 0}
        assert await store.release_account(
            worker, jobs["status_check"], next_status_check_at=utcnow() + timedelta(hours=12)
        ) is True
        async with owner() as db:
            states = dict((await db.execute(text(
                "SELECT id, state FROM hunter.portal_accounts WHERE user_id=:u"), {"u": user_id})).all())
            suggestions = (await db.execute(text(
                "SELECT count(*) FROM hunter.status_suggestions WHERE user_id=:u AND source='portal'"),
                {"u": user_id})).scalar()
        assert states[create] == "needs_attention" and states[status] == "active" and suggestions == 1
    finally:
        await owner_engine.dispose()
        await worker_engine.dispose()


@pytest.mark.asyncio
async def test_the_worker_only_starts_as_the_confined_role():
    """The guards bind `current_user = 'hunter_worker'`: connected as the owner they would not fire."""
    from server.hunter_worker import db as worker_db

    owner_engine, owner = _factory()
    worker_engine, worker = _factory(PG_ROLE)
    try:
        assert "not 'hunter_worker'" in (await worker_db.confinement_problem(owner) or "")
        if PG_ROLE == "hunter_worker":
            assert await worker_db.confinement_problem(worker) is None
    finally:
        await owner_engine.dispose()
        await worker_engine.dispose()
