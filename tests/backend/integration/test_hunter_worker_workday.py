"""The Workday adapter and account jobs against fixtures served at a tenant
host (R70-R74).

The fixtures approximate Workday's public candidate UI (sign-in, create
account, the apply stages by `data-automation-id`, Candidate Home); nothing
here was run against a live tenant. The broker is `WorkdayBroker`, a fake of
the brief's contract; the real broker's account creation is exercised at the
end where it is available.

Chromium runs unsandboxed: this environment is root, and Chromium cannot
sandbox as root. The sandboxed run is the operator's, on the host.
"""

import logging
import uuid
from contextlib import asynccontextmanager
from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from server.hunter_worker import jobs, store
from server.hunter_worker.adapters import workday
from server.hunter_worker.adapters.base import PROOF_KEYS, Manual, NeedsInput, Submitted, Uncertain
from server.hunter_worker.config import WorkerConfig
from server.hunter_worker.portal_consent import consent_sha256
from server.hunter_worker.runner import Runner
from server.models.hunter import HunterApplication, HunterPortalAccount, HunterStatusSuggestion
from tests.backend.hunter_form_site import RESUME, document, launch_or_skip
from tests.backend.hunter_helpers import db_session, make_application
from tests.backend.hunter_worker_helpers import add_profile, session_factory, staff
from tests.backend.hunter_workday_site import (
    AGREEMENT,
    APPLY_URL,
    BASE,
    CONSENT,
    EMAIL,
    HOST,
    ORIGIN,
    OTHER_HOST,
    PASSWORD,
    REQUISITION,
    SUBMIT_PATH,
    VERIFY_LINK,
    WorkdayBroker,
    WorkdayBrowser,
    WorkdaySite,
)

pytestmark = pytest.mark.browser

COMPANY = "Acme Robotics"
NOTHING_TYPED = """() => Array.from(document.querySelectorAll('input'))
    .every((el) => el.type === 'checkbox' || el.type === 'radio' ? !el.checked : !el.value)"""


def _adapter():
    return workday.WorkdayAdapter(confirmation_wait_seconds=4, ready_timeout_ms=5000)


@asynccontextmanager
async def _job(site: WorkdaySite, extra_hosts: frozenset = frozenset()):
    worker_browser = await launch_or_skip(pytest)
    try:
        wrapped = WorkdayBrowser(worker_browser, site, extra_hosts)
        job = await wrapped.new_job(workday.WorkdayAdapter.hosts_for(APPLY_URL))
        try:
            yield job
        finally:
            await job.close()
    finally:
        await worker_browser.close()


def _context(job, broker: WorkdayBroker, consents=frozenset(), refs=None):
    from server.hunter_worker.adapters.base import RunContext

    doc = document()
    refs = refs if refs is not None else []

    async def get_document():
        return doc

    async def prepare_click():
        broker.events.append(("journal",))

    async def credentials(purpose, origin):
        return await broker.portal_credentials(None, None, purpose, origin)

    async def report(ok):
        return await broker.portal_login_result(None, None, ok)

    async def record(ref):
        refs.append(ref)

    return RunContext(
        apply_url=APPLY_URL, page=job.page, browser_job=job, vendor="workday",
        profile_fields=broker.profile_fields, resolve_fields=broker.resolve, document=get_document,
        prepare_click=prepare_click, mail_code=broker.mail_code, log=logging.getLogger("hunter_worker"),
        portal_credentials=credentials, portal_login_result=report, record_job_ref=record,
        consent_sha256=frozenset(consents),
    )


# --- the apply run (R72, R73) ------------------------------------------------------------


