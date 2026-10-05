"""`hunter.documents`: master resumes and the tailored files made from them."""

import sqlalchemy as sa
from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    Index,
    Integer,
    LargeBinary,
    SmallInteger,
    String,
    Text,
    event,
    inspect,
)

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import JSONType, TimestampMixin, in_list, owned_fk, owner_key, user_fk, uuid_pk

# 900 KB. The upload route checks it first; this is the database's own floor
# under that check.
MAX_DOCUMENT_BYTES = 921_600
DOCUMENT_KINDS = ("master_resume", "tailored_resume", "cover_letter")


class HunterDocument(TimestampMixin, Base):
    """A file Hunter holds. A row with `locked_at` set is evidence - the exact
    bytes an application was approved or submitted with - and is never updated.
    """

    __tablename__ = "documents"

    id = uuid_pk()
    user_id = user_fk()
    kind = Column(String(16), nullable=False)
    label = Column(String(120), nullable=True)
    # The master a tailored document was made from.
    parent_id = Column(sa.UUID(as_uuid=True), nullable=True)
    mime = Column(String(100), nullable=False)
    filename = Column(String(255), nullable=False)
    content = Column(LargeBinary, nullable=False)
    size_bytes = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False)
    structured = Column(JSONType, nullable=True)
    immutable_fingerprint = Column(String(64), nullable=True)
    text_plain = Column(Text, nullable=True)
    rewrite_level = Column(SmallInteger, nullable=True)
    verification = Column(JSONType, nullable=True)
    active_since = Column(DateTime(timezone=True), nullable=True)
    archived_at = Column(DateTime(timezone=True), nullable=True)
    locked_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        owner_key("documents"),
        owned_fk("documents", "parent_id", "documents", required=False),
        Index("ix_hunter_documents_user_kind", "user_id", "kind"),
        # At most one active master per user. Activation clears the old one and
        # sets the new one in a single transaction.
        Index(
            "uq_hunter_documents_one_active",
            "user_id",
            unique=True,
            postgresql_where=sa.text("active_since IS NOT NULL"),
            sqlite_where=sa.text("active_since IS NOT NULL"),
        ),
        CheckConstraint(in_list("kind", DOCUMENT_KINDS), name="ck_hunter_documents_kind"),
        CheckConstraint(
            f"size_bytes > 0 AND size_bytes <= {MAX_DOCUMENT_BYTES}", name="ck_hunter_documents_size"
        ),
        CheckConstraint(
            "rewrite_level IS NULL OR rewrite_level BETWEEN 0 AND 3",
            name="ck_hunter_documents_rewrite_level",
        ),
        CheckConstraint(
            "active_since IS NULL OR (kind = 'master_resume' AND archived_at IS NULL)",
            name="ck_hunter_documents_active_master",
        ),
        CheckConstraint(
            "kind <> 'tailored_resume' OR parent_id IS NOT NULL",
            name="ck_hunter_documents_tailored_parent",
        ),
        {"schema": HUNTER_SCHEMA},
    )


class LockedDocumentError(RuntimeError):
    """A locked document is evidence of what an application sent."""


@event.listens_for(HunterDocument, "before_update")
def _refuse_to_update_a_locked_document(mapper, connection, target) -> None:
    """Refuse any flush that changes a row which was already locked.

    Locking itself - `locked_at` going from NULL to a time - is the one update
    a document may take. Everything after that is refused here, at the ORM,
    whichever service tries it.
    """
    history = inspect(target).attrs.locked_at.history
    previous = history.deleted[0] if history.deleted else (history.unchanged[0] if history.unchanged else None)
    if previous is not None:
        raise LockedDocumentError(f"document {target.id} is locked and cannot be updated")
