"""The research jobs: backtests, the one-time holdout and the sensitivity grid (intent §7, §8, B1-B3;
R30, R37, R38).

Two job kinds, run by the worker loop (`handlers.py`, each in its own process, `child.py`):

**`backtest`** - payload `{"deployment_version_id": uuid, "mode": "single" | "walk_forward" |
"combined" | "holdout", "snapshot_id"?: uuid, "deployment_version_ids"?: [uuid, ...]}`:

1. *Refusals* (`jobs.JobRejected`, a fixed sentence each): an unknown key or a
   malformed id; a version that does not exist; a version with no
   pre-registration (R37), an invalid one, or one without a max-drawdown
   limit; a requested snapshot that does not exist or did not pass; no passed
   snapshot at all; a snapshot whose lake version has been pruned
   (`lake.KEEP_VERSIONS`); a list the snapshot cannot build; a snapshot too
   short for the holdout plus the template's warm-up; a second holdout of a
   version; a holdout whose window a family run has seen.
2. *Snapshot*: the given one, else the latest passed (by session, then write
   time); its id is the lake version name.
3. *Holdout* (R38): the last `HOLDOUT_SESSIONS` (756, three years of
   sessions - counted in sessions, not by date) of the snapshot's calendar are
   hidden from every other mode: the panel is built only up to the session
   756 before the snapshot's last, so no later price, fundamental, factor or
   cash value is even loaded. The boundary is pinned per trial family (R104,
   `family_window`): every later non-holdout run also ends at the family's
   earliest succeeded run's last session, so a newer snapshot never moves it,
   and the grid rebuilds its run's own window. `mode="holdout"` builds the full
   panel and starts the session after the latest session any of the family's
   runs saw - refused when that leaves fewer than 756 sessions (a run saw into
   the window) - runs the version once over the hidden window (the history
   before it is the strategy's warm-up only) and inserts the version's one `holdout_runs` row;
   a second request is refused (and the table's unique key and INSERT-only
   grant back that up). The holdout passes when its net excess Sharpe is > 0
   and its max drawdown is within the pre-registered limit.
4. *Trials* (R30, `family_trials`): a family is the template plus the
   deployment's universe preset key, or the template plus the canonical sorted
   ticker set of a custom list (the canonical JSON of the universe for a
   custom rule); N = distinct config hashes among the family's succeeded
   `backtest_runs` (the run in hand included) + Σ over the family's distinct
   version hashes of the largest `offline_trials` declared for it + every
   holdout after the family's first (the one in hand included) + the grid
   trials below (R127). A combined run stores one row per member version under
   the combined hash, so it counts once in each member's family (B1 row 25).
   An identical rerun, or a new deployment with a hash the family already has,
   adds nothing. A finished sensitivity grid is diagnostic until a version
   whose config hash is new to the family is created after it - the owner
   choosing a different configuration after seeing it (B3, the owner's D2) -
   and then its points count, each distinct grid configuration once across all
   of the family's grids, never a point at a cost-stress setting
   (`sensitivity.stress_keys`) or one whose parameters are a counted version's
   own (its default point, or a point later adopted as a version: its hash
   already counts). Renaming or recreating a deployment keeps its family, so it
   does not reset N. The trial-Sharpe variance (R126) is the sample variance
   (ddof 1) of the trials N counts whose Sharpe is known: the latest (by
   `finished_at`) stored Sharpe of each *other* distinct hash, the Sharpes of
   the counted grid points (each from its latest grid) and the run's own
   (R102); offline trials count in N only. Below two finite values it is
   unknown, so with N > 1 the DSR is null until the run's grid supplies a
   variance (`protocol.grid_deflation`).
5. *Runs*: one `backtest_runs` row per run (per member version for
   `combined`), inserted `running` up front and updated at the end within
   `BACKTEST_UPDATE_COLUMNS`: metrics, the weekly series, diagnostics,
   provisional gate results, `verdict` NULL (the grid sets it). `single` then
   enqueues a `sensitivity_grid` job for the run (dedupe key
   `sensitivity_grid:<run id>`). `walk_forward` is the cheaper stability check:
   the main run, its diagnostics and the walk-forward table, without
   robustness, placebos or a grid. `combined` nets the versions into one book
   (R40) and stores diagnostics without gates (the gates judge one version).
6. The simulation and statistics run in `asyncio.to_thread`; each database
   step opens its own session.

**`sensitivity_grid`** - payload `{"backtest_run_id": uuid}`: rebuilds the
run's panel from its snapshot, runs every distinct configuration of the B3
grid (`protocol.grid_plan`) at the lowest priority, and finally stores the
plateau and PBO in the run's diagnostics, the grid summary in `sensitivity`,
the final gate results and the verdict.

*Pre-emption.* Before each grid point the job asks `jobs.preempt_requested`
whether a higher-priority job is queued. Each finished point's daily returns
are already on disk under `<data dir>/research/grid/<run id>/<config key>.npy`
(written atomically), so to yield the job puts its own row back in the queue -
an UPDATE of `status`, `claimed_by`, `claimed_at`, `started_at` and `progress`
(all in `JOB_UPDATE_COLUMNS`) - and returns `{"yielded": True, ...}`, which
`__main__._execute` takes as "nothing to record". The next claim (the job keeps
its `created_at`, so it is next among grids; `attempts` counts the claims)
finds the files and runs only the missing points. A grid is a pure function of
the version and the seed (R26), so a missing or short file is simply
recomputed; the directory is removed when the grid finishes. If the worker
stops mid-grid the start-up sweep fails the job (`jobs.fail_orphans`); a grid
job queued again for the same run resumes from the same files.

Choices where the intent is silent: research runs use no owner dollar limits,
risk thresholds or budget (the version's strategy alone, on a $1M book); a
run starts at the template's first signal day after its warm-up
(`protocol.trading_start`); the API's `sensitivity` mode (spec §2) is not a
backtest mode here - the grid follows every `single` run.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import hashlib
import json
import logging
import math
import os
import shutil
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Iterable, Mapping, Optional, Sequence

import numpy as np
import polars as pl
from pydantic import ValidationError
from sqlalchemy import func, select, update

from server.models.quant import (
    QuantBacktestRun,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentVersion,
    QuantHoldoutRun,
    QuantJob,
)
from server.models.quant._base import JOB_PRIORITIES
from server.quant_worker import jobs
from server.quant_worker.catalog import preregistration as prereg
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.family import family_key  # re-exported: the API reads the same key (R141)
from server.quant_worker.data import lake as lake_store
from server.quant_worker.data.calendar import load_calendar
from server.quant_worker.engine import metrics
from server.quant_worker.engine.panel import build_panel
from server.quant_worker.engine.scratch import Scratch
from server.quant_worker.engine.simulator import DeploymentConfig, simulate_combined
from server.quant_worker.engine.validation import benchmarks, protocol, sensitivity, walkforward

logger = logging.getLogger("quant_worker")

HOLDOUT_SESSIONS = 756
MODES = ("single", "walk_forward", "combined", "holdout")
BACKTEST_KEYS = frozenset({"deployment_version_id", "mode", "snapshot_id", "deployment_version_ids"})
GRID_KEYS = frozenset({"backtest_run_id"})
MAX_COMBINED = 10
INITIAL_NAV = 1_000_000.0
BENCHMARK_TICKERS = (benchmarks.BIL, benchmarks.SPY, benchmarks.IEF)
GRID_DIR = ("research", "grid")
SENSITIVITY_KIND = "sensitivity_grid"
# The marker `__main__._execute` reads: the handler has put its job back in the queue.
YIELDED = "yielded"
RUN_FAILED = "the run failed; the worker log has the detail"

# Fixed refusal sentences (stored verbatim in `jobs.error`; never data).
R_PAYLOAD = "the job payload is not valid"
R_VERSION = "the deployment version does not exist"
R_NO_PREREG = "the deployment version has no pre-registration; a backtest needs one first"
R_BAD_PREREG = "the deployment version's pre-registration is not valid"
R_NO_MAX_DD = "the pre-registration has no max-drawdown limit"
R_SNAPSHOT_UNKNOWN = "the requested data snapshot does not exist"
R_SNAPSHOT_FAILED = "the requested data snapshot did not pass validation"
R_NO_SNAPSHOT = "there is no passed data snapshot to pin the backtest to"
R_PRUNED = "the data snapshot's lake version has been pruned"
R_UNIVERSE = "the deployment's universe cannot be built from this data snapshot"
R_SHORT = "the data snapshot is too short for the holdout and the template's warm-up"
R_HOLDOUT_DONE = "this version's one-time holdout run has already been made"
R_HOLDOUT_SEEN = "a backtest in this version's family has seen part of the holdout window"
R_COMBINED = "a combined backtest needs two to ten distinct deployment versions"
R_RUN_MISSING = "the backtest run does not exist"
R_RUN_NOT_READY = "the backtest run has not succeeded, so it has no grid to run"
R_GRID_DONE = "the backtest run's sensitivity grid has already finished"


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


# --- what the jobs read -----------------------------------------------------------------------


@dataclass(frozen=True)
class VersionInfo:
    id: uuid.UUID
    deployment_id: uuid.UUID
    version: int
    template: str
    name: str
    universe_kind: str
    universe_preset: Optional[str]
    params: dict[str, Any]
    tickers: tuple[str, ...]
    universe: Any
    config_hash: str
    offline_trials: int
    preregistration: Optional[dict[str, Any]]

    @property
    def family_key(self) -> str:
        return family_key(self.template, self.universe_kind, self.universe_preset, self.tickers, self.universe)

    @property
    def rule_universe(self) -> bool:
        kind = registry.spec(self.template).universe_kind
        return kind == "rule" or (kind == "rule_or_list" and not self.tickers)


@dataclass(frozen=True)
class SnapshotInfo:
    id: uuid.UUID
    session_date: dt.date


@dataclass(frozen=True)
class BacktestRequest:
    mode: str
    version_ids: tuple[uuid.UUID, ...]  # the primary first
    snapshot_id: Optional[uuid.UUID]


def _uuid(value: Any) -> uuid.UUID:
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
    except (TypeError, ValueError, AttributeError):
        raise jobs.JobRejected(R_PAYLOAD) from None


def parse_backtest(payload: Mapping[str, Any]) -> BacktestRequest:
    if not isinstance(payload, Mapping) or set(payload) - BACKTEST_KEYS:
        raise jobs.JobRejected(R_PAYLOAD)
    mode = payload.get("mode", "single")
    if mode not in MODES or "deployment_version_id" not in payload:
        raise jobs.JobRejected(R_PAYLOAD)
    primary = _uuid(payload["deployment_version_id"])
    snapshot = _uuid(payload["snapshot_id"]) if payload.get("snapshot_id") is not None else None
    ids: list[uuid.UUID] = [primary]
    if mode == "combined":
        others = payload.get("deployment_version_ids")
        if not isinstance(others, (list, tuple)):
            raise jobs.JobRejected(R_COMBINED)
        for value in others:
            vid = _uuid(value)
            if vid not in ids:
                ids.append(vid)
        if not 2 <= len(ids) <= MAX_COMBINED:
            raise jobs.JobRejected(R_COMBINED)
    elif payload.get("deployment_version_ids") is not None:
        raise jobs.JobRejected(R_PAYLOAD)
    return BacktestRequest(mode=mode, version_ids=tuple(ids), snapshot_id=snapshot)


async def load_version(session, version_id: uuid.UUID) -> VersionInfo:
    row = (await session.execute(
        select(QuantDeploymentVersion, QuantDeployment)
        .join(QuantDeployment, QuantDeployment.id == QuantDeploymentVersion.deployment_id)
        .where(QuantDeploymentVersion.id == version_id)
    )).first()
    if row is None:
        raise jobs.JobRejected(R_VERSION)
    return _info(*row)


def _info(version: QuantDeploymentVersion, deployment: QuantDeployment) -> VersionInfo:
    tickers = version.tickers if isinstance(version.tickers, list) else []
    return VersionInfo(
        id=version.id, deployment_id=deployment.id, version=version.version, template=deployment.template,
        name=deployment.name, universe_kind=deployment.universe_kind, universe_preset=deployment.universe_preset,
        params=dict(version.params or {}), tickers=tuple(str(t) for t in tickers), universe=version.universe,
        config_hash=version.config_hash, offline_trials=int(version.offline_trials or 0),
        preregistration=version.preregistration,
    )


def check_preregistration(version: VersionInfo) -> prereg.Preregistration:
    """R37: a backtest of any kind needs the version's pre-registration, with a max-DD limit."""
    if version.preregistration is None:
        raise jobs.JobRejected(R_NO_PREREG)
    if not prereg.has_max_drawdown_limit(version.preregistration):
        raise jobs.JobRejected(R_NO_MAX_DD)
    try:
        return prereg.parse(version.preregistration)
    except (ValidationError, ValueError):
        raise jobs.JobRejected(R_BAD_PREREG) from None


