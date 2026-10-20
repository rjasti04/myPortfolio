"""R116, R117: the sponsor import (through the CLI's own import function, on the
test database) and the lookup and status routes.

The sponsor tables are global and the test database lives for the whole
session, so every test here starts and ends with them empty: a test elsewhere
(`test_hunter_discovery.py`'s `require_sponsor` cases) relies on "no data
loaded" meaning the filter does nothing.
"""

import hashlib
import json
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select

from server.models.hunter import HunterSponsorEmployer, HunterSponsorImport
from server.schemas.hunter_sponsors import SPONSOR_DISCLAIMER
from server.services.hunter import sponsors
from tests.backend.hunter_helpers import db_session, make_account, make_application

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "hunter_sponsors"
HUB_HEADER = "Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial,State"
LCA_HEADER = "CASE_STATUS,VISA_CLASS,EMPLOYER_NAME,JOB_TITLE,WAGE_RATE_OF_PAY_FROM,WAGE_UNIT_OF_PAY,WORKSITE_STATE"


async def clear_sponsors():
    async with db_session() as db:
        await db.execute(delete(HunterSponsorEmployer))
        await db.execute(delete(HunterSponsorImport))
        await db.commit()


@pytest_asyncio.fixture(autouse=True)
async def no_sponsor_data(async_client):
    await clear_sponsors()
    yield
    await clear_sponsors()


def write(tmp_path, name, header, lines) -> str:
    path = tmp_path / name
    path.write_text("\n".join([header, *lines]) + "\n", encoding="utf-8")
    return str(path)


async def load(source, fiscal_year, path):
    return await sponsors.import_file(db_session, source=source, fiscal_year=fiscal_year, path=str(path))


async def lookup(async_client, account, **params):
    return await async_client.get("/api/hunter/sponsors/lookup", params=params, headers=account.headers)


# --- the import (R116) ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_import_replaces_a_year(tmp_path):
    first = await load("uscis_hub", 2023, FIXTURES / "hub_old.csv")
    assert (first["rows_read"], first["rows_loaded"], first["employers"]) == (5, 3, 2)
    assert first["sha256"] == hashlib.sha256((FIXTURES / "hub_old.csv").read_bytes()).hexdigest()
    other_year = await load("uscis_hub", 2022, write(tmp_path, "fy22.csv", HUB_HEADER, ["Acme,1,0,0,0,CA"]))
    lca = await load("dol_lca", 2023, FIXTURES / "lca.csv")
    assert lca["employers"] == 2

    replacement = write(tmp_path, "fy23.csv", HUB_HEADER, ["Initech,7,0,0,0,TX"])
    second = await load("uscis_hub", 2023, replacement)
    assert (second["rows_read"], second["rows_loaded"], second["employers"]) == (1, 1, 1)
    async with db_session() as db:
        imports = {
            (row.source, row.fiscal_year): row for row in (await db.execute(select(HunterSponsorImport))).scalars()
        }
        employers = (
            await db.execute(select(HunterSponsorEmployer).where(HunterSponsorEmployer.source == "uscis_hub",
                                                                 HunterSponsorEmployer.fiscal_year == 2023))
        ).scalars().all()
        lca_count = await db.scalar(select(func.count()).select_from(HunterSponsorEmployer)
                                    .where(HunterSponsorEmployer.source == "dol_lca"))
    # One import per source and year; the replaced year's employers are gone,
    # and the other year and the other source are untouched.
    assert sorted(imports) == [("dol_lca", 2023), ("uscis_hub", 2022), ("uscis_hub", 2023)]
    record = imports[("uscis_hub", 2023)]
    assert (record.filename, record.rows_read, record.rows_loaded, record.employers) == ("fy23.csv", 1, 1, 1)
    assert record.sha256 == second["sha256"] and record.sha256 != first["sha256"]
    assert [(row.name_key, row.initial_approvals, row.import_id) for row in employers] == [("initech", 7, record.id)]
    assert lca_count == 2 and other_year["employers"] == 1


@pytest.mark.asyncio
async def test_a_dry_run_and_an_unknown_layout_write_nothing(tmp_path):
    dry = await sponsors.import_file(
        None, source="dol_lca", fiscal_year=2024, path=str(FIXTURES / "lca.csv"), dry_run=True
    )
    assert dry["dry_run"] is True and (dry["rows_read"], dry["rows_loaded"], dry["employers"]) == (10, 7, 2)
    assert dry["skipped"] == {"no_name": 1, "not_h1b": 2}
    with pytest.raises(sponsors.UnknownLayout):
        await load("dol_lca", 2024, FIXTURES / "hub_old.csv")
    async with db_session() as db:
        assert await db.scalar(select(func.count()).select_from(HunterSponsorImport)) == 0


