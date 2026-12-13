"""LinkedIn and Indeed jobs, found again on the employer's own ATS (spec 2026-10-28, R7-R13).

A job Hunter knows only from LinkedIn or Indeed has no executor: those sites
forbid automation, so the user would submit it by hand. The same job is
usually also on the employer's Greenhouse, Lever, Ashby or portal board, where
the browser worker can apply. Each discovery pass, after the board polls,
`run` looks a few such postings (P1) up there:

1. **Direct twin.** P1's `apply_url` - where intake keeps an ATS apply link
   from a share or the bookmarklet - already names a vendor job. The poster
   wrote that link, so it is trusted only when the board was followed before
   P1 arrived, or the twin's job (its vendor company name or its description)
   names P1's company; otherwise the pass goes on as if it were not there.
2. **Resolved twin.** Otherwise the owner's `user_boards` for P1's company,
   or the boards `board_resolver.resolve` probes to, are listed (once per
   pass each, Greenhouse without `content=true`), and the one job whose title
   key and location match P1's is the twin. None is `no_match`, two or more
   `ambiguous`. At most `MAX_BOARDS_LISTED` boards are listed per P1. A board
   whose company only its token names - a Lever or Ashby board, followed or
   guessed, or a Greenhouse board never polled - counts only when the twin's
   description names P1's company.

The twin's job is then fetched (`postings.fetch_description`) and becomes P2,
a posting of the user's on the vendor (`source_kind='employer_match'`). P1's
application (A1):

- **movable** (`discovered`, `needs_input`, or `queued` before tailoring) is
  moved onto P2 with one compare-and-set UPDATE, and queued;
- **late** (`ready_for_review`, never approved or clicked) is left alone: the
  twin is recorded on P1 (`employer_twin`, state `late`) for the switch (R14);
- when the user already has P2 (with its application A2), A1 is `skipped`
  as `duplicate_posting`, so the job is never applied to twice.

P1 is then an alias: `duplicate_of_id = P2.id`, and `postings._existing`
follows it, so sharing the LinkedIn link again lands on the moved application.

Each stage opens its own session, and no transaction is held across a
request. Off (`HUNTER_EMPLOYER_MATCH_ENABLED`), `run` reads nothing and
fetches nothing.
"""

import hashlib
import json
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Callable, Optional
from urllib.parse import parse_qsl, urlsplit

import structlog
from fastapi import HTTPException
from sqlalchemy import and_, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.attributes import set_committed_value

from server.auth.dependencies import has_permission
from server.auth.permissions import Permission
from server.config import settings
from server.models.hunter import (
    HunterApplication, HunterBoard, HunterPosting, HunterProfile, HunterSearch, HunterUserBoard,
)
from server.models.user import User
from server.schemas.hunter import BOARD_TOKEN_PATTERN
from server.services.hunter import (
    board_registry, board_resolver, discovery, leases, links, pipeline, portal_vendors, postings,
)
from server.services.hunter.board_registry import board_key
from server.services.hunter.common import VERSION_CONFLICT, conflict, utcnow
from server.services.hunter.executors import FORM_VENDORS
from server.services.hunter.fetch import FetchFailed, FetchRefused, guarded_get, loggable
from server.services.hunter.states import EMPLOYER_DUPLICATE_TRANSITIONS, is_allowed

logger = structlog.get_logger(__name__)

MATCH_TARGETS = ("linkedin", "indeed")
MOVABLE_STATUSES = ("discovered", "needs_input", "queued")
# The movable statuses the move then queues; a `queued` A1 already is.
QUEUED_AFTER_MOVE = ("discovered", "needs_input")
MAX_CHECKS = 3
NO_MATCH_RECHECK = timedelta(hours=24)
# Rows read per posting wanted, so the Python-side Hunter-permission filter still fills the pass.
SELECT_WINDOW = 4
DUPLICATE_POSTING = "duplicate_posting"
# The one mode in which the match pass switches a late application itself (R14).
AUTONOMOUS = "autonomous"
CONFIRMED = board_resolver.CONFIRMED
CANDIDATE = board_resolver.CANDIDATE
# Boards listed for one P1, known and resolved alike (R9).
MAX_BOARDS_LISTED = 6


# --- titles and places (R7) ---------------------------------------------------------------------

