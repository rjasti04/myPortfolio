"""Ticker search and validation (intent §8; R46; spec "PR 3 contract", Ticker rules).

The API cannot read the Parquet lake (R4), so every rule runs against
`quant.instruments`, the reference the worker refreshes after each passed
snapshot (A1). Per ticker, refused: `duplicate_ticker`, `unknown_ticker`,
`delisted`, `insufficient_history` (sessions < the template's warm-up),
`etf_too_new` (a fund with < 252 sessions), `etf_illiquid` (a fund whose
63-session median dollar volume is below $5M or unknown),
`leveraged_or_inverse`, `cash_like` (only for a template that refuses
cash-like funds) and `alpaca_not_tradable`. Warned: `alpaca_not_fractionable`
(whole-share rounding), `alpaca_unchecked` (PR 4's broker client has not
looked yet) and `asset_class_assumed`. Per list, refused: `list_not_allowed`
(a rule-only template), `list_too_short`, `list_too_long`.

A symbol held by several permatickers resolves to the listed one, else the
latest delisted one. Asset class: the owner's override wins; otherwise a stock
is `equity`, a fund takes the curated class, and an unknown fund is assumed
`equity` with a warning. A curated cash-like fund is refused by a trend
template whatever class the owner gives it, so an override cannot smuggle a
T-bill fund past R25.
"""

from dataclasses import dataclass, field
from datetime import date
from typing import Iterable, Mapping, Optional, Sequence

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import QuantDataSnapshot, QuantInstrument
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.base import TemplateSpec
from server.schemas.quant import TickerIssue, TickerOut
from server.services.quant.instruments_catalog import ASSET_CLASS_BY_TICKER, CASH_LIKE, LEVERAGED_INVERSE

ETF_MIN_SESSIONS = 252
ETF_MIN_DOLLAR_VOLUME = 5_000_000.0
SEARCH_LIMIT = 20
CASH = "cash"
EQUITY = "equity"

_MESSAGES = {
    "duplicate_ticker": "listed more than once",
    "unknown_ticker": "not in the instrument reference",
    "delisted": "delisted",
    "insufficient_history": "fewer sessions of history than the template's warm-up ({need})",
    "etf_too_new": f"a fund with fewer than {ETF_MIN_SESSIONS} sessions of history",
    "etf_illiquid": "a fund whose 63-session median dollar volume is below $5M or unknown",
    "leveraged_or_inverse": "a leveraged or inverse fund (curated list)",
    "cash_like": "a cash-like fund, which this template refuses",
    "alpaca_not_tradable": "not tradable at the broker",
    "alpaca_not_fractionable": "not fractionable at the broker: orders round to whole shares",
    "alpaca_unchecked": "not yet checked against the broker",
    "asset_class_assumed": "not in the curated asset-class list: assumed equity",
    "list_not_allowed": "this template takes the rule universe, not a ticker list",
    "list_too_short": "fewer tickers than the template's minimum ({need})",
    "list_too_long": "more tickers than the template's maximum ({need})",
}
_WARN = frozenset({"alpaca_not_fractionable", "alpaca_unchecked", "asset_class_assumed"})
# Each code's rule family (R136): a refusal reads "dropped by the liquidity rule", not a code.
RULES = {
    "duplicate_ticker": "list", "list_not_allowed": "list", "list_too_short": "list", "list_too_long": "list",
    "unknown_ticker": "reference", "delisted": "reference",
    "insufficient_history": "history", "etf_too_new": "history",
    "etf_illiquid": "liquidity",
    "leveraged_or_inverse": "fund_type", "cash_like": "fund_type",
    "alpaca_not_tradable": "broker", "alpaca_not_fractionable": "broker", "alpaca_unchecked": "broker",
    "asset_class_assumed": "asset_class",
}


def issue(code: str, ticker: Optional[str] = None, **fmt) -> TickerIssue:
    return TickerIssue(code=code, level="warn" if code in _WARN else "refuse", ticker=ticker,
                       message=_MESSAGES[code].format(**fmt), rule=RULES[code])