async def pin_snapshot(session, snapshot_id: Optional[uuid.UUID]) -> SnapshotInfo:
    if snapshot_id is not None:
        row = await session.get(QuantDataSnapshot, snapshot_id)
        if row is None:
            raise jobs.JobRejected(R_SNAPSHOT_UNKNOWN)
        if row.status != "passed":
            raise jobs.JobRejected(R_SNAPSHOT_FAILED)
        return SnapshotInfo(row.id, row.session_date)
    row = (await session.execute(
        select(QuantDataSnapshot.id, QuantDataSnapshot.session_date)
        .where(QuantDataSnapshot.status == "passed")
        .order_by(QuantDataSnapshot.session_date.desc(), QuantDataSnapshot.created_at.desc())
        .limit(1)
    )).first()
    if row is None:
        raise jobs.JobRejected(R_NO_SNAPSHOT)
    return SnapshotInfo(row.id, row.session_date)


# --- trials (R30) -----------------------------------------------------------------------------


def count_trials(hashes: Iterable[str], offline_trials: Iterable[int], n_holdouts: int,
                 current_hash: Optional[str] = None, grid_trials: int = 0) -> int:
    """N = distinct config hashes (with the run in hand) + offline trials (one figure per distinct
    hash, `offline_by_hash`) + holdouts after the first + the grid points that are trials
    (`grid_trial_points`)."""
    distinct = set(hashes)
    if current_hash is not None:
        distinct.add(current_hash)
    return len(distinct) + sum(int(x) for x in offline_trials) + max(0, int(n_holdouts) - 1) + int(grid_trials)


