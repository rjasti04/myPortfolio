"""Hunter Copilot data models (schema: hunter)."""
from server.models.hunter.profile import Profile
from server.models.hunter.answer import Answer
from server.models.hunter.document import Document
from server.models.hunter.search import Search
from server.models.hunter.board import Board
from server.models.hunter.posting import Posting
from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.ai_usage import AIUsage
from server.models.hunter.portal import PortalAccount, PortalSecret
from server.models.hunter.mail import (
    MailConnection,
    MailSecret,
    MailCode,
    MailMessage,
    MailSenderRule,
)
from server.models.hunter.suggestion import StatusSuggestion

__all__ = [
    "Profile",
    "Answer",
    "Document",
    "Search",
    "Board",
    "Posting",
    "Application",
    "ApplicationEvent",
    "AIUsage",
    "PortalAccount",
    "PortalSecret",
    "MailConnection",
    "MailSecret",
    "MailCode",
    "MailMessage",
    "MailSenderRule",
    "StatusSuggestion",
]
