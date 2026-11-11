"""R3-R9 (.claude/specs/2026-10-21-visitor-ip-location.md): the GeoJS lookup
behind the Visitors tab's Location column, driven through httpx.MockTransport so
no test reaches the network.

The test database is shared by the whole session, so every test draws its own
addresses from a prefix no other test uses.
"""

import asyncio
import ipaddress
import json
import logging
import uuid
from urllib.parse import parse_qs, quote

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError
from structlog.testing import capture_logs

from server.config import settings
from server.models.ip_location import IpLocation as IpLocationRecord
from server.services import geoip_service


def _addresses(count):
    """Global IPv6 addresses (2a00:1450::/32) in canonical form, unique to the caller."""
    # 32 random bits in groups 3-4: the tests on one xdist worker share a
    # database, so a narrower block let one test find another's stored row.
    block = (0x2A001450 << 96) | (uuid.uuid4().int >> 96 << 64)
    return [str(ipaddress.IPv6Address(block | n)) for n in range(1, count + 1)]


def _entry(ip, city="Milton Keynes", region="England", country="United Kingdom", code="GB"):
    return {"ip": ip, "city": city, "region": region, "country": country, "country_code": code}


class Recorder:
    """A MockTransport handler that records each request and answers with
    `respond(request)`."""

    def __init__(self, respond):
        self.respond = respond
        self.requests = []

    async def __call__(self, request):
        self.requests.append(request)
        result = self.respond(request)
        if asyncio.iscoroutine(result):
            result = await result
        return result

    def requested_ips(self, index=0):
        query = parse_qs(self.requests[index].url.query.decode())
        assert list(query) == ["ip"]
        return query["ip"][0].split(",")


def _echo(request):
    """GeoJS's answer for every address asked about."""
    ips = parse_qs(request.url.query.decode())["ip"][0].split(",")
    return httpx.Response(200, json=[_entry(ip) for ip in ips])


@pytest.fixture
def geojs(monkeypatch):
    monkeypatch.setattr(settings, "IP_GEOLOCATION_ENABLED", True)

    def install(respond=_echo):
        recorder = Recorder(respond)
        monkeypatch.setattr(geoip_service, "transport", httpx.MockTransport(recorder))
        return recorder

    return install


async def _store(db, *rows):
    for row in rows:
        db.add(IpLocationRecord(**row))
    await db.commit()


async def _rows(db, addresses):
    records = (
        await db.scalars(select(IpLocationRecord).where(IpLocationRecord.ip_address.in_(addresses)))
    ).all()
    return {record.ip_address: record for record in records}


@pytest.mark.asyncio
async def test_unseen_public_addresses_go_in_one_batch_request_and_are_stored(db_session, geojs):
    """R3."""
    stored, first, second = _addresses(3)
    await _store(db_session, {"ip_address": stored, "country": "France", "country_code": "FR"})
    recorder = geojs()

    locations = await geoip_service.locations_for(db_session, [first, stored, second])

    assert len(recorder.requests) == 1
    request = recorder.requests[0]
    assert request.method == "GET"
    assert str(request.url).startswith(geoip_service.GEOJS_BATCH_URL + "?")
    assert request.headers["user-agent"] == "rjWebApp-GeoIP/1.0"
    assert recorder.requested_ips() == [first, second]

    rows = await _rows(db_session, [first, second])
    assert set(rows) == {first, second}
    assert rows[first].city == "Milton Keynes"
    assert rows[first].country_code == "GB"
    assert rows[first].looked_up_at is not None
    assert locations[first].model_dump() == {
        "city": "Milton Keynes",
        "region": "England",
        "country": "United Kingdom",
        "country_code": "GB",
    }
    assert locations[stored].country == "France"


@pytest.mark.asyncio
async def test_stored_addresses_are_never_requested_again(db_session, geojs):
    """R4: an all-null row is an answer too."""
    known, unknown = _addresses(2)
    await _store(
        db_session,
        {"ip_address": known, "city": "Paris", "country": "France", "country_code": "FR"},
        {"ip_address": unknown},
    )
    recorder = geojs()

    locations = await geoip_service.locations_for(db_session, [known, unknown])

    assert recorder.requests == []
    assert locations[known].city == "Paris"
    assert locations[unknown].model_dump() == {
        "city": None,
        "region": None,
        "country": None,
        "country_code": None,
    }


@pytest.mark.asyncio
async def test_non_global_addresses_are_never_sent_or_stored(db_session, geojs):
    """R5."""
    (public,) = _addresses(1)
    private = ["10.0.0.1", "127.0.0.1", "::1", "not-an-ip", "192.168.1.9", "169.254.1.1", "2001:db8::7"]
    recorder = geojs()

    locations = await geoip_service.locations_for(db_session, private + [public])

    assert len(recorder.requests) == 1
    assert recorder.requested_ips() == [public]
    assert set(locations) == {public}
    assert await _rows(db_session, private) == {}

    recorder = geojs()
    assert await geoip_service.locations_for(db_session, private) == {}
    assert recorder.requests == []


