"""The paid keyword search, JSearch on RapidAPI (spec 2026-10-28, Phase D, R33-R35).

Driven through the shared MockTransport and a stub resolver, so nothing here
touches the network. `jsearch_sample.json` follows JSearch's documented
`/search` response shape field for field, with employers, ids and links
replaced; it was written from that documentation, not captured from a live
call, since no key is available here. Its six results cover each path R35
names: a LinkedIn link with a Greenhouse apply option, a Workday job, a
LinkedIn-only job, a job on the employer's own site, a job whose title fits no
search, and one with no https apply link.

The test database lives for the whole session, so the `searching` fixture
disables every board other tests left due and parks their LinkedIn postings
(state `ambiguous` is never selected again), as the employer match tests do.
"""

import json
import uuid
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
import structlog
from pydantic import SecretStr
from sqlalchemy import delete, select, update

from server.config import settings
from server.models.audit_event import AuditEvent
from server.models.hunter import (
    HunterApplication, HunterBoard, HunterPosting, HunterSearch, HunterSearchAPIUsage, HunterUserBoard,
)
from server.schemas.hunter import SearchCriteria
from server.services.hunter import board_registry, discovery, fetch, job_search_api, links
from server.services.hunter.common import utcnow
from server.services.hunter.executors import FORM_BOT, executor_for
from tests.backend.hunter_helpers import Vendor, db_session, make_account, public_resolver

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures/hunter_search_api/jsearch_sample.json"
SAMPLE = json.loads(FIXTURE.read_text(encoding="utf-8"))
KEY = "rk-test-9f8e7d6c5b4a39281706f5e4d3c2b1a0"
ROLE = "Senior Backend Engineer"


