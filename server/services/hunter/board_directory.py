"""The board directory: public job boards nobody has shown Hunter yet (spec
2026-10-28, R31).

Hunter learns most boards from what its users see (`board_registry.harvest`)
or add. The directory adds the rest from a file the operator downloads:

    python -m server.services.hunter.board_directory import --file F [--source common_crawl|csv]

- `common_crawl`: one record a line, either a CDX JSON object or a CDXJ line
  (`urlkey timestamp {json}`), whose `url` is read - so a downloaded index
  shard loads as it is;
- `csv`: a header with a `url` column, or with `ats` and `token` (and, for a
  Workday site, `site` and `host`). An `ats,token` row is turned into the
  vendor's board URL and read like a `url` row, so the two formats share one
  validation rule, and the board it classifies to must be the row's own.

`--source` defaults to `csv` for a `.csv` (or `.csv.gz`) file and to
`common_crawl` otherwise; a `.gz` file is read through gzip. The file is
streamed line by line; only the distinct boards are held in memory.

Every URL goes through `links.classify` and then `board_registry`'s rules -
`harvestable` (the token pattern and case folding; no EU Greenhouse or Ashby)
or `workday_site` (Workday's own host, on the fetch allowlist) - so a
directory board is one Hunter could have harvested. A line that is malformed
or names no such board is counted in `skipped` by reason and the import goes
on. The boards missing from `boards` are inserted with `origin='directory'`
in one transaction; a board that exists keeps its row and its origin. Each
run adds one `board_imports` row, so re-running a file adds no board but is
on record.

Nothing here makes a network call: the file is read, never the URLs in it.
The directory sweep (`discovery.lease_directory`, R32) is what polls these
boards, and only while `HUNTER_DIRECTORY_SWEEP_PER_HOUR` is above 0. The CLI
runs only under the `__main__` guard, so importing this module opens nothing.
"""

import argparse
import asyncio
import csv
import gzip
import hashlib
import json
import os
import re
import sys
import uuid
import zlib
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from typing import Callable, Iterable, Iterator, Optional, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterBoard, HunterBoardImport
from server.models.hunter._base import BOARD_IMPORT_SOURCES, DIRECTORY_ORIGIN
from server.schemas.hunter import BOARD_TOKEN_PATTERN
from server.services.hunter import board_registry, links
from server.services.hunter.common import dialect_insert, utcnow

UNKNOWN_LAYOUT = "unknown_layout"
# Boards per INSERT statement during an import.
INSERT_BATCH = 1000
MAX_URL_CHARS = 2048
# A line longer than this is not one record, and is never held whole (`bounded_lines`).
MAX_LINE_CHARS = 65_536
# The board page an `ats,token` row stands for; `links.classify` reads each
# one back as that board (`_board_root`).
FORM_BOARD_URLS = {
    "greenhouse": "https://boards.greenhouse.io/{token}",
    "lever": "https://jobs.lever.co/{token}",
    "ashby": "https://jobs.ashbyhq.com/{token}",
}
# A bare DNS name: no scheme, port, path, credentials or IP-literal brackets.
_HOSTNAME = re.compile(r"(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+")


class UnknownLayout(ValueError):
    """A CSV whose header has neither a `url` column nor `ats` and `token`."""


class Unreadable(Exception):
    """The file cannot be read or decoded. Raised before any session is opened,
    so a database error is never reported as one."""


# --- one board -------------------------------------------------------------------------


@dataclass(frozen=True)
class DirectoryBoard:
    ats: str
    region: str
    token: str
    site: Optional[str] = None
    host: Optional[str] = None

    @property
    def identity(self) -> tuple:
        return board_identity(self.ats, self.region, self.token, self.site)


def board_identity(ats: str, region: Optional[str], token: Optional[str], site: Optional[str]) -> tuple:
    """What two rows share when they are one board, as `board_registry.find_board`
    compares them: a form vendor's by `(ats, region, lower(token))`, a Workday
    site's by `(ats, lower(tenant), site)`."""
    if site is None:
        return ats, region or "global", (token or "").lower(), None
    return ats, "", (token or "").lower(), site.lower()


def board_of(url: str) -> Optional[DirectoryBoard]:
    """The board `url` names under `board_registry`'s rules, or None."""
    link = links.classify(url)
    key = board_registry.harvestable(link)
    if key is not None:
        return DirectoryBoard(*key)
    workday = board_registry.workday_site(link)
    if workday is not None:
        return DirectoryBoard(board_registry.WORKDAY, "global", workday.tenant, workday.site, workday.host)
    return None


def url_board(value) -> tuple[Optional[DirectoryBoard], Optional[str]]:
    """`(board, None)`, or `(None, reason)` for a value that names none."""
    if not isinstance(value, str) or not value.strip():
        return None, "no_url"
    if len(value) > MAX_URL_CHARS:
        return None, "url_too_long"
    try:
        board = board_of(value.strip())
    except ValueError:  # urlsplit: an unbalanced IPv6 bracket, say
        return None, "bad_url"
    return (board, None) if board is not None else (None, "not_a_board")


