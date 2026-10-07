"""Whether Workday portal automation is available to a user (R69).

Three of R69's four conditions live here: the operator's switch, the
profile's own opt-in, and a consent to the current consent text given within
the last 30 days. The fourth - the portal account's `bot_access_enabled` - is
per account and is checked where an account is picked (S22). When any of them
fails, a Workday application keeps the Phase-1 result (`adapter_not_available`).
"""

from datetime import datetime, timedelta
from typing import Optional

from server.config import settings
from server.models.hunter import HunterProfile
from server.services.hunter.common import as_utc, utcnow

# Bumped whenever the consent copy changes, so an older consent stops counting.
CURRENT_PORTAL_CONSENT_VERSION = "2026-10-07"
PORTAL_CONSENT_MAX_AGE = timedelta(days=30)


def available(profile: Optional[HunterProfile], now: Optional[datetime] = None) -> bool:
    if not settings.HUNTER_PORTAL_AUTOMATION_ENABLED or profile is None:
        return False
    workday = (profile.portal_automation or {}).get("workday") or {}
    if not isinstance(workday, dict) or workday.get("enabled") is not True:
        return False
    if profile.portal_consent_version != CURRENT_PORTAL_CONSENT_VERSION:
        return False
    consented = as_utc(profile.portal_consent_at)
    return consented is not None and (now or utcnow()) - consented <= PORTAL_CONSENT_MAX_AGE
