"""`hunter.searches`, `hunter.boards`, `hunter.board_imports`,
`hunter.search_api_usage` and `hunter.postings`: where jobs come from."""

import sqlalchemy as sa
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
)

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    APPLY_MODES,
    BOARD_ATS,
    BOARD_IMPORT_SOURCES,
    BOARD_ORIGINS,
    COMPANY_LOOKUP_STATUSES,
    EMPLOYER_MATCH_STATES,
    JSONType,
    TARGETS,
    TimestampMixin,
    hunter_table,
    in_list,
    owned_fk,
    owner_key,
    user_fk,
    uuid_pk,
)


class HunterSearch(TimestampMixin, Base):
    """A saved search. Phase 1 stores the criteria and uses them for fit
    scoring; polling boards against them is Phase 2."""

    __tablename__ = "searches"

    id = uuid_pk()
    user_id = user_fk()
    name = Column(String(80), nullable=False)
    criteria = Column(JSONType, nullable=False)
    criteria_version = Column(SmallInteger, nullable=False, default=1, server_default=sa.text("1"))
    auto_queue = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    master_document_id = Column(sa.UUID(as_uuid=True), nullable=True)
    rewrite_level_override = Column(SmallInteger, nullable=True)
    apply_mode_override = Column(String(24), nullable=True)
    poll_interval_minutes = Column(Integer, nullable=False, default=360, server_default=sa.text("360"))
    # New postings this search may create per local day; NULL = only the profile cap.
    max_new_per_day = Column(Integer, nullable=True)
    last_matched_at = Column(DateTime(timezone=True), nullable=True)
    paused_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("user_id", "name", name="uq_hunter_searches_user_name"),
        owner_key("searches"),
        owned_fk("searches", "master_document_id", "documents", required=False),
        CheckConstraint(
            "poll_interval_minutes BETWEEN 60 AND 1440", name="ck_hunter_searches_poll_interval"
        ),
        CheckConstraint(
            "rewrite_level_override IS NULL OR rewrite_level_override BETWEEN 0 AND 3",
            name="ck_hunter_searches_rewrite_level",
        ),
        CheckConstraint(
            "apply_mode_override IS NULL OR " + in_list("apply_mode_override", APPLY_MODES),
            name="ck_hunter_searches_apply_mode",
        ),
        CheckConstraint(
            "max_new_per_day IS NULL OR max_new_per_day BETWEEN 1 AND 50",
            name="ck_hunter_searches_max_new_per_day",
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterBoard(TimestampMixin, Base):
    """A public Greenhouse, Lever or Ashby job board. Shared by every user, so
    it is the one Hunter table with no `user_id`: polling a board once serves
    everybody whose searches name it."""

    __tablename__ = "boards"

    id = uuid_pk()
    ats = Column(String(16), nullable=False)
    region = Column(String(8), nullable=False, default="global", server_default="global")
    board_token = Column(String(200), nullable=False)
    company_name = Column(String(200), nullable=True)
    company_key = Column(String(200), nullable=True)
    etag = Column(String(255), nullable=True)
    last_modified = Column(String(64), nullable=True)
    next_poll_at = Column(DateTime(timezone=True), nullable=True)
    last_polled_at = Column(DateTime(timezone=True), nullable=True)
    last_http_status = Column(SmallInteger, nullable=True)
    consecutive_failures = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    disabled_at = Column(DateTime(timezone=True), nullable=True)
    lease_until = Column(DateTime(timezone=True), nullable=True)
    # How the board first became known (`BOARD_ORIGINS`); NULL for rows older
    # than the employer match (spec 2026-10-28, revision A).
    origin = Column(String(16), nullable=True)
    # A Workday board (spec 2026-10-28, R26): `board_token` is the tenant,
    # `site` the career site and `host` the `{tenant}.wdN.myworkdayjobs.com`
    # (or `wdN.myworkdaysite.com`) host its search is POSTed to. NULL for the
    # form vendors, whose host follows from `ats` and `region`.
    host = Column(String(253), nullable=True)
    site = Column(String(100), nullable=True)

    __table_args__ = (
        # One row per board: a form vendor's by (ats, region, token), a
        # Workday career site's by (ats, tenant, site) (revision B).
        Index(
            "uq_hunter_boards_ats_region_token_unsited",
            "ats",
            "region",
            "board_token",
            unique=True,
            postgresql_where=sa.text("site IS NULL"),
            sqlite_where=sa.text("site IS NULL"),
        ),
        Index(
            "uq_hunter_boards_ats_token_site",
            "ats",
            "board_token",
            "site",
            unique=True,
            postgresql_where=sa.text("site IS NOT NULL"),
            sqlite_where=sa.text("site IS NOT NULL"),
        ),
        Index(
            "ix_hunter_boards_next_poll",
            "next_poll_at",
            postgresql_where=sa.text("disabled_at IS NULL"),
            sqlite_where=sa.text("disabled_at IS NULL"),
        ),
        # The directory sweep's lease query, oldest poll first (R32, revision C).
        Index(
            "ix_hunter_boards_directory",
            "last_polled_at",
            postgresql_where=sa.text("origin = 'directory' AND disabled_at IS NULL"),
            sqlite_where=sa.text("origin = 'directory' AND disabled_at IS NULL"),
        ),
        CheckConstraint(in_list("ats", BOARD_ATS), name="ck_hunter_boards_ats"),
        {"schema": HUNTER_SCHEMA},
    )


class HunterBoardImport(TimestampMixin, Base):
    """One directory import run (spec 2026-10-28, R31). Global, like `boards`;
    every run adds a row, so a re-run of the same file is on record too."""

    __tablename__ = "board_imports"

    id = uuid_pk()
    source = Column(String(12), nullable=False)
    filename = Column(String(255), nullable=False)
    sha256 = Column(sa.CHAR(64), nullable=False)
    rows_read = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    boards_added = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    boards_seen = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    imported_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())

    __table_args__ = (
        CheckConstraint(in_list("source", BOARD_IMPORT_SOURCES), name="ck_hunter_board_imports_source"),
        {"schema": HUNTER_SCHEMA},
    )


