"""A portal's candidate-facing status texts -> an application status (R74, R100).

Exact phrases only, after folding case, Unicode forms, punctuation and
whitespace: "Interview" maps, "Pre-Interview Assessment Declined" does not
match "declined". A status this table does not name - including every
in-progress one (Submitted, Received, In Review, Under Consideration) - maps
to None, and the status scraper then writes nothing for that row.

The shared table holds Workday's phrases and the generic ones every vendor
uses (MyGreenhouse's among them: the broker maps its rows with no vendor, R99).
`VENDOR_STATUS_MAPS` adds each Phase-3 vendor's own phrases on top, for that
vendor only. The phrases model the vendors' public candidate-facing labels as
they are known today, never a live tenant; tenants can rename them, which is
why an unknown one changes nothing.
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
    **dict.fromkeys(_NO_CHANGE),
    **dict.fromkeys(_INTERVIEWING, "interviewing"),
    **dict.fromkeys(_OFFER, "offer"),
    **dict.fromkeys(_REJECTED, "rejected"),
    **dict.fromkeys(_WITHDRAWN, "withdrawn"),
}

# R100: each vendor's own wording, consulted before the shared table. A phrase
# that means no change is listed with None so it can never fall through to a
# shared phrase that would mean one.
VENDOR_STATUS_MAPS: dict[str, dict[str, Optional[str]]] = {
    "workday": {},
    "icims": {
        **dict.fromkeys(("application under review", "under review by hiring team", "applied", "new submission")),
        "phone screen": "interviewing", "interview requested": "interviewing", "offer letter sent": "offer",
        "no longer under consideration": "rejected", "position filled": "rejected",
        "withdrawn by candidate": "withdrawn",
    },
    "successfactors": {
        **dict.fromkeys(("forwarded to hiring manager", "application in process", "new application")),
        "interview scheduled": "interviewing", "offer approved": "offer", "offer sent": "offer",
        "not selected": "rejected", "disqualified": "rejected", "withdrawn by candidate": "withdrawn",
    },
    "taleo": {
        **dict.fromkeys(("under consideration", "submission received", "draft", "pending")),
        "interview": "interviewing", "selected for interview": "interviewing", "offer extended": "offer",
        "not selected": "rejected", "rejected": "rejected", "position closed": "rejected",
        "withdrawn": "withdrawn", "submission withdrawn": "withdrawn",
    },
    "oracle": {
        **dict.fromkeys(("application received", "in review", "application complete", "incomplete")),
        "interview": "interviewing", "interviewing": "interviewing", "offer": "offer", "offer accepted": "offer",
        "not selected": "rejected", "no longer under consideration": "rejected",
        "withdrawn": "withdrawn", "application withdrawn": "withdrawn",
    },
    "mygreenhouse": {
        **dict.fromkeys(("application submitted", "under review", "in review", "submitted")),
        "interviewing": "interviewing", "offer": "offer", "rejected": "rejected", "not selected": "rejected",
        "no longer under consideration": "rejected", "withdrawn": "withdrawn",
    },
}

_NOISE = re.compile(r"[^\w\s]+")
_SPACE = re.compile(r"\s+")


def normalise_status(text: Optional[str]) -> str:
    folded = unicodedata.normalize("NFKC", text or "").casefold()
    return _SPACE.sub(" ", _NOISE.sub(" ", folded)).strip()


def to_state(text: Optional[str], vendor: Optional[str] = "workday") -> Optional[str]:
    """The application status a portal status text means, or None for no change.
    `vendor` adds that vendor's own phrases; with none (or Workday) only the
    shared table counts."""
    key = normalise_status(text)
    own = VENDOR_STATUS_MAPS.get(vendor or "", {})
    if key in own:
        return own[key]
    return PORTAL_STATUS_MAP.get(key)
