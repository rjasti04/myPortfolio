"""R41: A7 kill-criteria statistics and their tiers (`monitor/kill.py`); R74: the monthly monitoring
job that writes them to `kill_stats` and acts on them (`monitor/job.py`)."""

import dataclasses
import datetime as dt
import math
import uuid
from decimal import Decimal

import numpy as np
import pytest
import pytest_asyncio
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from server.db import quant_worker_grants as qg
from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant import (
    QuantAlert,
    QuantBacktestRun,
    QuantCapitalMovement,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentNavDaily,
    QuantDeploymentVersion,
    QuantKillStat,
    QuantRiskEvent,
)
from server.models.quant._base import KILL_ACTIONS, KILL_TIERS
from server.quant_worker import jobs as worker_jobs
from server.quant_worker.alloc import policy
from server.quant_worker.data import calendar as sessions
from server.quant_worker.monitor import job as M
from server.quant_worker.monitor import kill as K

# Synthetic bootstrap distributions with known quantiles (linear, NumPy's default rule):
# max DD on [0, 0.2] -> p95 0.19, p99 0.198; time under water on [0, 100] -> p95 95, p99 99;
# cumulative return on [-0.5, 0.5] -> p5 -0.45, p1 -0.49.
DISTS = {
    "max_dd": np.linspace(0.0, 0.2, 1001),
    "longest_underwater": np.linspace(0.0, 100.0, 1001),
    "cum_return": np.linspace(-0.5, 0.5, 1001),
}


def _env(observed):
    return K.envelope_from_distributions(DISTS, observed)


QUIET_ENV = [0.001, -0.001] * 10  # DD 0.1%, 1 session under water at a time, ~flat
DEPTH_95 = [0.0, -0.195]  # DD 0.195: beyond p95 (0.19), inside p99 (0.198)
DEPTH_99 = [0.0, -0.199]  # beyond p99
DURATION_99 = [-0.0005] * 120  # 120 sessions under water > p99 (99); DD ≈ 5.8%, cum ≈ -5.8%
BENIGN_MECH = K.MechanismResult(t_36=1.5, rolling_t=(1.5,), negative_months=0, n_months=36)


def _cusum(alarm):
    # Backtest monthly mean 2%, σ 4% -> H0 mean 1%; ten months at -10% alarm, at +2% they do not.
    paper = [-0.10] * 10 if alarm else [0.02] * 10
    return K.cusum(paper, backtest_mean=0.02, backtest_std=0.04)


def _te(breach):
    paper = np.random.default_rng(1).normal(0, 0.01, 60)
    shadow = paper + (np.random.default_rng(2).normal(0, 0.01, 60) if breach else 0.0)
    return K.tracking_error_stat(paper, shadow, expected_band=0.02)  # breach: TE ≈ 16% > 2 × 2%


CASES = {
    # A7 row 1: an implementation statistic beyond 2× its band -> pause (and edge evidence ignored).
    "implementation_te": (K.KillEvidence(implementation=(_te(True),), envelope=_env(DEPTH_99)), "pause", "implementation"),
    "implementation_cost": (K.KillEvidence(implementation=(K.cost_stat([30.0], [10_000.0], table_cost_per_turnover=0.001),)),
                            "pause", "implementation"),  # 30 bp realised vs 10 bp table: > 2x
    # A7 row 2: any envelope statistic beyond its 95th percentile, or mechanism t < 0 for 12 months -> halve.
    "envelope_95": (K.KillEvidence(envelope=_env(DEPTH_95), mechanism=BENIGN_MECH), "halve", "envelope"),
    "mechanism_negative_12_months": (
        K.KillEvidence(mechanism=K.MechanismResult(t_36=-0.4, rolling_t=(-0.4,) * 12, negative_months=12, n_months=40)),
        "halve", "mechanism"),
    # A7 row 3: envelope beyond 99th on depth or duration, a CUSUM alarm, or mechanism t <= -1 -> stop.
    "envelope_99_depth": (K.KillEvidence(envelope=_env(DEPTH_99)), "stop", "envelope"),
    "envelope_99_duration": (K.KillEvidence(envelope=_env(DURATION_99)), "stop", "envelope"),
    "cusum_alarm": (K.KillEvidence(cusum=_cusum(True), envelope=_env(DEPTH_95)), "stop", "cusum"),
    "mechanism_t_below_minus_one": (
        K.KillEvidence(mechanism=K.MechanismResult(t_36=-1.0, rolling_t=(-1.0,), negative_months=3, n_months=36)),
        "stop", "mechanism"),
    # Construction sanity check (A7's second table): breach = review.
    "construction_breach": (K.KillEvidence(construction_breach=True, mechanism=BENIGN_MECH), "review", "mechanism"),
    # Nothing fired.
    "normal_drawdown": (K.KillEvidence(implementation=(_te(False),), envelope=_env(QUIET_ENV), cusum=_cusum(False),
                                       mechanism=BENIGN_MECH), "none", None),
}


