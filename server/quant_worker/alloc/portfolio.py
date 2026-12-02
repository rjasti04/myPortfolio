"""Portfolio limits on the netted combined book (intent §9 "Portfolio limits", Appendix C2; R62).

Checked before each risk-increasing order on the positions of every paper
deployment combined; **an order that reduces risk always passes**:

| Key | Measure (fractions of account equity unless noted) |
| :--- | :--- |
| `gross_exposure` | Σ abs(position) |
| `short_gross` | Σ abs(short positions) |
| `net_beta` | abs(Σ position x beta to SPY) |
| `equity_asset_class` | Σ abs(position), stocks and equity ETFs |
| `commodities` | Σ abs(position), commodity funds |
| `single_country` | Σ abs(position) per ex-US country |
| `ticker_broad_etf` / `ticker_sector_etf` / `ticker_stock` | abs(position) per symbol, by kind (country ETFs are `sector_etf`) |
| `sector` | Σ abs(position) per sector, stocks and sector ETFs |
| `top10` | Σ of the ten largest abs(position) |
| `order_adv` | abs(order $) / 20-day ADV $ (per order) |
| `position_adv` | abs(position $) / 20-day ADV $ (per symbol) |
| `ex_ante_vol` | annualised EWMA vol of the book (`budgets.ex_ante_vol`, span 125) |
| `stress_loss` | the worst loss replaying Oct 2008, Mar 2020 and 2022 |
| `gap_loss` | one day, equities −20%, correlations → 1 |

`check` takes the orders in priority order (A0: risk exits → sells → buys,
|delta $| descending). Every order is split as `limits.split_reduction` does:
the part that moves a position toward zero passes unconditionally; the part
that grows |position| is granted, one order at a time, unless it would push a
measure that it *raises* above the limit - the soft level when the row has
one ("warn, block new risk"), else the hard one. A blocked order is reported
with level `"hard"` when it would also cross the hard level. On the resulting
book, measures above soft are `warnings` and measures above hard are
`derisk` ("hard: block + de-risk"): the cycle reduces, it is never told to buy.

The realised-vol de-gross and the account triggers are `account.py`'s; the
dollar layers are `limits.py`'s. Pure: the caller hands in prices, betas,
ADVs, the returns panel and the stress windows' returns (`STRESS_WINDOWS`);
nothing here fetches data.
"""

from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional, Sequence

import numpy as np

from server.quant_worker.alloc import budgets, policy

KINDS = ("stock", "broad_etf", "sector_etf")
ASSET_CLASSES = ("equity", "commodity", "fixed_income", "cash", "other")
HOME_COUNTRY = "US"
GAP_SHOCK = -0.20
TOP_N = 10
EPS = 1e-12

TICKER_LIMITS = {"stock": "ticker_stock", "broad_etf": "ticker_broad_etf", "sector_etf": "ticker_sector_etf"}
# Every C2 position and exposure limit `check` enforces, in `policy.PORTFOLIO_LIMITS` order.
CHECKED_LIMITS = (
    "gross_exposure", "short_gross", "net_beta", "equity_asset_class", "commodities", "single_country",
    "ticker_broad_etf", "ticker_sector_etf", "ticker_stock", "sector", "top10", "order_adv", "position_adv",
    "ex_ante_vol", "stress_loss", "gap_loss",
)
# The three replay windows (§9). The caller supplies each symbol's return over the
# window (first to last session, inclusive); a proxy for a symbol that did not trade.
STRESS_WINDOWS: dict[str, tuple[dt.date, dt.date]] = {
    "oct_2008": (dt.date(2008, 10, 1), dt.date(2008, 10, 31)),
    "mar_2020": (dt.date(2020, 3, 1), dt.date(2020, 3, 31)),
    "y2022": (dt.date(2022, 1, 1), dt.date(2022, 12, 31)),
}

SOFT = "soft"
HARD = "hard"


# --- the limit table -------------------------------------------------------------------


def _num(value: Any) -> Optional[float]:
    return None if value is None else float(value)


def _tighter(direction: str, a: Optional[float], b: Optional[float]) -> Optional[float]:
    if a is None:
        return b
    if b is None:
        return a
    return min(a, b) if direction == "max" else max(a, b)


