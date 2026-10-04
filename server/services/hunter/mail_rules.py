"""Hunter Mail Classification Rule Engine (R23).

Deterministic regex and keyword-based classifier for 9 email classes:
- verification (credential/sensitive: OTP codes, verification links, password resets)
- application_received
- rejection
- interview_invite
- assessment_invite
- offer
- recruiter_human_reply
- job_alert
- not_job
"""
from dataclasses import dataclass, field
import re
from typing import Any, Dict, Optional


@dataclass
class RuleMatchResult:
    mail_class: str
    confidence: float
    is_sensitive: bool
    extracted: Dict[str, Any] = field(default_factory=dict)
    target_status: Optional[str] = None


# --- Regex Patterns for Classes ---

OTP_PATTERNS = [
    re.compile(r"(?:verification|security|confirmation|one-time|login)\s*(?:code|pin|password)?\s*[:#\s]\s*([0-9]{4,8})\b", re.IGNORECASE),
    re.compile(r"\bcode\s*is\s*[:\s]*([0-9]{4,8})\b", re.IGNORECASE),
    re.compile(r"\b([0-9]{6})\s+is\s+your\s+(?:verification|security)\s+code\b", re.IGNORECASE),
]

VERIFICATION_LINK_PATTERNS = [
    re.compile(r"https?://[^\s<>\"']+(?:/verify|/confirm|/auth/callback|/password-reset|/reset-password|/token)[^\s<>\"']*", re.IGNORECASE),
]

REQ_ID_PATTERNS = [
    re.compile(r"\b(?:req(?:uisition)?|job|pos(?:ition)?)\s*(?:id|#|number|no)?\s*[:#]\s*([A-Za-z0-9_-]{4,24})\b", re.IGNORECASE),
    re.compile(r"\[(?:req|job)-?([A-Za-z0-9_-]{4,24})\]", re.IGNORECASE),
    re.compile(r"\b(?:gh_jid|requisition_id|job_id)=([A-Za-z0-9_-]{4,24})\b", re.IGNORECASE),
]

# Application received
APP_RECEIVED_PATTERNS = [
    re.compile(r"thank\s+you\s+for\s+(?:your\s+)?apply(?:ing)?", re.IGNORECASE),
    re.compile(r"(?:we\s+have\s+)?received\s+your\s+application", re.IGNORECASE),
    re.compile(r"application\s+(?:has\s+been\s+)?(?:received|submitted|acknowledged)", re.IGNORECASE),
    re.compile(r"application\s+confirmation", re.IGNORECASE),
]

# Rejection
REJECTION_PATTERNS = [
    re.compile(r"not\s+moving\s+forward", re.IGNORECASE),
    re.compile(r"decided\s+to\s+pursue\s+(?:with\s+)?other\s+candidates", re.IGNORECASE),
    re.compile(r"will\s+not\s+be\s+(?:moving\s+forward|advancing)", re.IGNORECASE),
    re.compile(r"chosen\s+to\s+(?:pursue|move\s+forward\s+with)\s+another\s+candidate", re.IGNORECASE),
    re.compile(r"unfortunately,?\s+(?:we\s+have\s+decided|we\s+will\s+not|after\s+careful\s+consideration)", re.IGNORECASE),
    re.compile(r"unable\s+to\s+offer\s+you\s+(?:an?\s+interview|the\s+position)", re.IGNORECASE),
    re.compile(r"position\s+has\s+been\s+filled", re.IGNORECASE),
]

# Interview invite
INTERVIEW_PATTERNS = [
    re.compile(r"(?:like|pleased)\s+to\s+invite\s+you\s+to\s+(?:an?\s+)?interview", re.IGNORECASE),
    re.compile(r"invitation\s+to\s+interview", re.IGNORECASE),
    re.compile(r"schedule\s+(?:an?\s+interview|a\s+phone\s+screen|a\s+call|a\s+conversation)", re.IGNORECASE),
    re.compile(r"next\s+steps\s+in\s+(?:the|our)\s+interview\s+process", re.IGNORECASE),
    re.compile(r"chat\s+with\s+(?:our\s+team|the\s+hiring\s+manager|a\s+recruiter)", re.IGNORECASE),
]

# Assessment invite
ASSESSMENT_PATTERNS = [
    re.compile(r"(?:complete|take)\s+(?:an?\s+)?(?:online\s+)?assessment", re.IGNORECASE),
    re.compile(r"coding\s+challenge", re.IGNORECASE),
    re.compile(r"technical\s+(?:assessment|evaluation|screen)", re.IGNORECASE),
    re.compile(r"take-?home\s+(?:test|assignment|project)", re.IGNORECASE),
    re.compile(r"\b(?:hackerrank|codesignal|codility|karat)\b", re.IGNORECASE),
]

