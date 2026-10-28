"""Which public boards a user is known to care about (spec 2026-10-28, R1, R15).

Every job link Hunter takes in - pasted, from an alert, from a board poll -
names the board it sits on whenever it is a Greenhouse, Lever or Ashby link.
`harvest` keeps one shared `boards` row per board and one `user_boards` row
per user and board, so the employer match can look a LinkedIn job up on the
boards its owner has already seen before it asks the resolver to guess.

Phase A harvests only the three form vendors. Workday tenants wait for
Phase B, and an EU Greenhouse board is skipped because its list host is not
on the fetch allowlist.

`vendor_apply_url` is the vendor's own apply page for a job, the URL the
browser worker's form adapter opens (`executors.executor_for`).
"""

import re
import uuid
from typing import Optional
from urllib.parse import quote

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterBoard, HunterUserBoard
from server.models.hunter._base import BOARD_ORIGINS
from server.schemas.hunter import BOARD_TOKEN_PATTERN
from server.services.hunter import links
from server.services.hunter.common import dialect_insert, utcnow

# The vendors `boards.ats` admits, and so the only ones harvested in Phase A.
HARVESTED_ATS = ("greenhouse", "lever", "ashby")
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


async def find_board(db: AsyncSession, ats: str, region: str, token: str) -> Optional[HunterBoard]:
    rows = (
        await db.execute(
            select(HunterBoard).where(
                HunterBoard.ats == ats,
                HunterBoard.region == (region or "global"),
                func.lower(HunterBoard.board_token) == (token or "").lower(),
            )
        )
    ).scalars().all()
    return rows[0] if rows else None


async def ensure_board(db: AsyncSession, ats: str, region: str, token: str, origin: str, now=None) -> HunterBoard:
    """The shared `boards` row for this board, created with `origin` when it
    is new. The caller commits."""
    if origin not in BOARD_ORIGINS:
        raise ValueError("unknown board origin")
    found = await find_board(db, ats, region, token)
    if found is not None:
        return found
    now = now or utcnow()
    await db.execute(
        dialect_insert(db)(HunterBoard)
        .values(
            id=uuid.uuid4(), ats=ats, region=region or "global", board_token=token, company_name=token,
            company_key=links.company_key(token), next_poll_at=now, consecutive_failures=0, origin=origin,
            created_at=now, updated_at=now,
        )
        .on_conflict_do_nothing()
    )
    return await find_board(db, ats, region, token)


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
    """Keep the board `link` names, for `user` (R1). Returns the board row, or
    None for a link that names no harvestable board. Idempotent; the caller
    commits."""
    key = harvestable(link)
    if key is None:
        return None
    board = await ensure_board(db, *key, origin=origin, now=now)
    if board is None:  # pragma: no cover - the insert above or a racing one made it
        return None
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
