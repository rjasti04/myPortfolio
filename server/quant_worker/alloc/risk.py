"""The live cycle's risk wrappers over `thresholds.py` (intent §10; R27, R64-R66).

The simulator applies `thresholds.py` to arrays over a whole panel; the live
cycle evaluates one position or one deployment at a time. These wrappers call
the *same* functions through the module attribute (`thresholds.stop_loss_hit`
…), so a live stop fires exactly when the backtest's would and a test can spy
on them (R27):

- `evaluate_position`: the position stop and the trailing stop (% or k x
  ATR(20)) on a long position, updating the high-water close;
- `cooldown_after_stop` / `reentry_ok`: 5 sessions, 31 after a losing stop
  when `account_type == "taxable"` - the paper account's type;
- `deployment_scale`: `budgets.risk_scale` x the drawdown ladder x realised-vol
  scaling x the account multiplier x the ramp, never above 1;
- `deployment_triggers`: the pause reasons (daily loss, `breakdown_multiple`,
  `active_breakdown`);
- protective exits (R65): they bypass the dollar caps but need a price
  confirmed on two polls (`confirm_price`), go out as a marketable limit 2%
  through it (`exit_limit_price`), and never sell more than is held
  (`protective_exit_qty`);
- `kill_switch_effects` (R66): cancel open buys, keep sells, generate nothing.
"""

from __future__ import annotations

import dataclasses
import datetime as dt
import math
from dataclasses import dataclass
from decimal import ROUND_DOWN, Decimal
from typing import Any, Iterable, Mapping, Optional, Sequence, Union

import numpy as np

from server.quant_worker.alloc import budgets, policy, thresholds
from server.quant_worker.alloc.thresholds import Thresholds

PAPER_ACCOUNT_TYPE = thresholds.TAXABLE
CONFIRM_MIN_GAP_S = 30.0
CONFIRM_MAX_DIFF = 0.02
EXIT_THROUGH = Decimal("0.02")

Number = Union[Decimal, float, int]


# --- thresholds from a deployment's settings ---------------------------------------------


def thresholds_from_settings(settings: Optional[Mapping[str, Any]] = None, **overrides: Any) -> Thresholds:
    """A `Thresholds` from a deployment's §10 settings, keyed like
    `policy.THRESHOLD_DEFAULTS` (a `deployment_risk_thresholds` row as a
    mapping); missing keys take those defaults. `overrides` go straight to
    `Thresholds` (e.g. `pause_sessions`)."""
    merged = {**policy.THRESHOLD_DEFAULTS, **dict(settings or {})}

    def num(key: str) -> Optional[float]:
        value = merged.get(key)
        return None if value is None else float(value)

    kind, value = merged.get("trailing_stop_kind"), num("trailing_stop_value")
    breakdown = num("breakdown_multiple") or 1.25
    args: dict[str, Any] = {
        "stop_loss_pct": num("stop_loss_pct"),
        "trailing_stop_pct": value if kind == "pct" else None,
        "trailing_stop_atr": value if kind == "atr" else None,
        "reentry_cooldown": int(merged.get("reentry_cooldown_sessions") or 0),
        "reentry_cooldown_taxable_loss": int(merged.get("losing_stop_cooldown_sessions") or 0),
        "drawdown_ladder": bool(merged.get("drawdown_ladder")),
        "daily_loss_pct": num("daily_loss_pct"),
        "vol_trigger_multiple": num("vol_breach_multiple") or 1.5,
        "breakdown_multiple": breakdown,
        "active_breakdown_multiple": breakdown,
    }
    args.update(overrides)
    return Thresholds(**args)


# --- position level ----------------------------------------------------------------------


@dataclass(frozen=True)
class PositionRisk:
    """A deployment's risk state in one symbol (`position_risk_state`)."""

    entry_price: Optional[float] = None
    high_water_price: Optional[float] = None
    stop_price: Optional[float] = None
    trailing_stop_price: Optional[float] = None
    cooldown_until: Optional[dt.date] = None
    last_stop_on: Optional[dt.date] = None


@dataclass(frozen=True)
class PositionCheck:
    exit: bool
    rule: Optional[str]  # "stop_loss" or "trailing_stop"
    risk: PositionRisk  # high water and stop levels after this price


def _finite(x: Any) -> Optional[float]:
    if x is None:
        return None
    x = float(x)
    return x if math.isfinite(x) else None


