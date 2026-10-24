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


class DiscoveryStatusOut(BaseModel):
    items: list[SearchDiscoveryOut]


class PollNowOut(BaseModel):
    search_id: UUID
    boards: int
    next_poll_at: datetime