@pytest_asyncio.fixture
async def searching(setup_db, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_JOB_SEARCH_API_KEY", SecretStr(KEY))
    monkeypatch.setattr(settings, "HUNTER_JOB_SEARCH_CALLS_PER_DAY", 5)
    monkeypatch.setattr(settings, "HUNTER_EMPLOYER_MATCH_ENABLED", False)
    async with db_session() as db:
        # Another test's search would be searched (and charged) here too.
        await db.execute(update(HunterSearch).where(HunterSearch.paused_at.is_(None)).values(paused_at=utcnow()))
        await db.execute(update(HunterBoard).values(disabled_at=utcnow()))
        await db.execute(update(HunterPosting).values(employer_match_state="ambiguous"))
        await db.execute(delete(HunterSearchAPIUsage))
        await db.commit()
    yield


def jsearch(vendor: Vendor, payload=None, status: int = 200):
    vendor.routes["/search"] = lambda _r: httpx.Response(status, json=SAMPLE if payload is None else payload)


GH_JOB = "/v1/boards/northwindpayments/jobs/7012345"
WD_JOB = "/wday/cxs/fabrikamwd/fabrikam_careers/job/Austin-TX/Senior-Backend-Engineer_R-10234"
GH_TEXT = (
    "From the ATS: Northwind Payments is hiring a Senior Backend Engineer for card authorisation in Python and "
    "PostgreSQL, with some Rust. You will own Kafka pipelines and mentor engineers across the payments team."
)


def ats(vendor: Vendor):
    """The two vendor jobs, as their own ATS describes them."""
    vendor.routes[GH_JOB] = lambda _r: httpx.Response(200, json={
        "id": 7012345, "title": ROLE, "company_name": "Northwind Payments", "location": {"name": "Austin, TX"},
        "absolute_url": "https://northwind.example/careers?gh_jid=7012345", "content": f"<p>{GH_TEXT}</p>",
        "questions": [{"label": "First Name", "required": True, "fields": [{"type": "input_text"}]}],
    })
    vendor.routes[WD_JOB] = lambda _r: httpx.Response(200, json={
        "jobPostingInfo": {
            "title": ROLE, "location": "Austin, TX", "timeType": "Full time",
            "jobDescription": "<p>From the ATS: Fabrikam Logistics needs a Senior Backend Engineer to scale its routing "
                              "platform with Python services on PostgreSQL and Kubernetes.</p>",
        },
        "hiringOrganization": {"name": "Fabrikam Logistics"},
    })


async def user_with_search(async_client, label, *, use_search_api=True, max_new_per_day=None, **criteria):
    account = await make_account(async_client, label)
    body = {
        "name": f"s-{uuid.uuid4().hex[:6]}", "poll_interval_minutes": 60,
        # `listed` with no boards: only the keyword search finds jobs for it.
        "criteria": {"roles": [ROLE], "locations": ["Austin"], "scope": "listed", "use_search_api": use_search_api,
                     **criteria},
    }
    if max_new_per_day is not None:
        body["max_new_per_day"] = max_new_per_day
    response = await async_client.post("/api/hunter/searches", json=body, headers=account.headers)
    assert response.status_code == 201, response.text
    return account, response.json()["id"]


async def run(vendor, now=None):
    return await job_search_api.run(db_session, now or utcnow(), transport=vendor.transport, resolver=public_resolver)


async def postings_of(user_id):
    async with db_session() as db:
        return {
            posting.canonical_key: (posting, application)
            for posting, application in (
                await db.execute(
                    select(HunterPosting, HunterApplication)
                    .join(HunterApplication, HunterApplication.posting_id == HunterPosting.id)
                    .where(HunterPosting.user_id == user_id)
                )
            ).all()
        }


async def calls_today():
    async with db_session() as db:
        return await job_search_api.calls_on(db, job_search_api.utc_day(utcnow()))


# --- R33: off by default, the daily cap, once a local day ---------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("key, cap", [("", 5), ("   ", 5), (KEY, 0)])
async def test_off_without_key(async_client, searching, monkeypatch, key, cap):
    monkeypatch.setattr(settings, "HUNTER_JOB_SEARCH_API_KEY", SecretStr(key))
    monkeypatch.setattr(settings, "HUNTER_JOB_SEARCH_CALLS_PER_DAY", cap)
    account, _ = await user_with_search(async_client, "jsearch-off")
    vendor = Vendor()
    jsearch(vendor)
    assert job_search_api.enabled() is False
    assert await run(vendor) == {}
    assert vendor.requests == [] and await calls_today() == 0
    assert await postings_of(account.user_id) == {}


@pytest.mark.parametrize("environ, expected", [
    ({}, "'' 0"),
    ({"HUNTER_JOB_SEARCH_API_KEY": KEY, "HUNTER_JOB_SEARCH_CALLS_PER_DAY": "5000"}, f"'{KEY}' 1000"),
    ({"HUNTER_JOB_SEARCH_CALLS_PER_DAY": "-3"}, "'' 0"),
])
def test_settings_default_to_off_and_clamp(environ, expected):
    """No key and a cap of 0 unless the operator sets both (R33); the cap is
    clamped to 0..1000, and the key's repr never shows it. Read in a fresh
    interpreter, since settings are fixed at import."""
    import os
    import subprocess
    import sys

    base = {name: os.environ[name] for name in ("PATH", "DATABASE_URL", "AWS_REGION", "DEFAULT_MODEL_ID", "JWT_SECRET")}
    script = (
        "from server.config import settings as s\n"
        "assert 'rk-' not in repr(s.HUNTER_JOB_SEARCH_API_KEY)\n"
        "print(repr(s.HUNTER_JOB_SEARCH_API_KEY.get_secret_value()), s.HUNTER_JOB_SEARCH_CALLS_PER_DAY)\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", script], env={**base, "TESTING": "true", "PYTHONPATH": str(Path.cwd()), **environ},
        capture_output=True, text=True, timeout=60, cwd=Path(__file__).resolve().parents[3],
    )
    assert result.returncode == 0, result.stderr
    # Import-time warnings (CORS) print first; the values are the last line.
    assert result.stdout.strip().splitlines()[-1] == expected


@pytest.mark.asyncio
async def test_only_opted_in_searches_with_roles_are_searched(async_client, searching):
    await user_with_search(async_client, "jsearch-not-opted", use_search_api=False)
    await user_with_search(async_client, "jsearch-no-roles", roles=[])
    vendor = Vendor()
    jsearch(vendor)
    assert await run(vendor) == {}
    assert vendor.requests == []