@pytest.mark.asyncio
async def test_multi_stage_apply_is_submitted(caplog):
    caplog.set_level(logging.INFO, logger="hunter_worker")
    site = WorkdaySite()
    broker = WorkdayBroker(state="active")
    refs: list = []
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, broker, {consent_sha256(AGREEMENT)}, refs))
    assert isinstance(outcome, Submitted), outcome
    assert set(outcome.proof) <= PROOF_KEYS and outcome.proof["adapter"] == "workday"
    assert outcome.proof["final_url_host"] == HOST and outcome.proof["resume_sha256"] == document().sha256
    assert refs == [REQUISITION] and broker.login_results == [True]
    assert ("journal",) in broker.events and len(site.posted(SUBMIT_PATH)) == 1
    stages = {entry["stage"]: entry["data"] for entry in site.posted("/wday/cxs/acme/External/stage")}
    assert list(stages) == [
        "applyFlowMyInfoPage", "applyFlowMyExpPage", "applyFlowPrimaryQuestionsPage",
        "applyFlowVoluntaryDisclosuresPage", "applyFlowSelfIdentifyPage",
    ]
    assert stages["applyFlowMyInfoPage"]["legalNameSection_firstName"] == ["Ada"]
    assert stages["applyFlowMyExpPage"]["resume"] == RESUME.decode()
    # Special-category questions: the decline option, never a guess.
    assert stages["applyFlowVoluntaryDisclosuresPage"]["gender"] == ["d"]
    assert stages["applyFlowVoluntaryDisclosuresPage"]["agreement"] == ["on"]
    assert stages["applyFlowSelfIdentifyPage"]["disability"] == ["d"]
    for secret in (PASSWORD, EMAIL, "SECRET-ANSWER-7731"):
        assert secret not in caplog.text


@pytest.mark.asyncio
async def test_the_review_stages_own_copy_is_not_a_confirmation():
    """"Thank you for applying" in the review stage, with the submit refused (500), is not
    a submitted application: only the dedicated element, after a submit request, is."""
    site = WorkdaySite(scenario="review_copy")
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, WorkdayBroker(state="active"), {consent_sha256(AGREEMENT)}))
    assert outcome == Uncertain()
    assert len(site.posted(SUBMIT_PATH)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["dedicated_no_request", "dialog_no_request"])
async def test_a_success_page_without_a_submit_request_is_uncertain_never_submitted_or_not_sent(scenario):
    """The dedicated element without the request is not proof (`confirmation_needs_request`); a
    dialog that reads like a success vetoes "not sent" - neither is `Submitted`, neither tells the
    user to submit by hand."""
    site = WorkdaySite(scenario=scenario)
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, WorkdayBroker(state="active"), {consent_sha256(AGREEMENT)}))
    assert outcome == Uncertain()
    assert not site.posted(SUBMIT_PATH)


@pytest.mark.asyncio
async def test_an_unreviewed_agreement_is_not_ticked():
    site = WorkdaySite()
    broker = WorkdayBroker(state="active")
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, broker))
    assert outcome == Manual("consent_text_unrecognised")
    assert not site.posted(SUBMIT_PATH) and ("journal",) not in broker.events


@pytest.mark.asyncio
async def test_an_unseen_agreement_needs_input():
    site = WorkdaySite()
    broker = WorkdayBroker(state="active", saved_consent=False)
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, broker, {consent_sha256(AGREEMENT)}))
    assert isinstance(outcome, NeedsInput) and outcome.questions[0]["label"] == AGREEMENT


@pytest.mark.asyncio
async def test_an_unknown_stage_is_manual():
    site = WorkdaySite(scenario="unknown_stage")
    broker = WorkdayBroker(state="active")
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, broker, {consent_sha256(AGREEMENT)}))
    assert outcome == Manual("form_changed") and not site.posted(SUBMIT_PATH)


@pytest.mark.asyncio
async def test_a_captcha_on_the_posting_stops_before_any_login():
    site = WorkdaySite(scenario="captcha")
    broker = WorkdayBroker(state="active")
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, broker))
    assert outcome == Manual("captcha_present")
    assert broker.calls == [] and broker.login_results == []


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario, reason", [
    ("bad_password", "portal_login_failed"), ("mfa", "login_wall"), ("login_captcha", "captcha_present"),
])
async def test_a_failed_login_is_reported_once(scenario, reason):
    site = WorkdaySite(scenario=scenario)
    broker = WorkdayBroker(state="active")
    async with _job(site) as job:
        outcome = await _adapter().run(_context(job, broker))
    assert outcome == Manual(reason)
    assert broker.login_results == [False] and len(site.logins) == 1
    assert broker.bot_access is False