@pytest.mark.parametrize("case", list(CASES))
def test_kill_tiers(case):
    evidence, action, tier = CASES[case]
    decision = K.classify(evidence)
    assert decision.action in KILL_ACTIONS and (decision.tier is None or decision.tier in KILL_TIERS)
    assert (decision.action, decision.tier) == (action, tier)
    if case == "implementation_te":
        # The envelope's stop is reported but not acted on while the plumbing is suspect.
        assert not decision.edge_evidence_counted
        assert ("envelope", "stop") in {(f[0], f[1]) for f in decision.findings}


def test_envelope_statistics():
    env = _env(DEPTH_95)
    assert env.max_dd.observed == pytest.approx(0.195) and env.max_dd.p95 == pytest.approx(0.19)
    assert env.max_dd.beyond_95 and not env.max_dd.beyond_99 and not env.beyond_99_depth_or_duration
    assert env.cum_return.p95 == pytest.approx(-0.45) and not env.cum_return.beyond_95
    low = _env([-0.01] * 50)  # DD ≈ 39.5% > p99 0.198 (depth stop); cum ≈ -39.5% is inside p5 -45%
    assert low.beyond_99_depth_or_duration and not low.cum_return.beyond_95
    worse = _env([-0.02] * 40)  # cum ≈ -55%: beyond the 1% quantile on the return side
    assert worse.cum_return.beyond_99 and worse.cum_return.percentile == 1.0

    # From backtest returns: seeded, horizon = the observed length.
    backtest = np.random.default_rng(4).normal(0.0004, 0.01, 2000)
    a = K.envelope(backtest, [-0.002] * 63, n_paths=600, seed=5)
    b = K.envelope(backtest, [-0.002] * 63, n_paths=600, seed=5)
    assert a == b and a.horizon == 63 and a.n_paths == 600
    assert 0.0 <= a.max_dd.percentile <= 1.0


def test_cusum_arl():
    """Seeded simulation under H0: the calibrated threshold gives a mean run length of
    240 months within ±10% (Siegmund's approximation is a few percent off for normal
    increments; 2,000 paths put the Monte Carlo error near 2%). The reported detection
    delay under H1 is checked the same way."""
    backtest_mean, backtest_std = 0.008, 0.04  # monthly: Sharpe ≈ 0.69 annualised
    k = 0.5 * backtest_mean / (2 * backtest_std)
    h = K.calibrate_threshold(k, 240)
    assert K.siegmund_arl(-k, h) == pytest.approx(240, rel=1e-9)
    arl0 = K.simulate_arl(k, h, n_paths=2_000, seed=3)
    assert 216 <= arl0 <= 264, arl0
    result = K.cusum([0.0] * 6, backtest_mean=backtest_mean, backtest_std=backtest_std)
    assert result.threshold == pytest.approx(h) and result.reference == pytest.approx(k)
    delay = K.simulate_arl(k, h, shift=2 * k, n_paths=2_000, seed=4)  # H1: z has mean (μ0 - 0)/σ = 2k
    assert result.expected_delay == pytest.approx(delay, rel=0.10)
    assert result.expected_delay < 240


