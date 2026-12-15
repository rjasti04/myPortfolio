"""R9-R15: the Quant worker's data layer.

Vendor traffic is an `httpx.MockTransport` serving zipped CSVs under the
assumed Sharadar column names (`sharadar.py`); nothing leaves the process.
Tests that write `data_snapshots` use their own in-memory database, because
"the latest passed snapshot" is global state and other tests' rows would
become this test's base.
"""

import argparse
import datetime as dt
import io
import shutil
import zipfile
from types import SimpleNamespace

import httpx
import polars as pl
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant.research import QuantDataSnapshot
from server.models.quant.trading import QuantAlert
from server.quant_worker.data import delisting, fetch, ingest, pit, sharadar, snapshots
from server.quant_worker.data.calendar import calendar_from_dates
from server.quant_worker.data.cash import cash_index, parse_tbill_csv
from server.quant_worker.data.lake import LakeWriter, canonical_checksum, open_version

API_KEY = "SECRET-KEY-do-not-leak"
COMMON = "Domestic Common Stock"


def bdays(start: dt.date, n: int) -> list[dt.date]:
    out, day = [], start
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day)
        day += dt.timedelta(days=1)
    return out


async def _no_sleep(_seconds):
    return None


@pytest_asyncio.fixture
async def quant_db():
    engine = create_async_engine(
        "sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


# --- the vendor stub ------------------------------------------------------------------

VENDOR_COLUMNS = {
    "sep": list(sharadar.PRICE_COLUMNS.values()),
    "sfp": list(sharadar.PRICE_COLUMNS.values()),
    "daily": list(sharadar.DAILY_COLUMNS.values()),
    "tickers": list(sharadar.TICKERS_COLUMNS.values()),
    "actions": list(sharadar.ACTIONS_COLUMNS.values()),
    "sf1": list(sharadar.SF1_KEY_COLUMNS.values()) + ["equity"],
}
CODES = {code: ds for ds, code in sharadar.DATATABLES.items()}


class Vendor:
    """Nasdaq Data Link's export flow over vendor-named rows."""

    def __init__(self):
        self.tables = {ds: [] for ds in sharadar.DATATABLES}
        self.export_params: list[dict] = []
        self.hosts: list[str] = []
        self.fail_status: int | None = None
        self.link_host = "data.nasdaq.com"
        self._pending: dict[str, list[dict]] = {}

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.hosts.append(request.url.host)
        path = request.url.path
        if path.startswith("/api/v3/datatables/"):
            params = dict(request.url.params)
            self.export_params.append(params)
            if self.fail_status:
                return httpx.Response(self.fail_status)
            assert params["api_key"] == API_KEY and params["qopts.export"] == "true"
            dataset = CODES[path[len("/api/v3/datatables/"):-len(".json")]]
            since = params.get(sharadar.LAST_UPDATED_FILTER)
            if since is not None and dataset in sharadar.FULL_DAILY_DATASETS:
                # ACTIONS has no `lastupdated` column: the vendor rejects the filter.
                return httpx.Response(400, json={"quandl_error": {"code": "QECx02", "message": "unknown filter"}})
            self._pending[dataset] = [r for r in self.tables[dataset] if since is None or r["lastupdated"] >= since]
            link = f"https://{self.link_host}/export/{dataset}.zip"
            return httpx.Response(200, json={"datatable_bulk_download": {"file": {"status": "fresh", "link": link}}})
        if path.startswith("/export/"):
            assert "api_key" not in str(request.url)  # the key never goes to the download
            dataset = path.rsplit("/", 1)[1][: -len(".zip")]
            columns = VENDOR_COLUMNS[dataset]
            lines = [",".join(columns)]
            for row in self._pending[dataset]:
                lines.append(",".join("" if row.get(c) is None else str(row.get(c)) for c in columns))
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as zf:
                zf.writestr(f"SHARADAR_{dataset.upper()}.csv", "\n".join(lines) + "\n")
            return httpx.Response(200, content=buf.getvalue())
        return httpx.Response(404)

    # vendor-named rows
    def ticker(self, perma, ticker, first, last, *, table="SEP", delisted=False, category=COMMON, exchange="NYSE"):
        self.tables["tickers"].append({
            "permaticker": perma, "ticker": ticker, "table": table, "category": category, "exchange": exchange,
            "isdelisted": "Y" if delisted else "N", "cusips": f"{perma:06d}AA0", "sector": "Tech", "industry": "Software",
            "firstpricedate": first.isoformat(), "lastpricedate": last.isoformat(), "lastupdated": last.isoformat(),
        })

    def action(self, ticker, day, action, value, contraticker=""):
        # No `lastupdated`: SHARADAR/ACTIONS has none.
        self.tables["actions"].append({"date": day.isoformat(), "action": action, "ticker": ticker,
                                       "value": value, "contraticker": contraticker})

    def bar(self, ticker, day, close, *, dataset="sep", volume=1_000_000, updated=None):
        self.tables[dataset].append({
            "ticker": ticker, "date": day.isoformat(), "open": close, "high": close, "low": close, "close": close,
            "volume": volume, "closeadj": close, "closeunadj": close, "lastupdated": (updated or day).isoformat(),
        })


async def run_ingest(mode, vendor, data_dir, factory, expected, **kwargs):
    return await ingest.ingest(
        mode, data_dir=data_dir, session_factory=factory, code_version="test", api_key=API_KEY,
        transport=vendor.transport(), expected_session=expected, sleep=_no_sleep, **kwargs,
    )


def one_stock_vendor(sessions, close=20.0) -> Vendor:
    vendor = Vendor()
    vendor.ticker(200, "ZZZ", sessions[0], sessions[-1])
    for day in sessions:
        vendor.bar("ZZZ", day, close)
    return vendor


# --- lake-level builders (lake column names) -----------------------------------------

def lake_bars(perma, ticker, days, close, *, volume=1_000_000.0, unadj=None):
    closes = close if isinstance(close, list) else [close] * len(days)
    return pl.DataFrame({
        "permaticker": [perma] * len(days), "ticker": [ticker] * len(days), "date": days,
        "open": closes, "high": closes, "low": closes, "close": closes, "volume": [float(volume)] * len(days),
        "close_adj": closes, "close_unadj": [unadj if unadj is not None else c for c in closes], "last_updated": days,
    }, schema_overrides={"volume": pl.Float64, "close_unadj": pl.Float64})


def lake_tickers(rows):
    return pl.DataFrame([{
        "permaticker": r["perma"], "ticker": r["ticker"], "table": r.get("table", "SEP"),
        "category": r.get("category", COMMON), "exchange": r.get("exchange", "NYSE"),
        "is_delisted": r.get("delisted", False), "cusips": r.get("cusips", f"{r['perma']:06d}AA0"),
        "sector": "Tech", "industry": "Software", "first_price_date": r["first"], "last_price_date": r["last"],
        "last_updated": r["last"],
    } for r in rows])


ACTION_SCHEMA = {"permaticker": pl.Int64, "ticker": pl.String, "date": pl.Date, "action": pl.String, "value": pl.Float64, "contraticker": pl.String}


def lake_actions(rows):
    return pl.DataFrame([{"value": None, "contraticker": "", **r} for r in rows], schema=ACTION_SCHEMA)


def build_lake(path, **frames):
    writer = LakeWriter(path, None, "fixture")
    for dataset, frame in frames.items():
        writer.replace(dataset, frame)
    return writer.commit()


# --- R9 -----------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_keys_on_permaticker(tmp_path, quant_db):
    s = bdays(dt.date(2020, 1, 2), 10)
    vendor = one_stock_vendor(s)
    # "ABC" is two securities: permaticker 101 (delisted after s[3]) and,
    # later, permaticker 102 (from s[5]).
    vendor.ticker(101, "ABC", s[0], s[3], delisted=True)
    vendor.ticker(102, "ABC", s[5], s[9])
    for i, day in enumerate(s[:4]):
        vendor.bar("ABC", day, 10.0 + i)
    vendor.bar("ABC", s[4], 99.0)  # between the two ranges: belongs to neither
    for i, day in enumerate(s[5:]):
        vendor.bar("ABC", day, 50.0 + i)
    vendor.tables["daily"] += [
        {"ticker": "ABC", "date": s[2].isoformat(), "marketcap": 100, "lastupdated": s[2].isoformat()},
        {"ticker": "ABC", "date": s[6].isoformat(), "marketcap": 900, "lastupdated": s[6].isoformat()},
    ]

    result = await run_ingest("backfill", vendor, tmp_path, quant_db, s[-1])
    assert result.status == "passed", result.issues

    lake = open_version(tmp_path)
    sep = lake.read("sep")
    assert sep.filter(pl.col("permaticker") == 101)["date"].sort().to_list() == s[:4]
    assert sep.filter(pl.col("permaticker") == 102)["date"].sort().to_list() == s[5:]
    assert sep.filter(pl.col("permaticker").is_null()).height == 0
    daily = lake.read("daily").sort("date")
    assert daily.select("permaticker", "date", "marketcap").rows() == [(101, s[2], 100e6), (102, s[6], 900e6)]

    # No merged history: 102's index starts at 1.0 on its own first bar, and
    # nothing flags the 13 -> 50 "jump" a ticker-keyed series would show.
    tri = pit.total_return_index(lake, s[-1], permatickers=[102])
    assert tri["date"].to_list() == s[5:]
    assert tri["tri"][0] == 1.0 and tri["tri"][-1] == pytest.approx(54 / 50)
    assert pit.prices_asof(lake, s[3], permatickers=[102]).height == 0
    codes = {(i["code"], i.get("dataset")): i for i in result.issues}
    assert ("unexplained_moves", "sep") not in codes
    assert codes[("unresolved_ticker_rows", "sep")]["count"] == 1

    # Resolution is by date, not by symbol.
    frame = pl.DataFrame({"ticker": ["ABC", "ABC", "ABC"], "date": [s[1], s[4], s[7]]})
    resolved, dropped = sharadar.resolve_permaticker(frame, lake.read("tickers"), "sep", "date")
    assert resolved.select("permaticker", "date").rows() == [(101, s[1]), (102, s[7])]
    assert dropped == 1


# --- R10 ----------------------------------------------------------------------------------

DELIST_CASES = {
    "performance": (["bankruptcyliquidation"], False, "performance", -0.30),
    "unknown_no_action": ([], False, "unknown", -0.30),
    "unknown_generic_code": (["delisted"], False, "unknown", -0.30),
    "merger": (["acquisitionby"], False, "merger", 0.0),
    "merger_wins_over_performance": (["regulatorydelisting", "mergerto"], False, "merger", 0.0),
    "stress_performance": (["bankruptcyliquidation"], True, "performance", -0.50),
    "stress_unknown": ([], True, "unknown", -0.50),
    "stress_merger_stays_zero": (["acquisitionby"], True, "merger", 0.0),
}


@pytest.mark.parametrize("case", sorted(DELIST_CASES))
def test_delisting_return_rule(tmp_path, case):
    codes, stress, reason, expected = DELIST_CASES[case]
    s = bdays(dt.date(2021, 3, 1), 30)
    last = s[9]
    actions = [{"permaticker": 7, "ticker": "GONE", "date": last, "action": code} for code in codes]
    # Out of the window, or published after t: never counted.
    actions.append({"permaticker": 7, "ticker": "GONE", "date": last - dt.timedelta(days=200), "action": "acquisitionby"})
    actions.append({"permaticker": 7, "ticker": "GONE", "date": s[25], "action": "mergerfrom"})
    lake = build_lake(
        tmp_path,
        tickers=lake_tickers([{"perma": 7, "ticker": "GONE", "first": s[0], "last": last, "delisted": True}]),
        sep=pl.concat([lake_bars(7, "GONE", s[:10], 20.0), lake_bars(8, "LIVE", s, 30.0)]),
        actions=lake_actions(actions),
    )
    out = delisting.delistings(lake, s[20], stress=stress)
    assert out["permaticker"].to_list() == [7]
    row = out.row(0, named=True)
    assert (row["reason"], row["last_date"]) == (reason, last)
    assert row["delisting_return"] == expected
    assert row["exit_price"] == pytest.approx(20.0 * (1 + expected))
    # Not yet delisted the session before its last price.
    assert delisting.delistings(lake, s[8]).height == 0


# --- R11 ----------------------------------------------------------------------------------

def test_fundamentals_asof(tmp_path):
    s = bdays(dt.date(2021, 5, 3), 30)

    def row(perma, dim, datekey, period, equity):
        return {"permaticker": perma, "ticker": f"T{perma}", "dimension": dim, "calendar_date": period,
                "datekey": datekey, "reportperiod": period, "last_updated": datekey, "equity": equity}

    sf1 = pl.DataFrame([
        row(1, "ART", s[5], dt.date(2020, 12, 31), 100.0),
        row(1, "ART", s[10], dt.date(2021, 3, 31), 110.0),
        row(1, "ARQ", s[10], dt.date(2021, 3, 31), 111.0),
        # A restatement dimension, stored anyway: never returned.
        row(1, "MRT", s[12], dt.date(2021, 3, 31), 999.0),
        # Older than 15 months at t.
        row(2, "ART", s[3], dt.date(2019, 12, 31), 50.0),
    ])
    lake = build_lake(tmp_path, sep=lake_bars(9, "CAL", s, 10.0), sf1=sf1)

    def equity(t, **kw):
        out = pit.fundamentals_asof(lake, t, **kw)
        return dict(zip(out["permaticker"].to_list(), out["equity"].to_list(), strict=True))

    assert equity(s[13]) == {1: 110.0}  # datekey s[10] <= s[13 - 3]
    assert equity(s[12]) == {1: 100.0}  # s[10] > s[9]: the older row
    assert equity(s[11], lag=1) == {1: 110.0}
    assert equity(s[10], lag=1) == {1: 100.0}
    assert equity(s[20], lag=10) == {1: 110.0}
    assert equity(s[19], lag=10) == {1: 100.0}
    assert equity(s[13], dimension="ARQ") == {1: 111.0}
    assert equity(s[29]) == {1: 110.0}  # the later MRT row never wins
    assert equity(s[13], max_age_months=24) == {1: 110.0, 2: 50.0}
    with pytest.raises(ValueError):
        pit.fundamentals_asof(lake, s[13], dimension="MRT")

    # The adapter drops MR* rows before they reach the lake.
    raw = pl.DataFrame({c: ["X", "X"] for c in VENDOR_COLUMNS["sf1"]}).with_columns(
        pl.Series("dimension", ["ART", "MRQ"]), pl.lit("2021-01-04").alias("datekey"),
    )
    assert sharadar.normalise_sf1(raw)["dimension"].to_list() == ["ART"]


# --- R12 ----------------------------------------------------------------------------------

S_U = bdays(dt.date(2022, 1, 3), 70)
T_U = S_U[-1]
FUTURE = bdays(T_U + dt.timedelta(days=1), 5)


def _universe_world(case):
    secs = {
        1: {"perma": 1, "ticker": "AAA", "mcap": 900.0, "price": 50.0, "volume": 1e6},
        2: {"perma": 2, "ticker": "BBB", "mcap": 800.0, "price": 50.0, "volume": 1e6},
        3: {"perma": 3, "ticker": "CCC", "mcap": 700.0, "price": 50.0, "volume": 1e6},
        4: {"perma": 4, "ticker": "DDD", "mcap": 600.0, "price": 50.0, "volume": 1e6},
    }
    days = list(S_U)
    holdings = ()
    if case == "share_class":
        secs[1]["cusips"] = "111111AA0"
        secs[5] = {"perma": 5, "ticker": "AAA.B", "mcap": 900.0, "price": 50.0, "volume": 2e6, "cusips": "111111AB1"}
    elif case == "price":
        secs[1]["unadj"] = 4.99
    elif case == "liquidity":
        secs[1]["volume"] = 99_999.0  # 50 x 99,999 < $5M
    elif case == "not_common_stock":
        secs[1]["category"] = "ADR Common Stock"
    elif case == "buffer_kept":
        holdings = (3,)
    elif case == "buffer_exceeded":
        holdings = (4,)
    elif case == "delisted":
        secs[1].update(delisted=True, last=T_U)
    elif case == "future_dated_ignored":
        days = days + FUTURE
        secs[2].update(delisted=True, last=FUTURE[2])  # delists after t: still in at t
    tickers, bars, daily = [], [], []
    for sec in secs.values():
        last = sec.get("last", days[-1])
        tickers.append({"perma": sec["perma"], "ticker": sec["ticker"], "first": days[0], "last": last,
                        "delisted": sec.get("delisted", False), "category": sec.get("category", COMMON),
                        "cusips": sec.get("cusips", f"{sec['perma']:06d}AA0")})
        mine = [d for d in days if d <= last]
        bars.append(lake_bars(sec["perma"], sec["ticker"], mine, sec["price"], volume=sec["volume"], unadj=sec.get("unadj")))
        caps = [(d, sec["mcap"] * 1e6) for d in mine]
        if case == "future_dated_ignored" and sec["perma"] == 4:
            caps = [(d, 1e12 if d > T_U else c) for d, c in caps]  # would rank first after t
        daily += [{"permaticker": sec["perma"], "ticker": sec["ticker"], "date": d, "marketcap": c, "last_updated": d} for d, c in caps]
    frames = {"tickers": lake_tickers(tickers), "sep": pl.concat(bars), "daily": pl.DataFrame(daily)}
    return frames, holdings


UNIVERSE_CASES = {
    "top_n": [1, 2],
    "share_class": [5, 2],  # same issuer as 1, more liquid: replaces it
    "price": [2, 3],
    "liquidity": [2, 3],
    "not_common_stock": [2, 3],
    "buffer_kept": [1, 2, 3],  # a holding at rank 3 <= 3
    "buffer_exceeded": [1, 2],  # a holding at rank 4 > 3 leaves
    "delisted": [2, 3],
    "future_dated_ignored": [1, 2],
}


@pytest.mark.parametrize("case", sorted(UNIVERSE_CASES))
def test_universe_asof(tmp_path, case):
    frames, holdings = _universe_world(case)
    lake = build_lake(tmp_path, **frames)
    out = pit.universe_asof(lake, T_U, n_top=2, buffer_rank=3, holdings=holdings)
    assert out["permaticker"].to_list() == UNIVERSE_CASES[case]
    assert out["mcap_rank"].to_list() == list(range(1, len(UNIVERSE_CASES[case]) + 1))


# --- R13 ----------------------------------------------------------------------------------

def test_etf_eligibility(tmp_path):
    s = bdays(dt.date(2015, 1, 5), 300)
    lake = build_lake(
        tmp_path,
        tickers=lake_tickers([
            {"perma": 10, "ticker": "AT5M", "table": "SFP", "first": s[0], "last": s[-1]},
            {"perma": 11, "ticker": "UNDR", "table": "SFP", "first": s[0], "last": s[-1]},
        ]),
        sfp=pl.concat([
            lake_bars(10, "AT5M", s, 50.0, volume=100_000.0),  # exactly $5,000,000 a day
            lake_bars(11, "UNDR", s, 50.0, volume=99_999.0),
        ]),
    )
    assert pit.etf_eligible(lake, s[251]).height == 0  # 251 sessions after inception
    out = pit.etf_eligible(lake, s[252])
    assert out["permaticker"].to_list() == [10]
    assert out["sessions_since_inception"].to_list() == [252]


# --- R14 ----------------------------------------------------------------------------------

TBILL_CSV = """observation_date,DTB3
2007-06-01,4.80
2007-06-04,4.70
2007-06-05,.
2007-06-06,4.60
2007-06-07,4.65
2007-06-08,4.68
2007-06-11,4.70
2007-06-12,4.72
"""


@pytest.mark.asyncio
async def test_tbill_splice(tmp_path, quant_db):
    s = bdays(dt.date(2007, 6, 4), 10)  # Jun 4-8, 11-15
    bil = [91.0, 91.01, 91.03, 91.04, 91.06]
    vendor = one_stock_vendor(s)
    vendor.ticker(300, "BIL", s[5], s[9], table="SFP", category="ETF")
    for day, price in zip(s[5:], bil, strict=True):
        vendor.bar("BIL", day, price, dataset="sfp")
    data_dir = tmp_path / "lake"
    assert (await run_ingest("backfill", vendor, data_dir, quant_db, s[-1])).status == "passed"

    csv = tmp_path / "DTB3.csv"
    csv.write_text(TBILL_CSV)
    parser = argparse.ArgumentParser()
    ingest.configure_parser(parser)
    code = await ingest.run_from_args(
        parser.parse_args(["--tbill", str(csv)]), data_dir=data_dir, api_key=None, session_factory=quant_db,
        code_version="test", expected_session=s[-1],
    )
    assert code == 0
    async with quant_db() as session:
        kinds = (await session.execute(select(QuantDataSnapshot.kind, QuantDataSnapshot.status).order_by(QuantDataSnapshot.created_at))).all()
    assert [tuple(k) for k in kinds] == [("backfill", "passed"), ("tbill", "passed")]

    lake = open_version(data_dir)
    assert lake.row_counts()["tbill"] == 7  # the "." row is dropped
    index = cash_index(lake)
    level = dict(zip(index["date"].to_list(), index["index"].to_list(), strict=True))
    source = dict(zip(index["date"].to_list(), index["source"].to_list(), strict=True))

    def accrue(rate, days):
        return 1 + rate / 100 * days / 360  # ACT/360

    expected = [1.0]
    for rate, days in ((4.70, 1), (4.70, 1), (4.60, 1), (4.65, 1), (4.68, 3)):  # Jun 5's "." -> Jun 4's rate
        expected.append(expected[-1] * accrue(rate, days))
    for i, day in enumerate(s[:6]):
        assert level[day] == pytest.approx(expected[i], rel=1e-14)
    assert [source[d] for d in s[:5]] == ["tbill"] * 5 and source[s[5]] == "bil"
    # No jump at the splice: BIL's first session carries the T-bill step only,
    # and every later session moves exactly with BIL.
    assert level[s[5]] / level[s[4]] == pytest.approx(accrue(4.68, 3), rel=1e-14)
    for prev, day, p0, p1 in zip(s[5:], s[6:], bil, bil[1:], strict=False):
        assert level[day] / level[prev] == pytest.approx(p1 / p0, rel=1e-14)

    alt = tmp_path / "alt.csv"
    alt.write_text("DATE,DTB3\n2007-06-01,4.80\n2007-06-04,.\n")
    assert parse_tbill_csv(alt).rows() == [(dt.date(2007, 6, 1), 4.80)]


# --- R15 ----------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_snapshot_diff(tmp_path, quant_db):
    s = bdays(dt.date(2023, 3, 6), 6)
    vendor = one_stock_vendor(s[:5])
    vendor.action("ZZZ", s[1], "dividend", 0.10)
    vendor.action("ZZZ", s[3], "dividend", 0.25)  # withdrawn by the vendor below
    first = await run_ingest("backfill", vendor, tmp_path, quant_db, s[4])
    assert first.status == "passed"

    # ACTIONS has no `lastupdated`: a vendor withdrawal or a new action is only
    # seen by fetching the whole table, and only replacing it drops the withdrawn row.
    vendor.tables["actions"] = [r for r in vendor.tables["actions"] if r["date"] != s[3].isoformat()]
    vendor.action("ZZZ", s[5], "dividend", 0.30)
    export_calls = len(vendor.export_params)
    # The vendor corrects one historical close and publishes a new day.
    for row in vendor.tables["sep"]:
        if row["date"] == s[2].isoformat():
            row.update(close=20.5, closeadj=20.5, closeunadj=20.5, lastupdated=s[5].isoformat())
    vendor.bar("ZZZ", s[5], 20.0)
    vendor.tables["tickers"][0]["lastpricedate"] = s[5].isoformat()
    second = await run_ingest("daily", vendor, tmp_path, quant_db, s[5])
    assert second.status == "passed", second.issues

    sep_request = [p for p in vendor.export_params if p.get(sharadar.LAST_UPDATED_FILTER)]
    assert sep_request and all(p[sharadar.LAST_UPDATED_FILTER] == s[4].isoformat() for p in sep_request)
    # The daily's own exports: four filtered, TICKERS and ACTIONS in full.
    daily_exports = vendor.export_params[export_calls:]
    assert sum(sharadar.LAST_UPDATED_FILTER not in p for p in daily_exports) == len(sharadar.FULL_DAILY_DATASETS) == 2
    assert len(daily_exports) == len(sharadar.VENDOR_DATASETS)
    async with quant_db() as session:
        row = await session.get(QuantDataSnapshot, second.snapshot_id)
    assert row.previous_snapshot_id == first.snapshot_id
    assert row.row_counts["sep"] == 6 and row.session_date == s[5]
    assert row.checksum != first.checksum and len(row.checksum) == 64
    assert row.diff["datasets"]["sep"] == {"changed": 1, "added": 1, "removed": 0, "examples": [[200, s[2].isoformat()]]}
    lake = open_version(tmp_path)
    assert lake.version == str(second.snapshot_id)
    stored = lake.read("sep").filter(pl.col("date") == s[2])["close_adj"].to_list()
    assert stored == [20.5]
    actions = lake.read("actions").sort("date")
    assert actions["date"].to_list() == [s[1], s[5]] and actions["value"].to_list() == [0.10, 0.30]
    assert row.diff["datasets"]["actions"]["added"] == 1 and row.diff["datasets"]["actions"]["removed"] == 1


def test_checksum_is_order_independent():
    frame = pl.DataFrame({"permaticker": [1, 2, 3], "date": [dt.date(2020, 1, d) for d in (2, 3, 6)], "x": [1.5, None, 3.0]})
    shuffled = frame.reverse().select(["x", "date", "permaticker"])
    assert canonical_checksum(frame) == canonical_checksum(shuffled)
    assert canonical_checksum(frame) != canonical_checksum(frame.with_columns(pl.col("x").fill_null(0.0)))


@pytest.mark.asyncio
async def test_snapshot_blocks_signals(tmp_path, quant_db):
    from server.quant_worker import jobs

    s = bdays(dt.date(2023, 3, 6), 6)
    vendor = one_stock_vendor(s[:5])
    async with quant_db() as session:
        await jobs.enqueue(session, "trading_cycle")
        await session.commit()

    # The vendor file for s[5] never came: stale, so failed.
    failed = await run_ingest("backfill", vendor, tmp_path, quant_db, s[5])
    assert failed.status == "failed"
    assert "stale" in {i["code"] for i in failed.issues}
    assert open_version(tmp_path) is None  # CURRENT never points at a failed version
    async with quant_db() as session:
        assert await jobs.signals_blocked(session)
    async with quant_db() as session:
        assert await jobs.claim_next(session, "w1", kinds=("trading_cycle",)) is None

    passed = await run_ingest("backfill", vendor, tmp_path, quant_db, s[4])
    assert passed.status == "passed"
    async with quant_db() as session:
        assert await jobs.signals_blocked(session) is None
    async with quant_db() as session:
        job = await jobs.claim_next(session, "w1", kinds=("trading_cycle",))
    assert job is not None and job.kind == "trading_cycle"


@pytest.mark.asyncio
async def test_fetch_failure_writes_a_failed_snapshot(tmp_path, quant_db):
    s = bdays(dt.date(2023, 3, 6), 5)
    vendor = one_stock_vendor(s)
    vendor.fail_status = 503
    result = await run_ingest("backfill", vendor, tmp_path, quant_db, s[-1])
    assert result.status == "failed"
    failure = next(i for i in result.issues if i["code"] == "fetch_failed")
    assert API_KEY not in str(result.issues) and "api_key" not in failure["detail"]
    # The exception's type and a fixed sentence: not even its (URL-free) text.
    assert failure["detail"] == f"FetchError: {ingest.FETCH_FAILED_DETAIL}"
    assert "503" not in failure["detail"] and "tickers" not in failure["detail"]
    assert len(vendor.export_params) == fetch.MAX_ATTEMPTS  # bounded retries
    async with quant_db() as session:
        rows = (await session.execute(select(QuantDataSnapshot))).scalars().all()
    assert [r.status for r in rows] == ["failed"]


async def _alerts(factory) -> list[QuantAlert]:
    async with factory() as session:
        return list((await session.execute(select(QuantAlert))).scalars().all())


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["fetch_failed", "stale"])
async def test_failed_snapshot_raises_an_alert(tmp_path, quant_db, monkeypatch, case):
    """R129: a snapshot that does not pass raises `worker:snapshot:<kind>` naming its session and
    blocking codes - P1 while a deployment is in the paper book, else P2 - from the ingest call and
    the CLI alike. A passed snapshot raises nothing, and acknowledges nothing."""
    from server.quant_worker import scheduler

    s = bdays(dt.date(2023, 3, 6), 6)
    if case == "fetch_failed":
        vendor = one_stock_vendor(s)
        vendor.fail_status = 503
        assert (await run_ingest("backfill", vendor, tmp_path, quant_db, s[-1])).status == "failed"
        paper = False
    else:
        async def paper_book_running(_session):
            return True

        monkeypatch.setattr(scheduler, "paper_book_running", paper_book_running)
        parser = argparse.ArgumentParser()
        ingest.configure_parser(parser)
        # The CLI: the vendor file for s[5] never came, so stale.
        code = await ingest.run_from_args(
            parser.parse_args(["--backfill"]), data_dir=tmp_path, api_key=API_KEY, session_factory=quant_db,
            code_version="t", transport=one_stock_vendor(s[:5]).transport(), expected_session=s[5], sleep=_no_sleep,
        )
        assert code == ingest.EXIT_FAILED
        paper = True
    async with quant_db() as session:
        (snap,) = (await session.execute(select(QuantDataSnapshot))).scalars().all()
    (alert,) = await _alerts(quant_db)
    blocking = sorted({i["code"] for i in snap.issues if i["severity"] == "blocking"})
    assert case in blocking
    assert (alert.incident_key, alert.severity, alert.kind, alert.source) == (
        "worker:snapshot:backfill", "P1" if paper else "P2", "snapshot_failed", "worker")
    assert alert.title == (f"The backfill data snapshot for {snap.session_date.isoformat()} did not pass "
                           f"({', '.join(blocking)})")
    assert alert.detail == {"snapshot_id": str(snap.id), "kind": "backfill", "session_date": snap.session_date.isoformat(),
                            "status": "failed", "blocking": blocking, "issues": len(snap.issues), "paper_book": paper}
    assert API_KEY not in str(alert.detail)

    # A passed snapshot raises nothing, and the open incident stays the owner's to acknowledge.
    passed = await run_ingest("backfill", one_stock_vendor(s[:5]), tmp_path, quant_db, s[4])
    assert passed.status == "passed"
    (still,) = await _alerts(quant_db)
    assert still.id == alert.id and still.occurrences == 1
    assert still.acknowledged_at is None and still.acknowledged_by is None


