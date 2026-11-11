"""The applications export: CSV and XLSX (R83, spec Revision 3).

One fixed column list, so what leaves the server is decided here and nowhere
else: no answers, credentials, vault or portal data, resume contents or mail.
Every text cell goes through the vault's `csv_safe`, in both formats, so a
title scraped as `=HYPERLINK(...)` is text in any spreadsheet.

The XLSX writer is in-repo on `zipfile` and `xml.sax.saxutils` (a spec design
decision: `openpyxl` would be one more hash-pinned dependency for a text-only
sheet). It writes the smallest valid workbook: one sheet named `Applications`,
inline strings, numbers typed `n`, a bold header row.

At most `MAX_ROWS` rows; a cut is reported to the route, which says so in
`X-Hunter-Truncated`. `HUNTER_EXPORTS_PER_HOUR` is counted in `audit_events`,
the idiom the vault's reveal limit uses.
"""

import asyncio
import csv
import io
import re
import zipfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from xml.sax.saxutils import escape, quoteattr

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import HUNTER_EXPORTS_PER_HOUR
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterApplication, HunterPosting
from server.models.user import User
from server.services.hunter.common import as_utc, too_many, utcnow, write_audit
from server.services.hunter.vault import csv_safe

EXPORT_EVENT = "hunter.export.applications"
MAX_ROWS = 5000
NOTES_MAX_CHARS = 2000

# (header, kind) in export order. `kind` is how a cell is written: text, a
# number, or a UTC timestamp.
COLUMNS = (
    ("Company", "text"),
    ("Title", "text"),
    ("Status", "text"),
    ("Target", "text"),
    ("Source", "text"),
    ("Apply mode", "text"),
    ("Rewrite level", "number"),
    ("Fit score", "number"),
    ("Ghost score", "number"),
    ("Submitted at", "date"),
    ("Responded at", "date"),
    ("Interviewing at", "date"),
    ("Offer at", "date"),
    ("Rejected at", "date"),
    ("Withdrawn at", "date"),
    ("Applied via", "text"),
    ("Job URL", "text"),
    ("Notes", "text"),
)
HEADERS = tuple(header for header, _ in COLUMNS)
COLUMN_WIDTHS = (24, 36, 18, 12, 10, 16, 8, 8, 8, 21, 21, 21, 21, 21, 21, 10, 48, 48)

CSV_MEDIA_TYPE = "text/csv; charset=utf-8"
XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

# XML 1.0 forbids these, and a cell carrying one would make the sheet unreadable.
_XML_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]")


@dataclass
class ExportFile:
    content: bytes
    media_type: str
    filename: str
    rows: int
    truncated: bool


def _date(value: Optional[datetime]) -> str:
    value = as_utc(value)
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if value else ""


def _text(value: Any, limit: Optional[int] = None) -> str:
    text = _XML_ILLEGAL.sub("", "" if value is None else str(value))
    return csv_safe(text[:limit] if limit else text)


def _row(application: HunterApplication, posting: HunterPosting) -> list[Any]:
    """One row, in `COLUMNS` order: str for text and dates, int or None for
    numbers."""
    return [
        _text(posting.company),
        _text(posting.title),
        _text(application.status),
        _text(application.target),
        _text(posting.source),
        _text(application.apply_mode_at_decision),
        application.rewrite_level,
        application.fit_score,
        posting.ghost_score,
        _date(application.submitted_at),
        _date(application.responded_at),
        _date(application.interviewing_at),
        _date(application.offer_at),
        _date(application.rejected_at),
        _date(application.withdrawn_at),
        _text(application.submitted_via),
        _text(application.apply_url or posting.canonical_url),
        _text(application.notes, NOTES_MAX_CHARS),
    ]