@pytest.mark.asyncio
async def test_origin_is_rechecked_before_typing():
    # A sign-in page that moves to another tenant before anything is typed:
    # no credential is asked for, and nothing reaches the other origin.
    site = WorkdaySite(scenario="redirect")
    broker = WorkdayBroker(state="active")
    async with _job(site, frozenset({OTHER_HOST})) as job:
        outcome = await _adapter().run(_context(job, broker))
        assert outcome == Manual("login_wall")
        assert workday.origin_of(job.page.url) == f"https://{OTHER_HOST}"
        assert await job.page.evaluate(NOTHING_TYPED)
    assert not [call for call in broker.calls if call[0] == "portal_credentials"] and site.logins == []

    # And at the keystroke itself: the page left the tenant after the check
    # that released the credential - the fill refuses and types nothing.
    site = WorkdaySite()
    async with _job(site, frozenset({OTHER_HOST})) as job:
        await job.page.goto(BASE + "/login")
        assert await workday.same_origin(job.page, ORIGIN)
        await job.page.goto(f"https://{OTHER_HOST}/en-US/External/login")
        typed = await workday.fill_credential(
            job.page, f"{workday.SIGN_IN_FORM} {workday.PASSWORD}", PASSWORD, ORIGIN
        )
        assert typed is False and await job.page.evaluate(NOTHING_TYPED)


@pytest.mark.asyncio
async def test_a_cross_origin_frame_is_never_typed_into():
    site = WorkdaySite(scenario="iframe_login")
    broker = WorkdayBroker(state="active")
    async with _job(site, frozenset({"evil.example"})) as job:
        outcome = await _adapter().run(_context(job, broker))
        frames = [frame for frame in job.page.frames if "evil.example" in frame.url]
        assert frames and await frames[0].evaluate(NOTHING_TYPED)
    assert outcome == Manual("login_wall")
    assert broker.calls == [] and broker.login_results == []


# --- account jobs (R70, R71, R74) --------------------------------------------------------


def _config(**values) -> WorkerConfig:
    return WorkerConfig(
        database_url="sqlite+aiosqlite://", worker_id="workday-test", lease_seconds=90,
        portal_automation_enabled=True, **values,
    )


async def _account(async_client, state: str, **values):
    owner = await staff(async_client, "workday")
    await add_profile(
        owner.user_id, portal_automation={"workday": {"enabled": True}}, portal_consent_version="v",
        portal_consent_at=store.utcnow(),
    )
    account_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=account_id, user_id=owner.user_id, vendor="workday", tenant_id="acme", tenant_host=HOST,
            site_path="External", portal_key=f"workday:{HOST}:external", company_name=COMPANY,
            login_url=BASE + "/login", login_email=EMAIL, origin="bot_created", state=state,
            bot_access_enabled=True, **values,
        ))
        await db.commit()
    return owner.user_id, account_id


async def _run_account(kind: str, user_id, site: WorkdaySite, broker: WorkdayBroker, **config):
    worker_browser = await launch_or_skip(pytest)
    wrapped = WorkdayBrowser(worker_browser, site)

    async def factory():
        return wrapped

    runner = Runner(_config(**config), session_factory, broker, browser_factory=factory)
    try:
        job = await store.claim_account(session_factory, kind, "workday-test", 90, only_users={user_id})
        assert job is not None and job.kind == kind
        return await jobs.run_account_job(runner, job), job
    finally:
        await runner.close()


async def _account_row(account_id):
    async with db_session() as db:
        return await db.get(HunterPortalAccount, account_id, populate_existing=True)


@pytest.mark.asyncio
async def test_account_creation_with_a_reviewed_consent(async_client, caplog):
    caplog.set_level(logging.INFO, logger="hunter_worker")
    user_id, account_id = await _account(async_client, "pending_creation")
    site, broker = WorkdaySite(), WorkdayBroker()
    outcome, job = await _run_account(
        "account_create", user_id, site, broker, portal_consent_sha256=frozenset({consent_sha256(CONSENT)}),
    )
    assert outcome == "awaiting_verification"
    sent = site.posted("/wday/cxs/acme/External/createAccount")
    assert sent == [{"email": EMAIL, "password": PASSWORD, "verifyPassword": PASSWORD, "consent": True}]
    assert broker.details_used == {
        "consent_text_sha256": consent_sha256(CONSENT), "fields_used": ["email", "password", "verify_password", "consent"],
    }
    row = await _account_row(account_id)
    assert row.lease_token is None and row.state == "pending_creation"  # the broker's move, faked here
    assert PASSWORD not in caplog.text and EMAIL not in caplog.text


