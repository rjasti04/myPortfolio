"""The portal vendors Hunter knows, in one table (R92).

Standard library only: the browser worker reads this same table (R48), so the
API and the worker cannot disagree about which hosts are a vendor's portal,
how it signs in, or which consent text a user agreed to.

Each entry says how the vendor's career sites are recognised (`host_rule`, a
full match on the lower-cased host, plus Oracle's path prefix), how a
candidate signs in (`password`, or `email_code`: the portal mails a one-time
code to the login email), whether Hunter applies through it, whether it
creates an account there, whether that account is confirmed by mail, which
DKIM-aligned sender domains may mail its codes and links, and the consent the
user gives to that vendor's own wording (each vendor's terms differ, so a
consent to one is never a consent to another).

Workday's entry is Phase 2's, verbatim: its suffixes, its sender domains and
its consent text, so `current_version('workday')` is the version every
existing Workday consent was given to. The other entries' host rules and
sender domains are **modelled from each vendor's public documentation** and
modelled fixtures, never a live tenant, which is why every one of them is
experimental.
"""

import hashlib
import re
from dataclasses import dataclass
from typing import Optional, Union
from urllib.parse import urlsplit

PASSWORD = "password"
EMAIL_CODE = "email_code"
MYGREENHOUSE = "mygreenhouse"


@dataclass(frozen=True)
class PortalVendor:
    name: str
    label: str
    # A full match on the lower-cased host (`re.fullmatch`).
    host_rule: str
    # password | email_code
    auth: str
    # Hunter submits applications through it (MyGreenhouse is status-only).
    applies: bool
    # Hunter creates the candidate account itself (R70).
    creates_accounts: bool
    # A created account is confirmed by a mailed link or code (R71).
    verify_by_mail: bool
    # Organisational domains a DKIM-aligned code or link may come from.
    sender_domains: tuple[str, ...]
    consent_text: str
    consent_date: str
    # The suffixes `executors.PORTAL_HOST_SUFFIXES` lists for an applying
    # vendor - descriptive; `host_rule` is what decides.
    host_suffixes: tuple[str, ...] = ()
    # The path every matching URL must start with (Oracle).
    path_prefix: Optional[str] = None
    # One account per user, whatever the URL (MyGreenhouse).
    single_host: Optional[str] = None
    experimental: bool = True


