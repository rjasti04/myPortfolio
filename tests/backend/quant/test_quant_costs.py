"""R23: the fixed cost table (intent §6, B1 row 22) - tiers, era multipliers, the
Corwin-Schultz floor, and the 2× / 3× stress runs."""

import datetime as dt
import math

import numpy as np
import pytest

from server.quant_worker.catalog.context import TargetResult, panel_from_closes
from server.quant_worker.engine import costs
from server.quant_worker.engine.simulator import DeploymentConfig, simulate

BP = 1e-4


def test_cost_table():
    # Half-spread tiers: liquid ETF, other ETF, stocks by market-cap rank, unranked, safe asset.
    is_etf = np.array([True, True, False, False, False, False, False, False, True])
    mdv = np.array([600e6, 400e6, 0, 0, 0, 0, 0, 0, 1e6])
    rank = np.array([np.nan, np.nan, 1, 200, 201, 500, 1000, 1500, np.nan])
    safe = np.array([False] * 8 + [True])
    table = costs.table_half_spread_bp(is_etf, mdv, rank, safe)
    assert table.tolist() == [1.0, 5.0, 3.0, 3.0, 6.0, 6.0, 12.0, 12.0, 1.0]
    assert costs.stock_tier_bp(np.array([np.nan, 0.0])).tolist() == [12.0, 12.0]  # unranked: the widest tier
    # Exactly $500M/day is not "> $500M".
    assert costs.table_half_spread_bp(np.array([True]), np.array([500e6]), np.array([np.nan])).tolist() == [5.0]

    # A $1M sell of a top-200 stock: spread 3 bp, fees 0.3 bp, no commission, impact 1.0·σ_d·√(q/ADV).
    sigma, adv = 0.252, 100e6
    out = costs.trade_costs(np.array([1e6, 1e6]), sell=np.array([True, False]), half_spread_bp=np.array([3.0, 3.0]),
                            sigma_annual=np.array([sigma, sigma]), adv=np.array([adv, adv]))
    impact = 1e6 * 1.0 * (sigma / math.sqrt(252)) * math.sqrt(1e6 / adv)
    assert out.spread == pytest.approx([300.0, 300.0])
    assert out.fees == pytest.approx([30.0, 0.0])  # sells only
    assert out.impact == pytest.approx([impact, impact])
    assert out.total == pytest.approx(out.spread + out.impact + out.fees)
    assert costs.COMMISSION_BP == 0.0

    # The sign of the notional does not matter; ADV 0 means no impact estimate rather than infinity.
    signed = costs.trade_costs(np.array([-1e6]), sell=np.array([True]), half_spread_bp=np.array([3.0]),
                               sigma_annual=np.array([sigma]), adv=np.array([0.0]))
    assert signed.spread == pytest.approx([300.0]) and signed.impact.tolist() == [0.0]

    # A protective exit pays 3× the half-spread, nothing else changes.
    exit_ = costs.trade_costs(np.array([1e6]), sell=np.array([True]), half_spread_bp=np.array([3.0]),
                              sigma_annual=np.array([sigma]), adv=np.array([adv]), spread_multiple=3.0)
    assert exit_.spread == pytest.approx([900.0]) and exit_.impact == pytest.approx([impact])


def test_stress_multipliers_scale_every_component():
    base = costs.trade_costs(np.array([2e6]), sell=np.array([True]), half_spread_bp=np.array([6.0]),
                             sigma_annual=np.array([0.3]), adv=np.array([50e6]))
    for m in (2.0, 3.0):
        stressed = costs.trade_costs(np.array([2e6]), sell=np.array([True]), half_spread_bp=np.array([6.0]),
                                     sigma_annual=np.array([0.3]), adv=np.array([50e6]), cost_multiplier=m)
        for name in ("spread", "impact", "fees"):
            assert getattr(stressed, name) == pytest.approx(m * getattr(base, name))
    assert costs.STRESS_MULTIPLIERS == (1.0, 2.0, 3.0)