_ABBREVIATIONS = (
    (re.compile(r"\bsr\b\.?"), "senior"),
    (re.compile(r"\bjr\b\.?"), "junior"),
    (re.compile(r"\bmgr\b\.?"), "manager"),
    (re.compile(r"\beng\b\.?"), "engineer"),
)
_REQUISITION = re.compile(r"\br-?\d{4,}\b|\breq\s*\d+\b|#\d+")
_TRAILING = re.compile(r"\s+[-–—|]\s+([^-–—|]+)$")
# Phrases folded to one token before places are compared.
_PLACE_PHRASES = (
    (re.compile(r"\bunited states of america\b|\bunited states\b|\busa\b|\bu\.s\.a?\.?"), " us "),
    (re.compile(r"\bunited kingdom\b|\bgreat britain\b"), " uk "),
)
# Words that name no particular place, so two locations sharing one share nothing.
_PLACE_NOISE = frozenset({
    "the", "of", "and", "or", "in", "new", "san", "los", "las", "st", "saint", "city", "county", "area",
    "greater", "metro", "region", "north", "south", "east", "west", "central", "office", "hq", "based",
    "onsite", "on", "site", "hybrid", "remote", "any", "location", "locations", "multiple",
})
_US_STATES = frozenset({
    "al", "ak", "az", "ar", "ca", "co", "ct", "de", "fl", "ga", "hi", "id", "il", "in", "ia", "ks", "ky", "la",
    "me", "md", "ma", "mi", "mn", "ms", "mo", "mt", "ne", "nv", "nh", "nj", "nm", "ny", "nc", "nd", "oh", "ok",
    "or", "pa", "ri", "sc", "sd", "tn", "tx", "ut", "vt", "va", "wa", "wv", "wi", "wy", "dc",
})
_REGIONS = frozenset({
    "us", "uk", "eu", "emea", "apac", "latam", "amer", "americas", "europe", "asia", "canada", "mexico",
    "brazil", "germany", "france", "spain", "italy", "ireland", "netherlands", "poland", "india", "japan",
    "singapore", "australia", "israel", "sweden", "switzerland", "portugal", "worldwide", "global",
})


def _names_place(segment: str) -> bool:
    """Whether a trailing title segment is a place: `remote`, `hybrid`, a
    `City, ST` pair, a state code or a country or region."""
    if re.search(r"\b(remote|hybrid|on-?site)\b", segment) or "," in segment:
        return True
    words = re.findall(r"[a-z]+", _fold_places(segment))
    return bool(words) and len(words) <= 4 and any(word in _REGIONS or word in _US_STATES for word in words)


def title_key(title: Optional[str]) -> str:
    """A title as the match compares it: "Sr. Software Engineer (Remote)" and
    "Senior Software Engineer" are one key."""
    text = (title or "").lower()
    text = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", text)
    trailing = _TRAILING.search(text)
    if trailing and _names_place(trailing.group(1)):
        text = text[: trailing.start()]
    for pattern, word in _ABBREVIATIONS:
        text = pattern.sub(word, text)
    text = _REQUISITION.sub(" ", text)
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def _fold_places(text: str) -> str:
    text = text.lower()
    for pattern, token in _PLACE_PHRASES:
        text = pattern.sub(token, text)
    return text


def _places(locations) -> tuple[bool, set[str]]:
    """(says remote, its city/state/country words)."""
    if isinstance(locations, str):
        locations = [locations]
    text = " | ".join(str(place) for place in (locations or []) if place)
    folded = _fold_places(text)
    words = set(re.findall(r"[a-z0-9]+", folded))
    return "remote" in words, {word for word in words if word not in _PLACE_NOISE and not word.isdigit()}


def locations_compatible(a, b) -> bool:
    """True when either side is empty or remote, or both share a whole-word
    city, state or country token."""
    remote_a, words_a = _places(a)
    remote_b, words_b = _places(b)
    if not words_a and not remote_a or not words_b and not remote_b:
        return True
    if remote_a or remote_b:
        return True
    return bool(words_a & words_b)


def names_company(text: Optional[str], company_key: Optional[str]) -> bool:
    """Whether `text` names the company: its key as whole hyphen-joined words
    of the text's own key (R9)."""
    if not text or not company_key:
        return False
    keyed = "-" + re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") + "-"
    return f"-{company_key}-" in keyed


# --- who is checked (R8) ------------------------------------------------------------------------


@dataclass
class Candidate:
    posting_id: uuid.UUID
    user_id: uuid.UUID
    company: Optional[str]
    company_key: Optional[str]
    title: Optional[str]
    locations: list
    apply_url: Optional[str]
    # When P1 was written: a board followed before it vouches for a direct twin.
    created_at: Optional[datetime] = None


def _movable():
    return and_(HunterApplication.status.in_(MOVABLE_STATUSES), HunterApplication.document_id.is_(None))


def _late():
    return and_(
        HunterApplication.status == "ready_for_review",
        HunterApplication.approved_at.is_(None),
        HunterApplication.first_click_at.is_(None),
    )


