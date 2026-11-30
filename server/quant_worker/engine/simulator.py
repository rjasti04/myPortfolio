"""The backtest simulator (intent §6-§7, §9-§10, A0; R21-R27, R40).

One deployment (`simulate`) or several netted into one book (`simulate_combined`,
R40) run session by session through the template's own strategy code
(`catalog/`), the cost table (`costs.py`), the fill conventions (`fills.py`)
and the same risk functions as the live cycle (`alloc/`, R27).

**The day loop**, for each session i in [start, end]:

1. *Open*: cash (the safe asset, BIL) grows with the cash index C; a position
   in a symbol past its last bar is closed out at last close × (1 + delisting
   return) (R19, `fills.py`).
2. *Fills*: the orders due at i execute - protective exits at the open with
   3× the half-spread, rebalances at the close (R22). Orders for the same
   symbol and kind are netted across deployments into one order; the fill is
   allocated back to each deployment's intent and its cost pro rata to
   |intent| (R40). An order whose symbol has no bar or no volume at i is
   dropped and recomputed at the next signal (A0). The cash leg of the
   session's fills is a safe-asset trade at the 1 bp tier.
3. *Close*: NAV, weights; then, in A0's priority:
   - **risk exits**: §10 position stops checked on the close of i become
     protective exits for the open of i+1; a same-session rebalance of that
     symbol is dropped and buys of it stay blocked until re-entry clears (the
     template's target went to ≤ 0 at a signal day after the stop and the
     cool-down passed: 5 sessions; 31 after a losing stop when
     `account_type == "taxable"`);
   - **signal day** (the template's `signal_days` ∩ [start, end − lag]): the
     template's targets at SIGNAL(i), scaled by the risk layer - drawdown
     ladder × realised-vol scaling × `budgets.risk_scale` (de-lever only) -
     with increases blocked for non-OK, stopped, or paused symbols; orders
     `delta$ = target·NAV − held$` (held includes orders in flight), skipped
     below $25, sorted sells → buys and |delta$| descending (ticker ascending
     on ties), then through the dollar limits (max $/position and gross
     refusals, max $/order clip-and-carry, the daily cap); each fills at i+lag;
   - **other sessions**: when the risk layer's exposure scale moved by
     `RISK_REBALANCE_TOLERANCE` (5%, relative) or more since the last
     rebalance, or is fully restored to 1, holdings are scaled to the new
     exposure (de- and re-risking); otherwise orders carried
     by a clip or the daily cap are re-sent through the limits - the next
     session, never the same one. A signal day replaces any carry.

**Accounting.** Positions are shares of the adjusted close P, so dividends
are in the price; a stale symbol is valued at its last close. The frictionless
NAV is the same share trades with no costs: it differs from the NAV only by
each session's costs compounded at C to the end, so R24's identity is exact.
Fills are all or nothing (a backtest has no partial fills), so "pro rata"
allocation hands each deployment its full intent.

Deterministic: no randomness, and every ordering has a total tie-break (R26).
The breakdown thresholds (`thresholds.breakdown_breached`,
`active_breakdown_breached`) need the backtest's own worst drawdown and are not
applied here.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional, Sequence

import numpy as np

from server.quant_worker.alloc import budgets, limits, thresholds
from server.quant_worker.alloc.limits import DollarLimits
from server.quant_worker.alloc.thresholds import Thresholds
from server.quant_worker.catalog import primitives, registry
from server.quant_worker.catalog.context import OK, Panel, SignalContext
from server.quant_worker.engine import fills
from server.quant_worker.engine.costs import CostModel
from server.quant_worker.engine.result import RoundTrip, SimResult

RISK_REBALANCE_TOLERANCE = 0.05
# A ladder or scale event is recorded when the exposure moves at least this much.
EVENT_SCALE_STEP = 0.05
TAXABLE = thresholds.TAXABLE


# --- configuration ----------------------------------------------------------------------


def _canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def config_hash(template: str, params: Optional[Mapping[str, Any]], tickers: Optional[Sequence[str]], universe: Any) -> str:
    """sha256 hex of the canonical JSON of (template, params, tickers, universe) - the bytes
    PR 3 stores in `deployment_versions.config_hash`.

    Canonical: `params` validated with every default applied (so `{}` and the
    published defaults hash alike), `tickers` sorted, keys sorted, no
    whitespace, UTF-8, NaN refused."""
    model = registry.validate_params(template, params)
    payload = {
        "template": template,
        "params": model.model_dump(mode="json"),
        "tickers": sorted(str(t) for t in (tickers or ())),
        "universe": universe,
    }
    return hashlib.sha256(_canonical(payload)).hexdigest()


@dataclass(frozen=True)
class DeploymentConfig:
    """One deployment's backtest. `start`/`end` are inclusive panel session indices
    (`end` None = the last session; the research job sets it to hide the holdout).
    `members` None = a rule universe: every panel column (the template applies the
    rule). `universe` is hashed with the rest; None = "list" or "rule" by `members`.
    `account_type` matters only for the re-entry cool-down ("taxable" = 31 sessions
    after a losing stop)."""

    name: str
    template: str
    params: Mapping[str, Any] = field(default_factory=dict)
    members: Optional[tuple[str, ...]] = None
    start: int = 0
    end: Optional[int] = None
    initial_nav: float = 1_000_000.0
    lag: int = fills.DEFAULT_LAG
    cost_multiplier: float = 1.0
    delisting_stress: bool = False
    limits: Optional[DollarLimits] = None
    thresholds: Optional[Thresholds] = None
    budget_vol: Optional[float] = None
    account_type: str = TAXABLE
    universe: Any = None

    def __post_init__(self) -> None:
        registry.spec(self.template)
        registry.validate_params(self.template, self.params)
        if self.members is not None:
            object.__setattr__(self, "members", tuple(self.members))
        fills.validate_lag(self.lag)
        if not (self.cost_multiplier > 0 and math.isfinite(self.cost_multiplier)):
            raise ValueError("cost_multiplier must be positive")
        if not (self.initial_nav > 0 and math.isfinite(self.initial_nav)):
            raise ValueError("initial_nav must be positive")
        if self.start < 0 or (self.end is not None and self.end <= self.start):
            raise ValueError("need 0 <= start < end")
        if self.budget_vol is not None and not self.budget_vol > 0:
            raise ValueError("budget_vol must be positive or None")
        if not self.account_type:
            raise ValueError("account_type is required")

    @property
    def universe_value(self) -> Any:
        if self.universe is not None:
            return self.universe
        return "list" if self.members is not None else "rule"

    def hash(self) -> str:
        return config_hash(self.template, self.params, self.members, self.universe_value)


# --- panel-derived arrays (memoised, causal) ----------------------------------------------


def _marks(panel: Panel) -> np.ndarray:
    """Adjusted close carried forward over missing bars (a stale symbol keeps its last price)."""
    def compute():
        close = panel.close
        valid = ~np.isnan(close)
        rows = np.where(valid, np.arange(close.shape[0])[:, None], 0)
        np.maximum.accumulate(rows, axis=0, out=rows)
        out = np.take_along_axis(close, rows, axis=0)
        out[np.cumsum(valid, axis=0) == 0] = np.nan
        return out
    return panel.memo("simulator:marks", compute)


def _simple_returns(panel: Panel) -> np.ndarray:
    def compute():
        marks = _marks(panel)
        out = np.zeros(marks.shape)
        with np.errstate(invalid="ignore", divide="ignore"):
            out[1:] = marks[1:] / marks[:-1] - 1.0
        out[~np.isfinite(out)] = 0.0
        return out
    return panel.memo("simulator:simple_returns", compute)


def _cash_growth(panel: Panel) -> np.ndarray:
    c = np.asarray(panel.cash, dtype=np.float64)
    out = np.ones(c.shape[0])
    with np.errstate(invalid="ignore", divide="ignore"):
        ratio = c[1:] / c[:-1]
    out[1:] = np.where(np.isfinite(ratio) & (ratio > 0), ratio, 1.0)
    return out


def _atr(panel: Panel, window: int) -> np.ndarray:
    return panel.memo(f"simulator:atr:{window}",
                      lambda: thresholds.average_true_range(panel.high, panel.low, panel.close, window))


# --- one deployment's book ----------------------------------------------------------------


@dataclass
class _Intent:
    book: int
    col: int
    shares: float
    kind: str
    cancelled: bool = False


class _Book:
    """A deployment's ledger and risk state through the day loop."""

    def __init__(self, book_id: int, panel: Panel, cfg: DeploymentConfig, strategy, start: int, end: int,
                 pending: dict[int, list[_Intent]]):
        self.id = book_id
        self.panel = panel
        self.cfg = cfg
        self.start, self.end = start, end
        self.pending_orders = pending
        self.strategy = strategy if strategy is not None else registry.strategy(cfg.template)
        self.params = registry.validate_params(cfg.template, cfg.params)
        n = panel.n_symbols
        if cfg.members is None:
            members = np.arange(n, dtype=np.int64)
        else:
            missing = [t for t in cfg.members if t not in panel.tickers]
            if missing:
                raise ValueError(f"{cfg.name}: tickers not in the panel: {', '.join(missing)}")
            members = np.array([panel.column(t) for t in cfg.members], dtype=np.int64)
        registry.validate_members(cfg.template, [panel.tickers[c] for c in members],
                                  [panel.asset_class[c] for c in members])
        self.members = members
        self.member_mask = np.zeros(n, dtype=bool)
        self.member_mask[members] = True
        days = np.asarray(self.strategy.signal_days(panel, self.params), dtype=np.int64)
        days = days[(days >= start) & (days <= end - cfg.lag)]
        self.signal_day = np.zeros(panel.n_sessions, dtype=bool)
        self.signal_day[days] = True
        self.n_signal_days = int(np.unique(days).size)
        self.ticker_rank = np.argsort(np.argsort(np.array(panel.tickers, dtype=object), kind="stable"), kind="stable")

        rows = end - start + 1
        self.shares = np.zeros(n)
        self.pending = np.zeros(n)
        self.cash = float(cfg.initial_nav)
        self.cost_carry = 0.0
        self.nav_prev = float(cfg.initial_nav)
        self.nav_peak = float(cfg.initial_nav)
        self.nav = np.zeros(rows)
        self.frictionless = np.zeros(rows)
        self.returns = np.zeros(rows)
        self.costs = np.zeros(rows)
        self.breakdown = {"spread": np.zeros(rows), "impact": np.zeros(rows), "fees": np.zeros(rows)}
        self.traded = np.zeros(rows)
        self.weights = np.zeros((rows, n))
        self.cash_w = np.zeros(rows)
        self.gross = np.zeros(rows)
        self.targets: dict[int, np.ndarray] = {}
        self.signals: dict[int, np.ndarray] = {}
        self.trips: list[RoundTrip] = []
        self.open_trips: dict[int, dict[str, float]] = {}
        self.events: list[dict[str, Any]] = []
        # risk state
        self.avg_entry = np.full(n, np.nan)
        self.peak = np.full(n, np.nan)
        self.stopped = np.zeros(n, dtype=bool)
        self.stop_trigger = np.full(n, -1, dtype=np.int64)
        self.stop_fill = np.full(n, -1, dtype=np.int64)
        self.stop_losing = np.zeros(n, dtype=bool)
        self.signal_reset = np.zeros(n, dtype=bool)
        self.paused_until = -1
        self.vol_scaled = False
        self.ladder_recorded = 1.0
        self.scale_in_force = 1.0
        self.base_weights = np.zeros(n)
        self.state: dict[str, Any] = {}
        self.carry = np.zeros(n)
        self.bankrupt = False

    # --- helpers ---

    def event(self, idx: int, kind: str, **detail: Any) -> None:
        self.events.append({"idx": int(idx), "kind": kind, **detail})

    def schedule(self, fill_idx: int, col: int, shares: float, kind: str) -> None:
        self.pending_orders.setdefault(fill_idx, []).append(_Intent(self.id, int(col), float(shares), kind))
        self.pending[col] += shares

    def cancel(self, first: int, col: int) -> None:
        """Cancel every order for `col` due at session `first` or later (a risk exit or a delisting wins)."""
        for idx, intents in self.pending_orders.items():
            if idx < first:
                continue
            for x in intents:
                if x.book == self.id and x.col == col and not x.cancelled:
                    x.cancelled = True
                    self.pending[col] -= x.shares
        self.pending[col] = 0.0 if abs(self.pending[col]) < 1e-12 else self.pending[col]
        self.carry[col] = 0.0

    # --- open ---

    def open_session(self, i: int, growth: float) -> None:
        if i > self.start:
            self.cash *= growth
            self.cost_carry *= growth
        for col in fills.delisted_on(self.panel, i):
            if self.shares[col] == 0 and self.pending[col] == 0:
                continue
            self.cancel(i, int(col))
            if self.shares[col] == 0:
                continue
            price, ret, reason = fills.delisting_exit_price(self.panel, int(col), stress=self.cfg.delisting_stress)
            shares = self.shares[col]
            self._trip_update(i, int(col), -shares, price, 0.0)
            self.cash += shares * price
            self.shares[col] = 0.0
            self.event(i, "delisted", column=int(col), reason=reason, delisting_return=ret, price=price)

    # --- fills ---

    def fill(self, i: int, col: int, dshares: float, price: float, cost: tuple[float, float, float], kind: str) -> None:
        r = i - self.start
        spread, impact, fees = cost
        total = spread + impact + fees
        entry_before = self.avg_entry[col]
        self._trip_update(i, col, dshares, price, total)
        old = self.shares[col]
        new = old + dshares
        if abs(new) <= 1e-9 * max(1.0, abs(old)):
            new = 0.0
        self.shares[col] = new
        self.cash -= dshares * price + total
        self.costs[r] += total
        self.cost_carry += total
        self.breakdown["spread"][r] += spread
        self.breakdown["impact"][r] += impact
        self.breakdown["fees"][r] += fees
        self.traded[r] += abs(dshares * price)
        if kind == fills.PROTECTIVE:
            self.stop_fill[col] = i
            self.stop_losing[col] = bool(np.isfinite(entry_before) and price < entry_before)
            self.event(i, "protective_exit", column=col, price=price, losing=bool(self.stop_losing[col]))

    def charge(self, i: int, cost: tuple[float, float, float]) -> None:
        """A cost with no position change (the safe-asset leg)."""
        r = i - self.start
        spread, impact, fees = cost
        total = spread + impact + fees
        self.cash -= total
        self.costs[r] += total
        self.cost_carry += total
        self.breakdown["spread"][r] += spread
        self.breakdown["impact"][r] += impact
        self.breakdown["fees"][r] += fees

    def _trip_update(self, i: int, col: int, dshares: float, price: float, cost: float) -> None:
        old = self.shares[col]
        new = old + dshares
        if old != 0 and np.sign(new) == -np.sign(old) and abs(new) > 1e-9 * abs(old):
            # A flip: close the trip on -old shares, open a new one on the rest.
            close_part = -old
            self._trip_update(i, col, close_part, price, cost * abs(close_part) / abs(dshares))
            self.shares[col] = 0.0
            self._trip_update(i, col, dshares - close_part, price, cost * abs(dshares - close_part) / abs(dshares))
            self.shares[col] = old  # the caller sets the final position
            return
        flow = -dshares * price - cost
        trip = self.open_trips.get(col)
        if trip is None:
            if dshares == 0:
                return
            self.open_trips[col] = {"entry": float(i), "flow": flow, "basis": abs(dshares * price)}
            self.avg_entry[col] = price
            self.peak[col] = price
            return
        trip["flow"] += flow
        if abs(new) > abs(old):
            trip["basis"] += abs(dshares * price)
            self.avg_entry[col] = (self.avg_entry[col] * abs(old) + price * abs(dshares)) / abs(new)
        if abs(new) <= 1e-9 * max(1.0, abs(old)):
            ret = trip["flow"] / trip["basis"] if trip["basis"] > 0 else 0.0
            self.trips.append(RoundTrip(column=col, entry_idx=int(trip["entry"]), exit_idx=i, ret=float(ret)))
            del self.open_trips[col]
            self.avg_entry[col] = np.nan
            self.peak[col] = np.nan

    # --- close ---

    def close_session(self, i: int, marks: np.ndarray, simple_returns: np.ndarray) -> None:
        r = i - self.start
        price = np.nan_to_num(marks, nan=0.0)
        values = self.shares * price
        nav = self.cash + float(values.sum())
        self.nav[r] = nav
        self.frictionless[r] = nav + self.cost_carry
        self.returns[r] = nav / self.nav_prev - 1.0 if r > 0 and self.nav_prev > 0 else 0.0
        if nav > 0:
            self.weights[r] = values / nav
            self.cash_w[r] = self.cash / nav
        self.gross[r] = float(np.abs(self.weights[r]).sum())
        self.nav_prev = nav
        self.nav_peak = max(self.nav_peak, nav)
        if nav <= 0:
            if not self.bankrupt:
                self.bankrupt = True
                self.event(i, "bankrupt", nav=nav)
            return
        held_long = self.shares > 0
        close = self.panel.close[i]
        with np.errstate(invalid="ignore"):
            self.peak = np.where(held_long & np.isfinite(close), np.fmax(self.peak, close), self.peak)

        stop_cols = self._check_stops(i)
        threshold_scale = self._threshold_scale(i, r, nav)
        if self.signal_day[i]:
            self._signal(i, r, nav, marks, threshold_scale, stop_cols, simple_returns)
        elif i + self.cfg.lag <= self.end:
            scale = min(1.0, threshold_scale * self._budget_scale(i, self.base_weights, simple_returns))
            if self.scale_in_force > 0 and (abs(scale / self.scale_in_force - 1.0) >= RISK_REBALANCE_TOLERANCE
                                            or (scale == 1.0 and self.scale_in_force < 1.0)):
                self._risk_rebalance(i, nav, marks, scale, stop_cols)
            elif np.any(self.carry != 0):
                self._send_carry(i, nav, marks, stop_cols)

    def _check_stops(self, i: int) -> np.ndarray:
        thr = self.cfg.thresholds
        if thr is None or not thr.any_position_stop:
            return np.zeros(0, dtype=np.int64)
        close = self.panel.close[i]
        hit = thresholds.stop_loss_hit(close, self.avg_entry, thr.stop_loss_pct)
        atr = _atr(self.panel, thr.atr_window)[i] if thr.trailing_stop_atr is not None else None
        hit |= thresholds.trailing_stop_hit(close, self.peak, pct=thr.trailing_stop_pct, atr=atr, k=thr.trailing_stop_atr)
        hit &= self.shares > 0
        cols = np.nonzero(hit)[0]
        for col in cols:
            col = int(col)
            self.cancel(i + 1, col)
            self.stopped[col] = True
            self.stop_trigger[col] = i
            self.signal_reset[col] = False
            rule = "stop_loss" if thresholds.stop_loss_hit(close[col:col + 1], self.avg_entry[col:col + 1],
                                                           thr.stop_loss_pct)[0] else "trailing_stop"
            self.event(i, rule, column=col, close=float(close[col]))
            if i + 1 <= self.end:
                shares = float(limits.cap_protective_exit(np.array([self.shares[col]]), np.array([-self.shares[col]]))[0])
                if shares != 0:
                    self.schedule(fills.protective_fill_idx(i), col, shares, fills.PROTECTIVE)
        return cols

    def _threshold_scale(self, i: int, r: int, nav: float) -> float:
        thr = self.cfg.thresholds
        if thr is None:
            return 1.0
        dd = thresholds.drawdown(nav, self.nav_peak)
        ladder = thresholds.ladder_exposure(dd, thr)
        if abs(ladder - self.ladder_recorded) >= EVENT_SCALE_STEP or (ladder == 1.0) != (self.ladder_recorded == 1.0):
            self.event(i, "ladder", exposure=ladder, drawdown=dd)
            self.ladder_recorded = ladder
        if r > 0 and thresholds.daily_loss_breached(float(self.returns[r]), thr):
            self.paused_until = i + thr.pause_sessions
            self.event(i, "pause", reason="daily_loss", day_return=float(self.returns[r]), until=self.paused_until)
        history = self.returns[1:r + 1]
        fast = thresholds.realised_vol(history, thr.vol_fast_window)
        slow = thresholds.realised_vol(history, thr.vol_slow_window)
        vol_scale, scaled = thresholds.vol_scale(fast, slow, self.cfg.budget_vol, self.vol_scaled, thr)
        if scaled != self.vol_scaled:
            self.event(i, "vol_scale_on" if scaled else "vol_scale_off", vol20=fast, vol63=slow)
            self.vol_scaled = scaled
        return ladder * vol_scale

    def _budget_scale(self, i: int, weights: np.ndarray, simple_returns: np.ndarray) -> float:
        if self.cfg.budget_vol is None:
            return 1.0
        cols = np.nonzero(weights)[0]
        lo = max(0, i - budgets.EWMA_WINDOW + 1)
        if cols.size * 2 > weights.size:  # a slice beats a gather when most columns are held
            window, w = simple_returns[lo:i + 1], weights
        else:
            window, w = simple_returns[lo:i + 1][:, cols], weights[cols]
        ex_ante = budgets.ex_ante_vol(window, w) if cols.size else math.nan
        return budgets.risk_scale(self.cfg.budget_vol, ex_ante)

    def _guard(self, i: int, target: np.ndarray, held: np.ndarray) -> np.ndarray:
        """No increase (no buys) for a non-OK, stopped or paused symbol; reductions pass."""
        block = primitives.status(self.panel, i) != OK
        block |= self.stopped
        if i <= self.paused_until:
            block[:] = True
        if not block.any():
            return target
        guarded = np.where(block, np.clip(target, np.minimum(0.0, held), np.maximum(0.0, held)), target)
        blocked = np.nonzero(np.abs(guarded - target) > 1e-12)[0]
        if blocked.size:
            self.event(i, "blocked_increase", columns=[int(c) for c in blocked])
        return guarded

    def _signal(self, i: int, r: int, nav: float, marks: np.ndarray, threshold_scale: float, stop_cols: np.ndarray,
                simple_returns: np.ndarray) -> None:
        price = np.nan_to_num(marks, nan=0.0)
        ctx = SignalContext(panel=self.panel, t=i, members=self.members.copy(), held=self.shares * price / nav,
                            returns=self.returns[:r + 1].copy(), state=dict(self.state))
        result = self.strategy.targets(ctx, self.params)
        weights = np.asarray(result.weights, dtype=np.float64)
        if weights.shape != (self.panel.n_symbols,) or not np.all(np.isfinite(weights)):
            raise ValueError(f"{self.cfg.name}: targets at {i} must be {self.panel.n_symbols} finite weights")
        if np.any(weights[~self.member_mask] != 0):
            raise ValueError(f"{self.cfg.name}: targets at {i} weight a non-member")
        self.targets[i] = weights.copy()
        signal = np.full(self.panel.n_symbols, np.nan) if result.signal is None else np.asarray(result.signal, dtype=np.float64)
        self.signals[i] = signal.copy()
        self.state = dict(result.state)
        if result.frozen:
            self.event(i, "frozen", columns=[int(c) for c in result.frozen])
        self.base_weights = weights.copy()

        thr = self.cfg.thresholds
        if thr is not None:
            after = self.stopped & (self.stop_trigger < i)
            self.signal_reset |= after & (weights <= 0)
            since = np.where(self.stop_fill >= 0, i - self.stop_fill, 0)
            allowed = thresholds.reentry_allowed(self.signal_reset, since, self.stop_losing, self.cfg.account_type, thr)
            cleared = self.stopped & allowed
            if cleared.any():
                self.event(i, "reentry_cleared", columns=[int(c) for c in np.nonzero(cleared)[0]])
                self.stopped &= ~cleared

        scale = min(1.0, threshold_scale * self._budget_scale(i, weights, simple_returns))
        if abs(scale - 1.0) >= EVENT_SCALE_STEP:
            self.event(i, "exposure_scaled", scale=scale)
        self.scale_in_force = scale
        self._assemble(i, weights * scale, nav, marks, stop_cols)

    def _risk_rebalance(self, i: int, nav: float, marks: np.ndarray, scale: float, stop_cols: np.ndarray) -> None:
        price = np.nan_to_num(marks, nan=0.0)
        held = (self.shares + self.pending) * price / nav
        ratio = scale / self.scale_in_force
        self.event(i, "risk_rebalance", scale=scale, previous=self.scale_in_force)
        self.scale_in_force = scale
        self._assemble(i, held * ratio, nav, marks, stop_cols)

    def _assemble(self, i: int, target: np.ndarray, nav: float, marks: np.ndarray, stop_cols: np.ndarray) -> None:
        price = np.nan_to_num(marks, nan=0.0)
        held_shares = self.shares + self.pending
        held = held_shares * price
        target = self._guard(i, target, held / nav)
        delta = target * nav - held
        delta[stop_cols] = 0.0
        delta[price <= 0] = 0.0
        full_exit = (target == 0) & (held_shares != 0)
        self._send(i, delta, held, price, full_exit, held_shares)

    def _send_carry(self, i: int, nav: float, marks: np.ndarray, stop_cols: np.ndarray) -> None:
        price = np.nan_to_num(marks, nan=0.0)
        held_shares = self.shares + self.pending
        held = held_shares * price
        carry = self.carry.copy()
        reduce, grow = limits.split_reduction(carry, held)
        # A carried order never flips a position: a carried sell stops at flat.
        grow = np.where(np.sign(carry) * np.sign(held) < 0, 0.0, grow)
        target = (held + reduce + grow) / nav
        target = self._guard(i, target, held / nav)
        delta = target * nav - held
        delta[stop_cols] = 0.0
        delta[price <= 0] = 0.0
        full_exit = (np.abs(held + delta) <= 1e-9 * np.maximum(1.0, np.abs(held))) & (held_shares != 0)
        self._send(i, delta, held, price, full_exit, held_shares)

    def _send(self, i: int, delta: np.ndarray, held: np.ndarray, price: np.ndarray, full_exit: np.ndarray,
              held_shares: np.ndarray) -> None:
        """A0 order assembly and the dollar limits; schedules fills at i + lag."""
        cols = np.nonzero(limits.skip_small(delta))[0]
        d = delta[cols]
        order = np.lexsort((self.ticker_rank[cols], -np.abs(d), d > 0))  # sells first, largest first
        cols, d = cols[order], d[order]
        requested = d.copy()
        carry = np.zeros_like(self.carry)
        lim = self.cfg.limits
        if lim is not None:
            nav = self.nav_prev
            h = held[cols]
            d, refused_position = limits.limit_position(d, h, lim.position_cap)
            d, refused_gross = limits.refuse_increases(d, h, gross_held=float(np.abs(held).sum()), limit=lim.gross_limit(nav))
            d, clipped = limits.clip_order(d, lim.order_cap)
            d, deferred = limits.apply_daily_cap(d, lim.daily_cap)
            carry[cols] = clipped + deferred
            for kind, amounts in (("refused", refused_position + refused_gross), ("clipped", clipped), ("deferred", deferred)):
                hit = np.nonzero(np.abs(amounts) > 0)[0]
                if hit.size:
                    self.event(i, kind, columns=[int(cols[k]) for k in hit], dollars=[float(amounts[k]) for k in hit])
        self.carry = carry
        fill_idx = fills.rebalance_fill_idx(i, self.cfg.lag)
        for k in np.nonzero(limits.skip_small(d))[0]:
            col = int(cols[k])
            if full_exit[col] and d[k] == requested[k]:
                shares = -held_shares[col]
            else:
                shares = d[k] / price[col]
            if shares != 0:
                self.schedule(fill_idx, col, float(shares), fills.REBALANCE)

    # --- result ---

    def result(self, marks_end: np.ndarray) -> SimResult:
        end = self.end
        price = np.nan_to_num(marks_end, nan=0.0)
        trips = list(self.trips)
        for col, trip in sorted(self.open_trips.items()):
            value = self.shares[col] * price[col]
            ret = (trip["flow"] + value) / trip["basis"] if trip["basis"] > 0 else 0.0
            trips.append(RoundTrip(column=col, entry_idx=int(trip["entry"]), exit_idx=end, ret=float(ret), open=True))
        trips.sort(key=lambda t: (t.entry_idx, t.column, t.exit_idx))
        cfg = self.cfg
        return _assemble_result(
            start=self.start, panel=self.panel, nav=self.nav, frictionless=self.frictionless, costs=self.costs,
            breakdown=self.breakdown, weights=self.weights, cash_w=self.cash_w, traded=self.traded,
            initial_nav=cfg.initial_nav, targets=self.targets, signals=self.signals, trips=trips,
            events=self.events, config_hash=cfg.hash(),
            notes={"name": cfg.name, "template": cfg.template, "lag": cfg.lag, "cost_multiplier": cfg.cost_multiplier,
                   "delisting_stress": cfg.delisting_stress, "account_type": cfg.account_type,
                   "signal_days": self.n_signal_days, "initial_nav": cfg.initial_nav},
        )


