"""Schemas for Hunter's sponsor data API (R117): the H-1B / LCA lookup and the
list of loaded imports. The data is loaded by the operator CLI
(`python -m server.services.hunter.sponsors import`), so nothing here is a
request body."""

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel

SponsorSource = Literal["uscis_hub", "dol_lca"]
SponsorMatch = Literal["exact", "likely", "none"]

# Shown with every lookup (R117).
SPONSOR_DISCLAIMER = (
    "Sponsor figures come from public U.S. government data (the USCIS H-1B Employer Data Hub and "
    "DOL LCA disclosure files). They may be incomplete or out of date, a name match may be wrong, "
    "and they are not legal advice."
)


class SponsorImportOut(BaseModel):
    source: SponsorSource
    fiscal_year: int
    imported_at: datetime
    employers: int


class SponsorYearOut(BaseModel):
    """One employer's figures in one source and fiscal year."""

    source: SponsorSource
    fiscal_year: int
    initial_approvals: int
    initial_denials: int
    continuing_approvals: int
    continuing_denials: int
    lca_certified: int
    lca_denied: int
    lca_withdrawn: int
    wage_median: Optional[float]


class SponsorEmployerOut(BaseModel):
    """One employer key, totalled over the imports in the lookup's window."""

    name_key: str
    display_name: str
    state: Optional[str]
    match: Literal["exact", "likely"]
    # initial + continuing, over every year in `years`.
    approvals: int
    denials: int
    initial_approvals: int
    initial_denials: int
    continuing_approvals: int
    continuing_denials: int
    lca_certified: int
    lca_denied: int
    lca_withdrawn: int
    # The newest LCA year's annualised median offered wage and top titles.
    wage_median: Optional[float]
    top_titles: list[str]
    # Newest fiscal year first.
    years: list[SponsorYearOut]


class SponsorLookupOut(BaseModel):
    data_loaded: bool
    # The imports the lookup read: each source's newest three fiscal years.
    imports: list[SponsorImportOut]
    # The company looked up (the application's, for `application_id=`) and its key.
    company: Optional[str]
    company_key: Optional[str]
    match: SponsorMatch
    employers: list[SponsorEmployerOut]
    disclaimer: str


class SponsorStatusOut(BaseModel):
    data_loaded: bool
    # Every import, by source then fiscal year (newest first).
    imports: list[SponsorImportOut]