def offline_by_hash(versions: Iterable[tuple[str, Any]]) -> list[int]:
    """R127: the largest `offline_trials` declared for each distinct config hash, so versions that
    repeat a configuration do not declare its offline work twice."""
    best: dict[str, int] = {}
    for config_hash, offline in versions:
        best[config_hash] = max(best.get(config_hash, 0), int(offline or 0))
    return list(best.values())


def _utc(value: dt.datetime) -> dt.datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=dt.timezone.utc)


def first_seen(versions: Iterable[tuple[str, Optional[dt.datetime]]]) -> list[dt.datetime]:
    """When each config hash first appeared in the family: a version created then was new to it."""
    first: dict[str, dt.datetime] = {}
    for config_hash, created in versions:
        if created is not None and (config_hash not in first or _utc(created) < first[config_hash]):
            first[config_hash] = _utc(created)
    return list(first.values())


@dataclass(frozen=True)
class GridRecord:
    summary: Any  # the run's stored `sensitivity`
    finished: Optional[dt.datetime]  # when it was last written
    base: Optional[Mapping[str, Any]]  # the run's version's parameters: the grid was built around them


@dataclass(frozen=True)
class GridTrials:
    sharpes: dict[str, Optional[float]]  # grid config key -> the Sharpe of its latest counted grid
    unnamed: int = 0  # points of a grid stored without its results: counted, not deduplicated

    @property
    def count(self) -> int:
        return len(self.sharpes) + self.unnamed


