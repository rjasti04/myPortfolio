"""The monthly monitoring job: A7's kill criteria written and acted on (PR 4 contract Q11; R74).

Payload `{"month": "YYYY-MM"}`, queued by the scheduler once the month's last
session's `post_close` cycle has succeeded (`scheduler.py`). For each running
deployment (`shadow`, `paper` or `paused`) with an `active_version`:

1. **Observed returns**: `deployment_nav_daily.daily_return` from the version's
   start - the latest of the version's creation, the paper activation (paper
   mode) and the shadow book's `started_on` (shadow mode, Q4) - to the month's
   last day. For a shadow deployment that row is its shadow book; for a paper
   one, its sub-ledger.
2. **Reference**: the version's latest succeeded `backtest_runs` row on its
   exact `config_hash`. Only its `weekly_series` is stored, so the envelope
   compares at **weekly** frequency: the backtest's weekly returns
   from `weekly_series.nav`, the observed daily returns compounded into the same
   Monday-based weeks (`protocol.weekly_series`). The envelope's mean block is
   A7's 20 sessions as 4 weeks; its "time under water" is in weeks. The CUSUM is
   monthly (A7), its reference months the backtest's weeks compounded by the month of their last
   session, and the observed months whole from the start (a partial first
   month is left out). Every row's `detail.frequency` says which.
3. **Statistics** (`monitor/kill.py`, reused): the bootstrap envelope (three
   rows), the CUSUM, and for a paper deployment the implementation tier -
   tracking error against `detail.shadow_return` over the month's sessions
   (the shadow scaled by the ramp fraction the paper book ran at, since the
   paper book trades `exposure x state.ramp.fraction`, Q13 CB12), and the
   cost per unit turnover when the month's NAV rows carry `costs`,
   `traded_notional` and `model_costs` in `detail` (else omitted). The
   mechanism statistic needs the monthly signal cross-section, which nothing
   stores yet: its row says `{"computed": false, "why": ...}`.
4. **One `kill_stats` row per statistic** (`as_of` = the month's last day),
   then `kill.classify` and its action:

| Action | What the worker does (within the `quant_worker` grants) |
| :--- | :--- |
| `pause` | pauses the deployment (`paused_by = 'worker'`, `pause_reason = 'kill_criteria_implementation'`) and raises P2 `worker:kill_pause:<id>` |
| `halve` | a `risk_events` proposal (`scope = 'allocation'`, `kind = 'kill_halve'`) with the suggested capital; the owner applies it (R61) |
| `stop` | pauses it with `pause_reason = 'kill_criteria_stop'` and raises P1 `worker:kill_stop:<id>` asking the owner to stop the version (R2: the worker cannot set `stopped`) |
| `review` | P2 `worker:kill_review:<id>` |

   A deployment already paused stays as it is (the guard trigger lets the
   worker change the pause columns only in the statement that pauses).
5. **Ramp** (A5, A9): for a deployment in `paper`, `state.ramp` becomes
   `policy.ramp_advance(state.ramp, month_end, tracking_in_band)`, `state.ramp`
   being the value read under the deployment's row lock - in band
   meaning the month's tracking error is at or under its expected band -
   merged into `state` (every other key kept, `stop` never touched), unless
   this month's decision paused it or the ramp started after the month's
   first session (not a completed month).

Idempotent per month: a version that already has `kill_stats` for the
`as_of` is skipped. Each deployment's rows, actions and alert commit in one
transaction (`db.raise_alert` commits it), so a crash leaves a month either
done or not started for each deployment. The statistics run in
`asyncio.to_thread`.
"""

from __future__ import annotations

import asyncio
import logging
import math
import re
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any, Callable, Mapping, Optional, Sequence

import numpy as np
from sqlalchemy import func, insert, select, update
from sqlalchemy.exc import IntegrityError

