"""`python -m server.quant_worker ingest --backfill | --daily | --tbill <csv>` and
the `ingest` job (§5, R14, R15).

One ingest, whatever its kind:

1. read the newest passed snapshot (the base) and the held symbols - one
   session;
2. fetch (backfill: every dataset in full; daily: TICKERS and ACTIONS in full
   (`FULL_DAILY_DATASETS`), the rest `lastupdated ≥` the base's session so
   vendor corrections land) or parse the T-bill CSV;
3. in a thread: normalise, resolve tickers to permatickers, write a new lake
   version on top of the base (backfill replaces, daily merges by key except
   the full daily datasets, which it replaces; T-bill replaces its one
   dataset), validate it, checksum it, diff it against the
   base;
4. insert exactly one `data_snapshots` row - a second session;
5. only if it passed, point CURRENT at the new version and refresh
   `quant.instruments` from it (a refresh failure is logged and recorded as an
   `events` row, never a failed snapshot); prune old versions.

A fetch or parse failure still writes a row - `failed`, over an unchanged copy
of the base - because a missing vendor file must block signals (C3). A missing
API key is a configuration error: nothing is fetched and no row is written.
As a job, a failed snapshot then fails the job (`IngestFailed`), so the
scheduler's retries (`INGEST_ATTEMPTS`, `INGEST_RETRY_AFTER`) apply to it.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import logging
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import polars as pl

from server.quant_worker import incidents
from server.quant_worker.data import instruments, snapshots
from server.quant_worker.data.calendar import expected_latest_session
from server.quant_worker.data.cash import parse_tbill_csv
from server.quant_worker.data.fetch import FetchError, NasdaqDataLinkClient, Sleep
from server.quant_worker.data.lake import LakeVersion, LakeWriter, open_version, prune, set_current
from server.quant_worker.data.sharadar import (
    DATASETS,
    FULL_DAILY_DATASETS,
    LAST_UPDATED_FILTER,
    NORMALISERS,
    VENDOR_DATASETS,
    resolve_permaticker,
)
from server.quant_worker.data.snapshots import BLOCKING, WARNING, issue
from server.quant_worker.jobs import JobFailed, JobRejected

logger = logging.getLogger(__name__)

MODES = ("backfill", "daily", "tbill")
# What an `ingest` job may ask for: the T-bill load reads a local file and is CLI-only.
JOB_MODES = ("backfill", "daily")
EXIT_PASSED = 0
EXIT_FAILED = 1
EXIT_MISSING_KEY = 78  # EX_CONFIG: rerunning without the key repeats it
WORK_DIRNAME = "downloads"
# TICKERS first: every other dataset resolves its tickers through it.
FETCH_ORDER = ("tickers",) + tuple(d for d in VENDOR_DATASETS if d != "tickers")
DATE_COLUMN = {"sep": "date", "sfp": "date", "daily": "date", "actions": "date", "sf1": "datekey"}
# An issue's `detail` is served to the admin: an exception's type and one of
# these fixed sentences, never the exception's own text.
FETCH_FAILED_DETAIL = "the vendor export could not be fetched; the worker log has the dataset and status"
TBILL_UNREADABLE_DETAIL = "the T-bill CSV could not be read"


class MissingApiKey(RuntimeError):
    """Backfill and daily need NASDAQ_DATA_LINK_API_KEY."""


class IngestFailed(JobFailed):
    """An ingest job whose snapshot failed. Raised only after its `failed` row
    is written (that row blocks signals); failing the job is what lets the
    scheduler retry it. The text is built from the snapshot's id, session and
    fixed issue codes only, so it may be stored in `jobs.error`."""

    def __init__(self, result: "IngestResult"):
        self.result = result
        blocking = ", ".join(result.as_dict()["blocking"]) or "none"
        super().__init__(
            f"the {result.kind} snapshot {result.snapshot_id} for {result.session_date.isoformat()} "
            f"failed validation (blocking: {blocking})"
        )


@dataclass(frozen=True)
class IngestResult:
    snapshot_id: uuid.UUID
    kind: str
    status: str
    session_date: dt.date
    row_counts: dict[str, int]
    issues: list[dict]
    checksum: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "snapshot_id": str(self.snapshot_id),
            "kind": self.kind,
            "status": self.status,
            "session_date": self.session_date.isoformat(),
            "row_counts": self.row_counts,
            "issues": len(self.issues),
            "blocking": sorted({i["code"] for i in self.issues if i["severity"] == BLOCKING}),
        }


# --- CLI and job contracts ---------------------------------------------------------

def configure_parser(parser: argparse.ArgumentParser) -> None:
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--backfill", action="store_true", help="full export of every Sharadar dataset")
    group.add_argument("--daily", action="store_true", help="rows updated since the last passed snapshot")
    group.add_argument("--tbill", metavar="CSV", type=Path, help="FRED DTB3 CSV: the 3-month T-bill before BIL")


async def run_from_args(
    args: argparse.Namespace,
    *,
    data_dir: Path,
    api_key: str | None,
    session_factory,
    code_version: str,
    transport=None,
    expected_session: dt.date | None = None,
    sleep: Sleep = asyncio.sleep,
) -> int:
    mode = "backfill" if args.backfill else "daily" if args.daily else "tbill"
    try:
        result = await ingest(
            mode,
            data_dir=data_dir,
            api_key=api_key,
            session_factory=session_factory,
            code_version=code_version,
            tbill_path=args.tbill,
            transport=transport,
            expected_session=expected_session,
            sleep=sleep,
        )
    except MissingApiKey as exc:
        logger.error("quant_ingest_refused: %s", exc)
        return EXIT_MISSING_KEY
    logger.info("quant_ingest_done: %s", result.as_dict())
    return EXIT_PASSED if result.status == snapshots.PASSED else EXIT_FAILED


async def run_job(
    payload: dict,
    *,
    data_dir: Path,
    api_key: str | None,
    session_factory,
    code_version: str,
    transport=None,
    expected_session: dt.date | None = None,
    sleep: Sleep = asyncio.sleep,
) -> dict:
    """The `ingest` job. A failed snapshot writes its row (what blocks
    signals) and then raises `IngestFailed`, so the job is `failed` and the
    scheduler may retry it. A missing key or a bad payload raises too.

    Never the T-bill load: a job payload is a row in `quant.jobs`, and a file
    path taken from one would make the worker read whatever the path names.
    `ingest --tbill CSV` is run by the operator, inside the unit's sandbox."""
    payload = payload or {}
    mode = payload.get("mode", "daily")
    if mode not in JOB_MODES:
        raise JobRejected(f"an ingest job's mode must be one of {JOB_MODES}; the T-bill load is CLI-only")
    result = await ingest(
        mode,
        data_dir=data_dir,
        api_key=api_key,
        session_factory=session_factory,
        code_version=code_version,
        transport=transport,
        expected_session=expected_session,
        sleep=sleep,
    )
    if result.status != snapshots.PASSED:
        raise IngestFailed(result)
    return result.as_dict()


