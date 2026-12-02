"""R80: `quant.instruments`, refreshed by the worker from each passed snapshot.

The ingest-level tests drive the real ingest against the vendor stub of
`test_quant_ingest.py`; the builder and upsert tests use a fixture lake
written directly. Every test has its own in-memory database (`quant_db`).
"""

import datetime as dt
import logging
import uuid

import polars as pl
import pytest
import pytest_asyncio
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant.research import QuantDataSnapshot, QuantEvent, QuantInstrument
from server.quant_worker.data import instruments, pit
from server.quant_worker.data.calendar import load_calendar
from server.quant_worker.data.lake import open_version
from tests.backend.quant.test_quant_ingest import (
    bdays,
    build_lake,
    lake_bars,
    lake_tickers,
    one_stock_vendor,
    run_ingest,
)

ETF = "ETF"


@pytest_asyncio.fixture
async def quant_db():
    """Its own database, as in test_quant_ingest: "the latest passed snapshot" is global state."""
    engine = create_async_engine(
        "sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


async def _rows(factory) -> dict[int, QuantInstrument]:
    async with factory() as session:
        result = await session.execute(select(QuantInstrument))
        return {row.permaticker: row for row in result.scalars()}


async def _snapshot(factory, session_date: dt.date) -> uuid.UUID:
    """A passed `data_snapshots` row for the upsert's foreign key."""
    snapshot_id = uuid.uuid4()
    async with factory() as session:
        session.add(QuantDataSnapshot(
            id=snapshot_id, kind="daily", session_date=session_date, status="passed", checksum="0" * 64,
            created_at=dt.datetime.now(dt.timezone.utc),
        ))
        await session.commit()
    return snapshot_id


def _three_listing_vendor(s):
    """ZZZ (an equity, every session), FFF (a fund, every session), OLD (an
    equity delisted after s[2]) and an SF1-only row, which is not a listing."""
    vendor = one_stock_vendor(s)
    vendor.ticker(300, "FFF", s[0], s[-1], table="SFP", category=ETF, exchange="NYSEARCA")
    for day in s:
        vendor.bar("FFF", day, 50.0, dataset="sfp", volume=200_000)
    vendor.ticker(400, "OLD", s[0], s[2], delisted=True)
    for day in s[:3]:
        vendor.bar("OLD", day, 5.0)
    vendor.ticker(500, "FUND", s[0], s[-1], table="SF1")
    return vendor


# --- R80 checks -----------------------------------------------------------------

@pytest.mark.asyncio
async def test_refresh_after_passed_snapshot(tmp_path, quant_db):
    s = bdays(dt.date(2023, 3, 6), 8)
    vendor = _three_listing_vendor(s)

    result = await run_ingest("backfill", vendor, tmp_path, quant_db, s[-1])
    assert result.status == "passed", result.issues

    rows = await _rows(quant_db)
    assert set(rows) == {200, 300, 400}  # the SF1 row is no SEP or SFP listing
    assert {row.snapshot_id for row in rows.values()} == {result.snapshot_id}
    stock, fund, gone = rows[200], rows[300], rows[400]
    assert (stock.ticker, stock.table_name, stock.is_delisted) == ("ZZZ", "SEP", False)
    assert (fund.ticker, fund.table_name, fund.category, fund.exchange) == ("FFF", "SFP", ETF, "NYSEARCA")
    assert (gone.ticker, gone.is_delisted, gone.last_price_date) == ("OLD", True, s[2])
    assert (stock.first_price_date, stock.last_price_date) == (s[0], s[-1])
    assert (stock.sector, stock.industry) == ("Tech", "Software")
    # Calendar sessions from the first bar to the last, both ends included.
    assert (stock.sessions, fund.sessions, gone.sessions) == (8, 8, 3)
    # The 63-session median of close x volume to the snapshot's last session;
    # a session without a bar counts as zero (pit.median_dollar_volume).
    assert stock.median_dollar_volume == pytest.approx(20.0 * 1_000_000)
    assert fund.median_dollar_volume == pytest.approx(50.0 * 200_000)
    assert gone.median_dollar_volume == 0.0
    # PR 4 fills these.
    for row in rows.values():
        assert (row.alpaca_tradable, row.alpaca_fractionable, row.alpaca_checked_at) == (None, None, None)


@pytest.mark.asyncio
async def test_failed_snapshot_leaves_instruments(tmp_path, quant_db):
    s = bdays(dt.date(2023, 3, 6), 6)
    # A failed first snapshot writes nothing.
    vendor = one_stock_vendor(s[:5])
    failed = await run_ingest("backfill", vendor, tmp_path, quant_db, s[5])
    assert failed.status == "failed"
    assert await _rows(quant_db) == {}

    passed = await run_ingest("backfill", vendor, tmp_path, quant_db, s[4])
    assert passed.status == "passed", passed.issues
    before = await _rows(quant_db)
    assert before[200].ticker == "ZZZ" and before[200].snapshot_id == passed.snapshot_id

    # The vendor renames the symbol and lists a new one, but the file for the
    # expected session never came: stale, so failed - and nothing moves.
    vendor.tables["tickers"][0]["ticker"] = "ZZY"
    vendor.ticker(201, "NEW", s[0], s[4])
    stale = await run_ingest("backfill", vendor, tmp_path, quant_db, s[5])
    assert stale.status == "failed"
    after = await _rows(quant_db)
    assert set(after) == {200}
    assert after[200].ticker == "ZZZ" and after[200].snapshot_id == passed.snapshot_id
    assert after[200].updated_at == before[200].updated_at
    async with quant_db() as session:
        events = (await session.execute(select(QuantEvent))).scalars().all()
    assert events == []


# --- the builder ------------------------------------------------------------------

def _fixture_lake(path):
    """70 equity sessions; a fund listed for the last 10; a listing with
    TICKERS dates and no bars; one with neither; one permaticker listed in
    SEP and SFP; an SF1 row and a symbol too long for the column."""
    days = bdays(dt.date(2022, 1, 3), 70)
    volumes = [float(1_000 * (i + 1)) for i in range(70)]
    sep = pl.concat([
        lake_bars(1, "AAA", days, 10.0).with_columns(pl.Series("volume", volumes)),
        lake_bars(6, "BOTH", days[:5], 7.0),
    ])
    sfp = pl.concat([lake_bars(2, "ETFX", days[-10:], 30.0), lake_bars(6, "BOTH", days[-5:], 8.0)])
    tickers = lake_tickers([
        {"perma": 1, "ticker": "AAA", "first": days[0], "last": days[-1]},
        {"perma": 2, "ticker": "ETFX", "table": "SFP", "category": ETF, "first": days[-10], "last": days[-1]},
        {"perma": 3, "ticker": "NOBARS", "first": days[20], "last": days[29], "delisted": True},
        {"perma": 4, "ticker": "NODATE", "first": None, "last": None},
        {"perma": 6, "ticker": "BOTH", "first": days[0], "last": days[4]},
        {"perma": 6, "ticker": "BOTHF", "table": "SFP", "category": ETF, "first": days[-5], "last": days[-1]},
        {"perma": 1, "ticker": "AAA", "table": "SF1", "first": days[0], "last": days[-1]},
        {"perma": 7, "ticker": "X" * 17, "first": days[0], "last": days[-1]},
    ])
    return build_lake(path, sep=sep, sfp=sfp, tickers=tickers), days, volumes


def test_sessions_and_median_dollar_volume(tmp_path):
    lake, days, volumes = _fixture_lake(tmp_path)
    rows = {row["permaticker"]: row for row in instruments.build_instruments(lake)}
    assert set(rows) == {1, 2, 3, 4, 6}  # no SF1 listing, no over-long symbol
    assert [row["permaticker"] for row in instruments.build_instruments(lake)] == [1, 2, 3, 4, 6]

    assert rows[1]["sessions"] == 70
    # 63 sessions to the last, the median of 10 x volume over days[7:].
    expected = sorted(10.0 * v for v in volumes[7:])[31]
    assert rows[1]["median_dollar_volume"] == pytest.approx(expected)
    calendar = load_calendar(lake)
    adv = pit.median_dollar_volume(lake, days[-1], calendar=calendar).row(0, named=True)
    assert adv["median_dollar_volume"] == pytest.approx(rows[1]["median_dollar_volume"])

    # The fund's own bars: 10 sessions, and 53 of its 63 count as zero.
    assert rows[2]["table_name"] == "SFP" and rows[2]["category"] == ETF
    assert rows[2]["sessions"] == 10
    assert rows[2]["median_dollar_volume"] == 0.0
    # No bars: TICKERS' dates on the session calendar; no liquidity known.
    assert rows[3]["sessions"] == 10 and rows[3]["median_dollar_volume"] is None
    assert rows[3]["is_delisted"] is True
    assert (rows[3]["first_price_date"], rows[3]["last_price_date"]) == (days[20], days[29])
    # Nothing at all: 0 sessions, NULL dates and liquidity.
    assert (rows[4]["sessions"], rows[4]["first_price_date"], rows[4]["median_dollar_volume"]) == (0, None, None)
    # Listed in both tables: the listing with the latest last price date, and its own bars.
    assert (rows[6]["ticker"], rows[6]["table_name"], rows[6]["sessions"]) == ("BOTHF", "SFP", 5)
    assert rows[6]["median_dollar_volume"] == 0.0


def test_count_sessions():
    days = tuple(bdays(dt.date(2022, 1, 3), 10))
    assert instruments.count_sessions(days, days[0], days[-1]) == 10
    assert instruments.count_sessions(days, days[2], days[2]) == 1
    assert instruments.count_sessions(days, dt.date(2022, 1, 1), days[1]) == 2  # a weekend start
    assert instruments.count_sessions(days, days[5], days[1]) == 0
    assert instruments.count_sessions(days, None, days[1]) == 0
    assert instruments.count_sessions((), days[0], days[1]) == 0


def test_no_tickers_builds_nothing(tmp_path):
    lake = build_lake(tmp_path, sep=lake_bars(1, "AAA", bdays(dt.date(2022, 1, 3), 3), 10.0))
    assert instruments.build_instruments(lake) == []


# --- the upsert -------------------------------------------------------------------

@pytest.mark.asyncio
async def test_upsert_updates_in_place_and_never_deletes(tmp_path, quant_db):
    days = bdays(dt.date(2022, 1, 3), 5)
    first = build_lake(
        tmp_path / "one",
        sep=pl.concat([lake_bars(1, "AAA", days, 10.0), lake_bars(2, "BBB", days, 20.0)]),
        tickers=lake_tickers([
            {"perma": 1, "ticker": "AAA", "first": days[0], "last": days[-1]},
            {"perma": 2, "ticker": "BBB", "first": days[0], "last": days[-1]},
        ]),
    )
    snap_one = await _snapshot(quant_db, days[-1])
    assert await instruments.refresh_instruments(quant_db, first, snap_one) == 2

    more = bdays(dt.date(2022, 1, 3), 7)
    second = build_lake(
        tmp_path / "two",
        sep=lake_bars(1, "AAX", more, 11.0),
        tickers=lake_tickers([{"perma": 1, "ticker": "AAX", "first": more[0], "last": more[-1], "delisted": True}]),
    )
    snap_two = await _snapshot(quant_db, more[-1])
    assert await instruments.refresh_instruments(quant_db, second, snap_two) == 1

    rows = await _rows(quant_db)
    assert set(rows) == {1, 2}  # BBB left TICKERS; its row stays, as it was
    assert (rows[1].ticker, rows[1].is_delisted, rows[1].sessions, rows[1].snapshot_id) == ("AAX", True, 7, snap_two)
    assert rows[1].median_dollar_volume == pytest.approx(11.0 * 1_000_000)
    assert (rows[2].ticker, rows[2].sessions, rows[2].snapshot_id) == ("BBB", 5, snap_one)


@pytest.mark.asyncio
async def test_alpaca_columns_survive_a_refresh(tmp_path, quant_db):
    days = bdays(dt.date(2022, 1, 3), 5)
    lake = build_lake(
        tmp_path,
        sep=lake_bars(1, "AAA", days, 10.0),
        tickers=lake_tickers([{"perma": 1, "ticker": "AAA", "first": days[0], "last": days[-1]}]),
    )
    snap_one = await _snapshot(quant_db, days[-1])
    await instruments.refresh_instruments(quant_db, lake, snap_one)
    checked = dt.datetime(2022, 1, 10, 15, 0, tzinfo=dt.timezone.utc)
    async with quant_db() as session:
        await session.execute(
            update(QuantInstrument)
            .where(QuantInstrument.permaticker == 1)
            .values(alpaca_tradable=True, alpaca_fractionable=False, alpaca_checked_at=checked)
        )
        await session.commit()

    snap_two = await _snapshot(quant_db, days[-1])
    await instruments.refresh_instruments(quant_db, lake, snap_two)
    row = (await _rows(quant_db))[1]
    assert row.snapshot_id == snap_two
    assert (row.alpaca_tradable, row.alpaca_fractionable) == (True, False)
    assert row.alpaca_checked_at.replace(tzinfo=dt.timezone.utc) == checked
    assert "alpaca_tradable" not in instruments.REFRESHED_COLUMNS


@pytest.mark.asyncio
async def test_the_upsert_runs_in_batches(tmp_path, quant_db):
    days = bdays(dt.date(2022, 1, 3), 3)
    snap = await _snapshot(quant_db, days[-1])
    rows = [
        {"permaticker": p, "ticker": f"T{p}", "table_name": "SEP", "category": None, "exchange": None,
         "sector": None, "industry": None, "is_delisted": False, "first_price_date": days[0],
         "last_price_date": days[-1], "sessions": 3, "median_dollar_volume": None}
        for p in range(1, 8)
    ]
    assert await instruments.upsert_instruments(quant_db, rows, snap, batch_size=3) == 7
    assert await instruments.upsert_instruments(quant_db, rows[:2], snap, batch_size=3) == 2
    assert set(await _rows(quant_db)) == set(range(1, 8))
    assert await instruments.upsert_instruments(quant_db, [], snap) == 0


# --- a failed refresh ---------------------------------------------------------------

@pytest.mark.asyncio
async def test_a_refresh_failure_is_recorded_and_does_not_fail_the_ingest(tmp_path, quant_db, monkeypatch, caplog):
    secret_path = "/var/lib/quant/secret-place/lake.parquet"

    def boom(lake, calendar=None):
        raise OSError(f"cannot read {secret_path}")

    monkeypatch.setattr(instruments, "build_instruments", boom)
    s = bdays(dt.date(2023, 3, 6), 5)
    with caplog.at_level(logging.ERROR, logger="server.quant_worker.data.ingest"):
        result = await run_ingest("backfill", one_stock_vendor(s), tmp_path, quant_db, s[-1])

    assert result.status == "passed", result.issues
    assert open_version(tmp_path).version == str(result.snapshot_id)  # CURRENT moved all the same
    async with quant_db() as session:
        snapshots = (await session.execute(select(QuantDataSnapshot))).scalars().all()
        events = (await session.execute(select(QuantEvent))).scalars().all()
    assert [(row.id, row.status) for row in snapshots] == [(result.snapshot_id, "passed")]
    assert await _rows(quant_db) == {}
    assert len(events) == 1
    event = events[0]
    assert event.kind == instruments.REFRESH_FAILED_KIND == "instruments_refresh_failed"
    assert event.payload == {"snapshot_id": str(result.snapshot_id), "error": "OSError"}
    assert event.code_version == "test"
    messages = [record.getMessage() for record in caplog.records]
    assert "quant_instruments_refresh_failed: OSError" in messages
    assert secret_path not in caplog.text and secret_path not in str(event.payload)
