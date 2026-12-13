"""The employer match (spec 2026-10-28, R1, R7-R13, R15): LinkedIn and Indeed
jobs found again on the employer's own board.

Driven through the shared MockTransport and a stub resolver, so nothing here
touches the network. The test database lives for the whole session, so the
`matching` fixture first parks every posting another test left (state
`ambiguous` is never selected again) and empties the resolver's cache.
"""

import html
import json
import uuid
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from server.config import settings
from server.models.hunter import (
    HunterApplication, HunterApplicationEvent, HunterBoard, HunterCompanyLookup, HunterPosting, HunterProfile,
    HunterUserBoard,
)
from server.models.user import User
from server.services.hunter import board_registry, discovery, employer_match, fetch, links, postings
from server.services.hunter.common import utcnow
from server.services.hunter.executors import FORM_BOT, executor_for
from tests.backend.hunter_helpers import (
    Vendor, db_session, make_account, make_linkedin_application, public_resolver,
)

JD = (
    "We are hiring a Senior Software Engineer to build payment services in Python and PostgreSQL. "
    "You will own Kafka pipelines, write design documents and mentor engineers across the team."
)
UUIDS = [str(uuid.UUID(int=n + 77)) for n in range(5)]


@pytest_asyncio.fixture
async def matching(setup_db, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_EMPLOYER_MATCH_ENABLED", True)
    async with db_session() as db:
        await db.execute(update(HunterPosting).values(employer_match_state="ambiguous"))
        await db.execute(delete(HunterCompanyLookup))
        await db.commit()
    yield


def company() -> str:
    return f"Zentrix{uuid.uuid4().hex[:8]}"


async def run(vendor, now=None):
    return await employer_match.run(db_session, now or utcnow(), transport=vendor.transport, resolver=public_resolver)


def gh_listed(job_id, title="Senior Software Engineer", location="Austin, TX"):
    return {"id": job_id, "title": title, "location": {"name": location},
            "absolute_url": f"https://careers.example/jobs?gh_jid={job_id}", "updated_at": "2026-10-01T00:00:00Z"}


def gh_job(job_id, token, name, title="Senior Software Engineer", location="Austin, TX"):
    return {
        **gh_listed(job_id, title, location), "company_name": name,
        "content": html.escape(f"<p>{name}: {JD}</p>"),
        "questions": [{"label": "First Name", "required": True, "fields": [{"type": "input_text"}]}],
    }


def greenhouse(vendor, token, name, listed, jobs=None):
    """A Greenhouse board named `name`, listing `listed`, serving `jobs` (or one per listed job)."""
    vendor.routes[f"/v1/boards/{token}"] = lambda _r: httpx.Response(200, json={"name": name})
    vendor.routes[f"/v1/boards/{token}/jobs"] = lambda _r: httpx.Response(200, json={"jobs": listed, "meta": {}})
    for job in jobs if jobs is not None else [gh_job(item["id"], token, name, item["title"], item["location"]["name"])
                                               for item in listed]:
        vendor.routes[f"/v1/boards/{token}/jobs/{job['id']}"] = lambda _r, job=job: httpx.Response(200, json=job)


async def posting_by_key(user_id, key):
    async with db_session() as db:
        return await db.scalar(select(HunterPosting).where(HunterPosting.user_id == user_id,
                                                           HunterPosting.canonical_key == key))


async def get(model, row_id):
    async with db_session() as db:
        return await db.get(model, row_id)


async def user_boards(user_id):
    async with db_session() as db:
        return (
            await db.execute(
                select(HunterUserBoard, HunterBoard)
                .join(HunterBoard, HunterBoard.id == HunterUserBoard.board_id)
                .where(HunterUserBoard.user_id == user_id)
            )
        ).all()


async def applications_of(user_id):
    async with db_session() as db:
        return (await db.execute(select(HunterApplication).where(HunterApplication.user_id == user_id))).scalars().all()


@pytest.fixture
def no_network(monkeypatch):
    async def refuse(url, **kwargs):
        raise postings.FetchRefused("test")

    monkeypatch.setattr(postings, "guarded_get", refuse)


# --- R1: harvesting ------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_harvest_from_a_paste_and_a_repeat_adds_nothing(async_client, no_network):
    account = await make_account(async_client, "em-harvest-paste")
    token = f"tok{uuid.uuid4().hex[:8]}"
    for job in (4012001, 4012002, 4012001):
        response = await async_client.post(
            "/api/hunter/links", json={"url": f"https://boards.greenhouse.io/{token}/jobs/{job}", "via": "paste"},
            headers=account.headers,
        )
        assert response.status_code in (200, 201), response.text
    [(row, board)] = await user_boards(account.user_id)
    assert row.origin == "harvested" and (board.ats, board.region, board.board_token) == ("greenhouse", "global", token)
    assert board.origin == "harvested"
    async with db_session() as db:
        assert await db.scalar(select(func.count()).select_from(HunterBoard)
                               .where(HunterBoard.board_token == token)) == 1


@pytest.mark.asyncio
async def test_harvest_from_a_shared_apply_link(async_client, no_network):
    account = await make_account(async_client, "em-harvest-href")
    token = f"tok{uuid.uuid4().hex[:8]}"
    response = await async_client.post(
        "/api/hunter/links",
        json={"url": "https://www.linkedin.com/jobs/view/3912345001", "via": "bookmarklet",
              "apply_href": f"https://jobs.lever.co/{token}/{UUIDS[0]}"},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    [(row, board)] = await user_boards(account.user_id)
    assert (board.ats, board.board_token, row.origin) == ("lever", token, "harvested")


@pytest.mark.asyncio
async def test_harvest_from_an_alert(async_client, no_network):
    account = await make_account(async_client, "em-harvest-alert")
    token = f"Org{uuid.uuid4().hex[:8]}"
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        await postings.ingest_alert_link(db, user, f"https://jobs.ashbyhq.com/{token}/{UUIDS[1]}", source_message_id=None)
    [(row, board)] = await user_boards(account.user_id)
    # Ashby keeps the organisation's own spelling.
    assert (board.ats, board.board_token, row.origin) == ("ashby", token, "harvested")


@pytest.mark.asyncio
async def test_harvest_from_a_board_poll(async_client):
    async with db_session() as db:
        await db.execute(update(HunterBoard).values(disabled_at=utcnow()))
        await db.commit()
    account = await make_account(async_client, "em-harvest-poll")
    token = f"tok{uuid.uuid4().hex[:8]}"
    response = await async_client.post(
        "/api/hunter/searches",
        json={"name": f"s-{uuid.uuid4().hex[:6]}", "poll_interval_minutes": 60,
              "criteria": {"boards": [{"ats": "greenhouse", "token": token}]}},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{token}/jobs"] = lambda _r: httpx.Response(
        200, json={"jobs": [{**gh_listed(9001), "content": html.escape(f"<p>{JD}</p>")}]}
    )
    await discovery.run_pass(db_session, now=utcnow(), transport=vendor.transport, resolver=public_resolver)
    [(row, board)] = await user_boards(account.user_id)
    assert (board.board_token, row.origin, board.origin) == (token, "search", "search")


@pytest.mark.asyncio
@pytest.mark.parametrize("url", [
    "https://job-boards.eu.greenhouse.io/acme/jobs/4012345",
    # A Workday-looking host that is not Workday's (R26).
    "https://nvidia.wd5.myworkdayjobs.com.evil.example/External/job/US-CA/Engineer_JR1987654",
    "https://boards.greenhouse.io.evil.com/acme/jobs/4012345",
    "https://www.linkedin.com/jobs/view/3912345678",
])
async def test_harvest_skips_eu_greenhouse_lookalikes_and_others(async_client, url):
    account = await make_account(async_client, "em-harvest-skip")
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        assert await board_registry.harvest(db, user, links.classify(url)) is None
        await db.commit()
    assert await user_boards(account.user_id) == []


# --- R7: titles and places ----------------------------------------------------------------------


@pytest.mark.parametrize("a, b, same", [
    ("Sr. Software Engineer (Remote)", "Senior Software Engineer", True),
    ("Senior Software Engineer - Austin, TX", "Senior Software Engineer", True),
    ("Senior Software Engineer - Remote", "senior software engineer", True),
    ("Senior Software Engineer – US", "Senior Software Engineer", True),
    ("Jr Data Eng", "Junior Data Engineer", True),
    ("Engineering Mgr, Payments", "Engineering Manager Payments", True),
    ("Backend Engineer R-12345", "Backend Engineer", True),
    ("Backend Engineer (Req 5521)", "Backend Engineer", True),
    ("Backend Engineer req 5521 #42", "Backend Engineer", True),
    ("Senior Software Engineer - Platform", "Senior Software Engineer", False),
    ("Staff Software Engineer", "Senior Software Engineer", False),
    ("Software Engineer II", "Software Engineer", False),
])
def test_title_key(a, b, same):
    assert (employer_match.title_key(a) == employer_match.title_key(b)) is same


@pytest.mark.parametrize("a, b, ok", [
    ([], ["Berlin, Germany"], True),
    (["Remote - US"], ["Berlin, Germany"], True),
    (["Austin, TX"], ["Austin, Texas, United States"], True),
    (["New York, NY"], ["New York City"], True),
    (["Austin, TX"], ["Berlin, Germany"], False),
    (["United States"], ["United Kingdom"], False),
    (["New York, NY"], ["New Jersey"], False),
    (["San Francisco, CA"], ["San Jose, CA"], True),  # one state
    (["USA"], ["Chicago, IL, United States"], True),
])
def test_locations_compatible(a, b, ok):
    assert employer_match.locations_compatible(a, b) is ok


# --- R8: selection ------------------------------------------------------------------------------


async def selected(user_id, now, limit=200):
    async with db_session() as db:
        return [c.posting_id for c in await employer_match.select_candidates(db, now, limit=limit) if c.user_id == user_id]


@pytest.mark.asyncio
async def test_selection_takes_movable_and_late_jobs_oldest_first(async_client, matching):
    account = await make_account(async_client, "em-select")
    now = utcnow()
    ttl = timedelta(days=settings.HUNTER_COMPANY_LOOKUP_TTL_DAYS)

    async def make(hours, **kwargs):
        posting_id, _ = await make_linkedin_application(account.user_id, created_at=now - timedelta(hours=hours), **kwargs)
        return posting_id

    wanted = [
        await make(10),
        await make(9, target="indeed", status="needs_input", block_reason="jd_text_required"),
        await make(8, status="ready_for_review"),
        await make(7, posting_values={"employer_match_state": "no_match", "employer_checks": 1,
                                      "employer_checked_at": now - timedelta(hours=25)}),
        await make(6, posting_values={"employer_match_state": "no_board", "employer_checks": 1,
                                      "employer_checked_at": now - ttl - timedelta(days=1)}),
    ]
    await make(5, status="ready_for_review", approved_at=now)
    await make(5, status="ready_for_review", first_click_at=now)
    await make(5, status="skipped")
    await make(5, status="tailoring")
    await make(5, target="greenhouse")
    await make(5, posting_values={"employer_match_state": "no_match", "employer_checks": 1,
                                  "employer_checked_at": now - timedelta(hours=1)})
    await make(5, posting_values={"employer_match_state": "no_match", "employer_checks": 3,
                                  "employer_checked_at": now - timedelta(hours=25)})
    await make(5, posting_values={"employer_match_state": "no_board", "employer_checks": 1,
                                  "employer_checked_at": now - timedelta(days=2)})
    await make(5, posting_values={"employer_match_state": "matched"})
    assert await selected(account.user_id, now) == wanted


@pytest.mark.asyncio
async def test_selection_is_capped_per_pass(async_client, matching, monkeypatch):
    account = await make_account(async_client, "em-select-cap")
    now = utcnow()
    first, _ = await make_linkedin_application(account.user_id, created_at=now - timedelta(hours=2))
    await make_linkedin_application(account.user_id, created_at=now - timedelta(hours=1))
    monkeypatch.setattr(settings, "HUNTER_EMPLOYER_MATCH_PER_PASS", 1)
    async with db_session() as db:
        assert [c.posting_id for c in await employer_match.select_candidates(db, now)] == [first]


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["paused", "suspended", "checking_off", "not_staff", "inactive"])
async def test_selection_skips_an_owner_who_is_paused_or_not_staff(async_client, matching, state):
    account = await make_account(async_client, "em-select-owner")
    await make_linkedin_application(account.user_id)
    async with db_session() as db:
        if state in ("paused", "suspended", "checking_off"):
            values = {"paused": {"paused_at": utcnow()}, "suspended": {"admin_suspended_at": utcnow()},
                      "checking_off": {"job_checking_enabled": False}}[state]
            db.add(HunterProfile(user_id=account.user_id, contact_email=account.email, regions=[],
                                 skills_inventory=[], links=[], **values))
        elif state == "not_staff":
            await db.execute(update(User).where(User.id == account.user_id).values(superuser_granted_at=None, perm_hunter=False))
        else:
            await db.execute(update(User).where(User.id == account.user_id).values(is_active=False))
        await db.commit()
    assert await selected(account.user_id, utcnow()) == []


@pytest.mark.asyncio
async def test_off_makes_no_request(async_client, matching, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_EMPLOYER_MATCH_ENABLED", False)

    async def unread(*args, **kwargs):
        raise AssertionError("no posting is read for matching while the switch is off")

    monkeypatch.setattr(employer_match, "select_candidates", unread)
    account = await make_account(async_client, "em-off")
    await make_linkedin_application(account.user_id, company=company())
    vendor = Vendor()
    assert await run(vendor) == {}
    assert vendor.requests == []


# --- R9-R11: finding the twin and moving onto it -----------------------------------------------


@pytest.mark.asyncio
async def test_unique_match(async_client, matching):
    account = await make_account(async_client, "em-unique")
    name = company()
    token = name.lower()
    vendor = Vendor()
    greenhouse(vendor, token, name, [gh_listed(501), gh_listed(502, title="Office Manager")])
    p1_id, a1_id = await make_linkedin_application(
        account.user_id, title="Sr. Software Engineer (Remote)", company=name,
        locations=["Austin, Texas, United States"],
    )
    assert await run(vendor) == {"matched": 1}

    # One listing, without content; the twin's job with its questions.
    [listing] = vendor.hits(f"/v1/boards/{token}/jobs")
    assert "content" not in listing.url.params
    [job] = vendor.hits(f"/v1/boards/{token}/jobs/501")
    assert job.url.params["questions"] == "true"
    assert vendor.hits(f"/v1/boards/{token}/jobs/502") == []
    assert all(fetch.host_allowed(str(request.url)) for request in vendor.requests)

    p1 = await get(HunterPosting, p1_id)
    p2 = await posting_by_key(account.user_id, f"greenhouse:{token}:501")
    assert p2 is not None
    assert (p2.target, p2.external_id, p2.company, p2.source, p2.source_kind) == (
        "greenhouse", "501", name, p1.source, "employer_match",
    )
    assert p2.search_id == p1.search_id and p2.source_message_id == p1.source_message_id
    assert p2.apply_url == f"https://boards.greenhouse.io/embed/job_app?for={token}&token=501"
    assert p2.jd_text and JD[:40] in p2.jd_text and p2.jd_source == "ats_api"
    assert p2.form_schema and p2.form_schema[0]["label"] == "First Name" and p2.form_schema_sha256
    board = await get(HunterBoard, p2.board_id)
    assert (board.ats, board.board_token, board.origin) == ("greenhouse", token, "resolved")
    assert [(row.origin, b.id) for row, b in await user_boards(account.user_id)] == [("resolved", board.id)]

    assert (p1.duplicate_of_id, p1.employer_match_state, p1.employer_checks) == (p2.id, "matched", 1)
    assert p1.employer_checked_at is not None
    a1 = await get(HunterApplication, a1_id)
    assert (a1.posting_id, a1.target, a1.apply_url, a1.company_key) == (p2.id, "greenhouse", p2.apply_url, p2.company_key)
    assert a1.status == "queued" and a1.version == 3
    assert executor_for(a1.target, a1.apply_url) == FORM_BOT
    async with db_session() as db:
        events = (await db.execute(select(HunterApplicationEvent).where(HunterApplicationEvent.application_id == a1_id)
                                   .order_by(HunterApplicationEvent.id))).scalars().all()
    matched = [e for e in events if e.event_type == "employer_matched"]
    assert [e.details for e in matched] == [
        {"from_target": "linkedin", "to_target": "greenhouse", "board": token, "match": "title"},
    ]
    assert matched[0].actor == "system"
    assert [(e.from_status, e.to_status, e.actor) for e in events if e.event_type == "transition"] == [
        ("discovered", "queued", "system"),
    ]
    assert (await get(HunterCompanyLookup, token)).status == "found"

    # Done: the next pass leaves it alone.
    assert await run(vendor, utcnow() + timedelta(days=2)) == {}


@pytest.mark.asyncio
async def test_a_known_board_is_listed_before_the_resolver_is_asked(async_client, matching):
    account = await make_account(async_client, "em-known")
    name = company()
    token = name.lower()
    vendor = Vendor()
    greenhouse(vendor, token, name, [gh_listed(511)])
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        await board_registry.harvest(db, user, links.classify(f"https://boards.greenhouse.io/{token}"))
        await db.commit()
    _, a1_id = await make_linkedin_application(account.user_id, company=name)
    # Once per pass: two LinkedIn jobs on one board read the listing once.
    await make_linkedin_application(account.user_id, company=name, title="Office Manager")
    tally = await run(vendor)
    assert tally == {"matched": 1, "no_match": 1}
    assert vendor.hits(f"/v1/boards/{token}") == []  # no resolver probe
    assert len(vendor.hits(f"/v1/boards/{token}/jobs")) == 1
    assert (await get(HunterApplication, a1_id)).target == "greenhouse"


@pytest.mark.asyncio
async def test_ambiguous(async_client, matching):
    account = await make_account(async_client, "em-ambiguous")
    name = company()
    vendor = Vendor()
    greenhouse(vendor, name.lower(), name, [gh_listed(521), gh_listed(522, location="Remote - US")])
    p1_id, a1_id = await make_linkedin_application(account.user_id, company=name)
    assert await run(vendor) == {"ambiguous": 1}
    p1 = await get(HunterPosting, p1_id)
    assert (p1.employer_match_state, p1.duplicate_of_id, p1.employer_checks) == ("ambiguous", None, 1)
    assert (await get(HunterApplication, a1_id)).target == "linkedin"
    assert vendor.hits(f"/v1/boards/{name.lower()}/jobs/521") == []


@pytest.mark.asyncio
async def test_location_mismatch(async_client, matching):
    account = await make_account(async_client, "em-location")
    name = company()
    vendor = Vendor()
    greenhouse(vendor, name.lower(), name, [gh_listed(531, location="Berlin, Germany")])
    p1_id, _ = await make_linkedin_application(account.user_id, company=name, locations=["Austin, TX"])
    now = utcnow()
    assert await run(vendor, now) == {"no_match": 1}
    assert (await get(HunterPosting, p1_id)).employer_match_state == "no_match"
    # Looked for again a day later, at most three times in all.
    assert await run(vendor, now + timedelta(hours=1)) == {}
    assert await run(vendor, now + timedelta(hours=25)) == {"no_match": 1}
    assert await run(vendor, now + timedelta(hours=50)) == {"no_match": 1}
    assert await run(vendor, now + timedelta(hours=75)) == {}
    assert (await get(HunterPosting, p1_id)).employer_checks == 3


def lever_job(job_id, description):
    return {"id": job_id, "text": "Senior Software Engineer", "hostedUrl": f"https://jobs.lever.co/x/{job_id}",
            "descriptionPlain": description, "categories": {"location": "Austin, TX", "commitment": "Full-time"}}


@pytest.mark.asyncio
@pytest.mark.parametrize("names_it, outcome", [(True, "matched"), (False, "no_match")])
async def test_lever_guess_needs_company_in_description(async_client, matching, names_it, outcome):
    account = await make_account(async_client, "em-lever")
    name = company()
    token = name.lower()
    description = (f"At {name}, we " if names_it else "We ") + JD
    vendor = Vendor()
    # No Greenhouse board; a Lever board answers to the slug, which anyone could own.
    vendor.routes[f"/v0/postings/{token}"] = lambda _r: httpx.Response(200, json=[lever_job(UUIDS[2], description)])
    vendor.routes[f"/v0/postings/{token}/{UUIDS[2]}"] = lambda _r: httpx.Response(200, json=lever_job(UUIDS[2], description))
    p1_id, a1_id = await make_linkedin_application(account.user_id, company=name)
    assert await run(vendor) == {outcome: 1}
    assert (await get(HunterCompanyLookup, token)).boards == [
        {"ats": "lever", "region": "global", "token": token, "confidence": "candidate"},
    ]
    a1 = await get(HunterApplication, a1_id)
    if names_it:
        assert (a1.target, a1.apply_url) == ("lever", f"https://jobs.lever.co/{token}/{UUIDS[2]}")
        assert executor_for(a1.target, a1.apply_url) == FORM_BOT
    else:
        assert a1.target == "linkedin" and (await get(HunterPosting, p1_id)).employer_match_state == "no_match"
        assert await posting_by_key(account.user_id, f"lever:{token}:{UUIDS[2]}") is None


@pytest.mark.asyncio
async def test_direct_twin_from_apply_href(async_client, matching):
    account = await make_account(async_client, "em-direct")
    token = f"tok{uuid.uuid4().hex[:8]}"
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{token}/jobs/541"] = lambda _r: httpx.Response(
        200, json=gh_job(541, token, "Acme", title="Platform Engineer")
    )
    # A title no listing would match: a direct twin needs none. The twin's
    # Greenhouse company name keys to P1's company, which is what trusts it.
    p1_id, a1_id = await make_linkedin_application(
        account.user_id, title="Something Else Entirely", company="Acme",
        apply_url=f"https://boards.greenhouse.io/{token}/jobs/541",
    )
    assert await run(vendor) == {"matched": 1}
    assert [r.url.path for r in vendor.requests] == [f"/v1/boards/{token}/jobs/541"]
    p2 = await posting_by_key(account.user_id, f"greenhouse:{token}:541")
    a1 = await get(HunterApplication, a1_id)
    assert a1.posting_id == p2.id and a1.status == "queued" and p2.title == "Platform Engineer"
    [(row, board)] = await user_boards(account.user_id)
    assert board.id == p2.board_id and row.origin == "harvested"
    async with db_session() as db:
        event = await db.scalar(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == a1_id, HunterApplicationEvent.event_type == "employer_matched"))
    assert event.details["match"] == "direct"