def grid_trial_points(grids: Iterable[GridRecord], new_configs: Iterable[dt.datetime], *, template: str,
                      counted_keys: Iterable[Optional[str]] = ()) -> GridTrials:
    """R127 (B3, the owner's D2): a finished grid is diagnostic until a version whose config hash
    is new to the family is created after it (`new_configs`, from `first_seen`); its points then
    count, each grid configuration once across the family's grids (the latest grid's Sharpe),
    never a cost-stress point or one whose parameters a counted version already has
    (`counted_keys`: its default point, or a point later adopted as a version). `grids` in the
    order they were written."""
    created = [_utc(c) for c in new_configs if c is not None]
    known = {k for k in counted_keys if k is not None}
    sharpes: dict[str, Optional[float]] = {}
    unnamed = 0
    for grid in grids:
        summary = grid.summary
        if not isinstance(summary, Mapping) or summary.get("status") != "complete" or grid.finished is None:
            continue
        if not any(c > _utc(grid.finished) for c in created):
            continue
        results = summary.get("results")
        if not isinstance(results, Mapping):
            unnamed += max(0, int(summary.get("n_run") or 0) - 1)  # cannot be told apart: counted, the stricter way
            continue
        default = summary.get("default_key")
        stress: frozenset[str] = frozenset()
        if sensitivity.params_key(template, grid.base) == default:  # the grid is the one these parameters build
            try:
                stress = sensitivity.stress_keys(template, grid.base)
            except ValueError:
                stress = frozenset()
        for key, values in results.items():
            if key == default or key in stress or key in known:
                continue
            sharpe = values.get("sharpe") if isinstance(values, Mapping) else None
            sharpes[str(key)] = sharpe if isinstance(sharpe, (int, float)) and not isinstance(sharpe, bool) else None
    return GridTrials(sharpes, unnamed)


trial_variance = protocol.trial_variance


async def _family(session, version: VersionInfo) -> tuple[list[VersionInfo], list[uuid.UUID]]:
    """The versions of `version`'s trial family (module docstring, item 4) and their ids."""
    key = version.family_key
    rows = (await session.execute(
        select(QuantDeploymentVersion, QuantDeployment)
        .join(QuantDeployment, QuantDeployment.id == QuantDeploymentVersion.deployment_id)
        .where(QuantDeployment.template == version.template)
    )).all()
    family = [m for m in (_info(v, d) for v, d in rows) if m.family_key == key]
    return family, [m.id for m in family] or [version.id]


@dataclass(frozen=True)
class FamilyWindow:
    """What the family's succeeded backtest runs have seen (R104): `pin`, the earliest run's
    last session, caps every later non-holdout run; `seen`, the latest, is where a holdout
    may start after. None when the family has no run yet."""

    pin: Optional[dt.date] = None
    seen: Optional[dt.date] = None


async def family_window(session, version: VersionInfo) -> FamilyWindow:
    _, ids = await _family(session, version)
    pin, seen = (await session.execute(
        select(func.min(QuantBacktestRun.end_date), func.max(QuantBacktestRun.end_date))
        .where(QuantBacktestRun.deployment_version_id.in_(ids), QuantBacktestRun.status == "succeeded")
    )).one()
    return FamilyWindow(pin=pin, seen=seen)


def earliest_pin(windows: Iterable[FamilyWindow]) -> Optional[dt.date]:
    pins = [w.pin for w in windows if w.pin is not None]
    return min(pins) if pins else None


async def family_trials(session, version: VersionInfo, *, current_hash: Optional[str],
                        holdout_in_hand: bool = False) -> protocol.FamilyTrials:
    """The DSR inputs of `version`'s trial family (module docstring, item 4; R126, R127)."""
    key = version.family_key
    family, ids = await _family(session, version)
    runs = (await session.execute(
        select(QuantBacktestRun.config_hash, QuantBacktestRun.metrics)
        .where(QuantBacktestRun.deployment_version_id.in_(ids), QuantBacktestRun.status == "succeeded")
        .order_by(QuantBacktestRun.finished_at.asc().nulls_first(), QuantBacktestRun.created_at, QuantBacktestRun.id)
    )).all()
    latest: dict[str, Optional[float]] = {}
    for config_hash, stored in runs:
        latest[config_hash] = (stored or {}).get("sharpe") if isinstance(stored, Mapping) else None
    holdouts = int(await session.scalar(
        select(func.count()).select_from(QuantHoldoutRun).where(QuantHoldoutRun.deployment_version_id.in_(ids))
    ) or 0) + (1 if holdout_in_hand else 0)
    offline = offline_by_hash((m.config_hash, m.offline_trials) for m in family)
    grids = (await session.execute(
        select(QuantBacktestRun.sensitivity, QuantBacktestRun.updated_at, QuantBacktestRun.deployment_version_id)
        .where(QuantBacktestRun.deployment_version_id.in_(ids), QuantBacktestRun.status == "succeeded",
               QuantBacktestRun.sensitivity.is_not(None))
        .order_by(QuantBacktestRun.updated_at.asc().nulls_first(), QuantBacktestRun.id)
    )).all()
    created = (await session.execute(
        select(QuantDeploymentVersion.config_hash, QuantDeploymentVersion.created_at)
        .where(QuantDeploymentVersion.id.in_(ids))
    )).all()
    counted = set(latest) | ({current_hash} if current_hash else set())
    params = {m.id: m.params for m in family}
    points = grid_trial_points(
        (GridRecord(summary, written, params.get(vid)) for summary, written, vid in grids),
        first_seen((h, c) for h, c in created), template=version.template,
        counted_keys=(sensitivity.params_key(version.template, m.params) for m in family if m.config_hash in counted),
    )
    n = count_trials(latest, offline, holdouts, current_hash, points.count)
    finite = [float(v) for v in (*(v for h, v in latest.items() if h != current_hash), *points.sharpes.values())
              if v is not None and math.isfinite(float(v))]
    return protocol.FamilyTrials(
        n_trials=n, sharpes=tuple(finite), family_key=key,
        detail={"distinct_configs": len(counted), "offline_trials": sum(offline), "holdouts": holdouts,
                "grid_trials": points.count, "versions": len(ids)},
    )


