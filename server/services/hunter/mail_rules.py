"""Deterministic mail rules (R23): what a message is, and which application it
belongs to.

Classification is by pattern, in precedence order, so a rejection that opens
with "thank you for applying" is still a rejection. Matching is exact - an ATS
or requisition id in the message, a thread already tied to an application, the
`+h…` alias tag in the address it was sent to - or fuzzy (the company's name).
Only an exact match changes an application; a fuzzy one becomes a status
suggestion the user approves or declines.
"""

import re
from dataclasses import dataclass, field
from datetime import datetime
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import getaddresses, parsedate_to_datetime
from typing import Iterable, Optional

from server.services.hunter.mail_auth import dkim_aligned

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
JOB_ALERT_SENDERS = ("jobalerts-noreply@linkedin.com", "jobs-noreply@linkedin.com", "alert@indeed.com",
                     "noreply@glassdoor.com", "alerts@ziprecruiter.com")

_RULES: list[tuple[str, str, re.Pattern]] = [
    ("verification", "verify-email", re.compile(
        r"verify your (email|e-mail|account)|confirm your (email|e-mail|account)|verification code|"
        r"one[- ]time (pass)?code|your (security|login|access) code|activate your (candidate )?account", re.I)),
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


def parse(
    raw: bytes,
    *,
    trusted_authserv_id: Optional[str],
    provider_message_id: Optional[str] = None,
    thread_key: Optional[str] = None,
) -> MailFacts:
    message: EmailMessage = BytesParser(policy=policy.default).parsebytes(raw)
    from_pairs = getaddresses([str(message.get("From", ""))])
    from_address = (from_pairs[0][1] if from_pairs else "").lower()
    from_domain = from_address.rsplit("@", 1)[-1] if "@" in from_address else ""
    to_addresses = [address.lower() for _, address in getaddresses(
        [str(value) for value in (message.get_all("To") or []) + (message.get_all("Delivered-To") or [])]
    ) if address]
    body_part = message.get_body(preferencelist=("plain", "html"))
    body = ""
    if body_part is not None:
        try:
            body = body_part.get_content()
        except (LookupError, ValueError):
            body = ""
        if body_part.get_content_type() == "text/html":
            from server.services.hunter.postings import html_to_text

            links = re.findall(r'href="(https?://[^"]+)"', body)
            body = html_to_text(body)
        else:
            links = _URL.findall(body)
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
        dkim_aligned=dkim_aligned(message, from_domain, trusted_authserv_id),
        provider_message_id=provider_message_id,
        links=links[:50],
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


@dataclass
class Candidate:
    """An application mail can be matched to."""

    application_id: object
    status: str
    external_id: Optional[str]
    company: Optional[str]
    company_key: Optional[str]
    thread_keys: frozenset = frozenset()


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
