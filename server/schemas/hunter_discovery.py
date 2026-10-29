"""Schemas for Hunter's discovery API (R79): polling status per search,
"poll now", and the boards a user follows (spec 2026-10-28, R29). The
criteria themselves, boards included, are `SearchCriteria` in
`schemas/hunter.py`."""

from datetime import datetime
from typing import Optional
from uuid import UUID

from pydantic import BaseModel, HttpUrl, field_validator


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


class SearchAPIStatusOut(BaseModel):
    """The paid keyword search (spec 2026-10-28, R33): whether the operator
    has it on (a key and a daily cap above 0), and the calls made today (UTC,
    across all users) against that cap. The key itself is never returned."""

    enabled: bool
    calls_today: int = 0
    cap: int = 0


class BoardIn(BaseModel):
    """`POST /hunter/boards`: a careers or board URL - a board's own page, a
    job on it, or a Workday career site."""

    url: HttpUrl

    @field_validator("url")
    @classmethod
    def _web_only(cls, value):
        if value.scheme not in ("http", "https"):
            raise ValueError("only http(s) links")
        return value


class BoardPatch(BaseModel):
    muted: bool


class BoardOut(BaseModel):
    """A board the caller follows: the shared `boards` row and their own
    `user_boards` row. `id` is the board's id; `site` is a Workday career
    site's, None for the form vendors."""

    id: UUID
    ats: str
    token: str
    site: Optional[str] = None
    company_name: Optional[str] = None
    origin: str
    muted: bool


class DiscoveryStatusOut(BaseModel):
    items: list[SearchDiscoveryOut]
    employer_match: Optional[EmployerMatchStatusOut] = None
    # The boards the caller follows, newest first, at most `KNOWN_BOARDS_LIMIT` (R29).
    known_boards: list[BoardOut] = []
    search_api: Optional[SearchAPIStatusOut] = None


class PollNowOut(BaseModel):
    search_id: UUID
    boards: int
    next_poll_at: datetime
