"""R31: the board directory import, through its own import function and CLI.

Every test runs under a socket guard: a connect of any kind raises, so the
import is shown to make no network call. The fixtures name boards prefixed
`dir`, and each test starts with no directory board and no import run, so the
counts do not depend on test order.
"""

import asyncio
import gzip
import hashlib
import io
import json
import shutil
import socket
import uuid
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter import HunterBoard, HunterBoardImport, HunterPosting, HunterUserBoard
from server.services.hunter import board_directory, board_registry
from tests.backend.hunter_helpers import db_session

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "hunter_board_directory"


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def refuse(*_args, **_kwargs):
        raise AssertionError("the board directory import made a network call")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)


@pytest_asyncio.fixture
async def clean_directory(setup_db):
    async with db_session() as db:
        ids = select(HunterBoard.id).where(HunterBoard.origin == "directory")
        await db.execute(delete(HunterUserBoard).where(HunterUserBoard.board_id.in_(ids)))
        await db.execute(update(HunterPosting).where(HunterPosting.board_id.in_(ids)).values(board_id=None))
        await db.execute(delete(HunterBoard).where(HunterBoard.origin == "directory"))
        await db.execute(delete(HunterBoardImport))
        await db.commit()


async def load(path, source=None):
    return await board_directory.import_file(db_session, path=str(path), source=source)


async def directory_boards() -> list[tuple]:
    async with db_session() as db:
        rows = await db.execute(
            select(HunterBoard.ats, HunterBoard.board_token, HunterBoard.site, HunterBoard.host)
            .where(HunterBoard.origin == "directory").order_by(HunterBoard.ats, HunterBoard.board_token)
        )
        return [tuple(row) for row in rows.all()]


async def imports() -> list[HunterBoardImport]:
    async with db_session() as db:
        return list((await db.execute(select(HunterBoardImport).order_by(HunterBoardImport.created_at))).scalars())


CDX_BOARDS = [
    ("ashby", "DirAshby-Gamma", None, None),
    ("greenhouse", "dirgh-alpha", None, None),
    ("lever", "dirlv-beta", None, None),
    ("workday", "dirwd-delta", "external", "dirwd-delta.wd5.myworkdayjobs.com"),
]


# --- formats ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cdx_json_lines(clean_directory):
    """One board per distinct (ats, region, token[, site]); a case-variant of a
    case-folded token is the same board. An EU Greenhouse board, a lookalike
    host and a bad token are refused; a malformed line is counted and skipped."""
    summary = await load(FIXTURES / "cdx.jsonl")
    assert summary == {
        "source": "common_crawl", "filename": "cdx.jsonl",
        "sha256": hashlib.sha256((FIXTURES / "cdx.jsonl").read_bytes()).hexdigest(),
        "rows_read": 13, "boards_seen": 4, "boards_added": 4,
        "skipped": {"bad_line": 2, "no_url": 2, "not_a_board": 4},
    }
    assert await directory_boards() == CDX_BOARDS
    [record] = await imports()
    assert (record.source, record.filename, record.sha256) == ("common_crawl", "cdx.jsonl", summary["sha256"])
    assert (record.rows_read, record.boards_seen, record.boards_added) == (13, 4, 4)
    async with db_session() as db:
        board = await board_registry.find_board(db, "greenhouse", "global", "dirgh-alpha")
    # Shaped as `ensure_board` makes a row: due now, no failures.
    assert board.next_poll_at is not None and board.consecutive_failures == 0
    assert board.company_key == "dirgh-alpha" and board.disabled_at is None and board.last_polled_at is None


@pytest.mark.asyncio
async def test_cdxj_lines_and_a_gzipped_shard(clean_directory, tmp_path):
    """A CDXJ line is read by its JSON part, and a `.gz` file through gzip; the
    sha256 is of the file's raw bytes."""
    summary = await load(FIXTURES / "index.cdxj")
    assert (summary["rows_read"], summary["boards_seen"], summary["boards_added"]) == (4, 2, 2)
    assert summary["skipped"] == {"bad_line": 1}
    assert await directory_boards() == [
        ("greenhouse", "dircdxj-one", None, None), ("lever", "dircdxj-two", None, None),
    ]
    shard = tmp_path / "CC-MAIN-2026-40-index.cdxj.gz"
    with gzip.open(shard, "wb") as handle:
        handle.write((FIXTURES / "index.cdxj").read_bytes())
    again = await load(shard)
    assert again["source"] == "common_crawl" and again["sha256"] == hashlib.sha256(shard.read_bytes()).hexdigest()
    assert (again["rows_read"], again["boards_seen"], again["boards_added"]) == (4, 2, 0)


