"""Deterministic mail rules (R23): what a message is, and which application it
belongs to.

Classification is by pattern, in precedence order, so a rejection that opens
with "thank you for applying" is still a rejection. Matching is exact - an ATS
or requisition id in the message, a thread already tied to an application, the
`+h…` alias tag in the address it was sent to - or fuzzy (the company's name).
Only an exact match changes an application; a fuzzy one becomes a status
suggestion the user approves or declines.

The one Phase-2 addition is the post-submit security code an ATS emails after
a form is sent (R67): it is a `verification` mail too, but it belongs to the
application being submitted, not to a portal account (`form_code_*` below).

`job_hints` (spec 2026-10-28, R5) are the job links a job alert carries, each
with the title, company and location printed beside it (`alerts.extract_jobs`).
They are read from every href and text URL in the body, so the 50-link cap on
`links` (kept for verification links) never hides a job link. They are read
only when asked for - `mail_sync._ingest_alert` does, once the message is a
DKIM-aligned alert from a known sender - so other mail pays nothing for them.
Until then the raw body stays on `MailFacts`, bounded and in memory; the body
itself is never stored.
"""

import re
from dataclasses import dataclass, field
from datetime import datetime
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import getaddresses, parsedate_to_datetime
from typing import Iterable, Optional
from urllib.parse import urlsplit

from server.services.hunter import alerts
from server.services.hunter.alerts import JobHint
from server.services.hunter.links import company_key
from server.services.hunter.mail_auth import dkim_aligned, organizational_domain

CLASSES = (
    "verification", "application_received", "rejection", "interview_invite",
    "assessment_invite", "offer", "recruiter_human_reply", "job_alert", "not_job",
)
CREDENTIAL_CLASSES = frozenset({"verification"})
# Where a matched message moves its application. Application-received is a
# confirmation, not a status change.
STATUS_FOR_CLASS = {
    "rejection": "rejected",
    "interview_invite": "interviewing",
    "assessment_invite": "responded",
    "offer": "offer",
    "recruiter_human_reply": "responded",
}
# Every class that can move an application - and so needs a DMARC-aligned DKIM
# pass (R23) - derived from the map above so the two cannot drift apart: a
# confirmation can mark an application submitted, and each class above moves it.
STATE_CHANGING_CLASSES = frozenset({"application_received", *STATUS_FOR_CLASS})

ATS_SENDER_DOMAINS = frozenset({
    "greenhouse.io", "greenhouse-mail.io", "lever.co", "ashbyhq.com", "myworkday.com", "workday.com",
    "icims.com", "taleo.net", "smartrecruiters.com", "jobvite.com", "successfactors.com", "bamboohr.com",
    "workable.com", "recruitee.com", "jazzhr.com", "breezy.hr", "applytojob.com", "hire.lever.co",
})
# Who may send a post-submit form security code, per application target (R67).
# Documented assumptions, not confirmed against live mail: Greenhouse sends its
# "security code for your application" mail from greenhouse-mail.io (the
# `us.` and `eu.` subdomains) and occasionally greenhouse.io; Lever and Ashby
# are listed on their usual sending domains in case they adopt the same step.
# A code is stored only for an application whose target is the sender's vendor.
FORM_CODE_SENDER_DOMAINS = {
    "greenhouse": ("greenhouse-mail.io", "greenhouse.io"),
    "lever": ("lever.co",),
    "ashby": ("ashbyhq.com",),
}
JOB_ALERT_SENDERS = ("jobalerts-noreply@linkedin.com", "jobs-noreply@linkedin.com", "alert@indeed.com",
                     "noreply@glassdoor.com", "alerts@ziprecruiter.com")
# Whose alerts are read for job links (R78). A "job alert" subject alone is not
# enough: anyone with a DKIM key of their own passes the signature check, so the
# sender's organisational domain must be a job board or an ATS the links point at.
JOB_ALERT_SENDER_DOMAINS = frozenset(
    {sender.rsplit("@", 1)[1] for sender in JOB_ALERT_SENDERS} | ATS_SENDER_DOMAINS
)


