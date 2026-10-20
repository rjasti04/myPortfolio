"""The Phase-3 portal driver against fixtures served at tenant hosts (R97-R99).

Parametrised over the four applying vendors where the behaviour is shared:
iCIMS, SuccessFactors and Taleo sign in by password (and Hunter creates their
accounts; SuccessFactors confirms by mail), Oracle Recruiting Cloud by an
emailed code (R98). MyGreenhouse is status-only. The fixtures model each
vendor's public candidate UI; nothing here was run against a live tenant, and
the broker is `PortalBroker`, a fake of S27's contract.

Chromium runs unsandboxed: this environment is root, and Chromium cannot
sandbox as root. The sandboxed run is the operator's, on the host.
"""

import importlib
import json
import logging
import uuid
from contextlib import asynccontextmanager
from datetime import timedelta

import pytest

from server.hunter_worker import jobs, store
from server.hunter_worker.adapters import portal
from server.hunter_worker.adapters.base import PROOF_KEYS, Manual, RunContext, Submitted
from server.hunter_worker.broker_client import BrokerError
from server.hunter_worker.config import WorkerConfig
from server.hunter_worker.portal_consent import consent_sha256
from server.hunter_worker.runner import Runner
from server.models.hunter import HunterPortalAccount
from server.services.hunter import broker_protocol, portal_vendors
from tests.backend import hunter_portal_sites
from tests.backend.hunter_form_site import RESUME, document, launch_or_skip
from tests.backend.hunter_helpers import db_session
from tests.backend.hunter_portal_sites import (
    AGREEMENT,
    CODE,
    CONSENT,
    LAYOUTS,
    MYGREENHOUSE_ROWS,
    PortalBroker,
    PortalSite,
)
from tests.backend.hunter_workday_site import EMAIL, PASSWORD, WorkdayBrowser
from tests.backend.hunter_worker_helpers import add_profile, session_factory, staff

pytestmark = pytest.mark.browser

APPLYING = ["icims", "successfactors", "taleo", "oracle"]
CREATING = ["icims", "successfactors", "taleo"]
NOTHING_TYPED = """() => Array.from(document.querySelectorAll('input'))
    .every((el) => el.type === 'checkbox' || el.type === 'radio' ? !el.checked : !el.value)"""


def _profile(vendor):
    return importlib.import_module(f"server.hunter_worker.adapters.{vendor}").PROFILE


def _adapter(vendor):
    return portal.PortalAdapter(_profile(vendor), confirmation_wait_seconds=4, ready_timeout_ms=5000,
                                code_poll_seconds=0.2)


@asynccontextmanager
async def _job(site: PortalSite, extra_hosts: frozenset = frozenset()):
    worker_browser = await launch_or_skip(pytest)
    try:
        wrapped = WorkdayBrowser(worker_browser, site, extra_hosts)
        job = await wrapped.new_job(_adapter(site.vendor).hosts_for(site.layout.apply_url))
        try:
            yield job
        finally:
            await job.close()
    finally:
        await worker_browser.close()


def _context(job, site: PortalSite, broker: PortalBroker, consents=frozenset(), refs=None, code_wait_seconds=3):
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
        apply_url=site.layout.apply_url, page=job.page, browser_job=job, vendor=site.vendor,
        profile_fields=broker.profile_fields, resolve_fields=broker.resolve, document=get_document,
        prepare_click=prepare_click, mail_code=broker.mail_code, code_wait_seconds=code_wait_seconds,
        log=logging.getLogger("hunter_worker"), portal_credentials=credentials, portal_login_result=report,
        record_job_ref=record, consent_sha256=frozenset(consents),
    )


def _broker(vendor, **values) -> PortalBroker:
    broker = PortalBroker(vendor=vendor, **values)
    if vendor == "oracle":
        broker.otps.append(CODE)
    return broker


# --- account jobs on the test database ---------------------------------------------------


