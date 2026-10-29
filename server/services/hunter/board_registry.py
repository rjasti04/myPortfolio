"""Which public boards a user is known to care about (spec 2026-10-28, R1, R15).

Every job link Hunter takes in - pasted, from an alert, from a board poll -
names the board it sits on whenever it is a Greenhouse, Lever or Ashby link.
`harvest` keeps one shared `boards` row per board and one `user_boards` row
per user and board, so the employer match can look a LinkedIn job up on the
boards its owner has already seen before it asks the resolver to guess.

The three form vendors are keyed `(ats, region, token)`. From Phase B a
Workday career site is kept too, keyed `(workday, tenant, site)` with the host
its search is POSTed to (R26) - only when that host is Workday's own
(`portal_vendors.vendor_for_host`) and on the fetch allowlist. An EU
Greenhouse board is skipped because its list host is not on the allowlist.

`vendor_apply_url` is the vendor's own apply page for a job, the URL the
browser worker's form adapter opens (`executors.executor_for`).
"""

import re
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Optional
from urllib.parse import quote, urlsplit

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterBoard, HunterUserBoard
from server.models.hunter._base import BOARD_ORIGINS, BOARD_ROW_ORIGINS
from server.schemas.hunter import BOARD_TOKEN_PATTERN
from server.schemas.hunter_discovery import BoardIn, BoardOut
from server.services.hunter import fetch, links, portal_vendors
from server.services.hunter.common import dialect_insert, not_found, too_many, unprocessable, utcnow

# The form vendors, keyed `(ats, region, token)`; Workday is keyed by site (R26).
HARVESTED_ATS = ("greenhouse", "lever", "ashby")
WORKDAY = "workday"
# A Workday tenant or site goes into the search path as one segment
# (`/wday/cxs/{tenant}/{site}/jobs`, `fetch.WORKDAY_SEARCH_PATH`).
WORKDAY_SEGMENT = r"[A-Za-z0-9_-]{1,100}"
# Slugs these vendors treat case-insensitively: one spelling keeps one row
# (`schemas.hunter.SearchBoard` lowercases them the same way).
CASE_FOLDED_ATS = ("greenhouse", "lever")


def board_key(ats: str, region: str, token: str) -> tuple[str, str, str]:
    """The identity two board rows share when they are the same board."""
    return ats, region or "global", (token or "").lower()


def harvestable(link: links.ParsedLink) -> Optional[tuple[str, str, str]]:
    """`(ats, region, token)` for a link `harvest` keeps, or None."""
    if link.target not in HARVESTED_ATS or not link.board:
        return None
    region = link.region or "global"
    if link.target == "greenhouse" and region != "global":
        # boards-api.eu.greenhouse.io is not on the allowlist.
        return None
    if link.target == "ashby" and region != "global":
        return None
    if not re.fullmatch(BOARD_TOKEN_PATTERN, link.board):
        return None
    token = link.board.lower() if link.target in CASE_FOLDED_ATS else link.board
    return link.target, region, token


@dataclass(frozen=True)
class WorkdaySite:
    """A Workday career site: `tenant` is `boards.board_token`."""

    tenant: str
    site: str
    host: str


def workday_site(link: links.ParsedLink) -> Optional[WorkdaySite]:
    """The career site a Workday link names, or None. The host must be
    Workday's own and on the fetch allowlist (R26)."""
    if link.target != WORKDAY or not link.board or not link.site:
        return None
    if not (re.fullmatch(WORKDAY_SEGMENT, link.board) and re.fullmatch(WORKDAY_SEGMENT, link.site)):
        return None
    host = (urlsplit(link.canonical_url).hostname or "").lower().rstrip(".")
    if len(host) > 253 or portal_vendors.vendor_for_host(host) != WORKDAY:
        return None
    if not fetch.host_allowed(f"https://{host}/"):
        return None
    return WorkdaySite(link.board.lower(), link.site.lower(), host)


async def find_board(
    db: AsyncSession, ats: str, region: str, token: str, site: Optional[str] = None
) -> Optional[HunterBoard]:
    query = select(HunterBoard).where(
        HunterBoard.ats == ats, func.lower(HunterBoard.board_token) == (token or "").lower()
    )
    if site is None:
        query = query.where(HunterBoard.region == (region or "global"), HunterBoard.site.is_(None))
    else:
        query = query.where(HunterBoard.site == site)
    rows = (await db.execute(query)).scalars().all()
    return rows[0] if rows else None


