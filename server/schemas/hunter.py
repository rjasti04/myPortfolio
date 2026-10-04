"""Pydantic v2 schemas for Hunter (ADR-027)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, Optional
import uuid

from pydantic import BaseModel, ConfigDict, Field, HttpUrl


class LinkIn(BaseModel):
    """Payload for POST /api/hunter/links intake."""

    model_config = ConfigDict(extra="forbid")

    url: HttpUrl
    title: Optional[str] = Field(default=None, max_length=300)
    text: Optional[str] = Field(default=None, max_length=200_000)
    apply_href: Optional[HttpUrl] = None
    via: Literal["paste", "share_target", "bookmarklet"]


class LinkOut(BaseModel):
    """Response from POST /api/hunter/links."""

    status: str
    application_id: uuid.UUID
    posting_id: uuid.UUID
    canonical_key: str
    is_repeat: bool


class StepUpIn(BaseModel):
    """Payload for POST /api/hunter/step-up."""

    model_config = ConfigDict(extra="forbid")

    password: str = Field(min_length=1, max_length=128)
    totp_code: Optional[str] = Field(default=None, min_length=6, max_length=8)


class StepUpOut(BaseModel):
    """Response from POST /api/hunter/step-up."""

    status: str = "ok"
    step_up_at: str
    expires_in: int


class PortalAccountCreateIn(BaseModel):
    """Payload for creating or importing a portal account in the vault."""

    model_config = ConfigDict(extra="forbid")

    company_name: str = Field(min_length=1, max_length=255)
    login_url: str = Field(min_length=1, max_length=1024)
    login_email: str = Field(min_length=1, max_length=255)
    username: Optional[str] = Field(default=None, max_length=255)
    vendor: str = Field(default="other", max_length=64)
    portal_key: Optional[str] = Field(default=None, max_length=512)
    auth_kind: str = Field(default="password", max_length=64)
    origin: Literal["bot_created", "user_created_with_generated_password", "user_imported"]
    password: Optional[str] = Field(default=None, max_length=256)


class PortalAccountOut(BaseModel):
    """Safe view of a portal account (no secrets)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    company_name: str
    login_url: str
    login_email: str
    username: Optional[str] = None
    vendor: str
    portal_key: str
    auth_kind: str
    origin: str
    state: str
    rotation_recommended: bool = False
    last_login_at: Optional[datetime] = None
    purged_at: Optional[datetime] = None


class RevealOut(BaseModel):
    """Decrypted credential view returned by reveal endpoint (no-store)."""

    login_url: str
    login_email: str
    username: Optional[str] = None
    password: str


class ProfileUpdateIn(BaseModel):
    """Payload for updating user profile."""

    model_config = ConfigDict(extra="forbid")

    legal_first_name: Optional[str] = Field(default=None, max_length=100)
    legal_middle_name: Optional[str] = Field(default=None, max_length=100)
    legal_last_name: Optional[str] = Field(default=None, max_length=100)
    preferred_name: Optional[str] = Field(default=None, max_length=100)
    contact_email: Optional[str] = Field(default=None, max_length=255)
    phone_e164: Optional[str] = Field(default=None, max_length=32)
    city: Optional[str] = Field(default=None, max_length=100)
    region: Optional[str] = Field(default=None, max_length=100)
    postal_code: Optional[str] = Field(default=None, max_length=32)
    country: Optional[str] = Field(default=None, max_length=100)
    links: Optional[dict[str, str]] = None
    current_employer: Optional[str] = Field(default=None, max_length=255)
    current_title: Optional[str] = Field(default=None, max_length=255)

    apply_mode: Optional[Literal["copilot", "review_each", "review_documents", "auto_strong", "auto_all", "paused"]] = None
    default_rewrite_level: Optional[int] = Field(default=None, ge=0, le=3)
    cover_letter_mode: Optional[str] = Field(default=None, max_length=24)

    pace_max_per_day: Optional[int] = Field(default=None, ge=1, le=25)
    pace_min_interval_minutes: Optional[int] = Field(default=None, ge=15, le=1440)
    pace_active_start_min: Optional[int] = Field(default=None, ge=0, le=1380)
    pace_active_end_min: Optional[int] = Field(default=None, ge=60, le=1440)
    pace_timezone: Optional[str] = Field(default=None, max_length=64)
    pace_active_days: Optional[int] = Field(default=None, ge=1, le=127)
    per_company_cap_30d: Optional[int] = Field(default=None, ge=1, le=5)

    regions: Optional[list[str]] = Field(default=None, max_length=20)
    skills_inventory: Optional[list[dict[str, Any] | str]] = Field(default=None, max_length=200)


