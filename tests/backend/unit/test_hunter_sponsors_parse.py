"""R116: the sponsor-file parser - both Employer Data Hub layouts, the LCA
disclosure layout, wage units, thousands separators and refused layouts.

Pure functions over rows, so nothing here touches the database. The fixtures
under `tests/backend/fixtures/hunter_sponsors/` are hand-written to the
published layouts, not downloaded files.
"""

import csv
import io
from decimal import Decimal
from pathlib import Path

import pytest

from server.services.hunter import sponsors

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "hunter_sponsors"


def parse(name: str, source: str, fiscal_year: int) -> sponsors.Parsed:
    return sponsors.parse_file(str(FIXTURES / name), source, fiscal_year)


def rows(text: str) -> list[list[str]]:
    return list(csv.reader(io.StringIO(text)))


def test_the_older_hub_layout_sums_an_employer_across_rows_and_spellings():
    parsed = parse("hub_old.csv", "uscis_hub", 2023)
    assert parsed.layout == "hub_old"
    assert (parsed.rows_read, parsed.rows_loaded) == (5, 3)
    # A nameless row and a row of another fiscal year are counted, not loaded.
    assert parsed.skipped == {"no_name": 1, "other_year": 1}
    assert sorted(parsed.employers) == ["acme", "globex"]
    acme = sponsors.employer_values(parsed, "acme", parsed.employers["acme"])
    assert acme["display_name"] == "ACME CORP" and acme["state"] == "CA"
    # "1,204" and "2,050" carry thousands separators.
    assert (acme["initial_approvals"], acme["initial_denials"]) == (1210, 13)
    assert (acme["continuing_approvals"], acme["continuing_denials"]) == (2054, 30)
    assert acme["lca_certified"] == 0 and acme["wage_median"] is None and acme["top_titles"] is None


def test_the_newer_hub_layout_with_a_bom_and_untidy_headers():
    parsed = parse("hub_new.csv", "uscis_hub", 2024)
    assert parsed.layout == "hub_new"
    assert (parsed.rows_read, parsed.rows_loaded, parsed.skipped) == (3, 2, {"no_name": 1})
    acme = sponsors.employer_values(parsed, "acme-payments", parsed.employers["acme-payments"])
    # New employment is initial; continuation, same-employer change, concurrent,
    # change of employer and amended are continuing.
    assert (acme["initial_approvals"], acme["initial_denials"]) == (10, 1)
    assert (acme["continuing_approvals"], acme["continuing_denials"]) == (20 + 1000 + 4 + 5 + 6, 2 + 3 + 0 + 1 + 0)
    assert acme["state"] == "TX" and acme["fiscal_year"] == 2024 and acme["source"] == "uscis_hub"


def test_the_lca_layout_keeps_h1b_rows_only():
    parsed = parse("lca.csv", "dol_lca", 2024)
    assert parsed.layout == "lca"
    assert (parsed.rows_read, parsed.rows_loaded) == (10, 7)
    # E-3 and H-1B1 are other visa classes.
    assert parsed.skipped == {"not_h1b": 2, "no_name": 1}
    acme = sponsors.employer_values(parsed, "acme", parsed.employers["acme"])
    # Certified and Certified - Withdrawn both count as certified.
    assert (acme["lca_certified"], acme["lca_denied"], acme["lca_withdrawn"]) == (4, 1, 1)
    # 100,000/yr, 50/h, 2,000/wk, 4,000 bi-weekly, 10,000/mo; "Fortnight" is left out.
    assert acme["wage_median"] == Decimal("104000.0")
    assert [item["title"] for item in acme["top_titles"]] == [
        "Software Engineer", "Data Analyst", "Engineer II", "Engineer III", "Manager",
    ]
    assert acme["top_titles"][0]["count"] == 2 and acme["state"] == "CA"
    assert acme["initial_approvals"] == 0
    globex = sponsors.employer_values(parsed, "globex", parsed.employers["globex"])
    assert globex["lca_certified"] == 1 and globex["wage_median"] == Decimal("80000.0")


@pytest.mark.parametrize(
    "amount, unit, annual",
    [(100000, "Year", 100000), (50, "Hour", 104000), (2000, "Week", 104000), (4000, "Bi-Weekly", 104000),
     (10000, "Month", 120000), (4000, "BI-WEEKLY", 104000), (9000, "Fortnight", None), (9000, "", None),
     (None, "Year", None), (1, "Year", None), (50_000_000, "Year", None)],
)
def test_every_wage_unit(amount, unit, annual):
    assert sponsors.annualise(amount, unit) == annual


@pytest.mark.parametrize(
    "text, count", [("1,234", 1234), (" 12 ", 12), ("", 0), ("-", 0), ("n/a", 0), ("-3", 0), ("7.0", 7)]
)
def test_counts_with_separators(text, count):
    assert sponsors.parse_count(text) == count


def test_money_with_separators_and_a_dollar_sign():
    assert sponsors.parse_money("$1,234,567.89") == 1234567.89
    assert sponsors.parse_money("") is None and sponsors.parse_money("call us") is None


@pytest.mark.parametrize(
    "source, header",
    [
        ("uscis_hub", "Employer,Approvals,Denials"),
        # A hub file is not an LCA file, and the other way round.
        ("dol_lca", "Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial"),
        ("uscis_hub", "CASE_STATUS,EMPLOYER_NAME,VISA_CLASS"),
        # The older layout with a column missing.
        ("uscis_hub", "Employer,Initial Approval,Initial Denial,Continuing Approval"),
    ],
)
def test_a_bad_layout_is_refused(source, header):
    with pytest.raises(sponsors.UnknownLayout):
        sponsors.parse_rows(source, 2024, rows(f"{header}\nAcme,1,2,3,4\n"))


def test_an_empty_file_is_refused():
    with pytest.raises(sponsors.UnknownLayout):
        sponsors.parse_rows("uscis_hub", 2024, rows("\n\n"))


def test_a_nameless_row_is_skipped_and_counted():
    parsed = sponsors.parse_rows(
        "uscis_hub", 2024,
        rows("Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial\n"
             ",1,0,0,0\n   ,1,0,0,0\nLLC,1,0,0,0\nAcme,1,0,0,0\n,,,,\n"),
    )
    # The all-blank line is not a row; "LLC" alone leaves no company key.
    assert (parsed.rows_read, parsed.rows_loaded, parsed.skipped) == (4, 1, {"no_name": 3})
    assert list(parsed.employers) == ["acme"]


def test_headers_match_case_and_whitespace_insensitively():
    layout, columns = sponsors.map_header(
        "dol_lca", [" case_status", "Employer_Name ", "VISA_CLASS", "wage_rate_of_pay_from", "Wage_Unit_Of_Pay"]
    )
    assert layout == "lca" and columns["wage_unit"] == 4
    layout, _ = sponsors.map_header(
        "uscis_hub", ["Employer", "Initial Approval(s)", "Initial  Denials", "CONTINUING APPROVAL", "Continuing Denial"]
    )
    assert layout == "hub_old"
