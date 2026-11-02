"""Request and response bodies for `/api/hunter/*` (spec §2).

Every string and list is bounded: these are the only shapes the routes accept,
and the frontend (`frontend/js/hunter/`) is written against them. Error bodies
are FastAPI's `{"detail": ...}`; the coded refusals the UI branches on
(`step_up_required`, `phase_unavailable`, `snapshot_mismatch`,
`l3_claims_unacknowledged`, `ai_budget_exhausted`, ...) carry the code itself
as `detail`.
"""

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, EmailStr, Field, HttpUrl, StringConstraints, field_validator, model_validator

from server.services.hunter import portal_vendors

ApplyMode = Literal["copilot", "review_each", "review_documents", "auto_strong", "auto_all", "autonomous", "paused"]
RewriteLevel = Annotated[int, Field(ge=0, le=3)]
AnswerMode = Literal["saved", "ask", "decline"]
Outcome = Literal["responded", "interviewing", "offer", "rejected", "withdrawn"]
Workplace = Literal["remote", "hybrid", "onsite"]
EmploymentType = Literal["full_time", "part_time", "contract", "internship", "temporary"]
Seniority = Literal["intern", "junior", "mid", "senior", "staff", "principal", "lead", "manager", "director"]
PortalVendor = Literal[
    "workday", "greenhouse", "lever", "ashby", "icims", "taleo", "smartrecruiters",
    "successfactors", "oracle", "mygreenhouse", "other",
]

Short = Annotated[str, Field(min_length=1, max_length=100)]
Name = Annotated[str, Field(max_length=100)]
# `global`, or `company:<key>` for an answer that only applies to one employer.
Scope = Annotated[str, Field(max_length=140, pattern=r"^(global|company:[a-z0-9][a-z0-9._-]{0,130})$")]
QuestionKey = Annotated[str, Field(min_length=1, max_length=120, pattern=r"^[a-z0-9][a-z0-9_:.-]{0,119}$")]


# --- profile ------------------------------------------------------------------


class SkillItem(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=80)]
    years: Optional[Annotated[float, Field(ge=0, le=60)]] = None
    level: Optional[Literal["familiar", "proficient", "expert"]] = None


class LinkItem(BaseModel):
    label: Annotated[str, Field(min_length=1, max_length=40)]
    url: HttpUrl


class NarrativeAnchor(BaseModel):
    domain_trigger: Annotated[str, Field(min_length=1, max_length=50)]
    pain_point: Annotated[str, Field(min_length=1, max_length=300)]
    proof_points: Annotated[str, Field(min_length=1, max_length=1000)]


def _check_timezone(value: Optional[str]) -> Optional[str]:
    if value is None:
        return value
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("not a known IANA time zone") from None
    return value