def _raise_connect(request):
    raise httpx.ConnectError("connection refused", request=request)


def _raise_timeout(request):
    raise httpx.ReadTimeout("timed out", request=request)


async def _never_answers(request):
    await asyncio.sleep(60)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "respond",
    [
        _raise_connect,
        _raise_timeout,
        lambda request: httpx.Response(503, text="unavailable"),
        lambda request: httpx.Response(301, headers={"Location": "https://example.com/"}),
        lambda request: httpx.Response(200, text="<html>not json</html>"),
        lambda request: httpx.Response(200, json={"ip": "1.1.1.1", "country": "Australia"}),
    ],
    ids=["connect-error", "timeout", "503", "redirect", "non-json", "non-list"],
)
async def test_a_failed_lookup_stores_nothing_and_keeps_stored_rows(db_session, geojs, respond):
    """R6: and the log names the failure, never the addresses."""
    stored, unseen = _addresses(2)
    await _store(db_session, {"ip_address": stored, "country": "Japan", "country_code": "JP"})
    recorder = geojs(respond)

    with capture_logs() as logs:
        locations = await geoip_service.locations_for(db_session, [stored, unseen])

    assert len(recorder.requests) == 1
    assert set(locations) == {stored}
    assert await _rows(db_session, [unseen]) == {}
    assert [entry["event"] for entry in logs] == ["geoip_lookup_failed"]
    assert unseen not in json.dumps(logs, default=str)


@pytest.mark.asyncio
async def test_the_whole_request_is_bounded_by_the_timeout(db_session, geojs, monkeypatch):
    """R6: a response that never comes is a failure after TIMEOUT_SECONDS."""
    monkeypatch.setattr(geoip_service, "TIMEOUT_SECONDS", 0.05)
    (unseen,) = _addresses(1)
    geojs(_never_answers)

    assert await geoip_service.locations_for(db_session, [unseen]) == {}
    assert await _rows(db_session, [unseen]) == {}


@pytest.mark.asyncio
async def test_cancellation_is_not_swallowed(db_session, geojs):
    (unseen,) = _addresses(1)

    def cancelled(request):
        raise asyncio.CancelledError()

    geojs(cancelled)
    with pytest.raises(asyncio.CancelledError):
        await geoip_service.locations_for(db_session, [unseen])


@pytest.mark.asyncio
async def test_the_answer_is_validated_before_it_is_stored(db_session, geojs):
    """R7."""
    long_city, bad_code, no_country, blank, lower, control = _addresses(6)
    stranger = "8.8.4.4"

    def respond(request):
        return httpx.Response(
            200,
            json=[
                _entry(stranger, city="Unrequested"),
                {"ip": long_city, "city": "x" * 300, "region": 7, "country": "  United States  ",
                 "country_code": "USA"},
                {"ip": bad_code, "city": None, "region": ["r"], "country": "Peru", "country_code": "P1"},
                {"ip": no_country, "city": "Somewhere", "region": "Else", "country_code": "ZZ"},
                {"ip": blank, "city": "   ", "region": "", "country": "Chile", "country_code": " cl "},
                "not an object",
                {"ip": 42, "country": "Nowhere"},
                _entry(lower, code="gb"),
                _entry(lower, city="Second answer"),
                # PostgreSQL refuses a NUL in VARCHAR: one would fail the whole batch.
                {"ip": control, "city": "Bad\x00ger\x07 ", "region": "\x00\x1f", "country": "Wa\nles",
                 "country_code": "G\x00B"},
            ],
        )

    geojs(respond)
    asked = [long_city, bad_code, no_country, blank, lower, control]
    locations = await geoip_service.locations_for(db_session, asked)

    rows = await _rows(db_session, asked + [stranger])
    assert stranger not in rows and stranger not in locations
    assert set(rows) == set(asked)

    assert (rows[control].city, rows[control].region, rows[control].country,
            rows[control].country_code) == ("Badger", None, "Wales", None)

    assert rows[long_city].city == "x" * 128
    assert rows[long_city].region is None
    assert rows[long_city].country == "United States"
    assert rows[long_city].country_code is None

    assert (rows[bad_code].city, rows[bad_code].region, rows[bad_code].country_code) == (None, None, None)
    assert rows[bad_code].country == "Peru"

    # No country: stored, so it is not asked about again, but with null fields.
    assert (rows[no_country].city, rows[no_country].region, rows[no_country].country,
            rows[no_country].country_code) == (None, None, None, None)

    assert (rows[blank].city, rows[blank].region, rows[blank].country_code) == (None, None, "CL")
    assert rows[lower].country_code == "GB"
    # Only the first answer for an address counts.
    assert rows[lower].city == "Milton Keynes"

    for address, row in rows.items():
        assert locations[address].model_dump() == {
            "city": row.city,
            "region": row.region,
            "country": row.country,
            "country_code": row.country_code,
        }


