"""Shared policy constants: §10 threshold defaults, the C2 limit table and the ramp
(PR 3 contract A5).

Standard library only. The API imports this module (to compare an owner's
change against the defaults and to write the ramp at activation) and PR 4's
cycle will, so both read one table. `alloc/__init__.py` imports nothing, which
keeps `from server.quant_worker.alloc import policy` free of NumPy.

**C2 (Appendix C2), checked on netted combined positions before each
risk-increasing order; risk-reducing orders always pass. Env ceilings cap every
number; the owner can only tighten.** A `max` limit is a positive upper bound
(soft warns and blocks new risk, hard blocks and de-risks). A `loss` trigger is
a negative return (intraday, rolling 21-day, drawdown from peak, one-day
deployment loss) and tighter is nearer zero. The C2 values are ceilings: the
API refuses a value looser than them and treats moving back toward them as a
loosening (A10).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Mapping, Optional

_D = Decimal

# §10 defaults, keyed like `server.schemas.quant.RiskThresholdsIn`. None = the rule is off.
THRESHOLD_DEFAULTS: dict[str, Any] = {
    "stop_loss_pct": None,
    "trailing_stop_kind": None,
    "trailing_stop_value": None,
    "reentry_cooldown_sessions": 5,
    "losing_stop_cooldown_sessions": 31,
    "stop_check": "close",
    "drawdown_ladder": True,
    "active_breakdown": True,
    "breakdown_multiple": _D("1.25"),
    "daily_loss_pct": _D("0.05"),
    "vol_breach_multiple": _D("1.5"),
}

# (key, soft, hard, direction), in `server.models.quant._base.PORTFOLIO_LIMIT_KEYS` order.
PORTFOLIO_LIMITS: tuple[tuple[str, Optional[Decimal], Optional[Decimal], str], ...] = (
    ("gross_exposure", _D("0.95"), _D("1.00"), "max"),
    ("short_gross", _D("0.20"), _D("0.30"), "max"),
    ("net_beta", _D("0.85"), _D("1.00"), "max"),
    ("equity_asset_class", _D("0.80"), _D("0.90"), "max"),
    ("commodities", _D("0.20"), _D("0.25"), "max"),
    ("single_country", _D("0.12"), _D("0.15"), "max"),
    ("ticker_broad_etf", _D("0.15"), _D("0.20"), "max"),
    ("ticker_sector_etf", _D("0.08"), _D("0.10"), "max"),
    ("ticker_stock", _D("0.025"), _D("0.03"), "max"),
    ("sector", _D("0.25"), _D("0.30"), "max"),
    ("top10", _D("0.45"), _D("0.50"), "max"),
    ("order_adv", _D("0.01"), _D("0.05"), "max"),
    ("position_adv", None, _D("0.02"), "max"),
    ("ex_ante_vol", _D("0.10"), _D("0.12"), "max"),
    ("realised_vol_degross", None, _D("0.18"), "max"),
    ("stress_loss", _D("0.20"), _D("0.25"), "max"),
    ("gap_loss", _D("0.12"), _D("0.15"), "max"),
    ("account_intraday_reduce_only", None, _D("-0.04"), "loss"),
    ("account_intraday_kill", None, _D("-0.07"), "loss"),
    ("account_rolling_21d", None, _D("-0.12"), "loss"),
    ("account_drawdown_75", None, _D("-0.15"), "loss"),
    ("account_drawdown_50", None, _D("-0.20"), "loss"),
    ("account_drawdown_kill", None, _D("-0.25"), "loss"),
    ("deployment_daily_loss", None, _D("-0.05"), "loss"),
    ("pairwise_correlation", None, _D("0.70"), "max"),
)
PORTFOLIO_LIMIT_INDEX: dict[str, tuple[Optional[Decimal], Optional[Decimal], str]] = {
    key: (soft, hard, direction) for key, soft, hard, direction in PORTFOLIO_LIMITS
}

# C1 step 5 / §8: a new deployment enters at 25% of its budget and adds 25% a month
# while its tracking error against its shadow stays in band.
RAMP_START = 0.25
RAMP_STEP = 0.25
RAMP_MAX = 1.0


def ramp_initial(on: date) -> dict[str, Any]:
    """The ramp state written at a paper activation (`deployments.state["ramp"]`, A9)."""
    return {"fraction": RAMP_START, "started_on": on.isoformat(), "last_step_on": None}


def ramp_advance(state: Mapping[str, Any], month_end: date, tracking_in_band: bool) -> dict[str, Any]:
    """The ramp after a completed month: +`RAMP_STEP` when the shadow tracking error stayed in
    band, held otherwise, capped at `RAMP_MAX`, and at most one step per calendar month (no
    step if the last one fell in `month_end`'s month). Returns a new dict."""
    out = dict(state)
    fraction = float(out.get("fraction", RAMP_START))
    last = out.get("last_step_on")
    if last is not None:
        last_day = last if isinstance(last, date) else date.fromisoformat(str(last))
        if (last_day.year, last_day.month) == (month_end.year, month_end.month):
            return out
    if not tracking_in_band or fraction >= RAMP_MAX:
        out["fraction"] = min(fraction, RAMP_MAX)
        return out
    out["fraction"] = min(RAMP_MAX, round(fraction + RAMP_STEP, 10))
    out["last_step_on"] = month_end.isoformat()
    return out
