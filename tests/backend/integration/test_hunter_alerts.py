"""R78: job-alert mail becomes applications through the R14 intake, from a
DKIM-aligned sender only, with nothing of the body stored and nothing queued."""

import json
import uuid
from email.message import EmailMessage
from pathlib import Path

import pytest
from sqlalchemy import func, select

from server.models.hunter import (
    HunterApplication, HunterMailConnection, HunterMailMessage, HunterPosting, HunterProfile,
)
from server.models.user import User
from server.services.hunter import fetch, mail_rules, mail_sync, postings
from server.services.hunter.fetch import FetchResult
from tests.backend.hunter_helpers import Vendor, db_session, make_account, public_resolver

TRUSTED = "mx.google.com"
UUID = "5ac21346-8e0c-4494-8e7a-3eb92ff77902"
SECRET_LINE = "Ada, these jobs match your profile 7f3c9e"
JD = (
    "Acme is hiring a Backend Engineer to build payment services in Python and PostgreSQL. "
    "You will own Kafka pipelines, write design documents and mentor engineers across the team."
)


def alert(sender, subject, *, text=None, html_body=None, dkim=None, message_id=None) -> bytes:
    message = EmailMessage()
    domain = sender.rsplit("@", 1)[1]
    if dkim is not False:
        message["Authentication-Results"] = f"{TRUSTED}; dkim=pass header.i=@{dkim or domain} header.s=s1"
    message["From"] = f"Alerts <{sender}>"
    message["To"] = "ada@example.com"
    message["Subject"] = subject
    message["Message-ID"] = message_id or f"<{uuid.uuid4().hex}@mail.example>"
    message["Date"] = "Fri, 02 Oct 2026 10:00:00 +0000"
    if html_body is not None:
        message.set_content(html_body, subtype="html")
    else:
        message.set_content(text)
    return message.as_bytes()


@pytest.fixture
def fetched(monkeypatch):
    """Records every JD fetch; Greenhouse answers with a posting."""
    calls = []

    async def fake(url, **_kwargs):
        calls.append(url)
        body = {"title": "Backend Engineer", "company_name": "Acme", "content": f"<p>{JD}</p>",
                "absolute_url": "https://boards.greenhouse.io/acme/jobs/4012345"}
        return FetchResult(200, url, json.dumps(body).encode(), "application/json")

    monkeypatch.setattr(postings, "guarded_get", fake)
    return calls


async def _setup(async_client, label):
    account = await make_account(async_client, label)
    async with db_session() as db:
        db.add(HunterMailConnection(
            id=uuid.uuid4(), user_id=account.user_id, provider="forward_inbound", state="active",
            inbound_address=f"u-{uuid.uuid4().hex[:10]}@in.example",
        ))
        await db.commit()
    return account


async def _process(account, raw):
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        connection = await db.scalar(
            select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id)
        )
        return await mail_sync.process_message(db, user, connection, mail_rules.parse(raw, trusted_authserv_id=TRUSTED))


async def _applications(user_id):
    async with db_session() as db:
        return (
            await db.execute(
                select(HunterPosting, HunterApplication)
                .join(HunterApplication, HunterApplication.posting_id == HunterPosting.id)
                .where(HunterPosting.user_id == user_id)
                .order_by(HunterPosting.canonical_key)
            )
        ).all()


async def _messages(user_id):
    async with db_session() as db:
        return (await db.execute(select(HunterMailMessage).where(HunterMailMessage.user_id == user_id))).scalars().all()


def _assert_no_body_stored(found, messages):
    for posting, _application in found:
        values = [str(getattr(posting, column.key)) for column in HunterPosting.__table__.columns]
        assert not any(SECRET_LINE in value for value in values)
    for row in messages:
        assert row.excerpt_redacted is None
        assert SECRET_LINE not in json.dumps(row.extracted or {})


