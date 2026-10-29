"""Hunter's paid keyword search: JSearch on RapidAPI (spec 2026-10-28, Phase D, R33-R36).

Discovery polls public boards Hunter already knows. A search that opts in
(`criteria.use_search_api`) is also run once a local day against JSearch,
which indexes postings across job sites and returns each one's apply links.
`run` is called from every discovery pass (`discovery.run_pass`), before the
employer match:

1. **Off by default.** Nothing is read or sent unless
   `HUNTER_JOB_SEARCH_API_KEY` is set and `HUNTER_JOB_SEARCH_CALLS_PER_DAY`
   is above 0.
2. **Budget.** A call is counted in `search_api_usage` (one row per provider
   and UTC day) before it is sent, by one UPDATE that stops at the cap, so
   two passes cannot both take the last call. The same transaction records
   the call in `audit_events` (`CALL_EVENT`, the search's id), which is how a
   search is searched at most once in its owner's local day - a failed call
   included, so a provider that errors is not asked again every pass.
3. **Request** (R34). One guarded GET of `/search` (`fetch.guarded_get`): the
   query is the search's roles and first location, at most 200 characters.
   The key goes only in the `X-RapidAPI-Key` header, to that one host, with
   no redirect followed, and is never logged, stored or returned.
4. **Results** (R35), each matched against the search's criteria first
   (`discovery.matches`):
   - an apply link on a form vendor (Greenhouse, Lever, Ashby) or a portal
     vendor is preferred, but only once the job has been read from that ATS
     itself (`postings.fetch_description`, at most `VENDOR_READS_PER_CALL` a
     call): its text, title, company and pay are the ATS's, never JSearch's,
     so an application is only ever built for, and sent to, the job the ATS
     describes. It is then ingested as a board poll's is
     (`postings.ingest_discovered`, `source='search'`,
     `source_kind='search_api'`) on the vendor's own apply page, and its board,
     when Hunter keeps one, is followed (`origin='search_api'`). A job whose
     ATS cannot be read falls back to its next link below, or is dropped;
   - a job whose apply links are only LinkedIn's (or Indeed's) becomes a
     posting on that site with the result's title, company and description,
     left `discovered`: the employer match (R8-R11) then looks it up on the
     employer's own ATS, and queues it there;
   - anything else becomes an `other` posting with the result's description.
   New jobs count against `HUNTER_DISCOVERY_MAX_NEW_PER_DAY` and the search's
   own daily caps, as a poll's do.

Logs carry the provider, the search id, a status and counts - never the key,
the query string or job text. The provider is this module: a swap is one file.
"""

import json
import re
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any, Callable, Optional
from urllib.parse import urlencode, urlsplit

import structlog
from sqlalchemy import select, update

from server.config import settings
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterPosting, HunterSearchAPIUsage
from server.schemas.hunter import BOARD_TOKEN_PATTERN, SearchCriteria
from server.schemas.hunter_discovery import SearchAPIStatusOut
from server.services.hunter import board_registry, discovery, links, portal_vendors, postings
from server.services.hunter.common import dialect_insert, utcnow, write_audit
from server.services.hunter.executors import FORM_VENDORS
from server.services.hunter.fetch import (
    JSEARCH_HOST, JSEARCH_PATH, FetchFailed, FetchRefused, guarded_get, loggable,
)

logger = structlog.get_logger(__name__)

PROVIDER = "jsearch"
SEARCH_URL = f"https://{JSEARCH_HOST}{JSEARCH_PATH}"
QUERY_MAX_CHARS = 200
# One page is asked for (about ten jobs); no more than this many are read.
MAX_RESULTS = 20
# Apply options read per job, after its main apply link.
APPLY_OPTIONS_READ = 10
# `audit_events.event_type` of one call; its rows are also what spaces a
# search's calls to one a local day.
CALL_EVENT = "hunter_search_api_call"
# What a result becomes (R35).
VENDOR, JOB_BOARD, OTHER = "vendor", "job_board", "other"
# ATS reads one call may make, one per new vendor result that fits the search.
VENDOR_READS_PER_CALL = 10
_UNSAFE_URL_CHARS = re.compile(r"[\\\s\x00-\x1f\x7f-\x9f]")


