"""Who can submit an application: the browser worker, or only the user (R64).

Standard library only, so the worker's adapter registry reads this same table
(R48): a host is automated exactly when it is named here, and the worker
cannot grow a host the API would not schedule for.

Vendor forms are matched by **exact host** on an `https` apply URL. A company
careers page that embeds a Greenhouse or Lever form is not the vendor's page -
its DOM, its scripts and its terms are the employer's - so it has no executor,
and neither do LinkedIn and Indeed, whose terms forbid automation. Workday is
the one portal vendor: its tenants live under its own suffixes, and it is
automated only when the caller says portal automation is available for this
user (R69's switches and consent, decided by the caller).
"""

from typing import Optional
from urllib.parse import urlsplit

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

# `{tenant}.wdN.myworkdayjobs.com` and `wdN.myworkdaysite.com/recruiting/...`.
PORTAL_HOST_SUFFIXES: dict[str, tuple[str, ...]] = {
    "workday": (".myworkdayjobs.com", ".myworkdaysite.com"),
}


def apply_host(apply_url: Optional[str]) -> Optional[str]:
    """The lower-cased host of an `https` URL on the default port with no
    userinfo, else None. Anything else is not a page the worker may open."""
    if not apply_url or not isinstance(apply_url, str):
        return None
    try:
        parts = urlsplit(apply_url.strip())
        port = parts.port
    except ValueError:
        return None
    if parts.scheme.lower() != "https" or parts.username is not None or parts.password is not None:
        return None
    if port not in (None, 443):
        return None
    host = (parts.hostname or "").rstrip(".").lower()
    return host or None


def form_vendor(apply_url: Optional[str]) -> Optional[str]:
    """The vendor whose own form is at `apply_url`, by exact host."""
    host = apply_host(apply_url)
    return FORM_HOSTS.get(host) if host else None


def portal_vendor(apply_url: Optional[str]) -> Optional[str]:
    host = apply_host(apply_url)
    if not host:
        return None
    for vendor, suffixes in PORTAL_HOST_SUFFIXES.items():
        if any(host.endswith(suffix) and len(host) > len(suffix) for suffix in suffixes):
            return vendor
    return None


def executor_for(target: Optional[str], apply_url: Optional[str], *, portal_automation: bool = False) -> Optional[str]:
    """`form_bot`, `portal_bot` or None (the user submits).

    The target the posting was classified as and the apply URL's host must
    agree: a `greenhouse` posting whose apply URL is the employer's own page
    is the embedded case, and is not automated.
    """
    vendor = form_vendor(apply_url)
    if vendor is not None and vendor == target:
        return FORM_BOT
    if portal_automation and target == "workday" and portal_vendor(apply_url) == "workday":
        return PORTAL_BOT
    return None