class ProfileFields(BaseModel):
    """The editable profile, every field optional so PUT can send a subset."""

    legal_first_name: Optional[Name] = None
    legal_middle_name: Optional[Name] = None
    legal_last_name: Optional[Name] = None
    preferred_name: Optional[Name] = None
    contact_email: Optional[EmailStr] = None
    phone_e164: Optional[Annotated[str, Field(pattern=r"^\+[1-9][0-9]{6,14}$")]] = None
    city: Optional[Name] = None
    region: Optional[Name] = None
    postal_code: Optional[Annotated[str, Field(max_length=20)]] = None
    country: Optional[Annotated[str, Field(pattern=r"^[A-Z]{2}$")]] = None
    links: Optional[Annotated[list[LinkItem], Field(max_length=10)]] = None
    current_employer: Optional[Annotated[str, Field(max_length=200)]] = None
    current_title: Optional[Annotated[str, Field(max_length=200)]] = None
    apply_mode: Optional[ApplyMode] = None
    auto_min_fit_score: Optional[Annotated[int, Field(ge=0, le=100)]] = None
    default_rewrite_level: Optional[RewriteLevel] = None
    cover_letter_mode: Optional[Literal["off", "when_required", "always"]] = None
    pace_max_per_day: Optional[Annotated[int, Field(ge=1, le=25)]] = None
    pace_min_interval_minutes: Optional[Annotated[int, Field(ge=15, le=1440)]] = None
    pace_active_start_min: Optional[Annotated[int, Field(ge=0, le=1380)]] = None
    pace_active_end_min: Optional[Annotated[int, Field(ge=60, le=1440)]] = None
    pace_timezone: Optional[Annotated[str, Field(max_length=64)]] = None
    pace_active_days: Optional[Annotated[int, Field(ge=1, le=127)]] = None
    per_company_cap_30d: Optional[Annotated[int, Field(ge=1, le=5)]] = None
    max_open_per_company: Optional[Annotated[int, Field(ge=1, le=10)]] = None
    max_ready_backlog: Optional[Annotated[int, Field(ge=1, le=100)]] = None
    ai_daily_budget_usd: Optional[Annotated[Decimal, Field(ge=5, le=100, max_digits=6, decimal_places=2)]] = None
    ghost_after_days: Optional[Annotated[int, Field(ge=7, le=180)]] = None
    regions: Optional[Annotated[list[Annotated[str, Field(min_length=2, max_length=8)]], Field(max_length=20)]] = None
    skills_inventory: Optional[Annotated[list[SkillItem], Field(max_length=200)]] = None
    narrative_anchors: Optional[Annotated[list[NarrativeAnchor], Field(max_length=20)]] = None
    use_plus_alias: Optional[bool] = None
    job_checking_enabled: Optional[bool] = None
    jobs_per_day_searches: Optional[Annotated[int, Field(ge=1, le=50)]] = None
    # 0 turns alert capture off; alert mail is still read for status.
    jobs_per_day_alerts: Optional[Annotated[int, Field(ge=0, le=50)]] = None
    auto_enrich_enabled: Optional[bool] = None
    enrich_batch_size: Optional[Annotated[int, Field(ge=1, le=50)]] = None
    enrich_retry_minutes: Optional[Annotated[int, Field(ge=15, le=1440)]] = None
    follow_up_after_days: Optional[Annotated[int, Field(ge=1, le=60)]] = None
    parse_max_tokens: Optional[Annotated[int, Field(ge=1000, le=32000)]] = None
    tailor_max_tokens: Optional[Annotated[int, Field(ge=1000, le=32000)]] = None
    preferred_format: Optional[Literal["pdf", "docx"]] = None

    _tz = field_validator("pace_timezone")(lambda cls, v: _check_timezone(v))

    @model_validator(mode="after")
    def _window(self):
        start, end = self.pace_active_start_min, self.pace_active_end_min
        if start is not None and end is not None and start >= end:
            raise ValueError("pace_active_start_min must be before pace_active_end_min")
        return self


class ProfileIn(ProfileFields):
    # Required, with a step-up, to turn an automatic mode on (R60). Not stored
    # as itself: an unlock records `automation_terms_ack_at`.
    automation_terms_ack: bool = False


class ProfileOut(BaseModel):
    legal_first_name: Optional[str]
    legal_middle_name: Optional[str]
    legal_last_name: Optional[str]
    preferred_name: Optional[str]
    contact_email: str
    phone_e164: Optional[str]
    city: Optional[str]
    region: Optional[str]
    postal_code: Optional[str]
    country: Optional[str]
    links: list[LinkItem]
    current_employer: Optional[str]
    current_title: Optional[str]
    apply_mode: ApplyMode
    auto_min_fit_score: int
    default_rewrite_level: int
    cover_letter_mode: str
    pace_max_per_day: int
    pace_min_interval_minutes: int
    pace_active_start_min: int
    pace_active_end_min: int
    pace_timezone: str
    pace_active_days: int
    per_company_cap_30d: int
    max_open_per_company: int
    max_ready_backlog: int
    ai_daily_budget_usd: Decimal
    ai_daily_budget_ceiling_usd: Decimal
    ghost_after_days: int
    regions: list[str]
    skills_inventory: list[SkillItem]
    narrative_anchors: Optional[list[NarrativeAnchor]] = None
    use_plus_alias: bool
    job_checking_enabled: bool = True
    jobs_per_day_searches: int = 10
    jobs_per_day_alerts: int = 10
    auto_enrich_enabled: bool = False
    enrich_batch_size: int = 20
    enrich_retry_minutes: int = 60
    paused_at: Optional[datetime]
    paused_reason: Optional[str]
    follow_up_after_days: int = 7
    auto_mode_confirmed_at: Optional[datetime] = None
    warmup_remaining: int = 0
    parse_max_tokens: Optional[int] = None
    tailor_max_tokens: Optional[int] = None
    preferred_format: Literal["pdf", "docx"] = "pdf"
    # The modes this deployment can run: all six with the Phase-2 worker, else
    # the auto modes are refused with 409 `phase_unavailable` and shown disabled.
    available_modes: list[ApplyMode]