WORKDAY_CONSENT_TEXT = (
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
WORKDAY_CONSENT_DATE = "2026-10-07"
PHASE_3_CONSENT_DATE = "2026-10-19"

# First labels of shared Oracle Cloud Infrastructure service endpoints, which are
# never a Recruiting Cloud tenant. Modelled from OCI's public endpoint list; the
# `.fa.` shape already excludes them, and this names them so a future
# loosening of the shape cannot let them back in.
ORACLE_SHARED_SERVICES = (
    "objectstorage", "identity", "idcs", "iaas", "console", "cloud", "login", "auth", "apigateway",
    "functions", "streaming", "telemetry", "notification", "kms", "secrets", "vaults", "database",
    "analytics", "integration", "www", "docs",
)
ORACLE_HOST_RULE = (
    r"(?!(?:" + "|".join(ORACLE_SHARED_SERVICES) + r")\.)(?!(?:.*\.)?oci\.)"
    r"[a-z0-9][a-z0-9-]*\.fa\.[a-z0-9-]+\.oraclecloud\.com"
)


def _password_portal_consent(label: str, verified: bool) -> str:
    verification = (
        " It opens the confirmation link the site mails to that address, read from your connected mailbox."
        if verified else ""
    )
    return (
        f"{label} automation (experimental). {label}'s terms of use may restrict automated access to its "
        "sites, and an employer may treat an application sent by software differently from one you "
        "send yourself. Hunter's support for these sites is modelled from public documentation, not "
        "tested on a live employer site. If you turn this on, Hunter will create an account in your name "
        f"on each employer's {label} career site you approve an application for, using the name, contact "
        "email, phone and address in your Hunter profile, and a new password it generates for that site - "
        f"never the password of this account.{verification} Those credentials are kept encrypted in your "
        "Vault, where you can reveal, rotate or forget them at any time. Hunter signs in once per task and "
        "never retries a failed sign-in: a failure, a CAPTCHA or a verification prompt stops it and turns "
        "its access to that account off until you turn it back on. Hunter does not solve CAPTCHAs or "
        "second factors. You remain responsible for every application sent on your behalf and for your "
        "use of each employer's site. This consent lasts 30 days."
    )


ORACLE_CONSENT_TEXT = (
    "Oracle Recruiting Cloud automation (experimental). Oracle's terms of use may restrict automated "
    "access to its sites, and an employer may treat an application sent by software differently from "
    "one you send yourself. Hunter's support for these sites is modelled from public documentation, not "
    "tested on a live employer site. If you turn this on, Hunter will sign in in your name on each "
    "employer's Oracle career site you approve an application for, with your contact email and the "
    "one-time sign-in code the site mails to it, read from your connected mailbox, and will apply there "
    "using the name, contact email, phone and address in your Hunter profile. It creates no password: "
    "the sign-in email is kept in your Vault, where you can forget it at any time. Hunter signs in once "
    "per task, uses one code per sign-in and never retries a failed sign-in: a failure, a CAPTCHA, a "
    "password prompt or a second factor stops it and turns its access to that site off until you turn "
    "it back on. Hunter does not solve CAPTCHAs or second factors. You remain responsible for every "
    "application sent on your behalf and for your use of each employer's site. This consent lasts 30 days."
)
MYGREENHOUSE_CONSENT_TEXT = (
    "MyGreenhouse status checks (experimental). Greenhouse's terms of use may restrict automated access "
    "to its sites. Hunter's support for MyGreenhouse is modelled from public documentation, not tested on "
    "a live account. If you turn this on, Hunter will sign in to the MyGreenhouse account you added to "
    "your Vault, with its email and the one-time sign-in code MyGreenhouse mails to it, read from your "
    "connected mailbox, and read your list of applications. It never applies, edits or withdraws "
    "anything there: each status it reads becomes a suggestion you confirm or dismiss. The sign-in "
    "email is kept in your Vault, where you can forget it at any time. Hunter signs in once per check, "
    "uses one code per sign-in and never retries a failed sign-in: a failure, a CAPTCHA, a password "
    "prompt or a second factor stops it and turns its access to that account off until you turn it back "
    "on. Hunter does not solve CAPTCHAs or second factors. This consent lasts 30 days."
)

# Host rules and sender domains other than Workday's are modelled from each
# vendor's public documentation (career-site URL formats and the domains its
# candidate mail is sent from), not confirmed against a live tenant.
VENDORS: dict[str, PortalVendor] = {
    "workday": PortalVendor(
        name="workday", label="Workday",
        # `{tenant}.wdN.myworkdayjobs.com` and `wdN.myworkdaysite.com/recruiting/...`.
        host_rule=r".+\.myworkdayjobs\.com|.+\.myworkdaysite\.com",
        auth=PASSWORD, applies=True, creates_accounts=True, verify_by_mail=True,
        sender_domains=("myworkday.com", "workday.com", "myworkdayjobs.com"),
        consent_text=WORKDAY_CONSENT_TEXT, consent_date=WORKDAY_CONSENT_DATE,
        host_suffixes=(".myworkdayjobs.com", ".myworkdaysite.com"),
    ),
    "icims": PortalVendor(
        name="icims", label="iCIMS",
        # `careers-{company}.icims.com`: one label, never iCIMS's own sites.
        host_rule=r"(?!(?:www|developer|community|cdn|api)\.)[a-z0-9-]+\.icims\.com",
        auth=PASSWORD, applies=True, creates_accounts=True, verify_by_mail=False,
        sender_domains=("icims.com",),
        consent_text=_password_portal_consent("iCIMS", verified=False), consent_date=PHASE_3_CONSENT_DATE,
        host_suffixes=(".icims.com",),
    ),
    "successfactors": PortalVendor(
        name="successfactors", label="SAP SuccessFactors",
        # `careerN.successfactors.com/career?company=...` and the `sapsf` / `.eu` data centres.
        host_rule=r"career\d*\.(?:successfactors|sapsf)\.(?:com|eu)",
        auth=PASSWORD, applies=True, creates_accounts=True, verify_by_mail=True,
        sender_domains=("successfactors.com", "successfactors.eu", "sapsf.com", "sapsf.eu"),
        consent_text=_password_portal_consent("SAP SuccessFactors", verified=True),
        consent_date=PHASE_3_CONSENT_DATE,
        host_suffixes=(".successfactors.com", ".successfactors.eu", ".sapsf.com", ".sapsf.eu"),
    ),
    "taleo": PortalVendor(
        name="taleo", label="Oracle Taleo",
        # `{tenant}.taleo.net/careersection/{section}/...`.
        host_rule=r"(?!www\.)[a-z0-9-]+\.taleo\.net",
        auth=PASSWORD, applies=True, creates_accounts=True, verify_by_mail=False,
        sender_domains=("taleo.net",),
        consent_text=_password_portal_consent("Oracle Taleo", verified=False), consent_date=PHASE_3_CONSENT_DATE,
        host_suffixes=(".taleo.net",),
    ),
    "oracle": PortalVendor(
        name="oracle", label="Oracle Recruiting Cloud",
        # Recruiting Cloud's tenant shape only, `{pod}.fa.{region}.oraclecloud.com`
        # (`eeho.fa.us2...`, `fa-eqfz-saasfaprod1.fa.ocs...`), with the path
        # starting `/hcmUI/CandidateExperience/`. Every other `oraclecloud.com`
        # host is a shared OCI service anyone can serve HTML from (Object
        # Storage's pre-authenticated URLs), so it is refused outright: a first
        # label naming a shared service, or an `oci` label anywhere.
        host_rule=ORACLE_HOST_RULE,
        auth=EMAIL_CODE, applies=True, creates_accounts=False, verify_by_mail=False,
        sender_domains=("oraclecloud.com", "oracle.com"),
        consent_text=ORACLE_CONSENT_TEXT, consent_date=PHASE_3_CONSENT_DATE,
        host_suffixes=(".oraclecloud.com",), path_prefix="/hcmUI/CandidateExperience/",
    ),
    MYGREENHOUSE: PortalVendor(
        name=MYGREENHOUSE, label="MyGreenhouse",
        host_rule=r"my\.greenhouse\.io",
        auth=EMAIL_CODE, applies=False, creates_accounts=False, verify_by_mail=False,
        sender_domains=("greenhouse.io", "greenhouse-mail.io"),
        consent_text=MYGREENHOUSE_CONSENT_TEXT, consent_date=PHASE_3_CONSENT_DATE,
        single_host="my.greenhouse.io",
    ),
}
# Vendors Hunter applies through, in table order.
APPLYING: tuple[str, ...] = tuple(name for name, vendor in VENDORS.items() if vendor.applies)
# Vendors a user may opt in to (`PUT /portal-automation`, R94).
CONSENTABLE: tuple[str, ...] = APPLYING + (MYGREENHOUSE,)

_RULES = {name: re.compile(vendor.host_rule) for name, vendor in VENDORS.items()}


def apply_host(url: Optional[str]) -> Optional[str]:
    """The lower-cased host of an `https` URL on the default port with no
    userinfo, else None. Anything else is not a page the worker may open."""
    if not url or not isinstance(url, str):
        return None
    try:
        parts = urlsplit(url.strip())
        port = parts.port
    except ValueError:
        return None
    if parts.scheme.lower() != "https" or parts.username is not None or parts.password is not None:
        return None
    if port not in (None, 443):
        return None
    host = (parts.hostname or "").rstrip(".").lower()
    return host or None


def vendor_for_host(host: Optional[str], path: Optional[str] = "") -> Optional[str]:
    """The vendor whose portal `host` (with `path`, for Oracle) is, or None."""
    host = (host or "").rstrip(".").lower()
    if not host:
        return None
    for name, vendor in VENDORS.items():
        if not _RULES[name].fullmatch(host):
            continue
        if vendor.path_prefix is not None and not (path or "").startswith(vendor.path_prefix):
            continue
        return name
    return None


def vendor_for_url(url: Optional[str]) -> Optional[str]:
    """`vendor_for_host` for an `https` URL on the default port with no userinfo."""
    host = apply_host(url)
    if host is None:
        return None
    return vendor_for_host(host, urlsplit(url.strip()).path)


def _vendor(vendor: Union[str, PortalVendor]) -> PortalVendor:
    return vendor if isinstance(vendor, PortalVendor) else VENDORS[vendor]


def current_version(vendor: Union[str, PortalVendor]) -> str:
    """The date the vendor's wording was written plus the first 8 hex of its
    sha256: any change to the text changes the version, so an older consent
    stops counting (R69, R94)."""
    entry = _vendor(vendor)
    return f"{entry.consent_date}.{hashlib.sha256(entry.consent_text.encode('utf-8')).hexdigest()[:8]}"


# Autonomous mode's second opt-in per vendor (spec 2026-10-28, R19): with it,
# an approval nobody made creates the account the vendor consent describes.
AUTONOMOUS_CONSENT_DATE = "2026-10-28"
AUTONOMOUS_ACCOUNTS_CONSENT_TEXT = (
    "Autonomous {label} accounts (experimental). If you turn this on, Autonomous mode will approve "
    "applications on employers' {label} career sites for you, without asking you first, and will "
    "create an account in your name on each employer's {label} site it applies to. Each account is "
    "made on the same terms as your {label} automation consent: the same details from your Hunter "
    "profile, sign-in details kept encrypted in your Vault (never the password of this account), "
    "one sign-in per task, and no retry after a failed sign-in, a CAPTCHA or a verification prompt. "
    "Hunter creates only a few such accounts a day, up to the daily cap this server sets, and stops "
    "when your {label} automation consent lapses. You remain responsible for every account created "
    "and every application sent on your behalf. This consent lasts 30 days."
)


def autonomous_consent_text(vendor: Union[str, PortalVendor]) -> str:
    """The wording a user accepts to let Autonomous mode create `vendor`
    accounts by itself; it names the vendor, so a consent to one is never a
    consent to another."""
    return AUTONOMOUS_ACCOUNTS_CONSENT_TEXT.format(label=_vendor(vendor).label)


def autonomous_version(vendor: Union[str, PortalVendor]) -> str:
    """As `current_version`, for the autonomous wording: its date plus the
    first 8 hex of its sha256, so a changed text needs a fresh opt-in."""
    text = autonomous_consent_text(vendor)
    return f"{AUTONOMOUS_CONSENT_DATE}.{hashlib.sha256(text.encode('utf-8')).hexdigest()[:8]}"


def signs_in_by_mail(vendor: Optional[str]) -> bool:
    """The vendor's first factor is a mailed one-time code (R98)."""
    entry = VENDORS.get(vendor or "")
    return entry is not None and entry.auth == EMAIL_CODE
