"""R77, R79: board polling, driven through httpx.MockTransport and a stub
resolver, so nothing here touches the network.

The test database lives for the whole session, so every test names boards of
its own (a random token), and `staff_with_search` first disables every board
already there: a board left due by one test would otherwise be polled by the
next one's transport.
"""

import html
import json
import uuid
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio
from pydantic import ValidationError
from sqlalchemy import delete, func, select, update

from server.config import settings
from server.models.hunter import (
    HunterApplication, HunterBoard, HunterPosting, HunterProfile, HunterSearch, HunterSponsorEmployer, HunterSponsorImport,
    HunterUserBoard,
)
from server.schemas.hunter import SearchCriteria
from server.services.hunter import discovery, fetch, postings, sponsors
from server.services.hunter.executors import FORM_BOT, executor_for
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import Vendor, db_session, make_account, make_linkedin_application

PUBLIC = "93.184.216.34"
JD = (
    "Acme is hiring a Senior Backend Engineer to build payment services in Python and PostgreSQL. "
    "You will own Kafka pipelines, write design documents and mentor engineers across the team."
)
EVERGREEN_JD = JD + " We are always looking to grow our talent community for future opportunities."
UUIDS = [str(uuid.UUID(int=n + 1)) for n in range(10)]


async def resolver(_host):
    return [PUBLIC]


async def quiet_boards():
    async with db_session() as db:
        await db.execute(update(HunterBoard).values(disabled_at=utcnow()))
        await db.commit()


def token() -> str:
    return f"tok{uuid.uuid4().hex[:10]}"


def gh_job(job_id, title="Senior Backend Engineer", content=JD, **extra):
    return {
        "id": job_id, "title": title, "absolute_url": f"https://acme.example/jobs?gh_jid={job_id}",
        "location": {"name": "Remote - US"}, "updated_at": "2026-10-01T00:00:00Z",
        "content": html.escape(f"<p>{content}</p>"), "company_name": "Acme", **extra,
    }


def gh(jobs, etag='"v1"'):
    def answer(_request):
        return httpx.Response(200, json={"jobs": jobs}, headers={"ETag": etag} if etag else {})

    return answer


async def staff_with_search(async_client, label, *, boards, auto_queue=False, fresh=True, **criteria):
    if fresh:
        await quiet_boards()
    account = await make_account(async_client, label)
    response = await async_client.post(
        "/api/hunter/searches",
        json={"name": f"s-{uuid.uuid4().hex[:6]}", "auto_queue": auto_queue, "poll_interval_minutes": 60,
              "criteria": {"boards": boards, **criteria}},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    return account, response.json()["id"]


async def run(vendor, now):
    return await discovery.run_pass(db_session, now=now, transport=vendor.transport, resolver=resolver)


async def board_row(ats, tok, region="global") -> HunterBoard:
    async with db_session() as db:
        return await db.scalar(
            select(HunterBoard).where(HunterBoard.ats == ats, HunterBoard.board_token == tok,
                                      HunterBoard.region == region)
        )


async def rows(user_id):
    async with db_session() as db:
        return (
            await db.execute(
                select(HunterPosting, HunterApplication)
                .join(HunterApplication, HunterApplication.posting_id == HunterPosting.id)
                .where(HunterPosting.user_id == user_id)
                .order_by(HunterPosting.external_id)
            )
        ).all()


# --- SearchCriteria v2 -------------------------------------------------------------------------


def test_v1_criteria_still_parse_with_the_v2_defaults():
    criteria = SearchCriteria(**{"roles": ["Backend Engineer"], "min_salary": 100000})
    assert criteria.boards == [] and criteria.hide_ghost is True and criteria.require_salary is False


@pytest.mark.parametrize("bad", ["acme/jobs", "acme.com", "https://boards.greenhouse.io/acme", "-acme", "a" * 101, ""])
def test_a_board_token_is_a_bare_slug(bad):
    with pytest.raises(ValidationError):
        SearchCriteria(boards=[{"ats": "greenhouse", "token": bad}])


def test_boards_are_bounded_distinct_and_regional_only_where_the_vendor_is():
    with pytest.raises(ValidationError):
        SearchCriteria(boards=[{"ats": "lever", "token": f"t{n}"} for n in range(51)])
    for ats in ("ashby", "greenhouse"):  # no regional list host on the allowlist
        with pytest.raises(ValidationError):
            SearchCriteria(boards=[{"ats": ats, "token": "acme", "region": "eu"}])
    criteria = SearchCriteria(boards=[{"ats": "lever", "token": "Acme"}, {"ats": "lever", "token": "acme"}])
    assert [(b.ats, b.token, b.region) for b in criteria.boards] == [("lever", "acme", "global")]


@pytest.mark.asyncio
async def test_new_and_edited_searches_are_criteria_version_3(async_client):
    account, search_id = await staff_with_search(async_client, "disc-version", boards=[])
    async with db_session() as db:
        await db.execute(update(HunterSearch).where(HunterSearch.id == uuid.UUID(search_id)).values(criteria_version=1))
        await db.commit()
    response = await async_client.patch(f"/api/hunter/searches/{search_id}", json={"criteria": {"roles": ["SRE"]}},
                                        headers=account.headers)
    assert response.status_code == 200, response.text
    async with db_session() as db:
        assert (await db.get(HunterSearch, uuid.UUID(search_id))).criteria_version == 3


# --- the matcher --------------------------------------------------------------------------------


def listed(title="Senior Backend Engineer", jd=JD, locations=("Austin, TX",), workplace=None, employment=None):
    description = postings.JobDescription(
        jd_text=jd, title=title, locations=list(locations), workplace_type=workplace, employment_type=employment,
    )
    link = postings.links.classify("https://boards.greenhouse.io/acme/jobs/1")
    return discovery.Listed(link, description, link.canonical_url)


@pytest.mark.parametrize(
    "criteria, job, expected",
    [
        ({"roles": ["Backend Engineer"]}, {}, True),
        ({"roles": ["Data Scientist"]}, {}, False),
        ({"keywords": ["kafka"]}, {}, True),
        ({"keywords": ["golang"]}, {}, False),
        ({"exclude_keywords": ["python"]}, {}, False),
        ({"exclude_keywords": ["clearance"]}, {}, True),
        ({"locations": ["Austin"]}, {}, True),
        ({"locations": ["Berlin"]}, {}, False),
        ({"locations": ["Berlin"]}, {"locations": ()}, True),
        ({"locations": ["Berlin"], "workplace_types": ["remote"]}, {"locations": ("Remote - EU",)}, True),
        ({"workplace_types": ["onsite"]}, {"workplace": "remote"}, False),
        ({"workplace_types": ["remote"]}, {"workplace": "remote"}, True),
        ({"employment_types": ["full_time"]}, {"employment": "Full-time"}, True),
        ({"employment_types": ["contract"]}, {"employment": "FullTime"}, False),
        ({"employment_types": ["contract"]}, {"employment": None}, True),
        ({"seniority": ["senior"]}, {}, True),
        ({"seniority": ["junior"]}, {}, False),
        ({"seniority": ["mid"]}, {"title": "Backend Engineer"}, True),
        ({"min_salary": 900000}, {}, True),
    ],
)
def test_the_criteria_matcher(criteria, job, expected):
    assert discovery.matches(SearchCriteria(**criteria), listed(**job)) is expected


# --- polling --------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_new_posting_its_etag_a_304_and_a_duplicate(async_client):
    tok = token()
    account, search_id = await staff_with_search(
        async_client, "disc-new", boards=[{"ats": "greenhouse", "token": tok}], roles=["Backend Engineer"],
    )
    path = f"/v1/boards/{tok}/jobs"
    vendor = Vendor()
    vendor.routes[path] = gh([gh_job(101), gh_job(102, title="Office Manager")])
    now = utcnow()
    await run(vendor, now)

    [request] = vendor.hits(path)
    assert request.url.host == "boards-api.greenhouse.io" and request.url.params["content"] == "true"
    assert "if-none-match" not in request.headers
    [(posting, application)] = await rows(account.user_id)
    assert posting.canonical_key == f"greenhouse:{tok}:101"
    assert (posting.source, posting.source_kind, str(posting.search_id)) == ("board", "board_poll", search_id)
    assert posting.board_id is not None and posting.jd_source == "ats_api" and "Kafka pipelines" in posting.jd_text
    assert posting.company == "Acme" and posting.workplace_type == "remote" and posting.ghost_score is not None
    assert application.status == "discovered" and str(application.search_id) == search_id
    board = await board_row("greenhouse", tok)
    assert board.etag == '"v1"' and board.last_http_status == 200
    async with db_session() as db:
        assert (await db.get(HunterSearch, uuid.UUID(search_id))).last_matched_at is not None

    # Not due yet: nothing is fetched.
    await run(vendor, now + timedelta(minutes=30))
    assert len(vendor.hits(path)) == 1

    # Due: the ETag goes back, and a 304 moves only the schedule.
    vendor.routes[path] = lambda _r: httpx.Response(304)
    later = now + timedelta(minutes=61)
    await run(vendor, later)
    assert vendor.hits(path)[-1].headers["if-none-match"] == '"v1"'
    board = await board_row("greenhouse", tok)
    assert board.last_http_status == 304 and board.etag == '"v1"'
    assert board.next_poll_at.replace(tzinfo=None) == (later + timedelta(minutes=60)).replace(tzinfo=None)
    assert len(await rows(account.user_id)) == 1

    # The same job again plus a new one: one posting more, never a second 101.
    vendor.routes[path] = gh([gh_job(101), gh_job(103)], etag='"v2"')
    await run(vendor, later + timedelta(minutes=61))
    assert [p.external_id for p, _ in await rows(account.user_id)] == ["101", "103"]
    assert (await board_row("greenhouse", tok)).etag == '"v2"'


@pytest.mark.asyncio
async def test_a_pasted_posting_is_not_created_twice(async_client):
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-paste", boards=[{"ats": "greenhouse", "token": tok}])
    async with db_session() as db:
        db.add(HunterPosting(
            id=uuid.uuid4(), user_id=account.user_id, canonical_key=f"greenhouse:{tok}:201", source="link",
            source_kind="paste", target="greenhouse", external_id="201", locations=[], created_at=utcnow(),
        ))
        await db.commit()
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(201)])
    await run(vendor, utcnow())
    async with db_session() as db:
        found = (await db.execute(select(HunterPosting).where(HunterPosting.user_id == account.user_id))).scalars().all()
    assert len(found) == 1 and found[0].source_kind == "paste" and found[0].board_id is not None


