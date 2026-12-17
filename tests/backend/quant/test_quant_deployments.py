"""Deployments: tickers (R46), presets (R47), versions (R48), activation (R49), the ramp (R50)
and the one config hash (R81) - step 12c.

Instruments, snapshots and runs are seeded directly: the API only reads them (A1).
"""

import dataclasses
import hashlib
import json
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
import pytest_asyncio

from server.models.quant import QuantDeployment
from server.models.quant._base import PORTFOLIO_LIMIT_KEYS
from server.quant_worker.alloc import policy
from server.quant_worker.catalog import registry
from server.schemas.quant import RiskThresholdsIn
from server.services.quant import deployments, presets, tickers
from tests.backend.hunter_helpers import db_session
from tests.backend.quant.quant_api_helpers import (
    BASE,
    GLOBAL,
    create,
    preregister,
    put_limits,
    quant_step_up,
    ready,
    reset_quant,
    seed_funds,
    seed_instrument,
    seed_run,
    seed_snapshot,
    set_deployment,
    setup,
    version_row,
)

PRESET_DIGEST = "2409587e54d059ceb246e75bcf854a58c563a2839b940727f675e78ea36faafa"


@pytest_asyncio.fixture(autouse=True)
async def _clean_quant(setup_db):
    """The suite shares one database: no Quant row outlives a test."""
    await reset_quant()
    yield
    await reset_quant()


# --- R46 ----------------------------------------------------------------------------------------