def alert_sender_known(from_domain: Optional[str]) -> bool:
    return organizational_domain(from_domain or "") in JOB_ALERT_SENDER_DOMAINS

_RULES: list[tuple[str, str, re.Pattern]] = [
    ("verification", "form-code", re.compile(r"\bsecurity code\b", re.I)),
    ("verification", "verify-email", re.compile(
        r"verify your (email|e-mail|account)|confirm your (email|e-mail|account)|verification code|"
        r"one[- ]time (pass)?code|your (security|login|access) code|activate your (candidate )?account", re.I)),
    # An email-code portal's sign-in mail (Oracle Recruiting Cloud, MyGreenhouse; R96),
    # modelled from public documentation.
    ("verification", "sign-in-code", re.compile(
        r"sign[- ]?in code|log[- ]?in code|one[- ]time (pin|password)|verification pin", re.I)),
    ("offer", "offer-letter", re.compile(
        r"pleased to (extend|offer)|offer letter|job offer|offer of employment|extend (you )?an offer", re.I)),
    ("rejection", "regret", re.compile(
        r"unfortunately|not (to )?mov(e|ing) forward|decided to (pursue|proceed with) other|"
        r"will not be (proceeding|moving)|position has been filled|regret to inform|not been selected|"
        r"no longer under consideration", re.I)),
    ("interview_invite", "interview", re.compile(
        r"(schedule|book|invit\w+|availability).{0,40}interview|interview.{0,40}(schedule|invit\w+|availability)|"
        r"calendly\.com|goodtime\.io|schedule a (call|chat|conversation)", re.I | re.S)),
    ("assessment_invite", "assessment", re.compile(
        r"assessment|coding (challenge|exercise|test)|take[- ]home|hackerrank|codesignal|codility|"
        r"testgorilla|online test", re.I)),
    ("application_received", "received", re.compile(
        r"thank(s| you) for (applying|your application|your interest)|application (has been )?received|"
        r"(we have|we've) received your application|received your application|application (was|has been) submitted",
        re.I)),
    ("job_alert", "alert", re.compile(r"job alert|new jobs (for you|match)|jobs you may|recommended jobs", re.I)),
]
_NOREPLY = re.compile(r"no-?reply|do-?not-?reply|notifications?|mailer|alerts?", re.I)
_SENSITIVE = re.compile(
    r"background check|drug (test|screen)|medical|disabilit|accommodation|social security|ssn|"
    r"date of birth|immigration|criminal record", re.I)
_CODE = re.compile(r"\b(\d{6,8})\b")
# Greenhouse's form code is a short mixed-case alphanumeric string, given after
# a colon ("...the security code field on your application: Ab3dE7gH") or on a
# line of its own. A candidate needs a digit or mixed case, so a plain word
# ("application") is never taken for a code.
_FORM_CODE_AFTER = re.compile(r"\bcode\b[^\n]{0,120}?:\s*([A-Za-z0-9]{6,12})\b", re.I)
_FORM_CODE_LINE = re.compile(r"^\s*([A-Za-z0-9]{6,12})\s*$", re.M)
_SUBJECT_COMPANY = re.compile(r"\b(?:application|applying|apply)\s+(?:to|at|for|with)\s+(.+)$", re.I)
_ALIAS_TAG = re.compile(r"\+h([0-9a-f]{8})@", re.I)

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_PHONE = re.compile(r"\+?\d[\d\s().-]{7,}\d")
_URL = re.compile(r"https?://\S+")
_LONG_NUMBER = re.compile(r"\b\d{5,}\b")


