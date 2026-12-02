"""What a template is, without its numerics (R17).

Standard library only (and so importable by the API, PR 3): a `TemplateSpec`
describes a template; the numbers it trades on live in its strategy module.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional, Protocol

Family = Literal["trend", "factor"]
# `list`: the owner's ticker list (or a list preset); `rule`: the point-in-time
# stock universe rule (top N by market cap, A4 Uv); `rule_or_list`: either.
UniverseKind = Literal["list", "rule", "rule_or_list"]
Schedule = Literal["daily", "weekly", "monthly", "quarterly"]

FAMILIES: tuple[str, ...] = ("trend", "factor")
UNIVERSE_KINDS: tuple[str, ...] = ("list", "rule", "rule_or_list")
SCHEDULES: tuple[str, ...] = ("daily", "weekly", "monthly", "quarterly")


@dataclass(frozen=True)
class OptionalRule:
    """One of a template's optional exits and filters (§6 table, A1-A6).

    `param` is the boolean field in the template's parameter model that turns
    it on; it is off by default, and turning it on counts as a trial (§6)."""

    id: str  # "X1", "X2" or "Q1"
    param: str
    name: str
    summary: str


@dataclass(frozen=True)
class TemplateSpec:
    """A template's catalog entry. Defaults are published values (§6)."""

    key: str  # one of `server.models.quant._base.TEMPLATES`
    label: str  # the appendices' short label: T1-T3, F1-F3
    name: str
    family: Family
    universe_kind: UniverseKind
    # Inclusive bounds on a ticker list's length; `max_tickers` None = no upper bound.
    min_tickers: int
    max_tickers: Optional[int]
    schedule: Schedule
    # Sessions of history a symbol needs before it can be traded (ticker validation, §8).
    warmup_sessions: int
    params_model: type  # a Pydantic model in `params.py`
    optional_rules: tuple[OptionalRule, ...]
    edge_source: str
    persists_because: str
    fails_when: str
    module: str  # the strategy module, imported lazily by `registry.strategy`
    # Trend templates refuse cash-like ETFs in their list (§8, R25).
    refuses_cash_like: bool = False
    # Whether a long/short variant exists - backtest-only (A1 `short_mode`, A4).
    backtest_only_short: bool = False


class Strategy(Protocol):
    """What a strategy module exports as `STRATEGY` (see `context.py` for the types).

    `signal_days` returns the session indices at whose close the template forms
    targets (its own schedule, tranches included). `targets` is called at each
    of them with data up to and including session `ctx.t` only - never later
    (R21) - and returns the deployment's target weights. A strategy holds no
    module-level state: everything it carries between signal days is in
    `ctx.state` and the returned `TargetResult.state`, which must stay
    JSON-serialisable (the live cycle stores it in `deployments.state`).
    """

    spec: TemplateSpec

    def signal_days(self, panel, params) -> "object":  # np.ndarray[int64], ascending
        ...

    def targets(self, ctx, params) -> "object":  # context.TargetResult
        ...