def test_cusum_path_by_hand():
    # Backtest mean 2%, σ 4%: μ0 = 1%, k = 0.01 / (2 · 0.04) = 0.125.
    # x = 1%, -3%, 5% -> z = (0.01 - x)/0.04 = 0, 1, -1
    # S = max(0, 0 - .125) = 0; max(0, 0 + 1 - .125) = .875; max(0, .875 - 1 - .125) = 0
    out = K.cusum([0.01, -0.03, 0.05], backtest_mean=0.02, backtest_std=0.04)
    assert np.allclose(out.statistic, [0.0, 0.875, 0.0]) and not out.alarm
    assert not K.cusum([0.01], backtest_mean=-0.01, backtest_std=0.04).applicable
    via = K.cusum_from_backtest([0.01], [0.01, 0.03])
    assert via.h0_mean == pytest.approx(0.01)


def test_mechanism_statistic():
    # 36 months alternating +3 / -1: mean 1, NW t > 0. Then 12 months of -2 make the trailing t
    # negative month after month.
    good = [3.0, -1.0] * 18
    res = K.mechanism(good)
    assert res.t_36 is not None and res.t_36 > 0 and res.negative_months == 0
    assert res.rolling_t[:11] == (None,) * 11 and res.rolling_t[11] is not None  # from 12 months
    bad = K.mechanism(good + [-4.0] * 30)
    assert bad.negative_months >= 12 and bad.t_36 < -1.0
    assert K.classify(K.KillEvidence(mechanism=bad)).action == "stop"
    assert K.mechanism([1.0] * 20).t_36 is None  # fewer than 36 months: no stop rule yet
    # Hand check of one window: x = 1, 2, 3, 4 with lags 1 -> t = 4.0 (see test_quant_metrics).
    assert K.mechanism([1.0, 2.0, 3.0, 4.0], window=4, min_months=4, lags=1).t_36 == pytest.approx(4.0)
    # F2: the CAPM intercept's t against the market.
    m = np.random.default_rng(6).normal(0.01, 0.04, 36)
    port = 0.002 + 0.6 * m + np.random.default_rng(7).normal(0, 0.002, 36)
    assert K.mechanism(port, market=m).t_36 > 2.0
    # The per-template statistics.
    assert K.on_minus_off([True, True, False], [0.03, 0.01, -0.01]) == pytest.approx(0.03)
    assert K.top_k_minus_universe([True, False, False, False], [0.04, 0.0, 0.0, 0.0]) == pytest.approx(0.03)
    assert K.pooled_ic([1, 2, 3, 4], [0.1, 0.2, 0.3, 0.4]) == pytest.approx(1.0)
    assert math.isnan(K.on_minus_off([True, True], [0.01, 0.02]))
    assert set(K.MECHANISM_STATISTICS) == {
        "trend_ensemble", "sma_timing", "momentum_rotation", "multi_factor", "conservative_formula", "residual_momentum"}


def test_implementation_statistics():
    # Costs: 10 bp realised vs a 10 bp table -> no breach; band 5 bp, 2x band = 10 bp deviation.
    ok = K.cost_stat([10.0], [10_000.0], table_cost_per_turnover=0.001)
    assert ok.value == pytest.approx(0.001) and not ok.breach
    edge = K.cost_stat([20.0], [10_000.0], table_cost_per_turnover=0.001)  # deviation = 2 x band: not beyond
    assert not edge.breach
    te = K.tracking_error_stat([0.01, -0.01, 0.01, -0.01], [0.0, 0.0, 0.0, 0.0], expected_band=0.05)
    # sd of ±1% (ddof 1) = √(4·1e-4/3); annualised √252
    assert te.value == pytest.approx(math.sqrt(4e-4 / 3) * math.sqrt(252)) and te.breach  # ≈ 18% > 10%


# --- R74: the monthly monitoring job (`monitor/job.py`) -------------------------------------------------------------


OCTOBER = {"month": "2026-10"}
OCTOBER_END = dt.date(2026, 10, 31)
AFTER_OCTOBER = lambda: dt.datetime(2026, 11, 5, 15, 0, tzinfo=dt.timezone.utc)  # noqa: E731
LONG_AGO = dt.datetime(2025, 1, 2, tzinfo=dt.timezone.utc)
# Shadow daily return in the quiet scenarios: flat enough that no envelope or CUSUM rule fires.
QUIET = 0.0004
RAMP = 0.25