@pytest.mark.asyncio
async def test_a_failed_snapshot_alerts_even_when_pruning_fails(tmp_path, quant_db, monkeypatch):
    """R129: the alert is raised once the failed row stands, before anything that may still fail
    after it - here the prune of old versions - so the incident is the snapshot's, at its severity."""
    def prune(*_args, **_kwargs):
        raise OSError("disk went read-only")

    monkeypatch.setattr(ingest, "prune", prune)
    s = bdays(dt.date(2023, 3, 6), 5)
    vendor = one_stock_vendor(s)
    vendor.fail_status = 503
    with pytest.raises(OSError):
        await run_ingest("backfill", vendor, tmp_path, quant_db, s[-1])
    (alert,) = await _alerts(quant_db)
    assert (alert.incident_key, alert.kind) == ("worker:snapshot:backfill", "snapshot_failed")
    assert "fetch_failed" in alert.detail["blocking"] and alert.acknowledged_at is None


@pytest.mark.asyncio
async def test_fetch_egress_is_allowlisted(tmp_path):
    vendor = Vendor()
    vendor.link_host = "s3.amazonaws.com"  # arbitrary S3 host outside BULK_EXPORT_HOSTS: refused
    async with fetch.NasdaqDataLinkClient(API_KEY, transport=vendor.transport(), sleep=_no_sleep) as client:
        with pytest.raises(fetch.FetchError) as info:
            await client.export("tickers", tmp_path)
    assert "s3.amazonaws.com" not in vendor.hosts
    assert API_KEY not in str(info.value)

    def redirecting(request):
        return httpx.Response(302, headers={"location": "https://evil.example/steal"})

    async with fetch.NasdaqDataLinkClient(API_KEY, transport=httpx.MockTransport(redirecting), sleep=_no_sleep) as client:
        with pytest.raises(fetch.FetchError) as info:
            await client.export_link("sep")
    assert "evil.example" in str(info.value) and API_KEY not in str(info.value)


