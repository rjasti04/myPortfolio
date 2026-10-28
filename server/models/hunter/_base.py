"""Shared column shapes for the `hunter` schema (ADR-027).

Every Hunter table lives in `HUNTER_SCHEMA`. Names are written out in full -
`uq_hunter_<table>_...`, `ix_hunter_<table>_...` - because index names are
per-schema in PostgreSQL but global in SQLite, where the test suite maps the
schema onto the main database (`schema_translate_map`).

User-owned children reference their parent through `(parent_id, user_id)`, never
`parent_id` alone, so a background job holding the wrong user's id cannot
attach a row to someone else's parent: the database refuses the pair.
"""

import uuid

import sqlalchemy as sa
from sqlalchemy import Column, DateTime, ForeignKey, ForeignKeyConstraint, LargeBinary, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.types import JSON

from server.db.schemas import HUNTER_SCHEMA

# `none_as_null`: Python None is written as SQL NULL, not the JSON text `null`.
# The answers CHECK constraint (normal => value_json NOT NULL) depends on that
# distinction being real.
JSONType = JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql")


def hunter_table(name: str) -> str:
    """`hunter.<name>`, the target string a ForeignKey needs across schemas."""
    return f"{HUNTER_SCHEMA}.{name}"


def uuid_pk() -> Column:
    return Column(sa.UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def user_fk() -> Column:
    """`user_id` -> `public.users`. Deleting the account deletes the row.

    No `index=True`: every table that has one also has a composite index or
    unique constraint leading with `user_id`, and a single-column copy would
    only cost writes (`tests/backend/unit/test_schema_indexes.py`).
    """
    return Column(
        sa.UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )


def owned_fk(table: str, column: str, parent: str, *, required: bool) -> ForeignKeyConstraint:
    """Composite `(column, user_id) -> parent(id, user_id)`.

    Required parents cascade. Optional ones are NO ACTION: `SET NULL` on a
    composite key would null `user_id` too, and the column-list form of
    `SET NULL (col)` is PostgreSQL 15+ only and not portable to SQLite - so the
    owning service nulls the reference in the same transaction instead.
    """
    return ForeignKeyConstraint(
        [column, "user_id"],
        [f"{hunter_table(parent)}.id", f"{hunter_table(parent)}.user_id"],
        name=f"fk_hunter_{table}_{column}",
        ondelete="CASCADE" if required else None,
    )


def owner_key(table: str) -> sa.UniqueConstraint:
    """`UNIQUE(id, user_id)`, the target every composite FK above needs."""
    return sa.UniqueConstraint("id", "user_id", name=f"uq_hunter_{table}_id_user")


class TimestampMixin:
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


def _sealed_mixin(nullable: bool):
    """The KMS envelope columns (`server/services/hunter/vault_crypto.py`).

    `enc_context` is a copy kept for comparison only: on open the context is
    rebuilt from the row's own columns, so a ciphertext moved onto another
    user's, account's or version's row fails to decrypt.
    """

    class _Sealed:
        ciphertext = Column(LargeBinary, nullable=nullable)
        nonce = Column(LargeBinary, nullable=nullable)
        wrapped_dek = Column(LargeBinary, nullable=nullable)
        kms_key_arn = Column(String(255), nullable=nullable)
        alg = Column(String(32), nullable=nullable)
        enc_context = Column(JSONType, nullable=nullable)

    return _Sealed


SealedMixin = _sealed_mixin(nullable=False)
OptionalSealedMixin = _sealed_mixin(nullable=True)

# The values every CHECK below spells out. Kept here so the services, the
# Pydantic schemas and the constraints read one list.
APPLY_MODES = (
    "copilot", "review_each", "review_documents", "auto_strong", "auto_all", "autonomous", "paused",
)
TARGETS = (
    "greenhouse", "lever", "ashby", "workday", "linkedin", "indeed",
    "icims", "taleo", "smartrecruiters", "successfactors", "oracle", "other",
)
# Phase 2 states are in the constraint so the Phase-2 revision does not have to
# rewrite it; no Phase-1 code path enters them.
APPLICATION_STATUSES = (
    "discovered", "filtered_out", "queued", "tailoring", "ready_for_review", "needs_input",
    "awaiting_submission", "submitted", "responded", "interviewing", "offer", "rejected",
    "withdrawn", "skipped", "failed",
    "scheduled", "submitting", "submit_uncertain", "awaiting_verification",
)
OUTCOME_STATUSES = ("submitted", "responded", "interviewing", "offer", "rejected", "withdrawn")
EXECUTORS = ("user", "form_bot", "portal_bot")
# Employer match (spec 2026-10-28, R8-R12): what the match pass found for a
# LinkedIn or Indeed posting, and how a user came to know a board.
EMPLOYER_MATCH_STATES = ("unchecked", "matched", "duplicate", "late", "no_board", "no_match", "ambiguous")
BOARD_ORIGINS = ("search", "harvested", "resolved", "manual", "directory_match", "search_api")
# What `boards.origin` may hold (no CHECK): a user's origins, plus `directory`
# for a board only the operator's directory import named (R31). Nobody follows
# a board with origin `directory`, so `user_boards` keeps `BOARD_ORIGINS`.
DIRECTORY_ORIGIN = "directory"
BOARD_ROW_ORIGINS = BOARD_ORIGINS + (DIRECTORY_ORIGIN,)
# Where a directory import's file came from (`board_imports.source`, R31).
BOARD_IMPORT_SOURCES = ("common_crawl", "csv")
# The vendors a shared `boards` row may name; Workday from revision B (R26).
BOARD_ATS = ("greenhouse", "lever", "ashby", "workday")
COMPANY_LOOKUP_STATUSES = ("found", "none", "error")


def in_list(column: str, values) -> str:
    """`column IN ('a', 'b')` for a CHECK. Values are module constants, never input."""
    quoted = ", ".join(f"'{value}'" for value in values)
    return f"{column} IN ({quoted})"