@pytest_asyncio.fixture
async def quant_db():
    engine = create_async_engine(
        "sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


def _session_days(start: dt.date, end: dt.date) -> list[dt.date]:
    days, day = [], start
    while day <= end:
        if sessions.is_session_day(day):
            days.append(day)
        day += dt.timedelta(days=1)
    return days


def _reference_series(weeks: int = 300, seed: int = 11) -> dict:
    """A backtest's `weekly_series`: weekly drift 0.2%, σ 2%."""
    rng = np.random.default_rng(seed)
    nav = 100.0 * np.cumprod(1.0 + rng.normal(0.002, 0.02, weeks))
    start = dt.date(2019, 1, 4)
    return {"dates": [(start + dt.timedelta(weeks=i)).isoformat() for i in range(weeks)], "nav": [float(v) for v in nav]}


async def _deployment(factory, *, status="paper", mode="paper", name="d1", state=None, paper_returns=None,
                      shadow_returns=None, ramp_started=dt.date(2026, 8, 31), capital=Decimal("10000")):
    """A running deployment, its version 1, a succeeded backtest on its hash, limits and NAV rows from
    September to October 2026. Returns (deployment id, version id)."""
    deployment_id, version_id, digest = uuid.uuid4(), uuid.uuid4(), "a" * 64
    days = _session_days(dt.date(2026, 9, 1), dt.date(2026, 10, 30))
    shadow = shadow_returns if shadow_returns is not None else [QUIET] * len(days)
    paper = paper_returns if paper_returns is not None else [RAMP * r for r in shadow]
    if mode == "shadow":
        paper = shadow  # a shadow deployment's NAV row is its shadow book (Q4)
    if state is None:
        state = {"stop": {"immediate": False}, "risk": {"frozen": []}, "shadow": {"started_on": "2026-08-31"}}
        if mode == "paper":
            state["ramp"] = policy.ramp_initial(ramp_started)
    async with factory() as session:
        snapshot = QuantDataSnapshot(kind="daily", session_date=dt.date(2026, 8, 28), status="passed", checksum="0" * 64)
        session.add(snapshot)
        session.add(QuantDeployment(
            id=deployment_id, template="sma_timing", name=name, status=status, mode=mode, universe_kind="custom",
            schedule="monthly", active_version=1, state=state,
            activated_at=dt.datetime(2026, 8, 31, 20, tzinfo=dt.timezone.utc) if mode == "paper" else None,
            paused_at=dt.datetime(2026, 10, 1, tzinfo=dt.timezone.utc) if status == "paused" else None,
            paused_by="owner" if status == "paused" else None))
        await session.flush()
        session.add(QuantDeploymentVersion(
            id=version_id, deployment_id=deployment_id, version=1, params={}, tickers=["AAA"], universe="list",
            config_hash=digest, created_at=LONG_AGO))
        await session.flush()
        session.add(QuantBacktestRun(deployment_version_id=version_id, snapshot_id=snapshot.id, config_hash=digest,
                                     status="succeeded", weekly_series=_reference_series(), finished_at=LONG_AGO))
        # A sensitivity variant on another hash, newer: never the reference.
        session.add(QuantBacktestRun(deployment_version_id=version_id, snapshot_id=snapshot.id, config_hash="b" * 64,
                                     status="succeeded", weekly_series={"dates": [], "nav": []},
                                     finished_at=dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)))
        session.add(QuantDeploymentLimits(deployment_id=deployment_id, allocated_capital=capital,
                                          max_order_notional=Decimal("1000"), max_daily_notional=Decimal("2000"),
                                          max_position_notional=Decimal("5000")))
        nav = 10_000.0
        for day, mine, theirs in zip(days, paper, shadow, strict=True):
            nav *= 1.0 + mine
            detail = {"shadow_return": theirs, "shadow_nav": None} if mode == "paper" else None
            session.add(QuantDeploymentNavDaily(deployment_id=deployment_id, session_date=day, nav=Decimal(f"{nav:.2f}"),
                                                cash=Decimal("0"), gross_exposure=Decimal("0"), daily_return=mine,
                                                detail=detail))
        await session.commit()
    return deployment_id, version_id


