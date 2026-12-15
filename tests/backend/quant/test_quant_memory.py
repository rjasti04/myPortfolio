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
import tracemalloc
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np
import polars as pl
import pytest

from server.quant_worker.catalog import conservative_formula, multi_factor
from server.quant_worker.catalog.context import SF1_FIELDS, Panel
from server.quant_worker.data import factors
from server.quant_worker.data.calendar import load_calendar
from server.quant_worker.data.lake import open_version
from server.quant_worker.engine import research
from server.quant_worker.engine import scratch as scratch_store
from server.quant_worker.engine.panel import build_panel
from server.quant_worker.engine.simulator import config_hash
from server.quant_worker.engine.validation import placebos, protocol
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


@pytest.mark.parametrize("case", ["T1", "F1"])
def test_protocol_outputs_unchanged_with_file_backed_arrays(lake, case, monkeypatch):
    """R116: with every panel array and memo in a scratch file (threshold 1 byte, so the small
    synthetic panel goes to disk as a production-width one does), the outputs still match."""
    data_dir, snapshot = lake
    monkeypatch.setattr(scratch_store, "MIN_BYTES", 1)
    panels: list[Panel] = []
    prepare = research.prepare

    def kept(*args, **kwargs):
        prepared = prepare(*args, **kwargs)
        panels.append(prepared.panel)
        return prepared

    monkeypatch.setattr(research, "prepare", kept)
    found = {name: fingerprint(value) for name, value in protocol_outputs(data_dir, snapshot, case).items()}
    (panel,) = panels
    assert panel.scratch is not None and panel.scratch.filed_bytes > 0
    for name in ("close", "close_unadj", "close_split", "open", "high", "low", "volume"):
        assert scratch_store.file_backed(getattr(panel, name)), name
    wide = [key for key, value in panel.cache.items() if isinstance(value, np.ndarray) and value.ndim == 2]
    assert wide and all(scratch_store.file_backed(panel.cache[key]) for key in wide), wide
    want = json.loads(GOLDEN.read_text())[case]
    moved = [name for name in want if not _same(found[name], want[name])]
    assert not moved, f"{case}: these sections changed: {moved}"


def _mapped(directory: Path) -> int:
    with open("/proc/self/maps") as maps:
        return sum(str(directory) in line for line in maps)


def test_scratch_arrays_are_file_backed_unlinked_and_freed(tmp_path):
    """R116: a large array lives in an unlinked file mapped shared - nothing to sweep after a kill
    - keeps the dtype, shape, values and write flag it is given, and frees its mapping with it."""
    store = scratch_store.Scratch(tmp_path / "scratch", min_bytes=1 << 20)
    small = store.full((10, 10), np.nan)
    assert not scratch_store.file_backed(small) and store.filed_bytes == 0
    wide = store.full((512, 300), np.nan)
    assert scratch_store.file_backed(wide) and wide.flags.writeable and wide.dtype == np.float64
    wide[3, 4] = 7.0
    assert wide[3, 4] == 7.0 and int(np.isnan(wide).sum()) == wide.size - 1
    assert not scratch_store.file_backed(wide * 2.0)  # arithmetic makes ordinary arrays
    assert scratch_store.file_backed(wide[:, 5:9])
    source = np.arange(512 * 300, dtype=np.int64).reshape(512, 300)
    source.flags.writeable = False
    kept = store.keep(source)
    assert scratch_store.file_backed(kept) and kept.dtype == np.int64 and not kept.flags.writeable
    np.testing.assert_array_equal(kept, source)
    assert store.keep(kept) is kept and store.keep({"a": 1}) == {"a": 1}
    assert list((tmp_path / "scratch").iterdir()) == []  # unlinked at creation
    assert _mapped(tmp_path / "scratch") == 2
    del wide, kept
    assert _mapped(tmp_path / "scratch") == 0


