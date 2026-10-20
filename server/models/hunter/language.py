"""`hunter.translations`: translated resumes and text, and LinkedIn headline and
About drafts, each with its deterministic consistency check (spec Revision 4,
R119-R121)."""

import sqlalchemy as sa
from sqlalchemy import Boolean, CheckConstraint, Column, Index, String

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    JSONType,
    TimestampMixin,
    in_list,
    owned_fk,
    user_fk,
    uuid_pk,
)

TRANSLATION_KINDS = ("translation", "linkedin_headline", "linkedin_about")
TRANSLATION_SOURCE_KINDS = ("document", "text")


class HunterTranslation(TimestampMixin, Base):
    """One output. A failed check does not block: the row is stored with
    `passed` false and the issues in `check_result` (R120)."""

    __tablename__ = "translations"

    id = uuid_pk()
    user_id = user_fk()
    kind = Column(String(20), nullable=False)
    source_kind = Column(String(8), nullable=False)
    # NO ACTION: `documents.delete` nulls it in the same transaction first.
    source_document_id = Column(sa.UUID(as_uuid=True), nullable=True)
    source_sha256 = Column(sa.CHAR(64), nullable=False)
    target_lang = Column(String(8), nullable=False)
    output = Column(JSONType, nullable=False)
    check_result = Column(JSONType, nullable=False)
    passed = Column(Boolean, nullable=False, default=False, server_default=sa.false())

    __table_args__ = (
        owned_fk("translations", "source_document_id", "documents", required=False),
        Index("ix_hunter_translations_user_created", "user_id", "created_at"),
        CheckConstraint(in_list("kind", TRANSLATION_KINDS), name="ck_hunter_translations_kind"),
        CheckConstraint(in_list("source_kind", TRANSLATION_SOURCE_KINDS), name="ck_hunter_translations_source_kind"),
        {"schema": HUNTER_SCHEMA},
    )
