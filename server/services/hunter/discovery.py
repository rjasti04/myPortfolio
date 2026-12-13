"""Board polling: Hunter Phase 2's discovery loop (R77).

`run_discovery` is the `hunter-discovery` lifespan task (skipped under
TESTING); every `HUNTER_DISCOVERY_INTERVAL_SECONDS` it runs one `run_pass`:

1. **Register.** Every distinct `(ats, region, token)` an unpaused search of
   an active staff user names gets a shared `boards` row, and its owner a
   `user_boards` row (`origin='search'`).
2. **Lease.** Due boards (`next_poll_at <= now`, not disabled, no live lease,
   followed unmuted by at least one user) are claimed with
   `FOR UPDATE SKIP LOCKED` on PostgreSQL and a compare-and-set on
   `lease_until` everywhere, so two passes never poll one board at once.
3. **Poll.** At most `POLL_CONCURRENCY` boards at once, each in sessions of its
   own, with no transaction open across a request (spec 2026-10-28, R25). A
   form vendor's board gets one conditional GET of its public list API
   through `fetch.py`'s SSRF guard and host allowlist, with the stored `ETag` /
   `Last-Modified`. A 304 only moves `next_poll_at`; a failure backs off
   `min(6 h x 2^n, 24 h)` and the tenth in a row disables the board. A
   Workday career site is searched instead (`poll_workday`, R28).
4. **Match.** For each interested search, per user - a search is interested
   in a board it lists, and, when its scope is `known` or `all`, in every
   board its owner follows unmuted (R23, R24): the criteria are matched
   here, a new canonical key becomes a posting and its application
   (`postings.ingest_discovered`, which applies the ghost and salary filters),
   a posting no longer listed gets `closed_at`, and one listed again keeps
   its `closed_at` while `last_seen_at` moves past it - S20's "relisted"
   signal. At most `MAX_POSTINGS_PER_POLL` listed jobs are considered per
   poll and `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` new ones are created per user
   per local day.
5. **Sweep.** With `HUNTER_DIRECTORY_SWEEP_PER_HOUR` above 0 and a
   `scope='all'` search, up to `directory_budget()` directory boards that
   nobody follows unmuted and nobody polled in 24 hours are leased as well
   (`lease_directory`) and polled in the same task group (spec 2026-10-28,
   R32). In such a poll every `scope='all'` search is interested unless its
   owner muted the board, and an owner it creates an application for follows
   the board from then on (`origin='directory_match'`).
6. **Keyword search, employer match, enrichment.** The paid keyword search
   (`job_search_api.run`, off by default), then the employer match, then
   LinkedIn enrichment, each its own failure domain.

A board, and each user on it, is its own failure domain: one that raises is
logged by kind and the pass moves on. Logs carry the vendor and the board
token, never job text.
"""

import asyncio
import json
import math
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from typing import Any, Callable, Optional
from urllib.parse import quote, urlsplit

import structlog
from sqlalchemy import and_, exists, func, or_, select, update

from server.auth.dependencies import has_permission
from server.auth.permissions import Permission
from server.config import settings
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterBoard, HunterPosting, HunterProfile, HunterSearch, HunterUserBoard
from server.models.hunter._base import DIRECTORY_ORIGIN
from server.models.user import User
from server.schemas.hunter import BOARD_TOKEN_PATTERN, SearchCriteria
from server.schemas.hunter_discovery import (
    DiscoveryStatusOut,
    EmployerMatchStatusOut,
    PollNowOut,
    SearchDiscoveryOut,
)
from server.services.hunter import board_registry, budget, fetch, fit, links, pace, postings
from server.services.hunter.board_registry import board_key  # noqa: F401 - re-exported
from server.services.hunter.common import as_utc, conflict, dialect_insert, too_many, utcnow, write_audit
from server.services.hunter.fetch import FetchFailed, FetchRefused, guarded_get, guarded_post_json, loggable

logger = structlog.get_logger(__name__)

MAX_POSTINGS_PER_POLL = 500
# The whole listing is read for "still listed" (closures), up to this many ids.
MAX_LISTED_IDS = 20_000
MAX_FAILURES = 10
BACKOFF_BASE = timedelta(hours=6)
BACKOFF_CAP = timedelta(hours=24)
LEASE = timedelta(minutes=5)
BOARDS_PER_PASS = 25
# A board nobody is interested in any more is looked at again after this.
IDLE_RECHECK = timedelta(minutes=60)
# The widths of `boards.etag` and `boards.last_modified`.
BOARD_ETAG_CHARS = 255
BOARD_LAST_MODIFIED_CHARS = 64
# Boards polled at once in a pass (R25).
POLL_CONCURRENCY = 4
# The scopes that also poll every board the owner follows unmuted (R23, R24).
FOLLOWING_SCOPES = ("known", "all")
# The directory sweep (spec 2026-10-28, R32): the scope it polls for, and how
# long a swept board waits before the next sweep looks at it - polled, failed
# or idle. It leases boards whose origin is `DIRECTORY_ORIGIN`.
SWEEP_SCOPE = "all"
DIRECTORY_RECHECK = timedelta(hours=24)


# --- who is interested ------------------------------------------------------------------------


@dataclass
class Interest:
    search: HunterSearch
    user: User
    profile: Optional[HunterProfile]
    criteria: SearchCriteria


async def staff_searches(db, user_id=None) -> list[Interest]:
    """Unpaused searches of active, undeleted users holding Hunter whose Hunter
    profile is neither paused nor suspended (a user without one yet is
    neither) and whose stored criteria parse. Ordered oldest search first, so
    a job that two searches match is credited to the older one."""
    query = (
        select(HunterSearch, User, HunterProfile)
        .join(User, User.id == HunterSearch.user_id)
        .outerjoin(HunterProfile, HunterProfile.user_id == HunterSearch.user_id)
        .where(HunterSearch.paused_at.is_(None), User.is_active.is_(True), User.deleted_at.is_(None))
        .order_by(HunterSearch.created_at, HunterSearch.id)
    )
    if user_id is not None:
        query = query.where(HunterSearch.user_id == user_id)
    rows = (await db.execute(query)).all()
    found = []
    for search, user, profile in rows:
        if not has_permission(user, Permission.HUNTER):
            continue
        if profile is not None and (
            profile.paused_at is not None
            or profile.admin_suspended_at is not None
            or profile.job_checking_enabled is False
        ):
            continue
        try:
            criteria = SearchCriteria(**(search.criteria or {}))
        except ValueError:
            continue
        found.append(Interest(search, user, profile, criteria))
    return found


async def interests(db, user_id=None) -> list[Interest]:
    """The `staff_searches` that poll boards: the ones that list a board, or
    whose scope is `known` or `all`."""
    return [
        i for i in await staff_searches(db, user_id) if i.criteria.boards or i.criteria.scope in FOLLOWING_SCOPES
    ]


def names_board(criteria: SearchCriteria, board: HunterBoard) -> bool:
    if board.site is not None:
        return False  # a search lists form-vendor boards only
    key = board_key(board.ats, board.region, board.board_token)
    return any(board_key(item.ats, item.region, item.token) == key for item in criteria.boards)


def wants_board(interest: Interest, board: HunterBoard, followers: set) -> bool:
    """R24: the search lists the board, or its scope is `known`/`all` and its
    owner follows the board unmuted (`followers`, from `followers_of`)."""
    if names_board(interest.criteria, board):
        return True
    return interest.criteria.scope in FOLLOWING_SCOPES and interest.user.id in followers