@pytest.mark.parametrize("url, allowed", [
    ("https://data.nasdaq.com/api/v3/datatables/SHARADAR/SEP.json", True),
    ("https://data.nasdaq.com:443/api/v3/datatables/SHARADAR/SEP.json", True),
    ("https://data.nasdaq.com:8443/api/v3/datatables/SHARADAR/SEP.json", False),
    ("https://data.nasdaq.com:0/x", False),
    ("https://data.nasdaq.com:99999/x", False),
    ("https://data.nasdaq.com:abc/x", False),
    ("http://data.nasdaq.com/x", False),
    ("https://data.nasdaq.com.evil.example/x", False),
    ("https://aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com/export/SHARADAR/TICKERS/x.zip", True),
    ("https://aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com:443/x.zip", True),
    ("https://aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com:8443/x.zip", False),
    ("http://aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com/x.zip", False),
    ("https://aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com.evil.example/x", False),
])
def test_fetch_url_check_requires_the_default_port(url, allowed):
    if allowed:
        fetch._check_url(url)
    else:
        with pytest.raises(fetch.FetchError):
            fetch._check_url(url)


@pytest.mark.asyncio
async def test_fetch_allows_confirmed_bulk_export_host_without_forwarding_api_key(tmp_path):
    vendor = Vendor()
    vendor.link_host = "aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com"
    vendor.ticker(199059, "AAPL", dt.date(2020, 1, 2), dt.date(2024, 1, 2))
    download_urls: list[str] = []

    def recording_handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == vendor.link_host:
            download_urls.append(str(request.url))
        return vendor.handler(request)

    async with fetch.NasdaqDataLinkClient(
        API_KEY, transport=httpx.MockTransport(recording_handler), sleep=_no_sleep
    ) as client:
        csv_path = await client.export("tickers", tmp_path)

    assert csv_path.exists() and csv_path.stat().st_size > 0
    assert "AAPL" in csv_path.read_text()
    assert vendor.hosts == ["data.nasdaq.com", "aws-gis-link-pro-us-east-1-datahub.s3.amazonaws.com"]
    assert len(download_urls) == 1
    assert "api_key" not in download_urls[0] and API_KEY not in download_urls[0]