# --- panels --------------------------------------------------------------------------------------


@dataclass
class Prepared:
    panel: Any
    configs: list[DeploymentConfig]
    last_idx: int  # the snapshot's last session in the panel's index
    visible_last: int  # the last session any non-holdout run may see
    holdout: bool


def _available_tickers(lake, wanted: Sequence[str]) -> list[str]:
    if not lake.has("tickers"):
        return []
    found = set(lake.scan("tickers").filter(pl.col("ticker").is_in(list(wanted))).select("ticker").collect()["ticker"]
                .to_list())
    return [t for t in wanted if t in found]


def _asset_classes(versions: Sequence[VersionInfo]) -> dict[str, str]:
    out: dict[str, str] = {}
    for v in versions:
        if isinstance(v.universe, Mapping) and isinstance(v.universe.get("asset_classes"), Mapping):
            out.update({str(k): str(c) for k, c in v.universe["asset_classes"].items()})
    return out


def open_lake(data_dir: Path, snapshot: SnapshotInfo):
    lake = lake_store.open_version(Path(data_dir), str(snapshot.id))
    if lake is None:
        raise jobs.JobRejected(R_PRUNED)
    return lake


def prepare(data_dir: Path, snapshot: SnapshotInfo, versions: Sequence[VersionInfo], *, holdout: bool = False,
            holdout_sessions: int = HOLDOUT_SESSIONS, cut: Optional[dt.date] = None,
            seen: Optional[dt.date] = None) -> Prepared:
    """The panel (to the visible cut-off, or the snapshot's end for a holdout) and one
    configuration per version (module docstring, item 3). Blocking: run it in a thread.

    R104: a non-holdout run ends at the earlier of `last − holdout_sessions` and `cut`, the
    family's pin; a holdout starts after `seen`, the last session any of the family's runs
    saw, and is refused when that leaves fewer than `holdout_sessions`."""
    lake = open_lake(data_dir, snapshot)
    cal = load_calendar(lake)
    last = cal.index_on_or_before(snapshot.session_date)
    if last is None or last - holdout_sessions < 1:
        raise jobs.JobRejected(R_SHORT)
    visible_last = last - holdout_sessions
    if holdout and seen is not None:
        seen_idx = cal.index_on_or_before(seen)
        if seen_idx is not None:
            if last - seen_idx < holdout_sessions:
                raise jobs.JobRejected(R_HOLDOUT_SEEN)
            visible_last = seen_idx
    elif not holdout and cut is not None:
        cut_idx = cal.index_on_or_before(cut)
        if cut_idx is None or cut_idx < 1:
            raise jobs.JobRejected(R_SHORT)
        visible_last = min(visible_last, cut_idx)
    end = cal.sessions[last] if holdout else cal.sessions[visible_last]
    tickers: list[str] = []
    for v in versions:
        tickers.extend(t for t in v.tickers if t not in tickers)
    tickers.extend(t for t in _available_tickers(lake, BENCHMARK_TICKERS) if t not in tickers)
    try:
        panel = build_panel(lake, start=cal.sessions[0], end=end, tickers=tickers,
                            rule_universe=any(v.rule_universe for v in versions), asset_classes=_asset_classes(versions),
                            snapshot_id=str(snapshot.id), calendar=cal, scratch=Scratch.for_data_dir(data_dir))
    except ValueError:
        raise jobs.JobRejected(R_UNIVERSE) from None
    try:
        if holdout:
            start = visible_last + 1
            if any(start < protocol.trading_start(panel, v.template, v.params) for v in versions):
                raise jobs.JobRejected(R_SHORT)
        else:
            start = max(protocol.trading_start(panel, v.template, v.params) for v in versions)
            if start >= panel.n_sessions - 2:
                raise jobs.JobRejected(R_SHORT)
    except jobs.JobRejected:
        raise
    except ValueError:
        raise jobs.JobRejected(R_SHORT) from None
    configs = []
    for v in versions:
        try:
            configs.append(DeploymentConfig(
                name=str(v.id), template=v.template, params=v.params,
                members=None if v.rule_universe else v.tickers, start=start, initial_nav=INITIAL_NAV,
                universe=v.universe,
            ))
        except ValueError:
            raise jobs.JobRejected(R_UNIVERSE) from None
    return Prepared(panel=panel, configs=configs, last_idx=last, visible_last=visible_last, holdout=holdout)


def combined_hash(versions: Sequence[VersionInfo]) -> str:
    """The stored hash of a combined run: sha256 of the sorted (version id, version hash) pairs."""
    pairs = sorted([str(v.id), v.config_hash] for v in versions)
    return hashlib.sha256(json.dumps(pairs, separators=(",", ":")).encode("utf-8")).hexdigest()


# --- computation (threads) -----------------------------------------------------------------------


def _day(value: Any) -> dt.date:
    return np.datetime64(value, "D").astype(dt.date)