@pytest.mark.asyncio
async def test_daily_cap(async_client, searching, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_JOB_SEARCH_CALLS_PER_DAY", 1)
    first, _ = await user_with_search(async_client, "jsearch-cap-a")
    second, _ = await user_with_search(async_client, "jsearch-cap-b")
    vendor = Vendor()
    jsearch(vendor)

    tally = await run(vendor)
    assert tally["searched"] == 1 and tally["capped"] == 1
    assert len(vendor.hits("/search")) == 1 and await calls_today() == 1
    # One search had the call (the oldest; SQLite's created_at ties within a second).
    assert sorted([bool(await postings_of(first.user_id)), bool(await postings_of(second.user_id))]) == [False, True]

    # The cap is spent for today: nothing more is sent, by any pass.
    assert await run(vendor) == {"capped": 1}
    assert len(vendor.hits("/search")) == 1 and await calls_today() == 1

    # A new UTC day has a new budget; the first search already had its local day's call.
    tomorrow = utcnow() + timedelta(days=1)
    assert (await run(vendor, tomorrow))["searched"] == 1
    assert len(vendor.hits("/search")) == 2
    async with db_session() as db:
        assert await job_search_api.calls_on(db, job_search_api.utc_day(tomorrow)) == 1


@pytest.mark.asyncio
async def test_once_a_local_day_per_search_even_when_the_call_fails(async_client, searching):
    account, search_id = await user_with_search(async_client, "jsearch-once")
    vendor = Vendor()
    jsearch(vendor, payload={"message": "upstream"}, status=503)
    assert await run(vendor) == {"failed": 1}
    assert await run(vendor) == {}
    assert len(vendor.hits("/search")) == 1 and await calls_today() == 1
    async with db_session() as db:
        events = (await db.execute(select(AuditEvent).where(
            AuditEvent.actor_user_id == account.user_id, AuditEvent.event_type == job_search_api.CALL_EVENT,
        ))).scalars().all()
    assert [event.details for event in events] == [{"search_id": search_id, "provider": "jsearch"}]

    jsearch(vendor)
    assert (await run(vendor, utcnow() + timedelta(days=1)))["searched"] == 1


@pytest.mark.asyncio
async def test_a_paused_search_is_not_searched(async_client, searching):
    account, search_id = await user_with_search(async_client, "jsearch-paused")
    response = await async_client.patch(f"/api/hunter/searches/{search_id}", json={"paused": True},
                                        headers=account.headers)
    assert response.status_code == 200, response.text
    vendor = Vendor()
    jsearch(vendor)
    assert await run(vendor) == {}
    assert vendor.requests == []


# --- R34: the request, and the key -------------------------------------------------------------


def test_the_query_is_roles_and_the_first_location_within_200_characters():
    criteria = SearchCriteria(roles=["Backend Engineer", "  Platform   Engineer "], locations=["Austin", "Remote"])
    assert job_search_api.query_for(criteria) == "Backend Engineer OR Platform Engineer in Austin"
    assert job_search_api.query_for(SearchCriteria(roles=["SRE"])) == "SRE"
    assert job_search_api.query_for(SearchCriteria(locations=["Austin"])) is None
    long = SearchCriteria(roles=["a" * 90, "b" * 90, "c" * 90], locations=["d" * 100])
    query = job_search_api.query_for(long)
    assert len(query) <= 200 and query.startswith("a" * 90)
    assert len(job_search_api.query_for(SearchCriteria(roles=["r" * 100], locations=["p" * 100]))) == 200


@pytest.mark.asyncio
async def test_the_request_carries_the_key_only_as_a_header(async_client, searching):
    await user_with_search(async_client, "jsearch-request")
    vendor = Vendor()
    jsearch(vendor)
    ats(vendor)
    await run(vendor)
    [request] = vendor.hits("/search")
    assert (request.url.scheme, request.url.host, request.url.path) == ("https", "jsearch.p.rapidapi.com", "/search")
    assert dict(request.url.params) == {
        "query": "Senior Backend Engineer in Austin", "page": "1", "num_pages": "1", "date_posted": "3days",
    }
    assert request.headers["X-RapidAPI-Key"] == KEY
    assert request.headers["X-RapidAPI-Host"] == "jsearch.p.rapidapi.com"
    assert KEY not in str(request.url)
    # Every request the pass made went to an allowlisted host or to JSearch's one endpoint.
    for sent in vendor.requests:
        assert fetch.host_allowed(str(sent.url)) or fetch.jsearch_allowed(str(sent.url))
        if sent.url.host != "jsearch.p.rapidapi.com":
            assert "X-RapidAPI-Key" not in sent.headers


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [200, 403, 500])
async def test_key_not_logged(async_client, searching, status):
    account, _ = await user_with_search(async_client, f"jsearch-log-{status}")
    vendor = Vendor()
    jsearch(vendor, status=status)
    with structlog.testing.capture_logs() as captured:
        await run(vendor)
        response = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert captured, "the pass logged nothing to check"
    assert KEY not in repr(captured)
    assert KEY not in response.text
    async with db_session() as db:
        details = (await db.execute(select(AuditEvent.details).where(AuditEvent.actor_user_id == account.user_id))).all()
        events = (await db.execute(select(HunterPosting.title).where(HunterPosting.user_id == account.user_id))).all()
    assert KEY not in repr(details) and KEY not in repr(events)
    assert all("query=" not in repr(entry) for entry in captured)