async def ensure_board(
    db: AsyncSession, ats: str, region: str, token: str, origin: str, now=None, *,
    site: Optional[str] = None, host: Optional[str] = None,
) -> HunterBoard:
    """The shared `boards` row for this board, created with `origin` when it
    is new. A Workday board passes its `site` and `host`. The caller commits."""
    if origin not in BOARD_ROW_ORIGINS:
        raise ValueError("unknown board origin")
    found = await find_board(db, ats, region, token, site)
    if found is not None:
        return found
    now = now or utcnow()
    # Targetless, so either partial unique index (R26) turns a racing insert into a no-op.
    await db.execute(
        dialect_insert(db)(HunterBoard)
        .values(
            id=uuid.uuid4(), ats=ats, region=region or "global", board_token=token, company_name=token,
            company_key=links.company_key(token), next_poll_at=now, consecutive_failures=0, origin=origin,
            site=site, host=host, created_at=now, updated_at=now,
        )
        .on_conflict_do_nothing()
    )
    return await find_board(db, ats, region, token, site)


async def ensure_link_board(db: AsyncSession, link: links.ParsedLink, origin: str, now=None) -> Optional[HunterBoard]:
    """The `boards` row for the board `link` names - a form vendor's or a
    Workday site's - or None when it names none Hunter keeps. The caller commits."""
    key = harvestable(link)
    if key is not None:
        return await ensure_board(db, *key, origin=origin, now=now)
    workday = workday_site(link)
    if workday is not None:
        return await ensure_board(
            db, WORKDAY, "global", workday.tenant, origin, now=now, site=workday.site, host=workday.host
        )
    return None


async def follow(db: AsyncSession, user_id, board_id, origin: str, now=None) -> None:
    """The user's `user_boards` row for the board; a repeat is a no-op."""
    if origin not in BOARD_ORIGINS:
        raise ValueError("unknown board origin")
    now = now or utcnow()
    await db.execute(
        dialect_insert(db)(HunterUserBoard)
        .values(id=uuid.uuid4(), user_id=user_id, board_id=board_id, origin=origin, created_at=now, updated_at=now)
        .on_conflict_do_nothing()
    )


async def harvest(db: AsyncSession, user, link: links.ParsedLink, origin: str = "harvested", now=None):
    """Keep the board `link` names, for `user` (R1, R26). Returns the board row, or
    None for a link that names no harvestable board. Idempotent; the caller
    commits."""
    board = await ensure_link_board(db, link, origin, now=now)
    if board is None:
        return None
    if origin in CAPPED_ORIGINS:
        # The directory sweep and the keyword search never take a user past
        # `BOARDS_PER_USER` (R29, R32, R35): past it, the job still counts but
        # its board is not followed.
        follows = select(func.count()).select_from(HunterUserBoard).where(HunterUserBoard.user_id == user.id)
        if (await db.execute(follows)).scalar_one() >= BOARDS_PER_USER:
            return board
    await follow(db, user.id, board.id, origin, now=now)
    return board


def vendor_apply_url(link: links.ParsedLink) -> str:
    """The vendor's own apply page for a job (R15). `links.classify` of the
    result gives `link`'s canonical key back."""
    if link.external_id and link.board:
        # Each part is percent-encoded whole, so neither can add a parameter or a path.
        board, job = quote(link.board, safe=""), quote(link.external_id, safe="")
        if link.target == "greenhouse":
            host = "boards.eu.greenhouse.io" if link.region == "eu" else "boards.greenhouse.io"
            return f"https://{host}/embed/job_app?for={board}&token={job}"
        if link.target == "lever":
            host = "jobs.eu.lever.co" if link.region == "eu" else "jobs.lever.co"
            return f"https://{host}/{board}/{job}"
        if link.target == "ashby":
            return f"https://jobs.ashbyhq.com/{board}/{job}"
    # Workday and the portal vendors: their canonical posting URL.
    return link.canonical_url


# --- the user's own boards (spec 2026-10-28, R29) ----------------------------------------------

# At most this many boards a user follows before a manual add is refused, and
# this many manual adds an hour - counted from `user_boards.created_at`, as
# `postings._links_in_last_hour` counts pasted links.
BOARDS_PER_USER = 500
BOARD_ADDS_PER_HOUR = 60
# Follows Hunter adds by itself, in bulk, from a source the user did not pick
# a job from: held to `BOARDS_PER_USER` too.
CAPPED_ORIGINS = ("directory_match", "search_api")
KNOWN_BOARDS_LIMIT = 500


def board_out(board: HunterBoard, followed: HunterUserBoard) -> BoardOut:
    return BoardOut(
        id=board.id, ats=board.ats, token=board.board_token, site=board.site, company_name=board.company_name,
        origin=followed.origin, muted=followed.muted_at is not None,
    )


