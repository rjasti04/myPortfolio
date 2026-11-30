"""The frozen universe presets (intent §8; R47; spec "PR 3 contract", Universes).

Pre-declared before any backtest, with a creation date, and never edited: a
preset that changed after its results were seen would be the same hindsight
selection a custom list is labelled for. `test_presets_frozen` pins a digest of
every member, so changing one fails the suite; a new universe is a new key.

Structures are immutable (tuples, frozen dataclasses, `MappingProxyType`).
"""

from dataclasses import dataclass
from datetime import date
from types import MappingProxyType
from typing import Mapping, Optional, get_args

from server.quant_worker.catalog import preregistration as prereg
from server.quant_worker.catalog import registry
from server.schemas.quant import (
    AssetClass,
    CatalogOut,
    OptionalRuleOut,
    PresetOut,
    PresetsOut,
    PreregistrationRulesOut,
    TemplateOut,
)
from server.services.quant.instruments_catalog import ASSET_CLASS_BY_TICKER, SECTOR_SPDRS

CREATED = date(2026, 11, 30)
RULE_US_COMMON_STOCKS = "us_common_stocks"


@dataclass(frozen=True)
class Preset:
    key: str
    name: str
    kind: str  # "list" | "rule"
    created: date
    description: str
    tickers: tuple[str, ...]  # empty for a rule preset
    asset_classes: Mapping[str, str]
    rule: Optional[str] = None

    def fits(self, template: str) -> bool:
        """A list preset fits a template whose universe kind accepts a list and whose bounds
        hold its length; the rule preset fits `rule` and `rule_or_list` templates."""
        spec = registry.spec(template)
        if self.kind == "rule":
            return spec.universe_kind in ("rule", "rule_or_list")
        if spec.universe_kind not in ("list", "rule_or_list"):
            return False
        n = len(self.tickers)
        return n >= spec.min_tickers and (spec.max_tickers is None or n <= spec.max_tickers)

    def templates(self) -> tuple[str, ...]:
        return tuple(key for key in registry.TEMPLATES if self.fits(key))

    def universe(self) -> dict:
        """The `deployment_versions.universe` value a deployment on this preset stores."""
        if self.kind == "rule":
            return {"preset": self.key, "preset_created": self.created.isoformat(), "rule": self.rule}
        return {"preset": self.key, "preset_created": self.created.isoformat(),
                "asset_classes": dict(self.asset_classes)}


def _list(key: str, name: str, description: str, tickers: tuple[str, ...]) -> Preset:
    return Preset(
        key=key, name=name, kind="list", created=CREATED, description=description, tickers=tickers,
        asset_classes=MappingProxyType({t: ASSET_CLASS_BY_TICKER[t] for t in tickers}),
    )


PRESETS: Mapping[str, Preset] = MappingProxyType({
    p.key: p
    for p in (
        _list(
            "multi_asset_20", "Multi-asset 20",
            "Twenty liquid ETFs across US and international equity, real estate, Treasuries, credit, "
            "inflation-linked and international bonds, commodities and the dollar.",
            ("SPY", "IWM", "EFA", "EEM", "EWJ", "VNQ", "RWX", "TLT", "IEF", "SHY", "LQD", "HYG", "TIP", "EMB",
             "BWX", "GLD", "SLV", "DBC", "USO", "UUP"),
        ),
        _list(
            "sector_spdrs_11", "Sector SPDRs 11",
            "The eleven Select Sector SPDR funds that partition the S&P 500.",
            SECTOR_SPDRS,
        ),
        Preset(
            key="us_stocks_rule", name="US common stocks (rule)", kind="rule", created=CREATED,
            description="Point-in-time US common stocks, one class per company, above the price and "
                        "liquidity floors; the top N by market cap, N from the template's universe_top_n.",
            tickers=(), asset_classes=MappingProxyType({}), rule=RULE_US_COMMON_STOCKS,
        ),
    )
})


def get(key: str) -> Optional[Preset]:
    return PRESETS.get(key)


def presets_out() -> PresetsOut:
    return PresetsOut(presets=[
        PresetOut(key=p.key, name=p.name, kind=p.kind, created=p.created, description=p.description,
                  tickers=list(p.tickers), asset_classes=dict(p.asset_classes), templates=list(p.templates()))
        for p in PRESETS.values()
    ])


def catalog_out() -> CatalogOut:
    """`GET /quant/catalog`: the six templates and what a pre-registration may contain."""
    templates = [
        TemplateOut(
            key=s.key, label=s.label, name=s.name, family=s.family, universe_kind=s.universe_kind,
            min_tickers=s.min_tickers, max_tickers=s.max_tickers, schedule=s.schedule,
            warmup_sessions=s.warmup_sessions, defaults=registry.defaults(s.key),
            params_schema=s.params_model.model_json_schema(),
            optional_rules=[OptionalRuleOut(id=r.id, param=r.param, name=r.name, summary=r.summary)
                            for r in s.optional_rules],
            edge_source=s.edge_source, persists_because=s.persists_because, fails_when=s.fails_when,
            refuses_cash_like=s.refuses_cash_like, backtest_only_short=s.backtest_only_short,
        )
        for s in registry.TEMPLATES.values()
    ]
    rules = PreregistrationRulesOut(
        gate_defaults=dict(prereg.GATE_DEFAULTS), gate_directions=dict(prereg.GATE_DIRECTIONS),
        hypothesis_min=prereg.HYPOTHESIS_MIN, hypothesis_max=prereg.HYPOTHESIS_MAX, max_metrics=prereg.MAX_METRICS,
        metric_name_max=prereg.METRIC_NAME_MAX, source_max=prereg.SOURCE_MAX,
    )
    return CatalogOut(templates=templates, preregistration=rules, asset_classes=list(get_args(AssetClass)))