def test_the_cli_prints_one_json_line_for_a_dry_run(capsys):
    code = sponsors.main(["import", "--source", "uscis_hub", "--fiscal-year", "2024",
                          "--file", str(FIXTURES / "hub_new.csv"), "--dry-run"])
    assert code == 0
    [line] = capsys.readouterr().out.strip().splitlines()
    assert json.loads(line) | {"sha256": None} == {
        "source": "uscis_hub", "fiscal_year": 2024, "layout": "hub_new", "rows_read": 3, "rows_loaded": 2,
        "employers": 2, "skipped": {"no_name": 1}, "sha256": None, "dry_run": True,
    }


def test_the_cli_refuses_an_unknown_layout_with_exit_code_2(capsys):
    def never():
        raise AssertionError("no session for an unknown layout")

    code = sponsors.main(["import", "--source", "uscis_hub", "--fiscal-year", "2024",
                          "--file", str(FIXTURES / "lca.csv")], session_factory=never)
    assert code == 2 and capsys.readouterr().err.strip() == "unknown_layout"


@pytest.mark.parametrize("argv", [
    ["import", "--source", "h1b", "--fiscal-year", "2024", "--file", "x.csv"],
    ["import", "--source", "dol_lca", "--fiscal-year", "1999", "--file", "x.csv"],
    ["import", "--source", "dol_lca", "--file", "x.csv"],
])
def test_the_cli_refuses_bad_arguments(argv):
    with pytest.raises(SystemExit) as exited:
        sponsors.main(argv)
    assert exited.value.code == 2


# --- lookup and status (R117) ---------------------------------------------------------


@pytest.mark.asyncio
async def test_lookup_no_data_loaded(async_client):
    account = await make_account(async_client, "sponsor-empty")
    response = await lookup(async_client, account, company="Acme")
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "data_loaded": False, "imports": [], "company": "Acme", "company_key": "acme", "match": "none",
        "employers": [], "disclaimer": SPONSOR_DISCLAIMER,
    }
    status = await async_client.get("/api/hunter/sponsors/status", headers=account.headers)
    assert status.status_code == 200 and status.json() == {"data_loaded": False, "imports": []}


@pytest.mark.asyncio
async def test_lookup_exact(async_client):
    account = await make_account(async_client, "sponsor-exact")
    await load("uscis_hub", 2023, FIXTURES / "hub_old.csv")
    await load("dol_lca", 2024, FIXTURES / "lca.csv")
    body = (await lookup(async_client, account, company="Acme, Inc.")).json()
    assert body["data_loaded"] is True and body["match"] == "exact" and body["company_key"] == "acme"
    assert {(item["source"], item["fiscal_year"], item["employers"]) for item in body["imports"]} == {
        ("uscis_hub", 2023, 2), ("dol_lca", 2024, 2),
    }
    [acme] = body["employers"]
    assert acme["match"] == "exact" and acme["name_key"] == "acme" and acme["state"] == "CA"
    assert acme["approvals"] == 1210 + 2054 and acme["denials"] == 13 + 30
    assert (acme["lca_certified"], acme["lca_denied"], acme["lca_withdrawn"]) == (4, 1, 1)
    assert acme["wage_median"] == 104000.0 and acme["top_titles"][0] == "Software Engineer"
    assert [(year["source"], year["fiscal_year"]) for year in acme["years"]] == [("dol_lca", 2024), ("uscis_hub", 2023)]
    assert body["disclaimer"] == SPONSOR_DISCLAIMER


@pytest.mark.asyncio
async def test_lookup_likely_when_the_loaded_name_is_longer(async_client):
    account = await make_account(async_client, "sponsor-longer")
    await load("uscis_hub", 2024, FIXTURES / "hub_new.csv")
    body = (await lookup(async_client, account, company="Acme")).json()
    assert body["match"] == "likely"
    assert [(item["name_key"], item["match"]) for item in body["employers"]] == [("acme-payments", "likely")]
    # A token prefix, not a string prefix: "acm" is not "acme-payments".
    assert (await lookup(async_client, account, company="Acm")).json()["match"] == "none"


