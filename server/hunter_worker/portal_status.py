"""Workday's Candidate Home status texts -> an application status (R74).

Exact phrases only, after folding case, Unicode forms, punctuation and
whitespace: "Interview" maps, "Pre-Interview Assessment Declined" does not
match "declined". A status this table does not name - including every
in-progress one (Submitted, Received, In Review, Under Consideration) - maps
to None, and the status scraper then writes nothing for that row.

The phrases model Workday's public candidate-facing labels as they are known
today; tenants can rename them, which is why an unknown one changes nothing.
"""

import re
import unicodedata
from typing import Optional

_INTERVIEWING = (
    "interview", "interviewing", "interview scheduled", "interview in progress", "interview process",
    "in interview", "interviews",
)
_OFFER = ("offer", "offer extended", "offer made", "offer pending", "offer stage", "offered")
_REJECTED = (
    "not selected", "unsuccessful", "rejected", "declined", "not moving forward",
    "no longer under consideration", "candidate not selected",
)
_WITHDRAWN = ("withdrawn", "withdrew", "application withdrawn", "candidate withdrew")
_NO_CHANGE = (
    "submitted", "application submitted", "received", "application received", "in review", "under review",
    "under consideration", "in progress", "screen", "review",
)

PORTAL_STATUS_MAP: dict[str, Optional[str]] = {
    **{phrase: None for phrase in _NO_CHANGE},
    **{phrase: "interviewing" for phrase in _INTERVIEWING},
    **{phrase: "offer" for phrase in _OFFER},
    **{phrase: "rejected" for phrase in _REJECTED},
    **{phrase: "withdrawn" for phrase in _WITHDRAWN},
}

_NOISE = re.compile(r"[^\w\s]+")
_SPACE = re.compile(r"\s+")


def normalise_status(text: Optional[str]) -> str:
    folded = unicodedata.normalize("NFKC", text or "").casefold()
    return _SPACE.sub(" ", _NOISE.sub(" ", folded)).strip()


def to_state(text: Optional[str]) -> Optional[str]:
    """The application status a portal status text means, or None for no change."""
    return PORTAL_STATUS_MAP.get(normalise_status(text))
