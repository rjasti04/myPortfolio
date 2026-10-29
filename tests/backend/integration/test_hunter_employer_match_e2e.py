"""Spec 2026-10-28, R37: a LinkedIn job reaches the employer's own form with
nobody approving anything.

Both run in Autonomous mode past warm-up. After setup no user-facing route is
called: the alert is processed by the mail path, the paste is the one intake
call, and from there only the discovery pass and the autopilot's steps act.
Every fetch goes to the shared MockTransport, so nothing touches the network.
"""

import copy
import html
import uuid
from datetime import timedelta
from email.message import EmailMessage
from urllib.parse import quote, urlsplit

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update

from server.config import settings
from server.hunter_worker import store
from server.models.hunter import (
    HunterApplication, HunterApplicationEvent, HunterCompanyLookup, HunterMailCode, HunterMailConnection,
    HunterPortalAccount, HunterPosting, HunterProfile,
)
from server.models.user import User
from server.services.hunter import autopilot, broker, discovery, mail_rules, mail_sync, portal_gate, postings
from tests.backend.hunter_automation_helpers import MONDAY_10, READY_PROFILE, set_profile
from tests.backend.hunter_helpers import (
    SAMPLE_RESUME, Vendor, db_session, make_account, make_master, public_resolver, stub_converse,
)
from tests.backend.hunter_worker_helpers import session_factory

NOW = MONDAY_10
TRUSTED = "mx.google.com"
JD = (
    "We are hiring a Senior Software Engineer to build payment services in Python and PostgreSQL. "
    "You will own Kafka pipelines, write design documents and mentor engineers across the team."
)
AUTONOMOUS = {
    "apply_mode": "autonomous", "auto_mode_confirmed_at": NOW - timedelta(days=1), "warmup_remaining": 0,
    "auto_min_fit_score": 0, **READY_PROFILE,
}


@pytest_asyncio.fixture
async def autonomous(setup_db, monkeypatch):
    """The switches on; every posting another test left parked (`ambiguous`
    is never selected again) and the resolver's cache empty."""
    for name in ("HUNTER_EMPLOYER_MATCH_ENABLED", "HUNTER_WORKER_ENABLED"):
        monkeypatch.setattr(settings, name, True)
    async with db_session() as db:
        await db.execute(update(HunterPosting).values(employer_match_state="ambiguous"))
        await db.execute(delete(HunterCompanyLookup))
        await db.commit()
    stub_converse(monkeypatch, lambda messages, documents=None, system=None: copy.deepcopy(SAMPLE_RESUME))
    yield


def route_fetches(monkeypatch, vendor):
    """Every description fetch - the intake's, the match's and the
    enrichment sweep's - goes to `vendor`."""
    real = postings.guarded_get

    async def routed(url, **kwargs):
        return await real(url, **{**kwargs, "transport": vendor.transport, "resolver": public_resolver})

    monkeypatch.setattr(postings, "guarded_get", routed)


# The catalog questions a tailored package plans by default. The owner has
# settled each one (here: declined to answer), so no answer is left to ask.
SETTLED_QUESTIONS = (
    "how_did_you_hear", "desired_salary_range", "eeo_sex_gender", "github_url", "linkedin_url", "notice_period",
    "willing_to_relocate", "needs_sponsorship_future", "needs_sponsorship_now", "work_auth_us",
)


async def autonomous_user(async_client, label):
    account = await make_account(async_client, label)
    await make_master(async_client, account)
    await set_profile(account.user_id, contact_email=f"{label}@example.com", **AUTONOMOUS)
    for key in SETTLED_QUESTIONS:
        saved = await async_client.put(f"/api/hunter/answers/{key}", json={"answer_mode": "decline"},
                                       headers=account.headers)
        assert saved.status_code == 200, (key, saved.text)
    return account


async def application_of(user_id) -> HunterApplication:
    async with db_session() as db:
        (application,) = (
            await db.execute(select(HunterApplication).where(HunterApplication.user_id == user_id))
        ).scalars().all()
        return application


def job_id() -> str:
    return str(uuid.uuid4().int)[:10]


async def autopilot_pass():
    await autopilot.tailor_queued(db_session, NOW)
    await autopilot.auto_approve(db_session, NOW)



# --- 1. a LinkedIn alert, onto the employer's Greenhouse form ------------------------------------


def linkedin_alert(linkedin_id: str, title: str, company: str) -> bytes:
    message = EmailMessage()
    message["Authentication-Results"] = f"{TRUSTED}; dkim=pass header.i=@linkedin.com header.s=s1"
    message["From"] = "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>"
    message["To"] = "ada@example.com"
    message["Subject"] = f"{title}: {company} and more"
    message["Message-ID"] = f"<{uuid.uuid4().hex}@notifications.linkedin.example>"
    message["Date"] = "Mon, 05 Oct 2026 08:00:00 +0000"
    message.set_content(
        "Your job alert for software engineer in Austin, TX\n\n"
        f"{title}\n{company}\nAustin, TX (Hybrid)\n"
        f"View job: https://www.linkedin.com/comm/jobs/view/{linkedin_id}/?trackingId=AbC123&refId=xyz\n\n"
        "---------------------------------------------------------\n\n"
        "Unsubscribe: https://www.linkedin.com/comm/psettings/email-unsubscribe\n"
    )
    return message.as_bytes()