def compute_backtest(data_dir: Path, snapshot: SnapshotInfo, versions: Sequence[VersionInfo], mode: str,
                     trials: protocol.FamilyTrials, thresholds: Any,
                     settings: protocol.ProtocolSettings, *, cut: Optional[dt.date] = None) -> dict[str, Any]:
    """Blocking: the run's stored values (`single`, `walk_forward`, `combined`), cut at the
    family's pin (R104)."""
    prepared = prepare(data_dir, snapshot, versions, cut=cut)
    panel = prepared.panel
    if mode == "combined":
        result = simulate_combined(panel, prepared.configs)
        cash = benchmarks.cash_returns(panel, result.start, result.end)
        n_trials = max(1, int(trials.n_trials))
        own = protocol.own_sharpe(result, cash)
        variance, source = trials.variance_with(own)
        diag = metrics.diagnostics(
            result, benchmark_returns=benchmarks.single(panel, benchmarks.SPY, result.start, result.end),
            sixty_forty_returns=benchmarks.sixty_forty(panel, result.start, result.end), cash_returns=cash,
            template=None, n_trials=n_trials, trial_sharpe_variance=variance,
            bootstrap_paths=settings.bootstrap_paths, bootstrap_seed=settings.seed, mean_block=settings.mean_block,
        )
        protocol.record_method(diag, source, trials.variance_count(own))
        diag["walkforward"] = walkforward.walk_forward(result, cash, warmup_sessions=settings.walkforward_warmup,
                                                       test_sessions=settings.walkforward_test)
        diag["combined"] = {
            "members": [str(v.id) for v in versions],
            "components": {name: protocol.point_metrics(part.returns, cash) for name, part in result.components.items()},
        }
        diag["trials"] = protocol.trials_section(trials, n_trials, variance, source)
        diag = metrics.jsonable(diag)
        hash_ = combined_hash(versions)
        return {"result": result, "diagnostics": diag, "metrics": protocol.summary_metrics(result, diag, hash_),
                "weekly_series": protocol.weekly_series(result), "gate_results": None}
    outcome = protocol.run_backtest(panel, prepared.configs[0], family_trials=trials, preregistration=thresholds,
                                    settings=settings, full=mode == "single", config_hash=versions[0].config_hash)
    return {"result": outcome.result, "diagnostics": outcome.diagnostics, "metrics": outcome.metrics,
            "weekly_series": outcome.weekly_series, "gate_results": outcome.gate_results}


def compute_holdout(data_dir: Path, snapshot: SnapshotInfo, version: VersionInfo, trials: protocol.FamilyTrials,
                    registration: prereg.Preregistration, settings: protocol.ProtocolSettings, *,
                    seen: Optional[dt.date] = None) -> dict[str, Any]:
    prepared = prepare(data_dir, snapshot, [version], holdout=True, seen=seen)
    outcome = protocol.run_backtest(prepared.panel, prepared.configs[0], family_trials=trials,
                                    preregistration=registration, settings=settings, full=False,
                                    config_hash=version.config_hash)
    d = outcome.diagnostics
    sharpe = metrics.get_path(d, "return_risk.sharpe")
    max_dd = metrics.get_path(d, "drawdown.max_dd")
    passed = bool(sharpe is not None and sharpe > 0 and max_dd is not None and max_dd <= registration.max_drawdown_limit)
    sessions = outcome.result.sessions
    return {
        "holdout_start": _day(sessions[0]), "holdout_end": _day(sessions[-1]), "passed": passed,
        "metrics": metrics.jsonable({
            "summary": outcome.metrics, "weekly_series": outcome.weekly_series,
            "significance": d.get("significance"), "drawdown": d.get("drawdown"), "benchmarks": d.get("benchmarks"),
            "walkforward": d.get("walkforward"), "pass_rule": "net excess Sharpe > 0 and max DD within the limit",
            "max_drawdown_limit": registration.max_drawdown_limit, "trials": d.get("trials"),
        }),
    }


# --- database writes ------------------------------------------------------------------------------


async def _fail_runs(session_factory, run_ids: Sequence[uuid.UUID], now: Callable[[], dt.datetime]) -> None:
    async with session_factory() as session:
        await session.execute(
            update(QuantBacktestRun).where(QuantBacktestRun.id.in_(list(run_ids)), QuantBacktestRun.status == "running")
            .values(status="failed", error=RUN_FAILED, finished_at=now())
            .execution_options(synchronize_session=False)
        )
        await session.commit()