@pytest.mark.asyncio
async def test_a_linkedin_alert_waits_for_text_and_is_never_fetched(async_client, fetched):
    account = await _setup(async_client, "alert-linkedin")
    html_body = (
        f"<html><body><p>{SECRET_LINE}</p>"
        '<a href="https://www.linkedin.com/comm/jobs/view/3912345678/?trackingId=abc&amp;refId=x">Backend</a>'
        '<a href="https://www.linkedin.com/comm/jobs/view/3912345678/?trackingId=logo">logo</a>'
        '<a href="https://www.linkedin.com/comm/jobs/view/3912345679/?trackingId=def">SRE</a>'
        '<a href="https://www.linkedin.com/comm/psettings/email-unsubscribe?x=1">Unsubscribe</a>'
        "</body></html>"
    )
    raw = alert("jobalerts-noreply@linkedin.com", "Backend Engineer: new jobs", html_body=html_body)
    result = await _process(account, raw)
    assert (result.action, result.message_class) == ("alert_ingested", "job_alert")
    found = await _applications(account.user_id)
    assert [p.canonical_key for p, _ in found] == ["linkedin:3912345678", "linkedin:3912345679"]
    messages = await _messages(account.user_id)
    assert len(messages) == 1 and messages[0].message_class == "job_alert"
    for posting, application in found:
        assert (application.status, application.block_reason) == ("needs_input", "jd_text_required")
        assert posting.source_kind == "job_alert" and posting.source == "mail_alert"
        assert posting.source_message_id == messages[0].id and posting.jd_text is None
    assert fetched == []
    _assert_no_body_stored(found, messages)

    # The same message again is a duplicate; another alert with the same job adds nothing.
    assert (await _process(account, raw)).action == "duplicate"
    again = alert("jobalerts-noreply@linkedin.com", "More jobs",
                  text="https://www.linkedin.com/jobs/view/3912345678?refId=y")
    assert (await _process(account, again)).action == "alert_ingested"
    assert len(await _applications(account.user_id)) == 2


@pytest.mark.asyncio
async def test_an_indeed_alert(async_client, fetched):
    account = await _setup(async_client, "alert-indeed")
    text = (
        # The greeting is its own paragraph; one "Title - Company" line above the
        # URL is not a layout the hints read (spec 2026-10-28, R5), so no title.
        f"{SECRET_LINE}\n\nBackend Engineer - Acme\nhttps://www.indeed.com/rc/clk?jk=0123456789abcdef&from=ja\n"
        "https://www.indeed.com/pagead/clk?mo=r&ad=sponsored\n"
    )
    result = await _process(account, alert("alert@indeed.com", "Backend Engineer jobs", text=text))
    assert result.action == "alert_ingested"
    [(posting, application)] = await _applications(account.user_id)
    assert posting.canonical_key == "indeed:0123456789abcdef"
    assert posting.title is None and posting.company is None
    assert (application.status, application.block_reason) == ("needs_input", "jd_text_required")
    assert fetched == []
    _assert_no_body_stored([(posting, application)], await _messages(account.user_id))


@pytest.mark.asyncio
async def test_the_board_list_says_how_each_job_arrived(async_client, fetched):
    """Source attribution R1: an alert's job and a pasted link list with their
    posting's `source` / `source_kind`."""
    account = await _setup(async_client, "alert-source")
    text = f"{SECRET_LINE}\nhttps://www.indeed.com/rc/clk?jk=0123456789abcdef&from=ja\n"
    assert (await _process(account, alert("alert@indeed.com", "Backend Engineer jobs", text=text))).action == "alert_ingested"
    pasted = await async_client.post(
        "/api/hunter/links", json={"url": "https://www.indeed.com/viewjob?jk=fedcba9876543210", "via": "paste"},
        headers=account.headers,
    )
    assert pasted.status_code == 201, pasted.text

    listed = await async_client.get("/api/hunter/applications", headers=account.headers)
    assert listed.status_code == 200, listed.text
    by_posting = {item["posting_id"]: (item["source"], item["source_kind"]) for item in listed.json()["items"]}
    found = {posting.canonical_key: str(posting.id) for posting, _ in await _applications(account.user_id)}
    assert by_posting == {
        found["indeed:0123456789abcdef"]: ("mail_alert", "job_alert"),
        found["indeed:fedcba9876543210"]: ("link", "paste"),
    }
    assert fetched == []


