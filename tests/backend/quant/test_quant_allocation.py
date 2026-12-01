"""R59 (arithmetic) and R61: netting across deployments, exact fill allocation, and
C1's hierarchical risk budgeting - clusters, budgets, risk contributions, cluster
parity, scale-down only, and the drift trigger for a re-allocation proposal."""

import math
from decimal import Decimal

import numpy as np
import pytest

from server.quant_worker.alloc import budgets, clusters, netting, risk
from server.quant_worker.alloc.netting import Intent, NetOrder, allocate_fill, net_intents, split_pro_rata
from server.quant_worker.alloc.thresholds import Thresholds

D = Decimal

# C1's worked example: T1 8%, F1 17%, F3 18%; ρ(T1, F1) = ρ(T1, F3) = 0.3, ρ(F1, F3) = 0.9.
C1_VOLS = (0.08, 0.17, 0.18)
C1_CORR = np.array([[1.0, 0.3, 0.3], [0.3, 1.0, 0.9], [0.3, 0.9, 1.0]])


def c1_returns(n=126, seed=7):
    """Daily returns with C1's vols and (approximately) its correlations."""
    rng = np.random.default_rng(seed)
    z = rng.standard_normal((n, 3))
    z = (z - z.mean(axis=0)) / z.std(axis=0)
    chol = np.linalg.cholesky(C1_CORR)
    return (z @ chol.T) * (np.array(C1_VOLS) / math.sqrt(252))


# --- R61: C1 -----------------------------------------------------------------------------


def test_c1_fixture():
    cov = clusters.covariance_from(C1_VOLS, C1_CORR)

    equal = np.full(3, 1 / 3)
    contrib = clusters.risk_contributions(equal, cov)
    assert contrib.sum() == pytest.approx(1.0)
    assert contrib == pytest.approx([0.106, 0.434, 0.460], abs=0.01)
    assert contrib == pytest.approx([0.11, 0.43, 0.46], abs=0.01)  # C1's table, rounded
    assert clusters.portfolio_vol(equal, cov) == pytest.approx(0.125, abs=0.001)
    assert contrib[1:].sum() == pytest.approx(0.89, abs=0.01)  # "89% of the risk on 67% of the capital"

    inverse_vol = (1 / np.array(C1_VOLS)) / (1 / np.array(C1_VOLS)).sum()
    assert inverse_vol == pytest.approx([0.52, 0.25, 0.23], abs=0.01)
    assert clusters.risk_contributions(inverse_vol, cov) == pytest.approx([0.27, 0.37, 0.37], abs=0.01)
    assert clusters.portfolio_vol(inverse_vol, cov) == pytest.approx(0.102, abs=0.001)

    # The clusters come out of the returns: T1 alone, F1 and F3 together.
    ids = clusters.assign_clusters(c1_returns(), ["trend", "factor", "factor"], ["etf", "stock", "stock_alt"])
    assert ids == ["auto:1", "auto:2", "auto:2"]
    parity = clusters.cluster_parity_weights(cov, ids)
    assert parity.sum() == pytest.approx(1.0)
    assert parity == pytest.approx([0.681, 0.160, 0.160], abs=0.01)
    assert parity == pytest.approx([0.68, 0.16, 0.16], abs=0.01)
    pc = clusters.risk_contributions(parity, cov)
    assert pc == pytest.approx([0.500, 0.243, 0.257], abs=0.01)
    assert pc == pytest.approx([0.50, 0.25, 0.25], abs=0.01)
    assert pc[0] == pytest.approx(pc[1:].sum(), abs=1e-9)  # equal risk per cluster
    assert clusters.portfolio_vol(parity, cov) == pytest.approx(0.088, abs=0.001)

    # Equal budget per cluster against the 10% target, split equally inside.
    assert clusters.cluster_budgets(ids) == pytest.approx([0.05, 0.025, 0.025])
    assert sum(clusters.cluster_budgets(ids, 0.12)) == pytest.approx(0.12)


def test_clusters_by_family_and_override():
    flat = np.zeros((126, 4))  # no correlation signal at all
    ids = clusters.assign_clusters(flat, ["factor", "factor", "trend", "factor"], ["stock", "stock", "etf", "etf"])
    assert ids == ["auto:1", "auto:1", "auto:2", "auto:3"]  # same family *and* universe type
    ids = clusters.assign_clusters(flat, ["factor", "factor", "trend", "factor"], ["stock", "stock", "etf", "etf"],
                                   overrides=[None, "mine", None, "mine"])
    assert ids == ["auto:1", "mine", "auto:2", "mine"]  # the owner wins, and is left out of the linking
    # Correlation alone links, transitively: at a 0.25 threshold T1 joins through F1 and F3.
    r = c1_returns(n=200)
    ids = clusters.assign_clusters(r, [None] * 3, [None] * 3, threshold=0.25)
    assert ids == ["auto:1"] * 3
    assert clusters.assign_clusters(r, [None] * 3, [None] * 3) == ["auto:1", "auto:2", "auto:2"]
    # Too little shared history: F3 is not linked even at ρ ≈ 0.9.
    short = r.copy()
    short[:-10, 2] = np.nan
    assert clusters.assign_clusters(short, [None] * 3, [None] * 3) == ["auto:1", "auto:2", "auto:3"]


