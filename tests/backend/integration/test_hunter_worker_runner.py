"""The worker loop with a fake adapter, the real store and the real broker
over a socket (R57, R58, R66-R68, R53)."""

import logging
from dataclasses import replace
from datetime import timedelta

import pytest
from sqlalchemy import select, update
from structlog.testing import capture_logs

from server.hunter_worker import store
from server.hunter_worker.adapters.base import Adapter, Manual, NeedsInput, Submitted, Uncertain
from server.hunter_worker.broker_client import BrokerClient
from server.hunter_worker.config import WorkerConfig
from server.hunter_worker.runner import Runner
from server.models.hunter import HunterApplication, HunterApplicationEvent
from tests.backend.hunter_helpers import db_session
from tests.backend.hunter_worker_helpers import (
    SECRET_ANSWER,
    add_profile,
    leased_application,
    running_broker,
    session_factory,
    staff,
)

CONFIG = WorkerConfig(database_url="sqlite+aiosqlite://", worker_id="test-worker", lease_seconds=90)


class FakeJob:
    page = None
    blocked = 0

    async def close(self):
        pass


class FakeBrowser:
    async def new_job(self, hosts, responder=None):
        return FakeJob()

    async def close(self):
        pass


class FakeAdapter(Adapter):
    vendor = "greenhouse"
    hosts = frozenset({"boards.greenhouse.io"})

    def __init__(self, outcome, *, click=True, before_click=None):
        self.outcome = outcome
        self.click = click
        self.before_click = before_click
        self.seen: dict = {}

    async def run(self, ctx):
        self.seen["profile"] = await ctx.profile_fields()
        self.seen["fields"] = await ctx.resolve_fields([
            {"ref": "why", "label": "Why do you want to work here?", "required": True},
        ])
        document = await ctx.document()
        if self.before_click is not None:
            await self.before_click()
        if self.click:
            await ctx.prepare_click()
            self.seen["clicked"] = True
        if callable(self.outcome):
            return self.outcome(document)
        return self.outcome


async def _claimed(async_client, **profile):
    account = await staff(async_client, "runner")
    await add_profile(account.user_id, **profile)
    application_id, _ = await leased_application(account.user_id, status="scheduled", scheduled_at=store.utcnow())
    job = await store.claim_next(session_factory, "test-worker", 90, only_users=[account.user_id])
    assert job is not None and job.subject_id == application_id
    return account, job


async def _run(job, adapter, path):
    client = BrokerClient(path)
    runner = Runner(CONFIG, session_factory, client, browser_factory=_fake_browser, adapter_for=lambda vendor: adapter)
    try:
        return await runner.run_application(job)
    finally:
        await client.close()


async def _fake_browser():
    return FakeBrowser()


async def _state(application_id):
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id, populate_existing=True)
        clicks = (await db.execute(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == application_id,
            HunterApplicationEvent.event_type == "submit_clicked",
        ))).scalars().all()
    return application, len(clicks)


def _proof(document):
    return {"method": "auto", "adapter": "greenhouse", "final_url_host": "boards.greenhouse.io",
            "final_url_path": "/acme/jobs/123/confirmation", "resume_sha256": document.sha256, "answers_count": 1}


@pytest.mark.asyncio
async def test_success_submits_through_the_broker(async_client):
    _account, job = await _claimed(async_client)
    adapter = FakeAdapter(lambda document: Submitted(_proof(document)))
    async with running_broker() as path:
        assert await _run(job, adapter, path) == "submitted"
    application, clicks = await _state(job.subject_id)
    assert application.status == "submitted" and application.submitted_via == "auto"
    assert application.first_click_at is not None and application.submit_clicked_at is not None and clicks == 1
    assert adapter.seen["fields"][0]["value"] == SECRET_ANSWER


@pytest.mark.asyncio
async def test_needs_input_goes_through_the_broker(async_client):
    _account, job = await _claimed(async_client)
    adapter = FakeAdapter(NeedsInput([{"label": "Security clearance?", "required": True}]), click=False)
    async with running_broker() as path:
        assert await _run(job, adapter, path) == "needs_input"
    application, clicks = await _state(job.subject_id)
    assert application.status == "needs_input" and application.approved_snapshot_sha256 is None and clicks == 0