@pytest.mark.parametrize(
    "day,multiple",
    [
        (dt.date(1999, 6, 1), 3.0),
        (dt.date(2001, 3, 30), 3.0),
        (dt.date(2001, 3, 31), 3.0),
        (dt.date(2001, 4, 1), 1.0),
        (dt.date(2001, 4, 2), 1.0),
        (dt.date(2008, 8, 29), 1.0),
        (dt.date(2008, 9, 1), 2.0),
        (dt.date(2009, 6, 30), 2.0),
        (dt.date(2009, 7, 1), 1.0),
        (dt.date(2020, 2, 28), 1.0),
        (dt.date(2020, 3, 1), 2.0),
        (dt.date(2020, 4, 30), 2.0),
        (dt.date(2020, 5, 1), 1.0),
        (dt.date(2024, 1, 2), 1.0),
    ],
)
def test_era_multipliers(day, multiple):
    assert costs.era_multiplier(day) == multiple
    assert costs.era_multiplier(np.datetime64(day, "D")) == multiple
    assert costs.era_multipliers(np.array([day], dtype="datetime64[D]")).tolist() == [multiple]


def test_era_multiplier_scales_spread_and_impact_only():
    kwargs = {"sell": np.array([True]), "half_spread_bp": np.array([5.0]), "sigma_annual": np.array([0.2]),
              "adv": np.array([10e6])}
    calm = costs.trade_costs(np.array([1e6]), era=1.0, **kwargs)
    crisis = costs.trade_costs(np.array([1e6]), era=2.0, **kwargs)
    assert crisis.spread == pytest.approx(2 * calm.spread)
    assert crisis.impact == pytest.approx(2 * calm.impact)
    assert crisis.fees == pytest.approx(calm.fees)


def _cs_by_hand(h0, l0, h1, l1):
    """Corwin & Schultz (2012), eq. (14)/(18), written out."""
    beta = math.log(h0 / l0) ** 2 + math.log(h1 / l1) ** 2
    gamma = math.log(max(h0, h1) / min(l0, l1)) ** 2
    k = 3 - 2 * math.sqrt(2)
    alpha = (math.sqrt(2 * beta) - math.sqrt(beta)) / k - math.sqrt(gamma / k)
    return 2 * (math.exp(alpha) - 1) / (1 + math.exp(alpha))


def test_spread_floor():
    high = np.array([[101.0], [102.0]])
    low = np.array([[99.0], [98.0]])
    by_hand = _cs_by_hand(101, 99, 102, 98)
    assert by_hand == pytest.approx(0.011398, abs=1e-6)
    estimate = costs.corwin_schultz(high, low)
    assert np.isnan(estimate[0, 0]) and estimate[1, 0] == pytest.approx(by_hand)
    half_bp = costs.cs_half_spread_bp(high, low)[1, 0]
    assert half_bp == pytest.approx(by_hand / 2 / BP)  # ≈ 57 bp

    # The floor applies to stocks, not ETFs: a top-200 stock pays the CS half-spread, an ETF its tier.
    floored = costs.half_spread_bp(np.array([3.0, 1.0]), np.array([half_bp, half_bp]), np.array([True, False]))
    assert floored == pytest.approx([half_bp, 1.0])
    # A floor below the tier changes nothing.
    assert costs.half_spread_bp(np.array([12.0]), np.array([2.0]), np.array([True])).tolist() == [12.0]

    # Negative estimates are set to 0 (a flat high = low day gives a negative α).
    flat = costs.corwin_schultz(np.array([[10.0], [10.5]]), np.array([[10.0], [10.5]]))
    assert flat[1, 0] == 0.0

    # Averaged over the last 21 sessions <= t: two pairs average, a third far back drops out.
    h = np.array([101.0, 102.0, 101.0] + [100.0] * 30)[:, None]
    lo = np.array([99.0, 98.0, 99.0] + [100.0] * 30)[:, None]
    daily = costs.corwin_schultz(h, lo)[:, 0]
    trailing = costs.cs_half_spread_bp(h, lo)[:, 0]
    assert trailing[2] == pytest.approx((daily[1] + daily[2]) / 2 / 2 / BP)
    assert trailing[25] == pytest.approx(np.mean(daily[5:26]) / 2 / BP)

    # Through the panel adapter: an ETF column keeps 5 bp, the same prices as a stock get the floor.
    panel = panel_from_closes(np.full((2, 2), 100.0), start=dt.date(2015, 1, 5), is_etf=np.array([True, False]))
    panel.high[:] = high
    panel.low[:] = low
    model = costs.CostModel(panel)
    assert model.half_spread_bp(1, np.array([0, 1])) == pytest.approx([5.0, half_bp])