@dataclass(frozen=True)
class LimitRow:
    soft: Optional[float]
    hard: Optional[float]
    direction: str = "max"

    @property
    def threshold(self) -> Optional[float]:
        """The level that blocks new risk: soft when set, else hard."""
        return self.soft if self.soft is not None else self.hard


@dataclass(frozen=True)
class LimitTable:
    """The C2 values in force: `policy.PORTFOLIO_LIMITS`, tightened by the owner's
    rows and the env ceiling. A key absent from `rows` is not checked."""

    rows: Mapping[str, LimitRow] = field(default_factory=dict)

    @classmethod
    def from_policy(cls, owner: Optional[Mapping[str, Any]] = None, *, max_gross: Optional[float] = None,
                    keys: Optional[Sequence[str]] = None) -> "LimitTable":
        """Build the table. `owner` maps a limit key to `(soft, hard)` or to an
        object with `.soft` / `.hard` (a `portfolio_risk_limits` row; one with
        `enabled` false is ignored). An owner value applies only where it is
        tighter (the API already refuses looser ones). `max_gross`
        (`QUANT_MAX_GROSS`) caps `gross_exposure`. `keys` restricts the table."""
        owner = owner or {}
        rows: dict[str, LimitRow] = {}
        for key, soft_d, hard_d, direction in policy.PORTFOLIO_LIMITS:
            if keys is not None and key not in keys:
                continue
            soft, hard = _num(soft_d), _num(hard_d)
            mine = owner.get(key)
            if mine is not None and getattr(mine, "enabled", True) is not False:
                o_soft, o_hard = (mine if isinstance(mine, (tuple, list)) else (mine.soft, mine.hard))
                soft = _tighter(direction, soft, _num(o_soft))
                hard = _tighter(direction, hard, _num(o_hard))
            if key == "gross_exposure" and max_gross is not None:
                hard = _tighter(direction, hard, float(max_gross))
            if soft is not None and hard is not None:
                soft = _tighter(direction, soft, hard)
            rows[key] = LimitRow(soft, hard, direction)
        return cls(rows)

    def row(self, key: str) -> Optional[LimitRow]:
        return self.rows.get(key)

    def soft(self, key: str) -> Optional[float]:
        row = self.rows.get(key)
        return None if row is None else row.soft

    def hard(self, key: str) -> Optional[float]:
        row = self.rows.get(key)
        return None if row is None else row.hard


# --- the state -------------------------------------------------------------------------


@dataclass(frozen=True)
class SymbolInfo:
    """What C2 needs to know about one symbol. `beta` (252-day, to SPY) defaults
    to 1 for equities and 0 otherwise; `adv` is the 20-day average dollar
    volume - unknown means no liquidity headroom (blocks growth)."""

    kind: str = "stock"
    asset_class: str = "equity"
    sector: Optional[str] = None
    country: Optional[str] = HOME_COUNTRY
    beta: Optional[float] = None
    adv: Optional[float] = None

    def __post_init__(self) -> None:
        if self.kind not in KINDS:
            raise ValueError(f"kind must be one of {KINDS}")
        if self.asset_class not in ASSET_CLASSES:
            raise ValueError(f"asset_class must be one of {ASSET_CLASSES}")

    @property
    def is_equity(self) -> bool:
        return self.asset_class == "equity"

    @property
    def effective_beta(self) -> float:
        if self.beta is not None and math.isfinite(self.beta):
            return float(self.beta)
        return 1.0 if self.is_equity else 0.0


@dataclass(frozen=True)
class PortfolioState:
    """The combined book. `positions`: signed dollars per permaticker. `returns`
    (L, N) are daily returns whose columns are `return_symbols`, for the
    ex-ante vol (omit both and `ex_ante_vol` is not evaluated). `scenarios`:
    per stress window, each symbol's return over it; `scenario_fallback`: the
    return for a symbol a window lacks (else the window's worst, or best for a
    short)."""

    equity: float
    positions: Mapping[int, float]
    symbols: Mapping[int, SymbolInfo]
    returns: Optional[np.ndarray] = None
    return_symbols: Sequence[int] = ()
    scenarios: Mapping[str, Mapping[int, float]] = field(default_factory=dict)
    scenario_fallback: Mapping[str, float] = field(default_factory=dict)


