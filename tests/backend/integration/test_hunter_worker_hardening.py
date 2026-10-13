"""The worker hardening batch: stale clicks, the reaper race, retried
completion, SIGTERM, liveness during a job, heartbeat cancellation and the
portal wiring (review #1, #9-#11, #22, #23; S22b's gap)."""

import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from server.hunter_worker import runner as runner_module
from server.hunter_worker import store
from server.hunter_worker.adapters.base import Adapter, Manual, StopJob, Submitted
from server.hunter_worker.broker_client import BrokerError
from server.hunter_worker.config import WorkerConfig
from server.hunter_worker.runner import Runner
from server.models.hunter import HunterApplication, HunterApplicationEvent
from tests.backend.hunter_helpers import db_session
from tests.backend.hunter_worker_helpers import add_profile, leased_application, session_factory, staff


def _config(**values) -> WorkerConfig:
    return WorkerConfig(**{"database_url": "sqlite+aiosqlite://", "worker_id": "test-worker", "lease_seconds": 90,
                           **values})


class FakeBroker:
    """The broker's client, scripted: `complete` lists what each
    `complete_submission` call does (an exception to raise, or None)."""

    def __init__(self, complete=(), portal_error=None):
        self.complete = list(complete)
        self.portal_error = portal_error
        self.calls: list = []

    async def ping(self, worker_id, version):
        self.calls.append(("ping",))

    async def profile_fields(self, subject, token):
        return {"first_name": "Ada"}

    async def resolve_fields(self, subject, token, fields):
        return []

    async def pre_click(self, subject, token, document_sha256=None):
        self.calls.append(("pre_click",))
        return {"ok": True}

    async def complete_submission(self, subject, token, proof):
        self.calls.append(("complete_submission",))
        outcome = self.complete.pop(0) if self.complete else None
        if outcome is not None:
            raise outcome
        return {"status": "submitted"}

    async def portal_credentials(self, subject, token, purpose, origin):
        self.calls.append(("portal_credentials", subject, token, purpose, origin))
        if self.portal_error is not None:
            raise self.portal_error
        return {"password": "x"}

    async def portal_login_result(self, subject, token, ok):
        self.calls.append(("portal_login_result", subject, token, ok))
        return {"ok": True}

    def count(self, op):
        return sum(1 for call in self.calls if call[0] == op)


class FakeJob:
    page = None

    async def close(self):
        pass


class FakeBrowser:
    async def new_job(self, hosts, responder=None):
        return FakeJob()

    async def close(self):
        pass


async def _fake_browser():
    return FakeBrowser()


class ScriptedAdapter(Adapter):
    vendor = "greenhouse"
    hosts = frozenset({"boards.greenhouse.io"})

    def __init__(self, *, before_click=0.0, after_click=0.0, click=True, outcome=None):
        self.before_click, self.after_click, self.click = before_click, after_click, click
        self.outcome = outcome or Submitted({"method": "auto"})
        self.clicked = False
        self.cancelled = False

    async def run(self, ctx):
        try:
            await ctx.document()
            await asyncio.sleep(self.before_click)
            if self.click:
                await ctx.prepare_click()
                self.clicked = True
            await asyncio.sleep(self.after_click)
            return self.outcome
        except asyncio.CancelledError:
            self.cancelled = True
            raise


async def _claim(async_client, **application):
    account = await staff(async_client, "hardening")
    await add_profile(account.user_id)
    application_id, _ = await leased_application(
        account.user_id, status="scheduled", scheduled_at=store.utcnow(), **application
    )
    job = await store.claim_next(session_factory, "test-worker", 90, only_users=[account.user_id])
    assert job is not None and job.subject_id == application_id
    return job


async def _row(application_id) -> HunterApplication:
    async with db_session() as db:
        return await db.get(HunterApplication, application_id, populate_existing=True)


async def _clicks(application_id) -> int:
    async with db_session() as db:
        return len((await db.execute(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == application_id,
            HunterApplicationEvent.event_type == "submit_clicked",
        ))).scalars().all())


def _runner(broker, adapter, **config):
    return Runner(_config(**config), session_factory, broker, browser_factory=_fake_browser,
                  adapter_for=lambda vendor: adapter)