@pytest.mark.asyncio
async def test_fetch_refuses_a_redirect_to_another_port():
    hosts = []

    def handler(request):
        hosts.append((request.url.host, request.url.port))
        return httpx.Response(302, headers={"location": "https://data.nasdaq.com:8443/steal"})

    async with fetch.NasdaqDataLinkClient(API_KEY, transport=httpx.MockTransport(handler), sleep=_no_sleep) as client:
        with pytest.raises(fetch.FetchError) as info:
            await client.export_link("sep")
    assert hosts == [("data.nasdaq.com", None)]  # the redirect target was never requested
    assert API_KEY not in str(info.value) and "8443" not in str(info.value)


@pytest.mark.parametrize("header, expected", [
    ("7", 7.0), ("0", 0.0), ("-5", 0.0), ("1e9", fetch.BACKOFF_MAX_SECONDS),
    ("nan", None), ("NaN", None), ("inf", None), ("-inf", None), ("Infinity", None),
    ("Wed, 21 Oct 2015 07:28:00 GMT", None), ("", None), (None, None),
])
def test_retry_after_is_finite_and_clamped(header, expected):
    default = min(fetch.BACKOFF_BASE_SECONDS * 2**2, fetch.BACKOFF_MAX_SECONDS)
    assert fetch._backoff(2, header) == (default if expected is None else expected)


