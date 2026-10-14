"""The `hunter` schema's 17 tables (ADR-027, `docs/DATABASE.md`).

Imported by `server/models/__init__.py` for the same load-bearing reason every
model is: alembic only sees tables whose modules have been imported.
"""

from server.models.hunter.application import (
    HunterAIUsage,
    HunterApplication,
    HunterApplicationEvent,
    HunterStatusSuggestion,
)
from server.models.hunter.document import HunterDocument
from server.models.hunter.mail import (
    HunterMailCode,
    HunterMailConnection,
    HunterMailMessage,
    HunterMailSecret,
    HunterMailSenderRule,
)
from server.models.hunter.posting import HunterBoard, HunterPosting, HunterSearch
from server.models.hunter.profile import HunterAnswer, HunterProfile
from server.models.hunter.vault import HunterPortalAccount, HunterPortalSecret

HUNTER_MODELS = (
    HunterProfile,
    HunterAnswer,
    HunterDocument,
    HunterSearch,
    HunterBoard,
    HunterPosting,
    HunterApplication,
    HunterApplicationEvent,
    HunterAIUsage,
    HunterPortalAccount,
    HunterPortalSecret,
    HunterMailConnection,
    HunterMailSecret,
    HunterMailCode,
    HunterMailMessage,
    HunterMailSenderRule,
    HunterStatusSuggestion,
)

__all__ = [model.__name__ for model in HUNTER_MODELS] + ["HUNTER_MODELS"]