def _key() -> str:
    return settings.HUNTER_JOB_SEARCH_API_KEY.get_secret_value().strip()


def enabled() -> bool:
    """R33: a key and a daily cap above 0."""
    return bool(_key()) and settings.HUNTER_JOB_SEARCH_CALLS_PER_DAY > 0


def utc_day(now: datetime) -> date:
    return now.astimezone(timezone.utc).date()


# --- the request (R34) ---------------------------------------------------------------------------


def query_for(criteria: SearchCriteria) -> Optional[str]:
    """The search's roles, then ` in ` and its first location, at most
    `QUERY_MAX_CHARS`: later roles are dropped first. None for a search with
    no roles - a place alone would bring back every job there."""
    roles = [" ".join(role.split()) for role in criteria.roles if role.strip()]
    if not roles:
        return None
    place = " ".join(criteria.locations[0].split()) if criteria.locations else ""
    suffix = f" in {place}" if place else ""
    while len(roles) > 1 and len(" OR ".join(roles) + suffix) > QUERY_MAX_CHARS:
        roles.pop()
    return (" OR ".join(roles) + suffix)[:QUERY_MAX_CHARS].strip()


def search_url(query: str) -> str:
    return f"{SEARCH_URL}?{urlencode({'query': query, 'page': 1, 'num_pages': 1, 'date_posted': '3days'})}"


def _headers() -> dict[str, str]:
    return {"X-RapidAPI-Key": _key(), "X-RapidAPI-Host": JSEARCH_HOST}


# --- the budget (R33) ----------------------------------------------------------------------------


async def calls_on(db, day: date) -> int:
    calls = await db.scalar(
        select(HunterSearchAPIUsage.calls).where(HunterSearchAPIUsage.provider == PROVIDER, HunterSearchAPIUsage.day == day)
    )
    return calls or 0


async def reserve_call(db, now: datetime) -> bool:
    """Count one call against today's cap, or False when the cap is reached.
    Today's row is created at 0 first (a racing insert is a no-op), then
    raised by one only while it is under the cap. The caller commits."""
    day = utc_day(now)
    await db.execute(
        dialect_insert(db)(HunterSearchAPIUsage).values(provider=PROVIDER, day=day, calls=0).on_conflict_do_nothing()
    )
    result = await db.execute(
        update(HunterSearchAPIUsage)
        .where(
            HunterSearchAPIUsage.provider == PROVIDER, HunterSearchAPIUsage.day == day,
            HunterSearchAPIUsage.calls < settings.HUNTER_JOB_SEARCH_CALLS_PER_DAY,
        )
        .values(calls=HunterSearchAPIUsage.calls + 1)
        .execution_options(synchronize_session=False)
    )
    return result.rowcount == 1


async def searched_today(db, interest: discovery.Interest, now: datetime) -> bool:
    """Whether the search had its call in its owner's local day."""
    since = discovery.day_start(interest.profile, now)
    rows = (
        await db.execute(
            select(AuditEvent.details).where(
                AuditEvent.actor_user_id == interest.user.id,
                AuditEvent.event_type == CALL_EVENT,
                AuditEvent.created_at >= since,
            )
        )
    ).scalars().all()
    return any((details or {}).get("search_id") == str(interest.search.id) for details in rows)


async def status(db, now: datetime) -> SearchAPIStatusOut:
    """`GET /hunter/discovery/status`'s `search_api`. Never the key."""
    return SearchAPIStatusOut(
        enabled=enabled(), calls_today=await calls_on(db, utc_day(now)),
        cap=settings.HUNTER_JOB_SEARCH_CALLS_PER_DAY,
    )


# --- the results (R35) ---------------------------------------------------------------------------