# --- catalog and answers ----------------------------------------------------------


class CatalogQuestion(BaseModel):
    key: str
    category: str
    typical_phrasings: list[str]
    answer_type: str
    sensitivity: Literal["standard", "personal", "special_category"]
    voluntary: bool
    truth_critical: bool
    ai_may_draft: bool
    default_mode: AnswerMode
    options: Optional[list[str]] = None
    regions: list[str]
    notes: Optional[str] = None
    core: bool = False


class CatalogOut(BaseModel):
    version: str
    count: int
    regions: list[str]
    questions: list[CatalogQuestion]


class AnswerIn(BaseModel):
    scope: Scope = "global"
    answer_mode: AnswerMode
    value: Any = None
    value_kind: Literal["text", "boolean", "select", "multi_select", "number", "date", "json"] = "text"
    # For a question that is not in the catalog (key `custom:<slug>`).
    question_text: Optional[Annotated[str, Field(max_length=1000)]] = None
    question_options: Optional[Annotated[list[Annotated[str, Field(max_length=200)]], Field(max_length=100)]] = None
    # A custom answer can be marked special (sealed); a catalog special-category
    # question is always special whatever this says.
    special: bool = False

    @model_validator(mode="after")
    def _value_rules(self):
        import json

        if self.answer_mode == "saved" and self.value is None:
            raise ValueError("a saved answer needs a value")
        if len(json.dumps(self.value, default=str)) > 10_000:
            raise ValueError("value is too large")
        return self


class AnswerOut(BaseModel):
    question_key: str
    scope: str
    answer_mode: AnswerMode
    sensitivity: Literal["normal", "special"]
    value_kind: str
    # Special values are returned to their owner only; the UI masks them.
    value: Any = None
    question_text: Optional[str]
    source: str
    use_count: int
    last_used_at: Optional[datetime]
    updated_at: Optional[datetime]


class AnswersOut(BaseModel):
    items: list[AnswerOut]


# --- documents ----------------------------------------------------------------


class DocumentApplicationSummary(BaseModel):
    id: UUID
    title: Optional[str] = None
    company: Optional[str] = None
    status: str


class DocumentOut(BaseModel):
    id: UUID
    kind: str
    label: Optional[str]
    parent_id: Optional[UUID]
    mime: str
    filename: str
    size_bytes: int
    sha256: str
    rewrite_level: Optional[int]
    active: bool
    active_since: Optional[datetime]
    archived_at: Optional[datetime]
    locked_at: Optional[datetime]
    parsed: bool
    created_at: Optional[datetime]
    target_title: Optional[str] = None


DeleteBlocked = Literal["kept_as_record", "has_kept_copies"]


class DocumentListItem(DocumentOut):
    """A document as `GET /hunter/documents` lists it (R32). `deletable` and
    `delete_blocked` come from the same `delete_blocker()` DELETE uses."""

    # Tailored copies: the application that sent it, else the one using it.
    application: Optional[DocumentApplicationSummary] = None
    # Tailored copies only: `sent` is some application's submitted document,
    # `approved` is locked or pinned by an approval, `draft` is neither.
    state: Optional[Literal["draft", "approved", "sent"]] = None
    # Masters: how many tailored copies were made from it.
    tailored_count: int = 0
    deletable: bool
    delete_blocked: Optional[DeleteBlocked] = None


