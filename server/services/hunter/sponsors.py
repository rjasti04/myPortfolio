"""H-1B / LCA sponsor data (R116-R118).

Three parts:

- the parser: pure functions over an iterable of CSV rows that map a header
  through `HEADER_ALIASES` and aggregate per `(name_key, fiscal_year, source)`;
- the operator CLI, `python -m server.services.hunter.sponsors import --source
  uscis_hub|dol_lca --fiscal-year YYYY --file PATH [--dry-run]`, which streams
  the file and replaces that source and year in one transaction (R116). It runs
  only under the `__main__` guard, so importing this module has no side effect;
- the lookup, the status and the search filter (R117, R118).

The two tables are global (no `user_id`, like `boards`): they hold public
government figures, and the only user data read here is the caller's own
application in `lookup`, which is scoped by `user_id`.
"""

import argparse
import asyncio
import csv
import hashlib
import json
import os
import re
import statistics
import sys
import uuid
from collections import Counter
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Callable, Iterable, Optional, Sequence

from sqlalchemy import delete, func, insert, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterPosting, HunterSponsorEmployer, HunterSponsorImport
from server.models.hunter.sponsor import SPONSOR_SOURCES
from server.models.user import User
from server.schemas.hunter_sponsors import (
    SPONSOR_DISCLAIMER,
    SponsorEmployerOut,
    SponsorImportOut,
    SponsorLookupOut,
    SponsorStatusOut,
    SponsorYearOut,
)
from server.services.hunter import links
from server.services.hunter.common import not_found

UNKNOWN_LAYOUT = "unknown_layout"
# Employers per INSERT statement during an import.
INSERT_BATCH = 1000
# R117: the lookup and the filter read each source's newest three fiscal years.
YEARS_PER_SOURCE = 3
MAX_EMPLOYERS = 5
TOP_TITLES = 5

# --- the parser (R116) ----------------------------------------------------------------
#
# These aliases were written from the published layouts' documentation (the
# USCIS H-1B Employer Data Hub's older and newer CSV exports, and the DOL OFLC
# LCA disclosure file's record layout), not from a downloaded file. Re-check
# them against a real download before relying on an import; an unmatched header
# is refused as `unknown_layout`, so drift fails loudly rather than loading
# zeros. Headers are compared after `_header_key`: case-insensitive, whitespace
# collapsed, and a plural "(s)" dropped.
HEADER_ALIASES: dict[str, tuple[str, ...]] = {
    # USCIS Employer Data Hub, both layouts.
    "fiscal_year": ("fiscal year",),
    "employer": ("employer", "employer (petitioner) name", "employer name", "petitioner name"),
    "tax_id": ("tax id",),
    "naics": ("naics", "industry (naics) code"),
    "state": ("state", "petitioner state"),
    "city": ("city", "petitioner city"),
    "zip": ("zip", "petitioner zip code"),
    # The older layout.
    "initial_approvals": ("initial approval", "initial approvals"),
    "initial_denials": ("initial denial", "initial denials"),
    "continuing_approvals": ("continuing approval", "continuing approvals"),
    "continuing_denials": ("continuing denial", "continuing denials"),
    # The newer layout: new employment counts as initial, the rest as continuing.
    "new_employment_approvals": ("new employment approval", "new employment approvals"),
    "new_employment_denials": ("new employment denial", "new employment denials"),
    "continuation_approvals": ("continuation approval", "continuation approvals"),
    "continuation_denials": ("continuation denial", "continuation denials"),
    "same_employer_approvals": ("change with same employer approval", "change with same employer approvals"),
    "same_employer_denials": ("change with same employer denial", "change with same employer denials"),
    "concurrent_approvals": ("new concurrent approval", "new concurrent approvals"),
    "concurrent_denials": ("new concurrent denial", "new concurrent denials"),
    "change_employer_approvals": ("change of employer approval", "change of employer approvals"),
    "change_employer_denials": ("change of employer denial", "change of employer denials"),
    "amended_approvals": ("amended approval", "amended approvals"),
    "amended_denials": ("amended denial", "amended denials"),
    # DOL OFLC LCA disclosure file.
    "case_status": ("case_status",),
    "employer_name": ("employer_name",),
    "job_title": ("job_title",),
    "soc_title": ("soc_title",),
    "wage_from": ("wage_rate_of_pay_from",),
    "wage_unit": ("wage_unit_of_pay",),
    "worksite_state": ("worksite_state",),
    "visa_class": ("visa_class",),
}

