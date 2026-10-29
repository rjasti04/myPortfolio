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
    recorded consent, as Workday's columns always have, but drops the
    Autonomous opt-in (R19), which never outlives the vendor's own: it is
    carried over a re-enable only while the vendor's opt-in and consent were
    still live at `now`, so a consent that lapsed takes it with it. The
    caller has checked the vendor, the version and the step-up."""
    portal_automation = dict(profile.portal_automation or {})
    previous = _entry(profile, vendor)
    # `available` without the operator's switch, which the caller has checked.
    expires = consent_expires_at(profile, vendor)
    still_live = enabled(profile, vendor) and expires is not None and now <= expires
    entry = {"enabled": on}
    if vendor == VENDOR:
        if on:
            profile.portal_consent_version = CURRENT_PORTAL_CONSENT_VERSION
            profile.portal_consent_at = now
    elif on:
        entry.update(consent_version=portal_vendors.current_version(vendor), consent_at=now.isoformat())
    else:
        entry.update({key: previous[key] for key in ("consent_version", "consent_at") if key in previous})
    if on and still_live:
        entry.update({key: previous[key] for key in AUTONOMOUS_KEYS if key in previous})
    portal_automation[vendor] = entry
    profile.portal_automation = portal_automation


# --- Autonomous mode's own account creation (spec 2026-10-28, R18-R20) ----------------------

# Kept beside the vendor's opt-in in `portal_automation[vendor]`: the version
# of `portal_vendors.autonomous_consent_text(vendor)` accepted, and when.
AUTONOMOUS_KEYS = ("autonomous_version", "autonomous_at")
AUTONOMOUS_MAX_AGE = PORTAL_CONSENT_MAX_AGE


def autonomous_enabled(profile: Optional[HunterProfile], vendor: str) -> bool:
    """The recorded Autonomous opt-in for `vendor`, whatever its age or wording."""
    entry = _entry(profile, vendor)
    return vendor in portal_vendors.APPLYING and all(isinstance(entry.get(key), str) for key in AUTONOMOUS_KEYS)


def autonomous_expires_at(profile: Optional[HunterProfile], vendor: str) -> Optional[datetime]:
    """When the Autonomous opt-in lapses, or None without one to the current wording."""
    if vendor not in portal_vendors.APPLYING:
        return None
    entry = _entry(profile, vendor)
    at = _parsed(entry.get("autonomous_at"))
    if entry.get("autonomous_version") != portal_vendors.autonomous_version(vendor) or at is None:
        return None
    return at + AUTONOMOUS_MAX_AGE


def autonomous_accounts_available(profile: Optional[HunterProfile], vendor: str, now: Optional[datetime] = None) -> bool:
    """R19: the vendor's own automation is available, and the Autonomous
    opt-in names the current wording and is under 30 days old."""
    now = now or utcnow()
    if not available(profile, vendor, now):
        return False
    expires = autonomous_expires_at(profile, vendor)
    return expires is not None and now <= expires


def record_autonomous(profile: HunterProfile, vendor: str, on: bool, now: datetime) -> None:
    """`PUT /portal-automation/autonomous`'s write. The caller has checked the
    vendor, the operator's switch, the vendor's own opt-in, the version and the
    step-up; disabling needs none of them."""
    portal_automation = dict(profile.portal_automation or {})
    entry = {key: value for key, value in _entry(profile, vendor).items() if key not in AUTONOMOUS_KEYS}
    if on:
        entry.update(autonomous_version=portal_vendors.autonomous_version(vendor), autonomous_at=now.isoformat())
    portal_automation[vendor] = entry
    profile.portal_automation = portal_automation