class DocumentsOut(BaseModel):
    items: list[DocumentListItem]


class DocumentUpdateIn(BaseModel):
    # Stripped before the length check, so a whitespace-only label is a 422.
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class TargetTitleUpdateIn(BaseModel):
    target_title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


# --- searches -----------------------------------------------------------------


MAX_SEARCH_BOARDS = 50
# A board token as the vendor's own URLs carry it: Greenhouse and Lever slugs,
# an Ashby organisation name. Letters, digits, `-` and `_` only - no slash, dot,
# scheme or query - so a token can only ever name a path segment on the
# vendor's fixed API host.
BOARD_TOKEN_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$"


class SearchBoard(BaseModel):
    """A public job board a search polls (R77)."""

    ats: Literal["greenhouse", "lever", "ashby"]
    token: Annotated[str, Field(min_length=1, max_length=100, pattern=BOARD_TOKEN_PATTERN)]
    # Greenhouse and Lever run an EU instance; Ashby has one.
    region: Literal["global", "eu"] = "global"

    @model_validator(mode="after")
    def _region_fits(self):
        if self.ats in ("greenhouse", "ashby") and self.region != "global":
            # Only Lever's list API has a regional host on the allowlist (R77).
            raise ValueError(f"{self.ats} has no regional boards")
        if self.ats in ("greenhouse", "lever"):
            # Their slugs are case-insensitive; one spelling keeps one board row.
            self.token = self.token.lower()
        return self


SearchScope = Literal["listed", "known", "all"]


class SearchCriteria(BaseModel):
    roles: Annotated[list[Annotated[str, Field(min_length=1, max_length=100)]], Field(max_length=20)] = []
    keywords: Annotated[list[Annotated[str, Field(min_length=1, max_length=60)]], Field(max_length=30)] = []
    exclude_keywords: Annotated[list[Annotated[str, Field(min_length=1, max_length=60)]], Field(max_length=30)] = []
    locations: Annotated[list[Annotated[str, Field(min_length=1, max_length=100)]], Field(max_length=20)] = []
    workplace_types: Annotated[list[Workplace], Field(max_length=3)] = []
    employment_types: Annotated[list[EmploymentType], Field(max_length=5)] = []
    seniority: Annotated[list[Seniority], Field(max_length=9)] = []
    min_salary: Optional[Annotated[int, Field(ge=0, le=10_000_000)]] = None
    salary_currency: Optional[Annotated[str, Field(pattern=r"^[A-Z]{3}$")]] = None
    # Version 2 (R77, R80). A version-1 row has none of these keys and parses
    # with the defaults.
    boards: Annotated[list[SearchBoard], Field(max_length=MAX_SEARCH_BOARDS)] = []
    hide_ghost: bool = True
    require_salary: bool = False
    # Phase 3 (R118), still criteria version 2: a defaulted key, so every
    # stored row parses unchanged. Filters only while sponsor data is loaded.
    require_sponsor: bool = False
    # Version 3 (spec 2026-10-28, R23): where the search looks. `listed` polls
    # only `boards`; `known` also every board the owner follows unmuted
    # (`user_boards`); `all` adds the board directory sweep (Phase C).
    scope: SearchScope = "known"
    # Phase D (spec 2026-10-28, R33), still criteria version 3: a defaulted
    # key. Also search the paid keyword-search API once a local day, while the
    # operator has it on.
    use_search_api: bool = False

    @model_validator(mode="before")
    @classmethod
    def _default_scope(cls, data):
        # A v1/v2 row has no `scope`: one that names boards keeps polling only
        # them, one that names none looks at the boards the owner follows.
        if isinstance(data, dict) and "scope" not in data:
            data = {**data, "scope": "listed" if data.get("boards") else "known"}
        return data

    @field_validator("boards")
    @classmethod
    def _distinct_boards(cls, value):
        seen, kept = set(), []
        for board in value:
            key = (board.ats, board.region, board.token.lower())
            if key not in seen:
                seen.add(key)
                kept.append(board)
        return kept


CRITERIA_VERSION = 3