def is_movable(application: HunterApplication) -> bool:
    return application.status in MOVABLE_STATUSES and application.document_id is None


def is_late(application: HunterApplication) -> bool:
    return (
        application.status == "ready_for_review" and application.approved_at is None
        and application.first_click_at is None
    )


async def select_candidates(db, now: datetime, limit: Optional[int] = None) -> list[Candidate]:
    """Oldest first, up to `limit` postings the pass checks (R8)."""
    limit = settings.HUNTER_EMPLOYER_MATCH_PER_PASS if limit is None else limit
    ttl = timedelta(days=settings.HUNTER_COMPANY_LOOKUP_TTL_DAYS)
    due = or_(
        HunterPosting.employer_match_state == "unchecked",
        and_(
            HunterPosting.employer_match_state == "no_match",
            HunterPosting.employer_checks < MAX_CHECKS,
            or_(HunterPosting.employer_checked_at.is_(None), HunterPosting.employer_checked_at < now - NO_MATCH_RECHECK),
        ),
        and_(
            HunterPosting.employer_match_state == "no_board",
            or_(HunterPosting.employer_checked_at.is_(None), HunterPosting.employer_checked_at < now - ttl),
        ),
    )
    owner_ok = or_(
        HunterProfile.user_id.is_(None),
        and_(
            HunterProfile.paused_at.is_(None),
            HunterProfile.admin_suspended_at.is_(None),
            or_(HunterProfile.job_checking_enabled.is_(None), HunterProfile.job_checking_enabled.is_(True)),
        ),
    )
    rows = (
        await db.execute(
            select(HunterPosting, User)
            .join(
                HunterApplication,
                and_(HunterApplication.posting_id == HunterPosting.id, HunterApplication.user_id == HunterPosting.user_id),
            )
            .join(User, User.id == HunterPosting.user_id)
            .outerjoin(HunterProfile, HunterProfile.user_id == HunterPosting.user_id)
            .where(
                HunterPosting.target.in_(MATCH_TARGETS),
                HunterPosting.duplicate_of_id.is_(None),
                or_(_movable(), _late()),
                due,
                User.is_active.is_(True),
                User.deleted_at.is_(None),
                owner_ok,
            )
            .order_by(HunterPosting.created_at, HunterPosting.id)
            .limit(limit * SELECT_WINDOW)
        )
    ).all()
    found = []
    for posting, user in rows:
        if not has_permission(user, Permission.HUNTER):
            continue
        found.append(Candidate(
            posting.id, posting.user_id, posting.company, posting.company_key or links.company_key(posting.company),
            posting.title, list(posting.locations or []), posting.apply_url, posting.created_at,
        ))
        if len(found) >= limit:
            break
    return found


# --- finding the twin (R9) ----------------------------------------------------------------------


@dataclass
class Twin:
    link: links.ParsedLink
    match: str  # direct | title
    # {ats, region, token, confidence, board_id?}; None for a portal twin.
    board: Optional[dict] = None
    listed: Optional[discovery.Listed] = None


@dataclass
class _Pass:
    now: datetime
    transport: object = None
    resolver: object = None
    listings: dict = field(default_factory=dict)
    resolving: bool = True
    tally: dict = field(default_factory=dict)


def direct_twin(candidate: Candidate) -> Optional[Twin]:
    """P1's apply link, when it names a form-vendor job or a portal vendor's
    posting. Not yet trusted: `check` asks `direct_trusted` once the job is read."""
    if not candidate.apply_url:
        return None
    link = links.classify(candidate.apply_url)
    if not link.external_id or not (link.target in FORM_VENDORS or link.target in portal_vendors.APPLYING):
        return None
    if link.target in FORM_VENDORS and not re.fullmatch(BOARD_TOKEN_PATTERN, link.board or ""):
        # A form vendor's board goes into a URL and a followed board's token as it is.
        return None
    names = [name.lower() for name, _ in parse_qsl(urlsplit(candidate.apply_url).query, keep_blank_values=True)]
    if len(names) != len(set(names)):
        # A repeated parameter (`for=a&for=b`) names two jobs; which one a browser opens is not ours to guess.
        return None
    key = board_registry.harvestable(link)
    board = {"ats": key[0], "region": key[1], "token": key[2], "confidence": CONFIRMED} if key else None
    return Twin(link, "direct", board)


