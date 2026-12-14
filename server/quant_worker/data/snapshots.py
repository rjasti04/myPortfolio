"""Snapshot validation, checksum, diff and the `data_snapshots` row (R15, C3).

Every ingest - backfill, daily or T-bill - ends in exactly one row describing
the whole lake version it produced: the checksum of the stored data, row
counts per dataset, the issues found, the diff against the previous passed
snapshot, and `passed` or `failed`. A failed row blocks signals
(`server.quant_worker.jobs.signals_blocked`).

The `quant_worker` role may only SELECT and INSERT `data_snapshots`, so the
whole validation runs first and the row is inserted once, final. Held symbols
come from `virtual_positions` (SELECT only).

Blocking issues (C3 "vendor file late or missing", plus integrity):
duplicate keys, no price data, staleness (snapshot session before the expected
latest session; one after it - today's bars already in before
`VENDOR_READY_TIME` - is not stale), a dataset under 95% of its previous row count, more than 2% of held
symbols without a bar on the snapshot session, and any fetch or parse failure.
Warnings (recorded, not blocking): gaps for active symbols, unexplained
|daily return| > 50%, rows dropped because a ticker did not resolve.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass, field
from typing import Any

import polars as pl
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant.research import QuantDataSnapshot
from server.models.quant.trading import QuantVirtualPosition
from server.quant_worker.data.lake import LakeVersion
from server.quant_worker.data.sharadar import DATASETS, DIFF_IGNORED_COLUMNS, PRICE_DATASETS, PRICE_EVENT_ACTIONS

BLOCKING = "blocking"
WARNING = "warning"
MAX_ISSUES = 50
MAX_EXAMPLES = 5
ROW_DROP_FLOOR = 0.95
HELD_MISSING_MAX = 0.02
OUTLIER_ABS_RETURN = 0.50
PASSED = "passed"
FAILED = "failed"


def issue(code: str, severity: str, *, dataset: str | None = None, count: int = 1, examples: list | None = None, detail: str | None = None) -> dict:
    out: dict[str, Any] = {"code": code, "severity": severity, "count": int(count)}
    if dataset:
        out["dataset"] = dataset
    if examples:
        out["examples"] = [_jsonable(e) for e in examples[:MAX_EXAMPLES]]
    if detail:
        out["detail"] = detail[:300]
    return out


def _jsonable(value: Any) -> Any:
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    if isinstance(value, (dt.date, dt.datetime)):
        return value.isoformat()
    if isinstance(value, float):
        return round(value, 6)
    return value


def bounded(issues: list[dict]) -> list[dict]:
    """Blocking issues first; at most `MAX_ISSUES`, the overflow counted."""
    ordered = sorted(issues, key=lambda i: (i["severity"] != BLOCKING, i["code"], i.get("dataset", "")))
    if len(ordered) <= MAX_ISSUES:
        return ordered
    kept = ordered[: MAX_ISSUES - 1]
    kept.append(issue("issues_truncated", WARNING, count=len(ordered) - len(kept)))
    return kept


@dataclass
class SnapshotDraft:
    id: uuid.UUID
    kind: str
    session_date: dt.date
    checksum: str
    row_counts: dict[str, int]
    issues: list[dict]
    diff: dict
    previous_snapshot_id: uuid.UUID | None
    code_version: str | None
    status: str = field(init=False)

    def __post_init__(self) -> None:
        self.issues = bounded(self.issues)
        self.status = FAILED if any(i["severity"] == BLOCKING for i in self.issues) else PASSED


# --- validation -----------------------------------------------------------------

def snapshot_session(version: LakeVersion) -> dt.date | None:
    dates = version.price_dates()
    return dates[-1] if dates else None


def _key_sql(dataset: str) -> str:
    return ", ".join(f'"{c}"' for c in DATASETS[dataset].key)


def validate(
    version: LakeVersion,
    *,
    expected_session: dt.date,
    previous_counts: dict[str, int] | None,
    held_permatickers: set[int],
) -> tuple[dt.date | None, list[dict]]:
    """Every check on one stored version. Returns (snapshot session, issues)."""
    issues: list[dict] = []
    session = snapshot_session(version)
    counts = version.row_counts()
    con = version.duckdb_connection()
    try:
        for dataset in sorted(version.datasets):
            if not version.has(dataset) or counts.get(dataset, 0) == 0:
                continue
            key = _key_sql(dataset)
            rows = con.execute(
                f'SELECT {key}, count(*) AS n FROM "{dataset}" GROUP BY {key} HAVING count(*) > 1 ORDER BY {key}'
            ).fetchall()
            if rows:
                issues.append(issue("duplicate_keys", BLOCKING, dataset=dataset, count=len(rows), examples=[list(r[:-1]) for r in rows]))
        price_sets = [d for d in PRICE_DATASETS if version.has(d) and counts.get(d, 0)]
        if session is None or not price_sets:
            issues.append(issue("no_price_data", BLOCKING))
        else:
            issues.extend(_gaps(con, version, price_sets))
            issues.extend(_outliers(con, version, price_sets))
    finally:
        con.close()
    # One-sided: a late or missing file leaves the session behind and blocks;
    # bars published early (an ingest before `VENDOR_READY_TIME`) do not. The
    # cycle still requires its own exact session (`runner._expected_snapshot`).
    if session is not None and session < expected_session:
        issues.append(issue("stale", BLOCKING, detail=f"snapshot session {session.isoformat()}, expected {expected_session.isoformat()}"))
    for dataset, before in sorted((previous_counts or {}).items()):
        now = counts.get(dataset, 0)
        if before and now < ROW_DROP_FLOOR * before:
            issues.append(issue("row_count_drop", BLOCKING, dataset=dataset, count=before - now, detail=f"{now} rows, previous {before}"))
    if held_permatickers and session is not None:
        present: set[int] = set()
        for dataset in PRICE_DATASETS:
            if version.has(dataset):
                present.update(
                    version.scan(dataset).filter(pl.col("date") == session).select("permaticker").collect()["permaticker"].to_list()
                )
        missing = sorted(held_permatickers - present)
        if len(missing) > HELD_MISSING_MAX * len(held_permatickers):
            issues.append(issue("held_symbols_missing", BLOCKING, count=len(missing), examples=missing, detail=f"{len(missing)} of {len(held_permatickers)} held"))
    return session, issues


def _gaps(con, version: LakeVersion, price_sets: list[str]) -> list[dict]:
    """Sessions with no bar between an active security's first and last bar."""
    if not version.has("tickers"):
        return []
    calendar = " UNION ".join(f'SELECT DISTINCT date FROM "{d}"' for d in price_sets)
    found = []
    for dataset in price_sets:
        rows = con.execute(
            f"""
            WITH cal AS ({calendar}),
            active AS (SELECT DISTINCT permaticker FROM tickers WHERE NOT is_delisted),
            span AS (
                SELECT permaticker, min(date) AS first_bar, max(date) AS last_bar, count(DISTINCT date) AS bars
                FROM "{dataset}" WHERE permaticker IN (SELECT permaticker FROM active) GROUP BY permaticker
            )
            SELECT s.permaticker, count(c.date) - any_value(s.bars) AS missing
            FROM span s JOIN cal c ON c.date BETWEEN s.first_bar AND s.last_bar
            GROUP BY s.permaticker HAVING count(c.date) > any_value(s.bars)
            ORDER BY missing DESC, s.permaticker
            """
        ).fetchall()
        if rows:
            found.append(issue("gaps", WARNING, dataset=dataset, count=int(sum(r[1] for r in rows)), examples=[[r[0], r[1]] for r in rows]))
    return found