def evaluate_position(price: Number, qty: Number, risk: PositionRisk, thr: Thresholds, *,
                      atr: Optional[float] = None, update_high_water: bool = True) -> PositionCheck:
    """Check one position's stops at `price` (the close, or an intraday price
    with `update_high_water=False`: the trailing peak is the highest *close*
    since entry). Only long positions carry stops. The stop loss wins a tie, as
    in the simulator."""
    p = _finite(price)
    entry = _finite(risk.entry_price)
    if p is None or entry is None or not float(qty) > 0:
        return PositionCheck(False, None, risk)
    high = _finite(risk.high_water_price)
    if update_high_water:
        high = p if high is None else max(high, p)
    elif high is None:
        high = entry
    close = np.array([p])
    atr_arr = None if _finite(atr) is None else np.array([float(atr)])
    stop = bool(thresholds.stop_loss_hit(close, np.array([entry]), thr.stop_loss_pct)[0])
    trail = bool(thresholds.trailing_stop_hit(close, np.array([high]), pct=thr.trailing_stop_pct, atr=atr_arr,
                                              k=thr.trailing_stop_atr)[0])
    levels = []
    if thr.trailing_stop_pct is not None:
        levels.append(high * (1.0 - thr.trailing_stop_pct))
    if thr.trailing_stop_atr is not None and atr_arr is not None and atr_arr[0] > 0:
        levels.append(high - thr.trailing_stop_atr * float(atr_arr[0]))
    updated = dataclasses.replace(
        risk, high_water_price=high,
        stop_price=None if thr.stop_loss_pct is None else entry * (1.0 - thr.stop_loss_pct),
        trailing_stop_price=max(levels) if levels else None,
    )
    rule = "stop_loss" if stop else ("trailing_stop" if trail else None)
    return PositionCheck(rule is not None, rule, updated)


def cooldown_after_stop(losing: bool, thr: Thresholds, account_type: str = PAPER_ACCOUNT_TYPE) -> int:
    """Sessions a buy-back waits after a stop: 5; 31 after a losing stop in a taxable account."""
    return int(thresholds.cooldown_sessions(np.array([bool(losing)]), account_type, thr)[0])


def reentry_ok(signal_reset: bool, sessions_since_stop: int, losing: bool, thr: Thresholds,
               account_type: str = PAPER_ACCOUNT_TYPE) -> bool:
    """A buy-back after a stop needs the signal to have reset and the cool-down to have passed."""
    return bool(thresholds.reentry_allowed(np.array([bool(signal_reset)]), np.array([int(sessions_since_stop)]),
                                           np.array([bool(losing)]), account_type, thr)[0])


# --- deployment level --------------------------------------------------------------------


@dataclass(frozen=True)
class DeploymentScale:
    scale: float
    risk: float
    ladder: float
    vol: float
    account: float
    ramp: float
    vol_scaled: bool


def deployment_scale(thr: Thresholds, *, budget_vol: Optional[float], ex_ante: float, drawdown: float,
                     vol_fast: float, vol_slow: float, vol_scaled: bool, account_multiplier: float = 1.0,
                     ramp: float = 1.0) -> DeploymentScale:
    """The exposure multiplier for one deployment: `min(1, budget_vol / ex-ante)`
    x the drawdown ladder x realised-vol scaling x the account multiplier x the
    ramp fraction, clipped to [0, 1] - de-lever only. `vol_scaled` is the
    stored flag; the returned one is the new value to store."""
    risk_part = budgets.risk_scale(budget_vol, ex_ante)
    ladder = thresholds.ladder_exposure(drawdown, thr)
    vol, scaled = thresholds.vol_scale(vol_fast, vol_slow, budget_vol, vol_scaled, thr)
    account = min(1.0, max(0.0, float(account_multiplier)))
    ramp = min(1.0, max(0.0, float(ramp)))
    scale = min(1.0, max(0.0, risk_part * ladder * vol * account * ramp))
    return DeploymentScale(scale, risk_part, ladder, vol, account, ramp, scaled)


def deployment_triggers(thr: Thresholds, *, day_return: Optional[float], drawdown: Optional[float] = None,
                        worst_backtest_dd: Optional[float] = None, active_drawdown: Optional[float] = None,
                        worst_active_dd: Optional[float] = None, active_breakdown: bool = True,
                        portfolio_daily_loss: Optional[float] = None) -> list[str]:
    """Pause reasons for one deployment: `daily_loss` (the tighter of its own
    `daily_loss_pct` and C2's `deployment_daily_loss`, a negative return),
    `breakdown_multiple` (total drawdown beyond 1.25 x the backtest's worst)
    and `active_breakdown` (long-only factor, relative drawdown beyond 1.25 x
    the backtest's worst; only when the setting is on)."""
    reasons = []
    day_thr = thr
    if portfolio_daily_loss is not None and float(portfolio_daily_loss) < 0:
        pct = -float(portfolio_daily_loss)
        if thr.daily_loss_pct is None or pct < thr.daily_loss_pct:
            day_thr = dataclasses.replace(thr, daily_loss_pct=pct)
    day = _finite(day_return)
    if day is not None and thresholds.daily_loss_breached(day, day_thr):
        reasons.append("daily_loss")
    dd, worst = _finite(drawdown), _finite(worst_backtest_dd)
    if dd is not None and worst is not None and thresholds.breakdown_breached(dd, worst, thr):
        reasons.append("breakdown_multiple")
    add, worst_active = _finite(active_drawdown), _finite(worst_active_dd)
    if active_breakdown and add is not None and worst_active is not None and \
            thresholds.active_breakdown_breached(add, worst_active, thr):
        reasons.append("active_breakdown")
    return reasons