@pytest.mark.asyncio
async def test_csv_url_layout(clean_directory, tmp_path):
    """The header is stripped and lower-cased; `--source` follows a `.csv` name,
    gzipped or not."""
    summary = await load(FIXTURES / "boards_url.csv")
    assert summary["source"] == "csv"
    assert (summary["rows_read"], summary["boards_seen"], summary["boards_added"]) == (3, 2, 2)
    assert summary["skipped"] == {"not_a_board": 1}
    assert await directory_boards() == [
        ("ashby", "dircsv-url-two", None, None), ("greenhouse", "dircsv-url-one", None, None),
    ]
    packed = tmp_path / "boards.csv.gz"
    with gzip.open(packed, "wb") as handle:
        handle.write((FIXTURES / "boards_url.csv").read_bytes())
    assert (await load(packed))["source"] == "csv"


@pytest.mark.asyncio
async def test_csv_ats_token_layout(clean_directory):
    """Each row is turned into its vendor's board URL and classified like a
    `url` row. A bad token, a host that is not a bare Workday hostname, a
    form-vendor row naming a site, an unknown vendor, and a row whose URL
    classifies to another tenant are refused."""
    summary = await load(FIXTURES / "boards_ats.csv")
    assert (summary["rows_read"], summary["boards_seen"], summary["boards_added"]) == (14, 5, 5)
    assert summary["skipped"] == {
        "bad_host": 1, "bad_row": 1, "bad_token": 3, "not_a_board": 2, "other_board": 1, "unknown_ats": 1,
    }
    assert await directory_boards() == [
        ("ashby", "dirats-ashby", None, None),
        ("greenhouse", "dirats-gh", None, None),
        ("lever", "dirats-lever", None, None),
        ("workday", "dirats-wd", "external", "dirats-wd.wd5.myworkdayjobs.com"),
        ("workday", "diratsrec", "careers", "wd3.myworkdaysite.com"),
    ]


def test_a_row_can_never_name_another_board():
    """Every part of an `ats,token` row is checked before it is put in a URL."""
    for row, reason in (
        ({"ats": "greenhouse", "token": "acme/jobs/1"}, "bad_token"),
        ({"ats": "lever", "token": "acme?x=1"}, "bad_token"),
        ({"ats": "ashby", "token": "acme#x"}, "bad_token"),
        ({"ats": "workday", "token": "acme", "site": "External", "host": "acme.wd5.myworkdayjobs.com:8443"},
         "bad_host"),
        ({"ats": "workday", "token": "acme", "site": "External", "host": "user@acme.wd5.myworkdayjobs.com"},
         "bad_host"),
        ({"ats": "workday", "token": "acme", "site": "External", "host": "acme.wd5.myworkdayjobs.com/x"},
         "bad_host"),
        ({"ats": "workday", "token": "acme", "site": "", "host": "acme.wd5.myworkdayjobs.com"}, "bad_token"),
        ({"ats": "workday", "token": "acme", "site": "External", "host": "other.wd5.myworkdayjobs.com"},
         "other_board"),
        ({"ats": "workday", "token": "acme", "site": "job", "host": "acme.wd5.myworkdayjobs.com"}, "not_a_board"),
    ):
        assert board_directory.row_board(row) == (None, reason), row
    board, reason = board_directory.row_board(
        {"ats": "workday", "token": "ACME", "site": "External", "host": "ACME.wd5.myworkdayjobs.com."}
    )
    assert reason is None and (board.token, board.site, board.host) == ("acme", "external", "acme.wd5.myworkdayjobs.com")


# --- idempotence -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_rerun_adds_no_board_and_records_a_second_run(clean_directory):
    first = await load(FIXTURES / "cdx.jsonl")
    second = await load(FIXTURES / "cdx.jsonl")
    assert (first["boards_added"], second["boards_added"]) == (4, 0)
    assert second["boards_seen"] == 4 and second["sha256"] == first["sha256"]
    assert await directory_boards() == CDX_BOARDS
    assert [(record.boards_added, record.boards_seen) for record in await imports()] == [(4, 4), (0, 4)]


@pytest.mark.asyncio
async def test_an_existing_board_keeps_its_origin(clean_directory, tmp_path):
    """A board a user harvested (in any spelling) is seen, not added, and its
    row is left as it is."""
    harvested, manual = f"dirkeep{uuid.uuid4().hex[:8]}", f"DirKeep{uuid.uuid4().hex[:8]}"
    async with db_session() as db:
        await board_registry.ensure_board(db, "greenhouse", "global", harvested, "harvested")
        await board_registry.ensure_board(db, "ashby", "global", manual, "manual")
        await db.commit()
    path = tmp_path / "boards.csv"
    path.write_text(
        f"ats,token\ngreenhouse,{harvested.upper()}\nashby,{manual.lower()}\nlever,{harvested}\n", encoding="utf-8"
    )
    summary = await load(path)
    assert (summary["boards_seen"], summary["boards_added"]) == (3, 1)
    async with db_session() as db:
        origins = dict((await db.execute(
            select(HunterBoard.ats, HunterBoard.origin).where(HunterBoard.board_token.in_([harvested, manual]))
        )).all())
    assert origins == {"greenhouse": "harvested", "ashby": "manual", "lever": "directory"}