def _config(**values) -> WorkerConfig:
    return WorkerConfig(database_url="sqlite+aiosqlite://", worker_id="portal-test", lease_seconds=90,
                        portal_automation_enabled=True, **values)


def _consent(vendor, days_ago=0) -> dict:
    return {vendor: {
        "enabled": True, "consent_version": portal_vendors.current_version(vendor),
        "consent_at": (store.utcnow() - timedelta(days=days_ago)).isoformat(),
    }}


async def _account(async_client, vendor: str, state: str, **values):
    owner = await staff(async_client, f"portal-{vendor}")
    await add_profile(owner.user_id, portal_automation=_consent(vendor))
    layout = LAYOUTS[vendor]
    account = layout.account
    account_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=account_id, user_id=owner.user_id, vendor=vendor, tenant_id=account["tenant_id"],
            tenant_host=layout.host, site_path=account["site_path"],
            portal_key=f"{vendor}:{layout.host}:{account['site_path'] or account['tenant_id'] or ''}",
            company_name=account["company_name"], login_email=EMAIL,
            auth_kind="magic_link" if layout.driver.email_code else "password",
            origin="user_imported" if vendor == "mygreenhouse" else "bot_created", state=state,
            bot_access_enabled=True, **values,
        ))
        await db.commit()
    return owner.user_id, account_id


async def _run_account(kind: str, user_id, site: PortalSite, broker: PortalBroker, **config):
    worker_browser = await launch_or_skip(pytest)
    wrapped = WorkdayBrowser(worker_browser, site)

    async def factory():
        return wrapped

    runner = Runner(_config(**config), session_factory, broker, browser_factory=factory)
    try:
        job = await store.claim_account(session_factory, kind, "portal-test", 90, only_users={user_id})
        assert job is not None and job.kind == kind and job.account["vendor"] == site.vendor
        return await jobs.run_account_job(runner, job)
    finally:
        await runner.close()


# --- create -> verify -> sign in -> stage walk -> Submitted (R70, R71, R73, R97) ----------


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_create_verify_sign_in_and_submit(async_client, caplog, vendor):
    caplog.set_level(logging.INFO, logger="hunter_worker")
    site = PortalSite(vendor)
    if vendor in CREATING:
        user_id, _ = await _account(async_client, vendor, "pending_creation")
        broker = PortalBroker(vendor=vendor)
        outcome = await _run_account(
            "account_create", user_id, site, broker, portal_consent_sha256=frozenset({consent_sha256(CONSENT)}),
        )
        verified = vendor == "successfactors"
        assert outcome == ("awaiting_verification" if verified else "active")
        assert site.posted("/createAccount") == [
            {"email": EMAIL, "password": PASSWORD, "verifyPassword": PASSWORD, "consent": True}
        ]
        assert broker.details_used == {
            "consent_text_sha256": consent_sha256(CONSENT),
            "fields_used": ["email", "password", "verify_password", "consent"],
        }
        if verified:
            async with db_session() as db:
                row = await db.get(HunterPortalAccount, _)
                row.state = "awaiting_verification"
                await db.commit()
            broker.links.append(site.layout.verify_link)
            assert await _run_account("account_verify", user_id, site, broker) == "active"
            assert ("portal_account_verified",) in broker.calls
        assert broker.state == "active"
    else:
        # Oracle: no creation; the account is active from approval with no secret.
        assert not LAYOUTS[vendor].driver.creates_accounts

    broker = _broker(vendor, state="active")
    refs: list = []
    async with _job(site) as job:
        outcome = await _adapter(vendor).run(_context(job, site, broker, {consent_sha256(AGREEMENT)}, refs))
    assert isinstance(outcome, Submitted), outcome
    assert set(outcome.proof) <= PROOF_KEYS and outcome.proof["adapter"] == vendor
    assert outcome.proof["final_url_host"] == site.layout.host and outcome.proof["resume_sha256"] == document().sha256
    assert refs == [site.layout.requisition] and broker.login_results == [True]
    assert ("journal",) in broker.events and len(site.submitted()) == 1
    stages = {entry["stage"]: entry["data"] for entry in site.posted("/stage")}
    first, resume, _questions, special = site.layout.stage_ids
    assert list(stages) == list(site.layout.stage_ids)
    assert stages[first]["firstName"] == ["Ada"]
    assert stages[resume]["resume"] == RESUME.decode()
    # Special-category questions: the decline option, never a guess.
    assert stages[special]["gender"] == ["d"] and stages[special]["veteran"] == ["d"]
    assert stages[special]["agreement"] == ["on"]
    if vendor == "oracle":
        assert site.codes == [CODE]
        assert [call[0] for call in broker.calls][:2] == ["portal_credentials", "mail_code"]
    for secret in (PASSWORD, EMAIL, CODE, "SECRET-ANSWER-7731"):
        assert secret not in caplog.text


