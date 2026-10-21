"""Request and response bodies for Hunter's interview practice and cited company
briefs (R113-R115; `server/routes/hunter_prep_routes.py`).

Kept apart from `schemas/hunter.py`, which other Phase-3 steps edit. No request
here carries a model id, a prompt or an inference setting (ADR-023), and no
response carries a scripted answer: feedback is strengths, improvements, a
score and an outline hint, nothing more (R114).
"""

from datetime import datetime
from typing import Annotated, Literal, Optional
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints, field_validator

InterviewKind = Literal["behavioral", "technical", "role_fit"]


# --- mock interviews (R113, R114) -----------------------------------------------------


class PrepSessionIn(BaseModel):
    application_id: UUID
    kind: InterviewKind
    question_count: Annotated[int, Field(ge=3, le=8)] = 5


class AnswerIn(BaseModel):
    question_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8)]
    answer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]


class QuestionOut(BaseModel):
    id: str
    text: str
    competency: str


class FeedbackOut(BaseModel):
    """The whole feedback shape. There is no answer field, by design (R114)."""

    strengths: list[str]
    improvements: list[str]
    score: int
    outline_hint: str


class TurnOut(BaseModel):
    question_id: str
    answer: str
    feedback: FeedbackOut
    answered_at: datetime


class PrepSummaryOut(BaseModel):
    question_count: int
    answered: int
    mean_score: Optional[float]
    weakest_competency: Optional[str]


class PrepSessionOut(BaseModel):
    id: UUID
    application_id: UUID
    kind: InterviewKind
    status: Literal["active", "completed"]
    questions: list[QuestionOut]
    turns: list[TurnOut]
    summary: Optional[PrepSummaryOut]
    created_at: datetime
    completed_at: Optional[datetime]


class PrepSessionItem(BaseModel):
    id: UUID
    application_id: UUID
    kind: InterviewKind
    status: Literal["active", "completed"]
    question_count: int
    answered: int
    mean_score: Optional[float]
    created_at: datetime
    completed_at: Optional[datetime]


class PrepSessionsOut(BaseModel):
    items: list[PrepSessionItem]


# --- cited company briefs (R115) ------------------------------------------------------


class BriefNoteIn(BaseModel):
    """A note the user pasted. `url` is a label shown beside it; Hunter never
    fetches it."""

    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
    url: Optional[Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]] = None

    @field_validator("url")
    @classmethod
    def _https_only(cls, value):
        if not value:
            return None
        parts = urlsplit(value)
        if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
            raise ValueError("a note's url must be an https link")
        return value


class BriefIn(BaseModel):
    application_id: UUID
    notes: list[BriefNoteIn] = Field(default_factory=list, max_length=5)
    include_wikipedia: bool = True


class BriefSourceOut(BaseModel):
    id: str
    kind: Literal["job_description", "note", "wikipedia"]
    title: str
    url: Optional[str]
    text: str


class BriefBulletOut(BaseModel):
    text: str
    source_id: str
    quote: str


class BriefSectionOut(BaseModel):
    heading: str
    bullets: list[BriefBulletOut]


class BriefOut(BaseModel):
    id: UUID
    application_id: UUID
    company_name: Optional[str]
    status: Literal["ready", "empty"]
    sources: list[BriefSourceOut]
    sections: list[BriefSectionOut]
    dropped: int
    created_at: datetime


class BriefItem(BaseModel):
    id: UUID
    application_id: UUID
    company_name: Optional[str]
    status: Literal["ready", "empty"]
    bullets: int
    dropped: int
    created_at: datetime


class BriefsOut(BaseModel):
    items: list[BriefItem]