@pytest.mark.asyncio
async def test_a_nan_retry_after_uses_the_default_backoff():
    slept, calls = [], []

    async def record(seconds):
        slept.append(seconds)

    def handler(request):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(429, headers={"retry-after": "nan"})
        return httpx.Response(200, json={"datatable_bulk_download": {"file": {"status": "fresh", "link": "https://data.nasdaq.com/x.zip"}}})

    async with fetch.NasdaqDataLinkClient(API_KEY, transport=httpx.MockTransport(handler), sleep=record) as client:
        assert await client.export_link("sep") == "https://data.nasdaq.com/x.zip"
    assert slept == [fetch.BACKOFF_BASE_SECONDS]


def _zip_of(text: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("SHARADAR_SEP.csv", text)
    return buf.getvalue()


def _free_space(monkeypatch, free_bytes: int, seen: list):
    def disk_usage(path):
        seen.append(str(path))
        return SimpleNamespace(total=10 * free_bytes + 1, used=0, free=free_bytes)

    monkeypatch.setattr(shutil, "disk_usage", disk_usage)
    assert fetch.shutil is shutil  # the fetch module reads it through the module


@pytest.mark.asyncio
async def test_a_download_needs_room_for_itself_and_the_margin(tmp_path, monkeypatch):
    body = _zip_of("ticker,date\nZZZ,2023-03-06\n")

    def handler(request):
        return httpx.Response(200, content=body, headers={"content-length": str(len(body))})

    seen: list = []
    _free_space(monkeypatch, fetch.DISK_MARGIN_BYTES + len(body) - 1, seen)
    dest = tmp_path / "work" / "sep.zip"
    async with fetch.NasdaqDataLinkClient(API_KEY, transport=httpx.MockTransport(handler), sleep=_no_sleep) as client:
        with pytest.raises(fetch.FetchError) as info:
            await client.download("sep", "https://data.nasdaq.com/export/sep.zip", dest)
    assert str(info.value) == "sep download: not enough free disk space"
    assert "data.nasdaq.com" not in str(info.value) and API_KEY not in str(info.value)
    assert not dest.exists() and seen == [str(dest.parent)]  # refused before a byte was written

    # Room for it: downloaded and extracted.
    seen.clear()
    _free_space(monkeypatch, 10 * fetch.DISK_MARGIN_BYTES, seen)
    async with fetch.NasdaqDataLinkClient(API_KEY, transport=httpx.MockTransport(handler), sleep=_no_sleep) as client:
        path = await client.download("sep", "https://data.nasdaq.com/export/sep.zip", dest)
    assert path.read_text() == "ticker,date\nZZZ,2023-03-06\n" and len(seen) == 2


@pytest.mark.asyncio
async def test_a_download_with_an_oversized_content_length_is_refused_up_front(tmp_path, monkeypatch):
    def handler(request):
        return httpx.Response(200, content=b"x", headers={"content-length": str(fetch.MAX_DOWNLOAD_BYTES + 1)})

    _free_space(monkeypatch, 10 * fetch.MAX_DOWNLOAD_BYTES, [])
    dest = tmp_path / "sep.zip"
    async with fetch.NasdaqDataLinkClient(API_KEY, transport=httpx.MockTransport(handler), sleep=_no_sleep) as client:
        with pytest.raises(fetch.FetchError, match="byte cap"):
            await client.download("sep", "https://data.nasdaq.com/export/sep.zip", dest)
    assert not dest.exists()


def test_an_extract_needs_room_for_the_csv_and_the_margin(tmp_path, monkeypatch):
    text = "ticker,date\n" + "ZZZ,2023-03-06\n" * 100
    archive = tmp_path / "sep.zip"
    archive.write_bytes(_zip_of(text))
    seen: list = []
    _free_space(monkeypatch, fetch.DISK_MARGIN_BYTES + len(text) - 1, seen)
    target = tmp_path / "sep.csv"
    with pytest.raises(fetch.FetchError) as info:
        fetch.extract_csv("sep", archive, target)
    assert str(info.value) == "sep download: not enough free disk space"
    assert not target.exists() and seen == [str(tmp_path)]

    _free_space(monkeypatch, fetch.DISK_MARGIN_BYTES + len(text), seen)
    assert fetch.extract_csv("sep", archive, target).read_text() == text


def test_validation_rules(tmp_path):
    s = bdays(dt.date(2023, 3, 6), 5)
    sep = pl.concat([
        lake_bars(1, "AAA", s, [10.0, 10.0, 20.0, 20.0, 20.0]),  # +100% on a split day: explained
        lake_bars(1, "AAA", s[1:2], 10.0),  # a duplicate (1, s[1])
        lake_bars(3, "CCC", s, [10.0, 10.0, 10.0, 30.0, 30.0]),  # +200%, no action: flagged
        lake_bars(2, "BBB", s[:3], 10.0),  # active, but no bar after s[2]
    ])
    lake = build_lake(
        tmp_path, sep=sep,
        tickers=lake_tickers([{"perma": p, "ticker": t, "first": s[0], "last": s[-1]} for p, t in ((1, "AAA"), (2, "BBB"), (3, "CCC"))]),
        actions=lake_actions([{"permaticker": 1, "ticker": "AAA", "date": s[2], "action": "split", "value": 0.5}]),
    )
    session, issues = snapshots.validate(lake, expected_session=s[-1], previous_counts={"sep": 1000}, held_permatickers={1, 2})
    found = {i["code"]: i for i in issues}
    assert session == s[-1]
    assert found["duplicate_keys"]["examples"] == [[1, s[1].isoformat()]]
    assert found["row_count_drop"]["severity"] == "blocking"
    assert found["held_symbols_missing"]["examples"] == [2]
    assert found["unexplained_moves"]["examples"] == [[3, s[3].isoformat(), 2.0]]
    assert found["unexplained_moves"]["severity"] == "warning"
    assert "stale" not in found

    _, issues = snapshots.validate(lake, expected_session=s[-1] + dt.timedelta(days=3), previous_counts=None, held_permatickers=set())
    assert {i["code"] for i in issues if i["severity"] == "blocking"} == {"duplicate_keys", "stale"}


def test_stale_is_one_sided(tmp_path):
    """A snapshot behind the expected session (a late or missing file) is stale
    and blocks; one ahead of it (today's bars in before `VENDOR_READY_TIME`) is not."""
    s = bdays(dt.date(2023, 3, 6), 4)
    lake = build_lake(
        tmp_path, sep=lake_bars(1, "AAA", s, 10.0),
        tickers=lake_tickers([{"perma": 1, "ticker": "AAA", "first": s[0], "last": s[-1]}]),
    )

    def codes(expected):
        session, issues = snapshots.validate(lake, expected_session=expected, previous_counts=None, held_permatickers={1})
        assert session == s[-1]
        return {i["code"] for i in issues if i["severity"] == "blocking"}

    assert codes(s[-1]) == set()
    assert codes(s[-2]) == set()  # fresh: the session is ahead of what 19:59 ET expects
    assert codes(s[-1] + dt.timedelta(days=3)) == {"stale"}  # the next session's bars never came
    _, issues = snapshots.validate(lake, expected_session=s[-1] + dt.timedelta(days=3), previous_counts=None, held_permatickers=set())
    (stale,) = [i for i in issues if i["code"] == "stale"]
    assert stale["detail"] == f"snapshot session {s[-1].isoformat()}, expected {(s[-1] + dt.timedelta(days=3)).isoformat()}"


@pytest.mark.asyncio
async def test_cli_and_job_contracts(tmp_path, quant_db):
    parser = argparse.ArgumentParser()
    ingest.configure_parser(parser)
    assert parser.parse_args(["--daily"]).daily is True
    for bad in ([], ["--daily", "--backfill"]):
        with pytest.raises(SystemExit):
            parser.parse_args(bad)

    code = await ingest.run_from_args(
        parser.parse_args(["--daily"]), data_dir=tmp_path, api_key=None, session_factory=quant_db, code_version="t",
    )
    assert code == ingest.EXIT_MISSING_KEY
    with pytest.raises(ValueError):
        await ingest.run_job({"mode": "everything"}, data_dir=tmp_path, api_key=API_KEY, session_factory=quant_db, code_version="t")

    # A daily with no backfill behind it: one failed row, then the job fails
    # (so the scheduler may retry it) with a message of fixed parts.
    s = bdays(dt.date(2023, 3, 6), 2)
    with pytest.raises(ingest.IngestFailed) as info:
        await ingest.run_job(
            {"mode": "daily"}, data_dir=tmp_path, api_key=API_KEY, session_factory=quant_db, code_version="t",
            transport=one_stock_vendor(s).transport(), expected_session=s[-1], sleep=_no_sleep,
        )
    out = info.value.result.as_dict()
    assert out["status"] == "failed" and "no_base_version" in out["blocking"]
    assert str(info.value) == f"the daily snapshot {out['snapshot_id']} for {s[-1].isoformat()} failed validation (blocking: {', '.join(out['blocking'])})"
    async with quant_db() as session:
        rows = (await session.execute(select(QuantDataSnapshot))).scalars().all()
    assert [str(r.id) for r in rows] == [out["snapshot_id"]] and rows[0].status == "failed"

    # A passed snapshot is the job's result, as before.
    vendor = one_stock_vendor(s)
    passed = await ingest.run_job(
        {"mode": "backfill"}, data_dir=tmp_path, api_key=API_KEY, session_factory=quant_db, code_version="t",
        transport=vendor.transport(), expected_session=s[-1], sleep=_no_sleep,
    )
    assert passed["status"] == "passed" and passed["blocking"] == []


@pytest.mark.asyncio
async def test_a_job_payload_never_names_a_file(tmp_path, quant_db):
    """The T-bill load reads a local file: CLI-only, never from a `jobs` row."""
    from server.quant_worker.jobs import JobRejected

    secret = tmp_path / "secret.txt"
    secret.write_text("observation_date,DTB3\n2007-06-01,4.80\n")
    for payload in ({"mode": "tbill", "path": str(secret)}, {"mode": "tbill"}, {"mode": "tbill", "path": "/etc/passwd"}):
        with pytest.raises(JobRejected) as info:
            await ingest.run_job(payload, data_dir=tmp_path, api_key=API_KEY, session_factory=quant_db, code_version="t")
        assert "CLI-only" in str(info.value) and str(secret) not in str(info.value)
    assert ingest.JOB_MODES == ("backfill", "daily") and "tbill" in ingest.MODES
    async with quant_db() as session:
        assert (await session.execute(select(QuantDataSnapshot))).scalars().all() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["missing", "not_csv", "no_rate_column"])