@pytest.mark.asyncio
async def test_a_greenhouse_link_in_an_alert_is_fetched_but_not_queued(async_client, fetched):
    account = await _setup(async_client, "alert-greenhouse")
    text = (
        f"{SECRET_LINE}\nNew jobs for you\n"
        "https://www.google.com/url?q=https://boards.greenhouse.io/acme/jobs/4012345?gh_src%3Dalert&sa=D\n"
    )
    raw = alert("no-reply@greenhouse.io", "New jobs for you", text=text)
    result = await _process(account, raw)
    assert result.action == "alert_ingested"
    [(posting, application)] = await _applications(account.user_id)
    assert posting.canonical_key == "greenhouse:acme:4012345"
    assert fetched and all("boards-api.greenhouse.io" in url for url in fetched)
    assert posting.jd_text and application.status == "discovered"
    assert posting.ghost_score is not None


@pytest.mark.asyncio
async def test_an_alert_from_a_spoofed_sender_ingests_nothing(async_client, fetched):
    account = await _setup(async_client, "alert-spoofed")
    raw = alert("jobalerts-noreply@linkedin.com", "New jobs",
                text="https://www.linkedin.com/jobs/view/3912345678", dkim="attacker.example")
    result = await _process(account, raw)
    assert result.action == "ignored_unauthenticated"
    assert await _applications(account.user_id) == []
    assert await _messages(account.user_id) == []


@pytest.mark.asyncio
async def test_an_alert_signed_by_its_own_domain_but_not_a_job_board_ingests_nothing(async_client, fetched):
    """DKIM proves the sender signed it, not that the sender is an alert service."""
    account = await _setup(async_client, "alert-stranger")
    links = "\n".join(f"https://www.linkedin.com/jobs/view/{3700000000 + n}" for n in range(25))
    raw = alert("jobs@linkedin-careers.example", "Job alert: new jobs for you", text=links)
    result = await _process(account, raw)
    assert (result.action, result.message_class) == ("ignored_job_alert", "job_alert")
    assert await _applications(account.user_id) == []
    assert await _messages(account.user_id) == []
    assert fetched == []


@pytest.mark.asyncio
async def test_job_hints_are_parsed_only_for_an_authenticated_alert(async_client, fetched, monkeypatch):
    """The job-link parse runs on the alert path alone, after the DKIM and
    sender checks: any other message, a spoofed alert or a stranger's never
    pays for it."""
    from server.services.hunter import alerts

    calls = []
    real = alerts.extract_jobs

    def counting(*args, **kwargs):
        calls.append(args[2])
        return real(*args, **kwargs)

    monkeypatch.setattr(alerts, "extract_jobs", counting)
    account = await _setup(async_client, "alert-parse-gate")
    link = "https://www.linkedin.com/jobs/view/3912345678"
    skipped = [
        alert("no-reply@greenhouse.io", "Thank you for applying to Acme", text=f"We received it. {link}"),
        alert("jobalerts-noreply@linkedin.com", "New jobs", text=link, dkim="attacker.example"),
        alert("jobs@linkedin-careers.example", "Job alert: new jobs for you", text=link),
        alert("jobalerts-noreply@linkedin.com", "New jobs", html_body=f'<a href="{link}">Engineer</a>',
              dkim=False),
    ]
    for raw in skipped:
        mail_rules.parse(raw, trusted_authserv_id=TRUSTED)
        await _process(account, raw)
    assert calls == []
    await _process(account, alert("jobalerts-noreply@linkedin.com", "New jobs", text=f"{SECRET_LINE}\n{link}"))
    assert calls == ["linkedin.com"]


@pytest.mark.asyncio
async def test_a_forty_link_alert_is_capped_at_25(async_client, fetched):
    account = await _setup(async_client, "alert-forty")
    # Verify default cap of 10
    text = "\n".join(f"https://www.linkedin.com/comm/jobs/view/{3800000000 + n}/" for n in range(15))
    result = await _process(account, alert("jobalerts-noreply@linkedin.com", "15 new jobs", text=text))
    assert result.action == "alert_ingested"
    assert len(await _applications(account.user_id)) == 10

    # Verify configured cap of 25
    account2 = await _setup(async_client, "alert-custom-cap")
    res = await async_client.put(
        "/api/hunter/profile", json={"jobs_per_day_alerts": 25}, headers=account2.headers
    )
    assert res.status_code == 200
    text40 = "\n".join(f"https://www.linkedin.com/comm/jobs/view/{3900000000 + n}/" for n in range(40))
    result2 = await _process(account2, alert("jobalerts-noreply@linkedin.com", "40 new jobs", text=text40))
    assert result2.action == "alert_ingested"
    assert len(await _applications(account2.user_id)) == 25
    assert all(application.status == "needs_input" for _, application in await _applications(account2.user_id))