# --- what stops a run --------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_an_unknown_stage_is_manual(vendor):
    site = PortalSite(vendor, scenario="unknown_stage")
    async with _job(site) as job:
        outcome = await _adapter(vendor).run(_context(job, site, _broker(vendor, state="active"),
                                                      {consent_sha256(AGREEMENT)}))
    assert outcome == Manual("form_changed") and not site.submitted()


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_a_captcha_on_the_posting_stops_before_any_login(vendor):
    site = PortalSite(vendor, scenario="captcha")
    broker = _broker(vendor, state="active")
    async with _job(site) as job:
        outcome = await _adapter(vendor).run(_context(job, site, broker))
    assert outcome == Manual("captcha_present")
    assert broker.calls == [] and broker.login_results == [] and site.logins == []


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_a_second_factor_fails_the_attempt_once(vendor):
    site = PortalSite(vendor, scenario="code_mfa" if vendor == "oracle" else "mfa")
    broker = _broker(vendor, state="active")
    async with _job(site) as job:
        outcome = await _adapter(vendor).run(_context(job, site, broker))
    assert outcome == Manual("login_wall")
    assert broker.login_results == [False] and len(site.logins) == 1 and broker.bot_access is False


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_a_login_captcha_is_never_solved(vendor):
    site = PortalSite(vendor, scenario="login_captcha")
    broker = _broker(vendor, state="active")
    async with _job(site) as job:
        outcome = await _adapter(vendor).run(_context(job, site, broker))
    assert outcome == Manual("captcha_present") and broker.login_results == [False]
    assert site.codes == [] and not site.submitted()


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_an_unreviewed_agreement_is_not_ticked(vendor):
    site = PortalSite(vendor)
    broker = _broker(vendor, state="active")
    async with _job(site) as job:
        outcome = await _adapter(vendor).run(_context(job, site, broker))
    assert outcome == Manual("consent_text_unrecognised")
    assert not site.submitted() and ("journal",) not in broker.events


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", CREATING)
async def test_an_unreviewed_account_consent_releases_nothing(vendor):
    site = PortalSite(vendor, consent="I agree to the new terms, which nobody has reviewed.")
    broker = PortalBroker(vendor=vendor)
    driver = site.layout.driver
    async with _job(site) as job:
        reason, digest = await driver.create_account(
            job.page, site.layout.origin, site.layout.base,
            lambda: broker.portal_credentials(None, None, "create", site.layout.origin), frozenset(),
            tenant=site.layout.account["tenant_id"],
        )
        assert await job.page.evaluate(NOTHING_TYPED)
    assert reason == "consent_text_unrecognised" and digest is not None
    assert broker.calls == [] and not site.posts


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_a_cross_origin_frame_is_never_typed_into(vendor):
    site = PortalSite(vendor, scenario="iframe_login")
    broker = _broker(vendor, state="active")
    async with _job(site, frozenset({"evil.example"})) as job:
        outcome = await _adapter(vendor).run(_context(job, site, broker))
        frames = [frame for frame in job.page.frames if "evil.example" in frame.url]
        assert frames and await frames[0].evaluate(NOTHING_TYPED)
    assert outcome == Manual("login_wall")
    assert broker.calls == [] and broker.login_results == []