async def _followed_before(session_factory: Callable, candidate: Candidate, board: Optional[dict]) -> bool:
    """Whether the owner followed `board` before P1 was written - from a search,
    a poll or another job, not from P1's own apply link."""
    if not board or candidate.created_at is None:
        return False
    async with session_factory() as db:
        found = await db.scalar(
            select(HunterUserBoard.id)
            .join(HunterBoard, HunterBoard.id == HunterUserBoard.board_id)
            .where(
                HunterUserBoard.user_id == candidate.user_id,
                HunterUserBoard.muted_at.is_(None),
                HunterUserBoard.created_at < candidate.created_at,
                HunterBoard.ats == board["ats"],
                HunterBoard.region == (board["region"] or "global"),
                HunterBoard.board_token == board["token"],
            )
            .limit(1)
        )
    return found is not None


async def direct_trusted(
    session_factory: Callable, candidate: Candidate, twin: Twin, description: postings.JobDescription
) -> bool:
    """R9: a direct twin is P1's job only on evidence the poster does not write
    alone - the board was already followed, or the twin's job names P1's
    company (its vendor company name, or its description)."""
    if await _followed_before(session_factory, candidate, twin.board):
        return True
    key = candidate.company_key
    if not key:
        return False
    return links.company_key(description.company) == key or names_company(description.jd_text, key)


def _listable_ats() -> tuple[str, ...]:
    """The vendors whose followed boards are listed for P1. A Workday site only
    while its search is switched on (spec 2026-10-28, R28): never guessed, only
    one the owner already follows."""
    if settings.HUNTER_WORKDAY_DISCOVERY_ENABLED:
        return (*board_registry.HARVESTED_ATS, board_registry.WORKDAY)
    return board_registry.HARVESTED_ATS


async def _known_boards(session_factory: Callable, candidate: Candidate) -> list[dict]:
    if not candidate.company_key:
        return []
    async with session_factory() as db:
        rows = (
            await db.execute(
                select(HunterBoard)
                .join(HunterUserBoard, HunterUserBoard.board_id == HunterBoard.id)
                .where(
                    HunterUserBoard.user_id == candidate.user_id,
                    HunterUserBoard.muted_at.is_(None),
                    HunterBoard.company_key == candidate.company_key,
                    HunterBoard.disabled_at.is_(None),
                    HunterBoard.ats.in_(_listable_ats()),
                )
                .order_by(HunterBoard.created_at, HunterBoard.id)
            )
        ).scalars().all()
    return [
        {"ats": row.ats, "region": row.region, "token": row.board_token, "confidence": _known_confidence(row),
         "board_id": row.id, "site": row.site, "host": row.host}
        for row in rows
        if not (row.ats == "greenhouse" and row.region != "global")
    ]


def _known_confidence(board: HunterBoard) -> str:
    """`confirmed` only when the vendor's own company name produced the board's
    key (a polled Greenhouse board); a key read off the token (every Lever and
    Ashby board, an unpolled Greenhouse one) is `candidate`, as the resolver's
    guesses are."""
    if board.ats == "greenhouse" and board.company_name and board.company_name != board.board_token:
        return CONFIRMED
    return CANDIDATE


async def _candidate_boards(session_factory: Callable, candidate: Candidate, ctx: _Pass) -> Optional[list[dict]]:
    """The boards to list for P1, or None when the resolver cannot answer this pass."""
    known = await _known_boards(session_factory, candidate)
    if known:
        return known
    if not candidate.company_key:
        return []
    if not ctx.resolving:
        return None
    found = await board_resolver.resolve(
        session_factory, candidate.company, transport=ctx.transport, resolver=ctx.resolver, now=ctx.now
    )
    if found.status == "throttled":
        ctx.resolving = False
        return None
    if found.status in ("deferred", "error"):
        return None
    return [dict(board) for board in found.boards]


def listing_url(board: dict) -> str:
    """The board's public list; Greenhouse's without `content=true`, since only
    titles and locations are compared (R9)."""
    row = HunterBoard(ats=board["ats"], region=board["region"], board_token=board["token"])
    url = discovery.list_url(row)
    return url.replace("?content=true", "") if board["ats"] == "greenhouse" else url


async def _workday_listing(board: dict, candidate: Candidate, ctx: _Pass) -> list[discovery.Listed]:
    """A followed Workday site searched for P1's title: one POST, the first
    page only, through `fetch.guarded_post_json` (R28)."""
    text = (candidate.title or "").strip()[: discovery.WORKDAY_SEARCH_TEXT_CHARS]
    key = ("workday", board["token"], board.get("site"), text.lower())
    if key in ctx.listings:
        return ctx.listings[key]
    listed: list[discovery.Listed] = []
    row = HunterBoard(ats="workday", region="global", board_token=board["token"], site=board.get("site"),
                      host=board.get("host"))
    try:
        listed = await discovery.workday_search(row, text, pages=1, transport=ctx.transport, resolver=ctx.resolver)
    except (FetchRefused, FetchFailed, ValueError) as exc:
        logger.info("hunter_employer_listing_failed", ats="workday", reason=getattr(exc, "reason", type(exc).__name__))
    ctx.listings[key] = listed
    return listed


