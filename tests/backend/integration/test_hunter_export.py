"""R83: the applications export - CSV and XLSX, formula-safe, capped, rate
limited, audited, and limited to the fixed column list."""

import csv
import io
import re
import zipfile
from datetime import timedelta
from xml.etree import ElementTree

import pytest
from sqlalchemy import select

from server.models.audit_event import AuditEvent
from server.services.hunter import export
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import db_session, make_account, make_application

URL = "/api/hunter/applications/export"
MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
FORMULA_TITLES = ["=1+1", "+SUM(A1)", "-2+3", "@cmd", "\tTabbed"]


def csv_rows(content: bytes) -> list[list[str]]:
    assert content.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(content.decode("utf-8-sig"), newline="")))


def xlsx_rows(content: bytes) -> list[list[str]]:
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        sheet = ElementTree.fromstring(archive.read("xl/worksheets/sheet1.xml"))
    rows = []
    for row in sheet.iter(f"{MAIN}row"):
        values = [""] * len(export.HEADERS)
        for cell in row.iter(f"{MAIN}c"):
            column = re.match(r"[A-Z]+", cell.get("r")).group(0)
            index = sum((ord(char) - 64) * 26 ** power for power, char in enumerate(reversed(column))) - 1
            if cell.get("t") == "inlineStr":
                values[index] = "".join(node.text or "" for node in cell.iter(f"{MAIN}t"))
            else:
                assert cell.get("t") == "n"
                values[index] = cell.find(f"{MAIN}v").text
        rows.append(values)
    return rows


async def _seed(user_id, titles=("Backend Engineer",), **values):
    ids = []
    for title in titles:
        ids.append(await make_application(user_id, title=title, fit_score=82, rewrite_level=1, **values))
    return ids