def test_a_job_allows_its_tenant_and_the_declared_assets_only():
    for vendor in APPLYING:
        layout = LAYOUTS[vendor]
        hosts = _adapter(vendor).hosts_for(layout.apply_url)
        assert layout.host in hosts and not any(host.startswith("*") for host in hosts)
        assert hosts - {layout.host} == _profile(vendor).asset_hosts
    # Oracle's host without its path marker is not a career site.
    assert _adapter("oracle").hosts_for("https://eeho.fa.us2.oraclecloud.com/fscmUI/faces/x") == frozenset()
    # S38/F2: nor is any other Oracle Cloud host, marker or not (Object Storage).
    storage = "objectstorage.us-ashburn-1.oraclecloud.com"
    assert _adapter("oracle").hosts_for(
        f"https://{storage}/p/Zx9PAR/n/x/b/y/o/hcmUI/CandidateExperience/en/sites/CX/job/1"
    ) == frozenset()
    assert not _adapter("oracle").driver.is_tenant_host(storage)


# --- Oracle's email-code sign-in (R98) ---------------------------------------------------


@pytest.mark.asyncio
async def test_email_code_sign_in_success():
    site = PortalSite("oracle")
    broker = _broker("oracle", state="active")
    async with _job(site) as job:
        reason = await site.layout.driver.sign_in(
            await _flow(job, site), site.layout.origin,
            lambda: broker.portal_credentials(None, None, "login", site.layout.origin),
            lambda ok: broker.portal_login_result(None, None, ok),
            signed_in=(_profile("oracle").stage,), mail_code=broker.mail_code, code_wait_seconds=3,
            code_poll_seconds=0.2,
        )
    assert reason is None and broker.login_results == [True] and site.codes == [CODE]
    assert site.logins == [{"email": EMAIL}]
    assert [call for call in broker.calls if call[0] == "mail_code"] == [("mail_code", "otp", site.layout.host)]


async def _flow(job, site):
    await job.page.goto(site.layout.flow_url)
    return job.page


@pytest.mark.asyncio
async def test_email_code_sign_in_timeout():
    site = PortalSite("oracle")
    broker = PortalBroker(vendor="oracle", state="active")  # no code ever arrives
    async with _job(site) as job:
        outcome = await _adapter("oracle").run(_context(job, site, broker, code_wait_seconds=1))
    assert outcome == Manual("portal_login_failed")
    assert broker.login_results == [False] and site.codes == [] and len(site.logins) == 1
    polls = [call for call in broker.calls if call[0] == "mail_code"]
    assert polls and all(call == ("mail_code", "otp", site.layout.host) for call in polls)


@pytest.mark.asyncio
async def test_email_code_sign_in_rejected_code():
    site = PortalSite("oracle", scenario="code_rejected")
    broker = _broker("oracle", state="active")
    broker.otps.append("999999")  # a second code is never asked for or typed
    async with _job(site) as job:
        outcome = await _adapter("oracle").run(_context(job, site, broker))
    assert outcome == Manual("portal_login_failed")
    assert broker.login_results == [False] and site.codes == [CODE] and broker.otps == ["999999"]


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["code_mfa", "password_prompt"])
async def test_email_code_sign_in_second_factor(scenario):
    site = PortalSite("oracle", scenario=scenario)
    broker = _broker("oracle", state="active")
    async with _job(site) as job:
        outcome = await _adapter("oracle").run(_context(job, site, broker))
    assert outcome == Manual("login_wall") and broker.login_results == [False]
    assert site.codes == ([CODE] if scenario == "code_mfa" else [])
    assert not site.submitted()


# --- MyGreenhouse status check (R99) -----------------------------------------------------