class _JournalProbe(WorkdayBroker):
    """Notes how many requests had reached the tenant when the account was journaled."""

    site: WorkdaySite = None
    posts_at_journal = None

    async def portal_account_created(self, subject, token, details_used) -> dict:
        self.posts_at_journal = len(self.site.posts)
        return await super().portal_account_created(subject, token, details_used)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "scenario, outcome_expected",
    [("success", "awaiting_verification"), ("create_silent", "awaiting_verification"), ("create_error", "needs_attention")],
)
async def test_the_creation_click_is_journaled_before_it_happens(async_client, scenario, outcome_expected):
    """From the click the account may exist, so its generated password is promoted first
    (`portal_account_created`), whatever the page then shows."""
    user_id, account_id = await _account(async_client, "pending_creation")
    site = WorkdaySite(scenario=scenario)
    broker = _JournalProbe()
    broker.site = site
    outcome, _job = await _run_account(
        "account_create", user_id, site, broker, portal_consent_sha256=frozenset({consent_sha256(CONSENT)}),
    )
    assert outcome == outcome_expected
    assert ("portal_account_created",) in broker.calls
    assert broker.posts_at_journal == 0 and len(site.posted("/wday/cxs/acme/External/createAccount")) == 1


@pytest.mark.asyncio
async def test_account_creation_with_an_unrecognised_consent(async_client):
    user_id, account_id = await _account(async_client, "pending_creation")
    site, broker = WorkdaySite(consent="I agree to the new terms, which nobody has reviewed."), WorkdayBroker()
    outcome, _job = await _run_account("account_create", user_id, site, broker)
    assert outcome == "needs_attention"
    # No credential was even released, and nothing was sent.
    assert broker.calls == [] and not site.posts
    row = await _account_row(account_id)
    assert row.state == "needs_attention" and row.lease_token is None


@pytest.mark.asyncio
async def test_verification_waits_for_a_link_then_opens_it(async_client):
    user_id, account_id = await _account(async_client, "awaiting_verification")
    site, broker = WorkdaySite(), WorkdayBroker(state="awaiting_verification")
    outcome, _job = await _run_account("account_verify", user_id, site, broker)
    assert outcome == "held" and broker.calls == [("mail_code", "link", HOST)]
    row = await _account_row(account_id)
    # The lease is held for 60 s: the next poll does not find it.
    assert row.lease_token is not None
    held = row.lease_expires_at.replace(tzinfo=None) - store.utcnow().replace(tzinfo=None)
    assert timedelta(seconds=50) < held <= timedelta(seconds=60)
    assert await store.claim_account(session_factory, "account_verify", "w", 90, only_users={user_id}) is None

    async with db_session() as db:
        account = await db.get(HunterPortalAccount, account_id)
        account.lease_expires_at = store.utcnow() - timedelta(seconds=1)
        await db.commit()
    broker.links.append(VERIFY_LINK)
    outcome, _job = await _run_account("account_verify", user_id, site, broker)
    assert outcome == "active" and ("portal_account_verified",) in broker.calls
    assert (await _account_row(account_id)).lease_token is None