@pytest.mark.asyncio
@pytest.mark.parametrize("case, outcome", [
    ("other-company", "no_board"), ("followed-board", "matched"), ("named-in-description", "matched"),
])
async def test_a_direct_twin_needs_evidence_beyond_the_posters_link(async_client, matching, case, outcome):
    """R9: the LinkedIn poster writes the offsite link, so a twin at another
    company is not moved onto unless the board was followed before P1 or the
    twin's job names P1's company; otherwise P1 is looked for as any other."""
    account = await make_account(async_client, f"em-direct-{case}")
    name = company()
    token = f"tok{uuid.uuid4().hex[:8]}"
    job = gh_job(542, token, "Other Corp", title="Platform Engineer")
    if case == "named-in-description":
        job["content"] = html.escape(f"<p>Join {name}. {JD}</p>")
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{token}/jobs/542"] = lambda _r: httpx.Response(200, json=job)
    if case == "followed-board":
        async with db_session() as db:
            user = await db.get(User, account.user_id)
            await board_registry.harvest(db, user, links.classify(f"https://boards.greenhouse.io/{token}"),
                                         origin="search")
            await db.commit()
    p1_id, a1_id = await make_linkedin_application(
        account.user_id, title="Something Else Entirely", company=name,
        apply_url=f"https://boards.greenhouse.io/{token}/jobs/542",
        created_at=utcnow() + timedelta(seconds=1),
    )
    assert await run(vendor) == {outcome: 1}
    a1 = await get(HunterApplication, a1_id)
    p2 = await posting_by_key(account.user_id, f"greenhouse:{token}:542")
    if outcome == "matched":
        assert a1.posting_id == p2.id and a1.target == "greenhouse"
    else:
        assert (a1.posting_id, a1.target, p2) == (p1_id, "linkedin", None)
        assert (await get(HunterPosting, p1_id)).duplicate_of_id is None
        # It went on to the resolver, as a P1 without an apply link would.
        assert any(r.url.path == f"/v1/boards/{name.lower()}" for r in vendor.requests)


