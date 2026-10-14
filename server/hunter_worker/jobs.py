"""Workday's account jobs (R70, R71, R74), registered after the application job.

Each claims one `portal_accounts` row under its own lease (`store.claim_account`)
and only while the operator's `HUNTER_PORTAL_AUTOMATION_ENABLED` is on; the
broker re-checks the rest of R69 on every op that releases something.

- `account_create`: a `pending_creation` account with bot access. The tenant's
  create-account form is filled with `portal_credentials(purpose='create')`,
  and its consent box is ticked only when the normalised text's hash is
  reviewed (`portal_consent`); otherwise the account becomes `needs_attention`
  (`consent_text_unrecognised`) and no credential is even asked for. Success is
  `portal_account_created`, which makes it `awaiting_verification`.
- `account_verify`: asks `mail_code` for the verification link. None yet holds
  the lease for 60 s so the account is not polled sooner; a link on the
  tenant's own host is opened through the guard, then `portal_account_verified`.
- `status_check`: an `active` account due a check. One login (R72, reported on
  every path by `workday.sign_in`), Candidate Home, the matches
  (`store.record_portal_statuses`), and the next check a fixed
  `HUNTER_PORTAL_STATUS_INTERVAL_HOURS` later - with or without a login.

A job that fails closed leaves the account `needs_attention` for the user; one
that hits something transient holds the lease for ten minutes. The worker
records no reason on the account (it has no column it may write for one); the
log carries the code. Logs carry ids and codes only - never a credential, a
link, an email or page text.
"""

import asyncio
import logging
from datetime import timedelta
from typing import Any, Awaitable, Callable, Optional

from server.hunter_worker import browser as browser_module
from server.hunter_worker import portal_consent, portal_status, store
from server.hunter_worker.adapters import workday
from server.hunter_worker.adapters.base import StopJob
from server.hunter_worker.broker_client import BrokerError
from server.hunter_worker.runner import JobKind, Runner, register_job_kind

log = logging.getLogger("hunter_worker")

VERIFY_POLL_SECONDS = 60
FAILURE_HOLD_SECONDS = 600


class _Session:
    """One account job's lease guard and its browser page, opened on first use
    with the tenant's host alone allowed."""

    def __init__(self, runner: Runner, job: store.Job, lost: asyncio.Event):
        self.runner = runner
        self.job = job
        self.lost = lost
        self.browser_job: Any = None
        self.host = ((job.account or {}).get("tenant_host") or "").lower()
        self.origin = workday.tenant_origin(self.host)
        self.base = workday.account_base(job.account or {})

    async def page(self) -> Any:
        if self.browser_job is None:
            browser = await self.runner.browser()
            self.browser_job = await browser.new_job(workday.hosts_for_tenant(self.host))
        return self.browser_job.page

    def broker(self, op: str) -> Callable[..., Awaitable[Any]]:
        """A broker op bound to this job's subject and lease, refusing once the
        lease is lost and raising `StopJob` on a stop code."""
        call = getattr(self.runner.broker, op)

        async def bound(*args):
            return await call(self.job.subject, self.job.lease_token, *args)

        return self.runner._guarded(self.lost, bound)

    async def report_login(self, ok: bool) -> Any:
        # Reported even after a lost lease: the attempt is spent either way.
        return await self.runner.broker.portal_login_result(self.job.subject, self.job.lease_token, ok)

    async def close(self) -> None:
        if self.browser_job is not None:
            await self.browser_job.close()


async def _hold(runner: Runner, job: store.Job, reason: str, seconds: int = FAILURE_HOLD_SECONDS) -> str:
    log.info("hunter_worker_account_held subject=%s kind=%s reason=%s", job.subject_id, job.kind, reason)
    await store.release_account(runner.session_factory, job, hold_seconds=seconds)
    return "held"


async def _attention(runner: Runner, job: store.Job, reason: str) -> str:
    log.info("hunter_worker_account_attention subject=%s kind=%s reason=%s", job.subject_id, job.kind, reason)
    await store.release_account(runner.session_factory, job, state="needs_attention")
    return "needs_attention"