class SearchIn(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=80)]
    criteria: SearchCriteria
    auto_queue: bool = False
    master_document_id: Optional[UUID] = None
    rewrite_level_override: Optional[RewriteLevel] = None
    apply_mode_override: Optional[ApplyMode] = None
    poll_interval_minutes: Annotated[int, Field(ge=60, le=1440)] = 360
    max_new_per_day: Optional[Annotated[int, Field(ge=1, le=50)]] = None


class SearchPatch(BaseModel):
    name: Optional[Annotated[str, Field(min_length=1, max_length=80)]] = None
    criteria: Optional[SearchCriteria] = None
    auto_queue: Optional[bool] = None
    master_document_id: Optional[UUID] = None
    rewrite_level_override: Optional[RewriteLevel] = None
    apply_mode_override: Optional[ApplyMode] = None
    poll_interval_minutes: Optional[Annotated[int, Field(ge=60, le=1440)]] = None
    max_new_per_day: Optional[Annotated[int, Field(ge=1, le=50)]] = None
    paused: Optional[bool] = None


class SearchOut(BaseModel):
    id: UUID
    name: str
    criteria: SearchCriteria
    auto_queue: bool
    master_document_id: Optional[UUID]
    rewrite_level_override: Optional[int]
    apply_mode_override: Optional[str]
    poll_interval_minutes: int
    max_new_per_day: Optional[int] = None
    last_matched_at: Optional[datetime]
    paused_at: Optional[datetime]
    created_at: Optional[datetime]


class SearchesOut(BaseModel):
    items: list[SearchOut]


# --- intake, postings, applications -----------------------------------------------


class LinkIn(BaseModel):
    url: HttpUrl
    title: Optional[Annotated[str, Field(max_length=300)]] = None
    text: Optional[Annotated[str, Field(max_length=200_000)]] = None
    apply_href: Optional[HttpUrl] = None
    via: Literal["paste", "share_target", "bookmarklet", "extension"]

    @field_validator("url", "apply_href")
    @classmethod
    def _web_only(cls, value):
        if value is not None and value.scheme not in ("http", "https"):
            raise ValueError("only http(s) links")
        return value


class LinkOut(BaseModel):
    created: bool
    application_id: UUID
    posting_id: UUID
    status: str
    block_reason: Optional[str]
    canonical_key: str
    target: str


class PostingOut(BaseModel):
    id: UUID
    canonical_key: str
    target: str
    source: str
    source_kind: Optional[str]
    title: Optional[str]
    company: Optional[str]
    locations: list[str]
    workplace_type: Optional[str]
    employment_type: Optional[str]
    salary_min: Optional[Decimal]
    salary_max: Optional[Decimal]
    salary_currency: Optional[str]
    shared_url: Optional[str]
    canonical_url: Optional[str]
    apply_url: Optional[str]
    resolution_state: str
    jd_source: Optional[str]
    has_jd: bool
    fit_score: Optional[int]
    fit_detail: Optional[dict[str, Any]]
    first_seen_at: Optional[datetime]
    # The employer match (spec 2026-10-28): what it found for a LinkedIn or
    # Indeed posting; the employer ATS it found (an aliased or `late` one);
    # and, on a posting the match made, where the job was first seen.
    employer_match_state: Optional[str] = None
    employer_target: Optional[str] = None
    found_on: Optional[str] = None


class PostingsOut(BaseModel):
    items: list[PostingOut]


class ApplicationSummary(BaseModel):
    id: UUID
    posting_id: UUID
    status: str
    status_changed_at: Optional[datetime]
    block_reason: Optional[str]
    target: str
    title: Optional[str]
    company: Optional[str]
    # The per-company key (caps, answers, contacts and sponsor lookups).
    company_key: Optional[str] = None
    # How the job entered the pipeline (`postings.source` / `.source_kind`).
    source: Optional[str] = None
    source_kind: Optional[str] = None
    # The employer match (spec 2026-10-28), as on `PostingOut`.
    employer_match_state: Optional[str] = None
    employer_target: Optional[str] = None
    found_on: Optional[str] = None
    apply_url: Optional[str]
    fit_score: Optional[int]
    rewrite_level: Optional[int]
    apply_mode_at_decision: Optional[str]
    submitted_at: Optional[datetime]
    # Derived at read time: submitted, no response, older than ghost_after_days.
    ghosted: bool
    version: int
    # The board's "Move to" menu (R82): computed from the status, never a
    # move that approves, schedules or submits.
    allowed_moves: list[str] = Field(default_factory=list)