@pytest.mark.asyncio
async def test_a_posting_no_longer_listed_is_closed_and_one_listed_again_is_relisted(async_client):
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-close", boards=[{"ats": "greenhouse", "token": tok}])
    path = f"/v1/boards/{tok}/jobs"
    vendor = Vendor()
    now = utcnow()
    vendor.routes[path] = gh([gh_job(301)], etag=None)
    await run(vendor, now)
    vendor.routes[path] = gh([], etag=None)
    await run(vendor, now + timedelta(minutes=61))
    [(posting, _)] = await rows(account.user_id)
    assert posting.closed_at is not None
    closed_at = posting.closed_at

    vendor.routes[path] = gh([gh_job(301)], etag=None)
    await run(vendor, now + timedelta(minutes=122))
    [(posting, _)] = await rows(account.user_id)
    assert posting.closed_at == closed_at and posting.last_seen_at > posting.closed_at
    assert "relisted" in posting.ghost_reasons


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "criteria, auto_queue, job, status, reason",
    [
        ({}, False, {}, "discovered", None),
        ({}, True, {}, "queued", None),
        ({"hide_ghost": True}, True,
         {"content": EVERGREEN_JD, "first_published": "2026-01-01T00:00:00Z"}, "filtered_out", "ghost_suspected"),
        ({"hide_ghost": False}, False,
         {"content": EVERGREEN_JD, "first_published": "2026-01-01T00:00:00Z"}, "discovered", None),
        ({"require_salary": True}, True, {}, "filtered_out", "salary_missing"),
        # R118's filter is a no-op while no sponsor data is loaded.
        ({"require_sponsor": True}, True, {}, "queued", None),
    ],
)
async def test_each_filter_and_auto_queue_outcome(async_client, criteria, auto_queue, job, status, reason):
    # Sponsor rows another test left behind would make `require_sponsor` live.
    await clear_sponsors()
    tok = token()
    account, _ = await staff_with_search(
        async_client, "disc-filter", boards=[{"ats": "greenhouse", "token": tok}], auto_queue=auto_queue, **criteria
    )
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(401, **job)])
    await run(vendor, utcnow())
    [(posting, application)] = await rows(account.user_id)
    assert (application.status, application.block_reason) == (status, reason)


@pytest.mark.asyncio
@pytest.mark.parametrize("require_sponsor, status, reason", [(True, "filtered_out", "sponsor_unknown"), (False, "queued", None)])
async def test_the_sponsor_hook_runs_only_for_a_search_that_requires_a_sponsor(
    async_client, monkeypatch, require_sponsor, status, reason
):
    """The wiring: `sponsors.filter_reason` is asked after R80's filters and
    only when the search sets `require_sponsor`; its reason is the block reason."""
    from server.services.hunter import sponsors

    asked = []

    async def unknown(db, company_key):
        asked.append(company_key)
        return "sponsor_unknown"

    monkeypatch.setattr(sponsors, "filter_reason", unknown)
    tok = token()
    account, _ = await staff_with_search(
        async_client, "disc-sponsor", boards=[{"ats": "greenhouse", "token": tok}], auto_queue=True,
        require_sponsor=require_sponsor,
    )
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(451)])
    await run(vendor, utcnow())
    [(posting, application)] = await rows(account.user_id)
    assert (application.status, application.block_reason) == (status, reason)
    assert asked == ([posting.company_key] if require_sponsor else [])


# --- R118: the sponsor filter with real sponsor data ---------------------------------------------
#
# The sponsor tables are global, so each test empties them before and after:
# the parametrised case above relies on "no data loaded" meaning a no-op.


async def clear_sponsors():
    async with db_session() as db:
        await db.execute(delete(HunterSponsorEmployer))
        await db.execute(delete(HunterSponsorImport))
        await db.commit()


@pytest_asyncio.fixture
async def sponsor_data(tmp_path):
    """Loads the named employers as one hub year through the CLI's import."""

    async def load(*names):
        path = tmp_path / "hub.csv"
        path.write_text(
            "Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial\n"
            + "".join(f"{name},3,0,1,0\n" for name in names),
            encoding="utf-8",
        )
        await sponsors.import_file(db_session, source="uscis_hub", fiscal_year=2025, path=str(path))

    await clear_sponsors()
    yield load
    await clear_sponsors()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "loaded, status, reason",
    [
        # `acme` is exact for Acme and a shorter likely match for Acme Payments.
        (("Acme Inc",), "queued", None),
        # A longer loaded name is a likely match for both.
        (("Acme Payments Holdings",), "queued", None),
        (("Globex", "Initech"), "filtered_out", "sponsor_unknown"),
    ],
)
async def test_require_sponsor_filters_with_data_loaded(async_client, sponsor_data, loaded, status, reason):
    await sponsor_data(*loaded)
    tok = token()
    account, _ = await staff_with_search(
        async_client, "disc-sponsor-data", boards=[{"ats": "greenhouse", "token": tok}], auto_queue=True,
        require_sponsor=True,
    )
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(461), gh_job(462, company_name="Acme Payments")])
    await run(vendor, utcnow())
    found = await rows(account.user_id)
    assert [(p.company_key, a.status, a.block_reason) for p, a in found] == [
        ("acme", status, reason), ("acme-payments", status, reason),
    ]


@pytest.mark.asyncio
async def test_require_sponsor_does_nothing_without_data(async_client, sponsor_data):
    tok = token()
    account, _ = await staff_with_search(
        async_client, "disc-sponsor-none", boards=[{"ats": "greenhouse", "token": tok}], auto_queue=True,
        require_sponsor=True,
    )
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(471, company_name="Umbrella")])
    await run(vendor, utcnow())
    [(_, application)] = await rows(account.user_id)
    assert (application.status, application.block_reason) == ("queued", None)


