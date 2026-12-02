"""R16: in-house monthly MKT, SMB, HML follow A6's Fama-French construction.

A hand-built lake: ten common stocks, eight NYSE and two not, month-end bars
only (so the session calendar is the month ends plus one delisting day).
Formation is at ME(June 2021); returns are July and August 2021.

    stock  exch    June cap  Dec-2020 cap  BE (2020, known by June 30)   B/M
    N1     NYSE      100        100         50                           0.5
    N2     NYSE      200        200        200                           1.0
    N3     NYSE      300        300        480                           1.6
    N4     NYSE      400        400        160 (Q3; its Q4 row is dated   0.4
                                                after formation: ignored)
    N5     NYSE      500        500       1000                           2.0
    N6     NYSE      600        600        -50 (negative: no value sort)  -
    N7     NYSE      700        700        840                           1.2
    N8     NYSE      800        800        720                           0.9
    Q1     NASDAQ    150        150        195 (delists 2021-08-20,      1.3
                                                bankruptcy: -30%)
    Q2     NASDAQ  10000      10000       3000                           0.3

NYSE size median (type 7) = 450 -> small: N1-N4, Q1. NYSE B/M, positive BE
only: [0.4, 0.5, 0.9, 1.0, 1.2, 1.6, 2.0] -> p30 = 0.5 + 0.8*0.4 = 0.82 and
p70 = 1.2 + 0.2*0.4 = 1.28. Portfolios: S/L {N1, N4}, S/M {N2}, S/H {N3, Q1},
B/L {Q2}, B/M {N7, N8}, B/H {N5}.

rf: a flat 3.6% T-bill, ACT/360 per session interval -> July (30 days) 0.003;
August compounds over the 08-20 session too: (1 + .036*21/360)(1 + .036*11/360) - 1.
"""

import datetime as dt

import polars as pl
import pytest

from server.quant_worker.data import factors
from server.quant_worker.data.lake import LakeWriter

D_DEC, D_JUN, D_JUL, D_AUG = dt.date(2020, 12, 31), dt.date(2021, 6, 30), dt.date(2021, 7, 30), dt.date(2021, 8, 31)
D_Q1_LAST = dt.date(2021, 8, 20)

# permaticker, ticker, exchange, June cap, BE, July return, July-end cap, August return
STOCKS = [
    (1, "N1", "NYSE", 100.0, 50.0, 0.10, 110.0, 0.00),
    (2, "N2", "NYSE", 200.0, 200.0, 0.05, 210.0, 0.01),
    (3, "N3", "NYSE", 300.0, 480.0, -0.02, 294.0, 0.02),
    (4, "N4", "NYSE", 400.0, 160.0, 0.04, 416.0, -0.03),
    (5, "N5", "NYSE", 500.0, 1000.0, 0.03, 515.0, 0.04),
    (6, "N6", "NYSE", 600.0, -50.0, 0.20, 720.0, 0.00),
    (7, "N7", "NYSE", 700.0, 840.0, -0.01, 693.0, 0.05),
    (8, "N8", "NYSE", 800.0, 720.0, 0.02, 816.0, -0.02),
    (9, "Q1", "NASDAQ", 150.0, 195.0, 0.06, 159.0, None),
    (10, "Q2", "NASDAQ", 10000.0, 3000.0, 0.01, 10100.0, 0.01),
]
COMMON = "Domestic Common Stock"


def _tickers(extra=()):
    rows = []
    for perma, ticker, exchange, *_ in list(STOCKS) + list(extra):
        delisted = ticker == "Q1"
        rows.append({
            "permaticker": perma, "ticker": ticker, "table": "SEP", "category": COMMON, "exchange": exchange,
            "is_delisted": delisted, "cusips": f"{perma:06d}AA0", "sector": "X", "industry": "Y",
            "first_price_date": D_DEC, "last_price_date": D_Q1_LAST if delisted else D_AUG, "last_updated": D_AUG,
        })
    return pl.DataFrame(rows)


def _prices(stocks):
    rows = []
    for perma, ticker, _, _, _, r_jul, _, r_aug in stocks:
        p_jun = 10.0
        p_jul = p_jun * (1 + r_jul)
        bars = [(D_DEC, 10.0), (D_JUN, p_jun), (D_JUL, p_jul)]
        if ticker == "Q1":
            bars.append((D_Q1_LAST, p_jul * 0.5))
        else:
            bars.append((D_AUG, p_jul * (1 + (r_aug or 0.0))))
        for day, price in bars:
            rows.append({
                "permaticker": perma, "ticker": ticker, "date": day, "open": price, "high": price, "low": price,
                "close": price, "volume": 1e6, "close_adj": price, "close_unadj": price, "last_updated": day,
            })
    return pl.DataFrame(rows)


def _daily(stocks):
    rows = []
    for perma, ticker, _, june, _, _, july, _ in stocks:
        for day, cap in ((D_DEC, june), (D_JUN, june), (D_JUL, july)):
            rows.append({"permaticker": perma, "ticker": ticker, "date": day, "marketcap": cap, "last_updated": day})
    return pl.DataFrame(rows)