@pytest.mark.parametrize("apply_url, board", [
    ("https://boards.greenhouse.io/embed/job_app?for=acme&token=541", "acme"),
    ("https://boards.greenhouse.io/embed/job_app?for=acme&for=other&token=541", None),
    ("https://boards.greenhouse.io/embed/job_app?for=acme&token=541&token=542", None),
    ("https://boards.greenhouse.io/embed/job_app?for=acme%26token%3D9&token=541", None),
    ("https://boards.greenhouse.io/embed/job_app?for=acme.evil&token=541", None),
], ids=["plain", "repeated-for", "repeated-token", "encoded-param", "odd-token"])
def test_a_direct_twin_refuses_an_odd_board_token(apply_url, board):
    candidate = employer_match.Candidate(uuid.uuid4(), uuid.uuid4(), "Acme", "acme", "Engineer", [], apply_url)
    twin = employer_match.direct_twin(candidate)
    assert (twin.link.board if twin else None) == board


@pytest.mark.asyncio
@pytest.mark.parametrize("names_it, outcome", [(True, "matched"), (False, "no_match")])
async def test_a_followed_lever_board_still_needs_the_company_named(async_client, matching, names_it, outcome):
    """R9: a followed Lever board's company key is read off its token, so it
    is a candidate board, not a confirmed one: its job must name P1's company."""
    account = await make_account(async_client, "em-lever-known")
    name = company()
    token = name.lower()
    description = (f"At {name}, we " if names_it else "We ") + JD
    vendor = Vendor()
    vendor.routes[f"/v0/postings/{token}"] = lambda _r: httpx.Response(200, json=[lever_job(UUIDS[3], description)])
    vendor.routes[f"/v0/postings/{token}/{UUIDS[3]}"] = lambda _r: httpx.Response(200, json=lever_job(UUIDS[3], description))
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        await board_registry.harvest(db, user, links.classify(f"https://jobs.lever.co/{token}"), origin="search")
        await db.commit()
    p1_id, a1_id = await make_linkedin_application(account.user_id, company=name)
    assert await run(vendor) == {outcome: 1}
    assert not any(r.url.path.startswith("/v1/boards/") for r in vendor.requests)  # the known board, no resolver
    a1 = await get(HunterApplication, a1_id)
    assert a1.target == ("lever" if names_it else "linkedin")