GOOD = {"tradable": True, "fractionable": True}
# code -> (template, tickers, {ticker: seed kwargs}, expected ticker, level)
TICKER_CASES = {
    "duplicate_ticker": ("sma_timing", ["SPY", "spy", "TLT"], {"SPY": GOOD, "TLT": GOOD}, "SPY", "refuse"),
    "unknown_ticker": ("sma_timing", ["SPY", "NOPE"], {"SPY": GOOD}, "NOPE", "refuse"),
    "delisted": ("sma_timing", ["SPY", "OLDF"], {"SPY": GOOD, "OLDF": {**GOOD, "delisted": True}}, "OLDF", "refuse"),
    "insufficient_history": ("trend_ensemble", ["SPY", "NEWR"], {"SPY": GOOD, "NEWR": {**GOOD, "sessions": 400}},
                             "NEWR", "refuse"),
    "etf_too_new": ("sma_timing", ["SPY", "YNG"], {"SPY": GOOD, "YNG": {**GOOD, "sessions": 200}}, "YNG", "refuse"),
    "etf_illiquid": ("sma_timing", ["SPY", "THIN"], {"SPY": GOOD, "THIN": {**GOOD, "mdv": 1e6}}, "THIN", "refuse"),
    "leveraged_or_inverse": ("sma_timing", ["SPY", "TQQQ"], {"SPY": GOOD, "TQQQ": GOOD}, "TQQQ", "refuse"),
    "cash_like": ("sma_timing", ["SPY", "BIL"], {"SPY": GOOD, "BIL": GOOD}, "BIL", "refuse"),
    "alpaca_not_tradable": ("sma_timing", ["SPY", "NOTR"], {"SPY": GOOD, "NOTR": {"tradable": False}}, "NOTR",
                            "refuse"),
    "alpaca_not_fractionable": ("sma_timing", ["SPY", "TLT"],
                                {"SPY": GOOD, "TLT": {"tradable": True, "fractionable": False}}, "TLT", "warn"),
    "alpaca_unchecked": ("sma_timing", ["SPY", "TLT"], {"SPY": GOOD, "TLT": {}}, "TLT", "warn"),
    "asset_class_assumed": ("sma_timing", ["SPY", "ZZZF"], {"SPY": GOOD, "ZZZF": GOOD}, "ZZZF", "warn"),
    "list_not_allowed": ("conservative_formula", ["SPY"], {"SPY": GOOD}, None, "refuse"),
    "list_too_short": ("momentum_rotation", ["SPY", "TLT"], {"SPY": GOOD, "TLT": GOOD}, None, "refuse"),
    "list_too_long": ("sma_timing", [f"F{i:02d}" for i in range(31)], {f"F{i:02d}": GOOD for i in range(31)}, None,
                      "refuse"),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("case", sorted(TICKER_CASES))
async def test_ticker_validation(async_client, monkeypatch, case):
    ctx = await setup(async_client, monkeypatch, funds=())
    template, symbols, seeds, ticker, level = TICKER_CASES[case]
    for symbol, kwargs in seeds.items():
        await seed_instrument(ctx.snapshot_id, symbol, **kwargs)
    response = await async_client.post(f"{BASE}/tickers/validate", json={"template": template, "tickers": symbols},
                                       headers=ctx.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    matches = [i for i in body["issues"] if i["code"] == case]
    assert matches, body["issues"]
    assert {(i["ticker"], i["level"]) for i in matches} == {(ticker, level)}
    assert body["valid"] is (level == "warn")
    assert body["tickers"] == [s.upper() for s in symbols]

    created = await async_client.post(f"{BASE}/deployments", json={
        "name": f"t-{case}", "template": template, "universe": {"kind": "custom", "tickers": symbols}},
        headers=ctx.headers)
    if level == "refuse":
        assert created.status_code == 422, created.text
        detail = created.json()["detail"]
        assert detail["code"] == "ticker_validation_failed" and any(i["code"] == case for i in detail["issues"])
    else:
        assert created.status_code == 201, created.text
        assert any(w["code"] == case for w in created.json()["warnings"])


def test_every_ticker_rule_has_a_case():
    from typing import get_args

    from server.schemas.quant import TickerIssueCode

    assert set(TICKER_CASES) == set(get_args(TickerIssueCode))


@pytest.mark.asyncio
async def test_symbol_resolution_and_overrides(async_client, monkeypatch):
    """A symbol held by several permatickers resolves to the listed one, else the latest delisted;
    the owner's asset class wins, but cannot pass a curated cash-like fund to a trend template."""
    ctx = await setup(async_client, monkeypatch, funds=())
    await seed_instrument(ctx.snapshot_id, "ABC", permaticker=11, delisted=True, last=date(2015, 1, 2), **GOOD)
    await seed_instrument(ctx.snapshot_id, "ABC", permaticker=12, **GOOD)
    await seed_instrument(ctx.snapshot_id, "XYZ", permaticker=21, delisted=True, last=date(2010, 1, 4), **GOOD)
    await seed_instrument(ctx.snapshot_id, "XYZ", permaticker=22, delisted=True, last=date(2018, 6, 1), **GOOD)
    await seed_instrument(ctx.snapshot_id, "BIL", **GOOD)
    await seed_instrument(ctx.snapshot_id, "AAPL", table="SEP", **GOOD)
    async with db_session() as db:
        result = await tickers.validate(db, "sma_timing", ["ABC", "XYZ", "BIL", "AAPL"],
                                        {"bil": "bond", "ABC": "other"})
    assert result.instruments["ABC"].permaticker == 12 and result.instruments["XYZ"].permaticker == 22
    codes = {(i.ticker, i.code) for i in result.issues}
    assert ("XYZ", "delisted") in codes and ("ABC", "delisted") not in codes
    assert ("BIL", "cash_like") in codes
    assert result.asset_classes == {"ABC": "other", "XYZ": "equity", "BIL": "bond", "AAPL": "equity"}
    assert ("AAPL", "asset_class_assumed") not in codes and ("XYZ", "asset_class_assumed") in codes


@pytest.mark.asyncio
async def test_ticker_search(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch, funds=())
    for symbol in ("SPYG", "SPY", "SPYD", "SPYV"):
        await seed_instrument(ctx.snapshot_id, symbol, sessions=300, **GOOD)
    response = await async_client.get(f"{BASE}/tickers/search?q=spy&template=trend_ensemble", headers=ctx.headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, max-age=3600"
    body = response.json()
    assert body["query"] == "SPY" and body["as_of"] == "2026-11-27"
    assert [r["ticker"] for r in body["results"]] == ["SPY", "SPYD", "SPYG", "SPYV"]
    assert any(i["code"] == "insufficient_history" for i in body["results"][0]["issues"])
    plain = (await async_client.get(f"{BASE}/tickers/search?q=SPY", headers=ctx.headers)).json()
    assert not any(i["code"] == "insufficient_history" for r in plain["results"] for i in r["issues"])
    for bad in ("", "S%25", "x" * 17, "a b"):
        assert (await async_client.get(f"{BASE}/tickers/search?q={bad}", headers=ctx.headers)).status_code == 422


# --- R47 ----------------------------------------------------------------------------------------


def _preset_digest() -> str:
    blob = json.dumps([[p.key, p.kind, p.created.isoformat(), list(p.tickers), sorted(p.asset_classes.items()), p.rule]
                       for p in presets.PRESETS.values()], separators=(",", ":"))
    return hashlib.sha256(blob.encode()).hexdigest()


def test_presets_frozen():
    assert _preset_digest() == PRESET_DIGEST, "a preset is frozen: add a new key instead of editing one"
    assert set(presets.PRESETS) == {"multi_asset_20", "sector_spdrs_11", "us_stocks_rule"}
    for preset in presets.PRESETS.values():
        assert preset.created == date(2026, 11, 30)
        assert isinstance(preset.tickers, tuple)
        with pytest.raises(dataclasses.FrozenInstanceError):
            preset.tickers = ("SPY",)
        with pytest.raises(TypeError):
            preset.asset_classes["SPY"] = "bond"
    with pytest.raises(TypeError):
        presets.PRESETS["mine"] = presets.PRESETS["multi_asset_20"]
    multi = presets.PRESETS["multi_asset_20"]
    assert len(multi.tickers) == 20
    assert {t for t, c in multi.asset_classes.items() if c == "bond"} == {
        "TLT", "IEF", "SHY", "LQD", "HYG", "TIP", "EMB", "BWX"}
    assert {t for t, c in multi.asset_classes.items() if c == "commodity"} == {"GLD", "SLV", "DBC", "USO"}
    assert multi.asset_classes["UUP"] == "currency" and multi.asset_classes["RWX"] == "real_estate"
    assert set(presets.PRESETS["sector_spdrs_11"].asset_classes.values()) == {"equity"}


@pytest.mark.asyncio
async def test_preset_template_fit(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch, funds=())
    listed = (await async_client.get(f"{BASE}/presets", headers=ctx.headers)).json()["presets"]
    fit = {p["key"]: p["templates"] for p in listed}
    assert fit == {
        "multi_asset_20": ["trend_ensemble", "sma_timing", "momentum_rotation"],
        "sector_spdrs_11": ["trend_ensemble", "sma_timing", "momentum_rotation"],
        "us_stocks_rule": ["multi_factor", "conservative_formula", "residual_momentum"],
    }
    assert all(p["created"] == "2026-11-30" for p in listed)
    refused = await create(ctx, template="multi_factor", universe={"kind": "preset", "preset": "sector_spdrs_11"},
                           expect=422)
    assert refused["detail"] == "preset_not_for_template"
    unknown = await create(ctx, universe={"kind": "preset", "preset": "nope"}, expect=422)
    assert unknown["detail"] == "preset_not_for_template"
    rule = await create(ctx, template="conservative_formula", universe={"kind": "preset", "preset": "us_stocks_rule"})
    version = rule["current_version"]
    assert version["tickers"] == [] and version["hindsight_selected"] is False
    assert version["universe"] == {"preset": "us_stocks_rule", "preset_created": "2026-11-30",
                                   "rule": "us_common_stocks"}
    assert (rule["universe_kind"], rule["universe_preset"]) == ("preset", "us_stocks_rule")
    catalog = (await async_client.get(f"{BASE}/catalog", headers=ctx.headers)).json()
    assert [t["key"] for t in catalog["templates"]] == list(registry.TEMPLATES)
    assert catalog["templates"][0]["params_schema"]["properties"]["vol_target"]["default"] == 0.1


@pytest.mark.asyncio
async def test_custom_list_label(async_client, monkeypatch):
    """R47: a custom list is `hindsight_selected` on its version and on every run's summary; a
    preset is not."""
    ctx = await setup(async_client, monkeypatch, funds=())
    await seed_funds(ctx.snapshot_id, presets.PRESETS["sector_spdrs_11"].tickers + ("SPY", "TLT"))
    custom = await create(ctx, "custom")
    preset = await create(ctx, "preset", universe={"kind": "preset", "preset": "sector_spdrs_11"})
    assert custom["current_version"]["hindsight_selected"] is True
    assert custom["current_version"]["universe"] == {"preset": None, "asset_classes": {"SPY": "equity", "TLT": "bond"}}
    assert (custom["universe_kind"], custom["universe_preset"]) == ("custom", None)
    assert preset["current_version"]["hindsight_selected"] is False
    assert preset["current_version"]["universe"]["asset_classes"]["XLK"] == "equity"
    for d in (custom, preset):
        await seed_run(d["current_version"]["id"], ctx.snapshot_id, d["current_version"]["config_hash"])
    runs = (await async_client.get(f"{BASE}/backtests", headers=ctx.headers)).json()["runs"]
    assert {r["deployment_name"]: r["hindsight_selected"] for r in runs} == {"custom": True, "preset": False}
    summaries = (await async_client.get(f"{BASE}/deployments", headers=ctx.headers)).json()["deployments"]
    assert {s["name"]: s["hindsight_selected"] for s in summaries} == {"custom": True, "preset": False}
    detail = (await async_client.get(f"{BASE}/deployments/{custom['id']}", headers=ctx.headers)).json()
    assert detail["latest_backtest"]["hindsight_selected"] is True


# --- R136, R137: the Universe step's check, and a preset without its refused tickers -----------

MULTI = presets.PRESETS["multi_asset_20"]
# The owner's multi-asset list (item 9): the preset without RWX, in the preset's order.
NINETEEN = ["SPY", "IWM", "EFA", "EEM", "EWJ", "VNQ", "TLT", "IEF", "SHY", "LQD", "HYG", "TIP", "EMB", "BWX", "GLD",
            "SLV", "DBC", "USO", "UUP"]


async def _multi_world(ctx, **overrides) -> None:
    """Every member of multi_asset_20 seeded clean, but RWX below the liquidity floor, plus any
    member given its own seed kwargs."""
    seeds = {"RWX": {**GOOD, "mdv": 1e6}, **overrides}
    for ticker in MULTI.tickers:
        await seed_instrument(ctx.snapshot_id, ticker, **seeds.get(ticker, GOOD))


async def _check(ctx, template: str, universe: dict, expect: int = 200) -> dict:
    response = await ctx.client.post(f"{BASE}/universe/check", json={"template": template, "universe": universe},
                                     headers=ctx.headers)
    assert response.status_code == expect, response.text
    return response.json()


@pytest.mark.asyncio
async def test_universe_check_orders_refusals_first(async_client, monkeypatch):
    """R136: refusals and warnings apart, each with its code and rule family; Create's 422 lists
    the same issues blocking-first, and splits them the same way."""
    ctx = await setup(async_client, monkeypatch, funds=())
    await seed_instrument(ctx.snapshot_id, "SPY", **GOOD)
    await seed_instrument(ctx.snapshot_id, "TLT")  # never checked at the broker: a warning
    await seed_instrument(ctx.snapshot_id, "RWX", **{**GOOD, "mdv": 1e6})
    symbols = ["TLT", "SPY", "RWX", "NOPE"]
    body = await _check(ctx, "sma_timing", {"kind": "custom", "tickers": symbols})
    assert body["valid"] is False and body["kind"] == "custom" and body["hindsight_selected"] is True
    assert body["reference_as_of"] == "2026-11-27" and body["derivable"] is None
    assert [(i["ticker"], i["code"], i["rule"]) for i in body["refusals"]] == [
        ("RWX", "etf_illiquid", "liquidity"), ("NOPE", "unknown_ticker", "reference")]
    assert [(i["ticker"], i["code"], i["rule"]) for i in body["warnings"]] == [("TLT", "alpaca_unchecked", "broker")]
    assert {i["level"] for i in body["refusals"]} == {"refuse"} and {i["level"] for i in body["warnings"]} == {"warn"}

    detail = (await create(ctx, tickers=symbols, expect=422))["detail"]
    assert detail["code"] == "ticker_validation_failed"
    assert [i["level"] for i in detail["issues"]] == ["refuse", "refuse", "warn"]
    assert detail["refusals"] == body["refusals"] and detail["warnings"] == body["warnings"]
    clean = await _check(ctx, "sma_timing", {"kind": "custom", "tickers": ["SPY", "TLT"]})
    assert clean["valid"] is True and clean["refusals"] == [] and clean["warnings"] == body["warnings"]


@pytest.mark.asyncio
async def test_preset_checked_against_instruments(async_client, monkeypatch):
    """R136: a frozen preset is checked against the reference like any list, at the Universe
    step, without editing it. Refused over RWX only, the rest passing: `derivable` is the
    owner's nineteen funds, with RWX dropped by the liquidity rule and its figures then."""
    ctx = await setup(async_client, monkeypatch, funds=())
    await _multi_world(ctx, SHY={})  # SHY not yet checked at the broker: a warning, not a refusal
    for template in ("trend_ensemble", "sma_timing", "momentum_rotation"):
        body = await _check(ctx, template, {"kind": "preset", "preset": "multi_asset_20"})
        assert body["valid"] is False and body["kind"] == "preset" and body["preset"] == "multi_asset_20"
        assert body["hindsight_selected"] is False and body["tickers"] == list(MULTI.tickers)
        assert [(i["ticker"], i["code"], i["rule"]) for i in body["refusals"]] == [("RWX", "etf_illiquid", "liquidity")]
        assert [(i["ticker"], i["code"]) for i in body["warnings"]] == [("SHY", "alpaca_unchecked")]
        derivable = body["derivable"]
        assert derivable["preset"] == "multi_asset_20" and derivable["preset_created"] == "2026-11-30"
        assert derivable["drop"] == ["RWX"] and derivable["tickers"] == NINETEEN
        assert derivable["asset_classes"] == {t: MULTI.asset_classes[t] for t in NINETEEN}
        assert derivable["dropped"] == [{
            "ticker": "RWX", "code": "etf_illiquid", "rule": "liquidity",
            "message": "a fund whose 63-session median dollar volume is below $5M or unknown",
            "median_dollar_volume": 1e6, "sessions": 2000}]
        assert [(i["ticker"], i["code"]) for i in derivable["warnings"]] == [("SHY", "alpaca_unchecked")]
    # Create still refuses the preset itself: nothing passes silently.
    refused = await create(ctx, template="trend_ensemble", universe={"kind": "preset", "preset": "multi_asset_20"},
                           expect=422)
    assert [i["ticker"] for i in refused["detail"]["refusals"]] == ["RWX"]

    await seed_funds(ctx.snapshot_id, presets.PRESETS["sector_spdrs_11"].tickers)
    sectors = await _check(ctx, "sma_timing", {"kind": "preset", "preset": "sector_spdrs_11"})
    assert sectors["valid"] is True and sectors["refusals"] == [] and sectors["derivable"] is None
    rule = await _check(ctx, "multi_factor", {"kind": "preset", "preset": "us_stocks_rule"})
    assert (rule["valid"], rule["tickers"], rule["hindsight_selected"]) == (True, [], False)
    wrong = await _check(ctx, "multi_factor", {"kind": "preset", "preset": "sector_spdrs_11"}, expect=422)
    assert wrong["detail"] == "preset_not_for_template"


@pytest.mark.asyncio
async def test_derive_drops_only_refused_tickers(async_client, monkeypatch):
    """R137: "Use this preset without the refused tickers" stores a custom list of the rest,
    labelled hindsight-selected, and the version records the preset, its date, and each ticker
    dropped with the rule that dropped it. Provenance is outside the config hash, survives a
    params-only edit, and goes when the universe is replaced."""
    ctx = await setup(async_client, monkeypatch, funds=())
    await _multi_world(ctx)
    derived = {"kind": "derived", "preset": "multi_asset_20", "drop": ["rwx"]}
    checked = await _check(ctx, "trend_ensemble", derived)
    assert (checked["valid"], checked["kind"], checked["hindsight_selected"]) == (True, "derived", True)
    assert checked["tickers"] == NINETEEN and checked["refusals"] == []

    created = await create(ctx, "multi", template="trend_ensemble", universe=derived)
    version = created["current_version"]
    assert version["tickers"] == NINETEEN and version["hindsight_selected"] is True
    assert version["universe"] == {"preset": None, "asset_classes": {t: MULTI.asset_classes[t] for t in NINETEEN}}
    assert (created["universe_kind"], created["universe_preset"]) == ("custom", None)
    provenance = {
        "source": "preset_without_refused_tickers", "preset": "multi_asset_20", "preset_created": "2026-11-30",
        "dropped": [{"ticker": "RWX", "code": "etf_illiquid", "rule": "liquidity",
                     "message": "a fund whose 63-session median dollar volume is below $5M or unknown",
                     "median_dollar_volume": 1e6, "sessions": 2000}],
        "reference_as_of": "2026-11-27"}
    assert version["universe_provenance"] == provenance
    assert (await version_row(version["id"])).universe_provenance == provenance
    # The same nineteen typed by hand are the same configuration: provenance is not hashed.
    typed = await async_client.post(f"{BASE}/deployments/preview", json={
        "name": "typed", "template": "trend_ensemble", "params": {},
        "universe": {"kind": "custom", "tickers": NINETEEN}}, headers=ctx.headers)
    assert typed.status_code == 200, typed.text
    assert typed.json()["config_hash"] == version["config_hash"]
    assert [d["name"] for d in typed.json()["duplicates"]] == ["multi"]

    edited = await async_client.patch(f"{BASE}/deployments/{created['id']}", json={"params": {"vol_target": 0.12}},
                                      headers=ctx.headers)
    assert edited.status_code == 200, edited.text
    second = edited.json()["current_version"]
    assert second["version"] == 2 and second["universe_provenance"] == provenance
    assert second["hindsight_selected"] is True
    replaced = await async_client.patch(f"{BASE}/deployments/{created['id']}", json={
        "universe": {"kind": "custom", "tickers": ["SPY", "TLT"]}}, headers=ctx.headers)
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["current_version"]["universe_provenance"] is None
    plain = await create(ctx, template="trend_ensemble", universe={"kind": "custom", "tickers": ["SPY", "TLT"]})
    assert plain["current_version"]["universe_provenance"] is None


@pytest.mark.asyncio
async def test_derive_refuses_when_another_ticker_fails(async_client, monkeypatch):
    """R137: `drop` must name exactly the tickers refused now - a second failing fund is never
    dropped behind the owner's back - and a derivation is offered only when the rest passes."""
    ctx = await setup(async_client, monkeypatch, funds=())
    await _multi_world(ctx, USO={"tradable": False})
    body = await _check(ctx, "trend_ensemble", {"kind": "preset", "preset": "multi_asset_20"})
    assert [(i["ticker"], i["rule"]) for i in body["refusals"]] == [("RWX", "liquidity"), ("USO", "broker")]
    assert body["derivable"]["drop"] == ["RWX", "USO"]
    stale = {"kind": "derived", "preset": "multi_asset_20", "drop": ["RWX"]}
    for attempt in (
        await _check(ctx, "trend_ensemble", stale, expect=422),
        await create(ctx, template="trend_ensemble", universe=stale, expect=422),
    ):
        assert attempt["detail"] == "universe_drop_stale"
    too_many = {"kind": "derived", "preset": "multi_asset_20", "drop": ["RWX", "USO", "SPY"]}
    assert (await create(ctx, template="trend_ensemble", universe=too_many, expect=422))["detail"] == \
        "universe_drop_stale"
    both = await create(ctx, template="trend_ensemble",
                        universe={"kind": "derived", "preset": "multi_asset_20", "drop": ["USO", "RWX"]})
    assert len(both["current_version"]["tickers"]) == 18
    assert [d["ticker"] for d in both["current_version"]["universe_provenance"]["dropped"]] == ["RWX", "USO"]


@pytest.mark.asyncio
async def test_derive_is_offered_only_when_it_helps(async_client, monkeypatch):
    """R137: nothing to drop is 422 `preset_not_refused` (use the preset); a remainder that is
    itself refused is no offer, and Create says why with the remainder's issues."""
    ctx = await setup(async_client, monkeypatch, funds=())
    sectors = presets.PRESETS["sector_spdrs_11"].tickers
    await seed_funds(ctx.snapshot_id, sectors)
    passing = {"kind": "derived", "preset": "sector_spdrs_11", "drop": ["XLK"]}
    assert (await create(ctx, universe=passing, expect=422))["detail"] == "preset_not_refused"
    rule = {"kind": "derived", "preset": "us_stocks_rule", "drop": ["SPY"]}
    assert (await create(ctx, template="multi_factor", universe=rule, expect=422))["detail"] == "preset_not_refused"

    # momentum_rotation needs four: with eight of eleven sectors illiquid, three are left.
    await reset_quant()
    ctx = await setup(async_client, monkeypatch, funds=())
    for ticker in sectors:
        await seed_instrument(ctx.snapshot_id, ticker, **(GOOD if ticker in sectors[:3] else {**GOOD, "mdv": 1e6}))
    body = await _check(ctx, "momentum_rotation", {"kind": "preset", "preset": "sector_spdrs_11"})
    assert len(body["refusals"]) == 8 and body["derivable"] is None
    short = await create(ctx, template="momentum_rotation", universe={
        "kind": "derived", "preset": "sector_spdrs_11", "drop": list(sectors[3:])}, expect=422)
    assert short["detail"]["code"] == "ticker_validation_failed"
    assert [i["code"] for i in short["detail"]["refusals"]] == ["list_too_short"]


@pytest.mark.asyncio
async def test_preset_check_cli_reports_without_editing(async_client, monkeypatch):
    """R136 at freeze time: the read-only CLI judges each list preset against every template it
    fits, with each rule family's status, and the owner's typed list the same way. The frozen
    presets are untouched."""
    from server.services.quant import preset_check

    ctx = await setup(async_client, monkeypatch, funds=())
    await _multi_world(ctx, SHY={})
    await seed_funds(ctx.snapshot_id, presets.PRESETS["sector_spdrs_11"].tickers)
    async with db_session() as db:
        lines = await preset_check.check(db)
        typed = await preset_check.check(db, template="trend_ensemble", tickers=NINETEEN)
    assert [(line["preset"], line["template"], line["valid"]) for line in lines] == [
        ("multi_asset_20", "trend_ensemble", False), ("multi_asset_20", "sma_timing", False),
        ("multi_asset_20", "momentum_rotation", False), ("sector_spdrs_11", "trend_ensemble", True),
        ("sector_spdrs_11", "sma_timing", True), ("sector_spdrs_11", "momentum_rotation", True)]
    multi = lines[0]
    assert multi["refusals"] == [{"ticker": "RWX", "code": "etf_illiquid", "rule": "liquidity"}]
    assert multi["rules"]["liquidity"] == "refused" and multi["rules"]["broker"] == "warned"
    assert multi["derivable"]["drop"] == ["RWX"] and multi["derivable"]["tickers"] == NINETEEN
    assert multi["derivable"]["rules"] == {**dict.fromkeys(multi["rules"], "passed"), "broker": "warned"}
    assert lines[3]["rules"] == dict.fromkeys(multi["rules"], "passed")
    [line] = typed
    assert (line["preset"], line["valid"], line["tickers"], line["refusals"]) == (None, True, 19, [])
    assert line["rules"]["liquidity"] == "passed" and line["warnings"] == [
        {"ticker": "SHY", "code": "alpaca_unchecked", "rule": "broker"}]
    assert _preset_digest() == PRESET_DIGEST


def test_preset_check_cli_exit_codes(monkeypatch, capsys):
    from contextlib import asynccontextmanager

    from server.services.quant import preset_check

    answers = []

    async def fake_check(db, *, preset_keys=None, template=None, tickers=None):
        answers.append((preset_keys, template, tickers))
        return [{"preset": "multi_asset_20", "template": "sma_timing", "valid": valid}]

    @asynccontextmanager
    async def factory():
        yield object()

    monkeypatch.setattr(preset_check, "check", fake_check)
    valid = False
    assert preset_check.main(["--preset", "multi_asset_20", "--template", "sma_timing"], factory) == 1
    assert json.loads(capsys.readouterr().out)["valid"] is False
    valid = True
    assert preset_check.main(["--tickers", "spy, tlt,,", "--template", "sma_timing"], factory) == 0
    assert answers == [(["multi_asset_20"], "sma_timing", None), (None, "sma_timing", ["spy", "tlt"])]
    for argv in (["--tickers", "SPY", "--preset", "multi_asset_20"], ["--tickers", " , "],
                 ["--tickers", "SPY", "--template", "conservative_formula"], ["--preset", "us_stocks_rule"]):
        with pytest.raises(SystemExit) as exc:
            preset_check.main(argv, factory)
        assert exc.value.code == 2
    monkeypatch.undo()

    async def bad_ticker(db, **_):
        from server.schemas.quant import UniverseCheckIn

        UniverseCheckIn(template="sma_timing", universe={"kind": "custom", "tickers": ["NOT A TICKER"]})

    monkeypatch.setattr(preset_check, "check", bad_ticker)
    assert preset_check.main(["--tickers", "NOT A TICKER"], factory) == 2
    assert "invalid_tickers" in capsys.readouterr().err


def test_every_ticker_code_has_a_rule_family():
    from typing import get_args

    from server.schemas.quant import TickerIssueCode, TickerRule

    assert set(tickers.RULES) == set(get_args(TickerIssueCode))
    assert set(tickers.RULES.values()) == set(get_args(TickerRule))


# --- R48 ----------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_versioning(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx, "versioned")
    v1 = d["current_version"]
    detail = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    # A6: `backtested` is derived; the stored status stays `draft`.
    assert v1["version"] == 1 and detail["active_version"] is None and detail["stage"] == "backtested"
    assert detail["status"] == "draft"
    shadow = await async_client.post(f"{BASE}/deployments/{d['id']}/shadow", headers=ctx.headers)
    assert shadow.status_code == 200 and shadow.json()["active_version"] == 1

    async def patch(body, expect=200):
        response = await async_client.patch(f"{BASE}/deployments/{d['id']}", json=body, headers=ctx.headers)
        assert response.status_code == expect, response.text
        return response.json()

    # Name, limits and thresholds change in place.
    assert (await patch({"name": "renamed"}))["current_version"]["version"] == 1
    await put_limits(ctx, d["id"], glob=False, allocated_capital=9000)
    risk = await async_client.put(f"{BASE}/deployments/{d['id']}/risk", json={"stop_loss_pct": 0.1},
                                  headers=ctx.headers)
    assert risk.json()["current_version"]["version"] == 1 and risk.json()["risk"]["stop_loss_pct"] == 0.1

    # Params: version 2, with no pre-registration and no backtest; the running version stays 1.
    v2 = await patch({"params": {"sma_months": 12}})
    assert v2["current_version"]["version"] == 2 and v2["current_version"]["preregistration"] is None
    assert v2["latest_backtest"] is None and v2["active_version"] == 1 and v2["status"] == "shadow"
    assert v2["current_version"]["changed_from_default"] == ["sma_months"]
    assert {"preregistration_missing", "backtest_missing"} <= set(v2["readiness"]["shadow"])
    # The same canonical config is not a new version (a default spelled out hashes alike).
    same = await patch({"params": {"sma_months": 12, "band": 0.02}})
    assert same["current_version"]["version"] == 2
    v3 = await patch({"universe": {"kind": "custom", "tickers": ["SPY", "GLD"]}})
    assert v3["current_version"]["version"] == 3 and v3["current_version"]["tickers"] == ["SPY", "GLD"]
    assert v3["current_version"]["params"]["sma_months"] == 12
    v4 = await patch({"offline_trials": 3})
    assert v4["current_version"]["version"] == 4 and v4["current_version"]["offline_trials"] == 3

    # Version 1 is untouched.
    row = await version_row(v1["id"])
    assert row.params["sma_months"] == 10 and row.preregistration is not None and row.tickers == ["SPY", "TLT"]

    # The new version needs its own pre-registration and backtest before /shadow moves to it.
    refused = await async_client.post(f"{BASE}/deployments/{d['id']}/shadow", headers=ctx.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "preregistration_missing"
    await preregister(ctx, d["id"])
    locked = await async_client.put(f"{BASE}/deployments/{d['id']}/preregistration",
                                    json={"hypothesis": "x" * 30, "metrics": ["m"], "max_drawdown_limit": 0.3},
                                    headers=ctx.headers)
    assert locked.status_code == 409 and locked.json()["detail"] == "preregistration_locked"
    await seed_run(v4["current_version"]["id"], ctx.snapshot_id, v4["current_version"]["config_hash"])
    moved = await async_client.post(f"{BASE}/deployments/{d['id']}/shadow", headers=ctx.headers)
    assert moved.status_code == 200 and moved.json()["active_version"] == 4

    # Names are unique; a stopped deployment is not edited.
    other = await create(ctx, "other")
    taken = await async_client.patch(f"{BASE}/deployments/{other['id']}", json={"name": "RENAMED"},
                                     headers=ctx.headers)
    assert taken.status_code == 409 and taken.json()["detail"] == "name_taken"
    assert (await create(ctx, "other", expect=409))["detail"] == "name_taken"
    stopped = await async_client.post(f"{BASE}/deployments/{d['id']}/stop", json={"mode": "hold"},
                                      headers=ctx.headers)
    assert stopped.json()["status"] == "stopped" and stopped.json()["stop_mode"] == "hold"
    assert (await patch({"name": "late"}, expect=409))["detail"] == "deployment_stopped"
    again = await async_client.post(f"{BASE}/deployments/{d['id']}/stop", json={"mode": "hold"}, headers=ctx.headers)
    assert again.status_code == 409 and again.json()["detail"] == "invalid_status"
    bad = await async_client.post(f"{BASE}/deployments/{other['id']}/stop", json={"mode": "hold", "immediate": True},
                                  headers=ctx.headers)
    assert bad.status_code == 422 and bad.json()["detail"] == "immediate_needs_liquidate"


@pytest.mark.asyncio
async def test_params_are_validated(async_client, monkeypatch):
    ctx = await setup(async_client, monkeypatch)
    unknown = await create(ctx, params={"not_a_param": 1}, expect=422)
    assert unknown["detail"][0]["loc"] == ["body", "params", "not_a_param"]
    out_of_bounds = await create(ctx, params={"sma_months": 99}, expect=422)
    assert out_of_bounds["detail"][0]["loc"] == ["body", "params", "sma_months"]
    top_k = await create(ctx, template="momentum_rotation", tickers=("SPY", "TLT", "GLD", "IEF"),
                         params={"top_k": 3}, expect=422)
    assert top_k["detail"][0]["loc"] == ["body", "params", "top_k"]
    bad_prereg = await create(ctx)
    response = await async_client.put(f"{BASE}/deployments/{bad_prereg['id']}/preregistration",
                                      json={"hypothesis": "short", "metrics": [], "max_drawdown_limit": 2},
                                      headers=ctx.headers)
    assert response.status_code == 422


# --- R49 ----------------------------------------------------------------------------------------

ACTIVATION_CASES = (
    "success", "success_rejected_label", "invalid_status", "preregistration_missing", "backtest_missing",
    "paper_trading_disabled", "kill_switch_engaged", "validation_pending", "limits_missing", "global_limits_missing",
    "capital_unavailable", "max_active_deployments",
)


async def _activation_world(ctx, case):
    if case == "invalid_status":
        d = await ready(ctx)
        await set_deployment(d["id"], status="stopped")
        return d
    if case == "preregistration_missing":
        d = await create(ctx)
        await seed_run(d["current_version"]["id"], ctx.snapshot_id, d["current_version"]["config_hash"])
        await put_limits(ctx, d["id"])
        return d
    if case == "backtest_missing":
        d = await create(ctx)
        await preregister(ctx, d["id"])
        version = d["current_version"]
        # None of these counts: a failed snapshot, another hash, a run that did not succeed.
        failed = await seed_snapshot(status="failed")
        await seed_run(version["id"], failed, version["config_hash"])
        await seed_run(version["id"], ctx.snapshot_id, "f" * 64)
        await seed_run(version["id"], ctx.snapshot_id, version["config_hash"], status="failed", verdict=None)
        await put_limits(ctx, d["id"])
        return d
    if case == "paper_trading_disabled":
        from server.config import settings

        ctx.monkeypatch.setattr(settings, "QUANT_PAPER_TRADING_ENABLED", False)
        return await ready(ctx)
    if case == "kill_switch_engaged":
        d = await ready(ctx)
        assert (await ctx.client.post(f"{BASE}/kill-switch", json={"engaged": True},
                                      headers=ctx.headers)).status_code == 200
        return d
    if case == "validation_pending":
        return await ready(ctx, verdict=None)
    if case == "limits_missing":
        d = await create(ctx)
        await preregister(ctx, d["id"])
        await seed_run(d["current_version"]["id"], ctx.snapshot_id, d["current_version"]["config_hash"])
        assert (await ctx.client.put(f"{BASE}/limits", json=GLOBAL, headers=ctx.headers)).status_code == 200
        return d
    if case == "global_limits_missing":
        d = await create(ctx)
        await preregister(ctx, d["id"])
        await seed_run(d["current_version"]["id"], ctx.snapshot_id, d["current_version"]["config_hash"])
        await put_limits(ctx, d["id"], glob=False)
        return d
    if case in ("capital_unavailable", "max_active_deployments"):
        d = await ready(ctx)
        other = await create(ctx, "running")
        capital = 95000 if case == "capital_unavailable" else 1000
        await put_limits(ctx, other["id"], glob=False, allocated_capital=capital, max_position_notional=capital)
        await set_deployment(other["id"], status="paper", mode="paper", active_version=1)
        if case == "max_active_deployments":
            # Lowering a global limit needs no step-up.
            body = {**GLOBAL, "max_active_deployments": 1}
            assert (await ctx.client.put(f"{BASE}/limits", json=body, headers=ctx.headers)).status_code == 200
        return d
    return await ready(ctx, verdict="rejected" if case == "success_rejected_label" else "validated")


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ACTIVATION_CASES)
async def test_activation_gate(async_client, monkeypatch, case):
    ctx = await setup(async_client, monkeypatch)
    d = await _activation_world(ctx, case)
    detail = (await async_client.get(f"{BASE}/deployments/{d['id']}", headers=ctx.headers)).json()
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    # R141 (the owner's D4): a Rejected verdict still activates - it is the label, not a gate - but
    # only with a written reason (`test_quant_routes.py::test_activating_a_rejected_version_needs_a_reason`).
    reason = "Paper-only check of the execution path; the rejection is understood."
    body = {"override_reason": reason} if case == "success_rejected_label" else None
    response = await async_client.post(f"{BASE}/deployments/{d['id']}/activate", json=body, headers=ctx.headers)
    if case.startswith("success"):
        assert detail["readiness"]["activate"] == []
        assert response.status_code == 200, response.text
        out = response.json()
        label = "rejected" if case == "success_rejected_label" else "validated"
        assert (out["status"], out["mode"], out["active_version"]) == ("paper", "paper", 1)
        assert out["activation_label"] == label and out["activation_backtest_run_id"] == str(d["run_id"])
        assert out["activated_at"] is not None and out["paused_at"] is None
        assert out["activation_reason"] == (reason if body else None)
        async with db_session() as db:
            row = await db.get(QuantDeployment, uuid.UUID(d["id"]))
        assert (row.activation_label, row.activation_backtest_run_id) == (label, d["run_id"])
        assert row.activation_reason == (reason if body else None)
        return
    assert detail["readiness"]["activate"][0] == case, detail["readiness"]
    assert response.status_code == 409, response.text
    assert response.json() == {"detail": case}


def test_every_readiness_code_has_a_case():
    from typing import get_args

    from server.schemas.quant import ReadinessCode

    assert set(get_args(ReadinessCode)) <= set(ACTIVATION_CASES)


# --- R50 ----------------------------------------------------------------------------------------


def test_ramp_policy():
    start = policy.ramp_initial(date(2026, 12, 1))
    assert start == {"fraction": 0.25, "started_on": "2026-12-01", "last_step_on": None}
    dec_end = policy.ramp_advance(start, date(2026, 12, 31), True)
    assert dec_end == {"fraction": 0.5, "started_on": "2026-12-01", "last_step_on": "2026-12-31"}
    assert start["fraction"] == 0.25, "returns a new dict"
    assert policy.ramp_advance(dec_end, date(2026, 12, 31), True) == dec_end, "one step per calendar month"
    held = policy.ramp_advance(dec_end, date(2027, 1, 29), False)
    assert held["fraction"] == 0.5 and held["last_step_on"] == "2026-12-31"
    state = held
    for month_end in (date(2027, 1, 29), date(2027, 2, 26), date(2027, 3, 31), date(2027, 4, 30)):
        state = policy.ramp_advance(state, month_end, True)
    assert state["fraction"] == 1.0 and state["last_step_on"] == "2027-02-26"
    assert (policy.RAMP_START, policy.RAMP_STEP) == (0.25, 0.25)


@pytest.mark.asyncio
async def test_ramp(async_client, monkeypatch):
    """`/activate` writes `state.ramp` once using the New York session date (R86); a re-activation
    keeps the worker's progress, and `/shadow` and `/stop` never touch it."""
    evening = datetime(2026, 12, 2, 2, 0, tzinfo=timezone.utc)  # 2026-12-01 21:00 ET

    class Frozen(datetime):
        @classmethod
        def now(cls, tz=None):
            return evening.astimezone(tz) if tz else evening.replace(tzinfo=None)

    monkeypatch.setattr(deployments, "datetime", Frozen)
    ctx = await setup(async_client, monkeypatch)
    d = await ready(ctx)
    shadowed = (await async_client.post(f"{BASE}/deployments/{d['id']}/shadow", headers=ctx.headers)).json()
    assert shadowed["ramp"] is None
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    active = (await async_client.post(f"{BASE}/deployments/{d['id']}/activate", headers=ctx.headers)).json()
    assert active["ramp"] == {"fraction": 0.25, "started_on": "2026-12-01", "last_step_on": None}
    progressed = {"ramp": {"fraction": 0.5, "started_on": "2026-12-01", "last_step_on": "2026-12-31"}, "worker_key": 1}
    await set_deployment(d["id"], state=progressed)
    paused = await async_client.post(f"{BASE}/deployments/{d['id']}/pause", headers=ctx.headers)
    assert paused.json()["status"] == "paused" and paused.json()["paused_by"] == "owner"
    assert (await quant_step_up(async_client, ctx.admin)).status_code == 200
    again = (await async_client.post(f"{BASE}/deployments/{d['id']}/activate", headers=ctx.headers)).json()
    assert again["status"] == "paper" and again["ramp"]["fraction"] == 0.5 and again["paused_at"] is None
    stopped = await async_client.post(f"{BASE}/deployments/{d['id']}/stop", json={"mode": "liquidate"},
                                      headers=ctx.headers)
    assert stopped.status_code == 200
    async with db_session() as db:
        row = await db.get(QuantDeployment, uuid.UUID(d["id"]))
    assert row.state == {**progressed, "stop": {"immediate": False}}


# --- R81 and A5/A10 parity ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_config_hash_matches_worker(async_client, monkeypatch):
    from server.quant_worker.engine import simulator

    assert simulator.config_hash is registry.config_hash
    assert simulator._canonical is registry._canonical
    ctx = await setup(async_client, monkeypatch)
    custom = await create(ctx, params={"sma_months": 11})
    rule = await create(ctx, template="multi_factor", universe={"kind": "preset", "preset": "us_stocks_rule"})
    for out in (custom, rule):
        row = await version_row(out["current_version"]["id"])
        expected = registry.config_hash(out["template"], row.params, row.tickers, row.universe)
        assert row.config_hash == expected == out["current_version"]["config_hash"]
    row = await version_row(custom["current_version"]["id"])
    assert row.config_hash == registry.config_hash("sma_timing", {"sma_months": 11}, ["TLT", "SPY"], row.universe)


def test_policy_parity():
    assert [key for key, *_ in policy.PORTFOLIO_LIMITS] == list(PORTFOLIO_LIMIT_KEYS)
    assert set(policy.THRESHOLD_DEFAULTS) == set(RiskThresholdsIn.model_fields)
    assert RiskThresholdsIn().model_dump() == policy.THRESHOLD_DEFAULTS
    for key, soft, hard, direction in policy.PORTFOLIO_LIMITS:
        assert direction in ("max", "loss") and isinstance(hard, Decimal)
        if direction == "loss":
            assert soft is None and hard < 0
        elif soft is not None:
            assert soft <= hard, key
    assert policy.PORTFOLIO_LIMIT_INDEX["ticker_stock"] == (Decimal("0.025"), Decimal("0.03"), "max")
    assert policy.PORTFOLIO_LIMIT_INDEX["deployment_daily_loss"] == (None, Decimal("-0.05"), "loss")


def test_policy_is_standard_library_only():
    import ast
    import sys
    from pathlib import Path

    source = Path(policy.__file__).read_text(encoding="utf-8")
    modules = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            modules.update(a.name.split(".")[0] for a in node.names)
        elif isinstance(node, ast.ImportFrom):
            modules.add((node.module or "").split(".")[0])
    assert modules <= set(sys.stdlib_module_names) | {"__future__"}