@pytest.mark.asyncio
async def test_manual_hands_it_to_the_user(async_client):
    _account, job = await _claimed(async_client)
    async with running_broker() as path:
        assert await _run(job, FakeAdapter(Manual("captcha_present"), click=False), path) == "awaiting_submission"
    application, _ = await _state(job.subject_id)
    assert application.status == "awaiting_submission" and application.block_reason == "captcha_present"
    assert application.lease_token is None and application.lease_expires_at is None


@pytest.mark.asyncio
async def test_uncertain_after_the_click(async_client):
    _account, job = await _claimed(async_client)
    async with running_broker() as path:
        assert await _run(job, FakeAdapter(Uncertain()), path) == "submit_uncertain"
    application, clicks = await _state(job.subject_id)
    assert application.status == "submit_uncertain" and clicks == 1


@pytest.mark.asyncio
async def test_a_lost_lease_stops_before_the_click(async_client):
    _account, job = await _claimed(async_client)

    async def reaped():
        async with db_session() as db:
            await db.execute(update(HunterApplication).where(HunterApplication.id == job.subject_id)
                             .values(lease_token="taken-by-the-reaper"))
            await db.commit()

    adapter = FakeAdapter(Submitted({"method": "auto"}), before_click=reaped)
    async with running_broker() as path:
        assert await _run(job, adapter, path) == "stopped"
    application, clicks = await _state(job.subject_id)
    assert "clicked" not in adapter.seen and clicks == 0
    assert application.status == "submitting" and application.submit_clicked_at is None


@pytest.mark.asyncio
async def test_too_little_lease_left_stops_before_the_click(async_client):
    _account, job = await _claimed(async_client)
    # The heartbeat and the pre-click extension both fail: the journal refuses.
    job = replace(job)
    adapter = FakeAdapter(Submitted({"method": "auto"}))
    original = store.extend_lease

    async def no_extension(factory, job_, seconds, now=None):
        return job_.lease_expires_at

    async with running_broker() as path:
        async with db_session() as db:
            await db.execute(update(HunterApplication).where(HunterApplication.id == job.subject_id)
                             .values(lease_expires_at=store.utcnow() + store.CLICK_MIN_REMAINING / 2))
            await db.commit()
        store.extend_lease = no_extension
        try:
            assert await _run(job, adapter, path) == "stopped"
        finally:
            store.extend_lease = original
    _application, clicks = await _state(job.subject_id)
    assert clicks == 0 and "clicked" not in adapter.seen


@pytest.mark.asyncio
async def test_logs_carry_no_secret(async_client, caplog):
    _account, job = await _claimed(async_client)
    adapter = FakeAdapter(lambda document: Submitted(_proof(document)))
    # INFO, as `__main__` configures it: the database driver's own DEBUG trace
    # echoes SQL parameters and is never enabled in the worker.
    caplog.set_level(logging.INFO)
    async with running_broker() as path:
        with capture_logs() as broker_logs:
            assert await _run(job, adapter, path) == "submitted"
    text = caplog.text + repr(broker_logs)
    for secret in (SECRET_ANSWER, job.lease_token, "?token", "+15125550100"):
        assert secret not in text
    assert any(entry.get("event") == "hunter_broker_op" for entry in broker_logs)


@pytest.mark.asyncio
async def test_run_once_scopes_claim_to_only_users(async_client):
    other = await staff(async_client, "runner-other")
    await add_profile(other.user_id)
    older_id, _ = await leased_application(
        other.user_id, status="scheduled", scheduled_at=store.utcnow() - timedelta(hours=1),
    )
    account = await staff(async_client, "runner-scoped")
    await add_profile(account.user_id)
    target_id, _ = await leased_application(
        account.user_id, status="scheduled", scheduled_at=store.utcnow(),
    )
    adapter = FakeAdapter(lambda document: Submitted(_proof(document)))
    async with running_broker() as path:
        client = BrokerClient(path)
        runner = Runner(
            CONFIG, session_factory, client, browser_factory=_fake_browser,
            adapter_for=lambda vendor: adapter, only_users=[account.user_id],
        )
        try:
            assert await runner.run_once() == "application"
        finally:
            await client.close()
    older, _ = await _state(older_id)
    target, clicks = await _state(target_id)
    assert older.status == "scheduled"
    assert target.status == "submitted" and target.submitted_via == "auto" and clicks == 1
    assert target.submitted_answers_ciphertext is not None