async def _run(factory, payload=OCTOBER, clock=AFTER_OCTOBER):
    return await M.run_monitoring_job(payload, session_factory=factory, code_version="test", job_id=None, clock=clock)


def _capture(factory_engine):
    statements = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith(("UPDATE", "INSERT")):
            statements.append(statement)

    event.listen(factory_engine, "before_cursor_execute", capture)
    return statements, lambda: event.remove(factory_engine, "before_cursor_execute", capture)


def _target(statement: str) -> str:
    words = statement.split()
    name = words[2] if words[0].upper() == "INSERT" else words[1]
    return name.strip('"').split(".")[-1]


def _insert_columns(statement: str) -> set[str]:
    return {c.strip().strip('"') for c in statement.split("(", 1)[1].split(")", 1)[0].split(",")}


def _set_columns(statement: str) -> set[str]:
    body = statement.split(" SET ", 1)[1].split(" WHERE ", 1)[0]
    return {part.split("=", 1)[0].strip().strip('"') for part in body.split(",")}


def _assert_within_grants(statements):
    """Every write fits the `quant_worker` grants: kill_stats append, risk_events' column-limited INSERT,
    deployments' column-limited UPDATE, alerts' own columns."""
    assert statements
    for statement in statements:
        table = _target(statement)
        if statement.lstrip().upper().startswith("UPDATE"):
            allowed = {"deployments": qg.DEPLOYMENT_UPDATE_COLUMNS, "alerts": qg.ALERT_UPDATE_COLUMNS}
            assert table in allowed and _set_columns(statement) <= set(allowed[table]), statement
        else:
            privileges = qg.QUANT_GRANTS[table]
            assert "INSERT" in privileges, statement
            if privileges["INSERT"] is not qg.ALL_COLUMNS:
                assert _insert_columns(statement) <= set(privileges["INSERT"]), statement
            assert table in {"kill_stats", "risk_events", "alerts"}, statement


async def _stats(factory, version_id):
    async with factory() as session:
        rows = (await session.scalars(select(QuantKillStat).where(QuantKillStat.deployment_version_id == version_id))).all()
    return {row.statistic: row for row in rows}


def _with_decision(action, tier):
    real = M.evaluate

    def fake(inp):
        out = real(inp)
        return dataclasses.replace(out, decision=K.KillDecision(action, tier, ((tier, action, "test"),)))

    return fake