# --- the ingest -----------------------------------------------------------------

async def ingest(
    mode: str,
    *,
    data_dir: Path,
    session_factory,
    code_version: str | None,
    api_key: str | None = None,
    tbill_path: Path | None = None,
    transport=None,
    expected_session: dt.date | None = None,
    sleep: Sleep = asyncio.sleep,
) -> IngestResult:
    if mode not in MODES:
        raise ValueError(f"ingest mode must be one of {MODES}")
    if mode != "tbill" and not api_key:
        raise MissingApiKey("NASDAQ_DATA_LINK_API_KEY is not set")
    data_dir = Path(data_dir)
    expected = expected_session or expected_latest_session()

    async with session_factory() as session:
        previous = await snapshots.latest_passed_snapshot(session)
        held = await snapshots.held_permatickers(session)
    base = await asyncio.to_thread(open_version, data_dir, str(previous.id)) if previous is not None else None

    snapshot_id = uuid.uuid4()
    work_dir = data_dir / WORK_DIRNAME / snapshot_id.hex
    extra: list[dict] = []
    csvs: dict[str, Path] = {}
    tbill: pl.DataFrame | None = None
    try:
        if mode == "daily" and base is None:
            extra.append(issue("no_base_version", BLOCKING, detail="no passed snapshot in the lake: run --backfill first"))
        elif mode in ("backfill", "daily"):
            since = previous.session_date if (mode == "daily" and previous is not None) else None
            try:
                csvs = await _fetch_all(api_key, work_dir, since, transport=transport, sleep=sleep)
            except FetchError as exc:
                # The row is read by the API; the message (no URL, no key by
                # construction) goes to the worker's log only.
                logger.error("quant_ingest_fetch_failed: %s", exc)
                extra.append(issue("fetch_failed", BLOCKING, detail=f"{type(exc).__name__}: {FETCH_FAILED_DETAIL}"))
        else:
            try:
                tbill = await asyncio.to_thread(parse_tbill_csv, Path(tbill_path))
            except (OSError, ValueError, pl.exceptions.PolarsError) as exc:
                # Never the exception's text: it can carry the path or a line of the file.
                logger.error("quant_ingest_tbill_unreadable: %s", type(exc).__name__)
                extra.append(issue("tbill_unreadable", BLOCKING, detail=f"{type(exc).__name__}: {TBILL_UNREADABLE_DETAIL}"))

        try:
            version, build_issues = await asyncio.to_thread(
                _build_version, data_dir, base, str(snapshot_id), mode, csvs, tbill
            )
        except (OSError, ValueError, pl.exceptions.PolarsError) as exc:
            # A malformed vendor file: record it over an unchanged copy of the base.
            build_issues = [issue("build_failed", BLOCKING, detail=type(exc).__name__)]
            version, _ = await asyncio.to_thread(_build_version, data_dir, base, str(snapshot_id), mode, {}, None)
        extra.extend(build_issues)
        draft = await asyncio.to_thread(
            snapshots.build_draft,
            snapshot_id=snapshot_id,
            kind=mode,
            version=version,
            base=base,
            previous=previous,
            expected_session=expected,
            held_permatickers=held,
            extra_issues=extra,
            code_version=code_version,
        )
        async with session_factory() as session:
            await snapshots.insert_snapshot(session, draft)
            await session.commit()
        result = IngestResult(
            snapshot_id=draft.id,
            kind=mode,
            status=draft.status,
            session_date=draft.session_date,
            row_counts=draft.row_counts,
            issues=draft.issues,
            checksum=draft.checksum,
        )
        if draft.status == snapshots.PASSED:
            await asyncio.to_thread(set_current, data_dir, str(snapshot_id))
            await _refresh_instruments(session_factory, version, snapshot_id, code_version)
        else:
            # R129: for the job and the CLI alike, raised as soon as the failed row stands, so
            # nothing after it (a prune that fails) can skip it. Best effort: the row stands either way.
            await incidents.snapshot_failed(session_factory, result)
        await asyncio.to_thread(prune, data_dir, protect=frozenset({str(snapshot_id)}))
    finally:
        await asyncio.to_thread(shutil.rmtree, work_dir, True)
    return result


