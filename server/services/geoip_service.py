"""Approximate locations for the admin Visitors tab.

`locations_for` returns what `ip_locations` already knows about a page's
addresses and, when `IP_GEOLOCATION_ENABLED` is on, asks GeoJS about the rest
in one batch request and stores the answers - including "no location", so an
address is never asked about twice. Only public addresses are ever sent or
stored (`ipaddress`'s `is_global`); the private, loopback and reserved ones
behind the proxy have no location.

GeoJS's answer is untrusted: only entries for addresses that were asked about
are kept, every field must be a string and is stripped and capped, and a
country code must be two ASCII letters. Any failure - transport, timeout,
status, body - is logged without the addresses and stores nothing: the page
renders without those locations and the next view asks again.
"""

import asyncio
import ipaddress
import json
from typing import Any, Optional

import httpx
import structlog
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from server.config import settings
from server.models.ip_location import IpLocation as IpLocationRecord
from server.schemas.admin import IpLocation
from server.services.hunter.common import dialect_insert

logger = structlog.get_logger(__name__)

GEOJS_BATCH_URL = "https://get.geojs.io/v1/ip/geo.json"
TIMEOUT_SECONDS = 3.0
USER_AGENT = "rjWebApp-GeoIP/1.0"
# The Visitors page's own ceiling (`limit` le=100), restated so this service
# never sends more whoever calls it.
MAX_BATCH = 100
MAX_FIELD_CHARS = 128
# A full answer for 100 addresses is a few tens of KB; anything past this is
# not GeoJS's batch shape and is not read further.
MAX_RESPONSE_BYTES = 256 * 1024

# Tests point this at an httpx.MockTransport; production leaves it None.
transport: Optional[httpx.AsyncBaseTransport] = None

_EMPTY = IpLocation(city=None, region=None, country=None, country_code=None)


def _canonical(address: Any) -> Optional[str]:
    """The address in `ipaddress`'s form if it is public, else None."""
    if not isinstance(address, str):
        return None
    try:
        parsed = ipaddress.ip_address(address.strip())
    except ValueError:
        return None
    return str(parsed) if parsed.is_global else None


def _text(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    # Control characters go first: PostgreSQL refuses a NUL in VARCHAR, and one
    # such entry would fail the whole batch insert.
    value = "".join(char for char in value if char.isprintable()).strip()
    return value[:MAX_FIELD_CHARS] or None


def _country_code(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value.upper() if len(value) == 2 and value.isascii() and value.isalpha() else None


def _parse_entry(entry: dict) -> IpLocation:
    """One GeoJS entry. No usable country means GeoJS has no location for the
    address, whatever else it says."""
    if _text(entry.get("country")) is None:
        return _EMPTY
    return IpLocation(
        city=_text(entry.get("city")),
        region=_text(entry.get("region")),
        country=_text(entry.get("country")),
        country_code=_country_code(entry.get("country_code")),
    )


def _from_record(record: IpLocationRecord) -> IpLocation:
    return IpLocation(
        city=record.city,
        region=record.region,
        country=record.country,
        country_code=record.country_code,
    )


class _LookupFailed(Exception):
    def __init__(self, reason: str, **fields: Any) -> None:
        super().__init__(reason)
        self.reason = reason
        self.fields = fields


async def _fetch(requested: dict[str, str]) -> bytes:
    """The body of one GeoJS batch request, read up to MAX_RESPONSE_BYTES."""
    async with httpx.AsyncClient(
        timeout=TIMEOUT_SECONDS, follow_redirects=False, transport=transport
    ) as client:
        async with client.stream(
            "GET",
            GEOJS_BATCH_URL,
            params={"ip": ",".join(requested)},
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        ) as response:
            if response.status_code != 200:
                raise _LookupFailed("status", status_code=response.status_code)
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body += chunk
                if len(body) > MAX_RESPONSE_BYTES:
                    raise _LookupFailed("size")
            return bytes(body)


async def _lookup(requested: dict[str, str]) -> dict[str, IpLocation]:
    """Ask GeoJS about `requested` (canonical form -> address as stored) in one
    request. Returns locations keyed by the stored address; {} on any failure."""
    try:
        # httpx's timeout bounds each phase; this bounds the whole request.
        body = await asyncio.wait_for(_fetch(requested), timeout=TIMEOUT_SECONDS)
        payload = json.loads(body)
    except _LookupFailed as failure:
        logger.warning("geoip_lookup_failed", reason=failure.reason, **failure.fields)
        return {}
    except Exception as exc:  # CancelledError is a BaseException and still propagates.
        # The type only: an httpx message can carry the URL, and so the addresses.
        logger.warning("geoip_lookup_failed", reason=type(exc).__name__)
        return {}
    if not isinstance(payload, list):
        logger.warning("geoip_lookup_failed", reason="shape")
        return {}

    found: dict[str, IpLocation] = {}
    for entry in payload:
        if not isinstance(entry, dict):
            continue
        address = requested.get(_canonical(entry.get("ip")) or "")
        if address is None or address in found:
            continue
        found[address] = _parse_entry(entry)
    return found


async def _rollback(db: AsyncSession) -> None:
    """Roll back after a failed statement; a rollback that fails too (a dropped
    connection) is logged, not raised, so the page still renders."""
    try:
        await db.rollback()
    except Exception as exc:  # CancelledError still propagates.
        logger.warning("geoip_rollback_failed", reason=type(exc).__name__)


async def locations_for(db: AsyncSession, addresses: list[str]) -> dict[str, IpLocation]:
    """Locations for the public addresses among `addresses`, keyed by address.

    Stored rows are returned as they are, all-null ones included, and are never
    looked up again. With lookups on, the rest go to GeoJS in one request and
    whatever comes back valid is stored (`ON CONFLICT DO NOTHING`, so a
    concurrent view storing the same address is not an error) and committed.
    An address with no row and no answer is simply absent from the result.
    """
    public: dict[str, str] = {}
    for address in addresses:
        canonical = _canonical(address)
        if canonical is not None and canonical not in public:
            public[canonical] = address
    if not public:
        return {}

    stored_addresses = list(public.values())
    try:
        records = (
            await db.scalars(
                select(IpLocationRecord).where(IpLocationRecord.ip_address.in_(stored_addresses))
            )
        ).all()
    except SQLAlchemyError as exc:
        # E.g. code deployed before `alembic upgrade`: the page renders without
        # locations rather than failing.
        await _rollback(db)
        logger.warning("geoip_read_failed", reason=type(exc).__name__)
        return {}
    known = {record.ip_address: _from_record(record) for record in records}
    if not settings.IP_GEOLOCATION_ENABLED:
        return known

    missing = {
        canonical: address for canonical, address in public.items() if address not in known
    }
    if not missing:
        return known
    found = await _lookup(dict(list(missing.items())[:MAX_BATCH]))
    if not found:
        return known

    insert = dialect_insert(db)
    statement = insert(IpLocationRecord).values(
        [{"ip_address": address, **location.model_dump()} for address, location in found.items()]
    ).on_conflict_do_nothing(index_elements=["ip_address"])
    try:
        await db.execute(statement)
        await db.commit()
    except SQLAlchemyError as exc:
        await _rollback(db)
        logger.warning("geoip_store_failed", reason=type(exc).__name__)
    # Shown even if storing failed: the answer is valid, it is just asked again.
    return {**known, **found}