async def run_backtest_job(payload: Mapping[str, Any], *, data_dir: Path, session_factory, code_version: str,
                           job_id: Optional[uuid.UUID] = None, settings: protocol.ProtocolSettings = protocol.JOB_SETTINGS,
                           now: Callable[[], dt.datetime] = utcnow) -> dict[str, Any]:
    """The `backtest` job (module docstring)."""
    request = parse_backtest(payload or {})
    async with session_factory() as session:
        versions = [await load_version(session, vid) for vid in request.version_ids]
        registrations = [check_preregistration(v) for v in versions]
        snapshot = await pin_snapshot(session, request.snapshot_id)
        primary = versions[0]
        if request.mode == "holdout":
            exists = await session.scalar(
                select(QuantHoldoutRun.id).where(QuantHoldoutRun.deployment_version_id == primary.id).limit(1))
            if exists is not None:
                raise jobs.JobRejected(R_HOLDOUT_DONE)
        current = combined_hash(versions) if request.mode == "combined" else primary.config_hash
        trials = await family_trials(session, primary, current_hash=current,
                                     holdout_in_hand=request.mode == "holdout")
        owners = versions if request.mode == "combined" else [primary]
        windows = [await family_window(session, v) for v in owners]
    await asyncio.to_thread(open_lake, data_dir, snapshot)  # refuse a pruned version before writing anything

    if request.mode == "holdout":
        return await _holdout(data_dir, snapshot, primary, trials, registrations[0], settings, session_factory,
                              code_version, seen=windows[0].seen)

    cut = earliest_pin(windows)
    run_ids = [uuid.uuid4() for _ in owners]
    async with session_factory() as session:
        for run_id, v in zip(run_ids, owners, strict=True):
            session.add(QuantBacktestRun(id=run_id, deployment_version_id=v.id, snapshot_id=snapshot.id, job_id=job_id,
                                         config_hash=current, status="running", code_version=code_version))
        await session.commit()
    try:
        out = await asyncio.to_thread(compute_backtest, data_dir, snapshot, versions, request.mode, trials,
                                      registrations[0], settings, cut=cut)
    except asyncio.CancelledError:
        await asyncio.shield(_fail_runs(session_factory, run_ids, now))
        raise
    except Exception:
        await _fail_runs(session_factory, run_ids, now)
        raise
    result = out["result"]
    values = {
        "status": "succeeded", "start_date": _day(result.sessions[0]), "end_date": _day(result.sessions[-1]),
        "metrics": out["metrics"], "weekly_series": out["weekly_series"], "diagnostics": out["diagnostics"],
        "gate_results": out["gate_results"], "finished_at": now(),
    }
    grid_job = None
    async with session_factory() as session:
        await session.execute(
            update(QuantBacktestRun).where(QuantBacktestRun.id.in_(run_ids)).values(**values)
            .execution_options(synchronize_session=False)
        )
        if request.mode == "single":
            grid_job = await jobs.enqueue(session, SENSITIVITY_KIND, {"backtest_run_id": str(run_ids[0])},
                                          dedupe_key=f"{SENSITIVITY_KIND}:{run_ids[0]}",
                                          deployment_id=primary.deployment_id)
        await session.commit()
    logger.info("quant_worker_backtest_finished mode=%s runs=%d trials=%d", request.mode, len(run_ids), trials.n_trials)
    return {
        "mode": request.mode, "backtest_run_ids": [str(r) for r in run_ids], "snapshot_id": str(snapshot.id),
        "config_hash": current, "n_trials": trials.n_trials,
        "sensitivity_job_id": str(grid_job.id) if grid_job is not None else None,
    }


async def _holdout(data_dir, snapshot, version, trials, registration, settings, session_factory,
                   code_version, *, seen: Optional[dt.date] = None) -> dict[str, Any]:
    out = await asyncio.to_thread(compute_holdout, data_dir, snapshot, version, trials, registration, settings,
                                  seen=seen)
    async with session_factory() as session:
        backtest_run_id = await session.scalar(
            select(QuantBacktestRun.id)
            .where(QuantBacktestRun.deployment_version_id == version.id, QuantBacktestRun.status == "succeeded",
                   QuantBacktestRun.config_hash == version.config_hash)
            .order_by(QuantBacktestRun.created_at.desc()).limit(1))
        holdout_id = uuid.uuid4()
        session.add(QuantHoldoutRun(
            id=holdout_id, deployment_version_id=version.id, backtest_run_id=backtest_run_id, snapshot_id=snapshot.id,
            holdout_start=out["holdout_start"], holdout_end=out["holdout_end"], metrics=out["metrics"],
            passed=out["passed"], code_version=code_version,
        ))
        await session.commit()
    logger.info("quant_worker_holdout_finished passed=%s trials=%d", out["passed"], trials.n_trials)
    return {"mode": "holdout", "holdout_run_id": str(holdout_id), "snapshot_id": str(snapshot.id),
            "passed": out["passed"], "n_trials": trials.n_trials, "holdout_start": out["holdout_start"].isoformat(),
            "holdout_end": out["holdout_end"].isoformat()}


# --- the sensitivity grid ------------------------------------------------------------------------


def grid_dir(data_dir: Path, run_id: uuid.UUID) -> Path:
    return Path(data_dir).joinpath(*GRID_DIR, str(run_id))


def save_point(directory: Path, key: str, returns: np.ndarray) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    tmp = directory / f".{key}.{os.getpid()}.tmp.npy"
    np.save(tmp, np.asarray(returns, dtype=np.float64), allow_pickle=False)
    os.replace(tmp, directory / f"{key}.npy")


def load_points(directory: Path, keys: Iterable[str], rows: int) -> dict[str, np.ndarray]:
    """Finished points on disk; a missing, unreadable or wrong-length file is left to recompute."""
    out: dict[str, np.ndarray] = {}
    for key in keys:
        path = directory / f"{key}.npy"
        if not path.exists():
            continue
        try:
            values = np.load(path, allow_pickle=False)
        except (OSError, ValueError):
            continue
        if values.shape == (rows,) and np.isfinite(values).all():
            out[key] = values
    return out


@dataclass
class GridState:
    prepared: Prepared
    grid: Any
    keys: list[str]
    rows: int
    cash: np.ndarray
    done: dict[str, np.ndarray] = field(default_factory=dict)