async def followers_of(db, board_id, user_id=None) -> set:
    """The users who follow the board unmuted."""
    query = select(HunterUserBoard.user_id).where(
        HunterUserBoard.board_id == board_id, HunterUserBoard.muted_at.is_(None)
    )
    if user_id is not None:
        query = query.where(HunterUserBoard.user_id == user_id)
    return set((await db.execute(query)).scalars().all())


async def muted_by(db, board_id, user_id=None) -> set:
    """The users who muted the board (R32: a sweep never polls for them)."""
    query = select(HunterUserBoard.user_id).where(
        HunterUserBoard.board_id == board_id, HunterUserBoard.muted_at.is_not(None)
    )
    if user_id is not None:
        query = query.where(HunterUserBoard.user_id == user_id)
    return set((await db.execute(query)).scalars().all())


async def register_boards(db, found: list[Interest], now: datetime) -> int:
    """A `boards` row for every board a search names, and a `user_boards` row
    (`origin='search'`) for its owner (R24); returns how many boards were new."""
    wanted: dict[tuple[str, str, str], str] = {}
    for interest in found:
        for item in interest.criteria.boards:
            wanted.setdefault(board_key(item.ats, item.region, item.token), item.token)
    if not wanted:
        return 0

    async def ids() -> dict:
        rows = (
            await db.execute(
                select(HunterBoard.id, HunterBoard.ats, HunterBoard.region, HunterBoard.board_token).where(
                    HunterBoard.ats.in_({ats for ats, _, _ in wanted}), HunterBoard.site.is_(None)
                )
            )
        ).all()
        return {board_key(ats, region, token): board_id for board_id, ats, region, token in rows}

    existing = await ids()
    missing = [(key, token) for key, token in wanted.items() if key not in existing]
    for (ats, region, _), token in missing:
        # Targetless: either partial unique index on `boards` (R26) makes a racing insert a no-op.
        await db.execute(
            dialect_insert(db)(HunterBoard)
            .values(
                id=uuid.uuid4(), ats=ats, region=region, board_token=token, company_name=token,
                company_key=links.company_key(token), next_poll_at=now, consecutive_failures=0,
                origin="search", created_at=now, updated_at=now,
            )
            .on_conflict_do_nothing()
        )
    if missing:
        existing = await ids()
    pairs = {
        (interest.user.id, existing[key])
        for interest in found
        for item in interest.criteria.boards
        if (key := board_key(item.ats, item.region, item.token)) in existing
    }
    if pairs:
        followed = {
            (user_id, board_id)
            for user_id, board_id in (
                await db.execute(
                    select(HunterUserBoard.user_id, HunterUserBoard.board_id).where(
                        HunterUserBoard.user_id.in_({user_id for user_id, _ in pairs})
                    )
                )
            ).all()
        }
        for user_id, board_id in sorted(pairs - followed, key=str):
            await board_registry.follow(db, user_id, board_id, "search", now=now)
    await db.commit()
    return len(missing)