@dataclass
class MailFacts:
    internet_message_id: str
    from_address: str
    from_domain: str
    to_addresses: list[str]
    subject: str
    body: str
    received_at: Optional[datetime]
    thread_key: Optional[str]
    dkim_aligned: bool
    provider_message_id: Optional[str] = None
    links: list[str] = field(default_factory=list)
    from_name: str = ""
    # The raw body, bounded, for `job_hints` alone: in memory only, never stored or logged.
    alert_html: Optional[str] = field(default=None, repr=False)
    alert_text: Optional[str] = field(default=None, repr=False)

    @property
    def job_hints(self) -> list[JobHint]:
        """The alert's job links with what it said about each (`alerts.extract_jobs`).
        Parsed on each read: call it once, off the event loop, on the alert path."""
        return alerts.extract_jobs(self.alert_html, self.alert_text, self.from_domain)


def parse(
    raw: bytes,
    *,
    trusted_authserv_id: Optional[str],
    provider_message_id: Optional[str] = None,
    thread_key: Optional[str] = None,
    authserv_id_optional: bool = False,
) -> MailFacts:
    message: EmailMessage = BytesParser(policy=policy.default).parsebytes(raw)
    from_pairs = getaddresses([str(message.get("From", ""))])
    from_address = (from_pairs[0][1] if from_pairs else "").lower()
    from_name = (from_pairs[0][0] if from_pairs else "").strip()
    from_domain = from_address.rsplit("@", 1)[-1] if "@" in from_address else ""
    to_addresses = [address.lower() for _, address in getaddresses(
        [str(value) for value in (message.get_all("To") or []) + (message.get_all("Delivered-To") or [])]
    ) if address]
    body_part = message.get_body(preferencelist=("plain", "html"))
    body = ""
    alert_html = alert_text = None
    if body_part is not None:
        try:
            body = body_part.get_content()
        except (LookupError, ValueError):
            body = ""
        if body_part.get_content_type() == "text/html":
            from server.services.hunter.postings import html_to_text

            links = re.findall(r'href="(https?://[^"]+)"', body)
            alert_html = body[: alerts.MAX_BODY_CHARS]
            body = html_to_text(body)
        else:
            links = _URL.findall(body)
            alert_text = body[: alerts.MAX_BODY_CHARS]
    else:
        links = []
    try:
        received = parsedate_to_datetime(str(message.get("Date"))) if message.get("Date") else None
    except (TypeError, ValueError):
        received = None
    message_id = str(message.get("Message-ID", "")).strip() or f"<{provider_message_id or 'unknown'}@hunter.invalid>"
    references = str(message.get("References", "") or message.get("In-Reply-To", "")).split()
    return MailFacts(
        internet_message_id=message_id[:998],
        from_address=from_address,
        from_domain=from_domain,
        to_addresses=to_addresses,
        subject=str(message.get("Subject", ""))[:998],
        body=body[:100_000],
        received_at=received,
        thread_key=thread_key or (references[0][:255] if references else message_id[:255]),
        dkim_aligned=dkim_aligned(message, from_domain, trusted_authserv_id, id_optional=authserv_id_optional),
        provider_message_id=provider_message_id,
        links=links[:50],
        from_name=from_name[:200],
        alert_html=alert_html,
        alert_text=alert_text,
    )


def _on(domain: str, suffixes: Iterable[str]) -> bool:
    return any(domain == suffix or domain.endswith("." + suffix) for suffix in suffixes)


def is_job_mail(facts: MailFacts) -> bool:
    return _on(facts.from_domain, ATS_SENDER_DOMAINS) or classify(facts)[0] != "not_job"


def classify(facts: MailFacts) -> tuple[str, Optional[str]]:
    """(class, rule id). Subject and body are read together."""
    if facts.from_address in JOB_ALERT_SENDERS:
        return "job_alert", "alert-sender"
    text = f"{facts.subject}\n{facts.body[:20_000]}"
    for message_class, rule_id, pattern in _RULES:
        if pattern.search(text):
            return message_class, rule_id
    if re.match(r"\s*re\s*:", facts.subject, re.I) and not _NOREPLY.search(facts.from_address.split("@")[0]):
        return "recruiter_human_reply", "reply"
    return "not_job", None


def is_sensitive(facts: MailFacts) -> bool:
    return bool(_SENSITIVE.search(f"{facts.subject}\n{facts.body[:20_000]}"))


