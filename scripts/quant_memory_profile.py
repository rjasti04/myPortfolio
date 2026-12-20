"""Peak memory of one Quant backtest, phase by phase, on a synthetic lake (spec R115, R120).

    PYTHONPATH=. python scripts/quant_memory_profile.py --stocks 8000 --sessions 2750 --template multi_factor

Writes a synthetic lake (`tests/backend/quant/synthetic_lake.py`) of the given width into a temporary
directory (or `--lake DIR`, kept for reuse), then runs what a `backtest` job runs for one
`us_stocks_rule` version - `research.prepare` and `protocol.run_backtest` - and one sensitivity-grid
point. A second process samples this one's RSS and anonymous RSS every 20 ms, so a long NumPy call
holding the GIL cannot hide a peak, and the report gives each phase's peak and the RSS left at its
end. The validation counts default to the job's (`protocol.JOB_SETTINGS`); `--subsample-draws` and
`--random-portfolios` lower them to shorten a run without changing its peak, since each draw's result
is dropped before the next. Nothing here touches a database, the network or a real lake.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite://")  # research.py imports the models; nothing connects


def _sample(pid: int, out: Path, every: float) -> None:
    """The sampler process: one `time rss_kb anon_kb` line per tick until the target exits."""
    status = Path(f"/proc/{pid}/status")
    with out.open("w") as fh:
        while True:
            try:
                text = status.read_text()
            except (FileNotFoundError, ProcessLookupError):
                return
            values = {}
            for line in text.splitlines():
                if line.startswith(("VmRSS:", "RssAnon:")):
                    key, value = line.split(":", 1)
                    values[key] = int(value.split()[0])
            fh.write(f"{time.time():.4f} {values.get('VmRSS', 0)} {values.get('RssAnon', 0)}\n")
            fh.flush()
            time.sleep(every)


class Phases:
    def __init__(self) -> None:
        self.marks: list[tuple[str, float]] = []

    def mark(self, name: str) -> None:
        self.marks.append((name, time.time()))

    def wrap(self, module, attribute: str, name: str, after: str) -> None:
        """Mark `name` while `module.attribute` runs (the protocol looks it up on the module)."""
        original = getattr(module, attribute)

        def wrapped(*args, **kwargs):
            self.mark(name)
            try:
                return original(*args, **kwargs)
            finally:
                self.mark(after)

        setattr(module, attribute, wrapped)


def _report(phases: Phases, samples: Path, end: float) -> list[dict]:
    rows = []
    for line in samples.read_text().splitlines():
        t, rss, anon = line.split()
        rows.append((float(t), int(rss) / 1024, int(anon) / 1024))
    out = []
    marks = phases.marks + [("end", end)]
    for (name, start), (_, stop) in zip(marks, marks[1:], strict=False):
        inside = [r for r in rows if start <= r[0] <= stop]
        if not inside:
            continue
        out.append({"phase": name, "seconds": round(stop - start, 1),
                    "peak_rss_mb": round(max(r[1] for r in inside)), "peak_anon_mb": round(max(r[2] for r in inside)),
                    "end_rss_mb": round(inside[-1][1])})
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stocks", type=int, default=8000)
    parser.add_argument("--sessions", type=int, default=2750)
    parser.add_argument("--template", default="multi_factor",
                        choices=("multi_factor", "conservative_formula", "residual_momentum"))
    parser.add_argument("--lake", type=Path, help="lake directory to create or reuse (default: a temporary one)")
    parser.add_argument("--subsample-draws", type=int)
    parser.add_argument("--random-portfolios", type=int)
    parser.add_argument("--bootstrap-paths", type=int)
    parser.add_argument("--quick", action="store_true",
                        help="one value per robustness sweep and one subsample: the same peaks in far less time")
    parser.add_argument("--json", action="store_true", help="print the report as JSON")
    parser.add_argument("--sample", nargs=3, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.sample:
        _sample(int(args.sample[0]), Path(args.sample[1]), float(args.sample[2]))
        return 0

    from server.quant_worker.data import lake as lake_store
    from server.quant_worker.data.calendar import load_calendar
    from server.quant_worker.engine import research
    from server.quant_worker.engine.validation import placebos, protocol, robustness, walkforward
    from tests.backend.quant.synthetic_lake import write_lake

    work = Path(tempfile.mkdtemp(prefix="quant-memory-"))
    samples = work / "samples.txt"
    sampler = subprocess.Popen([sys.executable, __file__, "--sample", str(os.getpid()), str(samples), "0.02"])
    phases = Phases()
    try:
        lake_dir = args.lake or work / "lake"
        # The lake version is named by the snapshot id a job would pin; one id per width, so a kept
        # `--lake` is reused.
        snapshot_id = uuid.uuid5(uuid.NAMESPACE_URL, f"quant-memory-profile:{args.stocks}x{args.sessions}")
        phases.mark("write synthetic lake")
        lake = lake_store.open_version(lake_dir, str(snapshot_id))
        if lake is None:
            write_lake(lake_dir, str(snapshot_id), n_stocks=args.stocks, n_sessions=args.sessions)
            lake = lake_store.open_version(lake_dir, str(snapshot_id))
        snapshot = research.SnapshotInfo(id=snapshot_id, session_date=load_calendar(lake).sessions[-1])
        quick = {"lags": (2,), "cost_multipliers": (1.0, 2.0), "fundamentals_lags": (10,), "subsample_draws": 1} \
            if args.quick else {}
        settings = dataclasses.replace(protocol.JOB_SETTINGS, **quick, **{k: v for k, v in {
            "subsample_draws": args.subsample_draws, "random_portfolios": args.random_portfolios,
            "bootstrap_paths": args.bootstrap_paths}.items() if v is not None})
        info = research.VersionInfo(
            id=uuid.uuid4(), deployment_id=uuid.uuid4(), version=1, template=args.template, name="profile",
            universe_kind="preset", universe_preset="us_stocks_rule", params={}, tickers=(),
            universe={"rule": "us_stocks"}, config_hash="0" * 64, offline_trials=0, preregistration=None)
        phases.mark("panel build")
        prepared = research.prepare(lake_dir, snapshot, [info])
        panel, config = prepared.panel, prepared.configs[0]
        for module, attribute in ((walkforward, "walk_forward"), (robustness, "robustness"), (placebos, "placebos")):
            phases.wrap(module, attribute, attribute.replace("_", "-"), "between phases")
        phases.mark("main run and diagnostics")
        outcome = protocol.run_backtest(panel, config, settings=settings, config_hash=info.config_hash)
        grid = protocol.grid_plan(config, settings)
        key = next(k for k in grid.configs() if k != grid.default_key)
        phases.mark("one grid point")
        protocol.run_point(panel, config, grid.configs()[key])
        end = time.time()
        width = {"stocks": args.stocks, "sessions": args.sessions, "panel_sessions": panel.n_sessions,
                 "panel_columns": panel.n_symbols, "template": args.template,
                 "net_sharpe": outcome.metrics.get("sharpe"), "settings": dataclasses.asdict(settings),
                 "scratch_mb": round((panel.scratch.filed_bytes if panel.scratch else 0) / 2**20)}
    finally:
        time.sleep(0.1)
        sampler.terminate()
        sampler.wait()
    report = _report(phases, samples, end)
    if args.json:
        print(json.dumps({"width": width, "phases": report}, indent=1, default=str))
    else:
        print(f"{args.template}: {width['panel_columns']} columns x {width['panel_sessions']} sessions; "
              f"{width['scratch_mb']} MB written to scratch files over the run")
        print(f"{'phase':32} {'secs':>7} {'peak RSS':>9} {'peak anon':>10} {'RSS at end':>11}")
        for row in report:
            print(f"{row['phase']:32} {row['seconds']:>7} {row['peak_rss_mb']:>7} MB {row['peak_anon_mb']:>8} MB "
                  f"{row['end_rss_mb']:>9} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
