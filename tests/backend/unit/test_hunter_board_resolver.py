"""R3, R4: from a company name to its public boards (spec 2026-10-28).

Driven through the shared MockTransport and a stub resolver, so nothing here
touches the network. `company_lookups` is global, so every test empties it.
"""

import uuid
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import delete

from server.config import settings
from server.models.hunter import HunterCompanyLookup
from server.services.hunter import board_resolver, employer_match, fetch
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import Vendor, db_session, public_resolver


@pytest_asyncio.fixture(autouse=True)
async def no_lookups(setup_db):
    async with db_session() as db:
        await db.execute(delete(HunterCompanyLookup))
        await db.commit()
    yield


def company() -> str:
    return f"Zentrix{uuid.uuid4().hex[:8]}"


async def resolve(vendor, name, **kwargs):
    return await board_resolver.resolve(db_session, name, transport=vendor.transport, resolver=public_resolver, **kwargs)


async def lookup(name) -> HunterCompanyLookup:
    async with db_session() as db:
        return await db.get(HunterCompanyLookup, board_resolver.links.company_key(name))


@pytest.mark.parametrize("name, expected", [
    ("Acme, Inc.", ["acme"]),
    ("Acme Payments", ["acmepayments", "acme-payments", "acme"]),
    ("Data Dog Labs", ["datadoglabs", "data-dog-labs", "data"]),
    # A first part under 4 characters is too common a slug to guess.
    ("IBM Research", ["ibmresearch", "ibm-research"]),
    ("Big Co", ["big"]),
    ("", []),
    (None, []),
    ("Unknown", []),
    ("Confidential", []),
    ("Stealth", []),
    ("!!!", []),
])
def test_slug_candidates(name, expected):
    assert board_resolver.slug_candidates(name) == expected


def test_candidates_are_board_tokens():
    for name in ("Ünïcødé Systems", "A" * 150, "x-y-z corp"):
        for slug in board_resolver.slug_candidates(name):
            assert len(slug) <= 100 and board_resolver.re.fullmatch(board_resolver.BOARD_TOKEN_PATTERN, slug)


@pytest.mark.asyncio
@pytest.mark.parametrize("ats, path, confidence", [
    ("greenhouse", "/v1/boards/{t}", "confirmed"),
    ("lever", "/v0/postings/{t}", "candidate"),
    ("ashby", "/posting-api/job-board/{t}", "candidate"),
])
async def test_each_vendor(ats, path, confidence):
    name = company()
    token = name.lower()
    vendor = Vendor()
    body = {"name": name} if ats == "greenhouse" else ([] if ats == "lever" else {"jobs": []})
    vendor.routes[path.format(t=token)] = lambda _r: httpx.Response(200, json=body)
    found = await resolve(vendor, name)
    assert found.status == "found"
    assert found.boards == [{"ats": ats, "region": "global", "token": token, "confidence": confidence}]
    row = await lookup(name)
    assert (row.status, row.boards, row.probes) == ("found", found.boards, found.probes)
    assert row.probes == len(vendor.requests)
    # Greenhouse first, then Lever, then Ashby; a confirmed board ends the probing.
    hosts = [request.url.host for request in vendor.requests]
    assert hosts[0] == "boards-api.greenhouse.io"
    if ats == "greenhouse":
        assert hosts == ["boards-api.greenhouse.io"]
    else:
        assert hosts == ["boards-api.greenhouse.io", "api.lever.co", "api.ashbyhq.com"]
        lever = [r for r in vendor.requests if r.url.host == "api.lever.co"][0]
        assert lever.url.params["mode"] == "json" and lever.url.params["limit"] == "1"


@pytest.mark.asyncio
async def test_a_greenhouse_name_mismatch_is_not_confirmed():
    name = company()
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{name.lower()}"] = lambda _r: httpx.Response(200, json={"name": "Someone Else"})
    found = await resolve(vendor, name)
    assert (found.status, found.boards) == ("none", [])
    assert (await lookup(name)).status == "none"


@pytest.mark.asyncio
async def test_a_cache_hit_and_a_ttl_expiry():
    name = company()
    vendor = Vendor()
    vendor.routes[f"/v1/boards/{name.lower()}"] = lambda _r: httpx.Response(200, json={"name": name})
    now = utcnow()
    first = await resolve(vendor, name, now=now)
    assert first.status == "found" and len(vendor.requests) == 1
    again = await resolve(vendor, name, now=now + timedelta(days=settings.HUNTER_COMPANY_LOOKUP_TTL_DAYS - 1))
    assert again.cached and again.boards == first.boards and len(vendor.requests) == 1
    expired = await resolve(vendor, name, now=now + timedelta(days=settings.HUNTER_COMPANY_LOOKUP_TTL_DAYS + 1))
    assert not expired.cached and expired.status == "found" and len(vendor.requests) == 2


@pytest.mark.asyncio
async def test_the_budget_gives_deferred(monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_RESOLVER_PROBES_PER_HOUR", 60)
    now = utcnow()
    async with db_session() as db:
        db.add(HunterCompanyLookup(company_key="spent", status="none", boards=[], probes=58, checked_at=now))
        # Probes made over an hour ago no longer count.
        db.add(HunterCompanyLookup(company_key="old", status="none", boards=[], probes=60,
                                   checked_at=now - timedelta(hours=2)))
        await db.commit()
    vendor = Vendor()
    found = await resolve(vendor, company(), now=now)
    assert found.status == "deferred" and vendor.requests == []
    monkeypatch.setattr(settings, "HUNTER_RESOLVER_PROBES_PER_HOUR", 61)
    found = await resolve(vendor, company(), now=now)
    assert found.status == "none" and len(vendor.requests) == 3


@pytest.mark.asyncio
async def test_a_429_stops_the_pass():
    vendor = Vendor()
    first, second = company(), company()
    vendor.routes[f"/v1/boards/{first.lower()}"] = lambda _r: httpx.Response(429)
    found = await resolve(vendor, first)
    assert found.status == "throttled" and len(vendor.requests) == 1
    assert (await lookup(first)).status == "error"

    # In a match pass the 429 ends resolving: the next company is not probed.
    ctx = employer_match._Pass(now=utcnow(), transport=vendor.transport, resolver=public_resolver)
    candidate = employer_match.Candidate(
        uuid.uuid4(), uuid.uuid4(), first, board_resolver.links.company_key(first), "Engineer", [], None,
    )
    vendor.requests.clear()
    async with db_session() as db:
        await db.execute(delete(HunterCompanyLookup))
        await db.commit()
    assert await employer_match._candidate_boards(db_session, candidate, ctx) is None
    assert ctx.resolving is False and len(vendor.requests) == 1
    later = employer_match.Candidate(
        uuid.uuid4(), uuid.uuid4(), second, board_resolver.links.company_key(second), "Engineer", [], None,
    )
    assert await employer_match._candidate_boards(db_session, later, ctx) is None
    assert len(vendor.requests) == 1


@pytest.mark.asyncio
async def test_every_requested_url_is_on_the_allowlist():
    vendor = Vendor()
    await resolve(vendor, "Acme Payments Holdings")
    assert len(vendor.requests) == 9
    assert all(fetch.host_allowed(str(request.url)) for request in vendor.requests)
    assert {request.url.host for request in vendor.requests} == {
        "boards-api.greenhouse.io", "api.lever.co", "api.ashbyhq.com",
    }