@pytest.mark.asyncio
async def test_status_reports_the_switch_and_todays_calls(async_client, searching, monkeypatch):
    account, _ = await user_with_search(async_client, "jsearch-status")
    response = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.json()["search_api"] == {"enabled": True, "calls_today": 0, "cap": 5}
    vendor = Vendor()
    jsearch(vendor)
    await run(vendor)
    response = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert response.json()["search_api"] == {"enabled": True, "calls_today": 1, "cap": 5}
    monkeypatch.setattr(settings, "HUNTER_JOB_SEARCH_API_KEY", SecretStr(""))
    response = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert response.json()["search_api"]["enabled"] is False


# --- R35: what the results become --------------------------------------------------------------


@pytest.mark.asyncio
async def test_prefers_ats_links(async_client, searching):
    account, search_id = await user_with_search(async_client, "jsearch-ats")
    vendor = Vendor()
    jsearch(vendor)
    ats(vendor)
    assert await run(vendor) == {"searched": 1, "created": 4}
    found = await postings_of(account.user_id)
    assert set(found) == {
        "greenhouse:northwindpayments:7012345", "workday:fabrikamwd:fabrikam_careers:R-10234", "linkedin:4051234503",
        links.classify("https://careers.tailspin.example/jobs/88412-senior-backend-engineer?src=google").canonical_key,
    }
    # Result 1's own apply link is LinkedIn's; its Greenhouse option wins, on Greenhouse's own form.
    assert "linkedin:4051234501" not in found
    posting, application = found["greenhouse:northwindpayments:7012345"]
    assert (posting.source, posting.source_kind, posting.target, str(posting.search_id)) == (
        "search", "search_api", "greenhouse", search_id,
    )
    assert posting.apply_url == "https://boards.greenhouse.io/embed/job_app?for=northwindpayments&token=7012345"
    assert posting.shared_url.startswith("https://boards.greenhouse.io/northwindpayments/jobs/7012345")
    assert executor_for(application.target, application.apply_url) == FORM_BOT
    # The job is the ATS's: its text, place and company, not JSearch's (nor JSearch's pay).
    assert len(vendor.hits(GH_JOB)) == 1 and len(vendor.hits(WD_JOB)) == 1
    assert (posting.title, posting.company, posting.locations) == (ROLE, "Northwind Payments", ["Austin, TX"])
    assert posting.jd_source == "ats_api" and posting.jd_text.startswith("From the ATS")
    assert (posting.salary_min, posting.salary_max) == (None, None)
    assert posting.posted_at is not None
    assert application.status == "discovered"
    board = await board_row(posting.board_id)
    assert (board.ats, board.board_token) == ("greenhouse", "northwindpayments")

    workday, _ = found["workday:fabrikamwd:fabrikam_careers:R-10234"]
    assert (workday.target, workday.source_kind, workday.company) == ("workday", "search_api", "Fabrikam Logistics")
    assert workday.jd_text.startswith("From the ATS")
    assert (await board_row(workday.board_id)).site == "fabrikam_careers"

    # Both boards are followed, as found by the keyword search.
    async with db_session() as db:
        followed = (await db.execute(select(HunterUserBoard.origin, HunterBoard.ats).join(
            HunterBoard, HunterBoard.id == HunterUserBoard.board_id,
        ).where(HunterUserBoard.user_id == account.user_id))).all()
    assert sorted(followed) == [("search_api", "greenhouse"), ("search_api", "workday")]

    # The employer's own page: an `other` job with the result's description; an
    # hourly wage is not stored as a salary.
    other = next(posting for posting, _ in found.values() if posting.target == "other")
    assert other.board_id is None and other.workplace_type == "remote" and "patient scheduling" in other.jd_text
    assert other.jd_source == "search_api"
    assert other.salary_min is None and other.salary_max is None

    # The same results again (a later day) add nothing.
    assert await run(vendor, utcnow() + timedelta(days=1)) == {"searched": 1, "created": 0}


