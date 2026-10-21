"""Schemas for Hunter's Phase-3 insights API: resume experiments and their
results (R105-R107), and the retargeting reports (R108)."""

from datetime import datetime
from typing import Annotated, Literal, Optional, Union
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints

Verdict = Literal["collecting", "leader", "no_clear_winner"]


class ExperimentIn(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    # One to three here so a short list reaches the service and comes back as
    # the coded 422 `invalid_variant`; the service requires two or three distinct.
    variant_document_ids: Annotated[list[UUID], Field(min_length=1, max_length=3)]
    # NULL: every search; otherwise only this search's applications.
    search_id: Optional[UUID] = None
    min_per_variant: Annotated[int, Field(ge=10, le=200)] = 20


class ExperimentStopIn(BaseModel):
    adopt_winner: bool = False


class VariantResultOut(BaseModel):
    document_id: UUID
    # The master's label, else its filename, else "Deleted resume".
    label: str
    assigned: int
    submitted: int
    responded: int
    response_rate: float
    ci_low: float
    ci_high: float
    # Bonferroni-adjusted, against the best variant; None for the best itself.
    p_value: Optional[float]


class ExperimentOut(BaseModel):
    id: UUID
    name: str
    status: Literal["active", "stopped"]
    search_id: Optional[UUID]
    min_per_variant: int
    started_at: datetime
    stopped_at: Optional[datetime]
    winner_document_id: Optional[UUID]
    verdict: Verdict
    leader_document_id: Optional[UUID]
    # The largest adjusted p-value of the best variant's comparisons.
    p_value: Optional[float]
    variants: list[VariantResultOut]
    created_at: Optional[datetime]


class ExperimentsOut(BaseModel):
    items: list[ExperimentOut]


class SuggestionAction(BaseModel):
    # adopt_winner | edit_search | favour_title | set_rewrite_level |
    # set_auto_min_fit_score | add_searches | enable_hide_ghost
    kind: str
    target_id: Optional[str] = None
    value: Optional[Union[int, str]] = None


class SuggestionOut(BaseModel):
    # `{rule}:{subject}`, stable across reports.
    id: str
    rule: str
    title: str
    detail: str
    # Counts only.
    evidence: dict[str, int]
    action: SuggestionAction


class RetargetReportOut(BaseModel):
    id: UUID
    period_start: datetime
    period_end: datetime
    created_at: Optional[datetime]
    # Without the dismissed ones.
    suggestions: list[SuggestionOut]
    dismissed_count: int


class DismissIn(BaseModel):
    suggestion_id: Annotated[str, Field(min_length=1, max_length=120)]
