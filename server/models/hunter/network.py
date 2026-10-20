"""`hunter.contacts` and `hunter.contact_interactions`: the user's own network
(spec Revision 4, R109-R112).

Third-party personal data the user typed or imported. It stays in the
database: nothing here is fetched, and nothing is sent to Bedrock.
"""

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, Column, DateTime, Index, String, Text

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    JSONType,
    TimestampMixin,
    in_list,
    owned_fk,
    owner_key,
    user_fk,
    uuid_pk,
)

CONTACT_RELATIONSHIPS = (
    "former_colleague", "friend", "alumni", "recruiter", "hiring_manager", "referral", "other",
)
CONTACT_SOURCES = ("manual", "csv_import")
INTERACTION_KINDS = (
    "email_drafted", "email_sent", "call", "meeting", "message", "referral_requested",
    "referral_given", "note",
)
MAX_CONTACT_NOTES = 4000
MAX_INTERACTION_NOTE = 2000


class HunterContact(TimestampMixin, Base):
    """One person the user knows. Deduplication (lower-cased email, else name
    plus `company_key`) is the service's: an expression index on `lower(email)`
    has no portable SQLite twin."""

    __tablename__ = "contacts"

    id = uuid_pk()
    user_id = user_fk()
    full_name = Column(String(120), nullable=False)
    email = Column(String(255), nullable=True)
    company_name = Column(String(200), nullable=True)
    company_key = Column(String(200), nullable=True)
    title = Column(String(200), nullable=True)
    relationship = Column(String(24), nullable=False, default="other", server_default="other")
    # Stored, never fetched.
    linkedin_url = Column(String(500), nullable=True)
    notes = Column(Text, nullable=True)
    tags = Column(JSONType, nullable=True)
    source = Column(String(16), nullable=False, default="manual", server_default="manual")
    last_contacted_at = Column(DateTime(timezone=True), nullable=True)
    next_follow_up_at = Column(DateTime(timezone=True), nullable=True)
    archived_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        owner_key("contacts"),
        Index("ix_hunter_contacts_user_company", "user_id", "company_key"),
        Index(
            "ix_hunter_contacts_follow_up",
            "user_id",
            "next_follow_up_at",
            postgresql_where=sa.text("next_follow_up_at IS NOT NULL"),
            sqlite_where=sa.text("next_follow_up_at IS NOT NULL"),
        ),
        CheckConstraint(in_list("relationship", CONTACT_RELATIONSHIPS), name="ck_hunter_contacts_relationship"),
        CheckConstraint(in_list("source", CONTACT_SOURCES), name="ck_hunter_contacts_source"),
        CheckConstraint(
            f"notes IS NULL OR length(notes) <= {MAX_CONTACT_NOTES}", name="ck_hunter_contacts_notes_length"
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterContactInteraction(TimestampMixin, Base):
    """A logged touchpoint with a contact, optionally about one application."""

    __tablename__ = "contact_interactions"

    id = uuid_pk()
    user_id = user_fk()
    contact_id = Column(sa.UUID(as_uuid=True), nullable=False)
    application_id = Column(sa.UUID(as_uuid=True), nullable=True)
    kind = Column(String(24), nullable=False)
    occurred_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())
    note = Column(Text, nullable=True)

    __table_args__ = (
        owned_fk("contact_interactions", "contact_id", "contacts", required=True),
        owned_fk("contact_interactions", "application_id", "applications", required=False),
        Index("ix_hunter_contact_interactions_contact", "contact_id", "occurred_at"),
        CheckConstraint(in_list("kind", INTERACTION_KINDS), name="ck_hunter_contact_interactions_kind"),
        CheckConstraint(
            f"note IS NULL OR length(note) <= {MAX_INTERACTION_NOTE}",
            name="ck_hunter_contact_interactions_note_length",
        ),
        {"schema": HUNTER_SCHEMA},
    )