async def _listing(board: dict, ctx: _Pass) -> list[discovery.Listed]:
    key = board_key(board["ats"], board["region"], board["token"])
    if key in ctx.listings:
        return ctx.listings[key]
    listed: list[discovery.Listed] = []
    try:
        url = listing_url(board)
        result = await guarded_get(url, transport=ctx.transport, resolver=ctx.resolver, accept="application/json")
        if result.status == 200:
            row = HunterBoard(ats=board["ats"], region=board["region"], board_token=board["token"])
            listed = discovery.parse_listing(row, json.loads(result.body.decode("utf-8", "replace")))
        else:
            logger.info("hunter_employer_listing_status", ats=board["ats"], url=loggable(url), status=result.status)
    except (FetchRefused, FetchFailed, ValueError, RecursionError) as exc:
        logger.info("hunter_employer_listing_failed", ats=board["ats"], reason=getattr(exc, "reason", type(exc).__name__))
    ctx.listings[key] = listed
    return listed


async def find_twin(
    session_factory: Callable, candidate: Candidate, ctx: _Pass, *, direct: bool = True
) -> tuple[str, Optional[Twin]]:
    """(`found`, twin) or (`no_board` | `no_match` | `ambiguous` | `deferred`, None).
    `direct=False` skips P1's own apply link."""
    twin = direct_twin(candidate) if direct else None
    if twin is not None:
        return "found", twin
    boards = await _candidate_boards(session_factory, candidate, ctx)
    if boards is None:
        return "deferred", None
    if not boards:
        return "no_board", None
    wanted = title_key(candidate.title)
    if not wanted:
        return "no_match", None
    found: dict[str, Twin] = {}
    for board in boards[:MAX_BOARDS_LISTED]:
        if board["ats"] == board_registry.WORKDAY:
            if not settings.HUNTER_WORKDAY_DISCOVERY_ENABLED:
                continue
            jobs = await _workday_listing(board, candidate, ctx)
        else:
            jobs = await _listing(board, ctx)
        for job in jobs:
            if title_key(job.description.title) == wanted and locations_compatible(
                candidate.locations, job.description.locations
            ):
                found.setdefault(job.link.canonical_key, Twin(job.link, "title", board, job))
    if not found:
        return "no_match", None
    if len(found) > 1:
        return "ambiguous", None
    return "found", next(iter(found.values()))


# --- writing it down (R10-R12) ------------------------------------------------------------------


def _checked(posting: HunterPosting, state: str, now: datetime) -> None:
    posting.employer_match_state = state
    posting.employer_checks = (posting.employer_checks or 0) + 1
    posting.employer_checked_at = now


async def record_state(session_factory: Callable, candidate: Candidate, state: str, now: datetime) -> None:
    """A check that found no twin: the state, one more check, and when."""
    async with session_factory() as db:
        await db.execute(
            update(HunterPosting)
            .where(
                HunterPosting.id == candidate.posting_id,
                HunterPosting.user_id == candidate.user_id,
                HunterPosting.duplicate_of_id.is_(None),
            )
            .values(
                employer_match_state=state,
                employer_checks=HunterPosting.employer_checks + 1,
                employer_checked_at=now,
            )
            .execution_options(synchronize_session=False)
        )
        await db.commit()


def twin_record(twin: Twin) -> dict:
    """`postings.employer_twin` for a late application (R11)."""
    link = twin.link
    return {
        "canonical_key": link.canonical_key,
        "ats": link.target,
        "region": link.region or "global",
        "board": link.board,
        "external_id": link.external_id,
        "apply_url": board_registry.vendor_apply_url(link),
    }


async def _read_pair(db, candidate: Candidate):
    """P1 and A1 as they are now, or None when P1 was aliased or A1 moved meanwhile."""
    posting = (
        await db.execute(
            select(HunterPosting).where(
                HunterPosting.id == candidate.posting_id, HunterPosting.user_id == candidate.user_id
            )
        )
    ).scalar_one_or_none()
    if posting is None or posting.duplicate_of_id is not None:
        return None
    application = (
        await db.execute(
            select(HunterApplication).where(
                HunterApplication.posting_id == posting.id, HunterApplication.user_id == candidate.user_id
            )
        )
    ).scalar_one_or_none()
    return (posting, application) if application is not None else None