def _assemble_result(*, start: int, panel: Panel, nav: np.ndarray, frictionless: np.ndarray, costs: np.ndarray,
                     breakdown: dict[str, np.ndarray], weights: np.ndarray, cash_w: np.ndarray, traded: np.ndarray,
                     initial_nav: float, targets, signals, trips, events, config_hash: Optional[str],
                     notes: dict[str, Any], components: Optional[dict[str, SimResult]] = None) -> SimResult:
    rows = nav.shape[0]
    previous = np.empty(rows)
    previous[0] = initial_nav
    previous[1:] = nav[:-1]
    with np.errstate(invalid="ignore", divide="ignore"):
        returns = np.where(previous > 0, nav / previous - 1.0, 0.0)
        cost_returns = np.where(previous > 0, costs / previous, 0.0)
        turnover = np.where(previous > 0, traded / previous, 0.0)
    returns[0] = 0.0
    return SimResult(
        start=start,
        sessions=panel.sessions[start:start + rows].copy(),
        nav=nav,
        returns=returns,
        frictionless_nav=frictionless,
        gross_returns=returns + cost_returns,
        costs=costs,
        cost_returns=cost_returns,
        cost_breakdown=breakdown,
        weights=weights,
        cash_weight=cash_w,
        gross_exposure=np.abs(weights).sum(axis=1),
        traded_notional=traded,
        turnover=turnover,
        targets=targets,
        signals=signals,
        round_trips=trips,
        events=events,
        components=components or {},
        config_hash=config_hash,
        notes=notes,
    )