@pytest.mark.asyncio
async def test_boards_listed_per_posting_are_capped(async_client, matching):
    account = await make_account(async_client, "em-board-cap")
    name = company()
    key = links.company_key(name)
    vendor = Vendor()
    tokens = [f"{name.lower()}{n}" for n in range(8)]
    async with db_session() as db:
        for token in tokens:
            vendor.routes[f"/v1/boards/{token}/jobs"] = lambda _r: httpx.Response(200, json={"jobs": [], "meta": {}})
            board = await board_registry.ensure_board(db, "greenhouse", "global", token, origin="search")
            board.company_name, board.company_key = name, key
            await board_registry.follow(db, account.user_id, board.id, "search")
        await db.commit()
    await make_linkedin_application(account.user_id, company=name)
    assert await run(vendor) == {"no_match": 1}
    listed = [r.url.path for r in vendor.requests if r.url.path.endswith("/jobs")]
    assert len(listed) == 6


@pytest.mark.asyncio
async def test_no_board(async_client, matching):
    account = await make_account(async_client, "em-no-board")
    vendor = Vendor()  # every probe answers 404
    p1_id, _ = await make_linkedin_application(account.user_id, company=company())
    nameless_id, _ = await make_linkedin_application(account.user_id, company=None)
    assert await run(vendor) == {"no_board": 2}
    # Only the named company was probed: three vendors, one slug.
    assert len(vendor.requests) == 3
    for posting_id in (p1_id, nameless_id):
        assert (await get(HunterPosting, posting_id)).employer_match_state == "no_board"