async def _twin_board_id(db, candidate: Candidate, twin: Twin, now: datetime):
    """The shared board row of the twin's board, kept for the user too."""
    board = twin.board
    if board is None:
        return None
    if board.get("board_id"):
        return board["board_id"]
    origin = "resolved" if twin.match == "title" else "harvested"
    row = await board_registry.ensure_board(db, board["ats"], board["region"], board["token"], origin, now=now)
    if row is None:  # pragma: no cover - the insert above or a racing one made it
        return None
    await board_registry.follow(db, candidate.user_id, row.id, origin, now=now)
    return row.id


def _new_posting(p1: HunterPosting, twin: Twin, description: postings.JobDescription, board_id, now) -> HunterPosting:
    """P2 (R10)."""
    link = twin.link
    listed = twin.listed.description if twin.listed is not None else None
    company = (description.company or (twin.listed.company if twin.listed else None) or p1.company or "")[:200] or None
    locations = description.locations or (listed.locations if listed else []) or list(p1.locations or [])
    employment = description.employment_type or (listed.employment_type if listed else None)
    posting = HunterPosting(
        id=uuid.uuid4(),
        user_id=p1.user_id,
        canonical_key=link.canonical_key,
        source=p1.source,
        source_kind=postings.EMPLOYER_MATCH,
        search_id=p1.search_id,
        source_message_id=p1.source_message_id,
        board_id=board_id,
        target=link.target,
        external_id=link.external_id,
        canonical_url=link.canonical_url[:2048],
        apply_url=board_registry.vendor_apply_url(link)[:2048],
        resolved_ats_url=(description.resolved_url or "")[:2048] or None,
        resolution_state="resolved",
        title=((description.title or (listed.title if listed else None) or p1.title or "").strip()[:300] or None),
        company=company,
        company_key=links.company_key(company) or p1.company_key,
        locations=[str(place)[:200] for place in locations if place][:20],
        workplace_type=postings.workplace_of(description) or p1.workplace_type,
        employment_type=(postings.employment_kind(employment) or employment or "")[:24] or None,
        salary_min=description.salary_min,
        salary_max=description.salary_max,
        salary_currency=(description.salary_currency or "")[:3].upper() or None,
        posted_at=twin.listed.posted_at if twin.listed is not None else None,
        first_seen_at=now,
        last_seen_at=now,
        created_at=now,
    )
    postings.set_jd(posting, description.jd_text, description.jd_source or "ats_api")
    if description.form_schema:
        posting.form_schema = description.form_schema
        posting.form_schema_sha256 = hashlib.sha256(
            json.dumps(description.form_schema, sort_keys=True).encode("utf-8")
        ).hexdigest()
    return posting


async def _duplicate(db, p1: HunterPosting, a1: HunterApplication, p2: HunterPosting, now) -> str:
    """R12: the user already has P2, so A1 is never applied to as well."""
    p1.duplicate_of_id = p2.id
    _checked(p1, "duplicate", now)
    if a1.status in EMPLOYER_DUPLICATE_TRANSITIONS:
        # `queued -> skipped` is no other actor's move; this one is named for it.
        await pipeline.transition(
            db, a1, "skipped", actor="system", block_reason=DUPLICATE_POSTING,
            allowed=EMPLOYER_DUPLICATE_TRANSITIONS,
        )
    elif is_allowed(a1.status, "skipped", "system"):
        await pipeline.transition(db, a1, "skipped", actor="system", block_reason=DUPLICATE_POSTING)
    else:
        logger.info("hunter_employer_duplicate_left", status=a1.status)
    await db.commit()
    return "duplicate"


