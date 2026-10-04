"""Model package.

Importing every model here is load-bearing, not tidiness: `alembic/env.py` does
`from server.models import Base` and reads `Base.metadata`, which is only
populated for models that have actually been imported. Drop one of these as an
"unused import" and autogenerate stops seeing that table - and proposes dropping
it. `__all__` states the intent so a linter does not offer.
"""

from server.db.database import Base
from server.models.user import User
from server.models.session import UserSession
from server.models.event import UserActivityEvent
from server.models.token import RefreshToken
from server.models.password_history import PasswordHistory
from server.models.ai_conversation import AIConversation
from server.models.one_time_token import OneTimeToken
from server.models.audit_event import AuditEvent
from server.models.hunter import (
    AIUsage,
    Answer,
    Application,
    ApplicationEvent,
    Board,
    Document,
    MailCode,
    MailConnection,
    MailMessage,
    MailSecret,
    MailSenderRule,
    PortalAccount,
    PortalSecret,
    Posting,
    Profile,
    Search,
    StatusSuggestion,
)

__all__ = [
    "Base",
    "User",
    "UserSession",
    "UserActivityEvent",
    "RefreshToken",
    "PasswordHistory",
    "AIConversation",
    "OneTimeToken",
    "AuditEvent",
    "AIUsage",
    "Answer",
    "Application",
    "ApplicationEvent",
    "Board",
    "Document",
    "MailCode",
    "MailConnection",
    "MailMessage",
    "MailSecret",
    "MailSenderRule",
    "PortalAccount",
    "PortalSecret",
    "Posting",
    "Profile",
    "Search",
    "StatusSuggestion",
]