def redact(text: Optional[str], limit: int) -> Optional[str]:
    """Addresses, phone numbers, links and long numbers removed, then cut."""
    if not text:
        return None
    for pattern in (_EMAIL, _URL, _PHONE, _LONG_NUMBER):
        text = pattern.sub("[redacted]", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit] or None


def verification_secret(facts: MailFacts) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """(kind, secret, link host): the code or link a verification mail carries."""
    code = _CODE.search(f"{facts.subject}\n{facts.body}")
    if code:
        return "otp", code.group(1), None
    for link in facts.links:
        if re.search(r"verif|confirm|activate|magic|token", link, re.I):
            host = re.match(r"https?://([^/]+)", link)
            return "verify_link", link, host.group(1).lower() if host else None
    return None, None, None


# Who may move an application on an exact match without the user's say
# (review #5): an ATS or a recruiting mail provider. Anyone else with a
# DKIM-signing domain could otherwise reject or "offer" an application by
# quoting its public job id; their mail becomes a suggestion instead.
STATUS_SENDER_DOMAINS = frozenset({
    "greenhouse-mail.io", "greenhouse.io", "lever.co", "hire.lever.co", "ashbyhq.com", "myworkday.com",
    "myworkdayjobs.com", "workday.com", "smartrecruiters.com", "icims.com", "taleo.net", "successfactors.com",
    "jobvite.com",
})


# Mailbox providers anyone can sign up to: a DKIM pass for one of them proves a
# mailbox, not an employer, whatever its name resembles.
CONSUMER_MAIL_DOMAINS = frozenset({
    "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
    "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "zoho.com", "fastmail.com", "gmx.com",
    "mail.com", "yandex.com",
})


def employer_domain(apply_url: Optional[str]) -> Optional[str]:
    """The organisational domain of a company-hosted apply URL, or None when the
    link is an ATS's or a job board's (it says nothing about the employer)."""
    host = (urlsplit(apply_url or "").hostname or "").lower().rstrip(".")
    if not host:
        return None
    domain = organizational_domain(host)
    if domain in ATS_SENDER_DOMAINS or domain in STATUS_SENDER_DOMAINS or any(
        _on(host, {site}) for site in ("linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com")
    ):
        return None
    return domain or None


def plausible_status_sender(
    facts: MailFacts, company_key_: Optional[str], inbound_domain: str = "", apply_url: Optional[str] = None,
) -> bool:
    """The sender may move the application by itself: a known ATS or mail
    provider (or Hunter's own inbound-forward domain), or the employer. The
    employer's domain label is the company key whole (`acmepayments.com`,
    `acme-payments.com`) or its first word (`acme.com` for `acme-payments`) -
    not any other word, which would let `payments.xyz` in - never a consumer
    mailbox provider, and, when the application was found at a company-hosted
    URL, that URL's own organisational domain."""
    domain = (facts.from_domain or "").lower().rstrip(".")
    allowed = STATUS_SENDER_DOMAINS | ({inbound_domain.lower()} if inbound_domain else set())
    if domain and _on(domain, allowed):
        return True
    if not domain or not company_key_:
        return False
    sender = organizational_domain(domain)
    if sender in CONSUMER_MAIL_DOMAINS:
        return False
    known = employer_domain(apply_url)
    if known is not None and sender != known:
        return False
    label = sender.split(".")[0]
    words = company_key_.split("-")
    return label in {company_key_, "".join(words), words[0]}


def form_code_vendor(facts: MailFacts) -> Optional[str]:
    """The ATS a post-submit security code came from, by its sender's
    organizational domain, or None for any other sender."""
    sender = organizational_domain(facts.from_domain)
    return next((vendor for vendor, domains in FORM_CODE_SENDER_DOMAINS.items() if sender in domains), None)


# Letters-only runs that read as words - "Welcome", "JavaScript", "LinkedIn" -
# are capitalised lower-case runs averaging three letters or more; a code such
# as "XkPqRtZm" alternates case far more often.
_WORD_RUN = re.compile(r"[A-Z]?[a-z]+")