# Offer
OFFER_PATTERNS = [
    re.compile(r"pleased\s+to\s+(?:extend\s+an?\s+)?offer", re.IGNORECASE),
    re.compile(r"formal\s+offer\s+of\s+employment", re.IGNORECASE),
    re.compile(r"offer\s+letter", re.IGNORECASE),
    re.compile(r"congratulations\s+on\s+your\s+offer", re.IGNORECASE),
]

# Recruiter human reply
RECRUITER_PATTERNS = [
    re.compile(r"came\s+across\s+your\s+profile", re.IGNORECASE),
    re.compile(r"reaching\s+out\s+regarding\s+(?:a|an|the)\s+role", re.IGNORECASE),
    re.compile(r"would\s+love\s+to\s+connect\s+about\s+(?:a|an)\s+(?:opportunity|role|position)", re.IGNORECASE),
    re.compile(r"impressed\s+by\s+your\s+background", re.IGNORECASE),
]

# Job alert
JOB_ALERT_PATTERNS = [
    re.compile(r"new\s+jobs\s+matching", re.IGNORECASE),
    re.compile(r"job\s+alert", re.IGNORECASE),
    re.compile(r"jobs\s+you\s+might\s+be\s+interested\s+in", re.IGNORECASE),
    re.compile(r"recommended\s+jobs\s+for\s+you", re.IGNORECASE),
    re.compile(r"daily\s+job\s+digest", re.IGNORECASE),
]


def extract_identifiers(text: str) -> Dict[str, Any]:
    """Extract ATS IDs, requisition numbers, and verification codes/links."""
    extracted = {}
    for pat in REQ_ID_PATTERNS:
        m = pat.search(text)
        if m:
            extracted["requisition_id"] = m.group(1)
            break

    for pat in OTP_PATTERNS:
        m = pat.search(text)
        if m:
            extracted["code"] = m.group(1)
            break

    for pat in VERIFICATION_LINK_PATTERNS:
        m = pat.search(text)
        if m:
            extracted["verification_link"] = m.group(0)
            break

    return extracted


def classify_mail_by_rules(
    subject: str,
    body: str,
    from_address: str = "",
) -> RuleMatchResult:
    """Classifies an incoming email into one of 9 classes using deterministic rules.

    Returns RuleMatchResult with class, confidence, sensitive flag, and extracted items.
    """
    comb_text = f"{subject}\n{body}"
    extracted = extract_identifiers(comb_text)

    # 1. Verification / Credential (Sensitive)
    # If OTP code found or verification link or explicit credential subject
    sub_lower = subject.lower()
    if (
        "code" in extracted
        or "verification_link" in extracted
        or "verify your email" in sub_lower
        or "verification code" in sub_lower
        or "confirm your email" in sub_lower
        or "password reset" in sub_lower
    ):
        return RuleMatchResult(
            mail_class="verification",
            confidence=0.98,
            is_sensitive=True,
            extracted=extracted,
        )

    # 2. Offer
    for pat in OFFER_PATTERNS:
        if pat.search(comb_text):
            return RuleMatchResult(
                mail_class="offer",
                confidence=0.95,
                is_sensitive=False,
                extracted=extracted,
                target_status="offer",
            )

    # 3. Interview Invite
    for pat in INTERVIEW_PATTERNS:
        if pat.search(comb_text):
            return RuleMatchResult(
                mail_class="interview_invite",
                confidence=0.95,
                is_sensitive=False,
                extracted=extracted,
                target_status="interviewing",
            )

    # 4. Assessment Invite
    for pat in ASSESSMENT_PATTERNS:
        if pat.search(comb_text):
            return RuleMatchResult(
                mail_class="assessment_invite",
                confidence=0.92,
                is_sensitive=False,
                extracted=extracted,
                target_status="responded",
            )

    # 5. Rejection
    for pat in REJECTION_PATTERNS:
        if pat.search(comb_text):
            return RuleMatchResult(
                mail_class="rejection",
                confidence=0.95,
                is_sensitive=False,
                extracted=extracted,
                target_status="rejected",
            )

    # 6. Application Received
    for pat in APP_RECEIVED_PATTERNS:
        if pat.search(comb_text):
            return RuleMatchResult(
                mail_class="application_received",
                confidence=0.92,
                is_sensitive=False,
                extracted=extracted,
                target_status="responded",
            )

    # 7. Recruiter Human Reply
    for pat in RECRUITER_PATTERNS:
        if pat.search(comb_text):
            return RuleMatchResult(
                mail_class="recruiter_human_reply",
                confidence=0.88,
                is_sensitive=False,
                extracted=extracted,
            )

    # 8. Job Alert
    for pat in JOB_ALERT_PATTERNS:
        if pat.search(comb_text):
            return RuleMatchResult(
                mail_class="job_alert",
                confidence=0.85,
                is_sensitive=False,
                extracted=extracted,
            )

    # 9. Not Job (Default)
    return RuleMatchResult(
        mail_class="not_job",
        confidence=0.50,
        is_sensitive=False,
        extracted=extracted,
    )
