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
from server.models.ip_location import IpLocation
from server.models.site_theme import SiteTheme, SiteThemePreset
from server.models.contact_message import ContactMessage
from server.models.recovery_code import UserRecoveryCode
from server.models.hunter import HUNTER_MODELS
from server.models.quant import QUANT_MODELS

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
    "IpLocation",
    "SiteTheme",
    "SiteThemePreset",
    "ContactMessage",
    "UserRecoveryCode",
    "HUNTER_MODELS",
    "QUANT_MODELS",
]