class ProfileOut(BaseModel):
    """Full view of user profile."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    legal_first_name: Optional[str] = None
    legal_middle_name: Optional[str] = None
    legal_last_name: Optional[str] = None
    preferred_name: Optional[str] = None
    contact_email: str
    phone_e164: Optional[str] = None
    city: Optional[str] = None
    region: Optional[str] = None
    postal_code: Optional[str] = None
    country: Optional[str] = None
    links: dict[str, Any] = Field(default_factory=dict)
    current_employer: Optional[str] = None
    current_title: Optional[str] = None

    apply_mode: str
    auto_min_fit_score: Optional[int] = None
    default_rewrite_level: int
    cover_letter_mode: Optional[str] = None

    pace_max_per_day: int
    pace_min_interval_minutes: int
    pace_active_start_min: int
    pace_active_end_min: int
    pace_timezone: str
    pace_active_days: int
    per_company_cap_30d: int
    max_open_per_company: int
    max_ready_backlog: int
    ai_daily_budget_usd: float
    ghost_after_days: int

    skills_inventory: list[Any] = Field(default_factory=list)
    regions: list[str] = Field(default_factory=list)
    portal_consent_version: Optional[str] = None
    portal_consent_at: Optional[str] = None
    use_plus_alias: bool = False
    paused_at: Optional[str] = None
    paused_reason: Optional[str] = None
    warmup_remaining: int = 5


class AnswerIn(BaseModel):
    """Payload for creating or updating an answer bank entry."""

    model_config = ConfigDict(extra="forbid")

    scope: str = Field(default="global", max_length=140)
    answer_mode: Literal["saved", "ask", "decline"]
    sensitivity: Literal["normal", "special"]
    value: Optional[Any] = None
    value_kind: Optional[str] = Field(default=None, max_length=32)
    question_text: Optional[str] = Field(default=None, max_length=1000)
    question_options: Optional[Any] = None
    source: Optional[str] = Field(default=None, max_length=64)


class AnswerOut(BaseModel):
    """Safe view of an answer bank entry."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    question_key: str
    scope: str
    answer_mode: str
    sensitivity: str
    value_kind: Optional[str] = None
    value: Optional[Any] = None
    masked: Optional[bool] = None
    question_text: Optional[str] = None
    question_options: Optional[Any] = None
    source: Optional[str] = None
    use_count: int = 0
    last_used_at: Optional[str] = None


class DocumentOut(BaseModel):
    """View of a resume document."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    kind: str
    label: Optional[str] = None
    parent_id: Optional[uuid.UUID] = None
    mime: str
    filename: str
    size_bytes: int
    sha256: str
    structured: Optional[Any] = None
    immutable_fingerprint: Optional[str] = None
    rewrite_level: Optional[int] = None
    active_since: Optional[datetime] = None
    archived_at: Optional[datetime] = None
    locked_at: Optional[datetime] = None
    created_at: Optional[datetime] = None


class PostingOut(BaseModel):
    """View of a job posting."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    company: str
    locations: Optional[list[str]] = None
    workplace_type: Optional[str] = None
    employment_type: Optional[str] = None
    salary_min: Optional[float] = None
    salary_max: Optional[float] = None
    salary_currency: Optional[str] = None
    canonical_key: str
    shared_url: Optional[str] = None
    apply_url: Optional[str] = None
    fit_score: Optional[int] = None
    fit_detail: Optional[dict[str, Any]] = None
    first_seen_at: Optional[datetime] = None