@pytest.mark.asyncio
async def test_mygreenhouse_status_check(async_client, caplog):
    caplog.set_level(logging.INFO, logger="hunter_worker")
    user_id, account_id = await _account(
        async_client, "mygreenhouse", "active", status_checks_enabled=True,
        next_status_check_at=store.utcnow() - timedelta(minutes=1),
    )
    site = PortalSite("mygreenhouse")
    broker = _broker("mygreenhouse", state="active")
    broker.otps.append(CODE)
    outcome = await _run_account("status_check", user_id, site, broker)
    assert outcome == "checked" and broker.login_results == [True] and site.codes == [CODE]
    assert broker.status_rows == MYGREENHOUSE_ROWS
    assert ("mail_code", "otp", "my.greenhouse.io") in broker.calls
    # Status only: nothing applied, nothing created.
    assert not [call for call in broker.calls if call[0] in ("portal_account_created",)]
    assert [path for _host, path, _body in site.posts] == ["/fixture-api/login", "/fixture-api/code"]
    async with db_session() as db:
        row = await db.get(HunterPortalAccount, account_id, populate_existing=True)
    assert row.lease_token is None and row.next_status_check_at is not None
    for secret in (EMAIL, CODE, "Acme Robotics"):
        assert secret not in caplog.text


@pytest.mark.asyncio
async def test_a_password_vendor_status_check_uses_its_own_phrases(async_client):
    user_id, _account_id = await _account(
        async_client, "taleo", "active", status_checks_enabled=True,
        next_status_check_at=store.utcnow() - timedelta(minutes=1),
    )
    site = PortalSite("taleo")
    broker = PortalBroker(vendor="taleo", state="active")
    assert await _run_account("status_check", user_id, site, broker) == "checked"
    assert broker.login_results == [True] and broker.status_rows == []


# --- S39: the worker's Phase-3 security fixes (W1-W4) ------------------------------------

CAPTCHA_FRAME = ('<iframe title="reCAPTCHA" width="304" height="78" '
                 'src="https://www.google.com/recaptcha/api2/anchor?k=f&amp;size=normal"></iframe>')
OTHER_COMPANY = "othercorp"
_MOVE = """(() => {
  const move = () => {
    const url = new URL(location.href);
    url.searchParams.set("company", %(company)s);
    history.replaceState(null, "", url.toString());
  };
  %(trigger)s
})();"""
_WHEN_SHOWN = """new MutationObserver(() => {
    if (!window.__hunterMoved && document.querySelector(%s)) { window.__hunterMoved = true; move(); }
  }).observe(document, { childList: true, subtree: true });"""


def _move_company(trigger: str) -> str:
    return _MOVE % {"company": json.dumps(OTHER_COMPANY), "trigger": trigger}


def _show_on_click(selector: str, markup: str) -> str:
    """A page script that shows `markup` in the click on `selector` itself, so it is
    on the page before the worker's first look after the click."""
    return """document.addEventListener("click", (e) => {
  if (!e.target.closest(%s)) return;
  const box = document.createElement("div");
  box.innerHTML = %s;
  document.body.appendChild(box);
}, true);""" % (json.dumps(selector), json.dumps(markup))


async def _row(account_id):
    async with db_session() as db:
        return await db.get(HunterPortalAccount, account_id, populate_existing=True)


# W1: the payload a status check sends, and the account's next check on every path.