def _myworkdaysite(host: str) -> bool:
    return host == "myworkdaysite.com" or host.endswith(".myworkdaysite.com")


def row_board(row: dict) -> tuple[Optional[DirectoryBoard], Optional[str]]:
    """An `ats,token[,site,host]` row's board. Every part is checked before it
    goes into a URL, and the board the URL classifies to must be the row's."""
    ats = (row.get("ats") or "").strip().lower()
    token = (row.get("token") or "").strip()
    site = (row.get("site") or "").strip()
    host = (row.get("host") or "").strip().lower().rstrip(".")
    if ats in FORM_BOARD_URLS:
        if site or host:
            return None, "bad_row"  # a form vendor's host follows from its ats
        if not re.fullmatch(BOARD_TOKEN_PATTERN, token):
            return None, "bad_token"
        url = FORM_BOARD_URLS[ats].format(token=token)
    elif ats == board_registry.WORKDAY:
        if not (re.fullmatch(board_registry.WORKDAY_SEGMENT, token)
                and re.fullmatch(board_registry.WORKDAY_SEGMENT, site)):
            return None, "bad_token"
        if not _HOSTNAME.fullmatch(host):
            return None, "bad_host"
        # The two shapes `links._workday_root` reads as a career site's own page.
        url = f"https://{host}/recruiting/{token}/{site}" if _myworkdaysite(host) else f"https://{host}/{site}"
    else:
        return None, "unknown_ats"
    board, reason = url_board(url)
    if board is None:
        return None, reason
    if board.token.lower() != token.lower() or (board.site or "") != site.lower():
        return None, "other_board"
    return board, None


# --- the parser ------------------------------------------------------------------------


@dataclass
class Parsed:
    source: str
    rows_read: int = 0
    skipped: Counter = field(default_factory=Counter)
    # identity -> the first spelling of the board in the file
    boards: dict = field(default_factory=dict)

    def add(self, board: Optional[DirectoryBoard], reason: Optional[str]) -> None:
        self.rows_read += 1
        if board is None:
            self.skipped[reason] += 1
        else:
            self.boards.setdefault(board.identity, board)


def cdx_url(line: str):
    """The `url` of a CDX JSON line or a CDXJ line. ValueError when it is neither."""
    text = line.strip()
    if not text.startswith("{"):
        parts = text.split(" ", 2)
        if len(parts) < 3:
            raise ValueError("not a CDX line")
        text = parts[2]
    record = json.loads(text)
    if not isinstance(record, dict):
        raise ValueError("not a CDX record")
    return record.get("url")


def parse_cdx(lines: Iterable[str], parsed: Parsed) -> Parsed:
    for line in lines:
        if not line.strip():
            continue
        if len(line) > MAX_LINE_CHARS:
            parsed.add(None, "bad_line")
            continue
        try:
            url = cdx_url(line)
        except (ValueError, RecursionError):
            parsed.add(None, "bad_line")
            continue
        parsed.add(*url_board(url))
    return parsed


def parse_csv(rows: Iterable[Sequence[str]], parsed: Parsed) -> Parsed:
    """The first non-blank row is the header (stripped, lower-cased). A `url`
    column wins over `ats`/`token`; neither is `UnknownLayout`."""
    iterator = iter(rows)
    header = next((row for row in iterator if any((cell or "").strip() for cell in row)), None)
    names = [(cell or "").strip().lower() for cell in header or ()]
    if "url" in names:
        by_url = True
    elif "ats" in names and "token" in names:
        by_url = False
    else:
        raise UnknownLayout(UNKNOWN_LAYOUT)
    for row in iterator:
        if not any((cell or "").strip() for cell in row):
            continue
        cells: dict = {}
        for index, name in enumerate(names):
            if index < len(row) and name not in cells:
                cells[name] = row[index]
        parsed.add(*(url_board(cells.get("url")) if by_url else row_board(cells)))
    return parsed


def default_source(path: str) -> str:
    name = path.lower()
    return "csv" if name.endswith(".csv") or name.endswith(".csv.gz") else "common_crawl"


def _open_text(path: str, encoding: str):
    if path.lower().endswith(".gz"):
        return gzip.open(path, "rt", encoding=encoding, newline="")
    return open(path, encoding=encoding, newline="")


def bounded_lines(handle) -> Iterator[str]:
    """The file's lines, holding no more than `MAX_LINE_CHARS + 1` characters
    of one at a time: the rest of a longer line is read and dropped, and the
    line comes back cut to that length, which no parser reads as a board. A
    gzip that inflates to one endless line costs a read, not the memory."""
    while line := handle.readline(MAX_LINE_CHARS + 1):
        if len(line) > MAX_LINE_CHARS and line[-1] not in "\r\n":
            while (rest := handle.readline(MAX_LINE_CHARS + 1)) and rest[-1] not in "\r\n":
                pass
        yield line


