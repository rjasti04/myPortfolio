"""Whether a portal vendor's automation is available to a user (R69, R94).

Three of R69's four conditions live here, per vendor: the operator's switch,
the profile's own opt-in for that vendor, and a consent to that vendor's
current consent text given within the last 30 days. The fourth - the portal
account's `bot_access_enabled` - is per account and is checked where an
account is used (`applications.approve` and every portal operation of the
broker). When any of them fails, a portal application keeps the Phase-1
result (`adapter_not_available`).

Workday keeps Phase 2's storage: the opt-in in
`profile.portal_automation['workday'].enabled` and the consent in the
`portal_consent_version` / `portal_consent_at` columns, so every existing
Workday consent stays valid. Every other vendor keeps all three in
`profile.portal_automation[vendor]` as `{"enabled": bool, "consent_version":
str, "consent_at": ISO-8601 UTC str}` - no new column, so no grant change for
the worker, which already reads `portal_automation`.

The consent copy is the server's (`portal_vendors`): `GET /automation/status`
serves it, and `PUT /portal-automation` accepts only the version derived from
it, so a consent given to an older wording stops counting the moment the
wording changes.
"""

from datetime import datetime, timedelta
from typing import Optional, Union

from server.config import settings
from server.models.hunter import HunterProfile
from server.services.hunter import portal_vendors
from server.services.hunter.common import as_utc, utcnow

VENDOR = "workday"
PORTAL_CONSENT_TEXT = portal_vendors.VENDORS[VENDOR].consent_text
CONSENT_DATE = portal_vendors.VENDORS[VENDOR].consent_date
# The date the wording was written plus its hash: any change to the text
# changes the version, so an older consent stops counting (R69).
CURRENT_PORTAL_CONSENT_VERSION = portal_vendors.current_version(VENDOR)
PORTAL_CONSENT_MAX_AGE = timedelta(days=30)


def _entry(profile: Optional[HunterProfile], vendor: str) -> dict:
    entry = ((profile.portal_automation if profile is not None else None) or {}).get(vendor) or {}
    return entry if isinstance(entry, dict) else {}


def _parsed(value) -> Optional[datetime]:
    if not isinstance(value, str) or len(value) > 40:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return as_utc(parsed) if parsed.tzinfo is not None else None


def enabled(profile: Optional[HunterProfile], vendor: str = VENDOR) -> bool:
    """The profile's own opt-in for `vendor`, whatever the consent's age."""
    return vendor in portal_vendors.VENDORS and _entry(profile, vendor).get("enabled") is True


def consent(profile: Optional[HunterProfile], vendor: str = VENDOR) -> tuple[Optional[str], Optional[datetime]]:
    """`(consent_version, consent_at)` as recorded for `vendor`."""
    if profile is None or vendor not in portal_vendors.VENDORS:
        return None, None
    if vendor == VENDOR:
        return profile.portal_consent_version, as_utc(profile.portal_consent_at)
    entry = _entry(profile, vendor)
    version = entry.get("consent_version")
    return (version if isinstance(version, str) else None), _parsed(entry.get("consent_at"))


def consent_expires_at(profile: Optional[HunterProfile], vendor: str = VENDOR) -> Optional[datetime]:
    """When the current consent lapses, or None when there is no consent to
    the vendor's current wording."""
    if vendor not in portal_vendors.VENDORS:
        return None
    version, consented = consent(profile, vendor)
    if version != portal_vendors.current_version(vendor) or consented is None:
        return None
    return consented + PORTAL_CONSENT_MAX_AGE


def available(
    profile: Optional[HunterProfile], vendor: Union[str, datetime] = VENDOR, now: Optional[datetime] = None
) -> bool:
    """R69 / R94 for `vendor`. A datetime in `vendor`'s place is Phase 2's
    `available(profile, now)`, which meant Workday."""
    if isinstance(vendor, datetime):
        vendor, now = VENDOR, vendor
    if not settings.HUNTER_PORTAL_AUTOMATION_ENABLED or profile is None or not enabled(profile, vendor):
        return False
    expires = consent_expires_at(profile, vendor)
    return expires is not None and (now or utcnow()) <= expires


def record(profile: HunterProfile, vendor: str, on: bool, now: datetime) -> None:
    """`PUT /portal-automation`'s write: the opt-in, and on enabling the
    consent to the vendor's current version at `now`. Disabling keeps the
    recorded consent, as Workday's columns always have. The caller has
    checked the vendor, the version and the step-up."""
    portal_automation = dict(profile.portal_automation or {})
    if vendor == VENDOR:
        portal_automation[vendor] = {"enabled": on}
        if on:
            profile.portal_consent_version = CURRENT_PORTAL_CONSENT_VERSION
            profile.portal_consent_at = now
    else:
        entry = {"enabled": on}
        previous = _entry(profile, vendor)
        if on:
            entry.update(consent_version=portal_vendors.current_version(vendor), consent_at=now.isoformat())
        else:
            entry.update({key: previous[key] for key in ("consent_version", "consent_at") if key in previous})
        portal_automation[vendor] = entry
    profile.portal_automation = portal_automation