def _outliers(con, version: LakeVersion, price_sets: list[str]) -> list[dict]:
    """|adjusted daily return| > 50% with no split or spin-off in between."""
    found = []
    events = sorted(PRICE_EVENT_ACTIONS)
    for dataset in price_sets:
        explained = ""
        if version.has("actions"):
            explained = (
                "AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.permaticker = r.permaticker "
                "AND a.action IN (SELECT unnest(?)) AND a.date > r.prev_date AND a.date <= r.date)"
            )
        sql = f"""
            WITH r AS (
                SELECT permaticker, date,
                       lag(date) OVER w AS prev_date,
                       close_adj / lag(close_adj) OVER w - 1 AS ret
                FROM "{dataset}"
                WINDOW w AS (PARTITION BY permaticker ORDER BY date)
            )
            SELECT r.permaticker, r.date, r.ret FROM r
            WHERE r.ret IS NOT NULL AND abs(r.ret) > {OUTLIER_ABS_RETURN} {explained}
            ORDER BY abs(r.ret) DESC, r.permaticker, r.date
        """
        rows = con.execute(sql, [events] if explained else []).fetchall()
        if rows:
            found.append(issue("unexplained_moves", WARNING, dataset=dataset, count=len(rows), examples=[list(r) for r in rows]))
    return found


# --- diff ---------------------------------------------------------------------