def greenhouse_board(vendor, token, name, gh_id, title):
    listed = {"id": gh_id, "title": title, "location": {"name": "Austin, TX"},
              "absolute_url": f"https://careers.example/jobs?gh_jid={gh_id}", "updated_at": "2026-10-01T00:00:00Z"}
    job = {**listed, "company_name": name, "content": html.escape(f"<p>{name}: {JD}</p>")}
    vendor.routes[f"/v1/boards/{token}"] = lambda _r: httpx.Response(200, json={"name": name})
    vendor.routes[f"/v1/boards/{token}/jobs"] = lambda _r: httpx.Response(200, json={"jobs": [listed], "meta": {}})
    vendor.routes[f"/v1/boards/{token}/jobs/{gh_id}"] = lambda _r: httpx.Response(200, json=job)


@pytest.mark.asyncio
async def test_linkedin_alert_to_greenhouse_is_scheduled_on_the_employer_form(async_client, autonomous, monkeypatch):
    account = await autonomous_user(async_client, "e2e-alert")
    name = f"Zentrix{uuid.uuid4().hex[:8]}"
    token, linkedin_id, gh_id = name.lower(), job_id(), 4_100_001
    vendor = Vendor()
    greenhouse_board(vendor, token, name, gh_id, "Senior Software Engineer")
    route_fetches(monkeypatch, vendor)
    async with db_session() as db:
        db.add(HunterMailConnection(
            id=uuid.uuid4(), user_id=account.user_id, provider="forward_inbound", state="active",
            inbound_address=f"u-{uuid.uuid4().hex[:10]}@in.example",
        ))
        await db.commit()

    # The alert: a LinkedIn job, its title and company from the alert itself (R5, R6).
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        connection = await db.scalar(
            select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id)
        )
        facts = mail_rules.parse(linkedin_alert(linkedin_id, "Sr. Software Engineer", name), trusted_authserv_id=TRUSTED)
        await mail_sync.process_message(db, user, connection, facts)
    assert vendor.requests == []  # LinkedIn is never fetched for an alert
    application = await application_of(account.user_id)
    assert application.target == "linkedin"
    async with db_session() as db:
        p1 = await db.get(HunterPosting, application.posting_id)
    assert (p1.canonical_key, p1.company) == (f"linkedin:{linkedin_id}", name)

    # The discovery pass finds the job on the employer's board and moves it there.
    tally = await discovery.run_pass(db_session, NOW, transport=vendor.transport, resolver=public_resolver)
    assert tally.get("employer_matched") == 1, tally
    application = await application_of(account.user_id)
    assert (application.status, application.target) == ("queued", "greenhouse")

    await autopilot_pass()
    application = await application_of(account.user_id)
    assert application.status == "scheduled", (application.status, application.block_reason)
    assert application.executor == "form_bot" and application.approved_by == "system"
    url = urlsplit(application.apply_url)
    assert (url.hostname, url.path) == ("boards.greenhouse.io", "/embed/job_app")
    assert f"for={token}" in url.query and f"token={gh_id}" in url.query
    assert all(host == "boards-api.greenhouse.io" or host.endswith("lever.co") or host.endswith("ashbyhq.com")
               for host in {request.url.host for request in vendor.requests})


# --- 2. a pasted LinkedIn link, onto the employer's Workday site -------------------------------

TENANT = "acme.wd5.myworkdayjobs.com"
WORKDAY_JOB = f"https://{TENANT}/en-US/External/job/Austin-TX/Engineer_R-1234"


def guest_page(linkedin_id: str) -> str:
    external = (
        f"https://www.linkedin.com/jobs/view/externalApply/{linkedin_id}?url={quote(WORKDAY_JOB, safe='')}"
        "&amp;urlHash=abc"
    )
    return (
        '<html><body><h2 class="top-card-layout__title">Senior Software Engineer</h2>'
        '<a class="topcard__org-name-link" href="https://www.linkedin.com/company/acme">Acme</a>'
        f'<code id="applyUrl" style="display: none"><!--"{external}"--></code>'
        f'<div class="show-more-less-html__markup"><p>{JD}</p></div></body></html>'
    )


def workday_verification(link: str) -> bytes:
    """Workday's account-verification mail for the `acme` tenant, DKIM-aligned
    as `test_hunter_mail_rules` builds it."""
    message = EmailMessage()
    message["Authentication-Results"] = f"{TRUSTED}; dkim=pass header.i=@myworkday.com header.s=s1; spf=pass"
    message["From"] = "Acme Careers <acme@myworkday.com>"
    message["To"] = "e2e-workday@example.com"
    message["Subject"] = "Verify your Acme candidate account"
    message["Message-ID"] = f"<{uuid.uuid4().hex}@myworkday.example>"
    message["Date"] = "Mon, 05 Oct 2026 10:01:00 +0000"
    message.set_content(f"Please verify your email address for your acme candidate account:\n{link}\n")
    return message.as_bytes()