class _Rebalancer:
    """Alternates 60% / 20% in one ETF every five sessions: steady, cost-bearing turnover."""

    spec = None

    def signal_days(self, panel, params):
        return np.arange(2, panel.n_sessions, 5)

    def targets(self, ctx, params):
        w = np.zeros(ctx.panel.n_symbols)
        w[0] = 0.6 if (ctx.t // 5) % 2 == 0 else 0.2
        return TargetResult(weights=w, state={})


def test_stress_runs_scale_costs():
    n = 120
    close = 100.0 * np.exp(np.cumsum(0.01 * np.sin(np.arange(n) * 1.3)))
    panel = panel_from_closes(close, start=dt.date(2015, 1, 5))
    totals, per_dollar = {}, {}
    for m in costs.STRESS_MULTIPLIERS:
        cfg = DeploymentConfig(name=f"x{m}", template="trend_ensemble", cost_multiplier=m)
        result = simulate(panel, cfg, strategy=_Rebalancer())
        totals[m] = result.costs.sum()
        per_dollar[m] = result.costs.sum() / result.traded_notional.sum()
    assert totals[1.0] > 0 and totals[1.0] < totals[2.0] < totals[3.0]
    # Higher costs shrink the NAV and so the trades; per dollar traded, costs scale with the
    # multiplier (within the drift of the √q impact term on the smaller trades).
    assert per_dollar[2.0] / per_dollar[1.0] == pytest.approx(2.0, rel=0.01)
    assert per_dollar[3.0] / per_dollar[1.0] == pytest.approx(3.0, rel=0.01)



def _cost_table_snapshot() -> dict:
    """Every module-level number in `costs.py`, and a cost model's output on a fixed panel."""
    table = {k: v for k, v in vars(costs).items() if k.isupper() and isinstance(v, (int, float, tuple))}
    panel = panel_from_closes(np.linspace(100, 110, 80)[:, None] * np.array([1.0, 0.5]))
    estimate = costs.CostModel(panel).symbol_costs(60, np.array([0, 1]), np.array([1e5, -5e4]), np.array([False, True]))
    return {"table": table, "spread": estimate.spread.tolist(), "impact": estimate.impact.tolist(),
            "fees": estimate.fees.tolist()}


@pytest.mark.asyncio
async def test_not_calibrated_from_fills(tmp_path, monkeypatch):
    """R75: a paper cycle that books fills leaves the cost table and the cost model unchanged."""
    import tests.backend.quant.test_quant_cycle as cycle_tests
    from server.quant_worker.catalog import registry

    monkeypatch.setattr(registry, "strategy", lambda key: cycle_tests.StubStrategy())
    before = _cost_table_snapshot()
    async with cycle_tests.cycle_database(tmp_path) as factory:
        await cycle_tests.snapshot(factory, cycle_tests.PREV)
        await cycle_tests.deployment(factory, "A", weights={"SPY": 0.2, "QQQ": 0.1}, cash=10000)
        broker = cycle_tests.fake_broker(auto_fill=True)
        result = await cycle_tests.run(factory, broker=broker)
        assert result["stopped_at"] is None and result["fills_booked"] == 2
    assert _cost_table_snapshot() == before