class HunterPosting(TimestampMixin, Base):
    """One job, as this user found it. `canonical_key` is what makes a second
    share of the same job land on the existing row (`services/hunter/links.py`).
    """

    __tablename__ = "postings"

    id = uuid_pk()
    user_id = user_fk()
    canonical_key = Column(String(300), nullable=False)
    duplicate_of_id = Column(sa.UUID(as_uuid=True), nullable=True)
    # link | board | search | mail_alert
    source = Column(String(24), nullable=False)
    # paste | share_target | bookmarklet | extension | board_poll | job_alert
    source_kind = Column(String(24), nullable=True)
    search_id = Column(sa.UUID(as_uuid=True), nullable=True)
    board_id = Column(
        sa.UUID(as_uuid=True),
        ForeignKey(f"{hunter_table('boards')}.id", ondelete="SET NULL", name="fk_hunter_postings_board_id"),
        nullable=True,
    )
    target = Column(String(16), nullable=False)
    external_id = Column(String(200), nullable=True)
    shared_url = Column(String(2048), nullable=True)
    canonical_url = Column(String(2048), nullable=True)
    apply_url = Column(String(2048), nullable=True)
    resolved_ats_url = Column(String(2048), nullable=True)
    # unresolved | resolved | unresolvable | not_fetched
    resolution_state = Column(String(24), nullable=False, default="unresolved", server_default="unresolved")
    title = Column(String(300), nullable=True)
    company = Column(String(200), nullable=True)
    company_key = Column(String(200), nullable=True)
    locations = Column(JSONType, nullable=True)
    # remote | hybrid | onsite | unknown
    workplace_type = Column(String(16), nullable=True)
    employment_type = Column(String(24), nullable=True)
    salary_min = Column(Numeric(12, 2), nullable=True)
    salary_max = Column(Numeric(12, 2), nullable=True)
    salary_currency = Column(String(3), nullable=True)
    posted_at = Column(DateTime(timezone=True), nullable=True)
    first_seen_at = Column(DateTime(timezone=True), nullable=True)
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    closed_at = Column(DateTime(timezone=True), nullable=True)
    jd_text = Column(Text, nullable=True)
    jd_sha256 = Column(String(64), nullable=True)
    # user_text | ats_api | page | mail
    jd_source = Column(String(16), nullable=True)
    jd_fetched_at = Column(DateTime(timezone=True), nullable=True)
    extracted = Column(JSONType, nullable=True)
    form_schema = Column(JSONType, nullable=True)
    form_schema_sha256 = Column(String(64), nullable=True)
    fit_score = Column(SmallInteger, nullable=True)
    fit_detail = Column(JSONType, nullable=True)
    # Phase 2 ghost-job score, 0-100, and the reasons behind it (R80).
    ghost_score = Column(SmallInteger, nullable=True)
    ghost_reasons = Column(JSONType, nullable=True)
    source_message_id = Column(sa.UUID(as_uuid=True), nullable=True)
    # Employer match (spec 2026-10-28, R8-R12): whether this LinkedIn or Indeed
    # posting was found on the employer's own ATS, how often it was looked
    # for, and - for an application already past tailoring - the twin it has.
    employer_match_state = Column(
        String(16), nullable=False, default="unchecked", server_default="unchecked"
    )
    employer_checked_at = Column(DateTime(timezone=True), nullable=True)
    employer_checks = Column(SmallInteger, nullable=False, default=0, server_default=sa.text("0"))
    employer_twin = Column(JSONType, nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("user_id", "canonical_key", name="uq_hunter_postings_user_key"),
        owner_key("postings"),
        owned_fk("postings", "duplicate_of_id", "postings", required=False),
        owned_fk("postings", "search_id", "searches", required=False),
        # postings -> mail_messages -> applications -> postings is a cycle, so
        # this one is added after both tables exist.
        sa.ForeignKeyConstraint(
            ["source_message_id", "user_id"],
            [f"{hunter_table('mail_messages')}.id", f"{hunter_table('mail_messages')}.user_id"],
            name="fk_hunter_postings_source_message_id",
            use_alter=True,
        ),
        Index("ix_hunter_postings_board_external", "board_id", "external_id"),
        CheckConstraint(in_list("target", TARGETS), name="ck_hunter_postings_target"),
        CheckConstraint(
            "fit_score IS NULL OR fit_score BETWEEN 0 AND 100", name="ck_hunter_postings_fit_score"
        ),
        CheckConstraint(
            "ghost_score IS NULL OR ghost_score BETWEEN 0 AND 100", name="ck_hunter_postings_ghost_score"
        ),
        CheckConstraint(
            "jd_text IS NULL OR length(jd_text) <= 200000", name="ck_hunter_postings_jd_length"
        ),
        CheckConstraint(
            in_list("employer_match_state", EMPLOYER_MATCH_STATES), name="ck_hunter_postings_employer_match_state"
        ),
        # The match pass's selection (R8): the few LinkedIn/Indeed postings not
        # yet aliased, oldest first per state.
        Index(
            "ix_hunter_postings_employer_match",
            "employer_match_state",
            "created_at",
            postgresql_where=sa.text("target IN ('linkedin', 'indeed') AND duplicate_of_id IS NULL"),
            sqlite_where=sa.text("target IN ('linkedin', 'indeed') AND duplicate_of_id IS NULL"),
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterUserBoard(TimestampMixin, Base):
    """A board a user is known to care about: harvested from a job they saw,
    found from a company name, or named by a search (spec 2026-10-28, R1).
    The employer match reads these first, before asking the resolver."""

    __tablename__ = "user_boards"

    id = uuid_pk()
    user_id = user_fk()
    board_id = Column(
        sa.UUID(as_uuid=True),
        ForeignKey(f"{hunter_table('boards')}.id", ondelete="CASCADE", name="fk_hunter_user_boards_board_id"),
        nullable=False,
    )
    origin = Column(String(16), nullable=False)
    muted_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("user_id", "board_id", name="uq_hunter_user_boards_user_board"),
        owner_key("user_boards"),
        Index(
            "ix_hunter_user_boards_board",
            "board_id",
            postgresql_where=sa.text("muted_at IS NULL"),
            sqlite_where=sa.text("muted_at IS NULL"),
        ),
        CheckConstraint(in_list("origin", BOARD_ORIGINS), name="ck_hunter_user_boards_origin"),
        {"schema": HUNTER_SCHEMA},
    )


class HunterSearchAPIUsage(Base):
    """Calls made to a paid keyword-search provider on one UTC day (spec
    2026-10-28, R33). Global: the daily cap is the operator's, across all
    users. A call is counted here before it is sent."""

    __tablename__ = "search_api_usage"

    provider = Column(String(16), primary_key=True)
    day = Column(sa.Date, primary_key=True)
    calls = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))

    __table_args__ = ({"schema": HUNTER_SCHEMA},)


class HunterCompanyLookup(TimestampMixin, Base):
    """The resolver's cached answer for one company key (R4). Global, like
    `boards`: which boards a company name probes to is the same for everyone."""

    __tablename__ = "company_lookups"

    company_key = Column(String(200), primary_key=True)
    status = Column(String(8), nullable=False)
    boards = Column(JSONType, nullable=True)
    probes = Column(SmallInteger, nullable=False, default=0, server_default=sa.text("0"))
    checked_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint(in_list("status", COMPANY_LOOKUP_STATUSES), name="ck_hunter_company_lookups_status"),
        {"schema": HUNTER_SCHEMA},
    )