def to_csv(rows: list[list[Any]]) -> bytes:
    """UTF-8 with a BOM, so Excel reads the accents right."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(HEADERS)
    for row in rows:
        writer.writerow(["" if cell is None else cell for cell in row])
    return ("﻿" + buffer.getvalue()).encode("utf-8")


# --- XLSX -----------------------------------------------------------------------------

_MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
_XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

CONTENT_TYPES = (
    _XML_HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/xl/workbook.xml" '
    'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    '<Override PartName="/xl/worksheets/sheet1.xml" '
    'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
    '<Override PartName="/xl/styles.xml" '
    'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    "</Types>"
)
ROOT_RELS = (
    _XML_HEAD
    + f'<Relationships xmlns="{_PKG_REL_NS}">'
    f'<Relationship Id="rId1" Type="{_REL_NS}/officeDocument" Target="xl/workbook.xml"/>'
    "</Relationships>"
)
WORKBOOK = (
    _XML_HEAD
    + f'<workbook xmlns="{_MAIN_NS}" xmlns:r="{_REL_NS}">'
    '<sheets><sheet name="Applications" sheetId="1" r:id="rId1"/></sheets>'
    "</workbook>"
)
WORKBOOK_RELS = (
    _XML_HEAD
    + f'<Relationships xmlns="{_PKG_REL_NS}">'
    f'<Relationship Id="rId1" Type="{_REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>'
    f'<Relationship Id="rId2" Type="{_REL_NS}/styles" Target="styles.xml"/>'
    "</Relationships>"
)
# Style 0 is the default; style 1 is the bold header. A fill list must hold
# the two reserved fills (none, gray125) for Excel to open the file.
STYLES = (
    _XML_HEAD
    + f'<styleSheet xmlns="{_MAIN_NS}">'
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>'
    '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    '<fills count="2"><fill><patternFill patternType="none"/></fill>'
    '<fill><patternFill patternType="gray125"/></fill></fills>'
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
    "</styleSheet>"
)


def column_letter(index: int) -> str:
    """0 -> A, 25 -> Z, 26 -> AA."""
    letters = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def _cell(ref: str, value: Any, style: Optional[int] = None) -> str:
    styled = f' s="{style}"' if style is not None else ""
    if value is None or value == "":
        return ""
    if isinstance(value, int) and not isinstance(value, bool):
        return f'<c r="{ref}"{styled} t="n"><v>{value}</v></c>'
    return f'<c r="{ref}"{styled} t="inlineStr"><is><t xml:space="preserve">{escape(str(value))}</t></is></c>'


def _sheet(rows: list[list[Any]]) -> str:
    parts = [_XML_HEAD, f'<worksheet xmlns="{_MAIN_NS}">', "<cols>"]
    for index, width in enumerate(COLUMN_WIDTHS, start=1):
        parts.append(f'<col min="{index}" max="{index}" width={quoteattr(str(width))} customWidth="1"/>')
    parts.append("</cols><sheetData>")
    for number, row in enumerate([list(HEADERS), *rows], start=1):
        style = 1 if number == 1 else None
        cells = "".join(_cell(f"{column_letter(i)}{number}", value, style) for i, value in enumerate(row))
        parts.append(f'<row r="{number}">{cells}</row>')
    parts.append("</sheetData></worksheet>")
    return "".join(parts)


def to_xlsx(rows: list[list[Any]]) -> bytes:
    buffer = io.BytesIO()
    parts = (
        ("[Content_Types].xml", CONTENT_TYPES),
        ("_rels/.rels", ROOT_RELS),
        ("xl/workbook.xml", WORKBOOK),
        ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS),
        ("xl/styles.xml", STYLES),
        ("xl/worksheets/sheet1.xml", _sheet(rows)),
    )
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, text in parts:
            # A fixed timestamp: the same rows always give the same bytes.
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, text.encode("utf-8"))
    return buffer.getvalue()


# --- the export -------------------------------------------------------------------------


async def _exports_in_last_hour(db: AsyncSession, user: User) -> int:
    since = utcnow() - timedelta(hours=1)
    return (
        await db.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.subject_user_id == user.id,
                AuditEvent.event_type == EXPORT_EVENT,
                AuditEvent.created_at >= since,
            )
        )
    ).scalar_one()


async def export_applications(
    db: AsyncSession,
    user: User,
    fmt: str,
    *,
    status_filter: Optional[str] = None,
    since: Optional[datetime] = None,
    request: Optional[Request] = None,
) -> ExportFile:
    """The user's applications, oldest first, as `fmt` ('csv' or 'xlsx').
    `status_filter` keeps one status; `since` keeps applications created at or
    after it. 429 `export_limit` past `HUNTER_EXPORTS_PER_HOUR`."""
    if await _exports_in_last_hour(db, user) >= HUNTER_EXPORTS_PER_HOUR:
        raise too_many("export_limit")
    query = (
        select(HunterApplication, HunterPosting)
        .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
        .where(HunterApplication.user_id == user.id, HunterPosting.user_id == user.id)
    )
    if status_filter:
        query = query.where(HunterApplication.status == status_filter)
    if since is not None:
        query = query.where(HunterApplication.created_at >= as_utc(since))
    found = (
        await db.execute(query.order_by(HunterApplication.created_at, HunterApplication.id).limit(MAX_ROWS + 1))
    ).all()
    truncated = len(found) > MAX_ROWS
    rows = [_row(application, posting) for application, posting in found[:MAX_ROWS]]
    # Building and compressing up to MAX_ROWS rows is CPU work: off the loop.
    if fmt == "xlsx":
        content, media_type = await asyncio.to_thread(to_xlsx, rows), XLSX_MEDIA_TYPE
    else:
        fmt, content, media_type = "csv", await asyncio.to_thread(to_csv, rows), CSV_MEDIA_TYPE
    write_audit(
        db, user.id, EXPORT_EVENT, request,
        {"format": fmt, "rows": len(rows), "truncated": truncated},
    )
    await db.commit()
    return ExportFile(
        content=content,
        media_type=media_type,
        filename=f"hunter-applications-{utcnow():%Y%m%d}.{fmt}",
        rows=len(rows),
        truncated=truncated,
    )