@pytest.mark.asyncio
async def test_lookup_likely_when_the_loaded_name_is_shorter(async_client):
    account = await make_account(async_client, "sponsor-shorter")
    await load("uscis_hub", 2023, FIXTURES / "hub_old.csv")
    body = (await lookup(async_client, account, company="Acme Payments Group")).json()
    assert body["match"] == "likely" and body["company_key"] == "acme-payments-group"
    assert [item["name_key"] for item in body["employers"]] == ["acme"]


@pytest.mark.asyncio
async def test_lookup_none(async_client):
    account = await make_account(async_client, "sponsor-none")
    await load("uscis_hub", 2023, FIXTURES / "hub_old.csv")
    body = (await lookup(async_client, account, company="Umbrella Health")).json()
    assert (body["data_loaded"], body["match"], body["employers"]) == (True, "none", [])
    # A name with no key matches nothing either.
    assert (await lookup(async_client, account, company="Inc.")).json()["match"] == "none"


@pytest.mark.asyncio
async def test_lookup_orders_by_approvals_then_lcas_and_returns_five(async_client, tmp_path):
    account = await make_account(async_client, "sponsor-order")
    hub = [f"Acme {name},{approvals},0,0,0,CA" for name, approvals in
           [("Labs", 50), ("Cloud", 5), ("Payments", 5), ("Health", 4), ("Retail", 3), ("Travel", 2), ("Energy", 1)]]
    await load("uscis_hub", 2024, write(tmp_path, "hub.csv", HUB_HEADER, hub))
    await load("dol_lca", 2024, write(tmp_path, "lca.csv", LCA_HEADER, [
        "Certified,H-1B,Acme Cloud,Engineer,100000,Year,CA",
        "Certified,H-1B,Acme Energy,Engineer,100000,Year,CA",
    ]))
    body = (await lookup(async_client, account, company="Acme")).json()
    assert [item["name_key"] for item in body["employers"]] == [
        "acme-labs", "acme-cloud", "acme-payments", "acme-health", "acme-retail",
    ]


@pytest.mark.asyncio
async def test_lookup_reads_the_newest_three_years_per_source(async_client, tmp_path):
    account = await make_account(async_client, "sponsor-years")
    for year in (2020, 2021, 2022, 2023):
        await load("uscis_hub", year, write(tmp_path, f"fy{year}.csv", HUB_HEADER, [f"Acme,{year - 2019},0,0,0,CA"]))
    body = (await lookup(async_client, account, company="Acme")).json()
    assert sorted(item["fiscal_year"] for item in body["imports"]) == [2021, 2022, 2023]
    [acme] = body["employers"]
    assert [year["fiscal_year"] for year in acme["years"]] == [2023, 2022, 2021]
    assert acme["approvals"] == 2 + 3 + 4
    status = (await async_client.get("/api/hunter/sponsors/status", headers=account.headers)).json()
    assert status["data_loaded"] is True
    assert [(item["source"], item["fiscal_year"]) for item in status["imports"]] == [
        ("uscis_hub", 2023), ("uscis_hub", 2022), ("uscis_hub", 2021), ("uscis_hub", 2020),
    ]
    assert set(status["imports"][0]) == {"source", "fiscal_year", "imported_at", "employers"}


@pytest.mark.asyncio
async def test_lookup_by_application(async_client):
    account = await make_account(async_client, "sponsor-app")
    other = await make_account(async_client, "sponsor-app-other")
    await load("uscis_hub", 2024, FIXTURES / "hub_new.csv")
    application_id = await make_application(account.user_id, company="Acme Payments")
    body = (await lookup(async_client, account, application_id=str(application_id))).json()
    assert (body["company"], body["company_key"], body["match"]) == ("Acme Payments", "acme-payments", "exact")
    # Another user's application is 404, never 403 (spec §2.2).
    foreign = await lookup(async_client, other, application_id=str(application_id))
    assert foreign.status_code == 404 and foreign.json()["detail"] == "not_found"


@pytest.mark.asyncio
@pytest.mark.parametrize("params", [{}, {"company": "Acme", "application_id": "00000000-0000-0000-0000-000000000001"},
                                    {"company": ""}, {"company": "a" * 201}, {"application_id": "nope"}])
async def test_lookup_takes_exactly_one_of_company_and_application_id(async_client, params):
    account = await make_account(async_client, "sponsor-params")
    assert (await lookup(async_client, account, **params)).status_code == 422