@pytest.mark.asyncio
async def test_require_sponsor_never_filters_a_pasted_link(async_client, sponsor_data, monkeypatch):
    async def refuse(url, **kwargs):
        raise postings.FetchRefused("test")

    monkeypatch.setattr(postings, "guarded_get", refuse)
    await sponsor_data("Globex")
    account, _ = await staff_with_search(
        async_client, "disc-sponsor-paste", boards=[{"ats": "greenhouse", "token": token()}], auto_queue=True,
        require_sponsor=True,
    )
    response = await async_client.post(
        "/api/hunter/links",
        json={"url": "https://boards.greenhouse.io/umbrella/jobs/4012399", "via": "paste", "title": "Backend Engineer",
              "text": JD * 2},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    assert response.json()["status"] != "filtered_out" and response.json()["block_reason"] != "sponsor_unknown"


def lever_job(n, minimum=90000, maximum=120000, currency="USD", interval="per-year-salary"):
    return {
        "id": UUIDS[n], "text": "Senior Backend Engineer", "hostedUrl": f"https://jobs.lever.co/x/{UUIDS[n]}",
        "applyUrl": f"https://jobs.lever.co/x/{UUIDS[n]}/apply", "descriptionPlain": JD, "createdAt": 1790000000000,
        "categories": {"commitment": "Full-time", "location": "Berlin"}, "workplaceType": "hybrid",
        "salaryRange": {"min": minimum, "max": maximum, "currency": currency, "interval": interval},
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "floor, currency, status, reason",
    [(150000, "USD", "filtered_out", "salary_below_min"), (100000, "USD", "queued", None),
     (150000, "EUR", "queued", None)],
)
async def test_the_salary_floor_on_an_eu_lever_board(async_client, floor, currency, status, reason):
    tok = token()
    account, _ = await staff_with_search(
        async_client, "disc-lever", boards=[{"ats": "lever", "token": tok, "region": "eu"}], auto_queue=True,
        min_salary=floor, salary_currency=currency,
    )
    vendor = Vendor()
    vendor.routes[f"/v0/postings/{tok}"] = lambda _r: httpx.Response(200, json=[lever_job(0)])
    await run(vendor, utcnow())
    [request] = vendor.hits(f"/v0/postings/{tok}")
    assert request.url.host == "api.eu.lever.co" and request.url.params["mode"] == "json"
    [(posting, application)] = await rows(account.user_id)
    assert posting.canonical_key == f"lever:{tok}:{UUIDS[0]}" and posting.employment_type == "full_time"
    assert posting.canonical_url.startswith("https://jobs.eu.lever.co/")
    assert (application.status, application.block_reason) == (status, reason)


@pytest.mark.asyncio
async def test_an_hourly_wage_is_not_compared_with_an_annual_floor(async_client):
    tok = token()
    account, _ = await staff_with_search(
        async_client, "disc-hourly", boards=[{"ats": "lever", "token": tok}], auto_queue=True,
        min_salary=120000, salary_currency="USD",
    )
    vendor = Vendor()
    vendor.routes[f"/v0/postings/{tok}"] = lambda _r: httpx.Response(
        200, json=[lever_job(0, minimum=70, maximum=95, interval="per-hour-wage")]
    )
    await run(vendor, utcnow())
    [(posting, application)] = await rows(account.user_id)
    assert (posting.salary_min, posting.salary_max) == (None, None)
    assert (application.status, application.block_reason) == ("queued", None)


@pytest.mark.asyncio
async def test_an_ashby_board_with_compensation(async_client):
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-ashby", boards=[{"ats": "ashby", "token": tok}])
    payload = {"jobs": [
        {"id": UUIDS[1], "title": "Backend Engineer", "location": "Remote", "isRemote": True,
         "employmentType": "FullTime", "descriptionPlain": JD, "publishedAt": "2026-09-30T00:00:00.000+00:00",
         "jobUrl": f"https://jobs.ashbyhq.com/{tok}/{UUIDS[1]}", "isListed": True,
         "compensation": {"summaryComponents": [
             {"compensationType": "Salary", "currencyCode": "USD", "minValue": 150000, "maxValue": 190000}]}},
        {"id": UUIDS[2], "title": "Hidden", "isListed": False, "descriptionPlain": JD},
    ]}
    vendor = Vendor()
    vendor.routes[f"/posting-api/job-board/{tok}"] = lambda _r: httpx.Response(200, json=payload)
    await run(vendor, utcnow())
    [(posting, _)] = await rows(account.user_id)
    assert posting.canonical_key == f"ashby:{tok.lower()}:{UUIDS[1]}"
    assert (posting.salary_min, posting.salary_max, posting.salary_currency) == (150000, 190000, "USD")
    assert vendor.hits(f"/posting-api/job-board/{tok}")[0].url.params["includeCompensation"] == "true"


@pytest.mark.asyncio
async def test_failures_back_off_and_the_tenth_disables(async_client):
    tok = token()
    await staff_with_search(async_client, "disc-fail", boards=[{"ats": "greenhouse", "token": tok}])
    path = f"/v1/boards/{tok}/jobs"
    vendor = Vendor()
    vendor.routes[path] = lambda _r: httpx.Response(503)
    now = utcnow()
    gaps = []
    for _ in range(10):
        await run(vendor, now)
        board = await board_row("greenhouse", tok)
        gaps.append(board.next_poll_at.replace(tzinfo=None) - now.replace(tzinfo=None))
        now = now + gaps[-1] + timedelta(seconds=1)
    hours = [gap / timedelta(hours=1) for gap in gaps]
    assert hours[:4] == [6, 12, 24, 24] and set(hours[3:]) == {24}
    assert board.consecutive_failures == 10 and board.disabled_at is not None and board.last_http_status == 503
    await run(vendor, now + timedelta(days=2))
    assert len(vendor.hits(path)) == 10


@pytest.mark.asyncio
async def test_new_applications_are_capped_per_user_per_day(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_DISCOVERY_MAX_NEW_PER_DAY", 2)
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-cap", boards=[{"ats": "greenhouse", "token": tok}])
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(500 + n) for n in range(5)])
    await run(vendor, utcnow())
    assert len(await rows(account.user_id)) == 2


@pytest.mark.asyncio
async def test_jobs_skipped_by_the_cap_are_not_hidden_by_a_304(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_DISCOVERY_MAX_NEW_PER_DAY", 2)
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-cap-304", boards=[{"ats": "greenhouse", "token": tok}])
    path = f"/v1/boards/{tok}/jobs"
    vendor = Vendor()
    vendor.routes[path] = gh([gh_job(600 + n) for n in range(5)], etag='"cap"')
    now = utcnow()
    await run(vendor, now)
    assert len(await rows(account.user_id)) == 2
    # The cap stopped someone short of the end of the listing: no validator is kept.
    board = await board_row("greenhouse", tok)
    assert board.etag is None and board.last_modified is None

    # The next poll is therefore a full one, and the next day finishes the job.
    await run(vendor, now + timedelta(hours=26))
    assert "if-none-match" not in vendor.hits(path)[-1].headers
    assert len(await rows(account.user_id)) == 4


@pytest.mark.asyncio
async def test_a_finished_listing_keeps_its_validators(async_client):
    tok = token()
    await staff_with_search(async_client, "disc-keep", boards=[{"ats": "greenhouse", "token": tok}])
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(650)], etag='"kept"')
    await run(vendor, utcnow())
    assert (await board_row("greenhouse", tok)).etag == '"kept"'


@pytest.mark.asyncio
async def test_an_unrecognised_200_is_a_failure_not_an_empty_board(async_client):
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-shape", boards=[{"ats": "greenhouse", "token": tok}])
    path = f"/v1/boards/{tok}/jobs"
    vendor = Vendor()
    vendor.routes[path] = gh([gh_job(701)])
    now = utcnow()
    await run(vendor, now)
    vendor.routes[path] = lambda _r: httpx.Response(200, json={"error": "rate limited"})
    await run(vendor, now + timedelta(hours=2))
    board = await board_row("greenhouse", tok)
    assert board.consecutive_failures == 1
    [(posting, _application)] = await rows(account.user_id)
    assert posting.closed_at is None


@pytest.mark.asyncio
async def test_an_over_wide_last_modified_does_not_break_the_poll(async_client):
    tok = token()
    await staff_with_search(async_client, "disc-wide", boards=[{"ats": "greenhouse", "token": tok}])
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = lambda _r: httpx.Response(
        200, json={"jobs": [gh_job(750)]}, headers={"Last-Modified": "x" * 100, "ETag": '"w"'}
    )
    tally = await run(vendor, utcnow())
    assert tally == {"polled": 1}
    board = await board_row("greenhouse", tok)
    assert board.last_modified is None and board.etag == '"w"'


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["profile_paused", "profile_suspended", "search_paused", "not_staff"])
async def test_a_paused_or_suspended_user_is_not_polled_for(async_client, state):
    tok = token()
    account, search_id = await staff_with_search(
        async_client, "disc-paused", boards=[{"ats": "greenhouse", "token": tok}]
    )
    async with db_session() as db:
        if state.startswith("profile"):
            column = "paused_at" if state == "profile_paused" else "admin_suspended_at"
            db.add(HunterProfile(user_id=account.user_id, contact_email=account.email, regions=[],
                                 skills_inventory=[], links=[], **{column: utcnow()}))
        elif state == "search_paused":
            await db.execute(update(HunterSearch).where(HunterSearch.id == uuid.UUID(search_id))
                             .values(paused_at=utcnow()))
        else:
            from server.models.user import User

            await db.execute(update(User).where(User.id == account.user_id).values(superuser_granted_at=None, perm_hunter=False))
        await db.commit()
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(601)])
    await run(vendor, utcnow())
    assert vendor.hits(f"/v1/boards/{tok}/jobs") == []
    assert await rows(account.user_id) == []


@pytest.mark.asyncio
async def test_a_leased_board_is_not_polled_twice(async_client):
    tok = token()
    await staff_with_search(async_client, "disc-lease", boards=[{"ats": "greenhouse", "token": tok}])
    now = utcnow()
    async with db_session() as db:
        await discovery.register_boards(db, await discovery.interests(db), now)
        board = await board_row("greenhouse", tok)
        first = await discovery.lease_due(db, now, limit=1000)
        second = await discovery.lease_due(db, now, limit=1000)
    assert board.id in first and board.id not in second
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(701)])
    await run(vendor, now + timedelta(minutes=1))
    assert vendor.hits(f"/v1/boards/{tok}/jobs") == []
    # Once the lease runs out, the board is due again.
    await run(vendor, now + discovery.LEASE + timedelta(seconds=1))
    assert len(vendor.hits(f"/v1/boards/{tok}/jobs")) == 1