@dataclass(frozen=True)
class CheckResult:
    """`allowed`: the signed dollars each order may send (its reduction always;
    its growth unless blocked). `blocked`: (permaticker, limit_key, level) per
    refusal. `warnings` / `derisk`: limit keys above soft / hard on the
    resulting book. `values`: each measure's worst value on that book."""

    allowed: dict[int, float]
    blocked: list[tuple[int, str, str]]
    warnings: list[str]
    derisk: list[str]
    values: dict[str, float]

    @property
    def ok(self) -> bool:
        return not self.blocked


# --- scenarios -------------------------------------------------------------------------


def stress_replay(weights: Mapping[int, float], scenarios: Mapping[str, Mapping[int, float]],
                  fallback: Optional[Mapping[str, float]] = None) -> dict[str, float]:
    """The loss (positive = loss, a fraction of equity) of `weights` under each
    scenario: −Σ wᵢ·rᵢ with rᵢ the symbol's return over the window. A symbol a
    window lacks takes `fallback[name]`, else the window's worst return (best
    for a short), so a missing proxy never flatters the book."""
    fallback = fallback or {}
    out: dict[str, float] = {}
    for name, returns in scenarios.items():
        known = [float(v) for v in returns.values() if v is not None and math.isfinite(float(v))]
        pnl = 0.0
        for sym, w in weights.items():
            if not w:
                continue
            r = returns.get(sym)
            if r is None or not math.isfinite(float(r)):
                if name in fallback:
                    r = fallback[name]
                elif known:
                    r = min(known) if w > 0 else max(known)
                else:
                    raise ValueError(f"scenario {name!r} has no return for {sym} and no fallback")
            pnl += float(w) * float(r)
        out[name] = -pnl
    return out


def gap_loss(weights: Sequence[float], is_equity: Sequence[bool], shock: float = GAP_SHOCK) -> float:
    """C2's gap scenario: every equity moves `shock` (−20%) the same day
    (correlations → 1), everything else is flat. Returns the loss as a
    positive fraction (negative when the book is net short equities)."""
    w = np.asarray(weights, dtype=np.float64)
    eq = np.asarray(is_equity, dtype=bool)
    return float(-shock * float(w[eq].sum())) if w.size else 0.0


# --- measures --------------------------------------------------------------------------


def _info(state: PortfolioState, sym: int) -> SymbolInfo:
    try:
        return state.symbols[sym]
    except KeyError:
        raise ValueError(f"no SymbolInfo for permaticker {sym}") from None


def _measure(key: str, book: Mapping[int, float], state: PortfolioState) -> dict[Any, float]:
    """The measure behind `key` on `book`, per group (one group "all" for book-wide measures)."""
    e = float(state.equity)
    held = {s: v for s, v in book.items() if v}
    if key == "gross_exposure":
        return {"all": sum(abs(v) for v in held.values()) / e}
    if key == "short_gross":
        return {"all": sum(-v for v in held.values() if v < 0) / e}
    if key == "net_beta":
        return {"all": abs(sum(v * _info(state, s).effective_beta for s, v in held.items())) / e}
    if key == "equity_asset_class":
        return {"all": sum(abs(v) for s, v in held.items() if _info(state, s).is_equity) / e}
    if key == "commodities":
        return {"all": sum(abs(v) for s, v in held.items() if _info(state, s).asset_class == "commodity") / e}
    if key == "single_country":
        out: dict[Any, float] = {}
        for s, v in held.items():
            country = _info(state, s).country
            if country and country != HOME_COUNTRY:
                out[country] = out.get(country, 0.0) + abs(v) / e
        return out
    if key in TICKER_LIMITS.values():
        return {s: abs(v) / e for s, v in held.items() if TICKER_LIMITS[_info(state, s).kind] == key}
    if key == "sector":
        out = {}
        for s, v in held.items():
            info = _info(state, s)
            if info.sector and info.kind in ("stock", "sector_etf"):
                out[info.sector] = out.get(info.sector, 0.0) + abs(v) / e
        return out
    if key == "top10":
        return {"all": sum(sorted((abs(v) for v in held.values()), reverse=True)[:TOP_N]) / e}
    if key == "position_adv":
        out = {}
        for s, v in held.items():
            adv = _info(state, s).adv
            out[s] = abs(v) / adv if adv is not None and adv > 0 else math.inf
        return out
    if key == "ex_ante_vol":
        if state.returns is None:
            return {}
        cols = {s: i for i, s in enumerate(state.return_symbols)}
        missing = [s for s in held if s not in cols]
        if missing:
            raise ValueError(f"no returns column for {missing}")
        w = np.zeros(len(cols))
        for s, v in held.items():
            w[cols[s]] = v / e
        vol = budgets.ex_ante_vol(state.returns, w)
        return {"all": vol if math.isfinite(vol) else 0.0}
    if key == "stress_loss":
        if not state.scenarios:
            return {}
        losses = stress_replay({s: v / e for s, v in held.items()}, state.scenarios, state.scenario_fallback)
        return {"all": max(losses.values())}
    if key == "gap_loss":
        syms = list(held)
        return {"all": gap_loss([held[s] / e for s in syms], [_info(state, s).is_equity for s in syms])}
    raise KeyError(key)