from server.models.quant import (
    QuantBacktestRun,
    QuantCapitalMovement,
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentNavDaily,
    QuantDeploymentVersion,
    QuantKillStat,
    QuantRiskEvent,
)
from server.models.quant._base import WORKER_PAUSABLE_STATUSES, WORKER_PAUSE_STATUS
from server.quant_worker import db, jobs, scheduler
from server.quant_worker.alloc import policy
from server.quant_worker.data import calendar as sessions
from server.quant_worker.engine import metrics
from server.quant_worker.engine.validation import bootstrap
from server.quant_worker.monitor import kill

logger = logging.getLogger("quant_worker")

MONTH = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")
RUNNING_STATUSES = scheduler.RUNNING_STATUSES
# The paper-vs-shadow tracking error expected band, annualised; A7 pauses beyond 2x. Not set by
# the intent: 2% leaves room for limit fills near the close and whole-share rounding.
TRACKING_ERROR_BAND = 0.02
ENVELOPE_PATHS = bootstrap.DEFAULT_PATHS
SESSIONS_PER_WEEK = 5
ENVELOPE_MEAN_BLOCK_WEEKS = bootstrap.DEFAULT_MEAN_BLOCK / SESSIONS_PER_WEEK
ENVELOPE_SEED = 0

PAUSE_REASON = {kill.ACTION_PAUSE: "kill_criteria_implementation", kill.ACTION_STOP: "kill_criteria_stop"}
HALVE_KIND = "kill_halve"
HALVE_ACTION = "propose_halve"
ALERTS = {
    kill.ACTION_PAUSE: ("P2", "kill_pause", "Quant paused {name}: an implementation statistic is beyond 2x its band"),
    kill.ACTION_STOP: ("P1", "kill_stop", "Quant: the edge of {name} v{version} is presumed dead; stop the version"),
    kill.ACTION_REVIEW: ("P2", "kill_review", "Quant: {name} v{version} needs a review (A7)"),
}

STAT_TRACKING = "tracking_error"
STAT_COST = "cost_per_turnover"
STAT_MECHANISM = "mechanism_t"
STAT_CUSUM = "cusum"
ENVELOPE_STATS = {"max_dd": "envelope_max_dd", "longest_underwater": "envelope_longest_underwater",
                  "cum_return": "envelope_cum_return"}
MECHANISM_NOT_COMPUTED = ("no monthly signal panel is stored yet: the cycle keeps target weights, not the "
                          "cross-section of signals and next-month returns the statistic needs")
WEEKLY = "weekly: the backtest stores only weekly_series, so the observed daily returns are compounded into weeks"
MONTHLY = "monthly: observed months compounded from daily returns, backtest months from its weekly series"


# --- pure: the statistics ------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class NavRow:
    session_date: date
    daily_return: Optional[float]
    detail: Mapping[str, Any]


@dataclass(frozen=True)
class MonitorInput:
    template: str
    paper: bool  # mode = paper: the rows are the paper sub-ledger, with the shadow in detail
    since: date
    month_start: date
    as_of: date
    rows: Sequence[NavRow]
    reference_dates: Sequence[str] = ()
    reference_nav: Sequence[float] = ()
    ramp_fraction: float = 1.0
    envelope_paths: int = ENVELOPE_PATHS


@dataclass(frozen=True)
class StatRow:
    tier: str
    statistic: str
    value: Optional[float]
    band: Optional[dict]
    action: str
    detail: dict


@dataclass(frozen=True)
class Evaluation:
    rows: tuple[StatRow, ...]
    decision: kill.KillDecision
    tracking: Optional[kill.ImplementationStat] = None
    notes: tuple[str, ...] = field(default_factory=tuple)