async def _run(runner: Runner, job: store.Job, body: Callable[[_Session], Awaitable[str]]) -> str:
    lost = asyncio.Event()
    heartbeat = asyncio.ensure_future(runner._heartbeat(job, lost))
    session = _Session(runner, job, lost)
    try:
        if not workday.is_tenant_host(session.host) or session.base is None:
            return await _attention(runner, job, "form_changed")
        task = asyncio.ensure_future(body(session))
        watcher = asyncio.ensure_future(lost.wait())
        # SIGTERM: an account job has no click to protect, so it stops at once.
        stopping = asyncio.ensure_future(runner._stop.wait())
        try:
            done, _ = await asyncio.wait(
                {task, watcher, stopping}, timeout=browser_module.WORKDAY_JOB_TIMEOUT_SECONDS,
                return_when=asyncio.FIRST_COMPLETED,
            )
        finally:
            watcher.cancel()
            stopping.cancel()
        if task not in done:
            task.cancel()
            try:
                await task
            except BaseException:  # noqa: BLE001 - the cancelled run's own error is not the outcome
                pass
            if lost.is_set():
                raise StopJob("lease_lost")
            if runner._stop.is_set():
                await store.release_account(runner.session_factory, job)
                return "shutdown"
            return await _hold(runner, job, "page_timeout")
        return task.result()
    except StopJob as stop:
        # Not ours any more, or the API said stop: the lease simply runs out.
        log.info("hunter_worker_job_stopped subject=%s reason=%s", job.subject_id, stop.reason)
        return "stopped"
    except BrokerError as exc:
        if exc.stop:
            log.info("hunter_worker_job_stopped subject=%s reason=%s", job.subject_id, exc.code)
            return "stopped"
        return await _hold(runner, job, exc.code)
    except Exception as exc:  # noqa: BLE001 - one bad page ends this job, not the worker
        log.warning("hunter_worker_account_job_failed subject=%s error=%s", job.subject_id, type(exc).__name__)
        return await _hold(runner, job, "adapter_error")
    finally:
        heartbeat.cancel()
        await session.close()


# --- account_create (R70) -----------------------------------------------------------------


async def _create(session: _Session) -> str:
    runner, job = session.runner, session.job
    credentials = session.broker("portal_credentials")
    created = session.broker("portal_account_created")
    fields_used = ["email", "password", "verify_password"]

    async def journal(consent_hash: Optional[str]) -> None:
        # Before the click: from there the account may exist, so its password is
        # promoted and the account waits for the verification mail, whatever the
        # page does next.
        await created({
            "consent_text_sha256": consent_hash,
            "fields_used": fields_used + (["consent"] if consent_hash else []),
        })

    reason, _ = await workday.create_account(
        await session.page(), session.origin, session.base,
        lambda: credentials("create", session.origin),
        portal_consent.KNOWN_CONSENT_SHA256 | runner.config.portal_consent_sha256,
        journal=journal,
    )
    if reason is not None:
        return await _attention(runner, job, reason)
    await store.release_account(runner.session_factory, job)
    return "awaiting_verification"


# --- account_verify (R71) -----------------------------------------------------------------


async def _verify(session: _Session) -> str:
    runner, job = session.runner, session.job
    try:
        reply = await session.broker("mail_code")("link", session.host)
    except BrokerError as exc:
        # Not a stop code (the guard raised those): no usable link yet.
        log.info("hunter_worker_verify_waiting subject=%s code=%s", job.subject_id, exc.code)
        reply = None
    link = (reply or {}).get("value") if (reply or {}).get("found") else None
    if not isinstance(link, str) or not link:
        return await _hold(runner, job, "no_code_yet", VERIFY_POLL_SECONDS)
    if workday.origin_of(link) != session.origin:
        return await _attention(runner, job, "code_host_mismatch")
    if not await workday.verify_link(await session.page(), session.origin, link):
        # The link is consumed; the user finishes the verification.
        return await _attention(runner, job, "verification_failed")
    await session.broker("portal_account_verified")()
    await store.release_account(runner.session_factory, job)
    return "active"


# --- status_check (R74) -------------------------------------------------------------------


async def _status(session: _Session) -> str:
    runner, job = session.runner, session.job
    next_check = store.utcnow() + timedelta(hours=runner.config.portal_status_interval_hours)
    credentials = session.broker("portal_credentials")
    page = await session.page()
    await page.goto(session.base + "/login", wait_until="domcontentloaded")
    reason = await workday.sign_in(
        page, session.origin, lambda: credentials("login", session.origin), session.report_login,
        signed_in=(workday.HOME,), log=log,
    )
    if reason is None:
        rows = await workday.read_candidate_home(page, session.base)
        if rows is None:
            reason = "form_changed"
        else:
            counts = await store.record_portal_statuses(runner.session_factory, job, rows, portal_status.to_state)
            log.info("hunter_worker_status_checked subject=%s rows=%d exact=%d fuzzy=%d",
                     job.subject_id, len(rows), counts["exact"], counts["fuzzy"])
    await store.release_account(runner.session_factory, job, next_status_check_at=next_check)
    return reason or "checked"


# --- registration -------------------------------------------------------------------------


def _claim(kind: str):
    async def claim(runner: Runner) -> Optional[store.Job]:
        config = runner.config
        if not config.portal_automation_enabled:
            return None
        return await store.claim_account(runner.session_factory, kind, config.worker_id, config.lease_seconds)

    return claim


BODIES: dict[str, Callable[[_Session], Awaitable[str]]] = {
    "account_create": _create, "account_verify": _verify, "status_check": _status,
}


async def run_account_job(runner: Runner, job: store.Job) -> str:
    """Run one claimed account job; its outcome for the log."""
    return await _run(runner, job, BODIES[job.kind])


for _kind in BODIES:
    register_job_kind(JobKind(_kind, _claim(_kind), run_account_job))