# --- 1. a stale click timestamp ---------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_claim_clears_an_earlier_attempts_click(async_client):
    earlier = store.utcnow() - timedelta(days=2)
    job = await _claim(async_client, submit_clicked_at=earlier, first_click_at=earlier)
    row = await _row(job.subject_id)
    assert row.submit_clicked_at is None
    assert abs((store._utc(row.first_click_at) - earlier).total_seconds()) < 1


# --- 2. the reaper race ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_journaling_the_click_moves_the_version(async_client):
    job = await _claim(async_client)
    before = (await _row(job.subject_id)).version
    assert await store.journal_click(session_factory, job) is True
    assert (await _row(job.subject_id)).version == before + 1
    # The reaper's compare-and-set, read before the click, now finds nothing.
    async with db_session() as db:
        result = await db.execute(
            update(HunterApplication)
            .where(HunterApplication.id == job.subject_id, HunterApplication.status == "submitting",
                   HunterApplication.version == before)
            .values(status="scheduled").execution_options(synchronize_session=False)
        )
        await db.commit()
    assert result.rowcount == 0
    # The worker's own fenced writes do not depend on the version.
    assert await store.extend_lease(session_factory, job, 90) is not None
    assert await store.finish(session_factory, job, "submit_uncertain", reason="confirmation_missing") is True


# --- 3. complete_submission is retried --------------------------------------------------------


@pytest.fixture
def fast_retry(monkeypatch):
    monkeypatch.setattr(runner_module, "COMPLETE_BACKOFF_SECONDS", 0.01)
    monkeypatch.setattr(runner_module, "COMPLETE_RETRY_SECONDS", 0.5)


@pytest.mark.asyncio
async def test_a_transient_completion_failure_is_retried(async_client, fast_retry):
    job = await _claim(async_client)
    broker = FakeBroker(complete=[BrokerError("unavailable"), BrokerError("internal_error")])
    assert await _runner(broker, ScriptedAdapter()).run_application(job) == "submitted"
    assert broker.count("complete_submission") == 3


@pytest.mark.asyncio
async def test_a_broker_that_never_recovers_ends_uncertain(async_client, fast_retry):
    job = await _claim(async_client)
    broker = FakeBroker(complete=[BrokerError("unavailable")] * 1000)
    assert await _runner(broker, ScriptedAdapter()).run_application(job) == "submit_uncertain"
    assert broker.count("complete_submission") > 2
    assert (await _row(job.subject_id)).status == "submit_uncertain"


@pytest.mark.asyncio
async def test_a_stop_code_is_not_retried(async_client, fast_retry):
    job = await _claim(async_client)
    broker = FakeBroker(complete=[BrokerError("paused")] * 5)
    assert await _runner(broker, ScriptedAdapter()).run_application(job) == "submit_uncertain"
    assert broker.count("complete_submission") == 1


@pytest.mark.asyncio
async def test_a_completion_cannot_outlast_the_stop_budget(async_client, monkeypatch):
    """SIGTERM mid-job with the broker unreachable: the retry window shrinks to what is left of the stop
    budget, so the worker settles `submit_uncertain` itself instead of being SIGKILLed mid-retry."""
    monkeypatch.setattr(runner_module, "COMPLETE_BACKOFF_SECONDS", 0.05)
    monkeypatch.setattr(runner_module, "COMPLETE_RETRY_SECONDS", 120.0)  # would run for minutes ...
    monkeypatch.setattr(runner_module, "STOP_BUDGET_SECONDS", 2.0)  # ... but the stop budget is 2 s
    job = await _claim(async_client)
    broker = FakeBroker(complete=[BrokerError("unavailable")] * 100000)
    broker.call_timeout = 0.5
    runner = _runner(broker, ScriptedAdapter(after_click=0.6), shutdown_grace_seconds=10)
    stopper = asyncio.ensure_future(_stop_after(runner, 0.2))
    started = asyncio.get_running_loop().time()
    assert await runner.run_application(job) == "submit_uncertain"
    await stopper
    assert asyncio.get_running_loop().time() - started < 6
    assert broker.count("complete_submission") >= 1
    assert (await _row(job.subject_id)).status == "submit_uncertain"