class ApplicationsOut(BaseModel):
    items: list[ApplicationSummary]
    counts: dict[str, int]


class DiffItem(BaseModel):
    section: str
    section_label: Optional[str] = None
    bullet_id: Optional[str]
    kind: Literal["kept", "reworded", "added", "removed"]
    text: str
    master_text: Optional[str] = None
    sources: list[str] = []
    flags: list[str] = []


class UnverifiedClaim(BaseModel):
    id: str
    bullet_id: Optional[str]
    text: str
    reason: str


class PackageOut(BaseModel):
    document_id: UUID
    filename: str
    sha256: str
    rewrite_level: int
    package_sha256: str
    diff: list[DiffItem]
    unverified_claims: list[UnverifiedClaim]
    verification: dict[str, Any]
    target_title: Optional[str] = None


class PlannedAnswer(BaseModel):
    question_key: str
    question_text: str
    # saved | company | catalog_default | ask | ai_draft
    source: str
    answer_mode: AnswerMode
    sensitivity: Literal["normal", "special"]
    # Never filled for a special answer: the UI fetches it from GET /answers
    # when the user clicks to unmask.
    value: Any = None
    masked: bool
    required: bool


class ApplicationEventOut(BaseModel):
    id: int
    event_type: str
    from_status: Optional[str]
    to_status: Optional[str]
    actor: str
    reason_code: Optional[str]
    created_at: Optional[datetime]
    # Set for `auto_approved` only: under `autonomous` it carries
    # `autonomous` and the `unconfirmed_claims` sent (R3).
    details: Optional[dict[str, Any]] = None


class ApplicationNoteDraft(BaseModel):
    text: str = Field(max_length=1000)
    char_count: int
    sentence_count: int


class LinkedInDMDraft(BaseModel):
    text: str = Field(max_length=2000)
    word_count: int


class ColdEmailDraft(BaseModel):
    subject: str = Field(max_length=200)
    body: str = Field(max_length=5000)
    word_count: int
    bullets: list[str] = Field(default_factory=list, max_length=10)


class OutreachDrafts(BaseModel):
    application_note: ApplicationNoteDraft
    linkedin_dm: LinkedInDMDraft
    cold_email: ColdEmailDraft
    generated_at: datetime


class ApplicationDetailOut(BaseModel):
    application: ApplicationSummary
    posting: PostingOut
    notes: Optional[str]
    approved_at: Optional[datetime]
    submitted_document_id: Optional[UUID]
    package: Optional[PackageOut]
    answers_plan: list[PlannedAnswer]
    outreach_drafts: Optional[OutreachDrafts] = None
    events: list[ApplicationEventOut]
    # What the UI may offer next: tailor, approve, applied, outcome, skip,
    # unschedule, resolve_uncertain.
    allowed_actions: list[str]
    allowed_outcomes: list[str] = Field(default_factory=list)
    # Who submits (`user`, `form_bot`, `portal_bot`) and, once scheduled, when.
    executor: str = "user"
    scheduled_at: Optional[datetime] = None


class TailorIn(BaseModel):
    rewrite_level: Optional[RewriteLevel] = None
    master_document_id: Optional[UUID] = None
    # Pasted job description, for a posting Hunter could not fetch.
    jd_text: Optional[Annotated[str, Field(min_length=50, max_length=200_000)]] = None
    version: Optional[int] = None


class ApproveIn(BaseModel):
    package_sha256: Annotated[str, Field(min_length=64, max_length=64)]
    accepted_claims: Annotated[list[Annotated[str, Field(max_length=64)]], Field(max_length=200)] = Field(
        default_factory=list
    )
    version: Optional[int] = None