class ApplicationOut(BaseModel):
    """Summary view of an application."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    posting_id: uuid.UUID
    status: str
    block_reason: Optional[str] = None
    apply_mode_at_decision: Optional[str] = None
    rewrite_level: Optional[int] = None
    fit_score: Optional[int] = None
    document_id: Optional[uuid.UUID] = None
    package_sha256: Optional[str] = None
    submitted_at: Optional[datetime] = None
    version: int
    created_at: Optional[datetime] = None
    posting: Optional[PostingOut] = None


class ApplicationDetailOut(ApplicationOut):
    """Full detail view of an application including answers and events."""

    answers_plan: Optional[Any] = None
    unverified_claims: Optional[list[Any]] = None
    confirmation: Optional[dict[str, Any]] = None
    notes: Optional[str] = None
    events: list[dict[str, Any]] = Field(default_factory=list)


class ApproveIn(BaseModel):
    """Review approval payload (R17)."""

    model_config = ConfigDict(extra="forbid")

    package_sha256: str = Field(min_length=64, max_length=64)
    accepted_claims: list[str] = Field(default_factory=list, max_length=200)


class OutcomeIn(BaseModel):
    """Payload to record an application outcome."""

    model_config = ConfigDict(extra="forbid")

    outcome: Literal["responded", "interviewing", "offer", "rejected", "withdrawn"]
    notes: Optional[str] = Field(default=None, max_length=5000)


class SkipIn(BaseModel):
    """Payload to skip an application."""

    model_config = ConfigDict(extra="forbid")

    reason: Optional[str] = Field(default="user_skipped", max_length=255)


class TailorIn(BaseModel):
    """Payload to trigger resume tailoring."""

    model_config = ConfigDict(extra="forbid")

    rewrite_level: Optional[int] = Field(default=None, ge=0, le=3)


class MetricsOut(BaseModel):
    """Funnel and response rate dashboard metrics (R25)."""

    days: int
    funnel: dict[str, int]
    overall_response_rate: float
    breakdowns: dict[str, Any]


class MailConnectionOut(BaseModel):
    """Safe view of a mail connection."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    provider: str
    address: str
    imap_host: Optional[str] = None
    imap_port: Optional[int] = None
    state: str
    inbound_address: Optional[str] = None
    last_sync_at: Optional[datetime] = None
    last_success_at: Optional[datetime] = None
    last_error_code: Optional[str] = None


class MailGoogleStartOut(BaseModel):
    """Response from starting Google OAuth flow."""

    auth_url: str
    state: str


class MailImapIn(BaseModel):
    """Payload to connect an IMAP mailbox."""

    model_config = ConfigDict(extra="forbid")

    address: str = Field(min_length=3, max_length=255)
    imap_host: str = Field(min_length=3, max_length=255)
    imap_port: int = Field(default=993, ge=1, le=65535)
    app_password: str = Field(min_length=1, max_length=256)


class MailMessageOut(BaseModel):
    """Safe view of an ingested mail message."""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    id: uuid.UUID
    received_at: datetime
    from_address: Optional[str] = None
    subject: Optional[str] = Field(default=None, alias="subject_redacted")
    class_name: Optional[str] = Field(default=None, alias="class_")
    confidence: Optional[float] = None
    application_id: Optional[uuid.UUID] = None
    excerpt: Optional[str] = Field(default=None, alias="excerpt_redacted")


class StatusSuggestionOut(BaseModel):
    """View of a pending or decided status suggestion."""

    id: str
    application_id: str
    source: str
    source_ref: Optional[str] = None
    from_state: Optional[str] = None
    to_state: str
    confidence: Optional[float] = None
    rule_id: Optional[str] = None
    status: str
    created_at: Optional[str] = None
    decided_at: Optional[str] = None
    company: Optional[str] = None
    title: Optional[str] = None
    current_application_status: Optional[str] = None