def _sf1(stocks):
    rows = []

    def row(perma, ticker, dim, period, datekey, equity):
        return {
            "permaticker": perma, "ticker": ticker, "dimension": dim, "calendar_date": period, "datekey": datekey,
            "reportperiod": period, "last_updated": datekey, "equity": equity,
        }

    for perma, ticker, _, _, be, *_ in stocks:
        if ticker == "N4":
            rows.append(row(perma, ticker, "ARQ", dt.date(2020, 9, 30), dt.date(2020, 11, 10), be))
            # Fiscal 2020, but filed after the June 2021 formation: not usable.
            rows.append(row(perma, ticker, "ART", dt.date(2020, 12, 31), dt.date(2021, 7, 15), 1000.0))
        else:
            rows.append(row(perma, ticker, "ART", dt.date(2020, 12, 31), dt.date(2021, 3, 1), be))
    # A 2021 report period is not "calendar year y-1": ignored.
    rows.append(row(1, "N1", "ART", dt.date(2021, 3, 31), dt.date(2021, 5, 10), 9999.0))
    return pl.DataFrame(rows)


def _build(tmp_path, extra=()):
    stocks = list(STOCKS) + list(extra)
    writer = LakeWriter(tmp_path, None, "fixture")
    writer.replace("tickers", _tickers(extra))
    writer.replace("sep", _prices(stocks))
    writer.replace("daily", _daily(stocks))
    writer.replace("sf1", _sf1(stocks))
    writer.replace("actions", pl.DataFrame([{
        "permaticker": 9, "ticker": "Q1", "date": D_Q1_LAST, "action": "bankruptcyliquidation", "value": None,
        "contraticker": "",
    }], schema={"permaticker": pl.Int64, "ticker": pl.String, "date": pl.Date, "action": pl.String, "value": pl.Float64, "contraticker": pl.String}))
    writer.replace("tbill", pl.DataFrame({"date": [D_DEC], "rate_pct": [3.6]}))
    return writer.commit()


def _vw(pairs):
    return sum(w * r for w, r in pairs) / sum(w for w, _ in pairs)


def test_ff_construction_fixture(tmp_path):
    lake = _build(tmp_path)

    assert factors.breakpoints(lake, 2021) == pytest.approx({"size": 450.0, "bm_low": 0.82, "bm_high": 1.28}, abs=1e-12)

    out = factors.ff_factors_monthly(lake)
    assert out["month_end"].to_list() == [D_JUL, D_AUG]
    july, august = out.row(0, named=True), out.row(1, named=True)

    # July: weights are the June market caps.
    sl, sm, sh = _vw([(100, 0.10), (400, 0.04)]), 0.05, _vw([(300, -0.02), (150, 0.06)])
    bl, bm, bh = 0.01, _vw([(700, -0.01), (800, 0.02)]), 0.03
    rf = 0.036 * 30 / 360
    market = _vw([(s[3], s[5]) for s in STOCKS])  # every common stock, N6 included
    assert july["rf"] == pytest.approx(rf, abs=1e-12)
    assert july["smb"] == pytest.approx((sl + sm + sh) / 3 - (bl + bm + bh) / 3, abs=1e-12)
    assert july["hml"] == pytest.approx((sh + bh) / 2 - (sl + bl) / 2, abs=1e-12)
    assert july["mkt"] == pytest.approx(market - rf, abs=1e-12)
    assert july["smb"] == pytest.approx(0.0626666666666667 / 3, abs=1e-12)

    # August: weights are the July-end caps; Q1 delists on 08-20, -50% then the
    # -30% bankruptcy delisting return -> (0.5)(0.7) - 1 = -0.65 that month.
    q1 = 0.5 * 0.7 - 1
    sl, sm, sh = _vw([(110, 0.0), (416, -0.03)]), 0.01, _vw([(294, 0.02), (159, q1)])
    bl, bm, bh = 0.01, _vw([(693, 0.05), (816, -0.02)]), 0.04
    rf = (1 + 0.036 * 21 / 360) * (1 + 0.036 * 11 / 360) - 1
    assert august["rf"] == pytest.approx(rf, abs=1e-12)
    market = _vw([(s[6], q1 if s[1] == "Q1" else s[7]) for s in STOCKS])
    assert august["smb"] == pytest.approx((sl + sm + sh) / 3 - (bl + bm + bh) / 3, abs=1e-12)
    assert august["hml"] == pytest.approx((sh + bh) / 2 - (sl + bl) / 2, abs=1e-12)
    assert august["mkt"] == pytest.approx(market - rf, abs=1e-12)

    # Point-in-time: nothing after `through` is read.
    early = factors.ff_factors_monthly(lake, through=D_JUL)
    assert early["month_end"].to_list() == [D_JUL]
    assert early.row(0, named=True)["smb"] == pytest.approx(july["smb"], abs=1e-15)


def test_non_nyse_stock_does_not_move_breakpoints(tmp_path):
    base = factors.breakpoints(_build(tmp_path / "a"), 2021)
    # A huge, deep-value NASDAQ stock: it would move both medians if counted.
    giant = (11, "Q3", "NASDAQ", 50000.0, 500000.0, 0.0, 50000.0, 0.0)
    moved = factors.breakpoints(_build(tmp_path / "b", extra=[giant]), 2021)
    assert moved == base