@pytest.mark.asyncio
async def test_an_off_allowlist_host_or_a_bad_token_is_never_fetched(async_client, monkeypatch):
    tok = token()
    await staff_with_search(async_client, "disc-ssrf", boards=[{"ats": "greenhouse", "token": tok}])
    monkeypatch.setattr(discovery, "list_url", lambda board: "https://169.254.169.254/latest/meta-data")
    vendor = Vendor()
    await run(vendor, utcnow())
    assert vendor.requests == []
    board = await board_row("greenhouse", tok)
    assert board.consecutive_failures == 1 and board.last_http_status is None
    monkeypatch.undo()

    with pytest.raises(fetch.FetchRefused):
        discovery.list_url(HunterBoard(ats="greenhouse", region="global", board_token="../admin"))
    with pytest.raises(fetch.FetchRefused):
        discovery.list_url(HunterBoard(ats="greenhouse", region="global", board_token="x/y"))


def test_list_urls_are_on_the_allowlist():
    for ats, region in (("greenhouse", "global"), ("lever", "global"), ("lever", "eu"), ("ashby", "global")):
        assert fetch.host_allowed(discovery.list_url(HunterBoard(ats=ats, region=region, board_token="acme")))


def test_a_malformed_payload_entry_is_skipped():
    board = HunterBoard(ats="greenhouse", region="global", board_token="acme")
    found = discovery.parse_listing(board, {"jobs": [None, {"id": "x"}, gh_job(9)]})
    assert [job.link.external_id for job in found] == ["9"]
    # A payload that is not a job list is an error, never an empty board.
    with pytest.raises(ValueError):
        discovery.parse_listing(board, ["not", "a", "dict"])
    for payload in ({"error": "rate limited"}, {"jobs": None}, None):
        with pytest.raises(ValueError):
            discovery.parse_listing(board, payload)
    lever = HunterBoard(ats="lever", region="global", board_token="acme")
    with pytest.raises(ValueError):
        discovery.parse_listing(lever, {"jobs": []})


def test_one_job_that_raises_while_it_is_read_costs_only_itself():
    board = HunterBoard(ats="greenhouse", region="global", board_token="acme")
    broken = gh_job(7, location="Remote")  # a string where the vendor sends an object
    odd_company = gh_job(8, company_name=["Acme"])
    found = discovery.parse_listing(board, {"jobs": [broken, odd_company, gh_job(9)]})
    assert [job.link.external_id for job in found] == ["8", "9"]
    assert found[0].company is None


@pytest.mark.parametrize(
    "wanted, place, fits",
    [("US", "Brussels, Belgium", False), ("US", "Remote - US", True), ("UK", "Sydney, Australia", False),
     ("Austin, TX", "Austin, TX, USA", True), ("NY", "New York, NY", True), ("NY", "Sunnyvale, CA", False)],
)
def test_a_location_matches_whole_words_not_substrings(wanted, place, fits):
    board = HunterBoard(ats="greenhouse", region="global", board_token="acme")
    [job] = discovery.parse_listing(board, {"jobs": [gh_job(1, location={"name": place})]})
    criteria = SearchCriteria(locations=[wanted], boards=[{"ats": "greenhouse", "token": "acme"}])
    assert discovery.matches(criteria, job) is fits


# --- the employer match (spec 2026-10-28, R13, R15) -----------------------------------------------


@pytest.mark.asyncio
async def test_greenhouse_apply_url_is_greenhouse_hosted(async_client):
    """`absolute_url` is often the employer's careers page embedding the form,
    which no executor automates: the posting applies on Greenhouse's own form."""
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-gh-apply", boards=[{"ats": "greenhouse", "token": tok}])
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(1101)])
    await run(vendor, utcnow())
    [(posting, application)] = await rows(account.user_id)
    expected = f"https://boards.greenhouse.io/embed/job_app?for={tok}&token=1101"
    assert posting.apply_url == application.apply_url == expected
    assert postings.links.classify(expected).canonical_key == posting.canonical_key
    assert executor_for(application.target, application.apply_url) == FORM_BOT


@pytest.mark.asyncio
async def test_matched_twin_stays_open_then_closes(async_client, monkeypatch):
    """P2, made by the match from a LinkedIn job, is tracked like a polled posting."""
    monkeypatch.setattr(settings, "HUNTER_EMPLOYER_MATCH_ENABLED", True)
    async with db_session() as db:
        await db.execute(update(HunterPosting).values(employer_match_state="ambiguous"))
        await db.commit()
    tok = token()
    # The search watches the board but wants other roles, so only the match makes P2.
    account, _ = await staff_with_search(
        async_client, "disc-twin", boards=[{"ats": "greenhouse", "token": tok}], roles=["Data Scientist"],
    )
    p1_id, a1_id = await make_linkedin_application(
        account.user_id, title="Senior Backend Engineer", apply_url=f"https://boards.greenhouse.io/{tok}/jobs/1201",
    )
    path = f"/v1/boards/{tok}/jobs"
    vendor = Vendor()
    vendor.routes[path] = gh([gh_job(1201)], etag=None)
    vendor.routes[f"{path}/1201"] = lambda _r: httpx.Response(200, json=gh_job(1201))
    now = utcnow()
    tally = await run(vendor, now)
    assert tally == {"polled": 1, "employer_matched": 1}
    async with db_session() as db:
        p2 = await db.scalar(select(HunterPosting).where(HunterPosting.user_id == account.user_id,
                                                         HunterPosting.canonical_key == f"greenhouse:{tok}:1201"))
        assert p2.board_id == (await board_row("greenhouse", tok)).id and p2.source_kind == "employer_match"
        assert (await db.get(HunterApplication, a1_id)).posting_id == p2.id

    # Still listed: kept open, seen again.
    await run(vendor, now + timedelta(minutes=61))
    async with db_session() as db:
        p2 = await db.get(HunterPosting, p2.id)
        assert p2.closed_at is None and p2.last_seen_at.replace(tzinfo=None) > now.replace(tzinfo=None)
    # Gone from the listing: closed.
    vendor.routes[path] = gh([], etag=None)
    await run(vendor, now + timedelta(minutes=122))
    async with db_session() as db:
        assert (await db.get(HunterPosting, p2.id)).closed_at is not None
        # The alias is never closed or counted as the board's: it has no board.
        assert (await db.get(HunterPosting, p1_id)).board_id is None


# --- the API (R79) ------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_status(async_client):
    tok = token()
    account, search_id = await staff_with_search(
        async_client, "disc-status", boards=[{"ats": "greenhouse", "token": tok}, {"ats": "lever", "token": tok}]
    )
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(801)])
    await run(vendor, utcnow())
    response = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    [item] = response.json()["items"]
    assert item["search_id"] == search_id and item["boards"] == 2 and item["found_last_24h"] == 1
    assert item["found_today"] == 1 and item["daily_cap"] is None
    assert item["last_polled_at"] and item["next_poll_at"] and item["last_matched_at"]
    # The Lever board answered 404.
    assert item["last_error"] == "board_http_error"


@pytest.mark.asyncio
async def test_poll_now_is_rate_limited(async_client):
    tok = token()
    account, search_id = await staff_with_search(async_client, "disc-poll", boards=[{"ats": "ashby", "token": tok}])
    other, other_search = await staff_with_search(async_client, "disc-poll-other", boards=[], fresh=False)
    first = await async_client.post(f"/api/hunter/searches/{search_id}/poll-now", headers=account.headers)
    assert first.status_code == 202, first.text
    assert first.json()["boards"] == 1
    board = await board_row("ashby", tok)
    assert board is not None and board.disabled_at is None
    again = await async_client.post(f"/api/hunter/searches/{search_id}/poll-now", headers=account.headers)
    assert again.status_code == 429 and again.json()["detail"] == "poll_too_soon"
    # Another search of another user: its own budget, and never someone else's id.
    assert (await async_client.post(f"/api/hunter/searches/{other_search}/poll-now",
                                    headers=other.headers)).status_code == 202
    foreign = await async_client.post(f"/api/hunter/searches/{search_id}/poll-now", headers=other.headers)
    assert foreign.status_code == 404


@pytest.mark.asyncio
async def test_poll_now_re_enables_and_makes_the_board_due(async_client):
    tok = token()
    account, search_id = await staff_with_search(async_client, "disc-poll-due",
                                                 boards=[{"ats": "greenhouse", "token": tok}])
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(901)])
    now = utcnow()
    await run(vendor, now)
    async with db_session() as db:
        await db.execute(update(HunterBoard).where(HunterBoard.board_token == tok)
                         .values(disabled_at=now, next_poll_at=now + timedelta(days=1)))
        await db.commit()
    response = await async_client.post(f"/api/hunter/searches/{search_id}/poll-now", headers=account.headers)
    assert response.status_code == 202
    await run(vendor, utcnow() + timedelta(seconds=1))
    hits = vendor.hits(f"/v1/boards/{tok}/jobs")
    assert len(hits) == 2 and "if-none-match" not in hits[-1].headers
    assert json.loads(json.dumps(response.json()))["search_id"] == search_id