@pytest.mark.asyncio
async def test_the_csv_parses_and_neutralises_formulas(async_client):
    account = await make_account(async_client, "export-csv")
    await _seed(account.user_id, titles=FORMULA_TITLES, notes="=HYPERLINK(\"http://evil\")")
    response = await async_client.get(URL, params={"format": "csv"}, headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["cache-control"] == "no-store"
    assert re.fullmatch(
        r'attachment; filename="hunter-applications-\d{8}\.csv"', response.headers["content-disposition"]
    )
    assert "x-hunter-truncated" not in response.headers
    rows = csv_rows(response.content)
    assert rows[0] == list(export.HEADERS)
    titles = sorted(row[1] for row in rows[1:])
    assert titles == sorted("'" + title for title in FORMULA_TITLES)
    assert all(row[17] == "'=HYPERLINK(\"http://evil\")" for row in rows[1:])
    assert all(row[7] == "82" and row[6] == "1" for row in rows[1:])


@pytest.mark.asyncio
async def test_the_xlsx_rows_equal_the_csv_rows(async_client):
    account = await make_account(async_client, "export-xlsx")
    submitted = utcnow().replace(microsecond=0)
    await _seed(account.user_id, titles=["=1+1", "Ünïcode & <tags>"], status="submitted", submitted_at=submitted)
    await _seed(account.user_id, titles=["Still queued"])
    as_csv = await async_client.get(URL, params={"format": "csv"}, headers=account.headers)
    as_xlsx = await async_client.get(URL, params={"format": "xlsx"}, headers=account.headers)
    assert as_xlsx.status_code == 200, as_xlsx.text
    assert as_xlsx.headers["content-type"] == export.XLSX_MEDIA_TYPE
    assert as_xlsx.headers["content-disposition"].endswith('.xlsx"')
    assert as_xlsx.headers["cache-control"] == "no-store"
    expected = csv_rows(as_csv.content)
    assert xlsx_rows(as_xlsx.content) == expected
    assert submitted.strftime("%Y-%m-%dT%H:%M:%SZ") in [row[9] for row in expected]

    with zipfile.ZipFile(io.BytesIO(as_xlsx.content)) as archive:
        names = set(archive.namelist())
        assert names == {
            "[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels",
            "xl/styles.xml", "xl/worksheets/sheet1.xml",
        }
        parsed = {name: ElementTree.fromstring(archive.read(name)) for name in names}
    types = parsed["[Content_Types].xml"]
    overrides = {node.get("PartName"): node.get("ContentType") for node in types if node.tag.endswith("Override")}
    assert set(overrides) == {"/xl/workbook.xml", "/xl/worksheets/sheet1.xml", "/xl/styles.xml"}
    assert all(value.startswith("application/vnd.openxmlformats-officedocument.spreadsheetml.") for value in overrides.values())
    sheets = list(parsed["xl/workbook.xml"].iter(f"{MAIN}sheet"))
    assert [sheet.get("name") for sheet in sheets] == ["Applications"]
    first_row = next(parsed["xl/worksheets/sheet1.xml"].iter(f"{MAIN}row"))
    assert {cell.get("s") for cell in first_row} == {"1"}
    fonts = list(parsed["xl/styles.xml"].iter(f"{MAIN}font"))
    assert fonts[1].find(f"{MAIN}b") is not None
    numeric = [cell for cell in parsed["xl/worksheets/sheet1.xml"].iter(f"{MAIN}c") if cell.get("t") == "n"]
    assert {cell.get("r")[0] for cell in numeric} == {"G", "H"}


@pytest.mark.asyncio
async def test_no_excluded_column_and_no_other_users_rows(async_client):
    owner = await make_account(async_client, "export-owner")
    other = await make_account(async_client, "export-other")
    await _seed(owner.user_id, titles=["Owner role"])
    await _seed(other.user_id, titles=["Other role"], company="Rival Corp")
    rows = csv_rows((await async_client.get(URL, headers=owner.headers)).content)
    assert [row[1] for row in rows[1:]] == ["Owner role"]
    assert "Rival Corp" not in {row[0] for row in rows}
    header = " ".join(rows[0]).lower()
    for excluded in ("answer", "password", "credential", "vault", "portal", "resume", "document", "mail", "secret"):
        assert excluded not in header


@pytest.mark.asyncio
async def test_status_and_since_filter(async_client):
    account = await make_account(async_client, "export-filter")
    await _seed(account.user_id, titles=["Applied one"], status="submitted", submitted_at=utcnow())
    await _seed(account.user_id, titles=["Queued one"])
    rows = csv_rows((await async_client.get(URL, params={"status": "submitted"}, headers=account.headers)).content)
    assert [row[1] for row in rows[1:]] == ["Applied one"]
    future = (utcnow() + timedelta(days=1)).isoformat()
    rows = csv_rows((await async_client.get(URL, params={"since": future}, headers=account.headers)).content)
    assert rows == [list(export.HEADERS)]
    unknown = await async_client.get(URL, params={"status": "nonsense"}, headers=account.headers)
    assert unknown.status_code == 422 and unknown.json()["detail"] == "unknown_status"
    bad_format = await async_client.get(URL, params={"format": "pdf"}, headers=account.headers)
    assert bad_format.status_code == 422


@pytest.mark.asyncio
async def test_the_row_cap_is_marked(async_client, monkeypatch):
    monkeypatch.setattr(export, "MAX_ROWS", 3)
    account = await make_account(async_client, "export-cap")
    await _seed(account.user_id, titles=["One", "Two", "Three", "Four"])
    for fmt in ("csv", "xlsx"):
        response = await async_client.get(URL, params={"format": fmt}, headers=account.headers)
        assert response.headers["x-hunter-truncated"] == "true"
    assert len(csv_rows((await async_client.get(URL, headers=account.headers)).content)) == 4


def test_the_production_cap_is_5000():
    assert export.MAX_ROWS == 5000


@pytest.mark.asyncio
async def test_the_hourly_limit_and_the_audit_row(async_client, monkeypatch):
    monkeypatch.setattr(export, "HUNTER_EXPORTS_PER_HOUR", 2)
    account = await make_account(async_client, "export-limit")
    await _seed(account.user_id, titles=["A", "B"])
    for fmt in ("csv", "xlsx"):
        assert (await async_client.get(URL, params={"format": fmt}, headers=account.headers)).status_code == 200
    limited = await async_client.get(URL, headers=account.headers)
    assert limited.status_code == 429 and limited.json()["detail"] == "export_limit"
    other = await make_account(async_client, "export-limit-other")
    assert (await async_client.get(URL, headers=other.headers)).status_code == 200

    async with db_session() as db:
        audits = (
            await db.execute(
                select(AuditEvent.details).where(
                    AuditEvent.subject_user_id == account.user_id, AuditEvent.event_type == export.EXPORT_EVENT
                ).order_by(AuditEvent.id)
            )
        ).scalars().all()
    assert [(item["format"], item["rows"], item["truncated"]) for item in audits] == [
        ("csv", 2, False), ("xlsx", 2, False),
    ]


def test_column_letters():
    assert [export.column_letter(i) for i in (0, 17, 25, 26, 27, 51, 52)] == ["A", "R", "Z", "AA", "AB", "AZ", "BA"]