@pytest.mark.asyncio
async def test_auto_queue_queues_ats_jobs_but_not_linkedin_ones(async_client, searching):
    account, search_id = await user_with_search(async_client, "jsearch-queue")
    async with db_session() as db:
        await db.execute(update(HunterSearch).where(HunterSearch.id == uuid.UUID(search_id)).values(auto_queue=True))
        await db.commit()
    vendor = Vendor()
    jsearch(vendor)
    ats(vendor)
    await run(vendor)
    found = await postings_of(account.user_id)
    assert found["greenhouse:northwindpayments:7012345"][1].status == "queued"
    # Left for the employer match to move and queue (R8-R11).
    assert found["linkedin:4051234503"][1].status == "discovered"


@pytest.mark.asyncio
async def test_a_vendor_job_is_taken_only_once_its_ats_describes_it(async_client, searching):
    """Security review, Medium: JSearch's own text and employer name never
    reach a vendor posting. A job whose ATS cannot be read falls back to its
    LinkedIn link (left for the employer match) or is dropped."""
    account, search_id = await user_with_search(async_client, "jsearch-unread")
    async with db_session() as db:
        await db.execute(update(HunterSearch).where(HunterSearch.id == uuid.UUID(search_id)).values(auto_queue=True))
        await db.commit()
    vendor = Vendor()
    jsearch(vendor)  # no ATS routes: both vendor jobs answer 404
    assert await run(vendor) == {"searched": 1, "created": 3}
    found = await postings_of(account.user_id)
    assert set(found) == {
        "linkedin:4051234501", "linkedin:4051234503",
        links.classify("https://careers.tailspin.example/jobs/88412-senior-backend-engineer?src=google").canonical_key,
    }
    posting, application = found["linkedin:4051234501"]
    assert (posting.target, posting.board_id, application.status) == ("linkedin", None, "discovered")
    assert len(vendor.hits(GH_JOB)) == 1 and len(vendor.hits(WD_JOB)) == 1
    async with db_session() as db:
        assert (await db.execute(select(HunterUserBoard).where(HunterUserBoard.user_id == account.user_id))).all() == []


@pytest.mark.asyncio
async def test_the_ats_text_decides_and_reads_are_budgeted(async_client, searching, monkeypatch):
    # Only Northwind's ATS text names Rust: JSearch's results do not.
    account, _ = await user_with_search(async_client, "jsearch-rust", keywords=["Rust"])
    vendor = Vendor()
    jsearch(vendor)
    ats(vendor)
    assert await run(vendor) == {"searched": 1, "created": 1}
    assert set(await postings_of(account.user_id)) == {"greenhouse:northwindpayments:7012345"}

    # One ATS read a call: the second vendor job, with no other link, is dropped.
    monkeypatch.setattr(job_search_api, "VENDOR_READS_PER_CALL", 1)
    other, _ = await user_with_search(async_client, "jsearch-reads")
    before = len(vendor.hits(WD_JOB))
    await run(vendor)
    assert "workday:fabrikamwd:fabrikam_careers:R-10234" not in await postings_of(other.user_id)
    assert len(vendor.hits(WD_JOB)) == before


