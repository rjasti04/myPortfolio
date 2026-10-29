"""The `hunter` schema's 31 tables (ADR-027, `docs/DATABASE.md`).

Imported by `server/models/__init__.py` for the same load-bearing reason every
model is: alembic only sees tables whose modules have been imported.
"""

from server.models.hunter.ai_key import HunterAIKey
from server.models.hunter.application import (
    HunterAIUsage,
    HunterApplication,
    HunterApplicationEvent,
    HunterStatusSuggestion,
)
from server.models.hunter.document import HunterDocument
from server.models.hunter.insights import HunterResumeExperiment, HunterRetargetReport
from server.models.hunter.language import HunterTranslation
from server.models.hunter.mail import (
    HunterMailCode,
    HunterMailConnection,
    HunterMailMessage,
    HunterMailSecret,
    HunterMailSenderRule,
)
from server.models.hunter.network import HunterContact, HunterContactInteraction
from server.models.hunter.posting import (
    HunterBoard,
    HunterBoardImport,
    HunterCompanyLookup,
    HunterPosting,
    HunterSearch,
    HunterSearchAPIUsage,
    HunterUserBoard,
)
from server.models.hunter.prep import HunterCompanyBrief, HunterInterviewSession
from server.models.hunter.profile import HunterAnswer, HunterProfile
from server.models.hunter.sponsor import HunterSponsorEmployer, HunterSponsorImport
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
    # Phase 3 (spec Revision 4, §3.5).
    HunterResumeExperiment,
    HunterRetargetReport,
    HunterContact,
    HunterContactInteraction,
    HunterInterviewSession,
    HunterCompanyBrief,
    HunterSponsorImport,
    HunterSponsorEmployer,
    HunterTranslation,
    # Own Bedrock API keys (ADR-030).
    HunterAIKey,
    # Employer match (spec 2026-10-28, revision A).
    HunterUserBoard,
    HunterCompanyLookup,
    # Board directory (spec 2026-10-28, revision C).
    HunterBoardImport,
    # Paid keyword search (spec 2026-10-28, revision D).
    HunterSearchAPIUsage,
)

__all__ = [model.__name__ for model in HUNTER_MODELS] + ["HUNTER_MODELS"]
