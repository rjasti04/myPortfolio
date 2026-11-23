import uuid

from sqlalchemy import Column, DateTime, String, Text, func
from sqlalchemy.dialects.postgresql import UUID

from server.db.database import Base

# The one list of statuses; `server/schemas/contact.py` builds `ContactStatus` from it.
CONTACT_STATUSES = ("pending", "sent", "failed")


class ContactMessage(Base):
    """One `POST /contact` submission, written before the email is attempted.

    The inbox the owner reads in `/admin` (admin-only). It holds a stranger's
    name, address and message, so it holds nothing else: no IP, no user agent,
    no session. Rows are deleted 365 days after `created_at`
    (`services/contact_service.py`).
    """

    __tablename__ = "contact_messages"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name = Column(String(100), nullable=False)
    email = Column(String(320), nullable=False)
    message = Column(Text, nullable=False)
    # pending -> sent | failed. A row left `pending` is one whose outcome could
    # not be recorded after the send (the email may still have gone).
    status = Column(String(16), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)
    delivered_at = Column(DateTime(timezone=True), nullable=True)
    archived_at = Column(DateTime(timezone=True), nullable=True)