# --- the engine -----------------------------------------------------------------------------


def _execute(i: int, intents: list[_Intent], books: list[_Book], model: CostModel, panel: Panel) -> float:
    """Net, fill and cost the orders due at session i; returns the netted traded notional."""
    live = [x for x in intents if not x.cancelled]
    for x in live:
        books[x.book].pending[x.col] -= x.shares
        if x.kind == fills.PROTECTIVE:
            book = books[x.book]
            x.shares = float(limits.cap_protective_exit(np.array([book.shares[x.col]]), np.array([x.shares]))[0])
    flows = np.zeros(len(books))
    traded = 0.0
    for kind in fills.KINDS:
        group = [x for x in live if x.kind == kind and x.shares != 0]
        if not group:
            continue
        cols = np.array([x.col for x in group], dtype=np.int64)
        shares = np.array([x.shares for x in group])
        ucols, inverse = np.unique(cols, return_inverse=True)
        net = np.zeros(ucols.size)
        gross = np.zeros(ucols.size)
        np.add.at(net, inverse, shares)
        np.add.at(gross, inverse, np.abs(shares))
        ok = fills.fillable(panel, i, ucols, kind)
        price = fills.fill_prices(panel, i, ucols, kind)
        notional = np.where(ok, net * np.nan_to_num(price), 0.0)
        cost = model.symbol_costs(i, ucols, notional, net < 0, protective=kind == fills.PROTECTIVE)
        traded += float(np.abs(notional).sum())
        for j, x in enumerate(group):
            u = inverse[j]
            book = books[x.book]
            if not ok[u]:
                book.event(i, "unfilled", column=x.col, order=kind, shares=x.shares)
                continue
            share = abs(x.shares) / gross[u] if gross[u] > 0 else 0.0
            book.fill(i, x.col, x.shares, float(price[u]),
                      (float(cost.spread[u]) * share, float(cost.impact[u]) * share, float(cost.fees[u]) * share), kind)
            flows[x.book] += x.shares * float(price[u])  # dollars out of (> 0) the safe asset
    if np.any(flows != 0):
        net_flow = float(-flows.sum())  # into the safe asset when > 0
        cost = model.safe_asset_costs(i, net_flow)
        total = float(np.abs(flows).sum())
        for b, flow in enumerate(flows):
            if flow != 0:
                share = abs(flow) / total
                books[b].charge(i, (float(cost.spread[0]) * share, float(cost.impact[0]) * share, float(cost.fees[0]) * share))
    return traded