def prepare_grid(data_dir: Path, snapshot: SnapshotInfo, version: VersionInfo, run_id: uuid.UUID,
                 settings: protocol.ProtocolSettings, *, cut: Optional[dt.date] = None) -> GridState:
    """The run's own panel again: cut at the run's stored last session (R104)."""
    prepared = prepare(data_dir, snapshot, [version], cut=cut)
    config = prepared.configs[0]
    grid = protocol.grid_plan(config, settings)
    start, end = protocol.window(prepared.panel, config)
    keys = list(grid.configs())
    rows = end - start + 1
    state = GridState(prepared, grid, keys, rows, benchmarks.cash_returns(prepared.panel, start, end))
    state.done = load_points(grid_dir(data_dir, run_id), keys, rows)
    return state


def _run_and_save(state: GridState, key: str, directory: Path) -> None:
    returns = protocol.run_point(state.prepared.panel, state.prepared.configs[0], state.grid.configs()[key])
    save_point(directory, key, returns)
    state.done[key] = returns


async def _requeue(session_factory, job_id: uuid.UUID, progress: float) -> None:
    async with session_factory() as session:
        await session.execute(
            update(QuantJob).where(QuantJob.id == job_id, QuantJob.status == "running")
            .values(status="queued", claimed_by=None, claimed_at=None, started_at=None, progress=progress)
            .execution_options(synchronize_session=False)
        )
        await session.commit()


async def _default_preempt(session_factory) -> bool:
    """Yield to a queued heavy job that outranks the grid; a light one runs beside it (R118)."""
    from server.quant_worker.child import HEAVY_KINDS

    async with session_factory() as session:
        found = await jobs.preempt_requested(session, JOB_PRIORITIES[SENSITIVITY_KIND], kinds=sorted(HEAVY_KINDS))
        await session.rollback()
    return found


async def run_sensitivity_job(payload: Mapping[str, Any], *, data_dir: Path, session_factory,
                              job_id: Optional[uuid.UUID] = None,
                              settings: protocol.ProtocolSettings = protocol.JOB_SETTINGS,
                              preempt: Optional[Callable[[], Awaitable[bool]]] = None,
                              now: Callable[[], dt.datetime] = utcnow) -> dict[str, Any]:
    """The `sensitivity_grid` job (module docstring), resumable after pre-emption."""
    if not isinstance(payload, Mapping) or set(payload) != GRID_KEYS:
        raise jobs.JobRejected(R_PAYLOAD)
    run_id = _uuid(payload["backtest_run_id"])
    async with session_factory() as session:
        run = await session.get(QuantBacktestRun, run_id)
        if run is None:
            raise jobs.JobRejected(R_RUN_MISSING)
        if run.status != "succeeded" or run.diagnostics is None:
            raise jobs.JobRejected(R_RUN_NOT_READY)
        if run.verdict is not None:
            raise jobs.JobRejected(R_GRID_DONE)
        version = await load_version(session, run.deployment_version_id)
        snapshot_row = await session.get(QuantDataSnapshot, run.snapshot_id)
        diagnostics = dict(run.diagnostics)
        run_metrics = dict(run.metrics or {})
        run_end = run.end_date
    registration = check_preregistration(version)
    snapshot = SnapshotInfo(snapshot_row.id, snapshot_row.session_date)
    state = await asyncio.to_thread(prepare_grid, data_dir, snapshot, version, run_id, settings, cut=run_end)
    directory = grid_dir(data_dir, run_id)
    check = preempt if preempt is not None else (
        (lambda: _default_preempt(session_factory)) if job_id is not None else None)
    total = len(state.keys)
    for key in state.keys:
        if key in state.done:
            continue
        if check is not None and await check():
            fraction = len(state.done) / total if total else 0.0
            if job_id is not None:
                await _requeue(session_factory, job_id, fraction)
            async with session_factory() as session:
                await session.execute(
                    update(QuantBacktestRun).where(QuantBacktestRun.id == run_id)
                    .values(sensitivity={"status": "in_progress", "done": len(state.done), "total": total})
                    .execution_options(synchronize_session=False))
                await session.commit()
            logger.info("quant_worker_grid_yielded run=%s done=%d total=%d", run_id, len(state.done), total)
            return {YIELDED: True, "backtest_run_id": str(run_id), "done": len(state.done), "total": total}
        await asyncio.to_thread(_run_and_save, state, key, directory)
        if job_id is not None:
            async with session_factory() as session:
                await session.execute(
                    update(QuantJob).where(QuantJob.id == job_id).values(progress=len(state.done) / total)
                    .execution_options(synchronize_session=False))
                await session.commit()

    outcome = await asyncio.to_thread(
        protocol.finish_sensitivity, state.grid, state.done, cash=state.cash, diagnostics=diagnostics,
        thresholds=protocol.thresholds_from(registration), family=registry.spec(version.template).family,
        settings=settings)
    async with session_factory() as session:
        await session.execute(
            update(QuantBacktestRun).where(QuantBacktestRun.id == run_id)
            .values(diagnostics=outcome.diagnostics, sensitivity=outcome.grid, gate_results=outcome.gate_results,
                    verdict=outcome.verdict,
                    metrics={**run_metrics, **protocol.significance_metrics(outcome.diagnostics)})
            .execution_options(synchronize_session=False))
        await session.commit()
    await asyncio.to_thread(shutil.rmtree, directory, True)
    logger.info("quant_worker_grid_finished run=%s verdict=%s", run_id, outcome.verdict)
    return {"backtest_run_id": str(run_id), "verdict": outcome.verdict, "pbo": outcome.pbo.get("pbo"),
            "n_configs": total}