def test_scale_down_only():
    # The daily scaling never levers: budget above the ex-ante vol gives 1, below gives the ratio.
    assert budgets.risk_scale(0.10, 0.05) == 1.0
    assert budgets.risk_scale(0.10, 0.20) == pytest.approx(0.5)
    thr = Thresholds()
    up = risk.deployment_scale(thr, budget_vol=0.30, ex_ante=0.05, drawdown=0.0, vol_fast=0.05, vol_slow=0.05,
                               vol_scaled=False, account_multiplier=2.0, ramp=3.0)
    assert up.scale == 1.0 and up.account == 1.0 and up.ramp == 1.0
    down = risk.deployment_scale(thr, budget_vol=0.10, ex_ante=0.20, drawdown=0.0, vol_fast=0.12, vol_slow=0.12,
                                 vol_scaled=False, account_multiplier=0.5, ramp=0.25)
    assert down.scale == pytest.approx(0.5 * 0.5 * 0.25)
    # An owner override only ever lowers a budget.
    ids = ["a", "b", "b"]
    assert clusters.cluster_budgets(ids, overrides=[0.20, 0.01, None]) == pytest.approx([0.05, 0.01, 0.025])
    with pytest.raises(ValueError):
        clusters.cluster_budgets(ids, overrides=[0.0, None, None])
    # C2's correlation collapse divides by √k, strictly above 0.7, never multiplies up.
    assert clusters.correlation_rule(0.71, 4) == pytest.approx(0.5)
    assert clusters.correlation_rule(0.70, 4) == 1.0
    assert clusters.correlation_rule(math.nan, 4) == 1.0
    assert clusters.correlation_rule(0.95, 1) == 1.0


def test_drift_reallocation():
    budget = 0.25
    over = [0.40] * 21  # 1.6x the budget share, 21 sessions running
    assert clusters.drift_breach(over, budget) is True
    assert clusters.drift_breach(over[:20], budget) is False  # 20 sessions are not enough
    assert clusters.drift_breach([0.10] + over, budget) is True  # only the last 21 count
    broken = over[:10] + [0.30] + over[11:]
    assert clusters.drift_breach(broken, budget) is False  # one session inside the band resets the run
    assert clusters.drift_breach([0.375] * 21, budget) is False  # exactly 1.5x does not exceed it
    assert clusters.drift_breach(over[:20] + [math.nan], budget) is False
    history = np.column_stack([over, [0.2] * 21, over])
    assert clusters.drift_breaches(history, [0.25, 0.25, 0.30]) == [True, False, False]
    # The rule only reports: the inputs are untouched and nothing but a bool comes back (a proposal, R61).
    assert over == [0.40] * 21


def test_mean_pairwise_correlation():
    r = c1_returns(n=200)
    mean = clusters.mean_pairwise_correlation(r, window=200, min_overlap=20)
    assert mean == pytest.approx((0.3 + 0.3 + 0.9) / 3, abs=0.1)
    assert math.isnan(clusters.mean_pairwise_correlation(r[:, :1]))


def test_cluster_parity_more_clusters():
    vols = (0.10, 0.20, 0.15, 0.25)
    corr = np.array([[1, .2, .1, .1], [.2, 1, .8, .1], [.1, .8, 1, .1], [.1, .1, .1, 1.0]])
    cov = clusters.covariance_from(vols, corr)
    ids = ["x", "y", "y", "z"]
    w = clusters.cluster_parity_weights(cov, ids)
    c = clusters.risk_contributions(w, cov)
    assert w.sum() == pytest.approx(1.0) and np.all(w > 0)
    assert w[1] == pytest.approx(w[2])  # equal capital inside a cluster
    assert [c[0], c[1] + c[2], c[3]] == pytest.approx([1 / 3] * 3, abs=1e-9)


# --- R59: netting and allocation ---------------------------------------------------------