def blocking_first(issues: Iterable[TickerIssue]) -> list[TickerIssue]:
    """Refusals first, then warnings, each in the order raised (R136)."""
    issues = list(issues)
    return [i for i in issues if i.level == "refuse"] + [i for i in issues if i.level != "refuse"]


def normalise(symbol: str) -> str:
    return symbol.strip().upper()


def kind_of(instrument: QuantInstrument) -> str:
    return "stock" if instrument.table_name == "SEP" else "fund"


def asset_class_of(instrument: Optional[QuantInstrument], symbol: str,
                   override: Optional[str] = None) -> tuple[str, bool]:
    """(asset class, assumed?) - the override wins, then stocks are equity, then the curated map."""
    if override is not None:
        return override, False
    if instrument is not None and instrument.table_name == "SEP":
        return EQUITY, False
    curated = ASSET_CLASS_BY_TICKER.get(symbol)
    if curated is not None:
        return curated, False
    return EQUITY, True


def instrument_issues(instrument: QuantInstrument, symbol: str, spec: Optional[TemplateSpec],
                      asset_class: str, assumed: bool) -> list[TickerIssue]:
    """Every per-ticker rule but `duplicate_ticker` and `unknown_ticker`. Without a template,
    the template-independent rules only."""
    out: list[TickerIssue] = []
    fund = kind_of(instrument) == "fund"
    sessions = int(instrument.sessions or 0)
    if instrument.is_delisted:
        out.append(issue("delisted", symbol))
    if spec is not None and sessions < spec.warmup_sessions:
        out.append(issue("insufficient_history", symbol, need=spec.warmup_sessions))
    if fund and sessions < ETF_MIN_SESSIONS:
        out.append(issue("etf_too_new", symbol))
    if fund and (instrument.median_dollar_volume is None or instrument.median_dollar_volume < ETF_MIN_DOLLAR_VOLUME):
        out.append(issue("etf_illiquid", symbol))
    if symbol in LEVERAGED_INVERSE:
        out.append(issue("leveraged_or_inverse", symbol))
    if spec is not None and spec.refuses_cash_like and (asset_class == CASH or symbol in CASH_LIKE):
        out.append(issue("cash_like", symbol))
    if instrument.alpaca_tradable is False:
        out.append(issue("alpaca_not_tradable", symbol))
    if instrument.alpaca_checked_at is None and instrument.alpaca_tradable is None:
        out.append(issue("alpaca_unchecked", symbol))
    elif instrument.alpaca_fractionable is False:
        out.append(issue("alpaca_not_fractionable", symbol))
    if assumed:
        out.append(issue("asset_class_assumed", symbol))
    return out


def resolve(rows: Iterable[QuantInstrument]) -> dict[str, QuantInstrument]:
    """symbol -> the listed permaticker, else the latest delisted one (by last price date)."""
    best: dict[str, QuantInstrument] = {}

    def rank(row: QuantInstrument):
        return (not row.is_delisted, row.last_price_date or date.min, row.permaticker)

    for row in rows:
        current = best.get(row.ticker)
        if current is None or rank(row) > rank(current):
            best[row.ticker] = row
    return best


async def load(db: AsyncSession, symbols: Sequence[str]) -> dict[str, QuantInstrument]:
    if not symbols:
        return {}
    rows = (await db.execute(select(QuantInstrument).where(QuantInstrument.ticker.in_(sorted(set(symbols)))))).scalars()
    return resolve(rows)


@dataclass
class Validation:
    tickers: list[str]
    asset_classes: dict[str, str]
    issues: list[TickerIssue] = field(default_factory=list)
    instruments: dict[str, QuantInstrument] = field(default_factory=dict)

    @property
    def valid(self) -> bool:
        return not any(i.level == "refuse" for i in self.issues)

    @property
    def refusals(self) -> list[TickerIssue]:
        return [i for i in self.issues if i.level == "refuse"]

    @property
    def warnings(self) -> list[TickerIssue]:
        return [i for i in self.issues if i.level == "warn"]