def _run(panel: Panel, configs: Sequence[DeploymentConfig], strategies: Sequence[Any]) -> tuple[list[_Book], np.ndarray]:
    if not configs:
        raise ValueError("at least one deployment is required")
    names = [c.name for c in configs]
    if len(set(names)) != len(names):
        raise ValueError("deployment names must be unique")
    start = configs[0].start
    end = configs[0].end if configs[0].end is not None else panel.n_sessions - 1
    for c in configs:
        c_end = c.end if c.end is not None else panel.n_sessions - 1
        if (c.start, c_end) != (start, end):
            raise ValueError("combined deployments must share start and end")
        if c.cost_multiplier != configs[0].cost_multiplier:
            raise ValueError("combined deployments must share cost_multiplier")
    if not 0 <= start < end < panel.n_sessions:
        raise ValueError(f"window [{start}, {end}] is outside the panel's {panel.n_sessions} sessions")
    model = CostModel(panel, configs[0].cost_multiplier)
    pending: dict[int, list[_Intent]] = {}
    books = [_Book(k, panel, c, s, start, end, pending) for k, (c, s) in enumerate(zip(configs, strategies, strict=True))]
    marks = _marks(panel)
    simple_returns = _simple_returns(panel)
    growth = _cash_growth(panel)
    traded = np.zeros(end - start + 1)
    for i in range(start, end + 1):
        for book in books:
            book.open_session(i, float(growth[i]))
        traded[i - start] = _execute(i, pending.pop(i, []), books, model, panel)
        for book in books:
            book.close_session(i, marks[i], simple_returns)
    return books, traded