def test_only_the_directory_may_create_a_directory_board_and_nobody_follows_one():
    async def follow_with_directory():
        await board_registry.follow(None, uuid.uuid4(), uuid.uuid4(), "directory")

    with pytest.raises(ValueError):
        asyncio.run(follow_with_directory())


# --- the CLI ---------------------------------------------------------------------------


def _session_factory(tmp_path):
    """A file-backed SQLite with just the two tables, for a CLI run in its own
    event loop (`main` calls `asyncio.run`)."""
    url = f"sqlite+aiosqlite:///{tmp_path / 'directory.db'}"

    async def create():
        engine = create_async_engine(url, poolclass=NullPool).execution_options(
            schema_translate_map={HUNTER_SCHEMA: None}
        )
        async with engine.begin() as conn:
            await conn.run_sync(lambda sync: HunterBoard.__table__.create(sync))
            await conn.run_sync(lambda sync: HunterBoardImport.__table__.create(sync))
        await engine.dispose()

    asyncio.run(create())
    engine = create_async_engine(url, poolclass=NullPool).execution_options(schema_translate_map={HUNTER_SCHEMA: None})
    return async_sessionmaker(engine, expire_on_commit=False)


def test_a_line_is_never_held_whole():
    """An over-long line comes back cut at `MAX_LINE_CHARS + 1` with the rest
    dropped, so the line after it is read as it is."""
    limit = board_directory.MAX_LINE_CHARS
    handle = io.StringIO("x" * (3 * limit) + "\n" + "short\n" + "y" * (limit + 1))
    lines = list(board_directory.bounded_lines(handle))
    assert [len(line) for line in lines] == [limit + 1, 6, limit + 1]
    assert lines[1] == "short\n"


@pytest.mark.asyncio
async def test_an_over_long_line_is_skipped_and_the_next_one_read(clean_directory, tmp_path):
    path = tmp_path / "long.jsonl"
    path.write_text(
        '{"url": "' + "x" * (2 * board_directory.MAX_LINE_CHARS) + '"}\n'
        + json.dumps({"url": "https://boards.greenhouse.io/dirgh-afterlong"}) + "\n"
    )
    summary = await load(path)
    assert (summary["rows_read"], summary["boards_added"], summary["skipped"]) == (2, 1, {"bad_line": 1})


def test_the_cli_prints_one_json_line(tmp_path, capsys):
    factory = _session_factory(tmp_path)
    source = tmp_path / "shard.cdxj"
    shutil.copy(FIXTURES / "index.cdxj", source)
    assert board_directory.main(["import", "--file", str(source)], factory) == 0
    [line] = capsys.readouterr().out.strip().splitlines()
    summary = json.loads(line)
    assert sorted(summary) == ["boards_added", "boards_seen", "filename", "rows_read", "sha256", "skipped", "source"]
    assert (summary["source"], summary["boards_added"], summary["boards_seen"]) == ("common_crawl", 2, 2)
    assert board_directory.main(["import", "--file", str(source), "--source", "common_crawl"], factory) == 0
    assert json.loads(capsys.readouterr().out)["boards_added"] == 0


@pytest.mark.parametrize("name, content, message", [
    ("missing.jsonl", None, "unreadable_file"),
    ("latin1.jsonl", '{"url": "https://boards.greenhouse.io/café"}\n'.encode("latin-1"), "unreadable_file"),
    ("broken.jsonl.gz", b"\x1f\x8b\x08\x00 this is not gzip data", "unreadable_file"),
    ("unknown_layout.csv", (FIXTURES / "unknown_layout.csv").read_bytes(), "unknown_layout"),
    ("empty.csv", b"", "unknown_layout"),
])
def test_the_cli_exits_2_and_writes_nothing(tmp_path, capsys, name, content, message):
    def never():
        raise AssertionError("a session was opened for a file that cannot be read")

    path = tmp_path / name
    if content is not None:
        path.write_bytes(content)
    assert board_directory.main(["import", "--file", str(path)], session_factory=never) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and captured.err.strip().startswith(message)


def test_the_cli_refuses_an_unknown_source():
    with pytest.raises(SystemExit):
        board_directory.main(["import", "--file", "x.csv", "--source", "warc"])
