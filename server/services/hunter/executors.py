"""Who can submit an application: the browser worker, or only the user (R64).

Standard library only, so the worker's adapter registry reads this same table
(R48): a host is automated exactly when it is named here, and the worker
cannot grow a host the API would not schedule for.

Vendor forms are matched by **exact host** on an `https` apply URL. A company
careers page that embeds a Greenhouse or Lever form is not the vendor's page -
its DOM, its scripts and its terms are the employer's - so it has no executor,
and neither do LinkedIn and Indeed, whose terms forbid automation. The portal
vendors are `portal_vendors.APPLYING` (Workday, iCIMS, SuccessFactors, Taleo,
Oracle Recruiting Cloud, R92): each tenant is recognised by that vendor's own
host rule, and is automated only for the vendors the caller says portal
automation is available for this user (R69's and R94's switches and consent,
decided by the caller).
"""

from typing import Optional

from server.services.hunter import portal_vendors
from server.services.hunter.portal_vendors import apply_host

FORM_BOT = "form_bot"
PORTAL_BOT = "portal_bot"

# host -> vendor (the `TARGETS` value and the worker adapter's name).
FORM_HOSTS: dict[str, str] = {
    "boards.greenhouse.io": "greenhouse",
    "job-boards.greenhouse.io": "greenhouse",
    "job-boards.eu.greenhouse.io": "greenhouse",
    "boards.eu.greenhouse.io": "greenhouse",
    "jobs.lever.co": "lever",
    "jobs.eu.lever.co": "lever",
    "jobs.ashbyhq.com": "ashby",
}
FORM_VENDORS = frozenset(FORM_HOSTS.values())

# vendor -> the host suffixes its tenants live under, for every vendor Hunter
# applies through (R92). Descriptive: `portal_vendor` applies the registry's
# full host rule (and Oracle's path rule), which a suffix alone cannot say.
PORTAL_HOST_SUFFIXES: dict[str, tuple[str, ...]] = {
    name: portal_vendors.VENDORS[name].host_suffixes for name in portal_vendors.APPLYING
}


def form_vendor(apply_url: Optional[str]) -> Optional[str]:
    """The vendor whose own form is at `apply_url`, by exact host."""
    host = apply_host(apply_url)
    return FORM_HOSTS.get(host) if host else None


def portal_vendor(apply_url: Optional[str]) -> Optional[str]:
    """The portal vendor Hunter applies through whose tenant `apply_url` is."""
    vendor = portal_vendors.vendor_for_url(apply_url)
    return vendor if vendor in PORTAL_HOST_SUFFIXES else None


def executor_for(
    target: Optional[str], apply_url: Optional[str], *, portal_automation: bool = False,
    portal_vendors: frozenset = frozenset(),
) -> Optional[str]:
    """`form_bot`, `portal_bot` or None (the user submits).

    The target the posting was classified as and the apply URL's host must
    agree: a `greenhouse` posting whose apply URL is the employer's own page
    is the embedded case, and is not automated. `portal_vendors` names the
    portal vendors available to this user; the older `portal_automation=True`
    means `{'workday'}`.
    """
    vendor = form_vendor(apply_url)
    if vendor is not None and vendor == target:
        return FORM_BOT
    available = set(portal_vendors) | ({"workday"} if portal_automation else set())
    portal = portal_vendor(apply_url)
    if portal is not None and portal == target and portal in available:
        return PORTAL_BOT
    return None