# --- protective exits (R65) --------------------------------------------------------------


def _seconds(at: Any) -> float:
    if isinstance(at, dt.datetime):
        if at.tzinfo is None:
            raise ValueError("poll times must be timezone-aware")
        return at.timestamp()
    return float(at)


def confirm_price(polls: Sequence[tuple[Any, Number]], *, min_gap_s: float = CONFIRM_MIN_GAP_S,
                  max_diff: float = CONFIRM_MAX_DIFF) -> Optional[Number]:
    """The latest price when it is confirmed: the most recent earlier poll at
    least `min_gap_s` seconds before it is within `max_diff` (2%) of it.
    Otherwise None - no confirmed price, no protective exit. A poll time is an
    aware datetime or epoch seconds; a missing or non-positive price is
    ignored."""
    valid = []
    for at, price in polls:
        p = _finite(price)
        if p is not None and p > 0:
            valid.append((_seconds(at), p, price))
    if len(valid) < 2:
        return None
    valid.sort(key=lambda poll: poll[0])
    last_at, last_p, last_raw = valid[-1]
    for at, p, _ in reversed(valid[:-1]):
        if last_at - at >= min_gap_s:
            return last_raw if abs(last_p / p - 1.0) <= max_diff + 1e-12 else None
    return None


def exit_limit_price(confirmed: Number, through: Decimal = EXIT_THROUGH) -> Decimal:
    """The marketable limit for a protective sell: `confirmed` x 0.98, rounded
    down to the tick (a cent; 0.0001 below $1) so it stays at least 2% through."""
    price = confirmed if isinstance(confirmed, Decimal) else Decimal(repr(float(confirmed)))
    if not price > 0:
        raise ValueError("confirmed price must be > 0")
    raw = price * (Decimal(1) - through)
    tick = Decimal("0.01") if raw >= 1 else Decimal("0.0001")
    return raw.quantize(tick, rounding=ROUND_DOWN)


def _dec(x: Number) -> Decimal:
    return x if isinstance(x, Decimal) else Decimal(repr(float(x))) if isinstance(x, float) else Decimal(x)


def protective_exit_qty(held: Number, requested: Number) -> Decimal:
    """Shares a protective exit may sell: at most what is held, never a buy.
    `held` is the deployment's signed position; `requested` the shares to sell
    (unsigned). Zero when nothing long is held or nothing is asked."""
    held_d, req_d = _dec(held), _dec(requested)
    if held_d <= 0 or req_d <= 0:
        return Decimal(0)
    return min(held_d, req_d)


@dataclass(frozen=True)
class ProtectiveExit:
    qty: Decimal
    limit_price: Decimal
    confirmed: Number


def protective_exit(held: Number, polls: Sequence[tuple[Any, Number]], requested: Optional[Number] = None
                    ) -> Optional[ProtectiveExit]:
    """A protective sell of `requested` (default: everything held), or None when
    the price is not confirmed or nothing is held. Dollar caps do not apply."""
    qty = protective_exit_qty(held, held if requested is None else requested)
    if qty <= 0:
        return None
    confirmed = confirm_price(polls)
    if confirmed is None:
        return None
    return ProtectiveExit(qty, exit_limit_price(confirmed), confirmed)


# --- kill switch (R66) -------------------------------------------------------------------


def _side(order: Any) -> str:
    side = order.get("side") if isinstance(order, Mapping) else getattr(order, "side", None)
    side = getattr(side, "value", side)
    if side not in ("buy", "sell"):
        raise ValueError(f"order has no buy/sell side: {order!r}")
    return side


def kill_switch_effects(open_orders: Iterable[Any]) -> tuple[list[Any], list[Any]]:
    """What engaging the kill switch does to the open orders: (to_cancel, keep) -
    every open buy is cancelled, every sell is kept. It generates no order: the
    switch halts new risk, and flattening stays the owner's action."""
    to_cancel, keep = [], []
    for order in open_orders:
        (to_cancel if _side(order) == "buy" else keep).append(order)
    return to_cancel, keep