@pytest.mark.asyncio
async def test_an_alert_without_job_links_stores_nothing(async_client, fetched):
    account = await _setup(async_client, "alert-empty")
    raw = alert("jobalerts-noreply@linkedin.com", "New jobs",
                html_body="<p>Nothing <a href='https://lnkd.in/xyz'>here<div></p")
    assert (await _process(account, raw)).action == "ignored_job_alert"
    async with db_session() as db:
        assert await db.scalar(
            select(func.count()).select_from(HunterMailMessage).where(HunterMailMessage.user_id == account.user_id)
        ) == 0


@pytest.mark.asyncio
async def test_an_alert_cap_of_zero_captures_nothing(async_client, fetched):
    """R4: 0 turns alert capture off; the PUT accepts it and it round-trips."""
    account = await _setup(async_client, "alert-zero")
    res = await async_client.put("/api/hunter/profile", json={"jobs_per_day_alerts": 0}, headers=account.headers)
    assert res.status_code == 200, res.text
    assert res.json()["jobs_per_day_alerts"] == 0
    profile = await async_client.get("/api/hunter/profile", headers=account.headers)
    assert profile.json()["jobs_per_day_alerts"] == 0
    text = "\n".join(f"https://www.linkedin.com/comm/jobs/view/{3700000000 + n}/" for n in range(5))
    result = await _process(account, alert("jobalerts-noreply@linkedin.com", "5 new jobs", text=text))
    assert result.action == "alert_ingested"
    assert await _applications(account.user_id) == []
    assert fetched == []


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [-1, 51])
async def test_the_alert_cap_stays_bounded(async_client, value):
    account = await _setup(async_client, "alert-bounds")
    res = await async_client.put("/api/hunter/profile", json={"jobs_per_day_alerts": value}, headers=account.headers)
    assert res.status_code == 422


@pytest.mark.asyncio
async def test_the_enrich_retry_minutes_field_is_accepted_and_not_stored(async_client):
    """R17, ADR-034: an older client's `enrich_retry_minutes` is accepted and
    ignored - nothing reads it, so nothing writes it."""
    account = await _setup(async_client, "alert-enrich-retry")
    res = await async_client.put("/api/hunter/profile", json={"enrich_retry_minutes": 120}, headers=account.headers)
    assert res.status_code == 200, res.text
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
    assert profile.enrich_retry_minutes == 60


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "hunter_alerts"


@pytest.mark.asyncio
async def test_alert_hints_are_stored_without_fetching(async_client, monkeypatch):
    """Spec 2026-10-28, R6: an alert's LinkedIn and Indeed jobs get the title,
    company, company key and location the alert printed, and no request goes
    to any host for them."""
    vendor = Vendor()

    async def through_the_mock(url, **kwargs):
        return await fetch.guarded_get(url, transport=vendor.transport, resolver=public_resolver)

    monkeypatch.setattr(postings, "guarded_get", through_the_mock)
    account = await _setup(async_client, "alert-hints")
    for name in ("linkedin_plain.eml", "indeed.eml"):
        result = await _process(account, (FIXTURES / name).read_bytes())
        assert (result.action, result.message_class) == ("alert_ingested", "job_alert"), name

    assert vendor.requests == []
    found = {posting.canonical_key: (posting, application) for posting, application in await _applications(account.user_id)}
    assert len(found) == 6
    posting, application = found["linkedin:3912345678"]
    assert (posting.title, posting.company, posting.company_key, posting.locations) == (
        "Backend Engineer", "Acme Payments", "acme-payments", ["Austin, TX (Hybrid)"]
    )
    assert application.company_key == "acme-payments"
    assert (application.status, application.block_reason) == ("needs_input", "jd_text_required")
    assert posting.jd_text is None and posting.resolution_state == "not_fetched"
    posting, _ = found["indeed:fedcba9876543210"]
    assert (posting.title, posting.company, posting.company_key, posting.locations) == (
        "Platform Engineer (Python)", "Globex Corporation", "globex", ["Remote"]
    )
    assert all(p.title and p.company and p.company_key for p, _ in found.values())