@pytest.mark.asyncio
async def test_discovery_respects_profile_and_per_search_caps(async_client):
    tok = token()
    account = await make_account(async_client, "disc-caps")
    # Set profile searches cap to 2
    res_prof = await async_client.put(
        "/api/hunter/profile",
        json={"jobs_per_day_searches": 2},
        headers=account.headers,
    )
    assert res_prof.status_code == 200, res_prof.text

    # Create search with max_new_per_day = 1
    res_s1 = await async_client.post(
        "/api/hunter/searches",
        json={
            "name": f"s-capped-{uuid.uuid4().hex[:6]}",
            "max_new_per_day": 1,
            "poll_interval_minutes": 60,
            "criteria": {"boards": [{"ats": "greenhouse", "token": tok}]},
        },
        headers=account.headers,
    )
    assert res_s1.status_code == 201, res_s1.text
    s1_id = res_s1.json()["id"]

    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(1011), gh_job(1012), gh_job(1013)])
    await run(vendor, utcnow())

    # Check that search 1 only got 1 job due to max_new_per_day=1
    res_status = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert res_status.status_code == 200
    [item] = res_status.json()["items"]
    assert item["search_id"] == s1_id
    assert item["found_today"] == 1
    assert item["daily_cap"] == 1


# --- Phase B: scope, followed boards, concurrency, Workday (spec 2026-10-28, R23-R28) ------------


async def follow_board(user_id, url, *, muted=False):
    """The user follows the board `url` names, as a harvest leaves it."""
    from server.models.user import User
    from server.services.hunter import board_registry, links

    async with db_session() as db:
        user = await db.get(User, user_id)
        board = await board_registry.harvest(db, user, links.classify(url))
        if muted:
            await db.execute(
                update(HunterUserBoard).where(HunterUserBoard.user_id == user_id, HunterUserBoard.board_id == board.id)
                .values(muted_at=utcnow())
            )
        await db.commit()
        return board


async def set_muted(user_id, board_id, muted):
    async with db_session() as db:
        await db.execute(
            update(HunterUserBoard).where(HunterUserBoard.user_id == user_id, HunterUserBoard.board_id == board_id)
            .values(muted_at=utcnow() if muted else None)
        )
        await db.commit()


@pytest.mark.asyncio
async def test_known_scope_polls_my_boards(async_client):
    """R23, R24: a search naming no boards is `known` and polls the boards its
    owner follows; a `listed` search polls only what it lists."""
    tok, listed_tok = token(), token()
    known_owner, known_id = await staff_with_search(async_client, "disc-known", boards=[])
    listed_owner, _ = await staff_with_search(
        async_client, "disc-listed", boards=[{"ats": "greenhouse", "token": listed_tok}], fresh=False
    )
    async with db_session() as db:
        assert (await db.get(HunterSearch, uuid.UUID(known_id))).criteria["scope"] == "known"
    await follow_board(known_owner.user_id, f"https://boards.greenhouse.io/{tok}")
    await follow_board(listed_owner.user_id, f"https://boards.greenhouse.io/{tok}")
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9301)])
    vendor.routes[f"/v1/boards/{listed_tok}/jobs"] = gh([])
    await run(vendor, utcnow())
    assert len(vendor.hits(f"/v1/boards/{tok}/jobs")) == 1
    [(posting, _)] = await rows(known_owner.user_id)
    assert posting.external_id == "9301" and posting.search_id == uuid.UUID(known_id)
    assert await rows(listed_owner.user_id) == []


@pytest.mark.asyncio
async def test_muted_board_not_polled(async_client):
    """R24: a muted follow neither polls the board nor makes postings from it."""
    tok = token()
    account, _ = await staff_with_search(async_client, "disc-muted", boards=[])
    board = await follow_board(account.user_id, f"https://boards.greenhouse.io/{tok}", muted=True)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9311)])
    now = utcnow()
    await run(vendor, now)
    assert vendor.hits(f"/v1/boards/{tok}/jobs") == [] and await rows(account.user_id) == []
    await set_muted(account.user_id, board.id, False)
    await run(vendor, now + timedelta(minutes=1))
    assert len(vendor.hits(f"/v1/boards/{tok}/jobs")) == 1
    assert len(await rows(account.user_id)) == 1


@pytest.mark.asyncio
async def test_lease_pool_excludes_unwatched_boards(async_client):
    """R24: only a board somebody follows unmuted is leased; a search's own
    boards are followed (`origin='search'`) when they are registered."""
    from server.services.hunter import board_registry

    listed_tok, lone_tok = token(), token()
    account, _ = await staff_with_search(
        async_client, "disc-lease-pool", boards=[{"ats": "greenhouse", "token": listed_tok}]
    )
    now = utcnow()
    async with db_session() as db:
        lone = await board_registry.ensure_board(db, "greenhouse", "global", lone_tok, "harvested", now=now)
        await db.commit()
        await discovery.register_boards(db, await discovery.interests(db), now)
        listed_board = await board_row("greenhouse", listed_tok)
        [origin] = (await db.execute(
            select(HunterUserBoard.origin).where(HunterUserBoard.board_id == listed_board.id)
        )).scalars().all()
        assert origin == "search"
        leased = await discovery.lease_due(db, now, limit=1000)
    assert listed_board.id in leased and lone.id not in leased
    await set_muted(account.user_id, listed_board.id, True)
    async with db_session() as db:
        assert listed_board.id not in await discovery.lease_due(db, now + discovery.LEASE * 2, limit=1000)


@pytest.mark.asyncio
async def test_pass_polls_concurrently_with_bound(async_client, monkeypatch, serial_discovery_polls):
    """R25: the pass polls boards at once, never more than POLL_CONCURRENCY.

    conftest serialises polls on the shared SQLite connection, so this test
    puts the real bound back. It reads only the tally and the requests, never
    a row a concurrent session could have rolled back."""
    import asyncio

    monkeypatch.setattr(discovery, "POLL_CONCURRENCY", serial_discovery_polls)
    assert discovery.POLL_CONCURRENCY >= 2
    account, _ = await staff_with_search(async_client, "disc-concurrent", boards=[])
    tokens = [token() for _ in range(9)]
    for tok in tokens:
        await follow_board(account.user_id, f"https://boards.greenhouse.io/{tok}")
    state = {"now": 0, "peak": 0, "paths": []}

    async def handler(request):
        state["now"] += 1
        state["peak"] = max(state["peak"], state["now"])
        state["paths"].append(request.url.path)
        await asyncio.sleep(0.05)
        state["now"] -= 1
        return httpx.Response(200, json={"jobs": []})

    tally = await discovery.run_pass(
        db_session, now=utcnow(), transport=httpx.MockTransport(handler), resolver=resolver
    )
    assert tally.get("polled") == len(tokens)
    assert sorted(state["paths"]) == sorted(f"/v1/boards/{tok}/jobs" for tok in tokens)
    assert 2 <= state["peak"] <= discovery.POLL_CONCURRENCY


@pytest.mark.asyncio
async def test_polls_run_one_at_a_time_on_the_shared_sqlite_connection(async_client):
    """The harness's own guard. Every session here shares one connection, so
    two polls in flight share a transaction and one's session close can roll
    back the other's board update (conftest's `serial_discovery_polls`). With
    that fixture gone this peak is POLL_CONCURRENCY, and the sweep tests fail
    now and then in CI."""
    import asyncio

    async with db_session() as db:
        if db.get_bind().dialect.name != "sqlite":
            pytest.skip("PostgreSQL gives each session its own connection")
    account, _ = await staff_with_search(async_client, "disc-serial", boards=[])
    tokens = [token() for _ in range(3)]
    for tok in tokens:
        await follow_board(account.user_id, f"https://boards.greenhouse.io/{tok}")
    state = {"now": 0, "peak": 0}

    async def handler(_request):
        state["now"] += 1
        state["peak"] = max(state["peak"], state["now"])
        await asyncio.sleep(0.02)
        state["now"] -= 1
        return httpx.Response(200, json={"jobs": []})

    now = utcnow()
    tally = await discovery.run_pass(db_session, now=now, transport=httpx.MockTransport(handler), resolver=resolver)

    assert tally.get("polled") == len(tokens)
    assert state["peak"] == 1
    for tok in tokens:
        assert (await board_row("greenhouse", tok)).last_polled_at is not None


# Workday: `{tenant}.wd5.myworkdayjobs.com/External/...`; the site is kept lower-cased.


def wd_host(tenant):
    return f"{tenant}.wd5.myworkdayjobs.com"