@pytest.mark.asyncio
async def test_version_race_moves_nothing(async_client, matching, monkeypatch):
    account = await make_account(async_client, "em-race")
    name = company()
    vendor = Vendor()
    greenhouse(vendor, name.lower(), name, [gh_listed(551)])
    p1_id, a1_id = await make_linkedin_application(account.user_id, company=name)
    original = employer_match._read_pair

    async def racing(db, candidate):
        pair = await original(db, candidate)
        # The user moved the job between the read and the compare-and-set.
        await db.execute(update(HunterApplication).where(HunterApplication.id == a1_id)
                         .values(version=HunterApplication.version + 1).execution_options(synchronize_session=False))
        return pair

    monkeypatch.setattr(employer_match, "_read_pair", racing)
    assert await run(vendor) == {"raced": 1}
    assert await posting_by_key(account.user_id, f"greenhouse:{name.lower()}:551") is None
    p1, a1 = await get(HunterPosting, p1_id), await get(HunterApplication, a1_id)
    assert (p1.duplicate_of_id, p1.employer_match_state) == (None, "unchecked")
    assert (a1.posting_id, a1.target, a1.status) == (p1_id, "linkedin", "discovered")


@pytest.mark.asyncio
async def test_late_is_recorded_not_moved(async_client, matching):
    account = await make_account(async_client, "em-late")
    name = company()
    token = name.lower()
    vendor = Vendor()
    greenhouse(vendor, token, name, [gh_listed(561)])
    p1_id, a1_id = await make_linkedin_application(account.user_id, company=name, status="ready_for_review")
    assert await run(vendor) == {"late": 1}
    p1 = await get(HunterPosting, p1_id)
    assert p1.employer_match_state == "late" and p1.duplicate_of_id is None
    assert p1.employer_twin == {
        "canonical_key": f"greenhouse:{token}:561", "ats": "greenhouse", "region": "global", "board": token,
        "external_id": "561", "apply_url": f"https://boards.greenhouse.io/embed/job_app?for={token}&token=561",
    }
    a1 = await get(HunterApplication, a1_id)
    assert (a1.posting_id, a1.status, a1.target) == (p1_id, "ready_for_review", "linkedin")
    assert await posting_by_key(account.user_id, f"greenhouse:{token}:561") is None


# --- R12, R13: an existing twin, and aliases ----------------------------------------------------


async def make_twin(user_id, token, job_id, status="discovered"):
    """The employer's posting, already on the user's board, and its application."""
    posting_id, application_id = uuid.uuid4(), uuid.uuid4()
    now = utcnow()
    async with db_session() as db:
        db.add(HunterPosting(
            id=posting_id, user_id=user_id, canonical_key=f"greenhouse:{token}:{job_id}", source="board",
            source_kind="board_poll", target="greenhouse", external_id=str(job_id), locations=[], created_at=now,
            title="Senior Software Engineer", company="Acme", company_key="acme", first_seen_at=now,
        ))
        await db.flush()
        db.add(HunterApplication(id=application_id, user_id=user_id, posting_id=posting_id, status=status,
                                 status_changed_at=now, target="greenhouse", version=1))
        await db.commit()
    return posting_id, application_id