@pytest.mark.asyncio
async def test_an_address_stored_meanwhile_is_not_an_error(db_session, geojs):
    """R8: another view stores the address between the read and the insert."""
    (address,) = _addresses(1)

    async def respond(request):
        db_session.add(IpLocationRecord(ip_address=address, city="Concurrent", country="Spain"))
        await db_session.flush()
        return _echo(request)

    recorder = geojs(respond)
    locations = await geoip_service.locations_for(db_session, [address])

    assert len(recorder.requests) == 1
    assert address in locations
    count = await db_session.scalar(
        select(func.count()).select_from(IpLocationRecord).where(IpLocationRecord.ip_address == address)
    )
    assert count == 1
    # The first writer's row stands.
    assert (await _rows(db_session, [address]))[address].city == "Concurrent"


@pytest.mark.asyncio
async def test_the_switch_off_returns_stored_rows_and_sends_nothing(db_session, geojs, monkeypatch):
    """R9."""
    stored, unseen = _addresses(2)
    await _store(db_session, {"ip_address": stored, "city": "Lima", "country": "Peru", "country_code": "PE"})
    recorder = geojs()
    monkeypatch.setattr(settings, "IP_GEOLOCATION_ENABLED", False)

    locations = await geoip_service.locations_for(db_session, [stored, unseen])

    assert recorder.requests == []
    assert set(locations) == {stored}
    assert locations[stored].city == "Lima"
    assert await _rows(db_session, [unseen]) == {}


@pytest.mark.asyncio
async def test_a_lookup_writes_no_visitor_address_to_the_log(db_session, geojs, caplog):
    """httpx logs each request's full URL at INFO, and this one's query is the
    addresses: setup_logging, run when conftest imports server.main, holds httpx
    and httpcore to warnings. (Calling it again here would reconfigure structlog
    under the other tests' capture_logs.)"""
    caplog.set_level(logging.INFO)
    addresses = _addresses(2)
    geojs()

    locations = await geoip_service.locations_for(db_session, addresses)

    assert set(locations) == set(addresses)
    forms = {form for address in addresses for form in (address, quote(address), quote(address, safe=""))}
    leaked = [
        record.getMessage()
        for record in caplog.records
        if record.name.startswith(("httpx", "httpcore"))
        or any(form in record.getMessage() for form in forms)
    ]
    assert leaked == []


@pytest.mark.asyncio
async def test_an_oversized_answer_is_refused_unread(db_session, geojs):
    (unseen,) = _addresses(1)
    padding = b" " * (geoip_service.MAX_RESPONSE_BYTES + 1)
    # Valid JSON, so only the size cap can refuse it.
    geojs(lambda request: httpx.Response(200, content=b"[" + padding + b"]"))

    with capture_logs() as logs:
        assert await geoip_service.locations_for(db_session, [unseen]) == {}

    assert [(entry["event"], entry["reason"]) for entry in logs] == [("geoip_lookup_failed", "size")]
    assert await _rows(db_session, [unseen]) == {}


def _database_error(*args, **kwargs):
    raise OperationalError("statement", {}, Exception("no such table: ip_locations"))


@pytest.mark.asyncio
async def test_an_unreadable_table_leaves_the_page_without_locations(db_session, geojs, monkeypatch):
    """E.g. code deployed before `alembic upgrade`: nothing propagates."""
    (address,) = _addresses(1)
    recorder = geojs()
    monkeypatch.setattr(db_session, "scalars", _database_error)

    with capture_logs() as logs:
        assert await geoip_service.locations_for(db_session, [address]) == {}

    assert recorder.requests == []
    assert [entry["event"] for entry in logs] == ["geoip_read_failed"]


@pytest.mark.asyncio
async def test_a_failed_store_and_rollback_still_return_the_answer(db_session, geojs, monkeypatch):
    (address,) = _addresses(1)
    geojs()
    execute = db_session.execute

    async def insert_fails(statement, *args, **kwargs):
        # `scalars` goes through `execute` too; only the INSERT fails.
        if statement.is_insert:
            _database_error()
        return await execute(statement, *args, **kwargs)

    monkeypatch.setattr(db_session, "execute", insert_fails)
    monkeypatch.setattr(db_session, "rollback", _database_error)

    with capture_logs() as logs:
        locations = await geoip_service.locations_for(db_session, [address])

    assert locations[address].city == "Milton Keynes"
    assert [entry["event"] for entry in logs] == ["geoip_rollback_failed", "geoip_store_failed"]


def test_the_suite_runs_with_lookups_off():
    """R9: conftest switches GeoJS off, so a test that forgets the mock cannot
    reach the network."""
    assert settings.IP_GEOLOCATION_ENABLED is False
