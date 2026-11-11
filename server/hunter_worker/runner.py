"""The worker loop: claim, heartbeat, run the adapter, settle (R57, R58, R66-R68).

Job kinds sit in a small registry (`JOB_KINDS`): the application job here,
then Workday's account jobs (`jobs.py`), claimed in that order. One job
runs at a time. While it runs, a heartbeat extends the lease every third of
its length; a lost lease cancels the adapter at once. A broker refusal in
`STOP_CODES` stops the job too. Either way nothing is clicked: the click is
reachable only through `prepare_click`, which journals it first and refuses
with less than 20 s of lease left.

A job that stops without a click is left to the API's reaper, which knows the
pause and attempt rules; one that stops after the click becomes
`submit_uncertain` and is never retried.

SIGTERM (the `stop` event) ends claiming at once. A job that has not journaled
its click is cancelled and handed back to `scheduled` with its attempt
refunded; one that has gets `HUNTER_SHUTDOWN_GRACE_SECONDS` to record what
happened, because abandoning it would turn a likely success into
`submit_uncertain`.

Logs carry ids, kinds, outcomes and reason codes. Never an answer, a code, a
URL's query string, a lease token or an exception message (which may quote
any of those).
"""

import asyncio
import hashlib
import logging
from datetime import timedelta
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional

from server.hunter_worker import VERSION, adapters, browser as browser_module, store
from server.hunter_worker.adapters.base import (
    PROOF_KEYS,
    Manual,
    NeedsInput,
    Retry,
    RunContext,
    StopJob,
    Submitted,
    Uncertain,
)
from server.hunter_worker.broker_client import CALL_TIMEOUT_SECONDS, BrokerError
from server.hunter_worker.config import WorkerConfig
from server.services.hunter import executors, portal_vendors

log = logging.getLogger("hunter_worker")

PING_INTERVAL_SECONDS = 20
# After a confirmed submission, `complete_submission` is retried this long on a
# transient broker error (never past the lease) before the job settles
# `submit_uncertain`: the click went out, and only the record is missing.
COMPLETE_RETRY_SECONDS = 60.0
# After SIGTERM everything a clicked job still has to do - the adapter's grace, recording its result - must
# fit inside the unit's TimeoutStopSec=120 with room to close the browser. A completion that cannot be
# recorded in time ends `submit_uncertain` by the worker's own hand instead of being SIGKILLed mid-retry,
# which the reaper would later settle the same way but with an auto-pause the user did not earn.
STOP_BUDGET_SECONDS = 100.0
COMPLETE_BACKOFF_SECONDS = 1.0
COMPLETE_BACKOFF_MAX_SECONDS = 15.0
LEASE_MARGIN_SECONDS = 5.0
SHUTDOWN = "shutdown"
# StopJob reasons the worker can settle itself: something about the package
# or the document is wrong, so the user finishes it.
LOCAL_FAILURES = frozenset({"package_changed", "document_mismatch"})
QUESTION_KEYS = ("label", "key", "type", "required", "options")


@dataclass(frozen=True)
class JobKind:
    name: str
    claim: Callable[["Runner"], Awaitable[Optional[store.Job]]]
    run: Callable[["Runner", store.Job], Awaitable[str]]


JOB_KINDS: list[JobKind] = []


def register_job_kind(kind: JobKind) -> None:
    JOB_KINDS[:] = [existing for existing in JOB_KINDS if existing.name != kind.name] + [kind]