@pytest.mark.asyncio
@pytest.mark.parametrize("a1_status, a1_after", [
    ("discovered", "skipped"),
    ("needs_input", "skipped"),
    # Not in `states.TRANSITIONS`; the match names it (`EMPLOYER_DUPLICATE_TRANSITIONS`).
    ("queued", "skipped"),
])
async def test_existing_twin_skips_the_linkedin_application(async_client, matching, a1_status, a1_after):
    account = await make_account(async_client, "em-existing")
    token = f"tok{uuid.uuid4().hex[:8]}"
    p2_id, a2_id = await make_twin(account.user_id, token, 571)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{token}/jobs/571"] = lambda _r: httpx.Response(200, json=gh_job(571, token, "Acme"))
    p1_id, a1_id = await make_linkedin_application(
        account.user_id, status=a1_status, apply_url=f"https://boards.greenhouse.io/{token}/jobs/571",
    )
    assert await run(vendor) == {"duplicate": 1}
    p1 = await get(HunterPosting, p1_id)
    assert (p1.duplicate_of_id, p1.employer_match_state) == (p2_id, "duplicate")
    a1 = await get(HunterApplication, a1_id)
    assert (a1.posting_id, a1.status) == (p1_id, a1_after)
    if a1_after == "skipped":
        assert a1.block_reason == "duplicate_posting"
    # A second application is never created; A2 is untouched.
    assert sorted(a.id for a in await applications_of(account.user_id)) == sorted([a1_id, a2_id])
    assert (await get(HunterApplication, a2_id)).posting_id == p2_id


@pytest.mark.asyncio
async def test_resharing_linkedin_link_returns_the_moved_application(async_client, matching):
    account = await make_account(async_client, "em-reshare")
    token = f"tok{uuid.uuid4().hex[:8]}"
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{token}/jobs/581"] = lambda _r: httpx.Response(200, json=gh_job(581, token, "Acme"))
    job_id = "3912345581"
    _, a1_id = await make_linkedin_application(
        account.user_id, job_id=job_id, apply_url=f"https://boards.greenhouse.io/{token}/jobs/581",
    )
    assert await run(vendor) == {"matched": 1}
    p2 = await posting_by_key(account.user_id, f"greenhouse:{token}:581")
    response = await async_client.post(
        "/api/hunter/links", json={"url": f"https://www.linkedin.com/jobs/view/{job_id}/?trk=x", "via": "paste"},
        headers=account.headers,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["created"], body["application_id"], body["posting_id"]) == (False, str(a1_id), str(p2.id))
    assert body["target"] == "greenhouse"


@pytest.mark.asyncio
async def test_resharing_a_duplicate_returns_the_employer_application(async_client, matching):
    account = await make_account(async_client, "em-reshare-dup")
    token = f"tok{uuid.uuid4().hex[:8]}"
    p2_id, a2_id = await make_twin(account.user_id, token, 582)
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{token}/jobs/582"] = lambda _r: httpx.Response(200, json=gh_job(582, token, "Acme"))
    job_id = "3912345582"
    await make_linkedin_application(account.user_id, job_id=job_id,
                                    apply_url=f"https://boards.greenhouse.io/{token}/jobs/582")
    assert await run(vendor) == {"duplicate": 1}
    response = await async_client.post(
        "/api/hunter/links", json={"url": f"https://www.linkedin.com/jobs/view/{job_id}", "via": "paste"},
        headers=account.headers,
    )
    assert response.status_code == 200, response.text
    assert (response.json()["application_id"], response.json()["posting_id"]) == (str(a2_id), str(p2_id))


@pytest.mark.asyncio
async def test_alias_is_not_a_ghost_repost(async_client, matching):
    account = await make_account(async_client, "em-ghost")
    token = f"tok{uuid.uuid4().hex[:8]}"
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{token}/jobs/591"] = lambda _r: httpx.Response(200, json=gh_job(591, token, "Acme"))
    # Same company and title as the twin: without the alias rule, P1 is a "repost".
    p1_id, _ = await make_linkedin_application(
        account.user_id, company="Acme", title="Senior Software Engineer",
        apply_url=f"https://boards.greenhouse.io/{token}/jobs/591",
    )
    assert await run(vendor) == {"matched": 1}
    p2 = await posting_by_key(account.user_id, f"greenhouse:{token}:591")
    assert p2.company_key == (await get(HunterPosting, p1_id)).company_key
    assert "reposted" not in (p2.ghost_reasons or [])
    async with db_session() as db:
        facts = await postings.ghost_facts(db, await db.get(HunterPosting, p2.id))
    assert facts.reposted is False


# --- R15: the vendor's own apply page -----------------------------------------------------------


@pytest.mark.parametrize("url, apply_url", [
    ("https://boards.greenhouse.io/acme/jobs/4012345",
     "https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345"),
    ("https://job-boards.eu.greenhouse.io/acme/jobs/4012345",
     "https://boards.eu.greenhouse.io/embed/job_app?for=acme&token=4012345"),
    (f"https://jobs.lever.co/acme/{UUIDS[0]}/apply", f"https://jobs.lever.co/acme/{UUIDS[0]}"),
    (f"https://jobs.eu.lever.co/acme/{UUIDS[0]}", f"https://jobs.eu.lever.co/acme/{UUIDS[0]}"),
    (f"https://jobs.ashbyhq.com/Acme/{UUIDS[0]}/application", f"https://jobs.ashbyhq.com/Acme/{UUIDS[0]}"),
    ("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA/Engineer_JR1987654",
     "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA/Engineer_JR1987654"),
])
def test_vendor_apply_url_round_trips(url, apply_url):
    link = links.classify(url)
    assert board_registry.vendor_apply_url(link) == apply_url
    again = links.classify(board_registry.vendor_apply_url(link))
    assert again.canonical_key == link.canonical_key and again.target == link.target
    if link.target != "workday":
        assert executor_for(link.target, apply_url) == FORM_BOT


@pytest.mark.parametrize("target, board, job, expected", [
    ("greenhouse", "acme&for=evil", "1&x=2", "https://boards.greenhouse.io/embed/job_app?for=acme%26for%3Devil&token=1%26x%3D2"),
    ("lever", "acme/../evil", "id?x", "https://jobs.lever.co/acme%2F..%2Fevil/id%3Fx"),
    ("ashby", "Acme#x", "id/2", "https://jobs.ashbyhq.com/Acme%23x/id%2F2"),
])
def test_vendor_apply_url_encodes_what_it_interpolates(target, board, job, expected):
    link = links.ParsedLink(target, f"{target}:x", "https://example.test/", external_id=job, board=board)
    assert board_registry.vendor_apply_url(link) == expected