def _wordish(token: str) -> bool:
    runs = _WORD_RUN.findall(token)
    return "".join(runs) == token and len(token) / len(runs) >= 3


def _looks_like_code(token: str, labelled: bool) -> bool:
    """A code has a digit. Without one, only a code the mail labels as such
    ("code: XkPqRtZm") counts, and only when it is a 6-12 character mixed-case
    run that does not read as one or more words (review #16)."""
    if any(ch.isdigit() for ch in token):
        return True
    if not labelled or not 6 <= len(token) <= 12 or not token.isalpha():
        return False
    uppers = sum(ch.isupper() for ch in token)
    lowers = sum(ch.islower() for ch in token)
    return uppers >= 2 and lowers >= 2 and not _wordish(token)


def form_code_secret(facts: MailFacts) -> Optional[str]:
    """The security code in a vendor's post-submit mail, or None."""
    for pattern, labelled in ((_FORM_CODE_AFTER, True), (_FORM_CODE_LINE, False)):
        for found in pattern.finditer(facts.body[:20_000]):
            if _looks_like_code(found.group(1), labelled):
                return found.group(1)
    code = _CODE.search(facts.body[:20_000])
    return code.group(1) if code else None


def form_code_company_key(facts: MailFacts) -> Optional[str]:
    """The company the mail names: the subject after "application to ...",
    else the whole subject and sender name, as a `links.company_key`."""
    named = _SUBJECT_COMPANY.search(facts.subject)
    return company_key(named.group(1) if named else f"{facts.subject} {facts.from_name}")


def form_code_target(facts: MailFacts, candidates: list["Candidate"]) -> Optional[object]:
    """The one `submitting` application this code is for, or None.

    `candidates` are the user's applications in `submitting` (the partial
    unique index allows one, but zero or several both mean "store nothing").
    A candidate fits when its target is the sending vendor and its company key
    appears, as whole words, in the mail's company text."""
    vendor = form_code_vendor(facts)
    text = form_code_company_key(facts)
    if vendor is None or not text:
        return None
    fits = [
        candidate for candidate in candidates
        if candidate.status == "submitting" and candidate.target == vendor and candidate.company_key
        and f"-{candidate.company_key}-" in f"-{text}-"
    ]
    return fits[0].application_id if len(fits) == 1 else None


@dataclass
class Candidate:
    """An application mail can be matched to."""

    application_id: object
    status: str
    external_id: Optional[str]
    company: Optional[str]
    company_key: Optional[str]
    thread_keys: frozenset = frozenset()
    target: Optional[str] = None


@dataclass
class Match:
    application_id: object
    exact: bool
    rule_id: str
    confidence: float


def match(facts: MailFacts, candidates: list[Candidate]) -> Optional[Match]:
    text = f"{facts.subject}\n{facts.body[:50_000]}"
    for address in facts.to_addresses:
        tag = _ALIAS_TAG.search(address + "@")
        if tag:
            for candidate in candidates:
                if str(candidate.application_id).replace("-", "").startswith(tag.group(1).lower()):
                    return Match(candidate.application_id, True, "alias_tag", 1.0)
    if facts.thread_key:
        for candidate in candidates:
            if facts.thread_key in candidate.thread_keys:
                return Match(candidate.application_id, True, "thread", 1.0)
    for candidate in candidates:
        external = (candidate.external_id or "").strip()
        if len(external) >= 6 and re.search(rf"(?<![\w-]){re.escape(external)}(?![\w-])", text, re.I):
            return Match(candidate.application_id, True, "ats_id", 0.95)
    fuzzy = [
        candidate for candidate in candidates
        if (candidate.company and len(candidate.company) >= 3 and candidate.company.lower() in text.lower())
        or (candidate.company_key and candidate.company_key.split("-")[0] in facts.from_domain.split("."))
    ]
    if fuzzy:
        return Match(fuzzy[0].application_id, False, "company_name", 0.6)
    return None