def test_net_intents():
    (order,) = net_intents([Intent("A", 1, 10), Intent("B", 1, -4)])
    assert order.net_qty == D(6) and order.side == "buy"
    assert order.internal_cross == D(4)
    assert order.cross_allocations == {"A": D(4), "B": D(-4)}
    assert order.allocations == {"A": D(6)}

    # The cross is split pro rata among the larger side, exact to 1e-8.
    (order,) = net_intents([Intent("A", 1, 10), Intent("C", 1, 5), Intent("B", 1, -4)])
    assert order.net_qty == D(11) and order.internal_cross == D(4)
    assert order.cross_allocations == {"A": D("2.66666667"), "C": D("1.33333333"), "B": D(-4)}
    assert order.allocations == {"A": D("7.33333333"), "C": D("3.66666667")}
    assert sum(order.allocations.values()) == order.net_qty
    assert sum(order.cross_allocations.values()) == 0

    # A sell-dominated symbol, a pure cross, aggregation per deployment, first-seen order.
    orders = net_intents([
        Intent("A", 7, D("-3.5")), Intent("B", 2, 5), Intent("C", 7, 1), Intent("A", 7, D("-1.5")),
        Intent("A", 2, -5), Intent("D", 9, 3), Intent("D", 9, -3),
    ])
    assert [o.permaticker for o in orders] == [7, 2]  # 9 nets to nothing for its only deployment
    sell, cross = orders
    assert sell.side == "sell" and sell.net_qty == D(-4) and sell.allocations == {"A": D(-4)}
    assert sell.cross_allocations == {"A": D(-1), "C": D(1)} and sell.intents == {"A": D(-5), "C": D(1)}
    assert cross.side is None and cross.net_qty == 0 and cross.allocations == {}
    assert cross.internal_cross == D(5) and cross.cross_allocations == {"B": D(5), "A": D(-5)}
    # Each deployment's cross + external share is its intent, so Σ virtual = Σ intents.
    for o in orders:
        for dep, intent in o.intents.items():
            assert o.allocations.get(dep, 0) + o.cross_allocations.get(dep, 0) == intent

    assert net_intents([]) == []
    assert Intent("A", 1, 0.1).qty == D("0.1")  # a float goes through its repr, not its binary value
    with pytest.raises(TypeError):
        net_intents([("A", 1, 5)])


def test_allocate_fill_exact():
    order = NetOrder(permaticker=1, net_qty=D(3), allocations={"A": D(1), "B": D(1), "C": D(1)})
    one = allocate_fill(order, 1)
    assert sum(one.values()) == D(1)
    assert sorted(one.values()) == [D("0.33333333"), D("0.33333333"), D("0.33333334")]
    assert one["A"] == D("0.33333334")  # the tie goes to the first deployment

    # Partial fills: each split exactly, never past an intent, the last one closes every intent.
    (order,) = net_intents([Intent("A", 5, 10), Intent("C", 5, 5), Intent("B", 5, -4)])
    done: dict = {}
    for fill in (D("1.23456789"), D("4"), D("0.1")):
        part = allocate_fill(order, fill, already=done)
        assert sum(part.values()) == fill
        assert set(part) <= set(order.allocations)  # never the opposite-sign intent B
        assert all(v >= 0 for v in part.values())
        for dep, qty in part.items():
            done[dep] = done.get(dep, 0) + qty
    left = order.net_qty - sum(done.values())
    last = allocate_fill(order, left, already=done)
    for dep, qty in last.items():
        done[dep] += qty
    assert done == order.allocations
    with pytest.raises(ValueError):
        allocate_fill(order, D("1e-8"), already=done)  # an overfill

    # A sell: signed negative, Σ == −fill; Σ virtual positions == the broker's position.
    (sell,) = net_intents([Intent("A", 3, -7), Intent("B", 3, -2), Intent("C", 3, 4)])
    part = allocate_fill(sell, D("2.5"))
    assert sum(part.values()) == D("-2.5") and "C" not in part
    virtual = {d: sell.cross_allocations.get(d, 0) + part.get(d, 0) for d in sell.intents}
    assert sum(virtual.values()) == D("-2.5")  # the broker moved by the external fill only

    assert allocate_fill(order, 0) == {"A": D(0), "C": D(0)}
    with pytest.raises(ValueError):
        allocate_fill(order, -1)
    with pytest.raises(ValueError):
        allocate_fill(order, order.net_qty + 1)
    pure_cross = net_intents([Intent("A", 1, 2), Intent("B", 1, -2)])[0]
    assert allocate_fill(pure_cross, 0) == {}
    with pytest.raises(ValueError):
        allocate_fill(pure_cross, 1)


def test_split_pro_rata():
    assert split_pro_rata(D(10), {"a": D(1), "b": D(1), "c": D(1)}) == {
        "a": D("3.33333334"), "b": D("3.33333333"), "c": D("3.33333333")}
    # A fill finer than 1e-8: the residue still lands, so Σ stays exact.
    parts = split_pro_rata(D("1.000000001"), {"a": D(1), "b": D(2)})
    assert sum(parts.values()) == D("1.000000001")
    assert split_pro_rata(D(0), {"a": D(0)}) == {"a": D(0)}
    with pytest.raises(ValueError):
        split_pro_rata(D(1), {"a": D(0)})
    with pytest.raises(ValueError):
        split_pro_rata(D(-1), {"a": D(1)})
    assert netting.QUANTUM == D("1e-8")
