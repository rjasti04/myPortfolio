"""The Parquet lake under `QUANT_DATA_DIR`: versioned, content-addressed, atomic.

Layout (all under `<data_dir>/lake/`):

    parts/<dataset>/<partition>-<sha256[:20]>.parquet   one dataset-year (or "all")
    manifests/<version>.json                            what a version is made of
    CURRENT                                             the newest passed version
    tmp/                                                in-flight writes

A version is a manifest naming one file per (dataset, partition) with that
partition's canonical checksum and row count; its id is the id of the
`data_snapshots` row that validated it. Files are named by their content, so a
version that changes one year of one dataset shares every other file with its
base, and the snapshot diff (R15) only has to open the partitions whose
checksums differ. Every write is temp file + `os.replace`. `prune` keeps the
newest few manifests and CURRENT, then drops every file no kept manifest names.

Reads are Polars lazy scans of a version's files; validation SQL runs in DuckDB
straight over the same files (`duckdb_connection`). Nothing here is async: the
callers run it through `asyncio.to_thread`.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import duckdb
import polars as pl

from server.quant_worker.data.sharadar import DATASETS, PRICE_DATASETS

LAKE_DIRNAME = "lake"
# Manifests kept by `prune` besides CURRENT: enough for a diff against the
# previous snapshot and a few pinned backtests. Ours; size to the host's disk.
KEEP_VERSIONS = 5
WHOLE_DATASET = "all"
_NULL_TOKEN = "\\N"


class MissingDataset(LookupError):
    """The version holds no file for this dataset (never loaded)."""


def canonical_checksum(frame: pl.DataFrame) -> str:
    """sha256 of a frame's content, independent of row and column order.

    Columns are taken by name and rows sorted on every column, then written as
    CSV with an explicit null token: the same data always hashes the same,
    whatever order the vendor or a merge produced it in.
    """
    columns = sorted(frame.columns)
    canonical = frame.select(columns)
    if canonical.height:
        canonical = canonical.sort(columns, nulls_last=True)
    payload = canonical.write_csv(null_value=_NULL_TOKEN, date_format="%Y-%m-%d").encode()
    return hashlib.sha256(payload).hexdigest()


def combine_checksums(partitions: dict[str, str]) -> str:
    """One checksum for many partitions, order-independent."""
    lines = "".join(f"{name}:{sha}\n" for name, sha in sorted(partitions.items()))
    return hashlib.sha256(lines.encode()).hexdigest()


def _root(data_dir: Path) -> Path:
    return Path(data_dir) / LAKE_DIRNAME


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _partition_name(frame_dates: pl.Series | None) -> str:
    return WHOLE_DATASET if frame_dates is None else str(frame_dates)


def partitions_of(dataset: str, frame: pl.DataFrame) -> dict[str, pl.DataFrame]:
    """Split a dataset frame into its storage partitions (by year, or whole)."""
    column = DATASETS[dataset].partition_by
    if column is None:
        return {WHOLE_DATASET: frame}
    if frame.height == 0:
        return {}
    keyed = frame.with_columns(pl.col(column).dt.year().alias("_part"))
    parts = keyed.partition_by("_part", as_dict=True, include_key=False)
    return {str(key[0]): part for key, part in parts.items()}


@dataclass
class LakeVersion:
    """A read-only view of one manifest."""

    data_dir: Path
    version: str | None
    datasets: dict[str, dict[str, dict]] = field(default_factory=dict)
    base: str | None = None

    @property
    def root(self) -> Path:
        return _root(self.data_dir)

    # --- metadata ---
    def has(self, dataset: str) -> bool:
        return bool(self.datasets.get(dataset))

    def files(self, dataset: str) -> list[Path]:
        parts = self.datasets.get(dataset, {})
        return [self.root / parts[name]["file"] for name in sorted(parts)]

    def partition_checksums(self) -> dict[str, str]:
        return {
            f"{dataset}/{name}": entry["sha256"]
            for dataset, parts in self.datasets.items()
            for name, entry in parts.items()
        }

    def checksum(self) -> str:
        return combine_checksums(self.partition_checksums())

    def row_counts(self) -> dict[str, int]:
        return {
            dataset: int(sum(entry["rows"] for entry in parts.values()))
            for dataset, parts in sorted(self.datasets.items())
        }

    # --- data ---
    def scan(self, dataset: str) -> pl.LazyFrame:
        files = self.files(dataset)
        if not files:
            raise MissingDataset(dataset)
        return pl.scan_parquet([str(f) for f in files])

    def read(self, dataset: str) -> pl.DataFrame:
        return self.scan(dataset).collect()

    def read_or_none(self, dataset: str) -> pl.DataFrame | None:
        return self.read(dataset) if self.has(dataset) else None

    def read_partition(self, dataset: str, name: str) -> pl.DataFrame | None:
        entry = self.datasets.get(dataset, {}).get(name)
        return None if entry is None else pl.read_parquet(self.root / entry["file"])

    def price_dates(self) -> list[dt.date]:
        dates: set[dt.date] = set()
        for dataset in PRICE_DATASETS:
            if self.has(dataset):
                dates.update(self.scan(dataset).select(pl.col("date").unique()).collect()["date"].to_list())
        return sorted(d for d in dates if d is not None)

    def duckdb_connection(self) -> duckdb.DuckDBPyConnection:
        """An in-memory DuckDB with one view per stored dataset of this version."""
        con = duckdb.connect(database=":memory:")
        for dataset in self.datasets:
            files = self.files(dataset)
            if not files:
                continue
            listed = ", ".join("'" + str(f).replace("'", "''") + "'" for f in files)
            con.execute(f'CREATE VIEW "{dataset}" AS SELECT * FROM read_parquet([{listed}], union_by_name = true)')
        return con


def empty_version(data_dir: Path) -> LakeVersion:
    return LakeVersion(data_dir=Path(data_dir), version=None)


def open_version(data_dir: Path, version: str | None = None) -> LakeVersion | None:
    """The named version, or CURRENT when `version` is None; None if absent."""
    root = _root(data_dir)
    if version is None:
        pointer = root / "CURRENT"
        if not pointer.exists():
            return None
        version = pointer.read_text(encoding="utf-8").strip()
    path = root / "manifests" / f"{version}.json"
    if not path.exists():
        return None
    manifest = json.loads(path.read_text(encoding="utf-8"))
    return LakeVersion(
        data_dir=Path(data_dir),
        version=manifest["version"],
        datasets=manifest["datasets"],
        base=manifest.get("base"),
    )


def set_current(data_dir: Path, version: str) -> None:
    _atomic_write_text(_root(data_dir) / "CURRENT", version + "\n")


class LakeWriter:
    """Builds a new version on top of `base`; nothing is visible until `commit`."""

    def __init__(self, data_dir: Path, base: LakeVersion | None, version: str):
        self.data_dir = Path(data_dir)
        self.base = base or empty_version(self.data_dir)
        self.version = version
        self.datasets: dict[str, dict[str, dict]] = {k: dict(v) for k, v in self.base.datasets.items()}
        self._root = _root(self.data_dir)

    def _write_partition(self, dataset: str, name: str, frame: pl.DataFrame) -> dict:
        key = list(DATASETS[dataset].key)
        frame = frame.sort(key, nulls_last=True) if frame.height else frame
        sha = canonical_checksum(frame)
        relative = Path("parts") / dataset / f"{name}-{sha[:20]}.parquet"
        target = self._root / relative
        if not target.exists():
            tmp_dir = self._root / "tmp"
            tmp_dir.mkdir(parents=True, exist_ok=True)
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = tmp_dir / f"{uuid.uuid4().hex}.parquet"
            frame.write_parquet(tmp)
            os.replace(tmp, target)
        return {"file": relative.as_posix(), "sha256": sha, "rows": frame.height}

    def replace(self, dataset: str, frame: pl.DataFrame) -> None:
        """The dataset becomes exactly `frame`."""
        parts = partitions_of(dataset, frame)
        if not parts:  # keep the schema of an empty dataset
            parts = {WHOLE_DATASET if DATASETS[dataset].partition_by is None else "empty": frame}
        self.datasets[dataset] = {name: self._write_partition(dataset, name, part) for name, part in parts.items()}

    def upsert(self, dataset: str, frame: pl.DataFrame) -> None:
        """Rows of `frame` replace stored rows with the same key; others are kept.

        Only the partitions `frame` touches are read and rewritten.
        """
        key = list(DATASETS[dataset].key)
        current = dict(self.datasets.get(dataset, {}))
        for name, incoming in partitions_of(dataset, frame).items():
            stored = None
            if name in current:
                stored = pl.read_parquet(self._root / current[name]["file"])
            elif "empty" in current:
                stored = None
            if stored is not None and stored.height:
                kept = stored.join(incoming.select(key).unique(), on=key, how="anti")
                merged = pl.concat([kept, incoming], how="diagonal_relaxed")
            else:
                merged = incoming
            current[name] = self._write_partition(dataset, name, merged)
        if len(current) > 1:
            current.pop("empty", None)
        self.datasets[dataset] = current

    def commit(self) -> LakeVersion:
        manifest = {
            "version": self.version,
            "base": self.base.version,
            "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
            "datasets": self.datasets,
        }
        _atomic_write_text(self._root / "manifests" / f"{self.version}.json", json.dumps(manifest, sort_keys=True, indent=1))
        return LakeVersion(data_dir=self.data_dir, version=self.version, datasets=self.datasets, base=self.base.version)


def prune(data_dir: Path, *, keep: int = KEEP_VERSIONS, protect: frozenset[str] = frozenset()) -> int:
    """Drop all but the newest `keep` manifests (CURRENT and `protect` always
    stay), then every part file no kept manifest names. Returns files removed."""
    root = _root(data_dir)
    manifests_dir = root / "manifests"
    if not manifests_dir.exists():
        return 0
    current = open_version(data_dir)
    keep_ids = set(protect) | ({current.version} if current else set())
    manifests = []
    for path in manifests_dir.glob("*.json"):
        data = json.loads(path.read_text(encoding="utf-8"))
        manifests.append((data.get("created_at", ""), path.stem, path, data))
    manifests.sort(reverse=True)
    keep_ids.update(stem for _, stem, _, _ in manifests[:keep])
    referenced: set[str] = set()
    removed = 0
    for _, stem, path, data in manifests:
        if stem in keep_ids:
            for parts in data["datasets"].values():
                referenced.update(entry["file"] for entry in parts.values())
        else:
            path.unlink(missing_ok=True)
            removed += 1
    parts_dir = root / "parts"
    if parts_dir.exists():
        for path in parts_dir.rglob("*.parquet"):
            if path.relative_to(root).as_posix() not in referenced:
                path.unlink(missing_ok=True)
                removed += 1
    tmp_dir = root / "tmp"
    if tmp_dir.exists():
        for path in tmp_dir.iterdir():
            path.unlink(missing_ok=True)
    return removed
