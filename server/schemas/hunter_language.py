"""Request and response bodies for Hunter's translation and LinkedIn text routes
(R119-R121; `server/routes/hunter_language_routes.py`).

Kept apart from `schemas/hunter.py`, which other steps edit. `target_lang` is a
bounded string rather than a Literal so an unknown language answers with the
coded 422 `unsupported_language` the UI labels, not a validation list.
Nothing here carries a model id, a prompt or an inference setting (ADR-023).
"""

from datetime import datetime
from typing import Annotated, Any, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, StringConstraints, model_validator

TEXT_MAX_CHARS = 20_000

LanguageCode = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=8)]
Tone = Literal["neutral", "confident", "warm"]


class TranslationIn(BaseModel):
    source: Literal["document", "text"]
    document_id: Optional[UUID] = None
    text: Optional[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TEXT_MAX_CHARS)]] = None
    target_lang: LanguageCode

    @model_validator(mode="after")
    def _source_present(self) -> "TranslationIn":
        if self.source == "document" and self.document_id is None:
            raise ValueError("document_id is required for a document source")
        if self.source == "text" and self.text is None:
            raise ValueError("text is required for a text source")
        return self


class LinkedInTextIn(BaseModel):
    # The active master when omitted.
    document_id: Optional[UUID] = None
    target_lang: LanguageCode = "en"
    tone: Tone = "neutral"


class TranslationListItem(BaseModel):
    """A row without its `output`, which can be a whole resume."""

    id: UUID
    kind: str
    source_kind: str
    source_document_id: Optional[UUID]
    target_lang: str
    passed: bool
    check_result: dict[str, Any]
    created_at: datetime


class TranslationOut(TranslationListItem):
    # `{"resume": <ResumeStructure>}` for a document translation,
    # `{"text": ...}` for a text one, and `{"text", "english", "tone",
    # "limit"}` for LinkedIn text.
    output: dict[str, Any]


class TranslationsOut(BaseModel):
    items: list[TranslationListItem]


class LinkedInTextOut(BaseModel):
    headline: TranslationOut
    about: TranslationOut