# The columns a layout must carry to be recognised.
HUB_OLD_REQUIRED = ("employer", "initial_approvals", "initial_denials", "continuing_approvals", "continuing_denials")
HUB_NEW_REQUIRED = (
    "employer", "new_employment_approvals", "new_employment_denials", "continuation_approvals", "continuation_denials",
)
HUB_NEW_CONTINUING = ("continuation", "same_employer", "concurrent", "change_employer", "amended")
LCA_REQUIRED = ("case_status", "employer_name", "visa_class")

# Annualising an LCA's offered wage (R116). Any other unit is left out of the median.
WAGE_UNITS = {"year": 1, "hour": 2080, "week": 52, "biweekly": 26, "month": 12}
# An annualised wage outside this range is a data-entry error, not a wage.
WAGE_RANGE = (1_000, 10_000_000)
LCA_STATUSES = {
    "certified": "lca_certified",
    "certified-withdrawn": "lca_certified",
    "denied": "lca_denied",
    "withdrawn": "lca_withdrawn",
}


class UnknownLayout(ValueError):
    """The header matches none of the layouts for the given source."""


@dataclass
class EmployerTotals:
    display_name: str
    states: Counter = field(default_factory=Counter)
    initial_approvals: int = 0
    initial_denials: int = 0
    continuing_approvals: int = 0
    continuing_denials: int = 0
    lca_certified: int = 0
    lca_denied: int = 0
    lca_withdrawn: int = 0
    wages: list = field(default_factory=list)
    # casefolded title -> [display, count]
    titles: dict = field(default_factory=dict)


@dataclass
class Parsed:
    source: str
    fiscal_year: int
    layout: str
    rows_read: int = 0
    rows_loaded: int = 0
    skipped: Counter = field(default_factory=Counter)
    employers: dict = field(default_factory=dict)


def _header_key(value: str) -> str:
    text = (value or "").replace("﻿", "").replace("(s)", "").replace("(S)", "")
    return re.sub(r"\s+", " ", text).strip().lower()


_ALIAS_TO_FIELD = {alias: name for name, aliases in HEADER_ALIASES.items() for alias in aliases}


def map_header(source: str, header: Sequence[str]) -> tuple[str, dict[str, int]]:
    """`(layout, field -> column index)` for a header row, or `UnknownLayout`."""
    columns: dict[str, int] = {}
    for index, value in enumerate(header):
        name = _ALIAS_TO_FIELD.get(_header_key(value))
        if name is not None and name not in columns:
            columns[name] = index
    if source == "uscis_hub":
        if all(name in columns for name in HUB_OLD_REQUIRED):
            return "hub_old", columns
        if all(name in columns for name in HUB_NEW_REQUIRED):
            return "hub_new", columns
    elif source == "dol_lca" and all(name in columns for name in LCA_REQUIRED):
        return "lca", columns
    raise UnknownLayout(UNKNOWN_LAYOUT)


def parse_count(value: Optional[str]) -> int:
    """`"1,234"` -> 1234; blank, a dash or anything unreadable -> 0; never negative."""
    text = (value or "").replace(",", "").strip()
    try:
        return max(int(float(text)), 0) if text else 0
    except ValueError:
        return 0


def parse_money(value: Optional[str]) -> Optional[float]:
    text = re.sub(r"[$,\s]", "", value or "")
    try:
        return float(text) if text else None
    except ValueError:
        return None


def annualise(amount: Optional[float], unit: Optional[str]) -> Optional[float]:
    """An offered wage per year, or None for an unknown unit or an implausible figure."""
    factor = WAGE_UNITS.get(re.sub(r"[^a-z]", "", (unit or "").lower()))
    if amount is None or factor is None:
        return None
    annual = amount * factor
    return annual if WAGE_RANGE[0] <= annual <= WAGE_RANGE[1] else None


def _cell(row: Sequence[str], columns: dict[str, int], name: str) -> str:
    index = columns.get(name)
    if index is None or index >= len(row):
        return ""
    return (row[index] or "").strip()