def test_a_full_scratch_disk_is_an_error_not_a_crash(tmp_path, monkeypatch):
    """R116: a scratch file's blocks are reserved before it is mapped, so a full disk raises
    OSError (a job error) instead of a SIGBUS on the first write to a sparse file's hole; nothing
    is left behind."""
    import errno

    store = scratch_store.Scratch(tmp_path / "scratch", min_bytes=1 << 20)
    reserved = []
    real = getattr(scratch_store.os, "posix_fallocate", None)

    def fallocate(fd, offset, length):
        reserved.append(length)
        if real is not None:
            real(fd, offset, length)

    monkeypatch.setattr(scratch_store.os, "posix_fallocate", fallocate, raising=False)
    wide = store.empty((512, 300))
    assert reserved == [wide.nbytes]
    del wide

    def full_disk(fd, offset, length):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(scratch_store.os, "posix_fallocate", full_disk, raising=False)
    with pytest.raises(OSError) as raised:
        store.full((512, 300), np.nan)
    assert raised.value.errno == errno.ENOSPC
    assert list((tmp_path / "scratch").iterdir()) == [] and _mapped(tmp_path / "scratch") == 0


def _memos(panel: Panel) -> dict[str, np.ndarray]:
    from server.quant_worker.catalog import primitives
    from server.quant_worker.engine import costs, simulator

    return {
        "marks": simulator.panel_marks(panel), "simple_returns": simulator._simple_returns(panel),
        "sigma_star": primitives.panel_sigma_star(panel), "dollar_volume": primitives.dollar_volume(panel),
        "non_ok_streak": np.stack([primitives.non_ok_streak(panel, t) for t in range(panel.n_sessions)]),
        "adv": costs.adv(panel), "cs_half_bp": costs.CostModel(panel)._cs_half_bp(),
    }