def simulate(panel: Panel, config: DeploymentConfig, *, strategy=None) -> SimResult:
    """Backtest one deployment. `strategy` overrides `registry.strategy(config.template)` (tests)."""
    books, _ = _run(panel, [config], [strategy])
    return books[0].result(_marks(panel)[books[0].end])


def simulate_combined(panel: Panel, configs: Sequence[DeploymentConfig], *,
                      strategies: Optional[Sequence[Any]] = None) -> SimResult:
    """Backtest several deployments as one netted book (R40).

    Each deployment's orders are dollar intents; per session, symbol and kind they
    are netted into one order (A buys 10, B sells 4 → one +6), the fill goes back to
    each intent and the netted order's cost is shared pro rata to |intent|.
    `components` holds each deployment's own result (its allocated fills and
    costs); the combined NAV is their sum and its `traded_notional` the netted
    flow, never more than the components' total. Deployment-level limits apply
    to each deployment's own intents before netting; the global
    `max_active_deployments` is checked against the count. Combined deployments
    must share the window and the cost multiplier."""
    configs = list(configs)
    strategies = list(strategies) if strategies is not None else [None] * len(configs)
    if len(strategies) != len(configs):
        raise ValueError("one strategy (or None) per config")
    for c in configs:
        limits.check_active_deployments(len(configs), c.limits)
    books, traded = _run(panel, configs, strategies)
    marks_end = _marks(panel)[books[0].end]
    components = {b.cfg.name: b.result(marks_end) for b in books}
    parts = list(components.values())
    nav = np.sum([p.nav for p in parts], axis=0)
    values = np.sum([p.weights * p.nav[:, None] for p in parts], axis=0)
    cash_values = np.sum([p.cash_weight * p.nav for p in parts], axis=0)
    safe_nav = np.where(nav > 0, nav, 1.0)
    events = [{**e, "deployment": b.cfg.name} for b in books for e in b.events]
    events.sort(key=lambda e: e["idx"])
    combined_hash = hashlib.sha256(_canonical(sorted([name, p.config_hash] for name, p in components.items()))).hexdigest()
    return _assemble_result(
        start=books[0].start, panel=panel, nav=nav,
        frictionless=np.sum([p.frictionless_nav for p in parts], axis=0),
        costs=np.sum([p.costs for p in parts], axis=0),
        breakdown={k: np.sum([p.cost_breakdown[k] for p in parts], axis=0) for k in ("spread", "impact", "fees")},
        weights=values / safe_nav[:, None], cash_w=cash_values / safe_nav, traded=traded,
        initial_nav=float(sum(c.initial_nav for c in configs)), targets={}, signals={}, trips=[], events=events,
        config_hash=combined_hash, components=components,
        notes={"deployments": [c.name for c in configs], "cost_multiplier": configs[0].cost_multiplier},
    )