async def test_an_unreadable_tbill_csv_records_no_path_or_content(tmp_path, quant_db, case):
    marker = "ROOT-LINE-must-not-leak"
    csv = tmp_path / f"private-{marker}.csv"
    if case == "not_csv":
        csv.write_bytes(b"\x00\xff" + marker.encode() + b'\n"unterminated,' + marker.encode() + b"\n")
    elif case == "no_rate_column":
        csv.write_text(f"observation_date,{marker}\n2007-06-01,{marker}\n")
    result = await ingest.ingest(
        "tbill", data_dir=tmp_path / "lake", session_factory=quant_db, code_version="t", tbill_path=csv,
        expected_session=dt.date(2007, 6, 1),
    )
    assert result.status == "failed"
    (failure,) = [i for i in result.issues if i["code"] == "tbill_unreadable"]
    kind, _, sentence = failure["detail"].partition(": ")
    assert sentence == ingest.TBILL_UNREADABLE_DETAIL and kind.isidentifier()
    async with quant_db() as session:
        (row,) = (await session.execute(select(QuantDataSnapshot))).scalars().all()
    assert marker not in str(row.issues) and str(tmp_path) not in str(row.issues)


def test_calendar_offsets():
    cal = calendar_from_dates(bdays(dt.date(2024, 1, 1), 10))
    assert cal.shift(dt.date(2024, 1, 6), -1) == dt.date(2024, 1, 4)  # a Saturday: from Friday's session
    assert cal.window(dt.date(2024, 1, 3), 5) == (dt.date(2024, 1, 1), dt.date(2024, 1, 2), dt.date(2024, 1, 3))
    assert cal.sessions_since(dt.date(2024, 1, 1), dt.date(2024, 1, 3)) == 2


