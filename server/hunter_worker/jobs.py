"""The portal account jobs (R70, R71, R74, R97-R99), registered after the application job.

Every registry vendor runs through `drivers.driver_for(account.vendor)`, so
this module names no vendor; Workday's driver is `adapters/workday.py`
itself, so its jobs behave exactly as in Phase 2.

Each claims one `portal_accounts` row under its own lease (`store.claim_account`)
and only while the operator's `HUNTER_PORTAL_AUTOMATION_ENABLED` is on; the
broker re-checks the rest of R69 on every op that releases something.

- `account_create`: a `pending_creation` account with bot access. The tenant's
  create-account form is filled with `portal_credentials(purpose='create')`,
  and its consent box is ticked only when the normalised text's hash is
  reviewed (`portal_consent`); otherwise the account becomes `needs_attention`
  (`consent_text_unrecognised`) and no credential is even asked for. Success is
  `portal_account_created`, which makes it `awaiting_verification` (or
  `active` for a vendor that confirms nothing by mail). Only vendors that
  create accounts get this job (`store.account_vendors`).
- `account_verify`: asks `mail_code` for the verification link. None yet holds
  the lease for 60 s so the account is not polled sooner; a link on the
  tenant's own host is opened through the guard, then `portal_account_verified`.
  Only vendors that verify by mail get this job.
- `status_check`: an `active` account due a check. One login (R72, reported on
  every path by the driver's `sign_in`; for an email-code vendor the mailed
  code is read through `mail_code`, R98), the candidate home, the matches
  (`store.record_portal_statuses` with the vendor's phrases, R100; for
  MyGreenhouse the broker's `portal_status_rows`, R99), and the next check a
  fixed `HUNTER_PORTAL_STATUS_INTERVAL_HOURS` later - with or without a login,
  and on every path once the attempt is spent (credentials asked for, or
  `sign_in` returned): a page or broker failure after that never earns a
  second sign-in - and a second mailed code - ten minutes later.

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

from server.hunter_worker import drivers, portal_consent, portal_status, store
from server.hunter_worker.adapters.base import StopJob
from server.hunter_worker.broker_client import BrokerError
from server.hunter_worker.runner import JobKind, Runner, register_job_kind
from server.services.hunter import portal_vendors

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
        account = job.account or {}
        self.vendor = account.get("vendor") or "workday"
        self.driver = drivers.driver_for(self.vendor)
        single = portal_vendors.VENDORS.get(self.vendor)
        self.host = (account.get("tenant_host") or (single.single_host if single else None) or "").lower()
        self.origin = self.driver.tenant_origin(self.host) if self.driver is not None else ""
        self.base = self.driver.account_base(account) if self.driver is not None else None
        # A shared-host vendor's tenant beyond the host (SuccessFactors' `company`), checked by its driver.
        self.tenant = account.get("tenant_id")

    def tenant_kwargs(self) -> dict:
        """The account's tenant for a driver that binds one (every `PortalDriver`; Workday's module takes none)."""
        return {"tenant": self.tenant} if getattr(self.driver, "binds_tenant", False) else {}

    async def page(self) -> Any:
        if self.browser_job is None:
            browser = await self.runner.browser()
            self.browser_job = await browser.new_job(self.driver.hosts_for_tenant(self.host))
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
        driver = session.driver
        if driver is None or not driver.is_tenant_host(session.host) or session.base is None:
            return await _attention(runner, job, "form_changed")
        # R65: the vendor's job budget; an email-code sign-in also waits for its code (R98).
        timeout = driver.job_timeout_seconds + (max(0, runner.config.code_wait_seconds) if driver.email_code else 0)
        task = asyncio.ensure_future(body(session))
        watcher = asyncio.ensure_future(lost.wait())
        # SIGTERM: an account job has no click to protect, so it stops at once.
        stopping = asyncio.ensure_future(runner._stop.wait())
        try:
            done, _ = await asyncio.wait(
                {task, watcher, stopping}, timeout=timeout,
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
    fields_used = list(session.driver.create_fields)

    async def journal(consent_hash: Optional[str]) -> None:
        # Before the click: from there the account may exist, so its password is
        # promoted and the account waits for the verification mail, whatever the
        # page does next.
        await created({
            "consent_text_sha256": consent_hash,
            "fields_used": fields_used + (["consent"] if consent_hash else []),
        })

    reason, _ = await session.driver.create_account(
        await session.page(), session.origin, session.base,
        lambda: credentials("create", session.origin),
        portal_consent.KNOWN_CONSENT_SHA256 | runner.config.portal_consent_sha256,
        journal=journal, **session.tenant_kwargs(),
    )
    if reason is not None:
        return await _attention(runner, job, reason)
    await store.release_account(runner.session_factory, job)
    # The broker's move on `portal_account_created`: verification by mail, or active at once.
    return "awaiting_verification" if session.driver.verify_by_mail else "active"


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
    if session.driver.origin_of(link) != session.origin:
        return await _attention(runner, job, "code_host_mismatch")
    if not await session.driver.verify_link(await session.page(), session.origin, link, **session.tenant_kwargs()):
        # The link is consumed; the user finishes the verification.
        return await _attention(runner, job, "verification_failed")
    await session.broker("portal_account_verified")()
    await store.release_account(runner.session_factory, job)
    return "active"


# --- status_check (R74) -------------------------------------------------------------------


async def _status(session: _Session) -> str:
    runner, job, driver, vendor = session.runner, session.job, session.driver, session.vendor
    next_check = store.utcnow() + timedelta(hours=runner.config.portal_status_interval_hours)
    credentials = session.broker("portal_credentials")
    # W1: from the moment the credentials are asked for, the attempt is spent (the broker
    # counts it; an email-code vendor has mailed a code). Past that point every path -
    # an exception, a stop, a cancelled run - releases the account with its next check
    # an interval away; only a failure before it keeps `_run`'s ten-minute hold.
    spent = False

    async def login_credentials() -> dict:
        nonlocal spent
        spent = True
        return await credentials("login", session.origin)

    try:
        page = await session.page()
        await page.goto(driver.login_url(session.base), wait_until="domcontentloaded")
        reason = await driver.sign_in(
            page, session.origin, login_credentials, session.report_login,
            signed_in=driver.home_markers, log=log,
            mail_code=session.broker("mail_code"), code_wait_seconds=runner.config.code_wait_seconds,
            **session.tenant_kwargs(),
        )
        spent = True
        if reason is None:
            rows = await driver.read_candidate_home(page, session.base)
            if rows is None:
                reason = "form_changed"
            elif driver.status_via_broker:
                # MyGreenhouse: matched API-side, as pending suggestions only (R99).
                reply = await session.broker("portal_status_rows")(rows)
                log.info("hunter_worker_status_checked subject=%s rows=%d matched=%s suggested=%s", job.subject_id,
                         len(rows), _count((reply or {}).get("matched")), _count((reply or {}).get("suggested")))
            else:
                counts = await store.record_portal_statuses(
                    runner.session_factory, job, rows, lambda text: portal_status.to_state(text, vendor),
                )
                log.info("hunter_worker_status_checked subject=%s rows=%d exact=%d fuzzy=%d",
                         job.subject_id, len(rows), counts["exact"], counts["fuzzy"])
    except StopJob:
        raise
    except BrokerError as exc:
        if not spent or exc.stop:
            raise
        reason = exc.code
        log.info("hunter_worker_status_check_failed subject=%s code=%s", job.subject_id, exc.code)
    except Exception as exc:  # noqa: BLE001 - one bad page ends this check, not the interval
        if not spent:
            raise
        reason = "adapter_error"
        log.warning("hunter_worker_status_check_failed subject=%s error=%s", job.subject_id, type(exc).__name__)
    finally:
        if spent:
            await store.release_account(runner.session_factory, job, next_status_check_at=next_check)
    return reason or "checked"


def _count(value: Any) -> int:
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return value
    return len(value) if isinstance(value, (list, tuple)) else 0


# --- registration -------------------------------------------------------------------------


def _claim(kind: str):
    async def claim(runner: Runner) -> Optional[store.Job]:
        config = runner.config
        if not config.portal_automation_enabled:
            return None
        return await store.claim_account(
            runner.session_factory, kind, config.worker_id, config.lease_seconds,
            only_users=runner.only_users,
        )

    return claim


BODIES: dict[str, Callable[[_Session], Awaitable[str]]] = {
    "account_create": _create, "account_verify": _verify, "status_check": _status,
}


async def run_account_job(runner: Runner, job: store.Job) -> str:
    """Run one claimed account job; its outcome for the log."""
    return await _run(runner, job, BODIES[job.kind])


for _kind in BODIES:
    register_job_kind(JobKind(_kind, _claim(_kind), run_account_job))