@dataclass
class Found:
    """One result, as Hunter takes it in: `kind` is `VENDOR`, `JOB_BOARD` or
    `OTHER`. A vendor result's `description` is JSearch's, used only to see
    whether the job fits before its ATS is read; `fallback` is the same job by
    its next link (`JOB_BOARD` or `OTHER`), for when the ATS cannot be read."""

    kind: str
    link: links.ParsedLink
    shared_url: str
    apply_url: str
    description: postings.JobDescription
    posted_at: Optional[datetime] = None
    fallback: Optional["Found"] = None


def _text(value: Any, limit: int) -> Optional[str]:
    if not isinstance(value, str):
        return None
    return " ".join(value.split())[:limit] or None


def _safe_url(value: Any) -> Optional[str]:
    """An https apply link Hunter may store: bounded, with no credentials,
    whitespace, backslash or control character."""
    if not isinstance(value, str) or not value.startswith("https://") or len(value) > 2048:
        return None
    if _UNSAFE_URL_CHARS.search(value):
        return None
    parts = urlsplit(value)
    if parts.username or parts.password or not parts.hostname:
        return None
    return value


def apply_links(job: dict) -> list[str]:
    """The job's main apply link, then its apply options', distinct and safe."""
    candidates = [job.get("job_apply_link")]
    options = job.get("apply_options")
    if isinstance(options, list):
        candidates += [option.get("apply_link") for option in options[:APPLY_OPTIONS_READ] if isinstance(option, dict)]
    found = []
    for candidate in candidates:
        url = _safe_url(candidate)
        if url and url not in found:
            found.append(url)
    return found


def _applies_on_vendor(link: links.ParsedLink) -> bool:
    if not link.external_id:
        return False
    if link.target in FORM_VENDORS:
        # A form vendor's board goes into its apply URL and a followed board's token as it is.
        return re.fullmatch(BOARD_TOKEN_PATTERN, link.board or "") is not None
    return link.target in portal_vendors.APPLYING


def choose(urls: list[str]) -> Optional[tuple[str, links.ParsedLink, str]]:
    """R35's order: a vendor job, then a LinkedIn or Indeed job, then any
    other page. A link that names no job on a site Hunter knows - a board's
    front page, a LinkedIn search - is not a job."""
    parsed = [(url, links.classify(url)) for url in urls]
    for url, link in parsed:
        if _applies_on_vendor(link):
            return url, link, VENDOR
    for url, link in parsed:
        if link.target in postings.MATCHED_ON and link.external_id:
            return url, link, JOB_BOARD
    for url, link in parsed:
        if link.target == "other":
            return url, link, OTHER
    return None


def _locations(job: dict) -> list[str]:
    place = _text(job.get("job_location"), 200)
    if not place:
        parts = [_text(job.get(name), 100) for name in ("job_city", "job_state", "job_country")]
        place = ", ".join(part for part in parts if part) or None
    if place:
        return [place]
    return ["Remote"] if job.get("job_is_remote") is True else []


def description_of(job: dict) -> postings.JobDescription:
    """The result's own facts. A description under 100 characters is none."""
    text = job.get("job_description")
    jd = text.strip()[: postings.JD_MAX_CHARS] if isinstance(text, str) else ""
    description = postings.JobDescription(
        jd_text=jd if len(jd) >= 100 else None,
        jd_source="search_api" if len(jd) >= 100 else None,
        title=_text(job.get("job_title"), 300),
        company=_text(job.get("employer_name"), 200),
        locations=_locations(job),
        workplace_type="remote" if job.get("job_is_remote") is True else None,
        employment_type=_text(job.get("job_employment_type"), 24),
    )
    if postings.annual(job.get("job_salary_period")):
        description.salary_min = postings._money(job.get("job_min_salary"))
        description.salary_max = postings._money(job.get("job_max_salary"))
        currency = job.get("job_salary_currency")
        if isinstance(currency, str) and re.fullmatch(r"[A-Za-z]{3}", currency):
            description.salary_currency = currency.upper()
    return description