class EmployerSwitchIn(BaseModel):
    # The version the user saw (spec 2026-10-28, R14); a stale one is 409.
    version: int


class AppliedIn(BaseModel):
    version: Optional[int] = None
    note: Optional[Annotated[str, Field(max_length=500)]] = None


class OutcomeIn(BaseModel):
    outcome: Outcome
    version: Optional[int] = None
    note: Optional[Annotated[str, Field(max_length=500)]] = None


class SkipIn(BaseModel):
    reason: Optional[Annotated[str, Field(max_length=200)]] = None
    version: Optional[int] = None


class BulkSkipIn(BaseModel):
    application_ids: list[UUID] = Field(min_length=1, max_length=100)
    reason: Optional[Annotated[str, Field(max_length=200)]] = None


class BulkSkipOut(BaseModel):
    skipped_ids: list[UUID]
    count: int


# --- step-up and vault ---------------------------------------------------------------


class StepUpIn(BaseModel):
    password: Annotated[str, Field(min_length=1, max_length=256)]
    code: Optional[Annotated[str, Field(pattern=r"^\d{6}$")]] = None


class StepUpOut(BaseModel):
    step_up_expires_at: datetime
    max_age_seconds: int


class PortalAccountIn(BaseModel):
    mode: Literal["import", "generate"]
    vendor: PortalVendor
    login_url: HttpUrl
    login_email: EmailStr
    username: Optional[Annotated[str, Field(max_length=255)]] = None
    company_name: Optional[Annotated[str, Field(max_length=200)]] = None
    password: Optional[Annotated[str, Field(min_length=1, max_length=256)]] = None

    @model_validator(mode="after")
    def _password_matches_mode(self):
        if self.login_url.scheme != "https":
            raise ValueError("login_url must be https")
        # An email-code portal (Oracle, MyGreenhouse) signs in with a mailed
        # code, so its imported account may carry no password (R92).
        if self.mode == "import" and not self.password and not portal_vendors.signs_in_by_mail(self.vendor):
            raise ValueError("an imported account needs its password")
        if self.mode == "generate" and self.password:
            raise ValueError("a generated account must not carry a password")
        return self


class RotateIn(BaseModel):
    mode: Literal["import", "generate"]
    password: Optional[Annotated[str, Field(min_length=1, max_length=256)]] = None

    @model_validator(mode="after")
    def _password_matches_mode(self):
        if (self.mode == "import") != bool(self.password):
            raise ValueError("import needs a password; generate must not carry one")
        return self


class PortalAccountOut(BaseModel):
    id: UUID
    vendor: str
    company_name: Optional[str]
    tenant_host: Optional[str]
    login_url: Optional[str]
    login_email: str
    username: Optional[str]
    origin: str
    state: str
    auth_kind: str
    rotation_recommended: bool
    has_password: bool
    secret_version: Optional[int]
    created_at: Optional[datetime]
    last_login_at: Optional[datetime]
    purged_at: Optional[datetime]
    # Phase 2 (R72, R74): whether the worker may sign in, and the portal status checks.
    bot_access_enabled: bool = False
    status_checks_enabled: bool = False
    last_status_check_at: Optional[datetime] = None
    next_status_check_at: Optional[datetime] = None


class PortalAccountsOut(BaseModel):
    items: list[PortalAccountOut]
    # Stated on the vault screen before anything is stored (spec §5).
    operator_access_notice: str


class PortalAccountCreatedOut(BaseModel):
    account: PortalAccountOut
    # Returned once, for `generate`, so the user can set it on the portal.
    generated_password: Optional[str] = None


class RevealOut(BaseModel):
    login_url: str
    login_email: str
    username: Optional[str]
    password: str


# --- mail -------------------------------------------------------------------------


class MailStatusOut(BaseModel):
    connected: bool
    provider: Optional[str]
    address: Optional[str]
    state: Optional[str]
    inbound_address: Optional[str]
    scopes_granted: Optional[str]
    last_sync_at: Optional[datetime]
    last_success_at: Optional[datetime]
    last_error_code: Optional[str]
    providers_available: dict[str, bool]
    imap_allowed_hosts: list[str]
    operator_access_notice: str
    # Additive (R75), absent for Phase-1 clients that do not read them: whether
    # disconnecting also revokes the grant at the provider (Google: yes;
    # Microsoft: no - it has no per-app revoke), and what to tell the user.
    provider_revoked_on_disconnect: Optional[bool] = None
    disconnect_notice: Optional[str] = None