async def _move(db, candidate: Candidate, p1, a1, twin: Twin, description, now) -> str:
    """R10 and R11: P2, then A1 onto it in one compare-and-set."""
    board_id = await _twin_board_id(db, candidate, twin, now)
    p2 = _new_posting(p1, twin, description, board_id, now)
    try:
        async with db.begin_nested():
            db.add(p2)
            await db.flush()
    except IntegrityError:
        # A board poll or a paste created P2 a moment ago.
        existing = await _posting_for(db, candidate.user_id, twin.link.canonical_key)
        if existing is None:
            await db.rollback()
            return "raced"
        return await _duplicate(db, p1, a1, existing, now)
    changes = {
        "posting_id": p2.id,
        "target": p2.target,
        "apply_url": p2.apply_url,
        "company_key": p2.company_key,
        "version": a1.version + 1,
    }
    result = await db.execute(
        update(HunterApplication)
        .where(
            HunterApplication.id == a1.id,
            HunterApplication.user_id == a1.user_id,
            HunterApplication.version == a1.version,
            HunterApplication.status.in_(MOVABLE_STATUSES),
            HunterApplication.document_id.is_(None),
        )
        .values(**changes)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        # A1 changed since it was read: nothing is kept, P2 included.
        await db.rollback()
        return "raced"
    for name, value in changes.items():
        set_committed_value(a1, name, value)
    from_target = p1.target
    p1.duplicate_of_id = p2.id
    _checked(p1, "matched", now)
    pipeline.record_event(
        db, a1, "employer_matched", actor="system",
        details={"from_target": from_target, "to_target": p2.target, "board": link_board(twin), "match": twin.match},
    )
    if a1.status in QUEUED_AFTER_MOVE:
        await pipeline.transition(db, a1, "queued", actor="system")
    # Fit is scored again on the employer's own description.
    user = await db.get(User, candidate.user_id)
    if user is not None:
        await postings.score_fit(db, user, p2, a1)
    await postings.label_ghost(db, p2, now=now)
    await db.commit()
    return "matched"


def link_board(twin: Twin) -> Optional[str]:
    return twin.link.board or (twin.board or {}).get("token")


async def _posting_for(db, user_id, key: str) -> Optional[HunterPosting]:
    return (
        await db.execute(select(HunterPosting).where(HunterPosting.user_id == user_id, HunterPosting.canonical_key == key))
    ).scalar_one_or_none()


async def apply_twin(
    session_factory: Callable, candidate: Candidate, twin: Twin, description: postings.JobDescription, now: datetime
) -> str:
    """Write the outcome of a found twin: `matched`, `duplicate`, `late`, or
    `raced`/`gone` when P1 or A1 changed meanwhile. A late A1 whose mode is
    `autonomous` is switched at once, as the user's switch would (R14)."""
    async with session_factory() as db:
        pair = await _read_pair(db, candidate)
        if pair is None:
            return "gone"
        p1, a1 = pair
        if not (is_movable(a1) or is_late(a1)):
            return "gone"
        existing = await _posting_for(db, candidate.user_id, twin.link.canonical_key)
        if existing is not None and existing.id != p1.id:
            return await _duplicate(db, p1, a1, existing, now)
        if is_movable(a1):
            return await _move(db, candidate, p1, a1, twin, description, now)
        if await _autonomous(db, a1, now):
            try:
                return await switch(db, p1, a1, twin, description, now, actor="system")
            except HTTPException:
                # A1 changed under the compare-and-set; the next pass looks again.
                return "raced"
        # Late: tailored already. Record the twin; the switch (R14) moves it.
        p1.employer_twin = twin_record(twin)
        _checked(p1, "late", now)
        await db.commit()
        return "late"


# --- the switch (R14) ---------------------------------------------------------------------------


async def _autonomous(db, application: HunterApplication, now: datetime) -> bool:
    """Whether the autopilot would act on `application` in `autonomous` mode,
    read exactly as it reads it (`leases.effective_mode`)."""
    profile = (
        await db.execute(select(HunterProfile).where(HunterProfile.user_id == application.user_id))
    ).scalar_one_or_none()
    if profile is None:
        return False
    override = None
    if application.search_id is not None:
        override = await db.scalar(
            select(HunterSearch.apply_mode_override).where(
                HunterSearch.id == application.search_id, HunterSearch.user_id == application.user_id
            )
        )
    return leases.effective_mode(profile, now, override) == AUTONOMOUS


def recorded_twin(posting: HunterPosting) -> Optional[Twin]:
    """The twin a late P1 recorded (`employer_twin`), as a `Twin`, or None
    when there is none or its apply URL no longer names the same job."""
    record = posting.employer_twin if isinstance(posting.employer_twin, dict) else None
    if not record or not isinstance(record.get("apply_url"), str):
        return None
    link = links.classify(record["apply_url"])
    if link.canonical_key != record.get("canonical_key") or not link.external_id:
        return None
    key = board_registry.harvestable(link)
    board = {"ats": key[0], "region": key[1], "token": key[2], "confidence": CONFIRMED} if key else None
    # Direct when P1's own apply link named the job; otherwise it was found by title.
    direct = bool(posting.apply_url) and links.classify(posting.apply_url).canonical_key == link.canonical_key
    return Twin(link, "direct" if direct else "title", board)


async def switch(
    db, p1: HunterPosting, a1: HunterApplication, twin: Twin, description: postings.JobDescription, now: datetime,
    *, actor: str, expected_version: Optional[int] = None,
) -> str:
    """R14: a late A1 onto the employer's posting, in one transaction.

    P2 is created (R10) or found (R12: A1 is then `skipped` as a duplicate);
    A1 goes `ready_for_review -> queued` with its package cleared, so it is
    tailored again on the employer's description; P1 becomes the alias.
    Commits. Returns `matched` or `duplicate`; a compare-and-set that misses
    raises 409 `version_conflict` and keeps nothing, P2 included.
    """
    candidate = Candidate(
        p1.id, p1.user_id, p1.company, p1.company_key or links.company_key(p1.company), p1.title,
        list(p1.locations or []), p1.apply_url,
    )
    existing = await _posting_for(db, p1.user_id, twin.link.canonical_key)
    if existing is not None and existing.id != p1.id:
        return await _duplicate(db, p1, a1, existing, now)
    board_id = await _twin_board_id(db, candidate, twin, now)
    p2 = _new_posting(p1, twin, description, board_id, now)
    try:
        async with db.begin_nested():
            db.add(p2)
            await db.flush()
    except IntegrityError:
        existing = await _posting_for(db, p1.user_id, twin.link.canonical_key)
        if existing is None:
            await db.rollback()
            raise conflict(VERSION_CONFLICT) from None
        return await _duplicate(db, p1, a1, existing, now)
    from_target = p1.target
    await pipeline.transition(
        db, a1, "queued", actor=actor, expected_version=expected_version,
        details={"target": p2.target},
        values={
            "posting_id": p2.id,
            "target": p2.target,
            "apply_url": p2.apply_url,
            "company_key": p2.company_key,
            "package_sha256": None,
            "answers_plan": None,
            "unverified_claims": None,
        },
    )
    p1.duplicate_of_id = p2.id
    _checked(p1, "matched", now)
    pipeline.record_event(
        db, a1, "employer_matched", actor=actor,
        details={"from_target": from_target, "to_target": p2.target, "board": link_board(twin), "match": twin.match},
    )
    user = await db.get(User, p1.user_id)
    if user is not None:
        await postings.score_fit(db, user, p2, a1)
    await postings.label_ghost(db, p2, now=now)
    await db.commit()
    return "matched"


async def check(session_factory: Callable, candidate: Candidate, ctx: _Pass) -> str:
    """One P1, start to finish. Returns its outcome for the tally."""
    outcome, twin = await find_twin(session_factory, candidate, ctx)
    if twin is not None and twin.match == "direct":
        description = await postings.fetch_description(twin.link, transport=ctx.transport, resolver=ctx.resolver)
        if description.block_reason is not None:
            await record_state(session_factory, candidate, "no_match", ctx.now)
            return "unreadable"
        if await direct_trusted(session_factory, candidate, twin, description):
            return await apply_twin(session_factory, candidate, twin, description, ctx.now)
        # The poster's link alone does not make it P1's job: looked for as any other (R9).
        logger.info("hunter_employer_direct_untrusted", posting_id=str(candidate.posting_id), ats=twin.link.target)
        outcome, twin = await find_twin(session_factory, candidate, ctx, direct=False)
    if outcome == "deferred":
        return "deferred"
    if twin is None:
        await record_state(session_factory, candidate, outcome, ctx.now)
        return outcome
    description = await postings.fetch_description(twin.link, transport=ctx.transport, resolver=ctx.resolver)
    if description.block_reason is not None:
        # The twin's job could not be read; looked for again in a day.
        await record_state(session_factory, candidate, "no_match", ctx.now)
        return "unreadable"
    if (twin.board or {}).get("confidence") != CONFIRMED and twin.match == "title":
        # A board the resolver only guessed from the name (R9).
        if not names_company(description.jd_text, candidate.company_key):
            await record_state(session_factory, candidate, "no_match", ctx.now)
            return "no_match"
    return await apply_twin(session_factory, candidate, twin, description, ctx.now)


async def run(session_factory: Callable, now: Optional[datetime] = None, transport=None, resolver=None) -> dict:
    """One match pass (R8). Returns a tally of outcomes."""
    if not settings.HUNTER_EMPLOYER_MATCH_ENABLED:
        return {}
    ctx = _Pass(now=now or utcnow(), transport=transport, resolver=resolver)
    async with session_factory() as db:
        candidates = await select_candidates(db, ctx.now)
    for candidate in candidates:
        try:
            outcome = await check(session_factory, candidate, ctx)
        except Exception as exc:  # noqa: BLE001 - one posting must not stop the pass
            outcome = "error"
            logger.error("hunter_employer_match_error", posting_id=str(candidate.posting_id), error=type(exc).__name__)
        ctx.tally[outcome] = ctx.tally.get(outcome, 0) + 1
    if ctx.tally:
        logger.info("hunter_employer_match_pass", **ctx.tally)
    return ctx.tally
