"""Response bodies for the Hunter export and follow-up routes (R81, R83;
`server/routes/hunter_export_routes.py`).

Kept apart from `schemas/hunter.py`, which other Phase-2 steps edit. The export
itself is a file, not JSON, so only its `format` is typed here.
"""

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel

ExportFormat = Literal["csv", "xlsx"]


class FollowUpDraft(BaseModel):
    """A plain-text draft the user sends from their own mail client. `mailto`
    names no recipient: Hunter has no email finder and sends nothing."""

    subject: str
    body: str
    mailto: str


class FollowUpOut(BaseModel):
    application_id: UUID
    title: Optional[str]
    company: Optional[str]
    status: str
    submitted_at: Optional[datetime]
    follow_up_due_at: Optional[datetime]
    follow_up_count: int
    draft: FollowUpDraft


class FollowUpsOut(BaseModel):
    items: list[FollowUpOut]


class FollowUpStateOut(BaseModel):
    application_id: UUID
    follow_up_due_at: Optional[datetime]
    follow_up_count: int
    follow_up_dismissed_at: Optional[datetime]