@pytest.mark.asyncio
async def test_linkedin_result_goes_to_match(async_client, searching, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_EMPLOYER_MATCH_ENABLED", True)
    account, search_id = await user_with_search(async_client, "jsearch-match")
    # The owner already follows Contoso's Greenhouse board, polled before (so its
    # company name is the vendor's) and not due this pass.
    later = utcnow() + timedelta(days=1)
    async with db_session() as db:
        board = await board_registry.ensure_board(db, "greenhouse", "global", "contosoledger", "manual")
        board.company_name, board.company_key = "Contoso Ledger", links.company_key("Contoso Ledger")
        board.next_poll_at, board.disabled_at = later, None
        await board_registry.follow(db, account.user_id, board.id, "manual")
        await db.commit()
    vendor = Vendor()
    jsearch(vendor)
    ats(vendor)
    listed = {"id": 7023456, "title": ROLE, "location": {"name": "Austin, TX"},
              "absolute_url": "https://contoso.example/careers?gh_jid=7023456", "updated_at": "2026-10-27T00:00:00Z"}
    vendor.routes["/v1/boards/contosoledger/jobs"] = lambda _r: httpx.Response(200, json={"jobs": [listed]})
    vendor.routes["/v1/boards/contosoledger/jobs/7023456"] = lambda _r: httpx.Response(200, json={
        **listed, "company_name": "Contoso Ledger",
        "content": "<p>Contoso Ledger builds accounting software. As a Senior Backend Engineer you will design "
                   "ledger services in Python, tune PostgreSQL and run our Kafka event pipeline.</p>",
        "questions": [{"label": "First Name", "required": True, "fields": [{"type": "input_text"}]}],
    })

    # One discovery pass: the keyword search, then the employer match, in that order.
    tally = await discovery.run_pass(db_session, now=utcnow(), transport=vendor.transport, resolver=public_resolver)
    assert tally["search_api_searched"] == 1 and tally["employer_matched"] >= 1

    async with db_session() as db:
        p1 = await db.scalar(select(HunterPosting).where(HunterPosting.user_id == account.user_id,
                                                         HunterPosting.canonical_key == "linkedin:4051234503"))
        p2 = await db.scalar(select(HunterPosting).where(HunterPosting.user_id == account.user_id,
                                                         HunterPosting.canonical_key == "greenhouse:contosoledger:7023456"))
        a1 = await db.scalar(select(HunterApplication).where(HunterApplication.user_id == account.user_id,
                                                              HunterApplication.posting_id == p2.id))
    # P1 came from the keyword search with the result's own facts, and is now an alias.
    assert (p1.target, p1.source, p1.source_kind, str(p1.search_id)) == ("linkedin", "search", "search_api", search_id)
    assert (p1.title, p1.company) == (ROLE, "Contoso Ledger") and "ledger services" in p1.jd_text
    assert (p1.duplicate_of_id, p1.employer_match_state) == (p2.id, "matched")
    assert (p2.source_kind, a1.target, a1.status) == ("employer_match", "greenhouse", "queued")
    assert executor_for(a1.target, a1.apply_url) == FORM_BOT


@pytest.mark.asyncio
async def test_caps(async_client, searching, monkeypatch):
    # The search's own cap.
    account, _ = await user_with_search(async_client, "jsearch-search-cap", max_new_per_day=2)
    vendor = Vendor()
    jsearch(vendor)
    ats(vendor)
    assert await run(vendor) == {"searched": 1, "created": 2}
    assert len(await postings_of(account.user_id)) == 2

    # The operator's cap across all discovery.
    monkeypatch.setattr(settings, "HUNTER_DISCOVERY_MAX_NEW_PER_DAY", 1)
    other, _ = await user_with_search(async_client, "jsearch-operator-cap")
    assert await run(vendor) == {"searched": 1, "created": 1}
    assert len(await postings_of(other.user_id)) == 1

    # Past the follow limit a job still counts, but its board is not followed.
    monkeypatch.setattr(settings, "HUNTER_DISCOVERY_MAX_NEW_PER_DAY", 50)
    monkeypatch.setattr(board_registry, "BOARDS_PER_USER", 0)
    third, _ = await user_with_search(async_client, "jsearch-follow-cap")
    assert (await run(vendor))["created"] == 4
    async with db_session() as db:
        assert (await db.execute(select(HunterUserBoard).where(HunterUserBoard.user_id == third.user_id))).all() == []


def test_malformed_results_are_skipped_and_an_error_answer_is_an_error():
    good = SAMPLE["data"][3]
    parsed = job_search_api.parse_results({"data": [
        None, "x", {"job_apply_link": 7}, {**good, "apply_options": "x"},
        {**good, "job_apply_link": "https://u:p@careers.example/1", "apply_options": []},
    ]})
    assert [found.kind for found in parsed] == ["other"]
    for payload in ({"status": "ERROR", "error": {"message": "x"}}, [], "x", {"data": {}}):
        with pytest.raises(ValueError):
            job_search_api.parse_results(payload)
    unsafe = {**good, "job_apply_link": "https://careers.example/a b", "apply_options": []}
    assert job_search_api.parse_results({"data": [unsafe]}) == []


async def board_row(board_id) -> HunterBoard:
    async with db_session() as db:
        return await db.get(HunterBoard, board_id)