@pytest.mark.asyncio
async def test_monitoring_actions(quant_db, monkeypatch):
    """R74: kill_stats written monthly, one row per statistic; pause, halve, stop and review each act within
    the worker's grants; a second run of the month changes nothing."""
    # A quiet paper deployment: rows written, nothing to act on.
    quiet, quiet_version = await _deployment(quant_db, name="quiet")
    # A paper deployment whose paper returns wander from its shadow: TE ≈ 16% > 2 × 2% -> pause.
    noise = list(np.random.default_rng(3).normal(0.0, 0.01, len(_session_days(dt.date(2026, 9, 1),
                                                                              dt.date(2026, 10, 30)))))
    drifting, drifting_version = await _deployment(quant_db, name="drifting",
                                                   paper_returns=[RAMP * QUIET + n for n in noise])
    # A shadow deployment in a crash: -1% a day for two months -> envelope beyond its 99th pct -> stop.
    crashing, crashing_version = await _deployment(quant_db, name="crashing", status="shadow", mode="shadow",
                                                   shadow_returns=[-0.01] * len(_session_days(dt.date(2026, 9, 1), dt.date(2026, 10, 30))))
    async with quant_db() as session:
        engine = session.get_bind()
    statements, stop_capture = _capture(engine)
    try:
        out = await _run(quant_db)
    finally:
        stop_capture()
    _assert_within_grants(statements)
    by_id = {item["deployment_id"]: item for item in out["deployments"]}
    assert (out["month"], out["as_of"], out["skipped"]) == ("2026-10", "2026-10-31", 0)

    stats = await _stats(quant_db, quiet_version)
    assert set(stats) == {"tracking_error", "envelope_max_dd", "envelope_longest_underwater", "envelope_cum_return",
                          "cusum", "mechanism_t"}  # cost omitted: the NAV rows carry no cost figures
    assert {row.as_of for row in stats.values()} == {OCTOBER_END}
    assert all(row.action == "none" for row in stats.values())
    assert stats["tracking_error"].value == pytest.approx(0.0, abs=1e-12)  # paper = ramp x shadow
    assert stats["tracking_error"].band["band"] == M.TRACKING_ERROR_BAND
    assert stats["mechanism_t"].value is None and stats["mechanism_t"].detail["computed"] is False
    assert stats["mechanism_t"].detail["why"]
    assert stats["envelope_max_dd"].detail["frequency"].startswith("weekly")
    assert stats["cusum"].detail["frequency"].startswith("monthly") and stats["cusum"].detail["months"] == 2
    assert stats["cusum"].band["arl0_months"] == K.ARL0_MONTHS
    assert by_id[str(quiet)]["action"] == "none" and not by_id[str(quiet)]["paused"]
    assert any("cost_per_turnover omitted" in note for note in by_id[str(quiet)]["notes"])

    drift_stats = await _stats(quant_db, drifting_version)
    assert drift_stats["tracking_error"].action == "pause" and drift_stats["tracking_error"].value > 0.04
    assert drift_stats["tracking_error"].tier == "implementation"
    assert drift_stats["mechanism_t"].detail["decision"] == "pause"
    assert drift_stats["mechanism_t"].detail["edge_evidence_counted"] is False

    crash_stats = await _stats(quant_db, crashing_version)
    assert "tracking_error" not in crash_stats  # a shadow deployment has no paper book to track
    assert crash_stats["envelope_max_dd"].action == "stop" and crash_stats["envelope_max_dd"].value > 0.3

    async with quant_db() as session:
        rows = {d.name: d for d in (await session.scalars(select(QuantDeployment))).all()}
        alerts = {a.incident_key: a for a in (await session.scalars(select(QuantAlert))).all()}
    assert (rows["quiet"].status, rows["quiet"].paused_by) == ("paper", None)
    assert (rows["drifting"].status, rows["drifting"].paused_by, rows["drifting"].pause_reason) == (
        "paused", "worker", "kill_criteria_implementation")
    assert (rows["crashing"].status, rows["crashing"].paused_by, rows["crashing"].pause_reason) == (
        "paused", "worker", "kill_criteria_stop")
    assert rows["crashing"].paused_at is not None
    stop_alert = alerts[f"worker:kill_stop:{crashing}"]
    assert (stop_alert.severity, stop_alert.source, stop_alert.kind) == ("P1", "worker", "kill_stop")
    assert "stop the version" in stop_alert.title
    assert alerts[f"worker:kill_pause:{drifting}"].severity == "P2"
    assert f"worker:kill_pause:{quiet}" not in alerts
    # A paused deployment's ramp is held; the quiet one's advanced (see test_ramp_advances_in_band).
    assert rows["drifting"].state["ramp"]["fraction"] == RAMP
    assert rows["quiet"].state["ramp"]["fraction"] == RAMP + policy.RAMP_STEP

    # Idempotent per month: nothing new, nothing re-paused, no second alert occurrence.
    again = await _run(quant_db)
    assert again["deployments"] == [] and again["skipped"] == 3
    assert len(await _stats(quant_db, quiet_version)) == len(stats)
    async with quant_db() as session:
        assert (await session.scalar(select(QuantAlert.occurrences).where(
            QuantAlert.incident_key == f"worker:kill_stop:{crashing}"))) == 1
        assert (await session.get(QuantDeployment, quiet)).state["ramp"]["fraction"] == RAMP + policy.RAMP_STEP