def _found(job: dict, url: str, link: links.ParsedLink, kind: str) -> Found:
    apply_url = board_registry.vendor_apply_url(link) if kind == VENDOR else link.canonical_url
    return Found(kind, link, url, apply_url, description_of(job), discovery._when(job.get("job_posted_at_datetime_utc")))


def result_of(job: dict) -> Optional[Found]:
    urls = apply_links(job)
    chosen = choose(urls)
    if chosen is None:
        return None
    found = _found(job, *chosen)
    if found.kind == VENDOR:
        rest = choose([url for url in urls if not _applies_on_vendor(links.classify(url))])
        found.fallback = _found(job, *rest) if rest else None
    return found


def parse_results(data: Any) -> list[Found]:
    """Every usable result in a `/search` payload, at most `MAX_RESULTS`. A
    payload with no `data` list (an error answer) is an error."""
    jobs = data.get("data") if isinstance(data, dict) else None
    if not isinstance(jobs, list):
        raise ValueError("payload is not a result list")
    found = []
    for job in jobs[:MAX_RESULTS]:
        if not isinstance(job, dict):
            continue
        try:
            result = result_of(job)
        except discovery._BAD_JOB:
            continue
        if result is not None:
            found.append(result)
    return found


def _as_read(found: Found, read: postings.JobDescription) -> Found:
    """A vendor result as its ATS describes it. Only a title or a place the
    ATS leaves out is taken from the result; its company stays the ATS's, or
    the board's (`postings.ingest_discovered`), never JSearch's."""
    read.title = read.title or found.description.title
    read.locations = read.locations or list(found.description.locations)
    return Found(VENDOR, found.link, found.shared_url, found.apply_url, read, found.posted_at)


async def _searching(db, interest: discovery.Interest) -> list[discovery.Interest]:
    """The search as it is now: empty once it is paused or switched off."""
    return [
        i for i in await discovery.staff_searches(db, interest.user.id)
        if i.search.id == interest.search.id and i.criteria.use_search_api
    ]


async def _known(db, user_id, keys: set) -> set:
    if not keys:
        return set()
    rows = await db.execute(
        select(HunterPosting.canonical_key).where(HunterPosting.user_id == user_id, HunterPosting.canonical_key.in_(keys))
    )
    return set(rows.scalars().all())


async def ingest(
    session_factory: Callable, interest: discovery.Interest, results: list[Found], now: datetime,
    *, transport=None, resolver=None,
) -> int:
    """One search's results, for its owner: returns the applications created.
    In three steps, so no transaction is open across an ATS read (R25): what
    is new and fits, read each vendor job from its ATS, write. The search is
    read again before the writes - paused or switched off meanwhile, it
    takes nothing."""
    async with session_factory() as db:
        mine = await _searching(db, interest)
        if not mine:
            return 0
        user_id, criteria = mine[0].user.id, mine[0].criteria
        # A vendor job is matched without its keywords until its ATS text is read.
        loose = discovery._no_keywords(criteria)
        fits = [
            found for found in results
            if discovery.matches(loose if found.kind == VENDOR else criteria,
                                 discovery.Listed(found.link, found.description, found.apply_url))
        ]
        keys = {found.link.canonical_key for found in fits}
        keys |= {found.fallback.link.canonical_key for found in fits if found.fallback is not None}
        known = await _known(db, user_id, keys)
        await db.commit()

    reads, chosen = VENDOR_READS_PER_CALL, []
    for found in fits:
        if found.link.canonical_key in known:
            continue  # the user has this job already, on its ATS or elsewhere
        if found.kind == VENDOR:
            read = None
            if reads > 0:
                reads -= 1
                read = await postings.fetch_description(found.link, transport=transport, resolver=resolver)
            if read is not None and read.block_reason is None:
                chosen.append(_as_read(found, read))
                continue
            found = found.fallback
            if found is None or found.link.canonical_key in known:
                continue
        chosen.append(found)

    async with session_factory() as db:
        mine = await _searching(db, interest)
        if not mine:
            return 0
        search, user, criteria = mine[0].search, mine[0].user, mine[0].criteria
        remaining, search_left = await discovery._caps(db, mine, now)
        created = 0
        for found in chosen:
            listed = discovery.Listed(found.link, found.description, found.apply_url, found.posted_at)
            if not discovery.matches(criteria, listed):
                continue
            if await postings._existing(db, user.id, found.link.canonical_key):
                continue
            if remaining <= 0 or search_left[search.id] == 0:
                logger.info("hunter_search_api_daily_cap", provider=PROVIDER, user_id=str(user.id),
                            search_id=str(search.id))
                break
            board = None
            if found.kind == VENDOR:
                board = await board_registry.ensure_link_board(db, found.link, "search_api", now=now)
            application = await postings.ingest_discovered(
                db, user, found.link, found.description, search=search, board=board,
                criteria=discovery.filter_criteria(criteria, listed), apply_url=found.apply_url,
                posted_at=found.posted_at, now=now, board_origin="search_api", source_kind=postings.SEARCH_API,
                queue=found.kind != JOB_BOARD, shared_url=found.shared_url,
            )
            if application is not None:
                created += 1
                remaining -= 1
                if search_left[search.id] is not None:
                    search_left[search.id] -= 1
        if created:
            await discovery._mark_matched(db, user.id, {search.id}, now)
        await db.commit()
    return created


