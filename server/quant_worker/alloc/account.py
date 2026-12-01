"""Account-level triggers (intent §9 "Account triggers", Appendix C2; R63, CB8).

| Trigger (limit key) | Default | Action |
| :--- | :--- | :--- |
| intraday vs. prior close (`account_intraday_reduce_only`) | ≤ −4% | only risk-reducing orders that day |
| intraday (`account_intraday_kill`) | ≤ −7% | kill switch |
| rolling 21-day (`account_rolling_21d`) | ≤ −12% | budgets x 0.5, held until the loss recovers above half the trigger (−6%) |
| drawdown from peak (`account_drawdown_75` / `_50` / `_kill`) | ≤ −15% / −20% / −25% | budgets x 0.75 / x 0.5 / kill switch |
| realised 20-day vol (`realised_vol_degross`) | > 18% | de-gross to the 10% account vol target |
| mean pairwise 20-day correlation (`pairwise_correlation`) | > 0.7 | one cluster: budgets x 1/√k |

Loss triggers fire at equality (a return ≤ the trigger); the two `max`
triggers fire strictly above. Budget multipliers compose by `min`. A missing
input (None or NaN) fires nothing and leaves the 21-day hold as it was.

The kill switch is reported, not engaged here: the cycle engages it (the
worker can engage, never release - R66) and `risk.kill_switch_effects` says
what that means for open orders.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional

from server.quant_worker.alloc import clusters, policy
from server.quant_worker.alloc.budgets import ACCOUNT_VOL_TARGET

ROLLING_RECOVERY_FRACTION = 0.5  # −12% trigger → hold until above −6%
STATE_KEY = "rolling_halved"

KEYS = (
    "account_intraday_reduce_only", "account_intraday_kill", "account_rolling_21d", "account_drawdown_75",
    "account_drawdown_50", "account_drawdown_kill", "realised_vol_degross", "pairwise_correlation",
)


@dataclass(frozen=True)
class AccountInputs:
    """Signed returns and drawdown as fractions (−0.05 = 5% down); vol annualised."""

    intraday_return: Optional[float] = None
    rolling_21d_return: Optional[float] = None
    drawdown: Optional[float] = None
    realised_vol_20d: Optional[float] = None
    mean_pairwise_corr: Optional[float] = None
    n_deployments: int = 0


@dataclass(frozen=True)
class AccountAction:
    reduce_only: bool = False
    kill: bool = False
    budget_multiplier: float = 1.0
    degross_to: Optional[float] = None  # a target annualised vol for the whole book
    one_cluster: bool = False
    reasons: tuple[str, ...] = ()
    state: dict[str, Any] = field(default_factory=dict)


def _value(x: Optional[float]) -> Optional[float]:
    if x is None:
        return None
    x = float(x)
    return x if math.isfinite(x) else None


def threshold(limits: Any, key: str) -> Optional[float]:
    """The trigger level for `key`: `limits.hard(key)` for a `portfolio.LimitTable`,
    else `limits[key]` (a number, or a `(soft, hard[, direction])` tuple), else
    `policy.PORTFOLIO_LIMITS`' hard value."""
    if limits is not None:
        if hasattr(limits, "hard") and callable(limits.hard):
            value = limits.hard(key)
            if value is not None:
                return float(value)
        elif key in limits:
            value = limits[key]
            if isinstance(value, (tuple, list)):
                value = value[1]
            if value is not None:
                return float(value)
    default = policy.PORTFOLIO_LIMIT_INDEX[key][1]
    return None if default is None else float(default)


def account_actions(inputs: AccountInputs, limits: Any = None,
                    prior_state: Optional[Mapping[str, Any]] = None) -> AccountAction:
    """Evaluate every account trigger; returns the composed action and the new
    hysteresis state (store it and pass it back next time). `limits` is a
    `portfolio.LimitTable` or a mapping of limit key → level (see `threshold`);
    absent keys take `policy.PORTFOLIO_LIMITS`' hard values."""
    prior = dict(prior_state or {})
    reasons: list[str] = []
    multiplier = 1.0
    reduce_only = kill = one_cluster = False
    degross_to = None

    def fired(key: str, value: Optional[float], loss: bool = True) -> bool:
        level = threshold(limits, key)
        if value is None or level is None:
            return False
        hit = value <= level if loss else value > level
        if hit:
            reasons.append(key)
        return hit

    intraday = _value(inputs.intraday_return)
    if fired("account_intraday_reduce_only", intraday):
        reduce_only = True
    if fired("account_intraday_kill", intraday):
        kill = True

    rolling = _value(inputs.rolling_21d_return)
    halved = bool(prior.get(STATE_KEY, False))
    trigger = threshold(limits, "account_rolling_21d")
    if rolling is not None and trigger is not None:
        if rolling <= trigger:
            halved = True
        elif halved and rolling > trigger * ROLLING_RECOVERY_FRACTION:
            halved = False
    if halved:
        reasons.append("account_rolling_21d")
        multiplier = min(multiplier, 0.5)

    dd = _value(inputs.drawdown)
    if fired("account_drawdown_75", dd):
        multiplier = min(multiplier, 0.75)
    if fired("account_drawdown_50", dd):
        multiplier = min(multiplier, 0.5)
    if fired("account_drawdown_kill", dd):
        kill = True

    if fired("realised_vol_degross", _value(inputs.realised_vol_20d), loss=False):
        degross_to = ACCOUNT_VOL_TARGET

    corr = _value(inputs.mean_pairwise_corr)
    limit = threshold(limits, "pairwise_correlation")
    if fired("pairwise_correlation", corr, loss=False):
        one_cluster = True
        multiplier = min(multiplier, clusters.correlation_rule(corr, max(1, int(inputs.n_deployments)), limit))

    if kill:
        reduce_only = True
    state = {**prior, STATE_KEY: halved}
    return AccountAction(reduce_only=reduce_only, kill=kill, budget_multiplier=multiplier, degross_to=degross_to,
                         one_cluster=one_cluster, reasons=tuple(reasons), state=state)