def parse_file(path: str, source: str) -> Parsed:
    """Streams the file through its source's parser. Raises OSError (a gzip
    error is one), EOFError or zlib.error for a broken `.gz`,
    UnicodeDecodeError, csv.Error or `UnknownLayout`."""
    parsed = Parsed(source=source)
    if source == "csv":
        with _open_text(path, "utf-8-sig") as handle:
            return parse_csv(csv.reader(bounded_lines(handle)), parsed)
    with _open_text(path, "utf-8") as handle:
        return parse_cdx(bounded_lines(handle), parsed)


def file_sha256(path: str) -> str:
    """Of the file's raw bytes, a `.gz` as it is."""
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


# --- the import ------------------------------------------------------------------------


async def _existing(db: AsyncSession) -> set:
    rows = await db.execute(select(HunterBoard.ats, HunterBoard.region, HunterBoard.board_token, HunterBoard.site))
    return {board_identity(ats, region, token, site) for ats, region, token, site in rows.all()}


def _values(board: DirectoryBoard, now: datetime) -> dict:
    """A new row, shaped as `board_registry.ensure_board` inserts one."""
    return {
        "id": uuid.uuid4(), "ats": board.ats, "region": board.region, "board_token": board.token,
        "company_name": board.token, "company_key": links.company_key(board.token), "next_poll_at": now,
        "consecutive_failures": 0, "origin": DIRECTORY_ORIGIN, "site": board.site, "host": board.host,
        "created_at": now, "updated_at": now,
    }


async def import_file(
    session_factory: Callable, *, path: str, source: Optional[str] = None, now: Optional[datetime] = None
) -> dict:
    """Parses `path` and inserts the boards `boards` lacks, then one
    `board_imports` row, in one transaction. Returns the counts. A file that
    cannot be read (`Unreadable`) or a CSV of unknown layout (`UnknownLayout`)
    raises before a session is opened, so it writes nothing.

    The parse and the hash are blocking file reads, so they run in a thread.
    `boards_added` counts the rows the INSERTs returned: `ON CONFLICT DO
    NOTHING ... RETURNING` returns only the rows it inserted, on PostgreSQL
    and on SQLite alike, so a board a concurrent writer added first is seen,
    not added.
    """
    source = source or default_source(path)
    if source not in BOARD_IMPORT_SOURCES:
        raise ValueError(f"unknown source {source!r}")
    try:
        parsed = await asyncio.to_thread(parse_file, path, source)
        sha256 = await asyncio.to_thread(file_sha256, path)
    # gzip.BadGzipFile is an OSError; a truncated or corrupt .gz raises EOFError or zlib.error.
    except (OSError, UnicodeDecodeError, EOFError, zlib.error, csv.Error) as exc:
        raise Unreadable(str(exc)) from exc
    now = now or utcnow()
    filename = os.path.basename(path)[:255]
    added = 0
    async with session_factory() as db:
        try:
            existing = await _existing(db)
            missing = [board for identity, board in parsed.boards.items() if identity not in existing]
            for start in range(0, len(missing), INSERT_BATCH):
                batch = [_values(board, now) for board in missing[start:start + INSERT_BATCH]]
                # Targetless, so either partial unique index on `boards` (R26) turns a racing insert into a no-op.
                result = await db.execute(
                    dialect_insert(db)(HunterBoard).values(batch).on_conflict_do_nothing().returning(HunterBoard.id)
                )
                added += len(result.scalars().all())
            db.add(HunterBoardImport(
                id=uuid.uuid4(), source=source, filename=filename, sha256=sha256, rows_read=parsed.rows_read,
                boards_added=added, boards_seen=len(parsed.boards), imported_at=now, created_at=now, updated_at=now,
            ))
            await db.commit()
        except Exception:
            await db.rollback()
            raise
    return {
        "source": source,
        "filename": filename,
        "sha256": sha256,
        "rows_read": parsed.rows_read,
        "boards_seen": len(parsed.boards),
        "boards_added": added,
        "skipped": dict(sorted(parsed.skipped.items())),
    }


# --- the CLI ---------------------------------------------------------------------------


def _arguments(argv: Optional[Sequence[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m server.services.hunter.board_directory",
        description="Load public Greenhouse, Lever, Ashby and Workday boards into Hunter's board directory.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    load = commands.add_parser("import", help="add the boards a Common Crawl index or a CSV file names")
    load.add_argument("--file", required=True, dest="path")
    load.add_argument(
        "--source", choices=BOARD_IMPORT_SOURCES, default=None,
        help="default: csv for a .csv or .csv.gz file, common_crawl otherwise",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None, session_factory: Optional[Callable] = None) -> int:
    """Exit 0 with one JSON line of counts; 2, with nothing written, for a file
    that cannot be read or a CSV of unknown layout (and for a usage error)."""
    arguments = _arguments(argv)
    if session_factory is None:
        # The API's own session factory and environment; imported here so that
        # importing this module opens nothing.
        from server.db.database import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    try:
        summary = asyncio.run(import_file(session_factory, path=arguments.path, source=arguments.source))
    except UnknownLayout:
        print(UNKNOWN_LAYOUT, file=sys.stderr)
        return 2
    except Unreadable as exc:
        print(f"unreadable_file: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