def _random_panel(seed: int, n_t: int, n_s: int) -> Panel:
    from server.quant_worker.catalog.context import panel_from_closes

    rng = np.random.default_rng(seed)
    close = np.exp(np.cumsum(rng.normal(0, 0.02, size=(n_t, n_s)), axis=0)) * 50
    close[rng.random((n_t, n_s)) < 0.05] = np.nan
    close[: n_t // 10, : n_s // 2] = np.nan  # late listings
    volume = rng.integers(0, 1000, size=(n_t, n_s)).astype(float)
    volume[rng.random((n_t, n_s)) < 0.03] = np.nan
    panel = panel_from_closes(close, volume=volume)
    panel.high = close * (1 + rng.random((n_t, n_s)) * 0.03)
    panel.low = close * (1 - rng.random((n_t, n_s)) * 0.03)
    panel.low[rng.random((n_t, n_s)) < 0.01] = 0.0
    return panel


@pytest.mark.parametrize("block", [1, 3, 7])
def test_column_blocked_memos_match_the_whole_panel(block, monkeypatch, tmp_path):
    """R116: a memo built a block of columns at a time, in a scratch file, is byte-identical to the
    same memo over the whole panel in memory - every block width, a ragged last block included."""
    from server.quant_worker.catalog import context, primitives

    whole = _memos(_random_panel(5, 400, 23))
    monkeypatch.setattr(context, "MEMO_BLOCK_COLUMNS", block)
    panel = _random_panel(5, 400, 23)
    panel.scratch = scratch_store.Scratch(tmp_path, min_bytes=1)
    blocked = _memos(panel)
    for key, want in whole.items():
        got = blocked[key]
        assert got.dtype == want.dtype and got.tobytes() == want.tobytes(), key
    for key in ("simulator:marks", "sigma_star:35:0.7:0.04", "costs:cs_half_bp:21", "costs:adv:20"):
        assert scratch_store.file_backed(panel.cache[key]), key
    # The shared forward fill is the one the simulator and the benchmarks each used to compute.
    close = panel.close
    valid = ~np.isnan(close)
    rows = np.where(valid, np.arange(close.shape[0])[:, None], 0)
    np.maximum.accumulate(rows, axis=0, out=rows)
    before = np.take_along_axis(close, rows, axis=0)
    before[np.cumsum(valid, axis=0) == 0] = np.nan
    assert primitives.carried_forward(close).tobytes() == before.tobytes()


def test_fingerprint_sees_a_one_ulp_free_change_but_not_rounding():
    base = {"a": [1.0, 2.0, float("nan")], "b": np.arange(5, dtype=float), "c": "x"}
    same = {"a": [1.0, 2.0 + 1e-15, float("nan")], "b": np.arange(5, dtype=float), "c": "x"}
    assert _same(fingerprint(same), fingerprint(base))
    for changed in ({"a": [1.0, 2.0001, float("nan")], "b": np.arange(5, dtype=float), "c": "x"},
                    {"a": [2.0, 1.0, float("nan")], "b": np.arange(5, dtype=float), "c": "x"},  # swapped
                    {"a": [1.0, float("nan"), 2.0], "b": np.arange(5, dtype=float), "c": "x"},  # NaN moved
                    {"a": [1.0, 2.0, float("nan")], "b": np.arange(5, dtype=float), "c": "y"}):
        assert not _same(fingerprint(changed), fingerprint(base))


# --- where the memory went ------------------------------------------------------------------------


def _nbytes(value: Any) -> int:
    if isinstance(value, np.ndarray):
        return value.nbytes if value.base is None else 0
    if isinstance(value, Mapping):
        return sum(_nbytes(v) for v in value.values())
    return 0


def panel_bytes(panel: Panel) -> int:
    sections = panel_sections(panel)
    return sum(_nbytes(v) for v in sections.values()) + sum(_nbytes(v) for v in panel.cache.values()
                                                             if v is not sections["mcap_rank"])


def test_build_panel_has_no_full_copies(lake):
    """R116: building a rule-universe panel never holds a second copy of its (T, N) arrays -
    the bars are scattered in place a year at a time and open/high/low adjusted in place. NumPy
    reports its buffers to tracemalloc; Polars' do not count, and are bounded by the year."""
    data_dir, snapshot = lake
    store = open_version(data_dir, str(snapshot.id))
    sessions = load_calendar(store).sessions
    tracemalloc.start()
    try:
        panel = build_panel(store, start=sessions[0], end=sessions[-1], tickers=["SPY", "BIL"], rule_universe=True)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert panel.n_symbols > 150
    assert peak <= 1.25 * panel_bytes(panel), (peak, panel_bytes(panel))


def _whole_table_month_ends(store, dataset: str, column: str, through) -> pl.DataFrame:
    """The grouping as it was before R116: the whole table sorted at once."""
    rows = store.scan(dataset).filter(pl.col(column).is_not_null())
    if through is not None:
        rows = rows.filter(pl.col("date") <= through)
    return (
        rows.with_columns((pl.col("date").dt.year() * 12 + pl.col("date").dt.month() - 1).alias("month"))
        .sort("permaticker", "date")
        .group_by("permaticker", "month", maintain_order=True)
        .agg(pl.col(column).last())
        .sort("permaticker", "month")
        .collect()
    )


def test_month_end_values_match_the_whole_table_grouping(lake):
    """R116: the factors' month-end prices and market caps, built a year at a time, are the
    whole-table grouping's rows - same values to the bit, same order - for the full history and
    for a cut that ends mid-year."""
    data_dir, snapshot = lake
    store = open_version(data_dir, str(snapshot.id))
    sessions = load_calendar(store).sessions
    for through in (None, sessions[len(sessions) // 2]):
        for dataset, column in (("sep", "close_adj"), ("daily", "marketcap")):
            want = _whole_table_month_ends(store, dataset, column, through)
            found = factors._month_end_values(store, dataset, column, column, through)
            assert found.height > 0 and found.schema == want.schema, (dataset, through)
            for name in found.columns:
                assert found[name].to_numpy().tobytes() == want[name].to_numpy().tobytes(), (dataset, through, name)


def test_placebo_panel_shares_prices(lake):
    """R116: a placebo panel holds one new close; open, high, low and the unadjusted close are one
    read-only view of it, and the volume is the original's, not copies."""
    data_dir, snapshot = lake
    prepared = research.prepare(data_dir, snapshot, [_version("multi_factor", ())])
    panel = prepared.panel
    for build in (lambda: placebos.random_walk_panel(panel, 0), lambda: placebos.block_shuffled_panel(panel, 1)):
        placebo = build()
        for name in ("open", "high", "low", "close_unadj"):
            follows = getattr(placebo, name)
            assert np.shares_memory(follows, placebo.close) and not follows.flags.writeable, name
            np.testing.assert_array_equal(follows, placebo.close)
        assert placebo.volume is panel.volume and placebo.close_split is None and placebo.cache == {}


def test_panel_loads_every_field_a_template_reads():
    """R116: the panel loads SF1_FIELDS only, so every template's field list must be inside it
    (each module also asserts this at import)."""
    assert set(multi_factor.FUNDAMENTAL_FIELDS) <= set(SF1_FIELDS)
    assert set(conservative_formula.FIELDS) <= set(SF1_FIELDS)