def wd_job(n, title="Senior Backend Engineer", place="Austin, TX"):
    return {"title": title, "externalPath": f"/job/Austin-TX/Role_R-{n:04d}", "locationsText": place,
            "postedOn": "Posted Today"}


def wd_detail(n, title="Senior Backend Engineer"):
    return {"jobPostingInfo": {"title": title, "jobDescription": f"<p>{JD}</p>", "location": "Austin, TX",
                               "timeType": "Full time", "externalUrl": f"https://example.test/{n}"},
            "hiringOrganization": {"name": "Acme"}}


def wd_search(vendor, tenant, jobs, total=None):
    def answer(request):
        body = json.loads(request.content)
        page = jobs[body["offset"]:body["offset"] + body["limit"]]
        return httpx.Response(200, json={"total": len(jobs) if total is None else total, "jobPostings": page})

    vendor.routes[("POST", f"/wday/cxs/{tenant}/external/jobs")] = answer


def wd_details(vendor, tenant, numbers, status=200):
    for n in numbers:
        vendor.routes[("GET", f"/wday/cxs/{tenant}/external/job/Austin-TX/Role_R-{n:04d}")] = (
            lambda _r, n=n: httpx.Response(status, json=wd_detail(n) if status == 200 else {})
        )


async def workday_staff(async_client, label, monkeypatch, *, pages=5, per_poll=10):
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_DISCOVERY_ENABLED", True)
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_MAX_PAGES", pages)
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_JD_PER_POLL", per_poll)
    account, search_id = await staff_with_search(async_client, label, boards=[], roles=["Backend Engineer"])
    tenant = token()
    board = await follow_board(account.user_id, f"https://{wd_host(tenant)}/External/job/Austin-TX/Role_R-9999")
    return account, search_id, tenant, board


@pytest.mark.asyncio
async def test_workday_board_identity(async_client):
    """R26: a Workday site is one board, keyed (workday, tenant, site), with its
    host; another site of the tenant, or a form-vendor board of the same token,
    is another row. Only Workday's own hosts are kept."""
    from server.services.hunter import board_registry, links

    account = await make_account(async_client, "disc-wd-identity")
    tenant = token()
    first = await follow_board(account.user_id, f"https://{wd_host(tenant)}/en-US/External/job/X/Role_R-0001")
    again = await follow_board(account.user_id, f"https://{wd_host(tenant)}/External")
    other_site = await follow_board(account.user_id, f"https://{wd_host(tenant)}/Interns/job/X/Role_R-0002")
    sited = await follow_board(account.user_id, f"https://wd1.myworkdaysite.com/recruiting/{tenant}/Grads/job/X/Role_R-3")
    greenhouse = await follow_board(account.user_id, f"https://boards.greenhouse.io/{tenant}")
    assert (first.ats, first.board_token, first.site, first.host, first.region) == (
        "workday", tenant, "external", wd_host(tenant), "global"
    )
    assert again.id == first.id
    assert (other_site.site, sited.site, sited.host) == ("interns", "grads", "wd1.myworkdaysite.com")
    assert len({first.id, other_site.id, sited.id, greenhouse.id}) == 4 and greenhouse.site is None
    assert discovery.workday_search_url(first) == f"https://{wd_host(tenant)}/wday/cxs/{tenant}/external/jobs"
    assert fetch.workday_search_allowed(discovery.workday_search_url(sited))
    async with db_session() as db:
        count = await db.scalar(
            select(func.count()).select_from(HunterBoard).where(HunterBoard.board_token == tenant)
        )
        assert count == 4
        # A racing insert of the same site is a no-op under the partial unique index.
        same = await board_registry.ensure_board(db, "workday", "global", tenant, "manual", site="external",
                                                 host=wd_host(tenant))
        assert same.id == first.id
    for url in (f"https://{tenant}.wd5.myworkdayjobs.com.evil.example/External/job/X/Role_R-1",
                f"https://{tenant}.example.com/External/job/X/Role_R-1"):
        assert board_registry.workday_site(links.classify(url)) is None


@pytest.mark.asyncio
async def test_workday_paging_and_jd_cap(async_client, monkeypatch):
    """R27, R28: one POST per page with the search's roles as `searchText`, at
    most MAX_PAGES POSTs a poll, and at most JD_PER_POLL job GETs for new matches."""
    account, search_id, tenant, _ = await workday_staff(async_client, "disc-wd-paging", monkeypatch, pages=2, per_poll=3)
    vendor = Vendor()
    wd_search(vendor, tenant, [wd_job(n) for n in range(100)])
    wd_details(vendor, tenant, range(100))
    tally = await run(vendor, utcnow())
    assert tally.get("polled") == 1
    posts = [r for r in vendor.requests if r.method == "POST"]
    assert [json.loads(r.content) for r in posts] == [
        {"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": "Backend Engineer"},
        {"appliedFacets": {}, "limit": 20, "offset": 20, "searchText": "Backend Engineer"},
    ]
    assert all(r.headers["content-type"] == "application/json" for r in posts)
    gets = [r for r in vendor.requests if r.method == "GET"]
    assert len(gets) == 3 and all(fetch.host_allowed(str(r.url)) for r in vendor.requests)
    found = await rows(account.user_id)
    assert len(found) == 3
    posting, application = found[0]
    assert (posting.target, posting.source_kind, posting.search_id) == ("workday", "board_poll", uuid.UUID(search_id))
    assert posting.canonical_key.startswith(f"workday:{tenant}:external:R-") and posting.jd_text
    assert posting.apply_url == posting.canonical_url and posting.company == "Acme"


