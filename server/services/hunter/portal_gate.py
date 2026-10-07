"""Whether Workday portal automation is available to a user (R69).

Three of R69's four conditions live here: the operator's switch, the
profile's own opt-in, and a consent to the current consent text given within
the last 30 days. The fourth - the portal account's `bot_access_enabled` - is
per account and is checked where an account is used (`applications.approve`
and every portal operation of the broker). When any of them fails, a Workday
application keeps the Phase-1 result (`adapter_not_available`).

The consent copy is the server's: `GET /automation/status` serves it, and
`PUT /portal-automation` accepts only the version derived from it, so a
consent given to an older wording stops counting the moment the wording
changes.
"""

import hashlib
from datetime import datetime, timedelta
from typing import Optional

from server.config import settings
from server.models.hunter import HunterProfile
from server.services.hunter.common import as_utc, utcnow

PORTAL_CONSENT_TEXT = (
    "Workday automation (experimental). Workday's terms of use restrict automated access to its "
    "sites, and an employer may treat an application sent by software differently from one you "
    "send yourself. If you turn this on, Hunter will create an account in your name on each "
    "employer's Workday career site you approve an application for, using the name, contact email, "
    "phone and address in your Hunter profile, and a new password it generates for that site - "
    "never the password of this account. Those credentials are kept encrypted in your Vault, where "
    "you can reveal, rotate or forget them at any time. Hunter signs in once per task and never "
    "retries a failed sign-in: a failure, a CAPTCHA or a verification prompt stops it and turns "
    "its access to that account off until you turn it back on. Hunter does not solve CAPTCHAs or "
    "one-time codes. You remain responsible for every application sent on your behalf and for "
    "your use of each employer's site. This consent lasts 30 days."
)
CONSENT_DATE = "2026-10-07"
# The date the wording was written plus its hash: any change to the text
# changes the version, so an older consent stops counting (R69).
CURRENT_PORTAL_CONSENT_VERSION = (
    f"{CONSENT_DATE}.{hashlib.sha256(PORTAL_CONSENT_TEXT.encode('utf-8')).hexdigest()[:8]}"
)
PORTAL_CONSENT_MAX_AGE = timedelta(days=30)
VENDOR = "workday"


def enabled(profile: Optional[HunterProfile]) -> bool:
    """The profile's own opt-in, whatever the consent's age."""
    workday = ((profile.portal_automation if profile is not None else None) or {}).get(VENDOR) or {}
    return isinstance(workday, dict) and workday.get("enabled") is True


def consent_expires_at(profile: Optional[HunterProfile]) -> Optional[datetime]:
    """When the current consent lapses, or None when there is no consent to
    the current wording."""
    if profile is None or profile.portal_consent_version != CURRENT_PORTAL_CONSENT_VERSION:
        return None
    consented = as_utc(profile.portal_consent_at)
    return consented + PORTAL_CONSENT_MAX_AGE if consented is not None else None


def available(profile: Optional[HunterProfile], now: Optional[datetime] = None) -> bool:
    if not settings.HUNTER_PORTAL_AUTOMATION_ENABLED or profile is None or not enabled(profile):
        return False
    expires = consent_expires_at(profile)
    return expires is not None and (now or utcnow()) <= expires