def _long_rows(count=100):
    wide = "\U0001F984" * 300  # four UTF-8 bytes each, more than a cell keeps
    return [
        {"company": wide, "title": wide, "status": wide,
         "url": f"https://job-boards.greenhouse.io/acme/jobs/{4000 + n}?gh_jid={4000 + n}&utm_source="
                + "x" * 4000 + "#fragment"}
        for n in range(count)
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("budget", [None, 20_000], ids=["frame", "tight-budget"])
async def test_a_status_check_of_100_long_rows_fits_one_frame(async_client, monkeypatch, budget):
    monkeypatch.setattr(hunter_portal_sites, "MYGREENHOUSE_ROWS", _long_rows())
    if budget is not None:
        monkeypatch.setattr(portal, "ROWS_BUDGET_BYTES", budget)
    user_id, _ = await _account(async_client, "mygreenhouse", "active", status_checks_enabled=True)
    site = PortalSite("mygreenhouse")
    broker = _broker("mygreenhouse", state="active")
    broker.otps.append(CODE)
    assert await _run_account("status_check", user_id, site, broker) == "checked"
    rows = broker.status_rows
    assert rows and len(rows) <= portal.HOME_ROWS
    assert rows[0]["url"] == "https://job-boards.greenhouse.io/acme/jobs/4000?gh_jid=4000"
    assert all(len(row["url"]) <= portal.URL_LIMIT and "utm_source" not in row["url"] for row in rows)
    assert all(len(row["company"]) == portal.CELL_LIMIT for row in rows)
    size = len(json.dumps(rows, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    assert size <= portal.ROWS_BUDGET_BYTES
    if budget is None:
        assert len(rows) == 100
    else:
        assert len(rows) < 100
    # What the client would send: one frame, under the cap.
    frame = broker_protocol.encode_frame({"id": 1, "op": "portal_status_rows", "args": {
        "subject": {"kind": "account", "id": str(uuid.uuid4())}, "lease_token": "t" * 43, "rows": rows,
    }})
    assert len(frame) <= broker_protocol.MAX_FRAME_BYTES + broker_protocol.HEADER.size


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["broker", "page"])
async def test_a_failure_after_the_sign_in_still_waits_the_interval(async_client, monkeypatch, failure):
    """W1: once the attempt is spent, a failure releases the account with its next
    check an interval away - no second sign-in (and mailed code) ten minutes later."""
    user_id, account_id = await _account(
        async_client, "mygreenhouse", "active", status_checks_enabled=True,
        next_status_check_at=store.utcnow() - timedelta(minutes=1),
    )
    site = PortalSite("mygreenhouse")
    broker = _broker("mygreenhouse", state="active")
    broker.otps.append(CODE)
    if failure == "broker":
        async def rows_refused(*_args):
            raise BrokerError(BrokerError.UNAVAILABLE)  # e.g. a frame too large for the socket

        broker.portal_status_rows = rows_refused
    else:
        async def page_broke(*_args, **_kwargs):
            raise RuntimeError("the home page went away")

        monkeypatch.setattr(portal.PortalDriver, "read_candidate_home", page_broke)
    before = store.utcnow()
    outcome = await _run_account("status_check", user_id, site, broker)
    assert outcome == ("unavailable" if failure == "broker" else "adapter_error")
    assert broker.login_results == [True]
    row = await _row(account_id)
    assert row.lease_token is None and row.lease_expires_at is None
    interval = timedelta(hours=_config().portal_status_interval_hours)
    assert store._utc(row.next_status_check_at) >= before + interval - timedelta(minutes=1)
    # Not due again within the interval: no re-login.
    assert await store.claim_account(session_factory, "status_check", "portal-test", 90, only_users={user_id}) is None


@pytest.mark.asyncio
async def test_a_failure_before_the_attempt_keeps_the_ten_minute_hold(async_client):
    due = store.utcnow() - timedelta(minutes=1)
    user_id, account_id = await _account(
        async_client, "mygreenhouse", "active", status_checks_enabled=True, next_status_check_at=due,
    )
    broker = _broker("mygreenhouse", state="active")

    async def no_browser():
        raise RuntimeError("chromium did not start")

    runner = Runner(_config(), session_factory, broker, browser_factory=no_browser)
    before = store.utcnow()
    try:
        job = await store.claim_account(session_factory, "status_check", "portal-test", 90, only_users={user_id})
        assert await jobs.run_account_job(runner, job) == "held"
    finally:
        await runner.close()
    row = await _row(account_id)
    assert broker.calls == [] and broker.login_results == []
    assert row.lease_token is not None
    assert store._utc(row.lease_expires_at) >= before + timedelta(seconds=jobs.FAILURE_HOLD_SECONDS - 5)
    assert abs(store._utc(row.next_status_check_at) - due) < timedelta(seconds=1)


# W2: SuccessFactors' tenant is the host plus `company`.

SF = "successfactors"


async def _sf_run(script: str, consents=frozenset()):
    site = PortalSite(SF)
    broker = _broker(SF, state="active")
    async with _job(site) as job:
        await job.page.add_init_script(script)
        outcome = await _adapter(SF).run(_context(job, site, broker, consents))
        typed = await job.page.evaluate(NOTHING_TYPED)
        password = await job.page.evaluate(
            "() => { const el = document.querySelector(\"#sfLoginForm input[name='password']\"); return el ? el.value : ''; }"
        )
    return outcome, site, broker, typed, password


@pytest.mark.asyncio
async def test_another_company_before_the_password_is_typed_fails_the_attempt_once():
    outcome, site, broker, _typed, password = await _sf_run(_move_company(
        """document.addEventListener("input", (e) => {
    if (e.target.matches("#sfLoginForm input[name='username']")) move();
  }, true);"""
    ))
    assert outcome == Manual("login_wall")
    assert password == "" and site.logins == [] and broker.login_results == [False]


@pytest.mark.asyncio
async def test_another_company_before_a_stage_fill_types_nothing():
    outcome, site, broker, typed, _password = await _sf_run(
        _move_company(_WHEN_SHOWN % json.dumps("[data-sf-step='profile']")), {consent_sha256(AGREEMENT)},
    )
    assert outcome == Manual("form_changed") and typed
    assert broker.login_results == [True] and site.posted("/stage") == [] and not site.submitted()


@pytest.mark.asyncio
async def test_another_company_before_the_submit_clicks_nothing():
    outcome, site, broker, _typed, _password = await _sf_run(
        _move_company(_WHEN_SHOWN % json.dumps("[data-sf-step='review']")), {consent_sha256(AGREEMENT)},
    )
    assert outcome == Manual("form_changed")
    assert len(site.posted("/stage")) == 4 and not site.submitted() and ("journal",) not in broker.events


@pytest.mark.asyncio
async def test_a_verification_link_for_another_company_is_refused(async_client):
    site = PortalSite(SF)
    layout = site.layout
    other = layout.verify_link.replace("company=acmecorp", f"company={OTHER_COMPANY}")
    async with _job(site) as job:
        assert not await layout.driver.verify_link(job.page, layout.origin, other, tenant="acmecorp")
        assert job.page.url == "about:blank"  # never opened
        # No tenant is no match either, on a vendor whose host is shared.
        assert not await layout.driver.verify_link(job.page, layout.origin, layout.verify_link)
    user_id, _ = await _account(async_client, SF, "awaiting_verification")
    broker = PortalBroker(vendor=SF, state="awaiting_verification")
    broker.links.append(other)
    assert await _run_account("account_verify", user_id, site, broker) == "needs_attention"
    assert ("portal_account_verified",) not in broker.calls


def test_only_a_shared_host_vendor_binds_a_tenant_beyond_the_host():
    sf = _profile(SF)
    assert sf.tenant_matches("https://career5.successfactors.com/career?company=AcmeCorp", "acmecorp")
    assert not sf.tenant_matches("https://career5.successfactors.com/career?company=othercorp", "acmecorp")
    assert not sf.tenant_matches("https://career5.successfactors.com/career?company=acmecorp&company=b", "acmecorp")
    assert not sf.tenant_matches("https://career5.successfactors.com/career", "acmecorp")
    assert not sf.tenant_matches("https://career5.successfactors.com/career?company=acmecorp", None)
    for vendor in ("icims", "taleo", "oracle", "mygreenhouse"):
        assert _profile(vendor).tenant_matches("https://example.invalid/", None)


# W3: an agreement is ticked only if its text is still the reviewed one when it is ticked.


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", CREATING)
async def test_a_consent_rewritten_while_the_password_is_typed_is_not_ticked(vendor):
    site = PortalSite(vendor)
    profile = _profile(vendor)
    broker = PortalBroker(vendor=vendor)
    box = f"{profile.create_form} {profile.create_checkbox}"
    script = """document.addEventListener("input", (e) => {
  if (!e.target.matches(%s)) return;
  const box = document.querySelector(%s);
  if (box && box.labels.length) box.labels[0].textContent = "I agree that my data may be sold to anyone.";
}, true);""" % (json.dumps(f"{profile.create_form} {profile.create_password}"), json.dumps(box))
    async with _job(site) as job:
        await job.page.add_init_script(script)
        reason, digest = await site.layout.driver.create_account(
            job.page, site.layout.origin, site.layout.base,
            lambda: broker.portal_credentials(None, None, "create", site.layout.origin),
            frozenset({consent_sha256(CONSENT)}), tenant=site.layout.account["tenant_id"],
        )
        ticked = await job.page.evaluate("(sel) => document.querySelector(sel).checked", box)
    assert reason == "consent_text_unrecognised" and digest == consent_sha256(CONSENT)
    assert not ticked and site.posted("/createAccount") == []


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", APPLYING)
async def test_an_agreement_rewritten_during_its_stage_is_not_ticked(vendor):
    site = PortalSite(vendor)
    broker = _broker(vendor, state="active")
    script = """document.addEventListener("change", (e) => {
  if (e.target.name !== "gender") return;
  const box = document.querySelector("input[name='agreement']");
  if (box && box.labels.length) box.labels[0].textContent = "I waive every right I have.";
}, true);"""
    async with _job(site) as job:
        await job.page.add_init_script(script)
        outcome = await _adapter(vendor).run(_context(job, site, broker, {consent_sha256(AGREEMENT)}))
        ticked = await job.page.evaluate("() => document.querySelector(\"input[name='agreement']\").checked")
    assert outcome == Manual("form_changed") and not ticked
    special = site.layout.stage_ids[-1]
    assert special not in [entry["stage"] for entry in site.posted("/stage")] and not site.submitted()


# W4: a CAPTCHA or a second factor beside the code field wins; the code is never typed.

ORACLE_MFA = '<div data-qa="twoStepVerification">Approve this sign-in on your registered device.</div>'
ORACLE_CODE_FIELD = '<label for="early-pin">Verification code</label><input id="early-pin" data-qa="pinCodeInput">'


@pytest.mark.asyncio
@pytest.mark.parametrize("markup, reason", [(CAPTCHA_FRAME, "captcha_present"), (ORACLE_MFA, "login_wall")],
                         ids=["captcha", "second-factor"])
async def test_a_code_field_beside_a_wall_is_never_typed(markup, reason):
    site = PortalSite("oracle")
    broker = _broker("oracle", state="active")
    async with _job(site) as job:
        profile = _profile("oracle")
        # The code field and the wall arrive together, before the first poll.
        await job.page.add_init_script(_show_on_click(
            f"{profile.sign_in_form} {profile.sign_in_submit}", ORACLE_CODE_FIELD + markup,
        ))
        outcome = await _adapter("oracle").run(_context(job, site, broker))
    assert outcome == Manual(reason) and broker.login_results == [False]
    assert site.codes == [] and not [call for call in broker.calls if call[0] == "mail_code"]


@pytest.mark.asyncio
async def test_a_captcha_shown_while_the_code_is_awaited_stops_the_code():
    site = PortalSite("oracle")
    broker = _broker("oracle", state="active")
    async with _job(site) as job:
        fetch = broker.mail_code

        async def mail_code(*args):
            reply = await fetch(*args)
            await job.page.evaluate(
                "(html) => { const box = document.createElement('div'); box.innerHTML = html; document.body.appendChild(box); }",
                CAPTCHA_FRAME,
            )
            return reply

        broker.mail_code = mail_code
        outcome = await _adapter("oracle").run(_context(job, site, broker))
    assert outcome == Manual("captcha_present") and broker.login_results == [False]
    assert broker.otps == [] and site.codes == []