def diff_versions(old: LakeVersion | None, new: LakeVersion, previous_snapshot_id: uuid.UUID | None) -> dict:
    """Per dataset: rows whose values changed under the same key (vendor
    corrections), rows added and rows removed. Only partitions whose checksum
    differs are opened."""
    if previous_snapshot_id is None:
        return {"previous_snapshot_id": None, "baseline": True}
    if old is None:
        return {"previous_snapshot_id": str(previous_snapshot_id), "unavailable": "previous version not in the lake"}
    datasets: dict[str, dict] = {}
    for dataset in sorted(set(old.datasets) | set(new.datasets)):
        old_parts = old.datasets.get(dataset, {})
        new_parts = new.datasets.get(dataset, {})
        names = sorted(n for n in set(old_parts) | set(new_parts) if old_parts.get(n, {}).get("sha256") != new_parts.get(n, {}).get("sha256"))
        if not names:
            continue
        key = list(DATASETS[dataset].key)
        changed = added = removed = 0
        examples: list = []
        for name in names:
            before = old.read_partition(dataset, name)
            after = new.read_partition(dataset, name)
            if before is None or before.height == 0:
                added += 0 if after is None else after.height
                continue
            if after is None or after.height == 0:
                removed += before.height
                continue
            added += after.join(before.select(key), on=key, how="anti").height
            removed += before.join(after.select(key), on=key, how="anti").height
            values = [c for c in before.columns if c in after.columns and c not in key and c not in DIFF_IGNORED_COLUMNS]
            if not values:
                continue
            both = before.select(key + values).join(after.select(key + values), on=key, how="inner", suffix="__new")
            differs = pl.any_horizontal([pl.col(c).ne_missing(pl.col(f"{c}__new")) for c in values])
            hits = both.filter(differs).select(key).sort(key)
            changed += hits.height
            if len(examples) < MAX_EXAMPLES:
                examples.extend([list(row) for row in hits.head(MAX_EXAMPLES - len(examples)).iter_rows()])
        datasets[dataset] = {"changed": changed, "added": added, "removed": removed}
        if examples:
            datasets[dataset]["examples"] = _jsonable(examples)
    return {"previous_snapshot_id": str(previous_snapshot_id), "previous_checksum": old.checksum(), "datasets": datasets}


def build_draft(
    *,
    snapshot_id: uuid.UUID,
    kind: str,
    version: LakeVersion,
    base: LakeVersion | None,
    previous: QuantDataSnapshot | None,
    expected_session: dt.date,
    held_permatickers: set[int],
    extra_issues: list[dict],
    code_version: str | None,
) -> SnapshotDraft:
    """Validate and diff one version (sync: run it in a thread)."""
    previous_counts = dict(previous.row_counts or {}) if previous is not None else None
    session, issues = validate(
        version,
        expected_session=expected_session,
        previous_counts=previous_counts,
        held_permatickers=held_permatickers,
    )
    tbill_only_session = None
    if session is None and version.has("tbill"):
        tbill_only_session = version.scan("tbill").select(pl.col("date").max()).collect().item()
    return SnapshotDraft(
        id=snapshot_id,
        kind=kind,
        session_date=session or tbill_only_session or expected_session,
        checksum=version.checksum(),
        row_counts=version.row_counts(),
        issues=list(extra_issues) + issues,
        diff=diff_versions(base, version, previous.id if previous is not None else None),
        previous_snapshot_id=previous.id if previous is not None else None,
        code_version=code_version,
    )


# --- database -------------------------------------------------------------------

async def latest_passed_snapshot(session: AsyncSession) -> QuantDataSnapshot | None:
    """The newest passed snapshot: the base every new version builds on."""
    result = await session.execute(
        select(QuantDataSnapshot)
        .where(QuantDataSnapshot.status == PASSED)
        .order_by(QuantDataSnapshot.created_at.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


async def held_permatickers(session: AsyncSession) -> set[int]:
    result = await session.execute(
        select(QuantVirtualPosition.permaticker).where(QuantVirtualPosition.quantity != 0).distinct()
    )
    return {int(p) for p in result.scalars()}


async def insert_snapshot(session: AsyncSession, draft: SnapshotDraft) -> None:
    """The one INSERT (the role has no UPDATE on this table)."""
    session.add(
        QuantDataSnapshot(
            id=draft.id,
            kind=draft.kind,
            session_date=draft.session_date,
            status=draft.status,
            checksum=draft.checksum,
            row_counts=draft.row_counts,
            issues=draft.issues,
            diff=draft.diff,
            previous_snapshot_id=draft.previous_snapshot_id,
            code_version=draft.code_version[:64] if draft.code_version else None,
            # Microsecond order: "the latest snapshot" must not tie on a
            # second-resolution server clock.
            created_at=dt.datetime.now(dt.timezone.utc),
        )
    )
    await session.flush()