async def lease_due(db, now: datetime, limit: int = BOARDS_PER_PASS) -> list:
    """Claim up to `limit` due boards somebody follows unmuted (R24); returns
    their ids. A Workday board waits while its search is switched off (R28)."""
    free = or_(HunterBoard.lease_until.is_(None), HunterBoard.lease_until < now)
    watched = exists().where(HunterUserBoard.board_id == HunterBoard.id, HunterUserBoard.muted_at.is_(None))
    conditions = [
        HunterBoard.disabled_at.is_(None),
        or_(HunterBoard.next_poll_at.is_(None), HunterBoard.next_poll_at <= now),
        free,
        watched,
    ]
    if not settings.HUNTER_WORKDAY_DISCOVERY_ENABLED:
        conditions.append(HunterBoard.ats != board_registry.WORKDAY)
    query = (
        select(HunterBoard.id)
        .where(*conditions)
        .order_by(HunterBoard.next_poll_at, HunterBoard.id)
        .limit(limit)
    )
    if db.get_bind().dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    claimed = []
    for board_id in (await db.execute(query)).scalars().all():
        result = await db.execute(
            update(HunterBoard)
            .where(HunterBoard.id == board_id, free)
            .values(lease_until=now + LEASE)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount == 1:
            claimed.append(board_id)
    await db.commit()
    return claimed


def directory_budget() -> int:
    """Directory boards one pass may sweep: `ceil(per_hour x interval / 3600)`,
    0 while the sweep is off (R32)."""
    per_hour = max(0, settings.HUNTER_DIRECTORY_SWEEP_PER_HOUR)
    if per_hour == 0:
        return 0
    return math.ceil(per_hour * settings.HUNTER_DISCOVERY_INTERVAL_SECONDS / 3600)


async def lease_directory(db, now: datetime, limit: int) -> list:
    """Claim up to `limit` directory boards for the sweep (R32), as `lease_due`
    claims followed ones; returns their ids. A board somebody follows unmuted
    is `lease_due`'s, so it is left out, as are disabled, leased and backing-off
    boards, boards polled in the last `DIRECTORY_RECHECK`, and Workday sites
    while their search is switched off. Never-polled boards come first, then
    the longest unpolled."""
    if limit <= 0:
        return []
    free = or_(HunterBoard.lease_until.is_(None), HunterBoard.lease_until < now)
    watched = exists().where(HunterUserBoard.board_id == HunterBoard.id, HunterUserBoard.muted_at.is_(None))
    conditions = [
        HunterBoard.origin == DIRECTORY_ORIGIN,
        HunterBoard.disabled_at.is_(None),
        or_(HunterBoard.last_polled_at.is_(None), HunterBoard.last_polled_at < now - DIRECTORY_RECHECK),
        or_(HunterBoard.next_poll_at.is_(None), HunterBoard.next_poll_at <= now),
        free,
        ~watched,
    ]
    if not settings.HUNTER_WORKDAY_DISCOVERY_ENABLED:
        conditions.append(HunterBoard.ats != board_registry.WORKDAY)
    query = (
        select(HunterBoard.id)
        .where(*conditions)
        # NULLS FIRST is spelled out: PostgreSQL sorts NULL last by default, SQLite first.
        .order_by(HunterBoard.last_polled_at.asc().nulls_first(), HunterBoard.id)
        .limit(limit)
    )
    if db.get_bind().dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    claimed = []
    for board_id in (await db.execute(query)).scalars().all():
        result = await db.execute(
            update(HunterBoard)
            .where(HunterBoard.id == board_id, free)
            .values(lease_until=now + LEASE)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount == 1:
            claimed.append(board_id)
    await db.commit()
    return claimed


# --- the vendors' list APIs --------------------------------------------------------------------


def list_url(board: HunterBoard) -> str:
    """The public list endpoint. The token is re-checked against the schema's
    pattern, so a row written by hand still names only a path segment."""
    token = board.board_token or ""
    if not re.fullmatch(BOARD_TOKEN_PATTERN, token):
        raise FetchRefused("bad_board_token")
    segment = quote(token, safe="")
    if board.ats == "greenhouse":
        return f"https://boards-api.greenhouse.io/v1/boards/{segment}/jobs?content=true"
    if board.ats == "lever":
        host = "api.eu.lever.co" if board.region == "eu" else "api.lever.co"
        return f"https://{host}/v0/postings/{segment}?mode=json"
    if board.ats == "ashby":
        return f"https://api.ashbyhq.com/posting-api/job-board/{segment}?includeCompensation=true"
    raise FetchRefused("unknown_ats")


@dataclass
class Listed:
    """One job from a list payload."""

    link: links.ParsedLink
    description: postings.JobDescription
    apply_url: str
    posted_at: Optional[datetime] = None
    company: Optional[str] = None


def _when(value: Any) -> Optional[datetime]:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            return datetime.fromtimestamp(value / 1000, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str) and value:
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    return None


def _https(url: Any, fallback: str) -> str:
    return url if isinstance(url, str) and url.startswith("https://") and len(url) <= 2048 else fallback


def _ashby_salary(job: dict) -> tuple[Any, Any, Optional[str]]:
    for part in ((job.get("compensation") or {}).get("summaryComponents") or []):
        if (
            isinstance(part, dict) and str(part.get("compensationType", "")).lower() == "salary"
            and postings.annual(part.get("interval"))
        ):
            return postings._money(part.get("minValue")), postings._money(part.get("maxValue")), part.get("currencyCode")
    return None, None, None


# What one malformed job can raise while it is read. It is skipped; the rest of the
# board is still read (a hostile or broken entry must not cost every user the board).
_BAD_JOB = (TypeError, AttributeError, ValueError, KeyError)


def _jobs_of(data: Any) -> list:
    """The `jobs` list of a Greenhouse or Ashby payload. A payload of another
    shape is an error, not an empty board: reading it as empty would close every
    posting the board has."""
    jobs = data.get("jobs") if isinstance(data, dict) else None
    if not isinstance(jobs, list):
        raise ValueError("payload is not a job list")
    return jobs


def _greenhouse(board: HunterBoard, data: Any) -> list[Listed]:
    host = "boards.greenhouse.io"
    found = []
    for job in _jobs_of(data):
        if not isinstance(job, dict) or not str(job.get("id", "")).isdigit():
            continue
        try:
            link = links.classify(f"https://{host}/{board.board_token}/jobs/{job['id']}")
            description = postings._from_greenhouse(job)
            # The vendor's own form, not `absolute_url` - often the employer's
            # careers page embedding it, which no executor automates (R15).
            found.append(Listed(
                link, description, board_registry.vendor_apply_url(link),
                _when(job.get("first_published") or job.get("updated_at")),
                job.get("company_name") if isinstance(job.get("company_name"), str) else None,
            ))
        except _BAD_JOB:
            continue
    return found


def _lever(board: HunterBoard, data: Any) -> list[Listed]:
    host = "jobs.eu.lever.co" if board.region == "eu" else "jobs.lever.co"
    if not isinstance(data, list):
        raise ValueError("payload is not a job list")
    found = []
    for job in data:
        if not isinstance(job, dict):
            continue
        try:
            link = links.classify(f"https://{host}/{board.board_token}/{job.get('id', '')}")
            if link.external_id is None:
                continue
            found.append(Listed(
                link, postings._from_lever(job),
                _https(job.get("applyUrl") or job.get("hostedUrl"), link.canonical_url),
                _when(job.get("createdAt")),
            ))
        except _BAD_JOB:
            continue
    return found


def _ashby(board: HunterBoard, data: Any) -> list[Listed]:
    found = []
    for job in _jobs_of(data):
        if not isinstance(job, dict) or job.get("isListed") is False:
            continue
        try:
            link = links.classify(f"https://jobs.ashbyhq.com/{board.board_token}/{job.get('id', '')}")
            if link.external_id is None:
                continue
            description = postings._from_ashby({"jobs": [job]}, link.external_id)
            if description is None:
                continue
            description.salary_min, description.salary_max, description.salary_currency = _ashby_salary(job)
            found.append(Listed(
                link, description, _https(job.get("applyUrl") or job.get("jobUrl"), link.canonical_url),
                _when(job.get("publishedAt")),
            ))
        except _BAD_JOB:
            continue
    return found


PARSERS = {"greenhouse": _greenhouse, "lever": _lever, "ashby": _ashby}


def parse_listing(board: HunterBoard, data: Any) -> list[Listed]:
    """Every job in a vendor's list payload. A malformed entry is skipped."""
    return PARSERS[board.ats](board, data)


# --- the criteria matcher ----------------------------------------------------------------------


def _phrase(text: str, phrase: str) -> bool:
    return re.search(r"(?<![a-z0-9])" + re.escape(phrase.lower()) + r"(?![a-z0-9])", text) is not None


def matches(criteria: SearchCriteria, job: Listed) -> bool:
    """Whether a listed job fits a search. Every constraint the search sets
    must hold; a fact the payload does not state (no location, no workplace,
    no employment type) never rules a job out. Salary is left to
    `filters.evaluate`, so a job under the floor is shown as
    `filtered_out (salary_below_min)` rather than silently dropped."""
    description = job.description
    title = (description.title or "").lower()
    text = f"{title}\n{(description.jd_text or '').lower()}"
    if criteria.roles:
        words = fit._title_words(title)
        if not any(fit._title_words(role) and fit._title_words(role) <= words for role in criteria.roles):
            return False
    if criteria.keywords and not any(_phrase(text, keyword) for keyword in criteria.keywords):
        return False
    if any(_phrase(text, keyword) for keyword in criteria.exclude_keywords):
        return False
    workplace = postings.workplace_of(description)
    if criteria.workplace_types and workplace and workplace not in criteria.workplace_types:
        return False
    if criteria.locations and description.locations:
        places = " | ".join(description.locations).lower()
        wants_remote = "remote" in criteria.workplace_types or any(p.lower() == "remote" for p in criteria.locations)
        if not any(_phrase(places, place) for place in criteria.locations) and not (
            wants_remote and workplace == "remote"
        ):
            return False
    employment = postings.employment_kind(description.employment_type)
    if criteria.employment_types and employment and employment not in criteria.employment_types:
        return False
    if criteria.seniority and (fit.seniority_of(title) or "mid") not in criteria.seniority:
        return False
    return True


def filter_criteria(criteria: SearchCriteria, job: Listed) -> dict:
    """The mapping `filters.evaluate` reads. A salary floor in one currency
    says nothing about a range in another, so it is dropped then."""
    values = criteria.model_dump(mode="json")
    currency = (job.description.salary_currency or "").upper()
    if criteria.salary_currency and currency and currency != criteria.salary_currency:
        values["min_salary"] = None
    return values


# --- one board --------------------------------------------------------------------------------


def backoff(previous_failures: int) -> timedelta:
    """`min(6 h x 2^n, 24 h)`, n the failures before this one."""
    return min(BACKOFF_BASE * (2 ** min(previous_failures, 8)), BACKOFF_CAP)


def day_start(profile: Optional[HunterProfile], now: datetime) -> datetime:
    """Midnight of the user's local day, in UTC."""
    if profile is None:
        zone = timezone.utc
        day = now.astimezone(zone).date()
    else:
        zone = pace.zone(profile.pace_timezone)
        day = budget.local_day(profile, now)
    return datetime.combine(day, time(0), tzinfo=zone).astimezone(timezone.utc)


async def _failed(db, board: HunterBoard, now: datetime, reason: str, status: Optional[int] = None) -> str:
    previous = board.consecutive_failures or 0
    board.consecutive_failures = previous + 1
    board.last_polled_at = now
    board.last_http_status = status
    board.next_poll_at = now + backoff(previous)
    board.lease_until = None
    if board.consecutive_failures >= MAX_FAILURES:
        board.disabled_at = now
    await db.commit()
    logger.warning(
        "hunter_discovery_board_failed", ats=board.ats, board=board.board_token, reason=reason, status=status,
        failures=board.consecutive_failures, disabled=board.disabled_at is not None,
    )
    return "disabled" if board.disabled_at is not None else "failed"


def _fresh_interest(board: HunterBoard, interested: list[Interest]) -> bool:
    """A search created or edited since the last poll has not seen the
    listing yet, so a 304 would hide it: such a poll is unconditional."""
    polled = as_utc(board.last_polled_at)
    if polled is None:
        return True
    return any((as_utc(i.search.updated_at) or as_utc(i.search.created_at) or polled) > polled for i in interested)


async def _interested(db, board: HunterBoard, user_id=None, *, sweep: bool = False) -> list[Interest]:
    """The interests that poll `board` (R24), of every user or of `user_id`.
    In a directory sweep (R32), every `scope='all'` search is interested as
    well, and an owner who muted the board is not, even for a search that
    lists it: the mute is why nobody's follow put the board in `lease_due`."""
    followers = await followers_of(db, board.id, user_id)
    found = await interests(db, user_id)
    if not sweep:
        return [i for i in found if wants_board(i, board, followers)]
    muted = await muted_by(db, board.id, user_id)
    return [
        i for i in found
        if i.user.id not in muted and (wants_board(i, board, followers) or i.criteria.scope == SWEEP_SCOPE)
    ]


async def _idle(db, board: HunterBoard, now: datetime, *, sweep: bool = False) -> str:
    # A swept board nobody wants (every `all` owner muted it) waits for the next
    # day's sweep, so it cannot take a share of every pass's budget.
    board.next_poll_at = now + (DIRECTORY_RECHECK if sweep else IDLE_RECHECK)
    board.lease_until = None
    await db.commit()
    return "idle"


async def poll_board(
    session_factory: Callable, board_id, now: datetime, *, transport=None, resolver=None, sweep: bool = False
) -> str:
    """Poll one leased board. Returns an outcome word for the pass's tally.
    No transaction is open while the vendor is asked (R25): the reads are
    committed first, and `expire_on_commit=False` keeps `board` readable.
    `sweep` marks a directory board the sweep leased (R32)."""
    async with session_factory() as db:
        ats = await db.scalar(select(HunterBoard.ats).where(HunterBoard.id == board_id))
    if ats is None:
        return "gone"
    if ats == board_registry.WORKDAY:
        return await poll_workday(session_factory, board_id, now, transport=transport, resolver=resolver, sweep=sweep)
    return await _poll_list(session_factory, board_id, now, transport=transport, resolver=resolver, sweep=sweep)


async def _poll_list(
    session_factory: Callable, board_id, now: datetime, *, transport=None, resolver=None, sweep: bool = False
) -> str:
    """A form vendor's board: one conditional GET of its list API."""
    async with session_factory() as db:
        board = await db.get(HunterBoard, board_id)
        if board is None:
            return "gone"
        interested = await _interested(db, board, sweep=sweep)
        if not interested:
            return await _idle(db, board, now, sweep=sweep)
        interval = timedelta(minutes=min(i.search.poll_interval_minutes for i in interested))
        conditional = None
        if not _fresh_interest(board, interested):
            conditional = {"If-None-Match": board.etag, "If-Modified-Since": board.last_modified}
        await db.commit()
        try:
            url = list_url(board)
            result = await guarded_get(
                url, transport=transport, resolver=resolver, accept="application/json", conditional=conditional
            )
        except (FetchRefused, FetchFailed) as exc:
            return await _failed(db, board, now, exc.reason, getattr(exc, "status", None))
        if result.status == 304:
            board.last_polled_at = now
            board.last_http_status = 304
            board.consecutive_failures = 0
            board.next_poll_at = now + interval
            board.lease_until = None
            # Everything still listed was seen just now.
            await db.execute(
                update(HunterPosting)
                .where(
                    HunterPosting.board_id == board.id,
                    or_(HunterPosting.closed_at.is_(None), HunterPosting.last_seen_at > HunterPosting.closed_at),
                )
                .values(last_seen_at=now)
                .execution_options(synchronize_session=False)
            )
            await db.commit()
            return "not_modified"
        if result.status != 200:
            return await _failed(db, board, now, "http_status", result.status)
        try:
            listed = parse_listing(board, json.loads(result.body.decode("utf-8", "replace")))
        except (ValueError, RecursionError):
            return await _failed(db, board, now, "bad_payload", result.status)
        company = next((job.company for job in listed if isinstance(job.company, str) and job.company), None)
        if company:
            board.company_name = company[:200]
            board.company_key = links.company_key(company)
        # A validator wider than its column is no validator: the next poll is unconditional.
        board.etag = result.etag if result.etag and len(result.etag) <= BOARD_ETAG_CHARS else None
        board.last_modified = (
            result.last_modified if result.last_modified and len(result.last_modified) <= BOARD_LAST_MODIFIED_CHARS
            else None
        )
        board.last_polled_at = now
        board.last_http_status = 200
        board.consecutive_failures = 0
        board.next_poll_at = now + interval
        board.lease_until = None
        await db.commit()
        logger.info("hunter_discovery_board_polled", ats=board.ats, board=board.board_token, jobs=len(listed),
                    url=loggable(url))

        ats, token = board.ats, board.board_token
        user_ids = list(dict.fromkeys(interest.user.id for interest in interested))

    listed_ids = {job.link.external_id for job in listed[:MAX_LISTED_IDS]}
    considered = listed[:MAX_POSTINGS_PER_POLL]
    # Each user in a session of their own: a failure rolls back only theirs.
    unfinished = False
    for user_id in user_ids:
        try:
            async with session_factory() as db:
                board = await db.get(HunterBoard, board_id)
                mine = await _interested(db, board, user_id, sweep=sweep)
                if mine:
                    progress: dict = {}
                    await apply_listing(db, board, mine, considered, listed_ids, now, progress, sweep=sweep)
                    unfinished = unfinished or bool(progress.get("capped"))
        except Exception as exc:  # noqa: BLE001 - one user must not stop the board
            unfinished = True
            logger.error("hunter_discovery_user_failed", ats=ats, board=token, user_id=str(user_id),
                         error=type(exc).__name__)
    if unfinished:
        # Someone's side of this listing did not finish (the daily cap, a failed
        # write). A 304 on the next poll would hide what they have not seen yet, so
        # forget the validators: the next poll is a full one.
        async with session_factory() as db:
            await db.execute(
                update(HunterBoard).where(HunterBoard.id == board_id)
                .values(etag=None, last_modified=None).execution_options(synchronize_session=False)
            )
            await db.commit()
    return "polled"


async def _caps(db, mine: list[Interest], now: datetime) -> tuple[int, dict[Any, Optional[int]]]:
    """How many new postings the user may still get today, and how many each
    of their searches may (None: no per-search cap)."""
    user, profile = mine[0].user, mine[0].profile
    since = day_start(profile, now)
    operator_remaining = settings.HUNTER_DISCOVERY_MAX_NEW_PER_DAY - await postings.discovered_since(
        db, user.id, since
    )
    searches_cap = (
        10
        if profile is None or profile.jobs_per_day_searches is None
        else profile.jobs_per_day_searches
    )
    searches_remaining = searches_cap - await postings.discovered_since(
        db, user.id, since, kinds=postings.SEARCH_KINDS
    )
    search_left: dict[Any, Optional[int]] = {}
    for i in mine:
        sid = i.search.id
        if sid not in search_left:
            if i.search.max_new_per_day is not None:
                used = await postings.discovered_since(
                    db, user.id, since, kinds=postings.SEARCH_KINDS, search_id=sid
                )
                search_left[sid] = max(0, i.search.max_new_per_day - used)
            else:
                search_left[sid] = None
    return min(operator_remaining, searches_remaining), search_left


def _open_search(mine: list[Interest], search_left: dict, criteria_of: Callable, job: "Listed") -> Optional[Interest]:
    """The oldest of the user's searches with room left today that `job` fits."""
    return next(
        (
            i for i in mine
            if (search_left[i.search.id] is None or search_left[i.search.id] > 0) and matches(criteria_of(i), job)
        ),
        None,
    )


async def _mark_matched(db, user_id, matched: set, now: datetime) -> None:
    if matched:
        # `updated_at` is kept as it was: it marks the user's own edits, which
        # `_fresh_interest` reads, not the poller's bookkeeping.
        await db.execute(
            update(HunterSearch)
            .where(HunterSearch.id.in_(matched), HunterSearch.user_id == user_id)
            .values(last_matched_at=now, updated_at=HunterSearch.updated_at)
            .execution_options(synchronize_session=False)
        )


def _board_origin(sweep: bool) -> str:
    """How a user who gets an application from the board comes to follow it:
    `postings.ingest_discovered` harvests the board in the same transaction.
    From a sweep that is `directory_match` (R32). An existing row, muted or
    not, is left as it is (`board_registry.follow` is a no-op on a repeat)."""
    return "directory_match" if sweep else "search"


async def apply_listing(
    db, board: HunterBoard, mine: list[Interest], considered: list[Listed], listed_ids: set, now: datetime,
    progress: Optional[dict] = None, *, sweep: bool = False,
) -> int:
    """One user's side of a 200: closures, relistings, new postings. Returns
    how many applications were created. `progress["capped"]` is set when the
    daily cap stopped it before the end of the listing. In a sweep, a user it
    creates an application for follows the board (`_board_origin`)."""
    user = mine[0].user
    known = {
        posting.external_id: posting
        for posting in (
            await db.execute(
                select(HunterPosting).where(HunterPosting.user_id == user.id, HunterPosting.board_id == board.id)
            )
        ).scalars().all()
    }
    for external_id, posting in known.items():
        if external_id not in listed_ids:
            if posting.closed_at is None:
                posting.closed_at = now
            continue
        closed, seen = as_utc(posting.closed_at), as_utc(posting.last_seen_at)
        relisted = closed is not None and (seen is None or seen <= closed)
        posting.last_seen_at = now
        if relisted:
            await postings.label_ghost(db, posting, now=now)

    remaining, search_left = await _caps(db, mine, now)

    created = 0
    matched = set()
    for job in considered:
        if job.link.external_id in known:
            continue
        interest = _open_search(mine, search_left, lambda i: i.criteria, job)
        if interest is None:
            continue
        other = (
            await db.execute(
                select(HunterPosting).where(
                    HunterPosting.user_id == user.id, HunterPosting.canonical_key == job.link.canonical_key
                )
            )
        ).scalar_one_or_none()
        if other is not None:
            # Pasted or alerted earlier: now tracked on this board as well.
            other.last_seen_at = now
            if other.board_id is None:
                other.board_id = board.id
            continue
        if remaining <= 0:
            logger.info("hunter_discovery_daily_cap", user_id=str(user.id), ats=board.ats, board=board.board_token)
            if progress is not None:
                progress["capped"] = True
            break
        application = await postings.ingest_discovered(
            db, user, job.link, job.description, search=interest.search, board=board,
            criteria=filter_criteria(interest.criteria, job), apply_url=job.apply_url, posted_at=job.posted_at,
            now=now, board_origin=_board_origin(sweep),
        )
        if application is not None:
            created += 1
            remaining -= 1
            if search_left[interest.search.id] is not None:
                search_left[interest.search.id] -= 1
            matched.add(interest.search.id)
    await _mark_matched(db, user.id, matched, now)
    await db.commit()
    return created


# --- Workday career sites (spec 2026-10-28, R26-R28) ------------------------------------------

WORKDAY_PAGE_SIZE = 20
WORKDAY_SEARCH_TEXT_CHARS = 100
WORKDAY_EXTERNAL_PATH_CHARS = 500


def workday_search_url(board: HunterBoard) -> str:
    """A Workday site's public job search. Tenant, site and host are checked
    again here, so a row written by hand still names only path segments on a
    Workday host (`fetch.guarded_post_json` checks the result once more)."""
    tenant, site, host = board.board_token or "", board.site or "", (board.host or "").lower()
    if not (re.fullmatch(board_registry.WORKDAY_SEGMENT, tenant) and re.fullmatch(board_registry.WORKDAY_SEGMENT, site)):
        raise FetchRefused("bad_board_token")
    if not any(host.endswith(suffix) and len(host) > len(suffix) for suffix in fetch.WORKDAY_HOSTS):
        raise FetchRefused("host_not_allowed")
    return f"https://{host}/wday/cxs/{tenant}/{site}/jobs"


def workday_search_text(criteria: SearchCriteria) -> str:
    """The search's roles, space-joined, at most 100 characters (R28)."""
    return " ".join(criteria.roles)[:WORKDAY_SEARCH_TEXT_CHARS].strip()


def workday_body(search_text: str, offset: int) -> dict:
    return {"appliedFacets": {}, "limit": WORKDAY_PAGE_SIZE, "offset": offset, "searchText": search_text}


def workday_job_url(board: HunterBoard, external_path: Any) -> Optional[str]:
    """The job's page, from the site and the result's `externalPath`."""
    if not isinstance(external_path, str) or len(external_path) > WORKDAY_EXTERNAL_PATH_CHARS:
        return None
    if not external_path.startswith("/job/") or any(mark in external_path for mark in ("?", "#", "\\", "..")):
        return None
    host = (board.host or "").lower()
    if host.endswith(".myworkdaysite.com"):
        return f"https://{host}/recruiting/{board.board_token}/{board.site}{external_path}"
    return f"https://{host}/{board.site}{external_path}"


# "3 Locations": Workday's summary of a multi-site job names no place.
_WORKDAY_MANY_PLACES = re.compile(r"^\d+\s+locations?$", re.I)


def parse_workday(board: HunterBoard, data: Any) -> tuple[list[Listed], Optional[int], int]:
    """`(jobs, total, entries)` of one search page: `{total, jobPostings:
    [{title, externalPath, locationsText, postedOn}]}`. A job whose URL does
    not classify back to this tenant and site is skipped."""
    jobs = data.get("jobPostings") if isinstance(data, dict) else None
    if not isinstance(jobs, list):
        raise ValueError("payload is not a job list")
    total = data.get("total")
    found = []
    for job in jobs:
        if not isinstance(job, dict) or not isinstance(job.get("title"), str):
            continue
        try:
            url = workday_job_url(board, job.get("externalPath"))
            if url is None:
                continue
            link = links.classify(url)
            if link.target != board_registry.WORKDAY or not link.external_id or (link.board, link.site) != (
                board.board_token, board.site
            ):
                continue
            place = job.get("locationsText")
            known_place = isinstance(place, str) and place.strip() and not _WORKDAY_MANY_PLACES.match(place.strip())
            description = postings.JobDescription(
                title=job["title"][:300], locations=[place.strip()[:200]] if known_place else []
            )
            found.append(Listed(link, description, board_registry.vendor_apply_url(link)))
        except _BAD_JOB:
            continue
    return found, (total if isinstance(total, int) and not isinstance(total, bool) else None), len(jobs)


async def workday_page(
    board: HunterBoard, search_text: str, page: int, *, transport=None, resolver=None
) -> tuple[list[Listed], Optional[int], int]:
    """`parse_workday` of one POST: page `page` of the site's search for
    `search_text`. FetchRefused, FetchFailed or ValueError when it cannot be read."""
    result = await guarded_post_json(
        workday_search_url(board), workday_body(search_text, page * WORKDAY_PAGE_SIZE),
        transport=transport, resolver=resolver,
    )
    if result.status != 200:
        raise FetchFailed("http_status", result.status)
    try:
        return parse_workday(board, json.loads(result.body.decode("utf-8", "replace")))
    except RecursionError:
        raise ValueError("payload too deep") from None


def _workday_more(page: int, first_total: Optional[int], entries: int) -> bool:
    """Whether a page after `page` can hold more. Workday states the total on
    the first page only."""
    end = (page + 1) * WORKDAY_PAGE_SIZE
    return entries >= WORKDAY_PAGE_SIZE and (first_total is None or end < first_total)


async def workday_search(
    board: HunterBoard, search_text: str, *, pages: int, transport=None, resolver=None
) -> list[Listed]:
    """Up to `pages` pages of a Workday site's search for `search_text`.
    FetchRefused, FetchFailed or ValueError when a page cannot be read."""
    found: list[Listed] = []
    first_total: Optional[int] = None
    for page in range(max(0, pages)):
        listed, total, entries = await workday_page(board, search_text, page, transport=transport, resolver=resolver)
        found.extend(listed)
        first_total = total if page == 0 else first_total
        if not _workday_more(page, first_total, entries):
            break
    return found


async def _workday_searches(
    board: HunterBoard, texts: list[str], now: datetime, *, transport=None, resolver=None
) -> tuple[dict[str, Listed], Optional[tuple[str, Optional[int]]]]:
    """One poll's searches of a Workday site: `(listed, failure)`.

    `HUNTER_WORKDAY_MAX_PAGES` is the poll's whole POST budget, shared by its
    distinct texts: page 0 of each text, then page 1 of those with more, and
    so on until it is spent. The sorted texts start at an offset that moves
    every hour (`hour % len(texts)`), so a board with more texts than budget
    reaches each of them over successive polls. A text that fails costs only
    itself; `failure` is the last failure's `(reason, status)` when every
    POST sent failed, else None."""
    ordered = sorted(texts)
    start = int(now.timestamp() // 3600) % len(ordered) if ordered else 0
    queue = [(text, 0, None) for text in ordered[start:] + ordered[:start]]
    budget = max(0, settings.HUNTER_WORKDAY_MAX_PAGES)
    listed: dict[str, Listed] = {}
    succeeded, failure = False, None
    while queue and budget > 0:
        text, page, first_total = queue.pop(0)
        budget -= 1
        try:
            jobs, total, entries = await workday_page(board, text, page, transport=transport, resolver=resolver)
        except (FetchRefused, FetchFailed) as exc:
            failure = (exc.reason, getattr(exc, "status", None))
            continue
        except ValueError:
            failure = ("bad_payload", 200)
            continue
        succeeded = True
        for job in jobs:
            listed.setdefault(job.link.canonical_key, job)
        first_total = total if page == 0 else first_total
        if _workday_more(page, first_total, entries):
            queue.append((text, page + 1, first_total))
    return listed, (None if succeeded else failure)


async def workday_job(link: links.ParsedLink, *, transport=None, resolver=None):
    """`(outcome, description)` from the job's own GET (`_workday_api_url`):
    `ok`, `gone` (404: the only thing that closes a Workday posting, R28) or
    `error`. Only a Workday link on a Workday host is read."""
    host = (urlsplit(link.canonical_url).hostname or "").lower()
    if link.target != board_registry.WORKDAY or not any(
        host.endswith(suffix) and len(host) > len(suffix) for suffix in fetch.WORKDAY_HOSTS
    ):
        return "error", None
    url = postings._workday_api_url(link)
    if not url:
        return "error", None
    try:
        result = await guarded_get(url, transport=transport, resolver=resolver, accept="application/json")
    except (FetchRefused, FetchFailed) as exc:
        logger.info("hunter_discovery_workday_job_failed", url=loggable(url), reason=exc.reason)
        return "error", None
    if result.status == 404:
        return "gone", None
    if result.status != 200:
        return "error", None
    try:
        data = json.loads(result.body.decode("utf-8", "replace"))
        description = postings._from_workday(data) if isinstance(data, dict) else None
        more = (data.get("jobPostingInfo") or {}).get("additionalLocations") if description is not None else None
        if isinstance(more, list):
            description.locations = [*description.locations, *(place for place in more[:19] if isinstance(place, str))]
    except (ValueError, RecursionError, *_BAD_JOB):
        description = None
    return ("ok", description) if description is not None else ("error", None)


def _no_keywords(criteria: SearchCriteria) -> SearchCriteria:
    """A search result carries a title and a place, not the text a keyword is
    looked for in: until the description is read only the rest is matched."""
    return criteria.model_copy(update={"keywords": []})


def _with_listing(description: postings.JobDescription, job: Listed) -> postings.JobDescription:
    """The job's own description, its title and place filled in from the result."""
    description.title = description.title or job.description.title
    description.locations = description.locations or list(job.description.locations)
    if description.jd_text and len(description.jd_text.strip()) >= 100:
        description = postings._finish(description, "ats_api")
    else:
        description.jd_text = None
    return description


@dataclass
class _WorkdayPoll:
    """What one Workday poll shares across its users: the GET budget and the
    answers already fetched, by canonical key."""

    transport: Any
    resolver: Any
    budget: int
    answers: dict

    async def job(self, link: links.ParsedLink):
        key = link.canonical_key
        if key not in self.answers:
            if self.budget <= 0:
                return "skipped", None
            self.budget -= 1
            self.answers[key] = await workday_job(link, transport=self.transport, resolver=self.resolver)
        return self.answers[key]


async def poll_workday(
    session_factory: Callable, board_id, now: datetime, *, transport=None, resolver=None, sweep: bool = False
) -> str:
    """Search one leased Workday career site for each interested search (R28).

    One POST per page, at most `HUNTER_WORKDAY_MAX_PAGES` POSTs a poll,
    shared by its distinct search texts (`_workday_searches`); the poll fails
    only when every POST it sent failed. A new match's description is its own GET, at most
    `HUNTER_WORKDAY_JD_PER_POLL` per poll, shared with re-reading postings the
    results no longer show. A search result is a ranking, not the listing, so
    absence closes nothing: only a posting's own 404 does. Nothing is sent
    while `HUNTER_WORKDAY_DISCOVERY_ENABLED` is off."""
    async with session_factory() as db:
        board = await db.get(HunterBoard, board_id)
        if board is None:
            return "gone"
        if not settings.HUNTER_WORKDAY_DISCOVERY_ENABLED:
            await _idle(db, board, now)
            return "off"
        interested = await _interested(db, board, sweep=sweep)
        if not interested:
            return await _idle(db, board, now, sweep=sweep)
        interval = timedelta(minutes=min(i.search.poll_interval_minutes for i in interested))
        texts = list(dict.fromkeys(workday_search_text(i.criteria) for i in interested))
        user_ids = list(dict.fromkeys(i.user.id for i in interested))
        await db.commit()
        listed, failure = await _workday_searches(board, texts, now, transport=transport, resolver=resolver)
        if failure is not None:
            return await _failed(db, board, now, *failure)
        board.last_polled_at = now
        board.last_http_status = 200
        board.consecutive_failures = 0
        board.next_poll_at = now + interval
        board.lease_until = None
        await db.commit()
        logger.info("hunter_discovery_board_polled", ats=board.ats, board=board.board_token, jobs=len(listed),
                    url=loggable(workday_search_url(board)))
        ats, token = board.ats, board.board_token

    shared = _WorkdayPoll(transport, resolver, max(0, settings.HUNTER_WORKDAY_JD_PER_POLL), {})
    considered = list(listed.values())[:MAX_POSTINGS_PER_POLL]
    for user_id in user_ids:
        try:
            await _workday_user(session_factory, board_id, user_id, considered, now, shared, sweep=sweep)
        except Exception as exc:  # noqa: BLE001 - one user must not stop the board
            logger.error("hunter_discovery_user_failed", ats=ats, board=token, user_id=str(user_id),
                         error=type(exc).__name__)
    return "polled"


async def _workday_user(
    session_factory: Callable, board_id, user_id, considered: list[Listed], now: datetime, shared: _WorkdayPoll,
    *, sweep: bool = False,
) -> int:
    """One user's side of a Workday poll, in three steps so that no
    transaction is open across a job GET (R25): read what is new, fetch, write."""
    listed_keys = {job.link.canonical_key for job in considered}
    async with session_factory() as db:
        board = await db.get(HunterBoard, board_id)
        mine = await _interested(db, board, user_id, sweep=sweep)
        if not mine:
            return 0
        user = mine[0].user
        known = {
            posting.canonical_key: posting
            for posting in (
                await db.execute(
                    select(HunterPosting).where(HunterPosting.user_id == user.id, HunterPosting.board_id == board.id)
                )
            ).scalars().all()
        }
        recheck = []
        for key, posting in known.items():
            if key in listed_keys:
                closed, seen = as_utc(posting.closed_at), as_utc(posting.last_seen_at)
                posting.last_seen_at = now
                if closed is not None and (seen is None or seen <= closed):
                    await postings.label_ghost(db, posting, now=now)
            elif posting.closed_at is None:
                recheck.append(posting)
        unseen = [job for job in considered if job.link.canonical_key not in known]
        elsewhere = {
            posting.canonical_key: posting
            for posting in (
                await db.execute(
                    select(HunterPosting).where(
                        HunterPosting.user_id == user.id,
                        HunterPosting.canonical_key.in_([job.link.canonical_key for job in unseen]),
                    )
                )
            ).scalars().all()
        } if unseen else {}
        remaining, search_left = await _caps(db, mine, now)
        fresh = []
        for job in unseen:
            if _open_search(mine, search_left, lambda i: _no_keywords(i.criteria), job) is None:
                continue
            other = elsewhere.get(job.link.canonical_key)
            if other is not None:
                # Pasted or alerted earlier: now tracked on this board as well.
                other.last_seen_at = now
                if other.board_id is None:
                    other.board_id = board.id
            elif len(fresh) < max(0, remaining):
                fresh.append(job)
        recheck.sort(key=lambda posting: as_utc(posting.last_seen_at) or now)
        stale = [(posting.id, links.classify(posting.canonical_url)) for posting in recheck]
        await db.commit()

    found = [(job, *await shared.job(job.link)) for job in fresh]
    checked = [(posting_id, (await shared.job(link))[0]) for posting_id, link in stale if shared.budget > 0]

    created = 0
    async with session_factory() as db:
        board = await db.get(HunterBoard, board_id)
        mine = await _interested(db, board, user_id, sweep=sweep)
        if not mine:
            return 0
        user = mine[0].user
        # Two statements for the whole recheck, not one per posting.
        gone = [posting_id for posting_id, outcome in checked if outcome == "gone"]
        seen = [posting_id for posting_id, outcome in checked if outcome == "ok"]
        if gone:
            await db.execute(
                update(HunterPosting)
                .where(HunterPosting.id.in_(gone), HunterPosting.user_id == user.id,
                       HunterPosting.closed_at.is_(None))
                .values(closed_at=now).execution_options(synchronize_session=False)
            )
        if seen:
            await db.execute(
                update(HunterPosting).where(HunterPosting.id.in_(seen), HunterPosting.user_id == user.id)
                .values(last_seen_at=now).execution_options(synchronize_session=False)
            )
        remaining, search_left = await _caps(db, mine, now)
        matched = set()
        for job, outcome, description in found:
            if outcome != "ok" or remaining <= 0:
                continue
            full = Listed(job.link, _with_listing(description, job), job.apply_url, job.posted_at)
            interest = _open_search(mine, search_left, lambda i: i.criteria, full)
            if interest is None:
                continue
            other = (
                await db.execute(
                    select(HunterPosting).where(
                        HunterPosting.user_id == user.id, HunterPosting.canonical_key == job.link.canonical_key
                    )
                )
            ).scalar_one_or_none()
            if other is not None:
                # Pasted or alerted earlier: now tracked on this board as well.
                other.last_seen_at = now
                if other.board_id is None:
                    other.board_id = board.id
                continue
            application = await postings.ingest_discovered(
                db, user, job.link, full.description, search=interest.search, board=board,
                criteria=filter_criteria(interest.criteria, full), apply_url=job.apply_url, now=now,
                board_origin=_board_origin(sweep),
            )
            if application is not None:
                created += 1
                remaining -= 1
                if search_left[interest.search.id] is not None:
                    search_left[interest.search.id] -= 1
                matched.add(interest.search.id)
        await _mark_matched(db, user.id, matched, now)
        await db.commit()
    return created


# --- the pass and the loop ---------------------------------------------------------------------


async def _sweep_later(session_factory: Callable, board_id, now: datetime) -> None:
    """A swept board whose poll raised waits for the next day's sweep, as an
    idle one does: never polled, it would otherwise head the queue each pass."""
    try:
        async with session_factory() as db:
            await db.execute(
                update(HunterBoard).where(HunterBoard.id == board_id)
                .values(next_poll_at=now + DIRECTORY_RECHECK, lease_until=None)
                .execution_options(synchronize_session=False)
            )
            await db.commit()
    except Exception as exc:  # noqa: BLE001 - the lease runs out by itself
        logger.error("hunter_discovery_sweep_defer_failed", board_id=str(board_id), error=type(exc).__name__)


async def run_pass(session_factory: Callable, now: Optional[datetime] = None, transport=None, resolver=None) -> dict:
    """One discovery pass over the boards that are due, then the directory
    sweep's share (R32). Returns a tally of outcomes (`polled`,
    `not_modified`, `failed`, ...; a swept board's as `directory_<outcome>`)
    for tests and logs."""
    now = now or utcnow()
    async with session_factory() as db:
        found = await interests(db)
        await register_boards(db, found, now)
        due = await lease_due(db, now)
        swept = []
        budget = directory_budget()
        if budget > 0 and any(i.criteria.scope == SWEEP_SCOPE for i in found):
            swept = await lease_directory(db, now, budget)
    tally: dict[str, int] = {}
    slots = asyncio.Semaphore(POLL_CONCURRENCY)

    async def poll(board_id, sweep: bool = False) -> None:
        # Each board in sessions of its own (`poll_board`): an AsyncSession is
        # never shared between these tasks (R25).
        async with slots:
            try:
                outcome = await poll_board(
                    session_factory, board_id, now, transport=transport, resolver=resolver, sweep=sweep
                )
            except Exception as exc:  # noqa: BLE001 - one board must not stop the pass
                outcome = "error"
                logger.error("hunter_discovery_board_error", board_id=str(board_id), error=type(exc).__name__)
                if sweep:
                    await _sweep_later(session_factory, board_id, now)
        key = f"directory_{outcome}" if sweep else outcome
        tally[key] = tally.get(key, 0) + 1

    async with asyncio.TaskGroup() as group:
        for board_id in due:
            group.create_task(poll(board_id))
        for board_id in swept:
            group.create_task(poll(board_id, sweep=True))
    try:
        # The paid keyword search (spec 2026-10-28, R33-R35), before the match,
        # so a LinkedIn job it finds is looked up on the employer's ATS this pass.
        from server.services.hunter import job_search_api

        searched = await job_search_api.run(session_factory, now, transport=transport, resolver=resolver)
        for outcome, count in searched.items():
            key = f"search_api_{outcome}"
            tally[key] = tally.get(key, 0) + count
    except Exception as exc:  # noqa: BLE001 - one bad search pass must not fail the pass
        logger.error("hunter_discovery_search_api_error", error=type(exc).__name__)
    try:
        # After the polls, so a twin listed this pass is found (spec 2026-10-28, R8);
        # before enrichment, so a matched job is never sent to LinkedIn for its text.
        from server.services.hunter import employer_match

        matched = await employer_match.run(session_factory, now, transport=transport, resolver=resolver)
        for outcome, count in matched.items():
            key = f"employer_{outcome}"
            tally[key] = tally.get(key, 0) + count
    except Exception as exc:  # noqa: BLE001 - one bad match pass must not fail the pass
        logger.error("hunter_discovery_employer_match_error", error=type(exc).__name__)
    try:
        from server.services.hunter import enrichment as enrichment_service

        await enrichment_service.auto_enrich_sweep(session_factory, transport=transport, resolver=resolver)
    except Exception as exc:  # noqa: BLE001 - one bad sweep must not fail the pass
        logger.error("hunter_discovery_auto_enrich_error", error=type(exc).__name__)
    return tally


async def run_discovery(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan; skipped under TESTING."""
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    while True:
        try:
            await run_pass(factory)
        except Exception as exc:  # noqa: BLE001 - one bad pass must not end the loop
            logger.error("hunter_discovery_pass_failed", error=type(exc).__name__)
        await asyncio.sleep(settings.HUNTER_DISCOVERY_INTERVAL_SECONDS)


# --- the API's side (R79) ----------------------------------------------------------------------


async def boards_for(db, criteria: SearchCriteria) -> list[HunterBoard]:
    keys = {board_key(item.ats, item.region, item.token) for item in criteria.boards}
    if not keys:
        return []
    rows = (
        await db.execute(
            select(HunterBoard).where(
                or_(*[
                    and_(HunterBoard.ats == ats, HunterBoard.region == region)
                    for ats, region in {(ats, region) for ats, region, _ in keys}
                ])
            )
        )
    ).scalars().all()
    return [row for row in rows if board_key(row.ats, row.region, row.board_token) in keys]


# `audit_events.event_type` of a poll-now request; its row is also the
# timestamp the 10-minute spacing reads (R79).
POLL_NOW_EVENT = "hunter_discovery_poll_now"
POLL_NOW_SPACING = timedelta(minutes=10)


def last_error(boards: list[HunterBoard]) -> Optional[str]:
    """A code for the worst state among a search's boards, or None."""
    if any(board.disabled_at is not None for board in boards):
        return "board_disabled"
    failing = [board for board in boards if (board.consecutive_failures or 0) > 0]
    if not failing:
        return None
    return "board_http_error" if any(board.last_http_status for board in failing) else "board_unreachable"


async def status(db, user: User) -> DiscoveryStatusOut:
    now = utcnow()
    rows = (
        await db.execute(select(HunterSearch).where(HunterSearch.user_id == user.id).order_by(HunterSearch.name))
    ).scalars().all()
    found = dict(
        (
            await db.execute(
                select(HunterPosting.search_id, func.count())
                .where(
                    HunterPosting.user_id == user.id,
                    HunterPosting.source_kind.in_(postings.SEARCH_KINDS),
                    HunterPosting.created_at >= now - timedelta(hours=24),
                )
                .group_by(HunterPosting.search_id)
            )
        ).all()
    )
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user.id))).scalar_one_or_none()
    since = day_start(profile, now)
    found_today_map = dict(
        (
            await db.execute(
                select(HunterPosting.search_id, func.count())
                .where(
                    HunterPosting.user_id == user.id,
                    HunterPosting.source_kind.in_(postings.SEARCH_KINDS),
                    HunterPosting.created_at >= since,
                )
                .group_by(HunterPosting.search_id)
            )
        ).all()
    )
    items = []
    for search in rows:
        try:
            criteria = SearchCriteria(**(search.criteria or {}))
        except ValueError:
            criteria = SearchCriteria()
        boards = await boards_for(db, criteria)
        live = [board for board in boards if board.disabled_at is None]
        polled = [as_utc(board.last_polled_at) for board in boards if board.last_polled_at is not None]
        upcoming = [as_utc(board.next_poll_at) for board in live if board.next_poll_at is not None]
        items.append(SearchDiscoveryOut(
            search_id=search.id,
            name=search.name,
            paused=search.paused_at is not None,
            boards=len(criteria.boards),
            last_polled_at=max(polled) if polled else None,
            next_poll_at=min(upcoming) if upcoming else None,
            last_error=last_error(boards),
            found_last_24h=found.get(search.id, 0),
            found_today=found_today_map.get(search.id, 0),
            daily_cap=search.max_new_per_day,
            last_matched_at=search.last_matched_at,
        ))
    from server.services.hunter import job_search_api

    return DiscoveryStatusOut(
        items=items, employer_match=await employer_match_status(db, user, now),
        known_boards=await board_registry.known_boards(db, user),
        search_api=await job_search_api.status(db, now),
    )


# The employer match gives up on a `no_match` after this many checks
# (`employer_match`, R8); before that it is still pending.
EMPLOYER_MATCH_CHECKS = 3


async def employer_match_status(db, user: User, now: datetime) -> EmployerMatchStatusOut:
    """Counts over the caller's LinkedIn and Indeed postings by match state."""
    rows = (
        await db.execute(
            select(
                HunterPosting.employer_match_state,
                HunterPosting.employer_checks >= EMPLOYER_MATCH_CHECKS,
                HunterPosting.employer_checked_at >= now - timedelta(days=7),
                func.count(),
            )
            .where(HunterPosting.user_id == user.id, HunterPosting.target.in_(("linkedin", "indeed")))
            .group_by(
                HunterPosting.employer_match_state,
                HunterPosting.employer_checks >= EMPLOYER_MATCH_CHECKS,
                HunterPosting.employer_checked_at >= now - timedelta(days=7),
            )
        )
    ).all()
    out = EmployerMatchStatusOut(enabled=settings.HUNTER_EMPLOYER_MATCH_ENABLED)
    for state, spent, recent, count in rows:
        if state == "matched" and recent:
            out.matched_7d += count
        elif state == "unchecked" or (state == "no_match" and not spent):
            out.pending += count
        elif state == "late":
            out.late += count
        elif state in ("no_board", "ambiguous") or (state == "no_match" and spent):
            out.unmatched += count
    return out


async def poll_now(db, user: User, search_id, request=None) -> PollNowOut:
    """Make the search's boards due now - unconditionally, and a disabled one
    re-enabled - so the loop's next tick polls them. One request per search
    per `POLL_NOW_SPACING`, counted from `audit_events`."""
    from server.services.hunter import searches as searches_service

    search = await searches_service._owned(db, user, search_id)
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user.id))).scalar_one_or_none()
    if profile is not None and profile.job_checking_enabled is False:
        raise conflict("job_checking_disabled")
    now = utcnow()
    recent = (
        await db.execute(
            select(AuditEvent.details).where(
                AuditEvent.actor_user_id == user.id,
                AuditEvent.event_type == POLL_NOW_EVENT,
                AuditEvent.created_at >= now - POLL_NOW_SPACING,
            )
        )
    ).scalars().all()
    if any((details or {}).get("search_id") == str(search.id) for details in recent):
        raise too_many("poll_too_soon")
    criteria = SearchCriteria(**(search.criteria or {}))
    await register_boards(db, [Interest(search, user, None, criteria)], now)
    boards = await boards_for(db, criteria)
    for board in boards:
        board.next_poll_at = now
        board.disabled_at = None
        board.etag = None
        board.last_modified = None
    write_audit(db, user.id, POLL_NOW_EVENT, request, {"search_id": str(search.id), "boards": len(boards)})
    await db.commit()
    return PollNowOut(search_id=search.id, boards=len(boards), next_poll_at=now)