@pytest.mark.asyncio
async def test_pasted_linkedin_link_to_workday_creates_the_account_and_is_scheduled(
    async_client, autonomous, monkeypatch
):
    monkeypatch.setattr(settings, "HUNTER_PORTAL_AUTOMATION_ENABLED", True)
    account = await autonomous_user(async_client, "e2e-workday")
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        portal_gate.record(profile, "workday", True, NOW)
        portal_gate.record_autonomous(profile, "workday", True, NOW)
        await db.commit()
    linkedin_id = job_id()
    vendor = Vendor()
    vendor.routes[f"/jobs-guest/jobs/api/jobPosting/{linkedin_id}"] = lambda _r: httpx.Response(
        200, text=guest_page(linkedin_id)
    )
    vendor.routes["/wday/cxs/acme/external/job/Austin-TX/Engineer_R-1234"] = lambda _r: httpx.Response(200, json={
        "jobPostingInfo": {"title": "Senior Software Engineer", "jobDescription": f"<p>Acme: {JD}</p>",
                           "location": "Austin, TX", "timeType": "Full time"},
        "hiringOrganization": {"name": "Acme"},
    })
    route_fetches(monkeypatch, vendor)

    pasted = await async_client.post(
        "/api/hunter/links", json={"url": f"https://www.linkedin.com/jobs/view/{linkedin_id}/", "via": "paste"},
        headers=account.headers,
    )
    assert pasted.status_code in (200, 201), pasted.text
    application = await application_of(account.user_id)
    assert application.target == "linkedin" and application.apply_url == WORKDAY_JOB

    tally = await discovery.run_pass(db_session, NOW, transport=vendor.transport, resolver=public_resolver)
    assert tally.get("employer_matched") == 1, tally
    application = await application_of(account.user_id)
    assert (application.status, application.target, application.apply_url) == ("queued", "workday", WORKDAY_JOB)

    # Autonomous approves it and creates the account in the user's name.
    await autopilot_pass()
    application = await application_of(account.user_id)
    assert application.status == "awaiting_verification", (application.status, application.block_reason)
    assert application.block_reason == "portal_account_pending" and application.approved_by == "system"
    async with db_session() as db:
        created = await db.get(HunterPortalAccount, application.portal_account_id)
        event = await db.scalar(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == application.id,
            HunterApplicationEvent.event_type == "auto_approved",
        ))
    assert (created.origin, created.state, created.tenant_host) == ("bot_created", "pending_creation", TENANT)
    assert event.details["executor"] == "portal_bot" and event.details["autonomous"] is True

    # The worker creates the account (R70), its verification mail is matched to
    # it (R71), and the worker's verify step follows the link. Every broker call
    # goes through `dispatch`, as the socket does, on the test's clock.
    monkeypatch.setattr(broker, "utcnow", lambda: NOW)
    subject = {"kind": "account", "id": str(created.id)}
    job = await store.claim_account(session_factory, "account_create", "e2e", 90, NOW, only_users={account.user_id})
    assert job is not None and job.subject_id == created.id
    assert await broker.dispatch(session_factory, "portal_account_created", {
        "subject": subject, "lease_token": job.lease_token,
        "details_used": {"consent_text_sha256": "a" * 64, "fields_used": ["email", "password"]},
    }) == (True, {"state": "awaiting_verification"})
    assert await store.release_account(session_factory, job, now=NOW)

    link = f"https://{TENANT}/en-US/External/activate?token=one-time-e2e"
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        connection = HunterMailConnection(
            id=uuid.uuid4(), user_id=account.user_id, provider="forward_inbound", state="active",
            inbound_address=f"u-{uuid.uuid4().hex[:10]}@in.example",
        )
        db.add(connection)
        await db.commit()
        facts = mail_rules.parse(workday_verification(link), trusted_authserv_id=TRUSTED)
        assert facts.dkim_aligned
        result = await mail_sync.process_message(db, user, connection, facts)
    assert result.action == "code_stored", result
    async with db_session() as db:
        (code,) = (await db.execute(
            select(HunterMailCode).where(HunterMailCode.user_id == account.user_id)
        )).scalars().all()
    assert (code.portal_account_id, code.kind) == (created.id, "verify_link")

    job = await store.claim_account(session_factory, "account_verify", "e2e", 90, NOW, only_users={account.user_id})
    assert job is not None and job.subject_id == created.id
    args = {"subject": subject, "lease_token": job.lease_token}
    assert await broker.dispatch(session_factory, "mail_code", {**args, "kind": "link", "origin_host": TENANT}) == (
        True, {"found": True, "kind": "verify_link", "value": link}
    )
    assert await broker.dispatch(session_factory, "portal_account_verified", args) == (True, {"state": "active"})
    assert await store.release_account(session_factory, job, now=NOW)
    await autopilot.promote_verified(db_session, NOW)
    application = await application_of(account.user_id)
    assert application.status == "scheduled" and application.executor == "portal_bot"
    assert application.scheduled_at is not None and application.portal_account_id == created.id