def test_the_shutdown_grace_cannot_exceed_what_the_unit_allows():
    from server.hunter_worker import config as worker_config

    base = {"DATABASE_URL": "sqlite+aiosqlite://", "HUNTER_BROKER_SOCKET": "/run/x.sock"}
    assert worker_config.load({**base}).shutdown_grace_seconds == 60
    assert worker_config.load({**base, "HUNTER_SHUTDOWN_GRACE_SECONDS": "600"}).shutdown_grace_seconds == 60
    assert worker_config.load({**base, "HUNTER_SHUTDOWN_GRACE_SECONDS": "20"}).shutdown_grace_seconds == 20
    assert runner_module.STOP_BUDGET_SECONDS < 120  # the unit's TimeoutStopSec


# --- 4. SIGTERM -------------------------------------------------------------------------------


async def _stop_after(runner: Runner, seconds: float):
    await asyncio.sleep(seconds)
    runner._stop.set()


@pytest.mark.asyncio
async def test_sigterm_before_the_click_hands_the_job_back(async_client):
    job = await _claim(async_client)
    adapter = ScriptedAdapter(before_click=30)
    runner = _runner(FakeBroker(), adapter)
    stopper = asyncio.ensure_future(_stop_after(runner, 0.2))
    started = asyncio.get_running_loop().time()
    assert await runner.run_application(job) == "scheduled"
    await stopper
    assert asyncio.get_running_loop().time() - started < 5
    assert adapter.cancelled and not adapter.clicked
    row = await _row(job.subject_id)
    assert row.status == "scheduled" and row.attempt_count == 0 and row.block_reason is None
    assert row.lease_token is None and await _clicks(job.subject_id) == 0
    # And nothing more is claimed once stopping.
    assert await runner.run_once() is None


@pytest.mark.asyncio
async def test_sigterm_after_the_click_waits_for_the_result(async_client):
    job = await _claim(async_client)
    broker = FakeBroker()
    adapter = ScriptedAdapter(after_click=0.6)
    runner = _runner(broker, adapter, shutdown_grace_seconds=10)
    stopper = asyncio.ensure_future(_stop_after(runner, 0.2))
    assert await runner.run_application(job) == "submitted"
    await stopper
    assert adapter.clicked and not adapter.cancelled and broker.count("complete_submission") == 1


@pytest.mark.asyncio
async def test_sigterm_after_the_click_gives_up_after_the_grace(async_client):
    job = await _claim(async_client)
    adapter = ScriptedAdapter(after_click=30)
    runner = _runner(FakeBroker(), adapter, shutdown_grace_seconds=1)
    stopper = asyncio.ensure_future(_stop_after(runner, 0.2))
    assert await runner.run_application(job) == "submit_uncertain"
    await stopper
    assert adapter.clicked and adapter.cancelled
    assert (await _row(job.subject_id)).status == "submit_uncertain"


class SlowAdapter(ScriptedAdapter):
    """An adapter whose job budget is a fraction of a second (R65)."""

    job_timeout_seconds = 0.4


@pytest.mark.asyncio
async def test_a_job_that_outruns_its_budget_before_the_click_is_retried_as_page_timeout(async_client):
    job = await _claim(async_client)
    adapter = SlowAdapter(before_click=30)
    runner = _runner(FakeBroker(), adapter, code_wait_seconds=0)
    started = asyncio.get_running_loop().time()
    assert await runner.run_application(job) == "scheduled"
    assert asyncio.get_running_loop().time() - started < 10
    assert adapter.cancelled and not adapter.clicked
    row = await _row(job.subject_id)
    assert row.status == "scheduled" and row.block_reason == "page_timeout" and row.lease_token is None


@pytest.mark.asyncio
async def test_a_job_that_outruns_its_budget_after_the_click_is_uncertain_never_retried(async_client):
    job = await _claim(async_client)
    adapter = SlowAdapter(after_click=30)
    runner = _runner(FakeBroker(), adapter, code_wait_seconds=0)
    assert await runner.run_application(job) == "submit_uncertain"
    assert adapter.clicked and adapter.cancelled
    assert (await _row(job.subject_id)).status == "submit_uncertain"
    assert await _clicks(job.subject_id) == 1


@pytest.mark.asyncio
async def test_the_code_wait_is_part_of_the_job_budget(async_client):
    """A post-submit code may take `code_wait_seconds`: the budget is the adapter's plus that."""
    job = await _claim(async_client)
    adapter = SlowAdapter(after_click=1.2)  # past 0.4 s, inside 0.4 + 5
    runner = _runner(FakeBroker(), adapter, code_wait_seconds=5)
    assert await runner.run_application(job) == "submitted"
    assert not adapter.cancelled