# --- R14: the switch ----------------------------------------------------------------------------


def route_fetches(monkeypatch, vendor):
    """Send the route's own fetches (`postings.guarded_get`) to `vendor`."""
    real = postings.guarded_get

    async def routed(url, **kwargs):
        return await real(url, **{**kwargs, "transport": vendor.transport, "resolver": public_resolver})

    monkeypatch.setattr(postings, "guarded_get", routed)


PACKAGE = {
    "document_id": None, "package_sha256": "a" * 64, "rewrite_level": 1,
    "answers_plan": [{"question_key": "q", "question_text": "Q?", "source": "saved", "answer_mode": "saved",
                      "sensitivity": "normal", "value": "yes", "masked": False, "required": True}],
    "unverified_claims": [{"id": "c1", "bullet_id": None, "text": "x", "reason": "r"}],
}


async def late_application(account, vendor, job_id):
    name = company()
    token = name.lower()
    greenhouse(vendor, token, name, [gh_listed(job_id)])
    p1_id, a1_id = await make_linkedin_application(account.user_id, company=name, status="ready_for_review",
                                                   **PACKAGE)
    return name, token, p1_id, a1_id


def switch_url(application_id):
    return f"/api/hunter/applications/{application_id}/employer-switch"


@pytest.mark.asyncio
async def test_switch_requeues_on_employer_form(async_client, matching, monkeypatch):
    account = await make_account(async_client, "em-switch")
    vendor = Vendor()
    name, token, p1_id, a1_id = await late_application(account, vendor, 571)
    assert await run(vendor) == {"late": 1}
    route_fetches(monkeypatch, vendor)

    stale = await async_client.post(switch_url(a1_id), json={"version": 0}, headers=account.headers)
    assert stale.status_code == 409 and stale.json()["detail"] == "version_conflict"
    other = await make_account(async_client, "em-switch-other")
    foreign = await async_client.post(switch_url(a1_id), json={"version": 1}, headers=other.headers)
    assert foreign.status_code == 404

    response = await async_client.post(switch_url(a1_id), json={"version": 1}, headers=account.headers)
    assert response.status_code == 200, response.text
    body = response.json()["application"]
    p2 = await posting_by_key(account.user_id, f"greenhouse:{token}:571")
    assert p2 is not None and p2.source_kind == "employer_match" and p2.jd_text
    assert body["posting_id"] == str(p2.id) and body["status"] == "queued" and body["target"] == "greenhouse"
    assert (body["employer_match_state"], body["employer_target"], body["found_on"]) == (
        "matched", "greenhouse", "linkedin",
    )
    a1 = await get(HunterApplication, a1_id)
    assert (a1.posting_id, a1.target, a1.apply_url, a1.company_key) == (p2.id, "greenhouse", p2.apply_url,
                                                                        p2.company_key)
    assert a1.apply_url == f"https://boards.greenhouse.io/embed/job_app?for={token}&token=571"
    assert (a1.package_sha256, a1.answers_plan, a1.unverified_claims) == (None, None, None)
    assert executor_for(a1.target, a1.apply_url) == FORM_BOT
    p1 = await get(HunterPosting, p1_id)
    assert (p1.duplicate_of_id, p1.employer_match_state) == (p2.id, "matched")
    async with db_session() as db:
        events = (await db.execute(select(HunterApplicationEvent).where(HunterApplicationEvent.application_id == a1_id)
                                   .order_by(HunterApplicationEvent.id))).scalars().all()
    assert [(e.from_status, e.to_status, e.actor) for e in events if e.event_type == "transition"] == [
        ("ready_for_review", "queued", "user"),
    ]
    (matched,) = [e for e in events if e.event_type == "employer_matched"]
    assert matched.actor == "user" and matched.details == {
        "from_target": "linkedin", "to_target": "greenhouse", "board": token, "match": "title",
    }

    # Listed, the moved application says where it came from.
    listed = (await async_client.get("/api/hunter/applications", headers=account.headers)).json()["items"]
    (item,) = [entry for entry in listed if entry["id"] == str(a1_id)]
    assert (item["employer_target"], item["found_on"]) == ("greenhouse", "linkedin")

    # Done: it is not late any more.
    again = await async_client.post(switch_url(a1_id), json={"version": a1.version}, headers=account.headers)
    assert again.status_code == 409 and again.json()["detail"] == "invalid_transition"


@pytest.mark.asyncio
async def test_switch_onto_a_job_already_on_the_board_skips_it(async_client, matching, monkeypatch):
    account = await make_account(async_client, "em-switch-dup")
    vendor = Vendor()
    _name, token, p1_id, a1_id = await late_application(account, vendor, 572)
    assert await run(vendor) == {"late": 1}
    _twin_posting, a2_id = await make_twin(account.user_id, token, 572)
    route_fetches(monkeypatch, vendor)
    response = await async_client.post(switch_url(a1_id), json={"version": 1}, headers=account.headers)
    assert response.status_code == 200, response.text
    a1 = await get(HunterApplication, a1_id)
    assert (a1.status, a1.block_reason, a1.posting_id) == ("skipped", "duplicate_posting", p1_id)
    assert (await get(HunterPosting, p1_id)).employer_match_state == "duplicate"
    assert (await get(HunterApplication, a2_id)).status == "discovered"


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["movable", "not_late_state", "approved", "clicked", "unreadable"])
async def test_switch_refused_when_not_late(async_client, matching, monkeypatch, case):
    account = await make_account(async_client, f"em-switch-{case}")
    vendor = Vendor()
    status = "discovered" if case == "movable" else "ready_for_review"
    values = {"approved_at": utcnow()} if case == "approved" else {"first_click_at": utcnow()} if case == "clicked" else {}
    name = company()
    token = name.lower()
    greenhouse(vendor, token, name, [gh_listed(573)])
    record = {"canonical_key": f"greenhouse:{token}:573", "ats": "greenhouse", "region": "global", "board": token,
              "external_id": "573", "apply_url": f"https://boards.greenhouse.io/embed/job_app?for={token}&token=573"}
    state = "unchecked" if case == "not_late_state" else "late"
    p1_id, a1_id = await make_linkedin_application(
        account.user_id, company=name, status=status, posting_values={"employer_match_state": state,
                                                                      "employer_twin": record}, **values,
    )
    if case == "unreadable":
        vendor.routes.pop(f"/v1/boards/{token}/jobs/573")
    route_fetches(monkeypatch, vendor)
    response = await async_client.post(switch_url(a1_id), json={"version": 1}, headers=account.headers)
    if case == "unreadable":
        assert response.status_code == 503 and response.json()["detail"] == "employer_unreadable"
    else:
        assert response.status_code == 409 and response.json()["detail"] == "invalid_transition"
        assert vendor.requests == []
    a1 = await get(HunterApplication, a1_id)
    assert (a1.posting_id, a1.status, a1.version) == (p1_id, status, 1)
    assert await posting_by_key(account.user_id, record["canonical_key"]) is None