def _order_adv(state: PortfolioState, sym: int, delta: float) -> float:
    adv = _info(state, sym).adv
    return abs(delta) / adv if adv is not None and adv > 0 else math.inf


def _breaches(key: str, row: LimitRow, before: Mapping[Any, float], after: Mapping[Any, float]) -> Optional[str]:
    """The level a raised group crosses, or None."""
    level = None
    for group, value in after.items():
        if value > before.get(group, 0.0) + EPS and value > row.threshold + EPS:
            if row.hard is not None and value > row.hard + EPS:
                return HARD
            level = SOFT
    return level


def _split(delta: float, held: float) -> tuple[float, float]:
    """(reduce, grow) as `limits.split_reduction`, for one order."""
    if delta * held < 0:
        reduce = math.copysign(min(abs(delta), abs(held)), delta)
        return reduce, delta - reduce
    return 0.0, delta


def check(state: PortfolioState, orders: Mapping[int, float], limits: Optional[LimitTable] = None) -> CheckResult:
    """Run C2 over `orders` (signed $ per permaticker, in priority order); see the module doc."""
    table = limits if limits is not None else LimitTable.from_policy()
    active = [(k, table.rows[k]) for k in CHECKED_LIMITS if k in table.rows and table.rows[k].threshold is not None]
    book_keys = [(k, row) for k, row in active if k != "order_adv"]
    book = {int(s): float(v) for s, v in state.positions.items()}
    allowed: dict[int, float] = {}
    growth: list[tuple[int, float, float]] = []
    for sym, delta in orders.items():
        sym, delta = int(sym), float(delta)
        _info(state, sym)
        reduce, grow = _split(delta, book.get(sym, 0.0))
        book[sym] = book.get(sym, 0.0) + reduce
        allowed[sym] = reduce
        if grow:
            growth.append((sym, grow, delta))

    blocked: list[tuple[int, str, str]] = []
    if not state.equity > 0:
        blocked = [(sym, "gross_exposure", HARD) for sym, _, _ in growth]
        return CheckResult(allowed, blocked, ["gross_exposure"], ["gross_exposure"], {"gross_exposure": math.inf})

    for sym, grow, delta in growth:
        refusals = []
        adv_row = table.rows.get("order_adv")
        if adv_row is not None and adv_row.threshold is not None:
            level = _breaches("order_adv", adv_row, {}, {sym: _order_adv(state, sym, delta)})
            if level:
                refusals.append(("order_adv", level))
        trial = dict(book)
        trial[sym] = trial.get(sym, 0.0) + grow
        for key, row in book_keys:
            level = _breaches(key, row, _measure(key, book, state), _measure(key, trial, state))
            if level:
                refusals.append((key, level))
        if refusals:
            blocked.extend((sym, key, level) for key, level in refusals)
        else:
            book = trial
            allowed[sym] += grow

    values: dict[str, float] = {}
    warnings: list[str] = []
    derisk: list[str] = []
    for key, row in book_keys:
        measure = _measure(key, book, state)
        if not measure:
            continue
        worst = max(measure.values())
        values[key] = worst
        if worst > row.threshold + EPS:
            warnings.append(key)
        if row.hard is not None and worst > row.hard + EPS:
            derisk.append(key)
    return CheckResult(allowed, blocked, warnings, derisk, values)