class Runner:
    def __init__(
        self,
        config: WorkerConfig,
        session_factory: Callable,
        broker: Any,
        *,
        browser_factory: Optional[Callable[[], Awaitable[Any]]] = None,
        adapter_for: Callable[[Optional[str]], Any] = adapters.adapter_for,
        only_users: Optional[Any] = None,
    ):
        self.config = config
        self.session_factory = session_factory
        self.broker = broker
        self.adapter_for = adapter_for
        self.only_users = only_users
        self._browser_factory = browser_factory or self._launch
        self._browser: Any = None
        self._last_ping = 0.0
        # Set by SIGTERM through `run_forever`'s `stop`.
        self._stop = asyncio.Event()
        # When the stop budget runs out, from the first job that sees the stop.
        self._stop_budget_end: Optional[float] = None

    async def _launch(self) -> Any:
        return await browser_module.launch(executable=self.config.browser_executable)

    async def browser(self) -> Any:
        current = self._browser
        if current is not None:
            connected = getattr(current, "is_connected", None)
            if connected is None or connected():
                return current
            # A crashed Chromium: stop its Playwright driver before replacing
            # it, or every crash leaks a node process.
            self._browser = None
            try:
                await current.close()
            except Exception as exc:  # noqa: BLE001 - what is left of it is gone either way
                log.warning("hunter_worker_browser_close_failed error=%s", type(exc).__name__)
        self._browser = await self._browser_factory()
        return self._browser

    async def close(self) -> None:
        if self._browser is not None:
            try:
                await self._browser.close()
            finally:
                self._browser = None

    # --- the loop ---------------------------------------------------------------------

    async def ping(self) -> None:
        loop = asyncio.get_running_loop()
        if loop.time() - self._last_ping < PING_INTERVAL_SECONDS:
            return
        self._last_ping = loop.time()
        try:
            await self.broker.ping(self.config.worker_id, VERSION)
        except BrokerError as exc:
            log.warning("hunter_worker_ping_failed code=%s", exc.code)

    async def run_once(self) -> Optional[str]:
        """Claim and run at most one job. The kind that ran, or None."""
        for kind in JOB_KINDS:
            if self._stop.is_set():
                return None
            job = await kind.claim(self)
            if job is None:
                continue
            log.info("hunter_worker_job_claimed kind=%s subject=%s attempt=%d", kind.name, job.subject_id, job.attempt)
            outcome = await kind.run(self, job)
            log.info("hunter_worker_job_done kind=%s subject=%s outcome=%s", kind.name, job.subject_id, outcome)
            return kind.name
        return None

    async def run_forever(self, stop: asyncio.Event) -> None:
        self._stop = stop
        while not stop.is_set():
            ran = None
            try:
                await self.ping()
                ran = await self.run_once()
            except Exception as exc:  # noqa: BLE001 - one bad poll must not end the worker
                log.error("hunter_worker_poll_failed error=%s", type(exc).__name__)
            if ran is None:
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.config.poll_seconds)
                except asyncio.TimeoutError:
                    pass

    # --- one application job ------------------------------------------------------------

    async def _heartbeat(self, job: store.Job, lost: asyncio.Event) -> None:
        interval = max(1.0, self.config.lease_seconds / 3)
        while not lost.is_set():
            await asyncio.sleep(interval)
            try:
                expires = await store.extend_lease(self.session_factory, job, self.config.lease_seconds)
            except Exception as exc:  # noqa: BLE001 - a database blip is retried until the lease runs out
                log.warning("hunter_worker_heartbeat_failed error=%s", type(exc).__name__)
                if job.remaining(store.utcnow()).total_seconds() <= 0:
                    lost.set()
                continue
            if expires is None:
                lost.set()
                return
            # Liveness during a long job too: the API calls the worker offline
            # after 60 s without a ping (R52).
            await self.ping()

    def _guarded(self, lost: asyncio.Event, call: Callable[..., Awaitable[Any]]):
        async def wrapped(*args, **kwargs):
            if lost.is_set():
                raise StopJob("lease_lost")
            try:
                return await call(*args, **kwargs)
            except BrokerError as exc:
                if exc.stop:
                    raise StopJob(exc.code) from None
                raise
        return wrapped

    def _context(self, job: store.Job, vendor: str, browser_job: Any, lost: asyncio.Event) -> RunContext:
        subject, token = job.subject, job.lease_token
        checked: dict[str, Any] = {}

        async def profile_fields() -> dict:
            return await self.broker.profile_fields(subject, token)

        async def resolve_fields(fields: list[dict]) -> list[dict]:
            return await self.broker.resolve_fields(subject, token, fields)

        async def document() -> Any:
            if "document" not in checked:
                doc = await store.read_document(self.session_factory, job)
                if doc is None or not doc.locked or hashlib.sha256(doc.content).hexdigest() != doc.sha256:
                    raise StopJob("document_mismatch")
                checked["document"] = doc
            return checked["document"]

        async def prepare_click() -> None:
            if self._stop.is_set():
                # Shutting down: never start a click that might need the grace.
                raise StopJob(SHUTDOWN)
            doc = checked.get("document")
            result = await self.broker.pre_click(subject, token, doc.sha256 if doc is not None else None)
            if not (result or {}).get("ok"):
                raise StopJob("package_changed")
            if lost.is_set():
                raise StopJob("lease_lost")
            # A fresh lease for the click and what follows it, then the journal.
            if await store.extend_lease(self.session_factory, job, self.config.lease_seconds) is None:
                lost.set()
                raise StopJob("lease_lost")
            if not await store.journal_click(self.session_factory, job):
                raise StopJob("lease_short")

        async def mail_code(kind: Optional[str] = None, origin_host: Optional[str] = None) -> dict:
            return await self.broker.mail_code(subject, token, kind, origin_host)

        portal: dict[str, Any] = {}
        if vendor in executors.PORTAL_HOST_SUFFIXES:
            async def portal_credentials(purpose: str, origin: str) -> dict:
                return await self.broker.portal_credentials(subject, token, purpose, origin)

            async def portal_login_result(ok: bool) -> Any:
                return await self.broker.portal_login_result(subject, token, ok)

            async def record_job_ref(ref: str) -> Any:
                return await store.record_job_ref(self.session_factory, job, ref)

            portal = {
                "portal_credentials": self._guarded(lost, portal_credentials),
                # Reported even after the lease is lost: the attempt is spent either way.
                "portal_login_result": portal_login_result,
                "record_job_ref": self._guarded(lost, record_job_ref),
                "consent_sha256": self.config.portal_consent_sha256,
            }

        return RunContext(
            apply_url=job.apply_url or "",
            page=getattr(browser_job, "page", None),
            browser_job=browser_job,
            vendor=vendor,
            profile_fields=self._guarded(lost, profile_fields),
            resolve_fields=self._guarded(lost, resolve_fields),
            document=self._guarded(lost, document),
            prepare_click=self._guarded(lost, prepare_click),
            mail_code=self._guarded(lost, mail_code),
            code_wait_seconds=self.config.code_wait_seconds,
            log=log,
            **portal,
        )

    async def _run_adapter(self, adapter: Any, ctx: RunContext, lost: asyncio.Event, job: store.Job):
        task = asyncio.ensure_future(adapter.run(ctx))
        loop = asyncio.get_running_loop()
        # The job budget plus the wait for a mailed code (R65, R67): a form that asks
        # for a code after the click must not run out of job before the code can
        # arrive, or the run ends `page_timeout` instead of its real reason.
        deadline = loop.time() + adapter.job_timeout_seconds + max(0, self.config.code_wait_seconds)
        lost_watch = asyncio.ensure_future(lost.wait())
        stop_watch = asyncio.ensure_future(self._stop.wait())
        watchers = {lost_watch, stop_watch}
        try:
            while True:
                remaining = deadline - loop.time()
                if remaining <= 0:
                    break
                done, _ = await asyncio.wait(
                    {task, *watchers}, timeout=remaining, return_when=asyncio.FIRST_COMPLETED
                )
                if task in done:
                    return task.result()
                if lost.is_set():
                    break
                if stop_watch in done:
                    self._start_stop_budget()
                    if not job.clicked:
                        break
                    # Clicked: the result is worth the grace (SIGTERM, item 4).
                    watchers.discard(stop_watch)
                    deadline = min(deadline, loop.time() + self.config.shutdown_grace_seconds)
        finally:
            lost_watch.cancel()
            stop_watch.cancel()
        task.cancel()
        try:
            await task
        except BaseException:  # noqa: BLE001 - the cancelled run's own error is not the outcome
            pass
        if lost.is_set():
            raise StopJob("lease_lost")
        if self._stop.is_set():
            raise StopJob(SHUTDOWN)
        return Retry("page_timeout")

    @staticmethod
    def job_hosts(adapter: Any, vendor: Optional[str], apply_url: Optional[str]) -> frozenset:
        """What the guard allows for this job (R65). A portal vendor's adapter allows its
        one tenant and declared assets through `hosts_for` - never a vendor-wide list,
        so without `hosts_for` (or with nothing from it) there is no job (W6). A form
        vendor's adapter allows its declared `hosts`."""
        hosts_for = getattr(adapter, "hosts_for", None)
        if vendor in portal_vendors.VENDORS:
            return frozenset(hosts_for(apply_url)) if hosts_for is not None else frozenset()
        return frozenset(hosts_for(apply_url) if hosts_for is not None else adapter.hosts)

    def vendor_for(self, job: store.Job) -> Optional[str]:
        """The adapter's vendor: a form vendor by exact host, or - for a
        `portal_bot` job while the operator's switch is on (R69) - the portal
        vendor the registry names for the apply URL (R92, R97)."""
        vendor = executors.form_vendor(job.apply_url)
        if vendor is None and job.executor == executors.PORTAL_BOT and self.config.portal_automation_enabled:
            vendor = executors.portal_vendor(job.apply_url)
        return vendor

    async def run_application(self, job: store.Job) -> str:
        vendor = self.vendor_for(job)
        adapter = self.adapter_for(vendor)
        hosts = self.job_hosts(adapter, vendor, job.apply_url) if adapter is not None else frozenset()
        if adapter is None or not hosts:
            await store.finish(self.session_factory, job, "awaiting_submission", reason="adapter_not_available")
            return "awaiting_submission"
        lost = asyncio.Event()
        heartbeat = asyncio.ensure_future(self._heartbeat(job, lost))
        browser_job = None
        try:
            try:
                browser = await self.browser()
                browser_job = await browser.new_job(hosts)
                ctx = self._context(job, vendor, browser_job, lost)
                outcome = await self._run_adapter(adapter, ctx, lost, job)
            except StopJob:
                raise
            except BrokerError as exc:
                if exc.stop:
                    raise StopJob(exc.code) from None
                outcome = Retry("adapter_error")
            except asyncio.TimeoutError:
                outcome = Retry("page_timeout")
            except Exception as exc:  # noqa: BLE001 - an adapter bug ends this job, not the worker
                timeout = type(exc).__name__ == "TimeoutError"
                log.warning("hunter_worker_adapter_failed subject=%s error=%s", job.subject_id, type(exc).__name__)
                outcome = Retry("page_timeout" if timeout else "adapter_error")
            return await self._settle(job, outcome, lost)
        except StopJob as stop:
            return await self._stopped(job, stop.reason)
        finally:
            heartbeat.cancel()
            if browser_job is not None:
                await browser_job.close()

    async def _settle(self, job: store.Job, outcome: Any, lost: asyncio.Event) -> str:
        factory = self.session_factory
        if lost.is_set():
            return await self._stopped(job, "lease_lost")
        if isinstance(outcome, Submitted):
            proof = {key: value for key, value in (outcome.proof or {}).items() if key in PROOF_KEYS}
            return await self._complete(job, proof, lost)
        if isinstance(outcome, NeedsInput) and not job.clicked:
            questions = [
                {key: question.get(key) for key in QUESTION_KEYS if question.get(key) is not None}
                for question in outcome.questions[:120]
            ]
            try:
                await self.broker.report_needs_input(job.subject, job.lease_token, questions)
                return "needs_input"
            except BrokerError as exc:
                if exc.stop:
                    return await self._stopped(job, exc.code)
                await store.finish(factory, job, "awaiting_submission", reason="adapter_error")
                return "awaiting_submission"
        if isinstance(outcome, Manual):
            await store.finish(factory, job, "awaiting_submission", reason=outcome.reason)
            return "awaiting_submission"
        if isinstance(outcome, Retry):
            return await store.retry_later(factory, job, outcome.reason, max_attempts=self.config.max_attempts)
        reason = outcome.reason if isinstance(outcome, Uncertain) else "confirmation_missing"
        await store.finish(factory, job, "submit_uncertain", reason=reason)
        return "submit_uncertain"

    def _start_stop_budget(self) -> None:
        if self._stop_budget_end is None:
            self._stop_budget_end = asyncio.get_running_loop().time() + STOP_BUDGET_SECONDS

    async def _complete(self, job: store.Job, proof: dict, lost: asyncio.Event) -> str:
        """Record a confirmed submission, retrying a transient broker error with
        backoff for up to `COMPLETE_RETRY_SECONDS`, inside the lease. The
        heartbeat keeps running meanwhile. A stop code stops at once."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + COMPLETE_RETRY_SECONDS
        delay = COMPLETE_BACKOFF_SECONDS
        while True:
            if self._stop.is_set():
                self._start_stop_budget()
                # No new broker call may start if it could outlast the stop budget.
                deadline = min(deadline, self._stop_budget_end - self.broker_call_allowance())
            try:
                await self.broker.complete_submission(job.subject, job.lease_token, proof)
                return "submitted"
            except BrokerError as exc:
                if exc.stop:
                    return await self._stopped(job, exc.code)
                lease_left = job.remaining(store.utcnow()).total_seconds() - LEASE_MARGIN_SECONDS
                wait = min(delay, deadline - loop.time(), lease_left)
                if wait <= 0 or lost.is_set():
                    log.warning("hunter_worker_complete_failed subject=%s code=%s", job.subject_id, exc.code)
                    await store.finish(self.session_factory, job, "submit_uncertain", reason="confirmation_missing")
                    return "submit_uncertain"
                log.info("hunter_worker_complete_retry subject=%s code=%s", job.subject_id, exc.code)
                await asyncio.sleep(wait)
                delay = min(delay * 2, COMPLETE_BACKOFF_MAX_SECONDS)

    def broker_call_allowance(self) -> float:
        """The longest one broker call can take (its own timeout)."""
        return float(getattr(self.broker, "call_timeout", CALL_TIMEOUT_SECONDS))

    async def _stopped(self, job: store.Job, reason: str) -> str:
        log.info("hunter_worker_job_stopped subject=%s reason=%s clicked=%s", job.subject_id, reason, job.clicked)
        if reason == SHUTDOWN and not job.clicked:
            if await store.release_for_shutdown(self.session_factory, job):
                return "scheduled"
            return "stopped"
        if job.clicked:
            await store.finish(self.session_factory, job, "submit_uncertain", reason="confirmation_missing")
            return "submit_uncertain"
        if reason in LOCAL_FAILURES:
            await store.finish(self.session_factory, job, "awaiting_submission", reason=reason)
            return "awaiting_submission"
        # Not ours any more, or the API said stop: the reaper settles it.
        return "stopped"


async def _claim_application(runner: Runner) -> Optional[store.Job]:
    config = runner.config
    return await store.claim_next(
        runner.session_factory, config.worker_id, config.lease_seconds,
        only_users=runner.only_users,
        consent_max_age=timedelta(days=config.consent_max_age_days),
    )


async def _run_application(runner: Runner, job: store.Job) -> str:
    return await runner.run_application(job)


register_job_kind(JobKind("application", _claim_application, _run_application))

# Workday's account jobs (R70, R71, R74), after the application job.
from server.hunter_worker import jobs  # noqa: E402,F401 - registers its job kinds