class GoogleStartOut(BaseModel):
    auth_url: str


class MicrosoftStartOut(BaseModel):
    auth_url: str


class ImapIn(BaseModel):
    host: Annotated[str, Field(min_length=3, max_length=255)]
    port: Annotated[int, Field(ge=1, le=65535)] = 993
    username: Annotated[str, Field(min_length=1, max_length=255)]
    app_password: Annotated[str, Field(min_length=1, max_length=256)]


class ForwardOut(BaseModel):
    inbound_address: str


class MailMessageOut(BaseModel):
    id: UUID
    received_at: Optional[datetime]
    from_domain: Optional[str]
    subject_redacted: Optional[str]
    message_class: str
    class_source: str
    confidence: Optional[Decimal]
    application_id: Optional[UUID]
    dkim_aligned: bool
    excerpt_redacted: Optional[str]


class MailMessagesOut(BaseModel):
    items: list[MailMessageOut]


class SuggestionOut(BaseModel):
    id: UUID
    application_id: UUID
    title: Optional[str]
    company: Optional[str]
    source: str
    from_state: Optional[str]
    to_state: str
    confidence: Optional[Decimal]
    rule_id: Optional[str]
    status: str
    created_at: Optional[datetime]
    decided_at: Optional[datetime]


class SuggestionsOut(BaseModel):
    items: list[SuggestionOut]


# --- metrics -----------------------------------------------------------------------


class FunnelOut(BaseModel):
    tailored: int
    submitted: int
    responded: int
    interviewing: int
    offer: int
    rejected: int
    ghosted: int


class RateRow(BaseModel):
    key: str
    submitted: int
    responded: int
    response_rate: float
    # `by_master_variant` only: the resume's label, else its filename, else
    # "Deleted resume". `key` stays the master's id.
    label: Optional[str] = None


class MetricsOut(BaseModel):
    days: int
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    funnel: FunnelOut
    response_rate: float
    by_apply_mode: list[RateRow]
    by_rewrite_level: list[RateRow]
    by_source: list[RateRow]
    by_master_variant: list[RateRow]


# --- setup -------------------------------------------------------------------------


ProfileField = Literal["legal_first_name", "legal_last_name", "contact_email", "phone_e164", "country", "regions"]


class ActiveResumeOut(BaseModel):
    id: UUID
    # The label, else the filename.
    name: str


class CoreAnswersOut(BaseModel):
    answered: int
    total: int
    # Unanswered core keys for the profile's regions, in catalog order.
    missing: list[str]


class MailSetupOut(BaseModel):
    connected: bool
    state: Optional[str] = None
    provider: Optional[str] = None


class SetupOut(BaseModel):
    """`GET /hunter/setup` (R33). Read-only: it never creates the profile."""

    profile_ready: bool
    profile_missing: list[ProfileField]
    active_resume: Optional[ActiveResumeOut] = None
    # Non-archived masters.
    resumes: int
    core_answers: CoreAnswersOut
    mail: MailSetupOut
    applications: int
    # Profile, a default resume, every core answer and a first job; mail is optional.
    complete: bool


# --- enrichment --------------------------------------------------------------------


class EnrichIn(BaseModel):
    application_id: Optional[UUID] = None
    limit: Optional[Annotated[int, Field(ge=1, le=50)]] = None


class EnrichOut(BaseModel):
    processed: int
    enriched: int
    failed: int
    message: str
    throttled: bool = False


# --- fetch JD ----------------------------------------------------------------------


class FetchJdOut(BaseModel):
    status: Literal["ok", "blocked"]
    reason: Optional[str] = None
    message: Optional[str] = None
    jd_text: Optional[str] = None
    jd_source: Optional[str] = None
    fit_score: Optional[int] = None