async def add_search(async_client, account, roles):
    response = await async_client.post(
        "/api/hunter/searches",
        json={"name": f"s-{uuid.uuid4().hex[:6]}", "auto_queue": False, "poll_interval_minutes": 60,
              "criteria": {"boards": [], "roles": roles}},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text


def search_texts(vendor):
    return [json.loads(r.content)["searchText"] for r in vendor.requests if r.method == "POST"]


@pytest.mark.asyncio
async def test_workday_post_budget_is_shared_by_the_searches_and_rotates(async_client, monkeypatch):
    """R28: MAX_PAGES is the poll's whole POST budget, first pages first; with
    more texts than budget the starting text moves hourly, so a later poll
    reaches the text the first one left out."""
    account, _, tenant, _ = await workday_staff(async_client, "disc-wd-budget", monkeypatch, pages=2)
    for roles in (["Data Engineer"], ["Platform Engineer"]):
        await add_search(async_client, account, roles)
    everything = {"Backend Engineer", "Data Engineer", "Platform Engineer"}
    vendor = Vendor()
    wd_search(vendor, tenant, [wd_job(n) for n in range(100)])
    wd_details(vendor, tenant, range(100))
    now = utcnow()
    await run(vendor, now)
    first = search_texts(vendor)
    assert len(first) == 2 and len(set(first)) == 2 and set(first) < everything
    assert all(json.loads(r.content)["offset"] == 0 for r in vendor.requests if r.method == "POST")

    vendor = Vendor()
    wd_search(vendor, tenant, [wd_job(n) for n in range(100)])
    await run(vendor, now + timedelta(minutes=61))
    second = search_texts(vendor)
    assert len(second) == 2 and set(first) | set(second) == everything


@pytest.mark.asyncio
async def test_workday_a_failing_search_text_costs_only_itself(async_client, monkeypatch):
    """One text's POST failing does not fail the board for the other: the poll
    succeeds and ingests what the other found. Only a poll in which every
    POST fails counts a failure, and it counts one."""
    account, _, tenant, _ = await workday_staff(async_client, "disc-wd-isolate", monkeypatch)
    await add_search(async_client, account, ["Data Engineer"])
    vendor = Vendor()
    wd_search(vendor, tenant, [wd_job(1)])
    route = ("POST", f"/wday/cxs/{tenant}/external/jobs")
    found = vendor.routes[route]
    vendor.routes[route] = lambda r: (
        httpx.Response(400, json={}) if json.loads(r.content)["searchText"] == "Data Engineer" else found(r)
    )
    wd_details(vendor, tenant, (1,))
    now = utcnow()
    tally = await run(vendor, now)
    assert tally.get("polled") == 1
    assert sorted(search_texts(vendor)) == ["Backend Engineer", "Data Engineer"]
    board = await board_row("workday", tenant)
    assert (board.consecutive_failures, board.last_http_status) == (0, 200)
    assert len(await rows(account.user_id)) == 1

    vendor = Vendor()
    vendor.routes[route] = lambda _r: httpx.Response(400, json={})
    await run(vendor, now + timedelta(minutes=61))
    assert sorted(search_texts(vendor)) == ["Backend Engineer", "Data Engineer"]
    board = await board_row("workday", tenant)
    assert (board.consecutive_failures, board.last_http_status) == (1, 400)


def test_workday_ceilings_are_clamped():
    """The Workday budgets are capped whatever the environment says."""
    import os
    import subprocess
    import sys
    from pathlib import Path

    script = ("from server.config import settings\n"
              "print(settings.HUNTER_WORKDAY_MAX_PAGES, settings.HUNTER_WORKDAY_JD_PER_POLL)\n")
    env = {**os.environ, "HUNTER_WORKDAY_MAX_PAGES": "999", "HUNTER_WORKDAY_JD_PER_POLL": "999"}
    result = subprocess.run([sys.executable, "-c", script], cwd=Path(__file__).resolve().parents[3], env=env,
                            capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr[-2000:]
    assert result.stdout.split()[-2:] == ["10", "50"]


@pytest.mark.asyncio
async def test_workday_job_reads_only_a_workday_link_on_a_workday_host():
    """A job GET is built only from a Workday link whose host is Workday's own."""
    from dataclasses import replace

    from server.services.hunter import links

    calls = []

    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(200, json=wd_detail(1))

    transport = httpx.MockTransport(handler)
    good = links.classify("https://acme.wd5.myworkdayjobs.com/External/job/Austin-TX/Role_R-0001")
    assert good.target == "workday"
    for bad in (
        replace(good, target="greenhouse"),
        replace(good, canonical_url="https://acme.icims.com/External/job/Austin-TX/Role_R-0001"),
        replace(good, canonical_url="https://myworkdayjobs.com/External/job/Austin-TX/Role_R-0001"),
        links.classify("https://boards.greenhouse.io/acme/jobs/4012345"),
    ):
        assert await discovery.workday_job(bad, transport=transport, resolver=resolver) == ("error", None)
    assert calls == []
    outcome, description = await discovery.workday_job(good, transport=transport, resolver=resolver)
    assert outcome == "ok" and description.title and len(calls) == 1


@pytest.mark.asyncio
async def test_workday_search_stops_at_the_last_page(async_client, monkeypatch):
    account, _, tenant, _ = await workday_staff(async_client, "disc-wd-short", monkeypatch)
    vendor = Vendor()
    wd_search(vendor, tenant, [wd_job(n) for n in range(25)])
    wd_details(vendor, tenant, range(25))
    await run(vendor, utcnow())
    assert len([r for r in vendor.requests if r.method == "POST"]) == 2


@pytest.mark.asyncio
async def test_workday_absence_does_not_close(async_client, monkeypatch):
    """R28: a job missing from the results stays open; only its own 404 closes it."""
    account, _, tenant, _ = await workday_staff(async_client, "disc-wd-absent", monkeypatch)
    vendor = Vendor()
    wd_search(vendor, tenant, [wd_job(1), wd_job(2)])
    wd_details(vendor, tenant, (1, 2))
    now = utcnow()
    await run(vendor, now)
    assert [p.closed_at for p, _ in await rows(account.user_id)] == [None, None]

    # Gone from the results, and no GET to spare: nothing closes.
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_JD_PER_POLL", 0)
    vendor = Vendor()
    wd_search(vendor, tenant, [])
    await run(vendor, now + timedelta(minutes=61))
    assert [r.method for r in vendor.requests] == ["POST"]
    assert [p.closed_at for p, _ in await rows(account.user_id)] == [None, None]

    # Re-read: job 1 still answers, job 2 is a 404 and only that closes it.
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_JD_PER_POLL", 10)
    vendor = Vendor()
    wd_search(vendor, tenant, [])
    wd_details(vendor, tenant, (1,))
    wd_details(vendor, tenant, (2,), status=404)
    await run(vendor, now + timedelta(minutes=122))
    (first, _), (second, _) = await rows(account.user_id)
    assert first.closed_at is None and second.closed_at is not None


@pytest.mark.asyncio
async def test_workday_off(async_client, monkeypatch):
    """R28: switched off, a followed Workday site is neither leased nor sent anything."""
    account, _, tenant, board = await workday_staff(async_client, "disc-wd-off", monkeypatch)
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_DISCOVERY_ENABLED", False)
    vendor = Vendor()
    wd_search(vendor, tenant, [wd_job(1)])
    wd_details(vendor, tenant, (1,))
    await run(vendor, utcnow())
    assert vendor.requests == [] and await rows(account.user_id) == []
    assert (await board_row("workday", tenant)).lease_until is None
    # Even polled directly, nothing is sent.
    assert await discovery.poll_board(db_session, board.id, utcnow(), transport=vendor.transport,
                                      resolver=resolver) == "off"
    assert vendor.requests == []


@pytest.mark.asyncio
async def test_workday_post_redirect_is_a_failure(async_client, monkeypatch):
    _, _, tenant, _ = await workday_staff(async_client, "disc-wd-redirect", monkeypatch)
    vendor = Vendor()
    vendor.routes[("POST", f"/wday/cxs/{tenant}/external/jobs")] = lambda _r: httpx.Response(
        307, headers={"Location": "https://169.254.169.254/"}
    )
    await run(vendor, utcnow())
    assert len(vendor.requests) == 1
    board = await board_row("workday", tenant)
    assert board.consecutive_failures == 1


def test_workday_results_are_read_defensively():
    board = HunterBoard(ats="workday", region="global", board_token="acme", site="external",
                        host="acme.wd5.myworkdayjobs.com")
    jobs, total, entries = discovery.parse_workday(board, {"total": 9, "jobPostings": [
        None, {"title": 3}, {"title": "A", "externalPath": "/job/../../admin"},
        {"title": "B", "externalPath": "https://evil.example/job/X_R-1"},
        {"title": "C", "externalPath": "/job/X/C_R-0001", "locationsText": "3 Locations"},
    ]})
    assert (total, entries) == (9, 5) and [job.description.title for job in jobs] == ["C"]
    assert jobs[0].description.locations == []
    with pytest.raises(ValueError):
        discovery.parse_workday(board, {"jobs": []})
    with pytest.raises(fetch.FetchRefused):
        discovery.workday_search_url(HunterBoard(ats="workday", board_token="acme", site="x/y", host=board.host))
    with pytest.raises(fetch.FetchRefused):
        discovery.workday_search_url(HunterBoard(ats="workday", board_token="acme", site="x", host="evil.example"))


# --- Phase C: the directory sweep (spec 2026-10-28, R32) ----------------------------------------


async def directory_board(tok, now, *, polled=None) -> HunterBoard:
    """A board the directory import added (`origin='directory'`), due at `now`."""
    from server.services.hunter import board_registry

    async with db_session() as db:
        board = await board_registry.ensure_board(db, "greenhouse", "global", tok, "directory", now=now)
        board.last_polled_at = polled
        await db.commit()
        return board


async def sweeping(monkeypatch, per_hour=24):
    """24 an hour at a 300 s interval: two directory boards a pass. Every
    `scope='all'` search an earlier test left is paused: the database lives for
    the session, and a sweep polls for all of them."""
    monkeypatch.setattr(settings, "HUNTER_DIRECTORY_SWEEP_PER_HOUR", per_hour)
    monkeypatch.setattr(settings, "HUNTER_DISCOVERY_INTERVAL_SECONDS", 300)
    async with db_session() as db:
        for search in (await db.execute(select(HunterSearch).where(HunterSearch.paused_at.is_(None)))).scalars():
            if (search.criteria or {}).get("scope") == "all":
                search.paused_at = utcnow()
        await db.commit()


def swept(tally) -> dict:
    return {key: count for key, count in tally.items() if key.startswith("directory_")}


async def follow_row(user_id, board_id):
    async with db_session() as db:
        return await db.scalar(
            select(HunterUserBoard).where(HunterUserBoard.user_id == user_id, HunterUserBoard.board_id == board_id)
        )


@pytest.mark.asyncio
async def test_directory_sweep_rate_and_promotion(async_client, monkeypatch):
    """R32: at most ceil(per_hour x interval / 3600) directory boards a pass,
    never-polled first, then the longest unpolled; a match makes the posting
    and a `directory_match` follow for its owner, a board with no match no
    follow. A board polled within 24 h, or one somebody follows unmuted, is
    not swept."""
    await sweeping(monkeypatch)
    assert discovery.directory_budget() == 2
    account, search_id = await staff_with_search(async_client, "disc-sweep", boards=[], scope="all",
                                                 roles=["Backend Engineer"])
    other = await make_account(async_client, "disc-sweep-other")
    now = utcnow()
    toks = {name: token() for name in ("never", "oldest", "older", "old", "recent", "followed")}
    boards = {
        "never": await directory_board(toks["never"], now),
        "oldest": await directory_board(toks["oldest"], now, polled=now - timedelta(days=4)),
        "older": await directory_board(toks["older"], now, polled=now - timedelta(days=3)),
        "old": await directory_board(toks["old"], now, polled=now - timedelta(days=2)),
        "recent": await directory_board(toks["recent"], now, polled=now - timedelta(hours=1)),
        "followed": await directory_board(toks["followed"], now, polled=now - timedelta(days=5)),
    }
    await follow_board(other.user_id, f"https://boards.greenhouse.io/{toks['followed']}")
    vendor = Vendor()
    for name, tok in toks.items():
        title = "Senior Backend Engineer" if name == "oldest" else "Office Manager"
        vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9400 + len(name), title=title)])

    def fetched():
        return {name for name, tok in toks.items() if vendor.hits(f"/v1/boards/{tok}/jobs")}

    tally = await run(vendor, now)
    assert swept(tally) == {"directory_polled": 2}
    assert fetched() == {"never", "oldest"}
    [(posting, _)] = await rows(account.user_id)
    assert posting.board_id == boards["oldest"].id and posting.search_id == uuid.UUID(search_id)
    promoted = await follow_row(account.user_id, boards["oldest"].id)
    assert promoted.origin == "directory_match" and promoted.muted_at is None
    assert await follow_row(account.user_id, boards["never"].id) is None
    # The board is still a directory board: an import never changes an origin, nor does a follow.
    assert (await board_row("greenhouse", toks["oldest"])).origin == "directory"

    # The next pass sweeps the next two; the swept and the recent wait a day.
    tally = await run(vendor, now + timedelta(minutes=10))
    assert swept(tally) == {"directory_polled": 2}
    assert fetched() == {"never", "oldest", "older", "old"}
    tally = await run(vendor, now + timedelta(minutes=20))
    assert swept(tally) == {}
    assert "recent" not in fetched() and "followed" not in fetched()
    assert len(vendor.hits(f"/v1/boards/{toks['never']}/jobs")) == 1