# --- the pass ------------------------------------------------------------------------------------


async def _search(session_factory: Callable, interest: discovery.Interest, now: datetime, transport, resolver) -> dict:
    """One search's call, if it is due and the cap allows it."""
    query = query_for(interest.criteria)
    search_id = str(interest.search.id)
    async with session_factory() as db:
        if await searched_today(db, interest, now):
            return {}
        if not await reserve_call(db, now):
            await db.rollback()
            return {"capped": 1}
        write_audit(db, interest.user.id, CALL_EVENT, None, {"search_id": search_id, "provider": PROVIDER})
        await db.commit()
    url = search_url(query)
    try:
        result = await guarded_get(url, transport=transport, resolver=resolver, accept="application/json",
                                   headers=_headers())
    except (FetchRefused, FetchFailed) as exc:
        logger.warning("hunter_search_api_failed", provider=PROVIDER, search_id=search_id, reason=exc.reason,
                       status=getattr(exc, "status", None))
        return {"failed": 1}
    if result.status != 200:
        logger.warning("hunter_search_api_failed", provider=PROVIDER, search_id=search_id, reason="http_status",
                       status=result.status)
        return {"failed": 1}
    try:
        results = parse_results(json.loads(result.body.decode("utf-8", "replace")))
    except (ValueError, RecursionError):
        logger.warning("hunter_search_api_failed", provider=PROVIDER, search_id=search_id, reason="bad_payload",
                       status=result.status)
        return {"failed": 1}
    created = await ingest(session_factory, interest, results, now, transport=transport, resolver=resolver)
    logger.info("hunter_search_api_searched", provider=PROVIDER, search_id=search_id, results=len(results),
                created=created, url=loggable(url))
    return {"searched": 1, "created": created}


async def run(session_factory: Callable, now: Optional[datetime] = None, transport=None, resolver=None) -> dict:
    """R33: every opted-in search that is due, oldest first, until today's
    cap is reached. Returns a tally (`searched`, `created`, `failed`,
    `capped`). Off, it reads nothing and sends nothing."""
    if not enabled():
        return {}
    now = now or utcnow()
    async with session_factory() as db:
        wanted = [
            i for i in await discovery.staff_searches(db) if i.criteria.use_search_api and query_for(i.criteria)
        ]
    tally: dict[str, int] = {}
    for interest in wanted:
        try:
            outcome = await _search(session_factory, interest, now, transport, resolver)
        except Exception as exc:  # noqa: BLE001 - one search must not stop the rest
            outcome = {"failed": 1}
            logger.error("hunter_search_api_error", provider=PROVIDER, search_id=str(interest.search.id),
                         error=type(exc).__name__)
        for name, count in outcome.items():
            tally[name] = tally.get(name, 0) + count
        if outcome.get("capped"):
            break
    return tally