# --- 7, 8. the heartbeat ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_heartbeat_pings_during_a_long_job(async_client, monkeypatch):
    monkeypatch.setattr(runner_module, "PING_INTERVAL_SECONDS", 0)
    job = await _claim(async_client)
    broker = FakeBroker()
    adapter = ScriptedAdapter(before_click=1.6, click=False, outcome=Manual("captcha_present"))
    assert await _runner(broker, adapter, lease_seconds=3).run_application(job) == "awaiting_submission"
    assert broker.count("ping") >= 1


@pytest.mark.asyncio
async def test_a_heartbeat_that_loses_the_lease_cancels_before_the_click(async_client):
    job = await _claim(async_client)
    async with db_session() as db:
        await db.execute(update(HunterApplication).where(HunterApplication.id == job.subject_id)
                         .values(lease_token="taken-by-the-reaper"))
        await db.commit()
    broker = FakeBroker()
    adapter = ScriptedAdapter(before_click=30)
    started = asyncio.get_running_loop().time()
    assert await _runner(broker, adapter, lease_seconds=3).run_application(job) == "stopped"
    assert asyncio.get_running_loop().time() - started < 10
    assert adapter.cancelled and not adapter.clicked and broker.count("pre_click") == 0
    assert await _clicks(job.subject_id) == 0


# --- 10. the portal callables ---------------------------------------------------------------


def _portal_job() -> store.Job:
    return store.Job(
        kind="application", subject_id="00000000-0000-0000-0000-000000000001", user_id="u", lease_token="tok",
        lease_expires_at=store.utcnow() + timedelta(seconds=90),
        apply_url="https://acme.wd5.myworkdayjobs.com/en-US/careers/job/1", executor="portal_bot",
    )


@pytest.mark.asyncio
async def test_portal_callables_reach_the_broker_and_the_store(monkeypatch):
    recorded = []

    async def record_job_ref(factory, job, ref):
        recorded.append((job.lease_token, ref))
        return True

    monkeypatch.setattr(store, "record_job_ref", record_job_ref)
    broker = FakeBroker()
    runner = Runner(_config(portal_consent_sha256=frozenset({"a" * 64})), session_factory, broker)
    job, lost = _portal_job(), asyncio.Event()
    ctx = runner._context(job, "workday", FakeJob(), lost)
    origin = "https://acme.wd5.myworkdayjobs.com"
    assert await ctx.portal_credentials("login", origin) == {"password": "x"}
    assert broker.calls[-1] == ("portal_credentials", job.subject, "tok", "login", origin)
    await ctx.portal_login_result(True)
    assert broker.calls[-1] == ("portal_login_result", job.subject, "tok", True)
    assert await ctx.record_job_ref("R-1234") is True and recorded == [("tok", "R-1234")]
    assert ctx.consent_sha256 == frozenset({"a" * 64})

    # A lost lease stops credentials and the job ref, never the login report.
    lost.set()
    with pytest.raises(StopJob):
        await ctx.portal_credentials("login", origin)
    with pytest.raises(StopJob):
        await ctx.record_job_ref("R-1")
    await ctx.portal_login_result(False)
    assert broker.calls[-1] == ("portal_login_result", job.subject, "tok", False)


@pytest.mark.asyncio
async def test_a_portal_stop_code_stops_the_job():
    broker = FakeBroker(portal_error=BrokerError("not_staff"))
    runner = Runner(_config(), session_factory, broker)
    ctx = runner._context(_portal_job(), "workday", FakeJob(), asyncio.Event())
    with pytest.raises(StopJob) as stopped:
        await ctx.portal_credentials("create", "https://acme.wd5.myworkdayjobs.com")
    assert stopped.value.reason == "not_staff"


def test_a_form_job_gets_no_portal_callables():
    runner = Runner(_config(), session_factory, FakeBroker())
    job = _portal_job()
    job.apply_url = "https://boards.greenhouse.io/acme/jobs/1"
    ctx = runner._context(job, "greenhouse", FakeJob(), asyncio.Event())
    assert ctx.portal_credentials is None and ctx.portal_login_result is None
