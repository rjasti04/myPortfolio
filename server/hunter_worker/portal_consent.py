"""The consent texts the worker may agree to on a user's behalf (R70, R73, R97),
and whether a user's own per-vendor opt-in is still open (R69, R94).

A Workday tenant shows a consent or terms checkbox when an account is created,
and some application stages carry an agreement or an attestation. The worker
ticks one only when the sha256 of its **normalised** text is listed here or in
the operator's `HUNTER_PORTAL_CONSENT_SHA256` (comma-separated hex, read by
`config.py`); for an application stage the user must also have saved an
answer to that exact question, which only the broker can say (R52). Anything
else fails closed: account creation stops with `consent_text_unrecognised`,
and an application goes back to the user.

The shipped list is empty on purpose: no real tenant's text has been
reviewed. An operator who has read a tenant's text adds its hash - computed
with `consent_sha256` - after reading it, never before.

Normalisation absorbs what a re-render changes and nothing a reader would
notice: Unicode compatibility forms (NFKC), case, punctuation and symbol
characters, and whitespace. Words and their order still count, so a changed
clause is a new text.
"""

import hashlib
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional

from server.services.hunter import portal_vendors

KNOWN_CONSENT_SHA256: frozenset[str] = frozenset()
# `portal_gate.PORTAL_CONSENT_MAX_AGE`, which the worker cannot import (it loads the
# API's settings); a test holds the two equal.
CONSENT_MAX_AGE = timedelta(days=30)

_HEX = re.compile(r"^[0-9a-f]{64}$")
_SPACE = re.compile(r"\s+")


def normalise_consent_text(text: Optional[str]) -> str:
    """NFKC, case-folded, punctuation and symbols dropped, whitespace folded."""
    folded = unicodedata.normalize("NFKC", text or "").casefold()
    kept = "".join(
        " " if unicodedata.category(char)[0] in ("P", "S", "Z", "C") else char for char in folded
    )
    return _SPACE.sub(" ", kept).strip()


def consent_sha256(text: Optional[str]) -> str:
    return hashlib.sha256(normalise_consent_text(text).encode("utf-8")).hexdigest()


def parse_hashes(raw: Optional[str]) -> frozenset[str]:
    """`HUNTER_PORTAL_CONSENT_SHA256`'s value as a set. A malformed entry is a
    configuration error, not something to skip quietly."""
    hashes = set()
    for part in (raw or "").split(","):
        value = part.strip().lower()
        if not value:
            continue
        if not _HEX.match(value):
            raise RuntimeError("HUNTER_PORTAL_CONSENT_SHA256 must be comma-separated sha256 hex digests")
        hashes.add(value)
    return frozenset(hashes)


def allowed(text: Optional[str], extra: Iterable[str] = ()) -> bool:
    """Whether the worker may agree to this text."""
    if not normalise_consent_text(text):
        return False
    return consent_sha256(text) in (KNOWN_CONSENT_SHA256 | frozenset(extra))


def _parse_at(value: Any) -> Optional[datetime]:
    """An ISO-8601 `consent_at` from `portal_automation[vendor]` (`+00:00` or `Z`)."""
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00").replace("z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


def automation_open(portal_automation: Any, consent_version: Optional[str], consent_at: Optional[datetime],
                    now: datetime, vendor: str = "workday") -> bool:
    """Whether the user still has `vendor`'s automation on and a consent given in
    the last 30 days (R69, R94). The worker uses this only to stop driving a
    tenant for a user who withdrew or whose consent lapsed.

    Workday's consent is the profile's two columns (`consent_version`,
    `consent_at`), and whether it is to the *current* wording is the broker's
    call on every credential. Every other vendor's lives in
    `portal_automation[vendor]` (`enabled`, `consent_version`, `consent_at`), and
    its version must equal `portal_vendors.current_version(vendor)` here too."""
    entry = portal_automation.get(vendor) if isinstance(portal_automation, dict) else None
    if not isinstance(entry, dict) or entry.get("enabled") is not True:
        return False
    if vendor != "workday":
        if vendor not in portal_vendors.CONSENTABLE:
            return False
        if entry.get("consent_version") != portal_vendors.current_version(vendor):
            return False
        consent_version, consent_at = entry.get("consent_version"), _parse_at(entry.get("consent_at"))
    if not consent_version or consent_at is None:
        return False
    if consent_at.tzinfo is None:
        consent_at = consent_at.replace(tzinfo=timezone.utc)
    return now <= consent_at + CONSENT_MAX_AGE