def _clean_name(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()[:300]


def _totals(parsed: Parsed, name: str) -> Optional[EmployerTotals]:
    display = _clean_name(name)
    key = links.company_key(display)
    if key is None:
        return None
    totals = parsed.employers.get(key)
    if totals is None:
        totals = parsed.employers[key] = EmployerTotals(display_name=display)
    return totals


def _hub_row(parsed: Parsed, row: Sequence[str], columns: dict[str, int]) -> Optional[str]:
    """Adds one hub row; returns the reason it was skipped, or None."""
    year = _cell(row, columns, "fiscal_year")
    if year and parse_count(year) and parse_count(year) != parsed.fiscal_year:
        return "other_year"
    totals = _totals(parsed, _cell(row, columns, "employer"))
    if totals is None:
        return "no_name"

    def count(name: str) -> int:
        return parse_count(_cell(row, columns, name))

    if parsed.layout == "hub_old":
        totals.initial_approvals += count("initial_approvals")
        totals.initial_denials += count("initial_denials")
        totals.continuing_approvals += count("continuing_approvals")
        totals.continuing_denials += count("continuing_denials")
    else:
        totals.initial_approvals += count("new_employment_approvals")
        totals.initial_denials += count("new_employment_denials")
        totals.continuing_approvals += sum(count(f"{kind}_approvals") for kind in HUB_NEW_CONTINUING)
        totals.continuing_denials += sum(count(f"{kind}_denials") for kind in HUB_NEW_CONTINUING)
    state = _cell(row, columns, "state").upper()
    if len(state) == 2 and state.isalpha():
        totals.states[state] += 1
    return None


def _lca_row(parsed: Parsed, row: Sequence[str], columns: dict[str, int]) -> Optional[str]:
    if re.sub(r"\s+", "", _cell(row, columns, "visa_class")).upper() != "H-1B":
        return "not_h1b"
    status = LCA_STATUSES.get(re.sub(r"\s*-\s*", "-", _cell(row, columns, "case_status").lower()))
    if status is None:
        return "unknown_status"
    totals = _totals(parsed, _cell(row, columns, "employer_name"))
    if totals is None:
        return "no_name"
    setattr(totals, status, getattr(totals, status) + 1)
    wage = annualise(parse_money(_cell(row, columns, "wage_from")), _cell(row, columns, "wage_unit"))
    if wage is not None:
        totals.wages.append(wage)
    title = re.sub(r"\s+", " ", _cell(row, columns, "job_title") or _cell(row, columns, "soc_title"))[:200]
    if title:
        seen = totals.titles.setdefault(title.casefold(), [title, 0])
        seen[1] += 1
    state = _cell(row, columns, "worksite_state").upper()
    if len(state) == 2 and state.isalpha():
        totals.states[state] += 1
    return None


def parse_rows(source: str, fiscal_year: int, rows: Iterable[Sequence[str]]) -> Parsed:
    """Aggregates CSV rows (the first non-blank one is the header) per
    employer key. `UnknownLayout` when the header fits no layout."""
    iterator = iter(rows)
    header = next((row for row in iterator if any((cell or "").strip() for cell in row)), None)
    if header is None:
        raise UnknownLayout(UNKNOWN_LAYOUT)
    layout, columns = map_header(source, header)
    parsed = Parsed(source=source, fiscal_year=fiscal_year, layout=layout)
    add = _lca_row if layout == "lca" else _hub_row
    for row in iterator:
        if not any((cell or "").strip() for cell in row):
            continue
        parsed.rows_read += 1
        reason = add(parsed, row, columns)
        if reason is None:
            parsed.rows_loaded += 1
        else:
            parsed.skipped[reason] += 1
    return parsed


def employer_values(parsed: Parsed, name_key: str, totals: EmployerTotals) -> dict:
    """One `sponsor_employers` row's values (less `import_id`)."""
    wage = statistics.median(totals.wages) if totals.wages else None
    titles = sorted(totals.titles.values(), key=lambda pair: (-pair[1], pair[0].casefold()))[:TOP_TITLES]
    return {
        "source": parsed.source,
        "fiscal_year": parsed.fiscal_year,
        "name_key": name_key,
        "display_name": totals.display_name,
        "state": totals.states.most_common(1)[0][0] if totals.states else None,
        "initial_approvals": totals.initial_approvals,
        "initial_denials": totals.initial_denials,
        "continuing_approvals": totals.continuing_approvals,
        "continuing_denials": totals.continuing_denials,
        "lca_certified": totals.lca_certified,
        "lca_denied": totals.lca_denied,
        "lca_withdrawn": totals.lca_withdrawn,
        "wage_median": Decimal(str(round(wage, 2))) if wage is not None else None,
        "top_titles": [{"title": title, "count": count} for title, count in titles] if titles else None,
    }


# --- the import (R116) ----------------------------------------------------------------


def parse_file(path: str, source: str, fiscal_year: int) -> Parsed:
    """Streams a CSV (UTF-8, with or without a BOM) through `parse_rows`."""
    with open(path, encoding="utf-8-sig", newline="") as handle:
        return parse_rows(source, fiscal_year, csv.reader(handle))


def file_sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _summary(parsed: Parsed, sha256: str, dry_run: bool) -> dict:
    return {
        "source": parsed.source,
        "fiscal_year": parsed.fiscal_year,
        "layout": parsed.layout,
        "rows_read": parsed.rows_read,
        "rows_loaded": parsed.rows_loaded,
        "employers": len(parsed.employers),
        "skipped": dict(sorted(parsed.skipped.items())),
        "sha256": sha256,
        "dry_run": dry_run,
    }


async def import_file(
    session_factory: Optional[Callable], *, source: str, fiscal_year: int, path: str, dry_run: bool = False
) -> dict:
    """Parses `path` and, unless `dry_run`, replaces that source and fiscal
    year in one transaction. Returns the counts; `UnknownLayout` writes nothing.

    The parse and the hash are blocking file reads, so they run in a thread.
    """
    if source not in SPONSOR_SOURCES:
        raise ValueError(f"unknown source {source!r}")
    parsed = await asyncio.to_thread(parse_file, path, source, fiscal_year)
    sha256 = await asyncio.to_thread(file_sha256, path)
    summary = _summary(parsed, sha256, dry_run)
    if dry_run:
        return summary
    async with session_factory() as db:
        try:
            # Employers first: SQLite enforces the CASCADE only with its
            # foreign-key pragma on, and PostgreSQL does not mind.
            await db.execute(
                delete(HunterSponsorEmployer).where(
                    HunterSponsorEmployer.source == source, HunterSponsorEmployer.fiscal_year == fiscal_year
                )
            )
            await db.execute(
                delete(HunterSponsorImport).where(
                    HunterSponsorImport.source == source, HunterSponsorImport.fiscal_year == fiscal_year
                )
            )
            record = HunterSponsorImport(
                id=uuid.uuid4(),
                source=source,
                fiscal_year=fiscal_year,
                filename=os.path.basename(path)[:255],
                sha256=sha256,
                rows_read=parsed.rows_read,
                rows_loaded=parsed.rows_loaded,
                employers=len(parsed.employers),
            )
            db.add(record)
            await db.flush()
            batch: list[dict] = []
            for name_key, totals in parsed.employers.items():
                batch.append({"id": uuid.uuid4(), "import_id": record.id, **employer_values(parsed, name_key, totals)})
                if len(batch) >= INSERT_BATCH:
                    await db.execute(insert(HunterSponsorEmployer), batch)
                    batch = []
            if batch:
                await db.execute(insert(HunterSponsorEmployer), batch)
            await db.commit()
        except Exception:
            await db.rollback()
            raise
    return summary


# --- lookup, status and the search filter (R117, R118) --------------------------------


def _import_out(record: HunterSponsorImport) -> SponsorImportOut:
    return SponsorImportOut(
        source=record.source, fiscal_year=record.fiscal_year, imported_at=record.imported_at,
        employers=record.employers,
    )


async def _imports(db: AsyncSession) -> list[HunterSponsorImport]:
    return list(
        (
            await db.execute(
                select(HunterSponsorImport).order_by(HunterSponsorImport.source, HunterSponsorImport.fiscal_year.desc())
            )
        ).scalars()
    )


def _window(imports: list[HunterSponsorImport]) -> list[HunterSponsorImport]:
    """Each source's newest `YEARS_PER_SOURCE` fiscal years (`imports` is
    ordered by source, then year descending)."""
    kept: list[HunterSponsorImport] = []
    per_source: Counter = Counter()
    for record in imports:
        if per_source[record.source] < YEARS_PER_SOURCE:
            kept.append(record)
            per_source[record.source] += 1
    return kept


def _likely(key: str):
    """A `name_key` that extends the key by whole tokens, or that the key
    extends: `acme` ~ `acme-payments`, and `acme-payments` ~ `acme`."""
    parts = key.split("-")
    shorter = ["-".join(parts[:n]) for n in range(1, len(parts))]
    # The key holds only [a-z0-9-], so it carries no LIKE wildcard. The prefix
    # LIKE can use `ix_hunter_sponsor_employers_name_key` only under the "C"
    # collation; under a locale collation a plain btree cannot serve it and
    # PostgreSQL scans the loaded years' rows instead (weekly audit
    # 20261109-PF3). The fix, if EXPLAIN on the production collation shows that
    # scan, is a `varchar_pattern_ops` index - a migration for a later week.
    clauses = [HunterSponsorEmployer.name_key.like(f"{key}-%")]
    if shorter:
        clauses.append(HunterSponsorEmployer.name_key.in_(shorter))
    return or_(*clauses)


_APPROVALS = func.sum(HunterSponsorEmployer.initial_approvals + HunterSponsorEmployer.continuing_approvals)
_LCAS = func.sum(HunterSponsorEmployer.lca_certified)


async def _matching_keys(db: AsyncSession, key: str, import_ids: list, limit: int) -> tuple[str, list[str]]:
    """`(match, name_keys)`: the exact key when it is loaded, else up to
    `limit` likely keys ordered by approvals, then LCAs."""
    for match, condition in (("exact", HunterSponsorEmployer.name_key == key), ("likely", _likely(key))):
        keys = list(
            (
                await db.execute(
                    select(HunterSponsorEmployer.name_key)
                    .where(condition, HunterSponsorEmployer.import_id.in_(import_ids))
                    .group_by(HunterSponsorEmployer.name_key)
                    .order_by(_APPROVALS.desc(), _LCAS.desc(), HunterSponsorEmployer.name_key)
                    .limit(limit)
                )
            ).scalars()
        )
        if keys:
            return match, keys
    return "none", []


def _employer_out(name_key: str, match: str, rows: list[HunterSponsorEmployer]) -> SponsorEmployerOut:
    # Newest year first; the hub before the LCA file within a year.
    rows = sorted(rows, key=lambda row: (-row.fiscal_year, row.source != "uscis_hub"))
    newest_lca = next((row for row in rows if row.source == "dol_lca"), None)

    def total(column: str) -> int:
        return sum(getattr(row, column) or 0 for row in rows)

    return SponsorEmployerOut(
        name_key=name_key,
        display_name=rows[0].display_name,
        state=next((row.state for row in rows if row.state), None),
        match=match,
        approvals=total("initial_approvals") + total("continuing_approvals"),
        denials=total("initial_denials") + total("continuing_denials"),
        initial_approvals=total("initial_approvals"),
        initial_denials=total("initial_denials"),
        continuing_approvals=total("continuing_approvals"),
        continuing_denials=total("continuing_denials"),
        lca_certified=total("lca_certified"),
        lca_denied=total("lca_denied"),
        lca_withdrawn=total("lca_withdrawn"),
        wage_median=float(newest_lca.wage_median) if newest_lca and newest_lca.wage_median is not None else None,
        top_titles=[str(item.get("title")) for item in (newest_lca.top_titles or []) if isinstance(item, dict)]
        if newest_lca else [],
        years=[
            SponsorYearOut(
                source=row.source, fiscal_year=row.fiscal_year,
                initial_approvals=row.initial_approvals, initial_denials=row.initial_denials,
                continuing_approvals=row.continuing_approvals, continuing_denials=row.continuing_denials,
                lca_certified=row.lca_certified, lca_denied=row.lca_denied, lca_withdrawn=row.lca_withdrawn,
                wage_median=float(row.wage_median) if row.wage_median is not None else None,
            )
            for row in rows
        ],
    )


async def status(db: AsyncSession) -> SponsorStatusOut:
    imports = await _imports(db)
    return SponsorStatusOut(data_loaded=bool(imports), imports=[_import_out(record) for record in imports])


async def lookup(
    db: AsyncSession, user: User, *, company: Optional[str] = None, application_id: Optional[uuid.UUID] = None
) -> SponsorLookupOut:
    """R117. Exactly one of `company` and `application_id` (the route checks);
    an application that is not the caller's is 404."""
    if application_id is not None:
        row = (
            await db.execute(
                select(HunterApplication.company_key, HunterPosting.company, HunterPosting.company_key)
                .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
                .where(HunterApplication.id == application_id, HunterApplication.user_id == user.id)
            )
        ).first()
        if row is None:
            raise not_found()
        company, key = row[1], row[0] or row[2] or links.company_key(row[1])
    else:
        key = links.company_key(company)
    window = _window(await _imports(db))
    out = SponsorLookupOut(
        data_loaded=bool(window), imports=[_import_out(record) for record in window], company=company,
        company_key=key, match="none", employers=[], disclaimer=SPONSOR_DISCLAIMER,
    )
    if not window or key is None:
        return out
    import_ids = [record.id for record in window]
    out.match, keys = await _matching_keys(db, key, import_ids, MAX_EMPLOYERS)
    if not keys:
        return out
    rows = (
        await db.execute(
            select(HunterSponsorEmployer).where(
                HunterSponsorEmployer.name_key.in_(keys), HunterSponsorEmployer.import_id.in_(import_ids)
            )
        )
    ).scalars()
    by_key: dict[str, list[HunterSponsorEmployer]] = {}
    for employer in rows:
        by_key.setdefault(employer.name_key, []).append(employer)
    out.employers = [_employer_out(name_key, out.match, by_key[name_key]) for name_key in keys if name_key in by_key]
    return out


async def filter_reason(db: AsyncSession, company_key: Optional[str]) -> Optional[str]:
    """The block reason for a discovered posting whose company has no sponsor
    record, or None to keep it (R118).

    None while no sponsor data is loaded, and for an `exact` or `likely`
    match; `sponsor_unknown` otherwise, a posting with no company included.
    """
    window = _window(await _imports(db))
    if not window:
        return None
    if company_key is None:
        return "sponsor_unknown"
    match, _ = await _matching_keys(db, company_key, [record.id for record in window], 1)
    return None if match in ("exact", "likely") else "sponsor_unknown"


# --- the CLI (R116) -------------------------------------------------------------------


def _arguments(argv: Optional[Sequence[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m server.services.hunter.sponsors",
        description="Load a USCIS H-1B Employer Data Hub or DOL LCA disclosure CSV into Hunter's sponsor tables.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    load = commands.add_parser("import", help="replace one source and fiscal year with a CSV file")
    load.add_argument("--source", required=True, choices=SPONSOR_SOURCES)
    load.add_argument("--fiscal-year", required=True, type=int, dest="fiscal_year")
    load.add_argument("--file", required=True, dest="path")
    load.add_argument("--dry-run", action="store_true", dest="dry_run", help="parse and print the counts only")
    arguments = parser.parse_args(argv)
    if not 2000 <= arguments.fiscal_year <= 2100:
        parser.error("--fiscal-year must be between 2000 and 2100")
    return arguments


def main(argv: Optional[Sequence[str]] = None, session_factory: Optional[Callable] = None) -> int:
    """Exit 0 with one JSON line of counts; 2 with `unknown_layout` (nothing
    written) or a usage error; 1 when the file cannot be read."""
    arguments = _arguments(argv)
    if session_factory is None and not arguments.dry_run:
        # The API's own session factory and environment; imported here so that
        # importing this module opens nothing.
        from server.db.database import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    try:
        summary = asyncio.run(
            import_file(
                session_factory, source=arguments.source, fiscal_year=arguments.fiscal_year,
                path=arguments.path, dry_run=arguments.dry_run,
            )
        )
    except UnknownLayout:
        print(UNKNOWN_LAYOUT, file=sys.stderr)
        return 2
    except (OSError, UnicodeDecodeError, csv.Error) as exc:
        print(f"unreadable_file: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