@pytest.mark.asyncio
async def test_directory_sweep_off(async_client, monkeypatch):
    """R32: at 0 an hour (the default), no directory board is leased."""
    await sweeping(monkeypatch, per_hour=0)
    assert discovery.directory_budget() == 0
    await staff_with_search(async_client, "disc-sweep-off", boards=[], scope="all")
    now = utcnow()
    tok = token()
    await directory_board(tok, now)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9501)])
    assert swept(await run(vendor, now)) == {} and vendor.requests == []
    assert (await board_row("greenhouse", tok)).lease_until is None


@pytest.mark.asyncio
async def test_directory_sweep_needs_a_search_of_scope_all(async_client, monkeypatch):
    """R32: `known` and `listed` searches never sweep the directory."""
    await sweeping(monkeypatch)
    await staff_with_search(async_client, "disc-sweep-known", boards=[])
    await staff_with_search(async_client, "disc-sweep-listed", boards=[{"ats": "lever", "token": token()}],
                            fresh=False)
    now = utcnow()
    tok = token()
    await directory_board(tok, now)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9511)])
    assert swept(await run(vendor, now)) == {} and vendor.hits(f"/v1/boards/{tok}/jobs") == []


@pytest.mark.asyncio
async def test_a_swept_board_its_owner_muted_waits_a_day(async_client, monkeypatch):
    """R32: a muted follow keeps the owner out of the sweep's poll; with nobody
    else interested the board is idle until the next day's sweep, so it cannot
    take a share of every pass."""
    await sweeping(monkeypatch)
    account, _ = await staff_with_search(async_client, "disc-sweep-muted", boards=[], scope="all")
    now = utcnow()
    tok = token()
    board = await directory_board(tok, now)
    await follow_board(account.user_id, f"https://boards.greenhouse.io/{tok}", muted=True)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9521)])
    assert swept(await run(vendor, now)) == {"directory_idle": 1}
    assert vendor.requests == [] and await rows(account.user_id) == []
    row = await board_row("greenhouse", tok)
    assert row.lease_until is None and row.last_polled_at is None
    assert abs((discovery.as_utc(row.next_poll_at) - now) - discovery.DIRECTORY_RECHECK) < timedelta(seconds=1)
    assert swept(await run(vendor, now + timedelta(hours=2))) == {}
    # The muted follow is left as it was.
    assert (await follow_row(account.user_id, board.id)).muted_at is not None


@pytest.mark.asyncio
async def test_a_mute_wins_over_a_search_that_lists_a_swept_board(async_client, monkeypatch):
    """R32 with R24: a board whose only follow is muted leaves `lease_due` and
    may be swept, but not for its muted owner - not even for their search that
    lists it. Another owner's `scope='all'` search is still polled for."""
    await sweeping(monkeypatch)
    await quiet_boards()
    now = utcnow()
    tok = token()
    board = await directory_board(tok, now)
    owner, _ = await staff_with_search(
        async_client, "disc-sweep-listed", boards=[{"ats": "greenhouse", "token": tok}], fresh=False
    )
    await follow_board(owner.user_id, f"https://boards.greenhouse.io/{tok}", muted=True)
    other, _ = await staff_with_search(async_client, "disc-sweep-listed-all", boards=[], scope="all", fresh=False)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9541)])
    assert swept(await run(vendor, now)) == {"directory_polled": 1}
    assert await rows(owner.user_id) == []
    [(posting, _)] = await rows(other.user_id)
    assert posting.board_id == board.id
    assert (await follow_row(owner.user_id, board.id)).muted_at is not None


@pytest.mark.asyncio
async def test_promotion_stops_at_the_follow_cap(async_client, monkeypatch):
    """R29, R32: a sweep never takes a user past `BOARDS_PER_USER` follows;
    the application it found still stands."""
    from server.services.hunter import board_registry

    await sweeping(monkeypatch)
    account, _ = await staff_with_search(async_client, "disc-sweep-cap", boards=[], scope="all")
    await follow_board(account.user_id, f"https://boards.greenhouse.io/{token()}")
    await quiet_boards()
    monkeypatch.setattr(board_registry, "BOARDS_PER_USER", 1)
    now = utcnow()
    tok = token()
    board = await directory_board(tok, now)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{tok}/jobs"] = gh([gh_job(9551)])
    assert swept(await run(vendor, now)) == {"directory_polled": 1}
    [(posting, _)] = await rows(account.user_id)
    assert posting.board_id == board.id
    assert await follow_row(account.user_id, board.id) is None


@pytest.mark.asyncio
async def test_a_swept_board_whose_poll_raises_waits_a_day(async_client, monkeypatch):
    """R32: a swept board whose poll raises is put back a day, as an idle one
    is, so a never-polled board that keeps raising cannot head every pass."""
    await sweeping(monkeypatch)
    await staff_with_search(async_client, "disc-sweep-raises", boards=[], scope="all")
    now = utcnow()
    tok = token()
    await directory_board(tok, now)

    async def broken(*_args, **_kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(discovery, "_poll_list", broken)
    vendor = Vendor()
    assert swept(await run(vendor, now)) == {"directory_error": 1}
    row = await board_row("greenhouse", tok)
    assert row.lease_until is None
    assert abs((discovery.as_utc(row.next_poll_at) - now) - discovery.DIRECTORY_RECHECK) < timedelta(seconds=1)
    assert swept(await run(vendor, now + discovery.LEASE + timedelta(minutes=1))) == {}


@pytest.mark.asyncio
async def test_lease_directory_skips_workday_while_it_is_off(async_client, monkeypatch):
    """R32: a directory Workday site waits while Workday discovery is off, as a
    followed one does (R28); a disabled or leased directory board is never swept."""
    from server.services.hunter import board_registry

    monkeypatch.setattr(settings, "HUNTER_WORKDAY_DISCOVERY_ENABLED", False)
    await quiet_boards()
    now = utcnow()
    tenant, disabled, leased = token(), token(), token()
    async with db_session() as db:
        site = await board_registry.ensure_board(
            db, "workday", "global", tenant, "directory", now=now, site="external", host=wd_host(tenant)
        )
        off = await board_registry.ensure_board(db, "greenhouse", "global", disabled, "directory", now=now)
        off.disabled_at = now
        busy = await board_registry.ensure_board(db, "greenhouse", "global", leased, "directory", now=now)
        busy.lease_until = now + discovery.LEASE
        await db.commit()
        assert await discovery.lease_directory(db, now, 100) == []
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_DISCOVERY_ENABLED", True)
    async with db_session() as db:
        assert await discovery.lease_directory(db, now, 100) == [site.id]
        assert await discovery.lease_directory(db, now, 0) == []


def test_directory_sweep_rate_is_clamped():
    """`HUNTER_DIRECTORY_SWEEP_PER_HOUR` is held to 0..600 whatever the environment says."""
    import os
    import subprocess
    import sys
    from pathlib import Path

    script = "from server.config import settings\nprint(settings.HUNTER_DIRECTORY_SWEEP_PER_HOUR)\n"
    seen = []
    for value in ("9999", "-5", "0", "24"):
        env = {**os.environ, "HUNTER_DIRECTORY_SWEEP_PER_HOUR": value}
        result = subprocess.run([sys.executable, "-c", script], cwd=Path(__file__).resolve().parents[3], env=env,
                                capture_output=True, text=True, timeout=120)
        assert result.returncode == 0, result.stderr[-2000:]
        seen.append(result.stdout.split()[-1])
    assert seen == ["600", "0", "0", "24"]