@pytest.mark.asyncio
async def test_status_check_suggests_from_candidate_home(async_client):
    user_id, account_id = await _account(
        async_client, "active", status_checks_enabled=True, next_status_check_at=store.utcnow() - timedelta(minutes=1),
    )
    sent = {"submitted_at": store.utcnow(), "submitted_via": "user"}
    exact = await make_application(
        user_id, status="submitted", **sent, company=COMPANY, title="Software Engineer", target="workday",
        apply_url=APPLY_URL, portal_account_id=account_id, portal_job_ref=REQUISITION,
    )
    fuzzy = await make_application(user_id, status="submitted", company=COMPANY, title="Site Reliability Engineer", **sent,
                                   target="workday")
    other = await make_application(user_id, status="submitted", company="Someone Else", title="Data Engineer", **sent,
                                   target="workday")
    unchanged = await make_application(user_id, status="submitted", company=COMPANY, title="Platform Engineer", **sent,
                                       target="workday")
    site, broker = WorkdaySite(), WorkdayBroker(state="active")
    before = store.utcnow()
    outcome, _job = await _run_account("status_check", user_id, site, broker, portal_status_interval_hours=12)
    assert outcome == "checked" and broker.login_results == [True]

    async with db_session() as db:
        suggestions = (await db.execute(
            select(HunterStatusSuggestion).where(HunterStatusSuggestion.user_id == user_id)
        )).scalars().all()
        app = await db.get(HunterApplication, exact)
    by_app = {s.application_id: s for s in suggestions}
    assert set(by_app) == {exact, fuzzy}
    assert by_app[exact].to_state == "interviewing" and by_app[exact].confidence == Decimal("1.00")
    assert by_app[exact].source == "portal" and by_app[exact].status == "pending"
    assert by_app[fuzzy].to_state == "offer" and by_app[fuzzy].confidence == Decimal("0.60")
    assert other not in by_app and unchanged not in by_app
    assert app.portal_status_raw == "Interview" and app.portal_status_at is not None

    row = await _account_row(account_id)
    due = row.next_status_check_at.replace(tzinfo=None) - before.replace(tzinfo=None)
    assert timedelta(hours=12) <= due < timedelta(hours=12, minutes=1)
    assert row.lease_token is None and row.last_status_check_at is not None


@pytest.mark.asyncio
async def test_a_status_check_login_failure_is_reported_once(async_client):
    user_id, account_id = await _account(async_client, "active", status_checks_enabled=True)
    site, broker = WorkdaySite(scenario="bad_password"), WorkdayBroker(state="active")
    outcome, _job = await _run_account("status_check", user_id, site, broker)
    assert outcome == "portal_login_failed" and broker.login_results == [False]
    row = await _account_row(account_id)
    assert row.next_status_check_at is not None and row.lease_token is None


def test_the_runner_routes_workday_only_behind_the_switch():
    job = store.Job(kind="application", subject_id=uuid.uuid4(), user_id=uuid.uuid4(), lease_token="t",
                    lease_expires_at=store.utcnow(), apply_url=APPLY_URL, executor="portal_bot")
    assert Runner(_config(), session_factory, None).vendor_for(job) == "workday"
    off = WorkerConfig(database_url="sqlite+aiosqlite://")
    assert Runner(off, session_factory, None).vendor_for(job) is None


@pytest.mark.asyncio
async def test_account_creation_through_the_real_broker(async_client, monkeypatch):
    """The account job end to end against S22a's broker on a temporary socket:
    the pending password is released to the tenant's origin only, typed, and
    `portal_account_created` makes the account `awaiting_verification`."""
    from server.hunter_worker.broker_client import BrokerClient
    from tests.backend.hunter_portal_helpers import PORTAL_PASSWORD, get_account, make_portal_account, open_gate
    from tests.backend.hunter_worker_helpers import running_broker

    owner = await staff(async_client, "workday-real")
    await add_profile(owner.user_id)
    await open_gate(monkeypatch, owner.user_id)
    account_id = await make_portal_account(owner.user_id, state="pending_creation", secret_status="pending")
    site = WorkdaySite()
    worker_browser = await launch_or_skip(pytest)
    wrapped = WorkdayBrowser(worker_browser, site)

    async def factory():
        return wrapped

    async with running_broker() as path:
        client = BrokerClient(path)
        runner = Runner(_config(portal_consent_sha256=frozenset({consent_sha256(CONSENT)})), session_factory,
                        client, browser_factory=factory)
        try:
            job = await store.claim_account(session_factory, "account_create", "w", 90, only_users={owner.user_id})
            assert job is not None
            assert await jobs.run_account_job(runner, job) == "awaiting_verification"
        finally:
            await client.close()
            await runner.close()

    sent = site.posted("/wday/cxs/acme/External/createAccount")
    assert [entry["password"] for entry in sent] == [PORTAL_PASSWORD] and sent[0]["consent"] is True
    created = await get_account(account_id)
    assert created.state == "awaiting_verification" and created.lease_token is None
    assert created.details_used["consent_text_sha256"] == consent_sha256(CONSENT)
