"""Request and response bodies for the Hunter contacts routes (R109-R112;
`server/routes/hunter_network_routes.py`).

Kept apart from `schemas/hunter.py`, which other Phase-3 steps edit. A blank
optional string is read as "none", so a form's empty field clears the value
instead of failing validation.
"""

from datetime import datetime
from typing import Annotated, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, StringConstraints, field_validator, model_validator

from server.models.hunter.network import (
    CONTACT_RELATIONSHIPS,
    INTERACTION_KINDS,
    MAX_CONTACT_NOTES,
    MAX_INTERACTION_NOTE,
)
from server.services.hunter.outreach import TEMPLATES

Relationship = Literal[CONTACT_RELATIONSHIPS]
InteractionKind = Literal[INTERACTION_KINDS]
DraftTemplate = Literal[TEMPLATES]

FullName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Text200 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
# Exactly a LinkedIn profile URL. It is stored and shown as a link, and never
# fetched: Hunter does not visit LinkedIn (spec Revision 4, R109).
LinkedInUrl = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, max_length=500, pattern=r"^https://www\.linkedin\.com/in/[A-Za-z0-9_%-]{1,100}/?$"
    ),
]
Notes = Annotated[str, StringConstraints(max_length=MAX_CONTACT_NOTES)]
Tag = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
Tags = Annotated[list[Tag], Field(max_length=20)]

MAX_EMAIL_CHARS = 255
_OPTIONAL_TEXT = ("email", "company_name", "title", "linkedin_url", "notes")


def _blank_to_none(value):
    if isinstance(value, str) and not value.strip():
        return None
    return value


def _email_length(value):
    if value is not None and len(value) > MAX_EMAIL_CHARS:
        raise ValueError(f"at most {MAX_EMAIL_CHARS} characters")
    return value


class ContactIn(BaseModel):
    full_name: FullName
    email: Optional[EmailStr] = None
    company_name: Optional[Text200] = None
    title: Optional[Text200] = None
    relationship: Relationship = "other"
    linkedin_url: Optional[LinkedInUrl] = None
    notes: Optional[Notes] = None
    tags: Optional[Tags] = None
    next_follow_up_at: Optional[datetime] = None

    _blank = field_validator(*_OPTIONAL_TEXT, mode="before")(_blank_to_none)
    _email = field_validator("email")(_email_length)


class ContactPatch(BaseModel):
    """Only the fields sent change; `null` clears an optional one. `archived`
    sets or clears `archived_at`."""

    full_name: Optional[FullName] = None
    email: Optional[EmailStr] = None
    company_name: Optional[Text200] = None
    title: Optional[Text200] = None
    relationship: Optional[Relationship] = None
    linkedin_url: Optional[LinkedInUrl] = None
    notes: Optional[Notes] = None
    tags: Optional[Tags] = None
    next_follow_up_at: Optional[datetime] = None
    archived: Optional[bool] = None

    _blank = field_validator(*_OPTIONAL_TEXT, mode="before")(_blank_to_none)
    _email = field_validator("email")(_email_length)

    @model_validator(mode="after")
    def _required_stay_set(self) -> "ContactPatch":
        for name in ("full_name", "relationship", "archived"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
        return self


class ContactOut(BaseModel):
    id: UUID
    full_name: str
    email: Optional[str]
    company_name: Optional[str]
    company_key: Optional[str]
    title: Optional[str]
    relationship: str
    linkedin_url: Optional[str]
    notes: Optional[str]
    tags: list[str]
    source: str
    last_contacted_at: Optional[datetime]
    next_follow_up_at: Optional[datetime]
    archived_at: Optional[datetime]
    created_at: Optional[datetime]
    updated_at: Optional[datetime]


class ContactsOut(BaseModel):
    items: list[ContactOut]


class InteractionIn(BaseModel):
    kind: InteractionKind
    occurred_at: Optional[datetime] = None
    note: Optional[Annotated[str, StringConstraints(max_length=MAX_INTERACTION_NOTE)]] = None
    application_id: Optional[UUID] = None

    _blank = field_validator("note", mode="before")(_blank_to_none)


class InteractionOut(BaseModel):
    id: UUID
    contact_id: UUID
    application_id: Optional[UUID]
    kind: str
    occurred_at: datetime
    note: Optional[str]
    created_at: Optional[datetime]


class InteractionsOut(BaseModel):
    items: list[InteractionOut]


class InteractionLogged(BaseModel):
    """The new interaction and the contact as it now stands (its
    `last_contacted_at` may have moved)."""

    interaction: InteractionOut
    contact: ContactOut


class DraftIn(BaseModel):
    template: DraftTemplate
    application_id: Optional[UUID] = None


class DraftOut(BaseModel):
    """Plain text the user sends themselves; nothing is sent by Hunter."""

    subject: str
    body: str
    mailto: str


class ImportRowError(BaseModel):
    row: int
    code: str


class ImportOut(BaseModel):
    created: int
    updated: int
    skipped: int
    errors: list[ImportRowError]