def _finite(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _compound(groups: dict[Any, list[float]]) -> tuple[list[Any], np.ndarray]:
    keys = sorted(groups)
    return keys, np.array([float(np.prod(1.0 + np.asarray(groups[k])) - 1.0) for k in keys])


def weekly_returns(days: Sequence[date], returns: Sequence[float]) -> np.ndarray:
    """Daily returns compounded into Monday-based weeks, as `protocol.weekly_series` samples them."""
    groups: dict[date, list[float]] = {}
    for day, value in zip(days, returns, strict=True):
        groups.setdefault(date.fromordinal(day.toordinal() - day.weekday()), []).append(value)
    return _compound(groups)[1]


def monthly_returns(days: Sequence[date], returns: Sequence[float]) -> np.ndarray:
    groups: dict[tuple[int, int], list[float]] = {}
    for day, value in zip(days, returns, strict=True):
        groups.setdefault((day.year, day.month), []).append(value)
    return _compound(groups)[1]


def reference_weekly(dates: Sequence[str], nav: Sequence[Any]) -> tuple[list[date], np.ndarray]:
    """The backtest's weekly returns from `weekly_series` (dates and NAV at each week's last session)."""
    pairs = [(date.fromisoformat(str(d)), _finite(v)) for d, v in zip(dates, nav, strict=False)]
    pairs = [(d, v) for d, v in pairs if v is not None and v > 0]
    if len(pairs) < 2:
        return [], np.array([])
    values = np.array([v for _, v in pairs])
    return [d for d, _ in pairs[1:]], values[1:] / values[:-1] - 1.0


def first_session_of_month(day: date) -> date:
    first = day.replace(day=1)
    while not sessions.is_session_day(first):
        first = date.fromordinal(first.toordinal() + 1)
    return first


def _tracking(inp: MonitorInput) -> Optional[kill.ImplementationStat]:
    paper, shadow = [], []
    for row in inp.rows:
        if row.session_date < inp.month_start:
            continue
        mine, theirs = _finite(row.daily_return), _finite(row.detail.get("shadow_return"))
        if mine is None or theirs is None:
            continue
        scale = _finite(row.detail.get("ramp_fraction"))
        paper.append(mine)
        shadow.append(theirs * (inp.ramp_fraction if scale is None else scale))
    if len(paper) < 2:
        return None
    return kill.tracking_error_stat(paper, shadow, expected_band=TRACKING_ERROR_BAND)


def _cost(inp: MonitorInput) -> Optional[kill.ImplementationStat]:
    costs, traded, model = [], [], []
    for row in inp.rows:
        if row.session_date < inp.month_start:
            continue
        values = [_finite(row.detail.get(key)) for key in ("costs", "traded_notional", "model_costs")]
        if None in values:
            continue
        costs.append(values[0])
        traded.append(values[1])
        model.append(values[2])
    if not traded or sum(traded) <= 0 or sum(model) <= 0:
        return None
    return kill.cost_stat(costs, traded, table_cost_per_turnover=sum(model) / sum(traded))


def _implementation_row(stat: kill.ImplementationStat, detail: dict) -> StatRow:
    band = {"expected": stat.expected, "band": stat.band, "breach_beyond": kill.BAND_MULTIPLE * stat.band}
    action = kill.ACTION_PAUSE if stat.breach else kill.ACTION_NONE
    return StatRow(kill.TIER_IMPLEMENTATION, stat.name, stat.value, band, action, {**detail, "deviation": stat.deviation})


def _envelope_action(stat: kill.EnvelopeStat) -> str:
    if stat.name in ("max_dd", "longest_underwater") and stat.beyond_99:
        return kill.ACTION_STOP
    return kill.ACTION_HALVE if stat.beyond_95 else kill.ACTION_NONE


def evaluate(inp: MonitorInput) -> Evaluation:
    """Every statistic for one version and month, and A7's decision. Pure; run in a thread."""
    rows: list[StatRow] = []
    notes: list[str] = []
    observed = [(r.session_date, r.daily_return) for r in inp.rows if _finite(r.daily_return) is not None]
    days = [d for d, _ in observed]
    daily = [float(v) for _, v in observed]
    ref_days, ref_weekly = reference_weekly(inp.reference_dates, inp.reference_nav)
    window = {"since": inp.since.isoformat(), "as_of": inp.as_of.isoformat(), "sessions": len(daily)}

    implementation: list[kill.ImplementationStat] = []
    tracking = None
    if inp.paper:
        tracking = _tracking(inp)
        detail = {"window": "month", "frequency": "daily", "ramp_fraction": inp.ramp_fraction,
                  "month_start": inp.month_start.isoformat()}
        if tracking is None:
            rows.append(StatRow(kill.TIER_IMPLEMENTATION, STAT_TRACKING, None, None, kill.ACTION_NONE,
                                {**detail, "computed": False,
                                 "why": "fewer than two sessions with both a paper and a shadow return"}))
        else:
            implementation.append(tracking)
            rows.append(_implementation_row(tracking, detail))
        cost = _cost(inp)
        if cost is None:
            notes.append("cost_per_turnover omitted: no NAV row carries costs, traded_notional and model_costs")
        else:
            implementation.append(cost)
            rows.append(_implementation_row(cost, {"window": "month", "frequency": "monthly"}))

    envelope = None
    if ref_weekly.size >= 2 and daily:
        observed_weekly = weekly_returns(days, daily)
        envelope = kill.envelope(ref_weekly, observed_weekly, n_paths=inp.envelope_paths,
                                 mean_block=ENVELOPE_MEAN_BLOCK_WEEKS, seed=ENVELOPE_SEED)
        for stat in envelope.stats:
            band = {"adverse_95": stat.p95, "adverse_99": stat.p99, "percentile": stat.percentile,
                    "side": "lower" if stat.name == "cum_return" else "upper"}
            rows.append(StatRow(kill.TIER_ENVELOPE, ENVELOPE_STATS[stat.name], stat.observed, band,
                                _envelope_action(stat),
                                {**window, "frequency": WEEKLY, "horizon_weeks": envelope.horizon,
                                 "n_paths": envelope.n_paths, "mean_block_weeks": ENVELOPE_MEAN_BLOCK_WEEKS,
                                 "units": "weeks" if stat.name == "longest_underwater" else "fraction"}))
    else:
        why = "no observed returns yet" if not daily else "the reference backtest has fewer than three weekly points"
        for name in ENVELOPE_STATS.values():
            rows.append(StatRow(kill.TIER_ENVELOPE, name, None, None, kill.ACTION_NONE,
                                {**window, "frequency": WEEKLY, "computed": False, "why": why}))

    cusum = None
    first_whole = first_session_of_month(days[0]) if days else None
    whole = [(d, v) for d, v in zip(days, daily, strict=True) if first_whole is not None and (
        (d.year, d.month) != (first_whole.year, first_whole.month) or days[0] <= first_whole)]
    ref_monthly = monthly_returns(ref_days, list(ref_weekly)) if ref_weekly.size else np.array([])
    if whole and ref_monthly.size >= 2:
        observed_monthly = monthly_returns([d for d, _ in whole], [v for _, v in whole])
        cusum = kill.cusum_from_backtest(observed_monthly, ref_monthly)
        band = {"threshold": cusum.threshold, "reference": cusum.reference, "arl0_months": cusum.arl0,
                "expected_delay_months": cusum.expected_delay, "h0_mean": cusum.h0_mean, "h1_mean": cusum.h1_mean,
                "sigma": cusum.sigma}
        value = cusum.statistic[-1] if cusum.statistic else None
        rows.append(StatRow(kill.TIER_CUSUM, STAT_CUSUM, value, band,
                            kill.ACTION_STOP if cusum.alarm else kill.ACTION_NONE,
                            {**window, "frequency": MONTHLY, "months": int(observed_monthly.size),
                             "applicable": cusum.applicable, "alarm_month": cusum.alarm_month, "note": cusum.note}))
        if not cusum.applicable:
            cusum = None
    else:
        why = "no whole month observed yet" if not whole else "the reference backtest spans fewer than two months"
        rows.append(StatRow(kill.TIER_CUSUM, STAT_CUSUM, None, None, kill.ACTION_NONE,
                            {**window, "frequency": MONTHLY, "computed": False, "why": why}))

    statistic = kill.MECHANISM_STATISTICS.get(inp.template, ("", ""))[0]
    rows.append(StatRow(kill.TIER_MECHANISM, STAT_MECHANISM, None, None, kill.ACTION_NONE,
                        {"computed": False, "why": MECHANISM_NOT_COMPUTED, "statistic": statistic}))

    decision = kill.classify(kill.KillEvidence(implementation=tuple(implementation), envelope=envelope, cusum=cusum))
    return Evaluation(tuple(rows), decision, tracking, tuple(notes))


# --- the job -------------------------------------------------------------------------------------------------------


def parse_month(payload: Any) -> tuple[date, date]:
    """(first day, last day) of the payload's month, or JobRejected."""
    month = payload.get("month") if isinstance(payload, Mapping) else None
    found = MONTH.match(month) if isinstance(month, str) else None
    if found is None:
        raise jobs.JobRejected("a monitoring job needs a month as YYYY-MM")
    year, number = int(found.group(1)), int(found.group(2))
    first = date(year, number, 1)
    last = date(year + number // 12, number % 12 + 1, 1).toordinal() - 1
    return first, date.fromordinal(last)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_date(value: Any) -> Optional[date]:
    if isinstance(value, datetime):
        moment = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return moment.astimezone(sessions.MARKET_TZ).date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            return None
    return None


def _since(deployment: QuantDeployment, version: QuantDeploymentVersion) -> date:
    starts = [_as_date(version.created_at)]
    state = deployment.state if isinstance(deployment.state, Mapping) else {}
    if deployment.mode == "paper":
        starts.append(_as_date(deployment.activated_at))
    else:
        shadow = state.get("shadow")
        if isinstance(shadow, Mapping):
            starts.append(_as_date(shadow.get("started_on")))
    starts = [d for d in starts if d is not None]
    return max(starts) if starts else date.min


@dataclass
class _Loaded:
    deployment_id: uuid.UUID
    name: str
    status: str
    mode: str
    version: int
    version_id: uuid.UUID
    reference_run_id: Optional[uuid.UUID]
    inp: MonitorInput
    ramp: Optional[dict]


async def _load(session, deployment: QuantDeployment, first: date, as_of: date) -> Optional[_Loaded]:
    version = await session.scalar(select(QuantDeploymentVersion).where(
        QuantDeploymentVersion.deployment_id == deployment.id,
        QuantDeploymentVersion.version == deployment.active_version))
    if version is None:
        return None
    done = await session.scalar(select(QuantKillStat.id).where(
        QuantKillStat.deployment_version_id == version.id, QuantKillStat.as_of == as_of).limit(1))
    if done is not None:
        return None
    run = (await session.execute(
        select(QuantBacktestRun.id, QuantBacktestRun.weekly_series)
        .where(QuantBacktestRun.deployment_version_id == version.id, QuantBacktestRun.status == "succeeded",
               QuantBacktestRun.config_hash == version.config_hash)
        .order_by(QuantBacktestRun.finished_at.desc(), QuantBacktestRun.created_at.desc())
        .limit(1)
    )).first()
    series = run.weekly_series if run is not None and isinstance(run.weekly_series, Mapping) else {}
    since = _since(deployment, version)
    navs = await session.execute(
        select(QuantDeploymentNavDaily.session_date, QuantDeploymentNavDaily.daily_return,
               QuantDeploymentNavDaily.detail)
        .where(QuantDeploymentNavDaily.deployment_id == deployment.id,
               QuantDeploymentNavDaily.session_date >= since, QuantDeploymentNavDaily.session_date <= as_of)
        .order_by(QuantDeploymentNavDaily.session_date)
    )
    rows = tuple(NavRow(d, r, detail if isinstance(detail, Mapping) else {}) for d, r, detail in navs)
    state = deployment.state if isinstance(deployment.state, Mapping) else {}
    ramp = state.get("ramp") if isinstance(state.get("ramp"), Mapping) else None
    fraction = _finite(ramp.get("fraction")) if ramp else None
    inp = MonitorInput(
        template=deployment.template, paper=deployment.mode == "paper", since=since, month_start=first,
        as_of=as_of, rows=rows, reference_dates=tuple(series.get("dates") or ()),
        reference_nav=tuple(series.get("nav") or ()), ramp_fraction=fraction if fraction is not None else 1.0,
        envelope_paths=ENVELOPE_PATHS,
    )
    return _Loaded(deployment.id, deployment.name, deployment.status, deployment.mode, version.version, version.id,
                   run.id if run is not None else None, inp, dict(ramp) if ramp else None)


async def _current_capital(session, deployment_id, as_of: date) -> Optional[Decimal]:
    allocated = await session.scalar(
        select(QuantDeploymentLimits.allocated_capital).where(QuantDeploymentLimits.deployment_id == deployment_id))
    if allocated is None:
        return None
    moved = await session.scalar(
        select(func.coalesce(func.sum(QuantCapitalMovement.amount), 0))
        .where(QuantCapitalMovement.deployment_id == deployment_id, QuantCapitalMovement.effective_date <= as_of))
    return Decimal(allocated) + Decimal(moved or 0)


def _ramp_after(loaded: _Loaded, evaluation: Evaluation, first: date, as_of: date,
                ramp: Optional[Mapping]) -> tuple[Optional[dict], str]:
    """The advanced ramp to merge, or None, and why. `ramp` is `state.ramp` as read under the
    row lock (A9, A11), never `loaded.ramp`: a write between the load and the lock is built on."""
    if loaded.status != "paper" or loaded.mode != "paper":
        return None, "not in paper"
    if not isinstance(ramp, Mapping):
        return None, "no ramp in state"
    ramp = dict(ramp)
    if evaluation.decision.action in (kill.ACTION_PAUSE, kill.ACTION_STOP):
        return None, f"held: the decision was {evaluation.decision.action}"
    started = _as_date(ramp.get("started_on"))
    if started is not None and started > first_session_of_month(first):
        return None, "held: the ramp started after the month's first session"
    tracking = evaluation.tracking
    in_band = tracking is not None and tracking.value is not None and tracking.value <= TRACKING_ERROR_BAND
    advanced = policy.ramp_advance(ramp, as_of, in_band)
    if advanced == ramp:
        return None, "held: tracking out of band" if not in_band else "held"
    return advanced, "advanced"


async def _apply(session, loaded: _Loaded, evaluation: Evaluation, *, first: date, as_of: date, now: datetime,
                 code_version: str, job_id) -> dict:
    """Write the month's rows and act on the decision, in one transaction."""
    decision = evaluation.decision
    shared = {"decision": decision.action, "decision_tier": decision.tier,
              "edge_evidence_counted": decision.edge_evidence_counted, "version": loaded.version,
              "reference_backtest_run_id": str(loaded.reference_run_id) if loaded.reference_run_id else None,
              "code_version": code_version, "job_id": str(job_id) if job_id else None}
    await session.execute(insert(QuantKillStat), [
        {"id": uuid.uuid4(), "deployment_version_id": loaded.version_id, "as_of": as_of, "tier": row.tier,
         "statistic": row.statistic, "value": row.value, "band": metrics.jsonable(row.band) if row.band else None,
         "action": row.action, "detail": metrics.jsonable({**row.detail, **shared})}
        for row in evaluation.rows
    ])

    current = (await session.execute(
        select(QuantDeployment.status, QuantDeployment.state)
        .where(QuantDeployment.id == loaded.deployment_id)
        .with_for_update()
    )).first()
    outcome = {"deployment_id": str(loaded.deployment_id), "version": loaded.version, "action": decision.action,
               "tier": decision.tier, "paused": False, "proposal": None, "alert": None}
    values: dict[str, Any] = {}
    action = decision.action
    if action in PAUSE_REASON and current is not None and current.status in WORKER_PAUSABLE_STATUSES:
        values.update(status=WORKER_PAUSE_STATUS, paused_at=now, paused_by="worker", pause_reason=PAUSE_REASON[action])
        outcome["paused"] = True
    locked = dict(current.state) if current is not None and isinstance(current.state, Mapping) else {}
    ramp, why = _ramp_after(loaded, evaluation, first, as_of, locked.get("ramp")) if current is not None \
        else (None, "gone")
    if ramp is not None and current.status == "paper":
        # A9: merge, never replace - every other key (`stop`, `shadow`, `risk`, ...) is kept as read under the
        # lock, and the advance itself is built on the locked `ramp`, not the one loaded before it.
        state = locked
        state["ramp"] = ramp
        values["state"] = state
        outcome["ramp"] = ramp
    outcome["ramp_note"] = why
    if values:
        await session.execute(
            update(QuantDeployment)
            .where(QuantDeployment.id == loaded.deployment_id, QuantDeployment.status == current.status)
            .values(**values)
            .execution_options(synchronize_session=False)
        )

    findings = [{"tier": t, "action": a, "reason": r} for t, a, r in decision.findings]
    if action == kill.ACTION_HALVE:
        capital = await _current_capital(session, loaded.deployment_id, as_of)
        detail = {"version": loaded.version, "as_of": as_of.isoformat(), "findings": findings,
                  "current_capital": str(capital) if capital is not None else None,
                  "suggested_capital": str((capital / 2).quantize(Decimal("0.01"))) if capital is not None else None,
                  "applied_by": "owner"}
        event_id = uuid.uuid4()
        # Column-limited INSERT (RISK_EVENT_INSERT_COLUMNS): the decision columns are the owner's.
        await session.execute(insert(QuantRiskEvent).values(
            id=event_id, deployment_id=loaded.deployment_id, scope="allocation", kind=HALVE_KIND,
            action=HALVE_ACTION, detail=detail, session_date=scheduler.last_session_of_month(as_of.year, as_of.month),
            occurred_at=now,
        ))
        outcome["proposal"] = str(event_id)

    alert = ALERTS.get(action)
    if alert is not None and (action != kill.ACTION_PAUSE or outcome["paused"]):
        severity, kind, title = alert
        key = f"{db.WORKER_INCIDENT_PREFIX}{kind}:{loaded.deployment_id}"
        await db.raise_alert(  # commits the whole transaction
            session, incident_key=key, severity=severity, kind=kind,
            title=title.format(name=loaded.name, version=loaded.version),
            detail={"deployment_id": str(loaded.deployment_id), "version": loaded.version, "as_of": as_of.isoformat(),
                    "findings": findings, "paused": outcome["paused"]},
            now=now,
        )
        outcome["alert"] = key
    else:
        await session.commit()
    return outcome


async def run_monitoring_job(
    payload: Any, *, session_factory, code_version: str, job_id=None, clock: Optional[Callable[[], datetime]] = None,
) -> dict:
    """The `monitoring` job (module docstring). Returns a JSON-able summary for `jobs.result`."""
    first, as_of = parse_month(payload)
    now = (clock or _utcnow)()
    today = now.astimezone(sessions.MARKET_TZ).date() if now.tzinfo else now.date()
    if today < scheduler.last_session_of_month(first.year, first.month):
        raise jobs.JobRejected("the month has not reached its last session yet")

    async with session_factory() as session:
        deployments = (await session.scalars(
            select(QuantDeployment)
            .where(QuantDeployment.status.in_(RUNNING_STATUSES), QuantDeployment.active_version.is_not(None))
            .order_by(QuantDeployment.name)
        )).all()
        loaded = [await _load(session, d, first, as_of) for d in deployments]
    summary: dict[str, Any] = {"month": payload["month"], "as_of": as_of.isoformat(), "deployments": [],
                               "skipped": len([item for item in loaded if item is None])}
    for item in loaded:
        if item is None:
            continue
        evaluation = await asyncio.to_thread(evaluate, item.inp)
        try:
            async with session_factory() as session:
                outcome = await _apply(session, item, evaluation, first=first, as_of=as_of, now=now,
                                       code_version=code_version, job_id=job_id)
        except IntegrityError:
            # Another run wrote this month's rows first (the unique key): it owns the month.
            logger.info("quant_monitoring_already_done deployment=%s as_of=%s", item.deployment_id, as_of)
            summary["skipped"] += 1
            continue
        outcome["notes"] = list(evaluation.notes)
        logger.info("quant_monitoring_done deployment=%s action=%s tier=%s", item.deployment_id,
                    outcome["action"], outcome["tier"])
        summary["deployments"].append(outcome)
    return metrics.jsonable(summary)