@pytest.mark.asyncio
async def test_monitoring_halve_and_review_and_a_stop_on_a_paused_deployment(quant_db, monkeypatch):
    """halve -> a risk_events proposal the owner applies (nothing paused, no capital moved); review -> P2;
    stop on a deployment already paused leaves its pause columns alone and still raises the P1."""
    halving, _ = await _deployment(quant_db, name="halving", capital=Decimal("10000"))
    async with quant_db() as session:
        session.add(QuantCapitalMovement(deployment_id=halving, kind="allocation", amount=Decimal("1000"),
                                         effective_date=dt.date(2026, 10, 15)))
        session.add(QuantCapitalMovement(deployment_id=halving, kind="allocation", amount=Decimal("500"),
                                         effective_date=dt.date(2026, 12, 1)))  # after the month: not counted
        await session.commit()
    monkeypatch.setattr(M, "evaluate", _with_decision("halve", "envelope"))
    async with quant_db() as session:
        engine = session.get_bind()
    statements, stop_capture = _capture(engine)
    try:
        out = await _run(quant_db)
    finally:
        stop_capture()
    _assert_within_grants(statements)
    assert [s for s in statements if _target(s) == "capital_movements"] == []
    async with quant_db() as session:
        event_row = (await session.scalars(select(QuantRiskEvent))).one()
        halved = await session.get(QuantDeployment, halving)
        assert (await session.scalars(select(QuantAlert))).all() == []
    assert (event_row.scope, event_row.kind, event_row.deployment_id) == ("allocation", "kill_halve", halving)
    assert event_row.decision is None and event_row.decided_at is None  # the owner's
    assert event_row.detail["current_capital"] == "11000.00" and event_row.detail["suggested_capital"] == "5500.00"
    assert event_row.session_date == dt.date(2026, 10, 30)
    assert out["deployments"][0]["proposal"] == str(event_row.id)
    assert halved.status == "paper"

    reviewed, _ = await _deployment(quant_db, name="reviewed", status="shadow", mode="shadow")
    monkeypatch.setattr(M, "evaluate", _with_decision("review", "mechanism"))
    await _run(quant_db)
    paused, _ = await _deployment(quant_db, name="owner-paused", status="paused", mode="shadow")
    monkeypatch.setattr(M, "evaluate", _with_decision("stop", "cusum"))
    await _run(quant_db)
    async with quant_db() as session:
        alerts = {a.incident_key: a for a in (await session.scalars(select(QuantAlert))).all()}
        still = await session.get(QuantDeployment, paused)
        shadowed = await session.get(QuantDeployment, reviewed)
    assert alerts[f"worker:kill_review:{reviewed}"].severity == "P2"
    assert shadowed.status == "shadow"
    assert alerts[f"worker:kill_stop:{paused}"].severity == "P1"
    assert (still.status, still.paused_by, still.pause_reason) == ("paused", "owner", None)


@pytest.mark.asyncio
async def test_ramp_advances_in_band(quant_db):
    """A5/A9: +0.25 after a completed month in band, merged into `state` with every other key kept;
    held out of band (TE between 1x and 2x its band: no pause) and after a partial month."""
    days = _session_days(dt.date(2026, 9, 1), dt.date(2026, 10, 30))
    october = [d for d in days if d.month == 10]
    noise = np.random.default_rng(9).normal(0.0, 1.0, len(october))
    noise = noise / noise.std(ddof=1) * (0.03 / math.sqrt(252))  # TE exactly 3%: out of band, under 2x
    paper = [RAMP * QUIET + (noise[october.index(d)] if d in october else 0.0) for d in days]
    in_band, _ = await _deployment(quant_db, name="in-band")
    out_of_band, _ = await _deployment(quant_db, name="out-of-band", paper_returns=paper)
    partial, _ = await _deployment(quant_db, name="partial", ramp_started=dt.date(2026, 10, 14))
    before = {"stop": {"immediate": False}, "risk": {"frozen": []}, "shadow": {"started_on": "2026-08-31"}}
    out = await _run(quant_db)
    async with quant_db() as session:
        rows = {d.name: d for d in (await session.scalars(select(QuantDeployment))).all()}
    assert rows["in-band"].state == {**before, "ramp": {"fraction": 0.5, "started_on": "2026-08-31",
                                                         "last_step_on": "2026-10-31"}}
    assert rows["out-of-band"].status == "paper"  # 3% is beyond the band, not beyond 2x: no pause
    assert rows["out-of-band"].state["ramp"]["fraction"] == RAMP
    assert rows["partial"].state["ramp"]["fraction"] == RAMP and rows["partial"].state["stop"] == before["stop"]
    notes = {item["deployment_id"]: item["ramp_note"] for item in out["deployments"]}
    assert notes[str(in_band)] == "advanced"
    assert notes[str(out_of_band)].startswith("held: tracking out of band")
    assert "after the month's first session" in notes[str(partial)]
    # Never twice in a month, whatever the job does.
    assert policy.ramp_advance(rows["in-band"].state["ramp"], OCTOBER_END, True)["fraction"] == 0.5