def test_normalise_actions_deduplicates_consortium_buyouts_but_preserves_conflicts():
    raw = pl.DataFrame(
        [
            # 1. Exact duplicate consortium buyout rows differing only in dropped `contraname`
            {"date": "2021-08-03", "action": "acquisitionby", "ticker": "PROS", "value": "562.6", "contraticker": "N/A", "contraname": "Buyer A"},
            {"date": "2021-08-03", "action": "acquisitionby", "ticker": "PROS", "value": "562.6", "contraticker": "N/A", "contraname": "Buyer B"},
            # 2. Consortium buyout rows with differing/null values and no public contra-ticker
            {"date": "2023-04-14", "action": "acquisitionby", "ticker": "CIH", "value": None, "contraticker": "n/a", "contraname": "Buyer C"},
            {"date": "2023-04-14", "action": "acquisitionby", "ticker": "CIH", "value": "85.7", "contraticker": "n/a", "contraname": "Buyer D"},
            {"date": "2023-04-15", "action": "acquisitionby", "ticker": "BLANK", "value": "10.0", "contraticker": None, "contraname": "Buyer E"},
            {"date": "2023-04-15", "action": "acquisitionby", "ticker": "BLANK", "value": "25.5", "contraticker": "", "contraname": "Buyer F"},
            # 3. Acquisitionby rows with distinct public contra-tickers stay distinct
            {"date": "2022-05-01", "action": "acquisitionby", "ticker": "TGTX", "value": "12.0", "contraticker": "MSFT", "contraname": "Microsoft"},
            {"date": "2022-05-01", "action": "acquisitionby", "ticker": "TGTX", "value": "12.0", "contraticker": "GOOG", "contraname": "Alphabet"},
            # 4. Conflicting split rows must NOT be collapsed (remain detectable as duplicate_keys)
            {"date": "2024-02-01", "action": "split", "ticker": "SPLT", "value": "2.0", "contraticker": "", "contraname": ""},
            {"date": "2024-02-01", "action": "split", "ticker": "SPLT", "value": "3.0", "contraticker": "", "contraname": ""},
        ],
        schema=dict.fromkeys(("date", "action", "ticker", "value", "contraticker", "contraname"), pl.String),
    )
    norm = sharadar.normalise_actions(raw)

    assert norm.filter(pl.col("ticker") == "PROS").height == 1
    cih = norm.filter(pl.col("ticker") == "CIH")
    assert cih.height == 1 and cih["value"][0] == 85.7
    blank = norm.filter(pl.col("ticker") == "BLANK")
    assert blank.height == 1 and blank["value"][0] == 25.5
    assert set(norm.filter(pl.col("ticker") == "TGTX")["contraticker"].to_list()) == {"MSFT", "GOOG"}
    assert norm.filter(pl.col("ticker") == "SPLT").height == 2

    empty = sharadar.normalise_actions(raw.head(0))
    assert empty.height == 0 and empty.columns == list(sharadar.ACTIONS_COLUMNS)


