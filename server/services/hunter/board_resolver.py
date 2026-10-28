"""From a company name to its public job boards (spec 2026-10-28, R3, R4).

A LinkedIn or Indeed job names its employer, not the employer's ATS. When the
owner has never seen a job on that employer's board, the employer match asks
here: a few slugs derived from the company name are tried on each form
vendor's public board API, through `fetch.guarded_get` only.

- A **Greenhouse** board answers with its display name, so it is `confirmed`
  only when that name keys to the same company.
- A **Lever** or **Ashby** board that answers 200 is only a `candidate`: any
  company may own the slug, so the employer match counts a job found there
  only when its description names the company (R9).

Answers are kept in `hunter.company_lookups` for
`HUNTER_COMPANY_LOOKUP_TTL_DAYS`, and the requests across all lookups are held
to `HUNTER_RESOLVER_PROBES_PER_HOUR`: over it, `resolve` answers `deferred`
without a request. A 429 from any vendor answers `throttled`, which ends the
caller's resolving for the pass.

Each stage opens its own session; no transaction is held across a request.
"""

import json
import re
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Callable, Optional
from urllib.parse import quote

import structlog
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from server.config import settings
from server.models.hunter import HunterCompanyLookup
from server.schemas.hunter import BOARD_TOKEN_PATTERN
from server.services.hunter import links
from server.services.hunter.common import as_utc, utcnow
from server.services.hunter.fetch import FetchFailed, FetchRefused, guarded_get, loggable

logger = structlog.get_logger(__name__)

MAX_CANDIDATES = 3
# Names that are no company at all: nothing is probed for them.
NOT_A_COMPANY = frozenset({"unknown", "confidential", "stealth"})
VENDORS = ("greenhouse", "lever", "ashby")
# An `error` answer is not kept for the whole TTL: it is tried again after this.
ERROR_RECHECK = timedelta(hours=1)
CONFIRMED, CANDIDATE = "confirmed", "candidate"


@dataclass
class Resolution:
    """`found`, `none`, `error`, `deferred` (over the hourly budget) or
    `throttled` (a vendor answered 429). `boards` holds
    `{ats, region, token, confidence}` dicts."""

    status: str
    boards: list[dict] = field(default_factory=list)
    probes: int = 0
    cached: bool = False


def slug_candidates(company: Optional[str]) -> list[str]:
    """Up to three board slugs for a company name (R3), in probe order."""
    key = links.company_key(company)
    if not key or key in NOT_A_COMPANY:
        return []
    parts = key.split("-")
    ordered = [key.replace("-", ""), key]
    if len(parts) > 1 and len(parts[0]) >= 4:
        ordered.append(parts[0])
    found: list[str] = []
    for slug in ordered:
        if slug and slug not in found and re.fullmatch(BOARD_TOKEN_PATTERN, slug):
            found.append(slug)
    return found[:MAX_CANDIDATES]


def probe_url(vendor: str, token: str) -> str:
    segment = quote(token, safe="")
    if vendor == "greenhouse":
        return f"https://boards-api.greenhouse.io/v1/boards/{segment}"
    if vendor == "lever":
        return f"https://api.lever.co/v0/postings/{segment}?mode=json&limit=1"
    return f"https://api.ashbyhq.com/posting-api/job-board/{segment}"


def _fresh(row: HunterCompanyLookup, now) -> bool:
    checked = as_utc(row.checked_at)
    if checked is None:
        return False
    keep = ERROR_RECHECK if row.status == "error" else timedelta(days=settings.HUNTER_COMPANY_LOOKUP_TTL_DAYS)
    return now - checked < keep


async def _probes_last_hour(db, now) -> int:
    return int(
        (
            await db.execute(
                select(func.coalesce(func.sum(HunterCompanyLookup.probes), 0)).where(
                    HunterCompanyLookup.checked_at >= now - timedelta(hours=1)
                )
            )
        ).scalar_one()
        or 0
    )


async def _store(session_factory: Callable, key: str, status: str, boards: list[dict], probes: int, now) -> None:
    async with session_factory() as db:
        row = await db.get(HunterCompanyLookup, key)
        if row is None:
            db.add(HunterCompanyLookup(
                company_key=key, status=status, boards=boards, probes=probes, checked_at=now,
                created_at=now, updated_at=now,
            ))
        else:
            row.status, row.boards, row.probes, row.checked_at = status, boards, probes, now
        try:
            await db.commit()
        except IntegrityError:
            # Another pass stored the same company a moment ago.
            await db.rollback()


async def resolve(
    session_factory: Callable, company: Optional[str], transport=None, resolver=None, now=None
) -> Resolution:
    """The public boards `company` probes to (R4)."""
    now = now or utcnow()
    key = links.company_key(company)
    candidates = slug_candidates(company)
    if not key or not candidates:
        return Resolution("none")
    key = key[:200]
    async with session_factory() as db:
        row = await db.get(HunterCompanyLookup, key)
        if row is not None and _fresh(row, now):
            return Resolution(row.status, list(row.boards or []), 0, cached=True)
        used = await _probes_last_hour(db, now)
    if used + len(candidates) * len(VENDORS) > settings.HUNTER_RESOLVER_PROBES_PER_HOUR:
        logger.info("hunter_resolver_deferred", used=used)
        return Resolution("deferred")

    boards: list[dict] = []
    probes = 0
    errored = False
    for token in candidates:
        for vendor in VENDORS:
            url = probe_url(vendor, token)
            probes += 1
            try:
                result = await guarded_get(url, transport=transport, resolver=resolver, accept="application/json")
            except (FetchRefused, FetchFailed) as exc:
                errored = True
                logger.info("hunter_resolver_probe_failed", vendor=vendor, url=loggable(url), reason=exc.reason)
                continue
            if result.status == 429:
                logger.info("hunter_resolver_throttled", vendor=vendor)
                await _store(session_factory, key, "error", boards, probes, now)
                return Resolution("throttled", boards, probes)
            if result.status != 200:
                if result.status >= 500:
                    errored = True
                continue
            if vendor == "greenhouse":
                try:
                    name = json.loads(result.body.decode("utf-8", "replace")).get("name")
                except (ValueError, AttributeError):
                    continue
                if isinstance(name, str) and links.company_key(name) == key:
                    # A confirmed board is the answer: no other probe is spent.
                    boards = [{"ats": vendor, "region": "global", "token": token, "confidence": CONFIRMED}]
                    break
            else:
                boards.append({"ats": vendor, "region": "global", "token": token, "confidence": CANDIDATE})
        if any(board["confidence"] == CONFIRMED for board in boards):
            break
    status = "found" if boards else ("error" if errored else "none")
    await _store(session_factory, key, status, boards, probes, now)
    return Resolution(status, boards, probes)
