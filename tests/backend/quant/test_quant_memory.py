"""R116: the memory work on the backtest path changes no output.

`test_protocol_outputs_unchanged` runs the backtest half of the protocol (main run, robustness,
placebos, walk-forward, significance, gates) and a fixed sample of sensitivity-grid points for T1,
F1, F2 and F3 at their published defaults on one synthetic lake (`synthetic_lake.py`: 160 stocks,
2,300 sessions, so F3 trades), and compares every section with `golden_protocol.json`, recorded on
the code before the change. Each section is fingerprinted: a sha256 over its structure (every path,
string, integer, boolean and None, and where each NaN or infinity sits) must match exactly, and its
finite floats' sum, |sum| and position-weighted sum must match to 1e-9 of their magnitude - tight
enough that any real change fails, loose enough for another CPU's last-bit rounding.

Re-record only for a change meant to alter outputs, and say which sections moved and why:

    QUANT_GOLDEN_RECORD=1 PYTHONPATH=. pytest tests/backend/quant/test_quant_memory.py -k outputs
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from server.quant_worker.catalog.context import Panel
from server.quant_worker.engine import research
from server.quant_worker.engine.simulator import config_hash
from server.quant_worker.engine.validation import protocol
from tests.backend.quant.synthetic_lake import write_lake

GOLDEN = Path(__file__).with_name("golden_protocol.json")
RECORD = os.environ.get("QUANT_GOLDEN_RECORD") == "1"
SETTINGS = protocol.ProtocolSettings(bootstrap_paths=50, random_portfolios=10, subsample_draws=2, n_joint=2,
                                     walkforward_warmup=126, walkforward_test=63)
FAMILY = protocol.FamilyTrials(n_trials=4, sharpes=(0.2, 0.5, 0.9), family_key="golden")
CASES = {
    "T1": ("trend_ensemble", ("SPY", "IEF", "GLD", "DBC")),
    "F1": ("multi_factor", ()),
    "F2": ("conservative_formula", ()),
    "F3": ("residual_momentum", ()),
}
GRID_SAMPLE = 5  # grid points per case, evenly spaced over the plan, plus the default point
PANEL_FIELDS = ("sessions", "permatickers", "tickers", "close", "close_unadj", "close_split", "open", "high", "low",
                "volume", "cash", "is_etf", "asset_class", "sector", "delist_idx", "delisting_reason", "marketcap",
                "common_stock", "primary_class", "month_end_idx", "factors", "rf_monthly")


# --- fingerprints ---------------------------------------------------------------------------------


def _leaves(value: Any, path: str, out: list) -> None:
    if isinstance(value, Mapping):
        for key in sorted(value, key=str):
            _leaves(value[key], f"{path}/{key}", out)
    elif isinstance(value, (list, tuple)):
        out.append((path, f"len={len(value)}"))
        for k, item in enumerate(value):
            _leaves(item, f"{path}[{k}]", out)
    elif isinstance(value, np.ndarray):
        if value.dtype.kind == "f":
            out.append((path, f"array{value.shape}"))
            out.append((path, value.astype(np.float64).ravel()))
        else:
            out.append((path, f"array{value.shape}:{value.dtype.kind}"))
            _leaves(value.astype(str).ravel().tolist() if value.dtype.kind == "M" else value.ravel().tolist(), path, out)
    elif isinstance(value, (float, np.floating)):
        out.append((path, np.array([float(value)])))
    else:
        out.append((path, repr(value.item() if isinstance(value, np.generic) else value)))


def fingerprint(value: Any) -> dict[str, Any]:
    leaves: list = []
    _leaves(value, "", leaves)
    structure = hashlib.sha256()
    floats = []
    for path, leaf in leaves:
        if isinstance(leaf, np.ndarray):
            finite = np.isfinite(leaf)
            tags = np.where(finite, "f", np.where(np.isnan(leaf), "nan", np.where(leaf > 0, "inf", "-inf")))
            structure.update(f"{path}:{''.join(t[0] if t == 'f' else f'<{t}>' for t in tags)}\n".encode())
            floats.append(leaf[finite])
        else:
            structure.update(f"{path}={leaf}\n".encode())
    x = np.concatenate(floats) if floats else np.zeros(0)
    w = np.sin(np.arange(1, x.size + 1, dtype=np.float64))
    return {"structure": structure.hexdigest(), "n": int(x.size), "sum": float(x.sum()),
            "abs": float(np.abs(x).sum()), "weighted": float((x * w).sum())}


def _same(found: Mapping[str, Any], want: Mapping[str, Any]) -> bool:
    if found["structure"] != want["structure"] or found["n"] != want["n"]:
        return False
    scale = max(want["abs"], 1e-300)
    return all(math.isclose(found[k], want[k], rel_tol=0.0, abs_tol=1e-9 * scale) for k in ("sum", "abs", "weighted"))


# --- the runs -------------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def lake(tmp_path_factory):
    path = tmp_path_factory.mktemp("golden-lake")
    snapshot = uuid.uuid4()
    days = write_lake(path, str(snapshot), n_stocks=160, n_sessions=2300)
    return path, research.SnapshotInfo(id=snapshot, session_date=days[-1])


def _version(template: str, tickers: tuple[str, ...]) -> research.VersionInfo:
    rule = not tickers
    return research.VersionInfo(
        id=uuid.uuid5(uuid.NAMESPACE_URL, f"golden:{template}"), deployment_id=uuid.uuid4(), version=1,
        template=template, name=template, universe_kind="preset" if rule else "custom",
        universe_preset="us_stocks_rule" if rule else None, params={}, tickers=tickers,
        universe={"rule": "us_stocks"} if rule else "list",
        config_hash=config_hash(template, {}, list(tickers), "list"), offline_trials=0, preregistration=None)


def panel_sections(panel: Panel) -> dict[str, Any]:
    out = {name: getattr(panel, name) for name in PANEL_FIELDS}
    f = panel.fundamentals
    out["fundamentals"] = None if f is None else {
        "sym": f.sym, "available_idx": f.available_idx, "report_period": f.report_period, "fields": f.fields}
    out["mcap_rank"] = panel.cache.get("mcap_rank")
    return out


def protocol_outputs(data_dir: Path, snapshot: research.SnapshotInfo, case: str) -> dict[str, Any]:
    template, tickers = CASES[case]
    version = _version(template, tickers)
    prepared = research.prepare(data_dir, snapshot, [version])
    panel, config = prepared.panel, prepared.configs[0]
    sections: dict[str, Any] = {f"panel.{k}": v for k, v in panel_sections(panel).items()}
    outcome = protocol.run_backtest(panel, config, family_trials=FAMILY, settings=SETTINGS,
                                    config_hash=version.config_hash)
    sections["result.returns"] = outcome.result.returns
    sections["result.gross_returns"] = outcome.result.gross_returns
    sections["result.weights"] = outcome.result.weights
    for key, value in outcome.diagnostics.items():
        sections[f"diagnostics.{key}"] = value
    sections["metrics"] = outcome.metrics
    sections["weekly_series"] = outcome.weekly_series
    sections["gate_results"] = outcome.gate_results
    grid = protocol.grid_plan(config, SETTINGS)
    keys = list(grid.configs())
    step = max(1, len(keys) // GRID_SAMPLE)
    sample = sorted(set(keys[::step][:GRID_SAMPLE]) | {grid.default_key})
    sections["grid.sample"] = {key: protocol.run_point(panel, config, grid.configs()[key]) for key in sample}
    return sections


@pytest.mark.parametrize("case", list(CASES))
def test_protocol_outputs_unchanged(lake, case):
    """R116: every output section of T1, F1, F2 and F3 matches the pre-change recording."""
    data_dir, snapshot = lake
    found = {name: fingerprint(value) for name, value in protocol_outputs(data_dir, snapshot, case).items()}
    if RECORD:
        stored = json.loads(GOLDEN.read_text()) if GOLDEN.exists() else {}
        stored[case] = found
        GOLDEN.write_text(json.dumps(stored, indent=1, sort_keys=True) + "\n")
        pytest.skip(f"recorded {case}")
    want = json.loads(GOLDEN.read_text())[case]
    assert sorted(found) == sorted(want), "the set of output sections changed"
    moved = [name for name in want if not _same(found[name], want[name])]
    assert not moved, f"{case}: these sections changed: {moved}"


def test_fingerprint_sees_a_one_ulp_free_change_but_not_rounding():
    base = {"a": [1.0, 2.0, float("nan")], "b": np.arange(5, dtype=float), "c": "x"}
    same = {"a": [1.0, 2.0 + 1e-15, float("nan")], "b": np.arange(5, dtype=float), "c": "x"}
    assert _same(fingerprint(same), fingerprint(base))
    for changed in ({"a": [1.0, 2.0001, float("nan")], "b": np.arange(5, dtype=float), "c": "x"},
                    {"a": [2.0, 1.0, float("nan")], "b": np.arange(5, dtype=float), "c": "x"},  # swapped
                    {"a": [1.0, float("nan"), 2.0], "b": np.arange(5, dtype=float), "c": "x"},  # NaN moved
                    {"a": [1.0, 2.0, float("nan")], "b": np.arange(5, dtype=float), "c": "y"}):
        assert not _same(fingerprint(changed), fingerprint(base))