async def _refresh_instruments(session_factory, version: LakeVersion, snapshot_id: uuid.UUID, code_version: str | None) -> None:
    """R80: the API's instrument reference follows each passed snapshot. A
    failure here leaves the snapshot, CURRENT and the result as they are."""
    try:
        count = await instruments.refresh_instruments(session_factory, version, snapshot_id)
    except Exception as exc:
        # The type only: an exception's text can carry a path.
        logger.error("quant_instruments_refresh_failed: %s", type(exc).__name__)
        try:
            await instruments.record_refresh_failure(session_factory, snapshot_id, exc, code_version=code_version)
        except Exception as record_exc:
            logger.error("quant_instruments_refresh_failure_unrecorded: %s", type(record_exc).__name__)
        return
    logger.info("quant_instruments_refreshed: %d", count)


async def _fetch_all(api_key: str, work_dir: Path, since: dt.date | None, *, transport, sleep: Sleep) -> dict[str, Path]:
    """One export per dataset, sequentially (the vendor rate-limits)."""
    await asyncio.to_thread(work_dir.mkdir, parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    async with NasdaqDataLinkClient(api_key, transport=transport, sleep=sleep) as client:
        for dataset in FETCH_ORDER:
            full = since is None or dataset in FULL_DAILY_DATASETS
            filters = None if full else {LAST_UPDATED_FILTER: since.isoformat()}
            paths[dataset] = await client.export(dataset, work_dir, filters)
    return paths


def _read_vendor_csv(path: Path) -> pl.DataFrame:
    # Every column as text: types come from the adapter, never from inference
    # (a small daily file would otherwise infer differently from the backfill).
    return pl.read_csv(path, infer_schema=False)


def _build_version(
    data_dir: Path,
    base: LakeVersion | None,
    version: str,
    mode: str,
    csvs: dict[str, Path],
    tbill: pl.DataFrame | None,
) -> tuple[LakeVersion, list[dict]]:
    """Write the new version (sync). With nothing fetched it is a copy of the base."""
    writer = LakeWriter(data_dir, base, version)
    issues: list[dict] = []
    if tbill is not None:
        writer.replace("tbill", tbill)
    if csvs:
        tickers = NORMALISERS["tickers"](_read_vendor_csv(csvs["tickers"]))
        bad = tickers.filter(pl.col("permaticker").is_null() | pl.col("ticker").is_null()).height
        tickers = tickers.filter(pl.col("permaticker").is_not_null() & pl.col("ticker").is_not_null())
        if bad:
            issues.append(issue("unparseable_rows", WARNING, dataset="tickers", count=bad))
        writer.replace("tickers", tickers)
        for dataset in FETCH_ORDER[1:]:
            frame = NORMALISERS[dataset](_read_vendor_csv(csvs[dataset]))
            required = ["ticker", DATE_COLUMN[dataset]] + [c for c in DATASETS[dataset].key if c != "permaticker"]
            valid = pl.all_horizontal([pl.col(c).is_not_null() for c in dict.fromkeys(required)])
            bad = frame.filter(~valid).height
            frame = frame.filter(valid)
            frame, unresolved = resolve_permaticker(frame, tickers, dataset, DATE_COLUMN[dataset])
            if bad:
                issues.append(issue("unparseable_rows", WARNING, dataset=dataset, count=bad))
            if unresolved:
                issues.append(issue("unresolved_ticker_rows", WARNING, dataset=dataset, count=unresolved))
            if mode == "backfill" or dataset in FULL_DAILY_DATASETS:
                writer.replace(dataset, frame)
            else:
                writer.upsert(dataset, frame)
    return writer.commit(), issues