async def validate(db: AsyncSession, template: str, tickers: Sequence[str],
                   overrides: Optional[Mapping[str, str]] = None) -> Validation:
    """The §8 rules for one ticker list against one template (contract "Ticker rules")."""
    spec = registry.spec(template)
    symbols = [normalise(t) for t in tickers]
    overrides = {normalise(k): v for k, v in (overrides or {}).items()}
    issues: list[TickerIssue] = []
    distinct: list[str] = []
    seen: set[str] = set()
    for symbol in symbols:
        if symbol in seen:
            if not any(i.code == "duplicate_ticker" and i.ticker == symbol for i in issues):
                issues.append(issue("duplicate_ticker", symbol))
            continue
        seen.add(symbol)
        distinct.append(symbol)

    if spec.universe_kind == "rule":
        issues.append(issue("list_not_allowed"))
    else:
        if len(distinct) < spec.min_tickers:
            issues.append(issue("list_too_short", need=spec.min_tickers))
        if spec.max_tickers is not None and len(distinct) > spec.max_tickers:
            issues.append(issue("list_too_long", need=spec.max_tickers))

    found = await load(db, distinct)
    classes: dict[str, str] = {}
    for symbol in distinct:
        instrument = found.get(symbol)
        if instrument is None:
            issues.append(issue("unknown_ticker", symbol))
            if symbol in overrides:
                classes[symbol] = overrides[symbol]
            continue
        asset_class, assumed = asset_class_of(instrument, symbol, overrides.get(symbol))
        classes[symbol] = asset_class
        issues.extend(instrument_issues(instrument, symbol, spec, asset_class, assumed))
    return Validation(tickers=distinct, asset_classes=classes, issues=issues, instruments=found)


def ticker_out(instrument: QuantInstrument, spec: Optional[TemplateSpec]) -> TickerOut:
    symbol = instrument.ticker
    asset_class, assumed = asset_class_of(instrument, symbol)
    return TickerOut(
        ticker=symbol, permaticker=int(instrument.permaticker), table_name=instrument.table_name,
        kind=kind_of(instrument), category=instrument.category, exchange=instrument.exchange,
        sector=instrument.sector, industry=instrument.industry, is_delisted=bool(instrument.is_delisted),
        first_price_date=instrument.first_price_date, last_price_date=instrument.last_price_date,
        sessions=int(instrument.sessions or 0),
        median_dollar_volume=None if instrument.median_dollar_volume is None else float(instrument.median_dollar_volume),
        asset_class=asset_class, alpaca_tradable=instrument.alpaca_tradable,
        alpaca_fractionable=instrument.alpaca_fractionable,
        issues=instrument_issues(instrument, symbol, spec, asset_class, assumed),
    )


async def reference_as_of(db: AsyncSession) -> Optional[date]:
    """The session of the newest snapshot the reference was refreshed from; None = never."""
    return await db.scalar(
        select(func.max(QuantDataSnapshot.session_date))
        .join(QuantInstrument, QuantInstrument.snapshot_id == QuantDataSnapshot.id)
    )


async def search(db: AsyncSession, query: str, template: Optional[str]) -> tuple[Optional[date], list[TickerOut]]:
    """At most `SEARCH_LIMIT` listings whose symbol starts with `query`: the exact match first,
    then listed before delisted, then by symbol."""
    symbol = normalise(query)
    spec = registry.spec(template) if template else None
    rows = (await db.execute(
        select(QuantInstrument)
        .where(QuantInstrument.ticker.startswith(symbol, autoescape=True))
        .order_by(case((QuantInstrument.ticker == symbol, 0), else_=1), QuantInstrument.is_delisted,
                  QuantInstrument.ticker, QuantInstrument.permaticker)
        .limit(SEARCH_LIMIT)
    )).scalars().all()
    return await reference_as_of(db), [ticker_out(row, spec) for row in rows]
