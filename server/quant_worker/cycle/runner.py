"""The trading cycle's entry point and its nine steps (intent §11; PR 4 contract Q9; R58).

`run_cycle_job(payload, *, cfg, session_factory, code_version, job_id=None, ...)`
runs one cycle - payload `{"kind": "post_close" | "protective" | "rebalance" |
"intraday:HHMM", "session_date": "YYYY-MM-DD", "dry_run": bool}`, anything else
a `jobs.JobRejected` with `R_PAYLOAD` - through `STEPS` in order. Each step
returns a `StepResult`; the runner stops at the first one that is not ok and
writes an `events` row `cycle_stopped` with the step and the reason. Every
`events` row carries the cycle's `cycle_id` (`<kind>:<date>`) and the
`code_version`. A step with nothing to do for a kind returns ok.

| Step | rebalance (close − 15 min) | protective / intraday | post_close |
| :--- | :--- | :--- | :--- |
| ingest | snapshot passed **and** it is the previous session's (CB1); broker, CB4 open-order match, unknown outcomes looked up; the panel | snapshot passed (a late file still allows exits, C3); broker, CB4 | snapshot passed and it is this session's; broker; the panel |
| targets | the template's targets for `paper` deployments on a signal day | - | - |
| risk | §9/§10 scale, guards, the deployment's dollar layer | queued close-based stops and intraday stops, priced on two polls (R65) | - |
| net | one order per symbol, internal crosses (R59) | one sell per symbol | - |
| pre_trade | §11's chain (below) | host, data, kill switch, CB3, gate, clock | - |
| submit | kill-switch effects; journal, commit, submit (R67); Q6 | same | kill-switch effects |
| allocate | the fills seen so far (Q7) | same | the day's fills, the journal's final statuses, the internal crosses at the official close |
| reconcile | - (the gate ran before the batch) | - | Q8 in full (R69) |
| update | carry and scale state | - | NAVs, shadow re-run, stops, triggers |

Pre-trade, in §11's order: deployment $ (applied while planning) → global $ →
portfolio limits → env ceilings → paper host enum → data freshness → kill
switch (buys and crosses dropped; sells and exits pass) → price collar → CB3
(`orders.MAX_ORDERS_PER_CYCLE`, `MAX_ORDERS_PER_DAY`,
`MAX_CYCLE_NOTIONAL_FRACTION`) → the reconciliation gate (CB6) → the broker
clock: a drift over `CLOCK_DRIFT_SECONDS` from the worker's clock stops the
batch (R73), and a closed market stops it too (the broker clock is
authoritative).

The broker is built only when a deployment is in the paper book
(`factory.needs_broker`): a shadow-only cycle never calls `broker_factory`
(R56). With paper deployments but no broker (the flag off, or no keys) they are
skipped with an `events` row and one P2 (`worker:paper_disabled`). A dry run
journals nothing and sends nothing: the would-be orders, crosses and cancels go
into one `events` row `cycle_dry_run`, whose payload names the cycle's `kind`
and `"broker": true` (a rebalance dry run writes it even with nothing to send).

Dry run first (Q14, security review 2026-12-01): `run_cycle_job` forces
`dry_run` for a rebalance (`FORCED_DRY_RUN_KINDS`) while no `cycle_dry_run`
event from a rebalance that reached the broker is newer than the latest
`activated_at` in the paper book (`dry_run_due`), whoever queued it - the
scheduler or the CLI. Protective and intraday exits are never forced: they
only reduce risk, and forcing them would hold back the stops of deployments
already trading. The forced run
builds its broker as `make_broker(cfg, dry_run=True)`, so it reads the account
and sends nothing; the result says `"dry_run": true, "dry_run_forced": true`
and an `events` row `cycle_dry_run_forced` records it. With no paper-book
deployment, or none with an `activated_at`, nothing is forced.

A missing `controls` row reads as the kill switch engaged (fail closed): a P1
`worker:controls_missing`, and an order-sending cycle stops at `pre_trade`
with reason `controls_missing`. The worker never inserts the row (it holds no
INSERT on `controls`).

C3's operational responses the runner owns (fault-injection tested in
`tests/backend/quant/test_quant_faults.py`):

- vendor file late: no signal cycle, P2, P1 once the snapshot is
  `STALE_P1_SESSIONS` sessions behind; a failed or late file still lets
  `protective` / `intraday` exits run;
- bad print / unapplied split (`_quarantine`): a last-session return over
  `BAD_PRINT_ETF` / `BAD_PRINT_STOCK` with no ACTIONS event, or a held
  symbol's vendor close more than `VENDOR_BROKER_GAP` from the broker's
  `lastday_price` - the symbol takes no rebalance order this cycle (signal
  frozen, no buys), P2;
- frozen intraday price: a held symbol's `current_price` unchanged for more
  than `FROZEN_PRICE_AFTER` suspends its intraday stop check (close-based
  stops continue) until the price moves, P2;
- broker down in the execution window: a rebalance stopped by a broker error,
  or with orders still unsent at close − `EXECUTION_CUTOFF`, skips the day
  (never retried, no fallback order type), P1;
- buying-power reject: the batch's remaining buys are re-sized to the
  broker's buying power (a buy that no longer fits is skipped);
- unfilled day orders (`post_close`): P3 per symbol, P2 once a symbol has gone
  unfilled `UNFILLED_SESSIONS` sessions running;
- env ceilings that bound a batch: P3.

The kill switch and the API's arming (R93-R95) are re-read from `controls`
before every order: a switch engaged mid-batch sends no further buy and
cancels the batch's open buys once; a disarmed API (`api_paper_armed`, false
until the API writes it, or an `api_armed_at` lease older than five minutes,
R111) builds no broker for the cycle and stops a batch it interrupts
(`paper_disarmed`). A cycle that stops early with the switch
engaged still cancels open buys (`_kill_effects_on_stop`). A `post_close`
reconciliation break still books the NAVs, stops and pauses of every
deployment that holds no mismatched symbol (R99).

`post_close` also proposes capital re-allocations (`allocation.propose`, R61)
and refreshes Alpaca's tradable / fractionable flags on `instruments`
(`broker.assets.refresh_alpaca_flags`) for the paper book's tickers and held
symbols unchecked for `FLAGS_MAX_AGE`; a broker error there is an `events` row
`alpaca_flags_failed`, never a stop.

Alerts are queued while a step runs and raised (`db.raise_alert`, each in its
own session) between steps, so no alert write ever waits on a step's open
transaction.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import logging
import re
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Callable, Mapping, Optional

import numpy as np
from sqlalchemy import and_, func, insert, or_, select
from sqlalchemy.exc import SQLAlchemyError

from server.models.quant import (
    QuantControls,
    QuantDeployment,
    QuantEvent,
    QuantFill,
    QuantInstrument,
    QuantOrder,
    QuantOrderAllocation,
    QuantTargetPortfolio,
)
from server.quant_worker import db, jobs
from server.quant_worker.alloc import account as account_rules
from server.quant_worker.alloc import limits, netting, portfolio, risk
from server.quant_worker.alloc.limits import DollarCaps, DollarLimits
from server.quant_worker.broker import assets
from server.quant_worker.broker import factory as broker_factory_module
from server.quant_worker.broker.base import BrokerAuthError, BrokerError, BrokerHost
from server.quant_worker.config import WorkerConfig
from server.quant_worker.cycle import context as cyctx
from server.quant_worker.cycle import allocation, execution, ledger, market, nav, reconcile, risk_layer, targets
from server.quant_worker.cycle import orders as order_math
from server.quant_worker.cycle.events import jsonable, write_event, write_risk_event
from server.quant_worker.cycle.execution import CycleStop, call
from server.quant_worker.data.calendar import is_session_day, previous_session_day
from server.quant_worker.engine.research import SnapshotInfo

logger = logging.getLogger("quant_worker")

STEPS = ("ingest", "targets", "risk", "net", "pre_trade", "submit", "allocate", "reconcile", "update")
FIXED_KINDS = ("post_close", "protective", "rebalance")
INTRADAY = re.compile(r"^intraday:([01]\d|2[0-3])[0-5]\d$")
PAYLOAD_KEYS = frozenset({"kind", "session_date", "dry_run"})
R_PAYLOAD = "the trading-cycle payload is not valid"
CLOCK_DRIFT_SECONDS = 2.0
FILL_CURSOR_OVERLAP = dt.timedelta(days=3)
EXIT_KINDS = ("protective", "intraday")
STALE_P1_SESSIONS = 2
BAD_PRINT_ETF = 0.25
BAD_PRINT_STOCK = 0.50
VENDOR_BROKER_GAP = 0.01
FROZEN_PRICE_AFTER = dt.timedelta(minutes=5)
EXECUTION_CUTOFF = dt.timedelta(minutes=2)
UNFILLED_SESSIONS = 3
FLAGS_MAX_AGE = dt.timedelta(hours=24)
BROKER_DOWN_REASONS = ("broker_error_streak", "broker_rate_limited", "execution_window_closed")
# A post-close reconciliation break that leaves the other deployments' books sound (R99).
# R111: the API armed paper trading but stopped refreshing the lease (stopped, or unable to write).
_API_LAPSED = ("Paper trading is disarmed: the API's arming lapsed - it has not refreshed it for five minutes "
               "(stopped, or unable to write to the database)")
PARTIAL_UPDATE_REASONS = ("reconciliation_mismatch", "unknown_open_order")
ORDER_SENDING = ("rebalance", "protective", "intraday")
FORCED_DRY_RUN_KINDS = ("rebalance",)  # exits only reduce risk: never forced dry (Q14)
DRY_RUN_EVENT = "cycle_dry_run"
DRY_RUN_FORCED_EVENT = "cycle_dry_run_forced"


@dataclass(frozen=True)
class StepResult:
    ok: bool
    reason: Optional[str] = None


OK = StepResult(True)


def fail(reason: str) -> StepResult:
    return StepResult(False, reason)


def parse_payload(payload: Mapping[str, Any]) -> tuple[str, dt.date, bool]:
    if not isinstance(payload, Mapping) or set(payload) - PAYLOAD_KEYS:
        raise jobs.JobRejected(R_PAYLOAD)
    kind = payload.get("kind")
    if not isinstance(kind, str) or not (kind in FIXED_KINDS or INTRADAY.match(kind)):
        raise jobs.JobRejected(R_PAYLOAD)
    try:
        day = dt.date.fromisoformat(str(payload.get("session_date")))
    except ValueError:
        raise jobs.JobRejected(R_PAYLOAD) from None
    dry_run = payload.get("dry_run", False)
    if not isinstance(dry_run, bool) or not is_session_day(day):
        raise jobs.JobRejected(R_PAYLOAD)
    return kind, day, dry_run


def _utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _aware(moment: dt.datetime) -> dt.datetime:
    return moment if moment.tzinfo is not None else moment.replace(tzinfo=dt.timezone.utc)


class Cycle:
    """One run of one cycle. The step methods are `step_<name>`."""

    def __init__(self, kind: str, day: dt.date, dry_run: bool, *, cfg: WorkerConfig, session_factory,
                 code_version: str, job_id, broker_factory, panel_loader, actions_loader, clock, sleep,
                 dry_run_forced: bool = False):
        self.kind, self.day, self.dry_run = kind, day, dry_run or dry_run_forced
        self.dry_run_forced = dry_run_forced
        dry_run = self.dry_run  # a forced dry run builds `DryRunBroker` too: it reads the account, sends nothing
        self.family = kind.split(":")[0]
        self.id = order_math.cycle_id(kind, day)
        self.cfg, self.factory, self.code_version, self.job_id = cfg, session_factory, code_version, job_id
        self.broker_factory = broker_factory or (lambda: broker_factory_module.make_broker(cfg, dry_run=dry_run))
        self.panel_loader = panel_loader or market.lake_panel_loader(cfg.data_dir)
        self.actions_loader = actions_loader or market.lake_actions_loader(cfg.data_dir)
        self._clock = clock or _utcnow
        self.sleep = sleep or asyncio.sleep
        self.ctx: Optional[cyctx.Context] = None
        self.broker = None
        self.view: Optional[market.PanelView] = None
        self.snapshot_info: Optional[SnapshotInfo] = None
        self.open_symbols: set[str] = set()
        self.broker_open: list = []
        self.unmatched_open: list = []
        self.account = None
        self.positions = None
        self.account_detail: dict[str, Any] = {}
        self.cash_used: set[str] = set()
        self.reconciled_symbols: set[str] = set()
        self.budget_vols: dict = {}
        self.deferred_pauses: list = []
        self.histories: dict = {}
        self.plans: list[targets.TargetPlan] = []
        self.dep_orders: dict = {}
        self.intents: list[netting.Intent] = []
        self.exit_prices: dict[int, tuple[Decimal, Decimal]] = {}
        self.planned: list[order_math.PlannedOrder] = []
        self.crosses: list[dict[str, Any]] = []
        self.fractionable: dict[int, bool] = {}
        self.paper_disabled = False
        self.market_clock = None
        self.last_reject: Optional[str] = None
        self.quarantined: dict[int, str] = {}
        self.counts = {"orders_journalled": 0, "orders_submitted": 0, "fills_booked": 0, "alerts": 0}
        self._alerts: list[dict[str, Any]] = []
        self.steps: list[dict[str, Any]] = []
        self.stopped_at: Optional[str] = None
        self.reason: Optional[str] = None
        self._controls_alerted = False
        self._kill_effects_done = False
        self.reconcile_cash_reason: Optional[str] = None
        self.nav_excluded: set = set()  # deployments a reconciliation break left out of the update (R99)
        self.partial_update = False

    # --- helpers the step modules call ---------------------------------------------------------------------------

    def now(self) -> dt.datetime:
        return _aware(self._clock())

    def alert(self, key: str, severity: str, kind: str, title: str, detail: Optional[dict] = None) -> None:
        """Queue an alert; raised between steps (`flush_alerts`)."""
        self._alerts.append({"incident_key": key[:128], "severity": severity, "kind": kind[:64], "title": title,
                             "detail": detail})

    async def flush_alerts(self) -> None:
        queued, self._alerts = self._alerts, []
        for item in queued:
            try:
                async with self.factory() as session:
                    await db.raise_alert(session, now=self.now(), **{
                        **item, "detail": None if item["detail"] is None else jsonable(item["detail"])})
                self.counts["alerts"] += 1
            except Exception as exc:  # an alert that cannot be written must not hide the cycle's outcome
                logger.error("quant_cycle_alert_failed incident=%s error=%s", item["incident_key"], type(exc).__name__)

    async def event(self, kind: str, payload: Optional[Mapping[str, Any]] = None, *, session=None,
                    deployment_id=None) -> None:
        if session is not None:
            await write_event(session, kind=kind, cycle_id=self.id, code_version=self.code_version, now=self.now(),
                              payload=payload, deployment_id=deployment_id, job_id=self.job_id)
            return
        async with self.factory() as own:
            await write_event(own, kind=kind, cycle_id=self.id, code_version=self.code_version, now=self.now(),
                              payload=payload, deployment_id=deployment_id, job_id=self.job_id)
            await own.commit()

    async def freeze(self, permaticker: int, symbol: str, reason: str) -> None:
        """Freeze a symbol for every running deployment (`state.risk.frozen`)."""
        key = str(int(permaticker))
        changed = []
        for dep in self.ctx.deployments:
            frozen = ledger.risk_part(dep, "frozen")
            if key not in frozen:
                frozen[key] = {"symbol": symbol, "reason": reason, "since": self.now().isoformat()}
                changed.append(dep)
        if changed:
            async with self.factory() as session:
                for dep in changed:
                    await ledger.flush_state(session, dep, "risk")
                await write_event(session, kind="symbol_frozen", cycle_id=self.id, code_version=self.code_version,
                                  now=self.now(), payload={"permaticker": int(permaticker), "symbol": symbol,
                                                           "reason": reason}, job_id=self.job_id)
                await session.commit()

    async def unfreeze(self, permaticker: int, reason: str) -> None:
        key = str(int(permaticker))
        changed = []
        for dep in self.ctx.deployments:
            frozen = ledger.risk_part(dep, "frozen")
            if key in frozen and frozen[key].get("reason") == reason:
                frozen.pop(key)
                changed.append(dep)
        if changed:
            async with self.factory() as session:
                for dep in changed:
                    await ledger.flush_state(session, dep, "risk")
                await write_event(session, kind="symbol_unfrozen", cycle_id=self.id, code_version=self.code_version,
                                  now=self.now(), payload={"permaticker": int(permaticker), "reason": reason},
                                  job_id=self.job_id)
                await session.commit()

    async def pause(self, dep: cyctx.Deployment, reason: str) -> None:
        async with self.factory() as session:
            changed = await cyctx.pause(session, dep, reason, self.now())
            if changed:
                await write_risk_event(session, scope="deployment", kind=reason, action="pause", cycle_id=self.id,
                                       session_date=self.day, now=self.now(), deployment_id=dep.id)
                await write_event(session, kind="deployment_paused", cycle_id=self.id, code_version=self.code_version,
                                  now=self.now(), payload={"reason": reason}, deployment_id=dep.id, job_id=self.job_id)
            await session.commit()

    async def engage_kill(self, reason: str) -> None:
        async with self.factory() as session:
            engaged = await cyctx.engage_kill_switch(session, reason, self.now())
            if engaged:
                await write_risk_event(session, scope="account", kind="kill_switch", action="engaged",
                                       cycle_id=self.id, session_date=self.day, now=self.now(),
                                       detail={"reason": reason})
            await session.commit()
            row = await session.get(QuantControls, 1)
        self.ctx.kill_switch = True
        if row is not None:
            self.ctx.kill_engaged_at = row.engaged_at

    def limit_table(self) -> portfolio.LimitTable:
        return portfolio.LimitTable.from_policy(
            self.ctx.portfolio_limits, max_gross=None if self.cfg.max_gross is None else float(self.cfg.max_gross))

    async def kill_switch_now(self) -> bool:
        async with self.factory() as session:
            row = await session.get(QuantControls, 1)
        if row is None:  # fail closed: no row reads as engaged, and the worker never inserts one
            self.ctx.kill_switch, self.ctx.controls_missing, self.ctx.api_paper_armed = True, True, False
            self.ctx.api_arming_lapsed = False
            return True
        # R95, R111: the API may have gone dark, or stopped refreshing its lease, since ingest.
        self.ctx.api_paper_armed, self.ctx.api_arming_lapsed = cyctx.api_arming(row, self.now())
        if row.kill_switch_engaged:
            self.ctx.kill_switch, self.ctx.kill_engaged_at = True, row.engaged_at
        return self.ctx.kill_switch

    async def _kill_effects_on_stop(self) -> None:
        """R94: a cycle that stops early still cancels open buys while the kill switch is engaged.

        Needs only the worker's own arming: a cancel removes risk, so neither a disarmed API
        nor a missing `controls` row (which reads as engaged) holds it back. Once per cycle."""
        if self._kill_effects_done or self.dry_run or self.ctx is None or self.family not in ORDER_SENDING:
            return
        self._kill_effects_done = True
        try:
            if not await self.kill_switch_now():
                return
            if self.broker is None:
                self.broker = self.broker_factory()
                if self.broker is None:
                    return
            await execution.kill_switch_effects(self)
        except (CycleStop, BrokerError, SQLAlchemyError) as exc:  # the stop's own bookkeeping still runs
            logger.warning("quant_cycle_kill_effects_failed error=%s", type(exc).__name__)

    def alert_controls_missing(self) -> None:
        """P1 once per cycle: the `controls` row is gone, so the kill switch reads as engaged."""
        if not self._controls_alerted:
            self._controls_alerted = True
            self.alert("worker:controls_missing", "P1", "controls_missing",
                       "The kill-switch row (quant.controls) is missing; it reads as engaged and no batch is sent",
                       {"cycle_id": self.id})

    # --- the run -------------------------------------------------------------------------------------------------

    async def run(self) -> dict[str, Any]:
        try:
            for name in STEPS:
                try:
                    result = await getattr(self, f"step_{name}")()
                except CycleStop as stop:
                    result = fail(stop.reason)
                except BrokerAuthError:
                    self.alert("worker:broker_auth", "P1", "broker_auth",
                               "The paper broker refused the worker's keys; all trading stopped", {"cycle_id": self.id})
                    result = fail("broker_auth")
                except BrokerError as exc:
                    await execution.record_broker_error(self, name, exc)
                    result = fail(f"broker_{exc.code}")
                self.steps.append({"step": name, "ok": result.ok, "reason": result.reason})
                await self.flush_alerts()
                if not result.ok:
                    self.stopped_at, self.reason = name, result.reason
                    await self._kill_effects_on_stop()
                    if self.family == "rebalance" and self._broker_down(result.reason):
                        self.alert(f"worker:broker_down:{self.day.isoformat()}", "P1", "broker_down",
                                   "The broker could not take the rebalance before the close; the day is skipped",
                                   {"cycle_id": self.id, "step": name, "reason": result.reason})
                    await self.flush_alerts()
                    await self.event("cycle_stopped", {"step": name, "reason": result.reason})
                    break
            else:
                await self.event("cycle_finished", {"steps": len(self.steps), **self.counts})
        finally:
            await self.flush_alerts()
            if self.broker is not None:
                try:
                    await self.broker.aclose()
                except Exception as exc:  # closing never decides the outcome
                    logger.warning("quant_cycle_broker_close_failed error=%s", type(exc).__name__)
        return {
            "cycle_id": self.id, "kind": self.kind, "session_date": self.day.isoformat(), "dry_run": self.dry_run,
            "dry_run_forced": self.dry_run_forced,
            "stopped_at": self.stopped_at, "reason": self.reason, "steps": self.steps,
            "orders_journalled": self.counts["orders_journalled"], "orders_submitted": self.counts["orders_submitted"],
            "fills_booked": self.counts["fills_booked"], "alerts": self.counts["alerts"],
        }

    # --- ingest --------------------------------------------------------------------------------------------------

    def _expected_snapshot(self) -> Optional[dt.date]:
        if self.family == "rebalance":
            return previous_session_day(self.day)
        if self.family == "post_close":
            return self.day
        return None

    async def step_ingest(self) -> StepResult:
        async with self.factory() as session:
            self.ctx = await cyctx.load_context(session, self.day, now=self.now())
        if self.ctx.controls_missing:
            self.alert_controls_missing()
        snap = self.ctx.snapshot
        if snap is None:
            return fail("no_snapshot")
        if snap.status != "passed":
            self.alert(f"worker:data_failed:{snap.session_date.isoformat()}", "P2", "data_failed",
                       "The latest data snapshot failed validation; no signal cycle", {"cycle_id": self.id})
            if self.family not in EXIT_KINDS:
                return fail("failed_snapshot")
            # C3: protective exits from the prior close are still allowed; no lake version is read.
        expected = self._expected_snapshot()
        if expected is not None and snap.session_date != expected:
            behind = sessions_behind(snap.session_date, expected)
            detail = {"cycle_id": self.id, "snapshot": snap.session_date.isoformat(), "expected": expected.isoformat(),
                      "sessions_behind": behind}
            if behind >= STALE_P1_SESSIONS:
                self.alert(f"worker:stale_data_p1:{snap.session_date.isoformat()}", "P1", "stale_data",
                           f"The data snapshot is {behind} sessions behind; no signal cycle", detail)
            else:
                self.alert(f"worker:stale_data:{self.day.isoformat()}", "P2", "stale_data",
                           "The data snapshot is not the expected session's; no signal cycle", detail)
            return fail("stale_snapshot" if snap.session_date < expected else "snapshot_after_session")
        self.snapshot_info = SnapshotInfo(snap.id, snap.session_date) if snap.status == "passed" else None
        if not self.ctx.deployments:
            return OK
        if broker_factory_module.needs_broker(self.ctx.deployments):
            # R95: no broker at all unless the API has published its arming as well.
            broker = self.broker_factory() if self.ctx.api_paper_armed else None
            if broker is None:
                skipped = [d for d in self.ctx.deployments if d.in_paper_book]
                self.paper_disabled = True
                self.ctx.deployments = [d for d in self.ctx.deployments if not d.in_paper_book]
                self.ctx.ledger, self.ctx.risk_rows = {}, {}
                names = [d.name for d in skipped]
                if not self.ctx.api_paper_armed:
                    lapsed = self.ctx.api_arming_lapsed
                    await self.event("paper_disabled", {"deployments": names, "disarmed_by": "api",
                                                        "lease_lapsed": lapsed})
                    self.alert("worker:paper_disarmed_by_api", "P2", "paper_disabled",
                               _API_LAPSED if lapsed else
                               "Paper deployments are running but the API has not armed paper trading "
                               "(QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED, refreshed while it runs)",
                               {"cycle_id": self.id, "deployments": names, "lease_lapsed": lapsed})
                else:
                    await self.event("paper_disabled", {"deployments": names})
                    self.alert("worker:paper_disabled", "P2", "paper_disabled",
                               "Paper deployments are running but paper trading is not armed in the worker",
                               {"cycle_id": self.id, "deployments": names})
            else:
                self.broker = broker
                await self._broker_startup()
        if self._needs_panel():
            versions = [d.version for d in self.ctx.deployments if d.version is not None]
            try:
                panel = await asyncio.to_thread(self.panel_loader, self.snapshot_info, versions)
            except (jobs.JobRejected, ValueError):
                self.alert("worker:panel_unavailable", "P2", "panel_unavailable",
                           "The cycle could not build its market data panel", {"cycle_id": self.id})
                return fail("panel_unavailable")
            self.view = market.PanelView(panel)
            if self.view.session != snap.session_date:
                return fail("stale_data")
        return OK

    def _needs_panel(self) -> bool:
        if self.family == "post_close":
            return any(d.version is not None for d in self.ctx.deployments)
        if self.family == "rebalance":
            return self.broker is not None and any(d.trading for d in self.ctx.paper_book)
        return False

    async def _broker_startup(self) -> None:
        async with self.factory() as session:
            for dep in self.ctx.paper_book:
                before = dict(ledger.wstate(dep, "paper"))
                ledger.sync_funding(dep)
                if ledger.wstate(dep, "paper") != before:
                    await ledger.flush_state(session, dep, "paper")
            await session.commit()
        await execution.sync_open_orders(self)
        await execution.resolve_pending(self)

    # --- targets -------------------------------------------------------------------------------------------------

    def _trading(self) -> list[cyctx.Deployment]:
        return [d for d in self.ctx.paper_book if d.trading and d.version is not None and d.limits is not None]

    async def step_targets(self) -> StepResult:
        if self.family != "rebalance" or self.broker is None or self.view is None:
            return OK
        trading = self._trading()
        self.histories = await nav.nav_history(self, [d.id for d in trading])
        async with self.factory() as session:
            stored = {r[0]: r[1] for r in (await session.execute(
                select(QuantTargetPortfolio.deployment_id, QuantTargetPortfolio.weights)
                .where(QuantTargetPortfolio.cycle_id == self.id))).all()}
        for dep in trading:
            returns = [row[2] for row in self.histories.get(dep.id, []) if row[2] is not None]
            weights = stored.get(dep.id)
            try:
                plan = await asyncio.to_thread(
                    targets.compute, self.view, self.ctx, dep, ledger.paper_cash(dep), returns,
                    None if weights is None else {int(k): float(v) for k, v in weights.items()})
            except targets.TargetsUnavailable as exc:
                await self.event("targets_skipped", {"deployment": dep.name, "reason": str(exc)}, deployment_id=dep.id)
                continue
            plan.notes["stored"] = weights is not None
            self.plans.append(plan)
        return OK

    # --- risk ----------------------------------------------------------------------------------------------------

    async def _today(self) -> tuple[list[QuantOrder], dict[Any, float]]:
        rows = await execution.orders_today(self)
        traded: dict[Any, float] = {}
        if rows:
            async with self.factory() as session:
                for dep_id, qty, price in (await session.execute(
                    select(QuantOrderAllocation.deployment_id, QuantOrderAllocation.quantity, QuantOrder.limit_price)
                    .join(QuantOrder, QuantOrder.id == QuantOrderAllocation.order_id)
                    .where(QuantOrder.cycle_id.like(f"%:{self.day.isoformat()}"), QuantOrder.status != "rejected")
                )).all():
                    traded[dep_id] = traded.get(dep_id, 0.0) + abs(float(qty) * float(price or 0))
        return rows, traded

    def _busy(self, today: list[QuantOrder], *, any_today: bool) -> set[int]:
        """Permatickers with a non-terminal order open (journal or broker) - and, for a
        rebalance, any order this session (A0's same-session rule)."""
        symbols = reconcile._symbol_map(self)
        busy = {symbols[s] for s in self.open_symbols if s in symbols}
        for row in today:
            if any_today or row.status in order_math.OPEN:
                busy.add(int(row.permaticker))
        return busy

    async def step_risk(self) -> StepResult:
        if self.family in EXIT_KINDS:
            return await self._plan_exits()
        if self.family != "rebalance" or not self.plans:
            return OK
        ctx, view = self.ctx, self.view
        self.account = await call(self, "account")
        equity, last = float(self.account.equity), float(self.account.last_equity)
        trading = [p.deployment for p in self.plans]
        acct_history = await nav.account_history(self)
        matrix = nav.returns_matrix([self.histories.get(d.id, []) for d in trading])
        inputs = nav.account_inputs(equity, acct_history, equity / last - 1.0 if last > 0 else None, matrix,
                                    len(trading), peak=await nav.account_peak(self))
        prior = (acct_history[-1][3].get("account_state") if acct_history else None) or {}
        action = account_rules.account_actions(inputs, self.limit_table(), prior)
        if action.kill:
            await self.engage_kill("account_trigger:" + ",".join(action.reasons))
            self.alert("worker:account_kill", "P1", "account_trigger",
                       "An account loss trigger engaged the kill switch", {"cycle_id": self.id,
                                                                          "reasons": list(action.reasons)})
        multiplier = action.budget_multiplier
        if action.degross_to and inputs.realised_vol_20d:
            multiplier *= min(1.0, action.degross_to / inputs.realised_vol_20d)
        reduce_only = action.reduce_only or await self.kill_switch_now()
        glob = ctx.global_limits
        self.budget_vols = risk_layer.derived_budget_vols(
            trading, matrix if matrix.size else np.zeros((0, len(trading))),
            glob.account_vol_target if glob is not None else 0.10)

        today, traded = await self._today()
        busy = self._busy(today, any_today=True)
        frozen = set(ctx.frozen())
        not_ok = {int(view.panel.permatickers[c]) for c in np.nonzero(~view.status_ok())[0]}
        candidates = {p for plan in self.plans for p in (set(plan.weights or {}) | set(plan.held_shares))}
        async with self.factory() as session:
            await cyctx.load_instruments(session, ctx, candidates)
        self.fractionable = {p: ctx.instruments[p].fractionable if p in ctx.instruments else False for p in candidates}
        self.quarantined = await self._quarantine(candidates)

        for plan in self.plans:
            dep = plan.deployment
            reentry = ledger.risk_part(dep, "reentry")
            for key, info in list(reentry.items()):
                p = int(key)
                if plan.signal_day and plan.weights is not None and plan.weights.get(p, 0.0) <= 0:
                    info["reset"] = True
                row = ctx.risk_rows.get((dep.id, p))
                cooled = row is None or row.cooldown_until is None or row.cooldown_until <= self.day
                if info.get("reset") and cooled:
                    reentry.pop(key)
            no_growth = set(not_ok) | {int(k) for k in reentry}
            if reduce_only:
                no_growth |= candidates
            pending = {int(k) for k in ledger.risk_part(dep, "pending_exits")}
            no_trade = frozen | pending | busy | set(self.quarantined)
            scale = risk_layer.scale_for(plan, view, budget_vol=self.budget_vols.get(dep.id), account_multiplier=multiplier,
                                         returns=[row[2] for row in self.histories.get(dep.id, []) if row[2] is not None])
            lim = dep.limits
            caps = DollarLimits(deployment=DollarCaps(
                capital=max(float(dep.funding), 1e-9), max_order=max(lim.max_order, 1e-9),
                max_daily=max(lim.max_daily, 1e-9), max_position=max(lim.max_position, 1e-9)))
            risk_state = ledger.wstate(dep, "risk")
            out = risk_layer.plan_deployment(
                plan, view, scale=scale.scale, scale_in_force=risk_state.get("scale_in_force"),
                carry=ledger.wstate(dep, "carry"), no_growth=no_growth, no_trade=no_trade, caps=caps,
                daily_remaining=lim.max_daily - traded.get(dep.id, 0.0), fractionable=self.fractionable)
            self.dep_orders[dep.id] = (out, scale)
            self.intents.extend(out.intents)
            risk_state["vol_scaled"] = scale.vol_scaled
            async with self.factory() as session:
                if plan.signal_day and plan.weights is not None and not plan.notes.get("stored"):
                    await session.execute(insert(QuantTargetPortfolio).values(
                        deployment_id=dep.id, deployment_version_id=dep.version.id, snapshot_id=self.snapshot_info.id,
                        cycle_id=self.id, session_date=self.day,
                        weights={str(p): w for p, w in plan.weights.items()}, risk_scale=scale.scale,
                        diagnostics=jsonable({"scaled": {str(p): w * scale.scale for p, w in plan.weights.items()},
                                           "scale": scale.__dict__, "nav": plan.nav, **plan.notes})))
                    if plan.state is not None:
                        dep.state["strategy"] = plan.state
                if any(out.log.get(k) for k in ("refused", "clipped", "deferred")):
                    await write_risk_event(session, scope="deployment", kind="dollar_limits", action="clip_and_carry",
                                           cycle_id=self.id, session_date=self.day, now=self.now(),
                                           deployment_id=dep.id, detail=out.log)
                await ledger.flush_state(session, dep, "strategy", "risk")
                await session.commit()
        return OK

    async def _plan_exits(self) -> StepResult:
        if self.broker is None:
            return OK
        ctx = self.ctx
        today, _ = await self._today()
        busy = self._busy(today, any_today=False)
        frozen = set(ctx.frozen())
        positions = await call(self, "positions")
        first_at = self.now()
        first = {p.symbol: p.current_price for p in positions}
        candidates: list[tuple[cyctx.Deployment, int, str, str]] = []
        for dep in ctx.paper_book:
            pending = ledger.risk_part(dep, "pending_exits")
            held = ctx.held(dep.id)
            for key, info in list(pending.items()):
                p = int(key)
                if p not in held:
                    pending.pop(key)
                    continue
                candidates.append((dep, p, held[p].symbol, str(info.get("rule") or "stop")))
            if dep.stop_check != "intraday":
                continue
            thr = risk.thresholds_from_settings(dep.risk_settings)
            if not thr.any_position_stop:
                continue
            suspended = await self._watch_prices(dep, held, first, first_at) if self.family == "intraday" else set()
            for p, pos in held.items():
                price = first.get(pos.symbol)
                row = ctx.risk_rows.get((dep.id, p))
                if price is None or row is None or str(p) in pending or p in suspended:
                    continue
                check = risk.evaluate_position(float(price), float(pos.qty), risk.PositionRisk(
                    entry_price=None if row.entry_price is None else float(row.entry_price),
                    high_water_price=None if row.high_water_price is None else float(row.high_water_price)),
                    thr, update_high_water=False)
                if check.exit:
                    candidates.append((dep, p, pos.symbol, check.rule))
        candidates = [c for c in candidates if c[1] not in frozen and c[1] not in busy]
        if not candidates:
            return OK
        await self.sleep(risk.CONFIRM_MIN_GAP_S)
        second_at = self.now()
        second = {p.symbol: p.current_price for p in await call(self, "positions")}
        for dep, p, symbol, rule in candidates:
            polls = [(first_at, first.get(symbol)), (second_at, second.get(symbol))]
            polls = [(at, price) for at, price in polls if price is not None]
            pos = ctx.held(dep.id).get(p)
            exit_ = risk.protective_exit(pos.qty if pos is not None else 0, polls)
            if exit_ is None:
                await self.event("exit_unconfirmed", {"permaticker": p, "symbol": symbol, "rule": rule},
                                 deployment_id=dep.id)
                continue
            self.intents.append(netting.Intent(dep.id, p, -exit_.qty))
            self.exit_prices[p] = (exit_.limit_price, ctxdec(exit_.confirmed))
            if str(p) not in ledger.risk_part(dep, "pending_exits"):
                ledger.risk_part(dep, "pending_exits")[str(p)] = {"symbol": symbol, "rule": rule,
                                                                  "on": self.day.isoformat()}
                async with self.factory() as session:
                    await write_risk_event(session, scope="position", kind=rule, action="protective_exit",
                                           cycle_id=self.id, session_date=self.day, now=self.now(),
                                           deployment_id=dep.id, detail={"permaticker": p, "symbol": symbol})
                    await ledger.flush_state(session, dep, "risk")
                    await session.commit()
        async with self.factory() as session:
            await cyctx.load_instruments(session, ctx, {p for _, p, _, _ in candidates})
        self.fractionable = {p: ctx.instruments[p].fractionable if p in ctx.instruments else False
                             for _, p, _, _ in candidates}
        return OK

    # --- net -----------------------------------------------------------------------------------------------------

    async def step_net(self) -> StepResult:
        if not self.intents:
            return OK
        exits = self.family in EXIT_KINDS
        planned = []
        for net in netting.net_intents(self.intents):
            p = net.permaticker
            symbol = self.ctx.symbol_of(p) or (self.view.ticker(p) if self.view is not None else None)
            if symbol is None:
                await self.event("order_skipped", {"permaticker": p, "reason": "no symbol"})
                continue
            if net.internal_cross > 0:
                self.crosses.append({"permaticker": p, "symbol": symbol,
                                     "allocations": {str(d): str(q) for d, q in net.cross_allocations.items()}})
            if net.net_qty == 0:
                continue
            side = net.side
            fractionable = self.fractionable.get(p, False)
            qty = order_math.round_qty(abs(net.net_qty), fractionable)
            if qty <= 0:
                continue
            sign = Decimal(1) if side == "buy" else Decimal(-1)
            allocations = dict(net.allocations)
            if qty != abs(net.net_qty):
                parts = netting.split_pro_rata(qty, {d: abs(q) for d, q in allocations.items()})
                allocations = {d: sign * q for d, q in parts.items() if q}
            if exits:
                limit, reference = self.exit_prices[p]
                intent = order_math.PROTECTIVE_EXIT
            else:
                reference = ctxdec(self.view.close_unadj(p))
                limit = order_math.collar_limit(reference, side)
                intent = order_math.REBALANCE
            planned.append(order_math.PlannedOrder(
                permaticker=p, symbol=symbol, side=side, qty=qty, intent=intent, limit_price=limit,
                reference_price=reference, allocations=allocations,
                client_order_id=order_math.client_order_id(self.id, p, side)))
        planned.sort(key=lambda o: order_math.priority_key(o.intent, float(o.qty * o.reference_price) * (
            1 if o.side == "buy" else -1), o.permaticker))
        self.planned = planned
        return OK

    # --- pre-trade -----------------------------------------------------------------------------------------------

    def _combined_held(self) -> dict[int, float]:
        out: dict[int, float] = {}
        for p, qty in self.ctx.book_qty().items():
            price = self.view.close_unadj(p) if self.view is not None else None
            if price is not None:
                out[p] = float(qty) * price
        return out

    async def _blocked(self, orders: list, kept: list, kind: str, detail: Optional[dict] = None) -> None:
        dropped = {o.permaticker for o in orders} - {o.permaticker for o in kept}
        if not dropped and not detail:
            return
        async with self.factory() as session:
            await write_risk_event(session, scope="portfolio" if kind == "portfolio_limits" else "operational",
                                   kind=kind, action="blocked", cycle_id=self.id, session_date=self.day, now=self.now(),
                                   detail={"dropped": sorted(dropped), **(detail or {})})
            await session.commit()
        if kind == "env_ceilings":
            self.alert(f"worker:env_ceiling:{self.day.isoformat()}", "P3", "env_ceiling",
                       "The worker's env ceilings bounded a batch", {"cycle_id": self.id, "dropped": sorted(dropped),
                                                                     **(detail or {})})

    def _limit_notional_ceiling(self, orders: list) -> list:
        cap = self.cfg.max_order_notional
        if cap is None:
            return orders
        cap = ctxdec(cap)
        out = []
        for o in orders:
            if o.notional > cap:
                o = risk_layer.resize(o, float(cap * o.reference_price / o.limit_price),
                                      self.fractionable.get(o.permaticker, False))
            if o is not None and o.notional <= cap:
                out.append(o)
        return out

    async def step_pre_trade(self) -> StepResult:
        if self.family in ORDER_SENDING:
            await self.kill_switch_now()  # re-read: the row may have gone since ingest
            if self.ctx.controls_missing:
                self.alert_controls_missing()
                return fail("controls_missing")
        orders = list(self.planned)
        if not orders and not self.crosses:
            return OK
        rebalance = self.family == "rebalance"
        today, _ = await self._today()
        if rebalance:
            # 1. deployment $: applied per deployment while planning (risk step).
            # 2. global $.
            glob = self.ctx.global_limits
            if glob is None:
                return fail("no_global_limits")
            try:
                limits.check_active_deployments(len(self._trading()),
                                                DollarLimits(max_active_deployments=max(1, glob.max_active_deployments)))
            except ValueError:
                return fail("max_active_deployments")
            if glob.max_active_deployments < 1:
                return fail("max_active_deployments")
            equity = float(self.account.equity)
            combined = self._combined_held()
            spent = sum(float(o.notional or 0) for o in today if o.status != "rejected")
            before = orders
            orders, log = risk_layer.dollar_layer(orders, caps=risk_layer.global_caps(glob), equity=equity,
                                                  combined_held=combined, daily_remaining=glob.max_daily - spent,
                                                  fractionable=self.fractionable)
            await self._blocked(before, orders, "global_limits", log if any(log.values()) else None)
            # 3. portfolio limits (C2).
            before = orders
            orders, result = risk_layer.portfolio_layer(
                orders, view=self.view, equity=equity, combined_held=combined,
                owner_limits=self.ctx.portfolio_limits,
                max_gross=None if self.cfg.max_gross is None else float(self.cfg.max_gross),
                fractionable=self.fractionable)
            await self._blocked(before, orders, "portfolio_limits",
                                {"blocked": result.blocked, "warnings": result.warnings} if result.blocked else None)
            # 4. env ceilings.
            env = risk_layer.env_caps(self.cfg)
            env_daily = float("inf") if self.cfg.max_daily_notional is None else float(self.cfg.max_daily_notional) - spent
            before = orders
            orders, log = risk_layer.dollar_layer(orders, caps=env, equity=equity, combined_held=combined,
                                                  daily_remaining=env_daily, fractionable=self.fractionable)
            orders = self._limit_notional_ceiling(orders)  # Q5: the ceiling holds at the limit price too
            await self._blocked(before, orders, "env_ceilings", log if any(log.values()) else None)
        # 5. the paper host enum.
        if getattr(self.broker, "host", None) is not BrokerHost.PAPER:
            self.alert("worker:paper_host", "P1", "paper_host", "The broker is not on the paper host; nothing sent",
                       {"cycle_id": self.id})
            return fail("paper_host")
        # 6. data freshness (CB1): re-read, a snapshot may have landed or failed since ingest.
        async with self.factory() as session:
            latest = await cyctx.latest_snapshot(session)
        if latest is None or (latest.status != "passed" and rebalance):
            return fail("failed_snapshot")  # exits run on a late or failed file (C3)
        if rebalance and (latest.session_date != previous_session_day(self.day) or self.view is None
                          or self.view.session != latest.session_date):
            return fail("stale_snapshot")
        # 7. the kill switch: no risk-increasing order; sells and protective exits pass.
        if await self.kill_switch_now():
            before = orders
            orders = [o for o in orders if o.side == "sell"]
            if self.crosses:
                self.crosses = []
            await self._blocked(before, orders, "kill_switch")
        # 8. the price collar (CB2), rebalances only.
        if rebalance:
            before = orders
            orders = [o for o in orders if order_math.within_collar(o.limit_price, o.reference_price, o.side)]
            await self._blocked(before, orders, "price_collar")
        self.planned = orders
        if not orders:
            return OK
        # 9. CB3.
        if len(orders) > order_math.MAX_ORDERS_PER_CYCLE:
            self.alert("worker:max_orders", "P2", "max_orders", "A cycle planned more orders than CB3 allows",
                       {"cycle_id": self.id, "orders": len(orders)})
            return fail("max_orders")
        if len(today) + len(orders) > order_math.MAX_ORDERS_PER_DAY:
            return fail("max_orders_day")
        if self.account is None:
            self.account = await call(self, "account")
        notional = sum((o.notional for o in orders), Decimal(0))
        if notional > order_math.MAX_CYCLE_NOTIONAL_FRACTION * ctxdec(self.account.equity):
            return fail("max_cycle_notional")
        # 10. the reconciliation gate (CB6), after booking the fills seen so far.
        await self.allocate_fills()
        reason = await reconcile.gate(self)
        if reason is not None:
            return fail(reason)
        # 11. the broker clock (R73).
        market_clock = await call(self, "clock")
        self.market_clock = market_clock
        drift = abs((_aware(market_clock.timestamp) - self.now()).total_seconds())
        if drift > CLOCK_DRIFT_SECONDS:
            self.alert("worker:clock_drift", "P2", "clock_drift",
                       "The worker's clock is more than 2 s from the broker's; no batch", {"cycle_id": self.id,
                                                                                          "drift_s": drift})
            return fail("clock_drift")
        if not market_clock.is_open:
            return fail("market_closed")
        return OK

    # --- submit --------------------------------------------------------------------------------------------------

    async def step_submit(self) -> StepResult:
        if self.broker is None:
            return OK
        cancelled: list[str] = []
        if await self.kill_switch_now():
            self._kill_effects_done = True
            cancelled = await execution.kill_switch_effects(self)
        if self.dry_run:
            # A rebalance writes it even with nothing to send: it reached the broker, which is what
            # `dry_run_due` asks of the first cycle after an activation.
            if self.planned or self.crosses or cancelled or self.family == "rebalance":
                await self.event(DRY_RUN_EVENT, {
                    "kind": self.kind, "broker": True, "forced": self.dry_run_forced,
                    "orders": [{"client_order_id": o.client_order_id, "permaticker": o.permaticker, "symbol": o.symbol,
                                "side": o.side, "qty": o.qty, "limit_price": o.limit_price, "intent": o.intent,
                                "allocations": {str(d): q for d, q in o.allocations.items()}} for o in self.planned],
                    "crosses": self.crosses, "cancels": cancelled})
            return OK
        if self.crosses:
            async with self.factory() as session:
                existing = {int((r or {}).get("permaticker", -1)) for r in (await session.execute(
                    select(QuantEvent.payload).where(QuantEvent.cycle_id == self.id,
                                                     QuantEvent.kind == "internal_cross_planned"))).scalars()}
                for cross in self.crosses:
                    if cross["permaticker"] not in existing:
                        await self.event("internal_cross_planned", cross, session=session)
                await session.commit()
        if not self.planned:
            return OK
        async with self.factory() as session:
            journalled = set((await session.execute(select(QuantOrder.client_order_id).where(
                QuantOrder.client_order_id.in_([o.client_order_id for o in self.planned])))).scalars())
        buying_power: Optional[Decimal] = None
        held_back: set[str] = set()
        for order in self.planned:
            if order.client_order_id in journalled:
                continue  # a resumed cycle: looked up at ingest, never re-sent
            if self._past_cutoff():
                await self.event("execution_window_closed", {"unsent": [o.client_order_id for o in self.planned
                                                                        if o.client_order_id not in journalled]})
                return fail("execution_window_closed")
            # R93, R95: `controls` again before every order - the owner may have pulled the switch, or the
            # API gone dark, while an earlier order waited out its lookup back-off.
            killed = await self.kill_switch_now()
            if self.ctx.controls_missing:  # the row itself went away mid-batch: P1, not the API's arming
                await self._hold_back(held_back)
                self.alert_controls_missing()
                return fail("controls_missing")
            if not self.ctx.api_paper_armed:
                unsent = [o.client_order_id for o in self.planned if o.client_order_id not in journalled]
                lapsed = self.ctx.api_arming_lapsed
                await self.event("paper_disarmed", {"unsent": unsent, "lease_lapsed": lapsed})
                self.alert("worker:paper_disarmed_by_api", "P2", "paper_disabled",
                           _API_LAPSED if lapsed else
                           "The API disarmed paper trading during a batch; the rest of it was not sent",
                           {"cycle_id": self.id, "unsent": unsent[:20], "lease_lapsed": lapsed})
                await self._hold_back(held_back)
                return fail("paper_disarmed")
            if killed and not self._kill_effects_done:
                # As soon as the switch is seen, whatever this order's side: open buys at the broker (this
                # batch's or an earlier cycle's) are cancelled even when only sells remain to be sent.
                self._kill_effects_done = True
                await execution.kill_switch_effects(self)
            if killed and order.side == "buy":
                held_back.add(order.client_order_id)
                continue
            if order.side == "buy" and buying_power is not None:
                order = await self._fit_buying_power(order, buying_power)
                if order is None:
                    continue
                buying_power -= order.notional
            self.last_reject = None
            status = await execution.submit_one(self, order)
            journalled.add(order.client_order_id)
            if status == "rejected" and self.last_reject == "buying_power" and buying_power is None:
                buying_power = ctxdec((await call(self, "account")).buying_power)
        await self._hold_back(held_back)
        return OK

    async def _hold_back(self, held_back: set[str]) -> None:
        """The buys a mid-batch kill switch kept back, as one `kill_switch` blocked risk event (R93)."""
        if held_back:
            await self._blocked(self.planned, [o for o in self.planned if o.client_order_id not in held_back],
                                "kill_switch")

    def _past_cutoff(self) -> bool:
        """C3: a rebalance sends nothing at or after close − `EXECUTION_CUTOFF`."""
        clock = self.market_clock
        if self.family != "rebalance" or clock is None or clock.next_close is None:
            return False
        close = _aware(clock.next_close)
        if close <= _aware(clock.timestamp):
            return False  # not this session's close: the market-closed check already ran
        return self.now() >= close - EXECUTION_CUTOFF

    async def _fit_buying_power(self, order: order_math.PlannedOrder, available: Decimal):
        """C3 buying-power reject: the remaining buys re-sized to what the broker will take."""
        if order.notional <= available:
            return order
        dollars = float(max(available, Decimal(0)) * order.reference_price / order.limit_price)
        cut = risk_layer.resize(order, dollars, self.fractionable.get(order.permaticker, False)) if dollars > 0 else None
        if cut is not None and cut.notional > available:
            cut = None
        await self.event("buy_resized", {"client_order_id": order.client_order_id, "symbol": order.symbol,
                                          "qty": order.qty, "resized_qty": None if cut is None else cut.qty,
                                          "buying_power": available})
        return cut

    # --- allocate ------------------------------------------------------------------------------------------------

    async def allocate_fills(self) -> None:
        async with self.factory() as session:
            latest = await session.scalar(
                select(func.max(QuantFill.filled_at)).where(QuantFill.source == "broker"))
        cursor = None if latest is None else _aware(latest) - FILL_CURSOR_OVERLAP
        fills = await call(self, "fills_since", cursor)
        for fill in sorted(fills, key=lambda f: (_aware(f.transacted_at), f.activity_id)):
            async with self.factory() as session:
                order = (await session.execute(select(QuantOrder).where(
                    QuantOrder.broker_order_id == fill.broker_order_id))).scalar_one_or_none()
                if order is None:
                    continue  # not the journal's: reconciliation's quantity check sees it
                try:
                    shares = await ledger.book_broker_fill(session, self.ctx, order, fill, now=self.now())
                except ValueError:
                    await session.rollback()
                    await self.event("unallocatable_fill", {"activity_id": fill.activity_id, "symbol": fill.symbol})
                    await self.freeze(int(order.permaticker), order.symbol, "unallocatable_fill")
                    self.alert(f"worker:unallocatable_fill:{fill.activity_id}", "P1", "unallocatable_fill",
                               f"A fill of {fill.symbol} could not be allocated; the symbol is frozen",
                               {"cycle_id": self.id})
                    continue
                await session.commit()
            if shares:
                self.counts["fills_booked"] += 1

    async def step_allocate(self) -> StepResult:
        if self.broker is None or not self.ctx.paper_book:
            return OK
        if self.family == "post_close":
            await execution.refresh_journal(self)
        await self.allocate_fills()
        if self.family == "post_close" and not self.dry_run:
            await self._book_crosses()
            await self._unfilled()
        if self.family == "post_close":
            await self._refresh_flags()
        return OK

    async def _refresh_flags(self) -> None:
        """Alpaca's tradable / fractionable flags (Q2, Q5) for the paper book's member tickers and
        held symbols not checked in `FLAGS_MAX_AGE`; a broker error is an `events` row, never a stop."""
        wanted = {t for d in self.ctx.paper_book if d.version is not None for t in d.version.tickers}
        wanted |= {pos.symbol for pos in self.ctx.ledger.values() if pos.qty != 0}
        if not wanted:
            return
        cutoff = self.now() - FLAGS_MAX_AGE
        async with self.factory() as session:
            due = set((await session.execute(select(QuantInstrument.ticker).where(
                QuantInstrument.ticker.in_(sorted(wanted)),
                or_(QuantInstrument.alpaca_checked_at.is_(None), QuantInstrument.alpaca_checked_at < cutoff)))).scalars())
            if not due:
                return
            try:
                counts = await assets.refresh_alpaca_flags(session, self.broker, due, now=self.now())
            except BrokerError as exc:
                await session.rollback()
                logger.warning("quant_cycle_alpaca_flags_failed error=%s", type(exc).__name__)
                await self.event("alpaca_flags_failed", {"error": type(exc).__name__, "code": exc.code})
                return
        await self.event("alpaca_flags_refreshed", counts)

    async def _book_crosses(self) -> None:
        async with self.factory() as session:
            planned = [r for r in (await session.execute(
                select(QuantEvent.payload).where(QuantEvent.cycle_id == order_math.cycle_id("rebalance", self.day),
                                                 QuantEvent.kind == "internal_cross_planned"))).scalars() if r]
        for cross in planned:
            p = int(cross["permaticker"])
            price = self.view.close_unadj(p) if self.view is not None else None
            if price is None:
                await self.event("internal_cross_unpriced", cross)
                continue
            async with self.factory() as session:
                booked = await ledger.book_cross(session, self.ctx, p, cross["symbol"],
                                                 {k: ctxdec(v) for k, v in cross["allocations"].items()},
                                                 ctxdec(price), day=self.day, filled_at=self.now())
                await session.commit()
            if booked:
                self.counts["fills_booked"] += 1

    # --- C3 detections ---------------------------------------------------------------------------------------------

    @staticmethod
    def _broker_down(reason: Optional[str]) -> bool:
        return bool(reason) and reason != "broker_auth" and (
            reason in BROKER_DOWN_REASONS or reason.startswith("broker_"))

    async def _quarantine(self, candidates) -> dict[int, str]:
        """Bad print / unapplied split (C3): symbols whose signal is frozen this cycle."""
        view, ctx = self.view, self.ctx
        if view is None or view.t < 1 or not candidates:
            return {}
        actions = await asyncio.to_thread(self.actions_loader, self.snapshot_info, view.session, view.session)
        acted = {int(a.permaticker) for a in actions} | {int(a.child_permaticker) for a in actions
                                                          if a.child_permaticker is not None}
        held = {pos.symbol for pos in ctx.ledger.values() if pos.qty != 0}
        lastday = {}
        if held:
            lastday = {p.symbol: p.lastday_price for p in await call(self, "positions")
                       if p.symbol in held and p.lastday_price is not None}
        out: dict[int, dict[str, Any]] = {}
        for p in sorted(candidates):
            close, before = view.close_unadj(p), view.close_unadj(p, view.t - 1)
            symbol = ctx.symbol_of(p) or view.ticker(p)
            if close is None:
                continue
            if before is not None and p not in acted:
                limit = BAD_PRINT_STOCK if view.symbol_info(p).kind == "stock" else BAD_PRINT_ETF
                move = close / before - 1.0
                if abs(move) > limit:
                    out[p] = {"symbol": symbol, "reason": "bad_print", "return": move, "limit": limit}
                    continue
            broker_close = lastday.get(symbol)
            if broker_close is not None and float(broker_close) > 0:
                gap = close / float(broker_close) - 1.0
                if abs(gap) > VENDOR_BROKER_GAP:
                    out[p] = {"symbol": symbol, "reason": "vendor_broker_mismatch", "vendor_close": close,
                              "broker_close": float(broker_close), "gap": gap}
        if out:
            async with self.factory() as session:
                for p, info in out.items():
                    await write_risk_event(session, scope="operational", kind="quarantine", action="signal_frozen",
                                           cycle_id=self.id, session_date=self.day, now=self.now(),
                                           detail={"permaticker": p, **info})
                await session.commit()
            for p, info in out.items():
                self.alert(f"worker:quarantine:{info['symbol']}:{view.session.isoformat()}", "P2", "quarantine",
                           f"{info['symbol']} quarantined ({info['reason']}): signal frozen, no buys",
                           {"cycle_id": self.id, "permaticker": p, **info})
        return {p: info["reason"] for p, info in out.items()}

    async def _watch_prices(self, dep: cyctx.Deployment, held, prices, at: dt.datetime) -> set[int]:
        """Frozen intraday price (C3): returns the symbols whose intraday check is suspended."""
        watch, suspended = ledger.risk_part(dep, "price_watch"), ledger.risk_part(dep, "intraday_suspended")
        changed, out = False, set()
        for p, pos in held.items():
            price, key = prices.get(pos.symbol), str(p)
            if price is None:
                continue
            seen = watch.get(key)
            if seen is None or ctxdec(seen.get("price")) != ctxdec(price):
                watch[key] = {"price": str(price), "since": at.isoformat()}
                changed = True
                if suspended.pop(key, None) is not None:
                    await self.event("intraday_monitor_resumed", {"permaticker": p, "symbol": pos.symbol},
                                     deployment_id=dep.id)
                continue
            since = _aware(dt.datetime.fromisoformat(seen["since"]))
            if at - since > FROZEN_PRICE_AFTER:
                out.add(p)
                if key not in suspended:
                    suspended[key] = {"symbol": pos.symbol, "price": str(price), "since": seen["since"]}
                    changed = True
                    async with self.factory() as session:
                        await write_risk_event(session, scope="position", kind="frozen_price",
                                               action="intraday_suspended", cycle_id=self.id, session_date=self.day,
                                               now=self.now(), deployment_id=dep.id,
                                               detail={"permaticker": p, "symbol": pos.symbol, "price": str(price),
                                                       "since": seen["since"]})
                        await session.commit()
                    self.alert(f"worker:frozen_price:{pos.symbol}:{self.day.isoformat()}", "P2", "frozen_price",
                               f"{pos.symbol}'s price has not moved for over 5 minutes; intraday stops suspended",
                               {"cycle_id": self.id, "symbol": pos.symbol})
        if changed:
            async with self.factory() as session:
                await ledger.flush_state(session, dep, "risk")
                await session.commit()
        return out

    async def _unfilled(self) -> None:
        """Unfilled day orders (C3): P3 per symbol, P2 after `UNFILLED_SESSIONS` sessions running."""
        days = [self.day]
        while len(days) < UNFILLED_SESSIONS:
            days.append(previous_session_day(days[-1]))
        async with self.factory() as session:
            found = (await session.execute(
                select(QuantOrder.permaticker, QuantOrder.symbol, QuantOrder.cycle_id, QuantOrder.quantity,
                       QuantOrder.filled_quantity, QuantOrder.status)
                .where(or_(*[QuantOrder.cycle_id.like(f"%:{d.isoformat()}") for d in days])))).all()
        unfilled: dict[int, set[str]] = {}
        symbols: dict[int, str] = {}
        for perma, symbol, cycle, qty, filled, status in found:
            if status in ("filled", "rejected", "submit_unknown") or ctxdec(filled or 0) >= ctxdec(qty):
                continue
            unfilled.setdefault(int(perma), set()).add(cycle.rsplit(":", 1)[-1])
            symbols[int(perma)] = symbol
        for perma, sessions in sorted(unfilled.items()):
            if self.day.isoformat() not in sessions:
                continue
            symbol = symbols[perma]
            detail = {"cycle_id": self.id, "symbol": symbol, "sessions": sorted(sessions)}
            if all(d.isoformat() in sessions for d in days):
                self.alert(f"worker:unfilled_streak:{symbol}", "P2", "unfilled_streak",
                           f"Orders for {symbol} went unfilled {UNFILLED_SESSIONS} sessions running (likely halted)",
                           detail)
            else:
                self.alert(f"worker:unfilled:{symbol}:{self.day.isoformat()}", "P3", "unfilled",
                           f"An order for {symbol} ended the day unfilled; recomputed next cycle", detail)
            await self.event("order_unfilled", detail)

    # --- reconcile -----------------------------------------------------------------------------------------------

    async def step_reconcile(self) -> StepResult:
        if self.family != "post_close" or self.broker is None or not self.ctx.paper_book:
            return OK
        self.positions = await call(self, "positions")
        reason = await reconcile.full(self)
        self.positions = await call(self, "positions")
        if reason in (None, "cash_mismatch"):
            return OK  # a small cash gap is a P1, not a reason to skip the day's NAVs
        if reason in PARTIAL_UPDATE_REASONS and self.reconcile_cash_reason in (None, "cash_mismatch"):
            await self._update_unaffected()
        return fail(reason)

    async def _update_unaffected(self) -> None:
        """R99: the break's deployments are paused and frozen; every other one still gets its NAV row,
        stops and pause triggers. The cycle still stops at `reconcile`."""
        self.partial_update = True
        try:
            await self.step_update()
        except (CycleStop, BrokerError, SQLAlchemyError) as exc:
            logger.warning("quant_cycle_partial_update_failed error=%s", type(exc).__name__)
        await self.event("partial_update", {"excluded": sorted(str(d) for d in self.nav_excluded)})

    # --- update --------------------------------------------------------------------------------------------------

    async def step_update(self) -> StepResult:
        if self.family == "rebalance" and self.dep_orders and not self.dry_run:
            async with self.factory() as session:
                for dep_id, (out, scale) in self.dep_orders.items():
                    dep = self.ctx.deployment(dep_id)
                    risk_state = ledger.wstate(dep, "risk")
                    if out.scale_in_force is not None:
                        risk_state["scale_in_force"] = out.scale_in_force
                    risk_state["scale"] = scale.scale
                    dep.state["carry"] = out.carry
                    await ledger.flush_state(session, dep, "risk", "carry")
                await session.commit()
        if self.family == "post_close" and self.view is not None and not self.dry_run:
            if self.broker is not None and self.ctx.paper_book and self.account is None:
                self.account = await call(self, "account")
            await nav.update_step(self)
            for dep, reason in self.deferred_pauses:
                await self.pause(dep, reason)
            if self.broker is not None and self.ctx.paper_book and not self.partial_update:
                await allocation.propose(self)
        return OK


def ctxdec(value: Any) -> Decimal:
    return cyctx.dec(value)


def sessions_behind(have: dt.date, expected: dt.date) -> int:
    """Sessions after `have` up to and including `expected` (0 when not behind)."""
    count, day = 0, expected
    while day > have and count < 30:
        count += 1
        day = previous_session_day(day)
    return count


async def run_cycle_job(
    payload: Mapping[str, Any], *, cfg: WorkerConfig, session_factory, code_version: str, job_id=None,
    broker_factory: Optional[Callable[[], Any]] = None, panel_loader: Optional[market.PanelLoader] = None,
    actions_loader: Optional[market.ActionsLoader] = None, clock: Optional[Callable[[], dt.datetime]] = None,
    sleep: Optional[Callable[[float], Any]] = None,
) -> dict[str, Any]:
    """Run one trading cycle (module docstring). Returns a JSON-able summary."""
    kind, day, dry_run = parse_payload(payload)
    activation = None
    if not dry_run and kind.split(":")[0] in FORCED_DRY_RUN_KINDS:
        activation = await dry_run_due(session_factory)
    cycle = Cycle(kind, day, dry_run, cfg=cfg, session_factory=session_factory, code_version=code_version,
                  job_id=job_id, broker_factory=broker_factory, panel_loader=panel_loader,
                  actions_loader=actions_loader, clock=clock, sleep=sleep, dry_run_forced=activation is not None)
    if activation is not None:
        logger.warning("quant_cycle_dry_run_forced cycle=%s activated_at=%s", cycle.id, activation.isoformat())
        await cycle.event(DRY_RUN_FORCED_EVENT, {"activated_at": activation, "requested_dry_run": False})
    return await cycle.run()


def qualifying_dry_run(payload: Any) -> bool:
    """A `cycle_dry_run` payload from a rebalance that reached the broker."""
    return isinstance(payload, Mapping) and payload.get("kind") == "rebalance" and payload.get("broker") is True


async def dry_run_due(session_factory) -> Optional[dt.datetime]:
    """The latest paper-book `activated_at` that no qualifying dry run has followed, or None.

    The paper book is `status = paper`, or `paused` with `mode = paper` (A11); a deployment with
    no `activated_at` is ignored (the API sets it at every activation). SELECT only (R2)."""
    async with session_factory() as session:
        latest = await session.scalar(select(func.max(QuantDeployment.activated_at)).where(or_(
            QuantDeployment.status == "paper",
            and_(QuantDeployment.status == "paused", QuantDeployment.mode == "paper"))))
        if latest is None:
            return None
        payloads = (await session.execute(select(QuantEvent.payload).where(
            QuantEvent.kind == DRY_RUN_EVENT, QuantEvent.occurred_at > latest))).scalars()
        if any(qualifying_dry_run(p) for p in payloads):
            return None
    return _aware(latest)