@pytest.mark.asyncio
async def test_autonomous_switches_late_by_itself(async_client, matching):
    from tests.backend.hunter_automation_helpers import set_profile

    account = await make_account(async_client, "em-switch-auto")
    await set_profile(account.user_id, apply_mode="autonomous", auto_mode_confirmed_at=utcnow() - timedelta(days=1),
                      warmup_remaining=0)
    vendor = Vendor()
    _name, token, p1_id, a1_id = await late_application(account, vendor, 574)
    assert await run(vendor) == {"matched": 1}
    p2 = await posting_by_key(account.user_id, f"greenhouse:{token}:574")
    a1 = await get(HunterApplication, a1_id)
    assert (a1.posting_id, a1.status, a1.target, a1.package_sha256) == (p2.id, "queued", "greenhouse", None)
    p1 = await get(HunterPosting, p1_id)
    assert (p1.duplicate_of_id, p1.employer_match_state) == (p2.id, "matched")
    async with db_session() as db:
        events = (await db.execute(select(HunterApplicationEvent).where(
            HunterApplicationEvent.application_id == a1_id,
            HunterApplicationEvent.event_type.in_(("transition", "employer_matched")),
        ))).scalars().all()
    assert {(e.event_type, e.to_status, e.actor) for e in events} == {
        ("transition", "queued", "system"), ("employer_matched", None, "system"),
    }


@pytest.mark.asyncio
async def test_a_late_job_outside_autonomous_waits_for_the_user(async_client, matching):
    from tests.backend.hunter_automation_helpers import set_profile

    account = await make_account(async_client, "em-switch-auto-all")
    await set_profile(account.user_id, apply_mode="auto_all", auto_mode_confirmed_at=utcnow() - timedelta(days=1))
    vendor = Vendor()
    await late_application(account, vendor, 575)
    assert await run(vendor) == {"late": 1}


@pytest.mark.asyncio
async def test_discovery_status_counts_the_employer_match(async_client, matching, monkeypatch):
    """`GET /discovery/status` reports what the match did with the caller's
    LinkedIn and Indeed jobs: moved this week, still to check, late, unplaced."""
    monkeypatch.setattr(settings, "HUNTER_EMPLOYER_MATCH_ENABLED", True)
    account = await make_account(async_client, "em-status")
    now = utcnow()
    for state, checks in (("unchecked", 0), ("no_match", 1), ("no_match", 3), ("no_board", 1),
                          ("ambiguous", 1), ("late", 1), ("matched", 1)):
        await make_linkedin_application(
            account.user_id,
            posting_values={"employer_match_state": state, "employer_checks": checks, "employer_checked_at": now},
        )
    response = await async_client.get("/api/hunter/discovery/status", headers=account.headers)
    assert response.status_code == 200
    assert response.json()["employer_match"] == {
        "enabled": True, "matched_7d": 1, "pending": 2, "late": 1, "unmatched": 3,
    }


# --- Phase B: a followed Workday site (spec 2026-10-28, R9, R28) --------------------------------


def workday_routes(vendor, tenant, name, title="Senior Software Engineer"):
    job = {"title": title, "externalPath": "/job/Austin-TX/Senior-Software-Engineer_R-0777",
           "locationsText": "Austin, TX", "postedOn": "Posted Today"}
    vendor.routes[("POST", f"/wday/cxs/{tenant}/external/jobs")] = lambda _r: httpx.Response(
        200, json={"total": 1, "jobPostings": [job]}
    )
    vendor.routes[("GET", f"/wday/cxs/{tenant}/external/job/Austin-TX/Senior-Software-Engineer_R-0777")] = (
        lambda _r: httpx.Response(200, json={
            "jobPostingInfo": {"title": title, "jobDescription": f"<p>At {name}, we {JD}</p>",
                               "location": "Austin, TX", "timeType": "Full time"},
            "hiringOrganization": {"name": name},
        })
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [True, False])
async def test_workday_resolved_twin(async_client, matching, monkeypatch, enabled):
    """A LinkedIn job whose employer's Workday site the owner already follows:
    one search POST for P1's title, the first page only, then the same title,
    place and company rules. Switched off, no Workday site is listed."""
    monkeypatch.setattr(settings, "HUNTER_WORKDAY_DISCOVERY_ENABLED", enabled)
    account = await make_account(async_client, "em-workday")
    name = company()
    tenant = name.lower()
    vendor = Vendor()
    workday_routes(vendor, tenant, name)
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        board = await board_registry.harvest(
            db, user, links.classify(f"https://{tenant}.wd5.myworkdayjobs.com/External/job/X/Other_R-0001")
        )
        await db.commit()
    assert (board.ats, board.site) == ("workday", "external")
    p1_id, a1_id = await make_linkedin_application(account.user_id, company=name)
    tally = await run(vendor)
    posts = [r for r in vendor.requests if r.method == "POST"]
    if not enabled:
        assert posts == [] and not any(r.url.path.startswith("/wday/") for r in vendor.requests)
        assert (await get(HunterApplication, a1_id)).target == "linkedin"
        return
    assert tally == {"matched": 1}
    [post] = posts
    assert json.loads(post.content) == {"appliedFacets": {}, "limit": 20, "offset": 0,
                                        "searchText": "Senior Software Engineer"}
    a1 = await get(HunterApplication, a1_id)
    p2 = await get(HunterPosting, a1.posting_id)
    assert a1.target == "workday" and p2.board_id == board.id
    assert p2.canonical_key == f"workday:{tenant}:external:R-0777"
    assert (await get(HunterPosting, p1_id)).duplicate_of_id == p2.id