async def known_boards(db: AsyncSession, user, limit: int = KNOWN_BOARDS_LIMIT) -> list[BoardOut]:
    """The boards `user` follows, newest first."""
    rows = (
        await db.execute(
            select(HunterBoard, HunterUserBoard)
            .join(HunterUserBoard, HunterUserBoard.board_id == HunterBoard.id)
            .where(HunterUserBoard.user_id == user.id)
            .order_by(HunterUserBoard.created_at.desc(), HunterUserBoard.id)
            .limit(limit)
        )
    ).all()
    return [board_out(board, followed) for board, followed in rows]


async def _followed(db: AsyncSession, user_id, board_id) -> Optional[HunterUserBoard]:
    return await db.scalar(
        select(HunterUserBoard).where(HunterUserBoard.user_id == user_id, HunterUserBoard.board_id == board_id)
    )


async def _existing_board(db: AsyncSession, link: links.ParsedLink) -> Optional[HunterBoard]:
    key = harvestable(link)
    if key is not None:
        return await find_board(db, *key)
    workday = workday_site(link)
    if workday is not None:
        return await find_board(db, WORKDAY, "global", workday.tenant, workday.site)
    return None


def _rehost(board: HunterBoard, link: links.ParsedLink, now) -> bool:
    """Whether a manual add moved a Workday site to the host its URL names.

    A site is keyed without its host, so the first link to name it - often a
    harvested apply URL, never fetched - fixed the host. A row that is not
    healthy (disabled, failing, or never answered 200) takes the manual add's
    host and is made due again; a healthy row's host is never changed, and
    harvest never rewrites one."""
    workday = workday_site(link)
    if board.ats != WORKDAY or workday is None or (board.host or "").lower() == workday.host:
        return False
    if board.disabled_at is None and not board.consecutive_failures and board.last_http_status == 200:
        return False
    board.host = workday.host
    board.disabled_at = None
    board.consecutive_failures = 0
    board.next_poll_at = now
    board.etag = None
    board.last_modified = None
    board.updated_at = now
    return True


async def add_board(db: AsyncSession, user, data: BoardIn) -> BoardOut:
    """`POST /hunter/boards`: follow the board a careers or board URL names
    (`origin='manual'`). A board the user follows already is returned as it
    is, unmuted. 422 `unknown_board` for a URL that names no board Hunter can
    poll, 422 `boards_limit` past `BOARDS_PER_USER`, 429 `too_many_boards`
    past `BOARD_ADDS_PER_HOUR`. Nothing is fetched. A Workday site that is
    not healthy takes the URL's host (`_rehost`)."""
    link = links.classify(str(data.url))
    if harvestable(link) is None and workday_site(link) is None:
        raise unprocessable("unknown_board")
    now = utcnow()
    board = await _existing_board(db, link)
    if board is not None:
        changed = _rehost(board, link, now)
        followed = await _followed(db, user.id, board.id)
        if followed is not None:
            if followed.muted_at is not None:
                followed.muted_at = None
                followed.updated_at = now
                changed = True
            if changed:
                await db.commit()
            return board_out(board, followed)
    count = select(func.count()).select_from(HunterUserBoard).where(HunterUserBoard.user_id == user.id)
    if (await db.execute(count)).scalar_one() >= BOARDS_PER_USER:
        raise unprocessable("boards_limit")
    recent = count.where(HunterUserBoard.origin == "manual", HunterUserBoard.created_at >= now - timedelta(hours=1))
    if (await db.execute(recent)).scalar_one() >= BOARD_ADDS_PER_HOUR:
        raise too_many("too_many_boards")
    board = await ensure_link_board(db, link, "manual", now=now)
    if board is None:  # pragma: no cover - the insert above or a racing one made it
        raise unprocessable("unknown_board")
    await follow(db, user.id, board.id, "manual", now=now)
    await db.commit()
    return board_out(board, await _followed(db, user.id, board.id))


async def set_muted(db: AsyncSession, user, board_id, muted: bool) -> BoardOut:
    """`PATCH /hunter/boards/{id}`: mute or unmute the caller's own follow of
    the board. 404 when the caller does not follow it."""
    followed = await _followed(db, user.id, board_id)
    if followed is None:
        raise not_found()
    if muted != (followed.muted_at is not None):
        followed.muted_at = utcnow() if muted else None
        followed.updated_at = utcnow()
        await db.commit()
    board = await db.get(HunterBoard, board_id)
    return board_out(board, followed)