@pytest.mark.asyncio
async def test_backfill_passes_with_consortium_acquisitionby_rows(tmp_path, quant_db):
    s = bdays(dt.date(2023, 3, 6), 5)
    vendor = one_stock_vendor(s)
    vendor.tables["actions"].extend([
        {"date": s[2].isoformat(), "action": "acquisitionby", "ticker": "ZZZ", "value": "562.6", "contraticker": "N/A"},
        {"date": s[2].isoformat(), "action": "acquisitionby", "ticker": "ZZZ", "value": "562.6", "contraticker": "N/A"},
        {"date": s[2].isoformat(), "action": "acquisitionby", "ticker": "ZZZ", "value": "562.6", "contraticker": "N/A"},
    ])
    result = await run_ingest("backfill", vendor, tmp_path, quant_db, s[-1])
    assert result.status == "passed"
    assert not any(i["code"] == "duplicate_keys" for i in result.issues)
    assert result.row_counts["actions"] == 1


@pytest.mark.asyncio
async def test_fetch_client_ignores_proxy_environment(monkeypatch):
    """R100: the vendor key never goes through a proxy named in the environment."""
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.invalid:3128")
    monkeypatch.setenv("ALL_PROXY", "http://proxy.invalid:3128")
    async with fetch.NasdaqDataLinkClient(API_KEY, sleep=_no_sleep) as client:
        assert client._client.trust_env is False
        assert not client._client._mounts
