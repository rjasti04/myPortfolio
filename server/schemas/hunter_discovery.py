"""Schemas for Hunter's discovery API (R79): polling status per search and
"poll now". The criteria themselves, boards included, are `SearchCriteria`
in `schemas/hunter.py`."""

from datetime import datetime
from typing import Optional
from uuid import UUID

from pydantic import BaseModel


class SearchDiscoveryOut(BaseModel):
    search_id: UUID
    name: str
    paused: bool
    # Boards the search names, registered or not yet.
    boards: int
    last_polled_at: Optional[datetime]
    next_poll_at: Optional[datetime]
    # board_disabled | board_http_error | board_unreachable, or None.
    last_error: Optional[str]
    found_last_24h: int
    found_today: int = 0
    daily_cap: Optional[int] = None
    last_matched_at: Optional[datetime]


class EmployerMatchStatusOut(BaseModel):
    """The employer match for the caller's LinkedIn and Indeed jobs (spec
    2026-10-28): moved to the employer's own ATS in the last 7 days; still to
    be checked; found but already tailored for LinkedIn (`late`); and the ones
    it could not place, which stay for the user to submit."""

    enabled: bool
    matched_7d: int = 0
    pending: int = 0
    late: int = 0
    unmatched: int = 0


class DiscoveryStatusOut(BaseModel):
    items: list[SearchDiscoveryOut]
    employer_match: Optional[EmployerMatchStatusOut] = None


class PollNowOut(BaseModel):
    search_id: UUID
    boards: int
    next_poll_at: datetime