@pytest.mark.asyncio
async def test_ramp_advance_builds_on_the_locked_value(quant_db, monkeypatch):
    """A9/A11 (security review 2026-12-01): the advance is computed from `state.ramp` as read under
    the row lock, not from the value `_load` saw. Another writer changes the row between the load
    and the write path; the advance builds on that, and its other keys are kept."""
    dep, _ = await _deployment(quant_db, name="raced")
    moved = {"fraction": 0.5, "started_on": "2026-08-31", "last_step_on": "2026-09-30"}
    original = M._apply

    async def racing_apply(session, loaded, *args, **kwargs):
        assert loaded.ramp["fraction"] == RAMP  # what the load saw
        async with quant_db() as other:
            row = await other.get(QuantDeployment, dep)
            row.state = {**row.state, "ramp": moved, "stop": {"immediate": True}, "risk": {"frozen": [7]}}
            await other.commit()
        return await original(session, loaded, *args, **kwargs)

    monkeypatch.setattr(M, "_apply", racing_apply)
    out = await _run(quant_db)
    async with quant_db() as session:
        state = (await session.get(QuantDeployment, dep)).state
    assert state["ramp"] == {"fraction": 0.75, "started_on": "2026-08-31", "last_step_on": "2026-10-31"}
    assert state["stop"] == {"immediate": True} and state["risk"] == {"frozen": [7]}
    assert state["shadow"] == {"started_on": "2026-08-31"}
    (item,) = out["deployments"]
    assert item["ramp_note"] == "advanced" and item["ramp"]["fraction"] == 0.75


@pytest.mark.asyncio
@pytest.mark.parametrize("payload", [None, {}, {"month": "2026-13"}, {"month": "2026-1"}, {"month": 202610}])
async def test_monitoring_refuses_a_bad_month(quant_db, payload):
    with pytest.raises(worker_jobs.JobRejected):
        await _run(quant_db, payload=payload)


@pytest.mark.asyncio
async def test_monitoring_refuses_a_month_still_running(quant_db):
    with pytest.raises(worker_jobs.JobRejected):
        await _run(quant_db, payload={"month": "2026-11"},
                   clock=lambda: dt.datetime(2026, 11, 20, 15, tzinfo=dt.timezone.utc))


def test_weekly_and_monthly_compounding():
    days = [dt.date(2026, 10, 1), dt.date(2026, 10, 2), dt.date(2026, 10, 5), dt.date(2026, 11, 2)]
    weekly = M.weekly_returns(days, [0.1, 0.1, -0.5, 0.0])  # Thu+Fri, Mon, the next month's Monday
    assert weekly == pytest.approx([0.21, -0.5, 0.0])
    assert M.monthly_returns(days, [0.1, 0.1, -0.5, 0.0]) == pytest.approx([1.1 * 1.1 * 0.5 - 1.0, 0.0])
    ref_days, ref = M.reference_weekly(["2026-01-02", "2026-01-09", "2026-01-16"], [100.0, 110.0, 99.0])
    assert ref_days == [dt.date(2026, 1, 9), dt.date(2026, 1, 16)] and ref == pytest.approx([0.1, -0.1])
    assert M.first_session_of_month(dt.date(2027, 1, 20)) == dt.date(2027, 1, 4)  # 1 Jan holiday, then a weekend
