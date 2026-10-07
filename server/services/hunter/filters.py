"""Ghost-job and salary filters (R80, spec Revision 3).

Pure: no I/O and no settings, so the scoring is testable to the point and the
discovery poller and the link intake share it. The facts come from the caller
(`postings.label_ghost` gathers them from the database).

A ghost score is a hint, never a verdict. It is stored on every posting; only a
**discovered** posting under a search with `hide_ghost` is filtered out on it.
A link the user pasted is never filtered, only labelled - they chose it.

No jurisdiction-specific pay-transparency rule is encoded: a missing salary
range filters a discovered posting only when the search says `require_salary`.
"""

import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Mapping, Optional

GHOST_THRESHOLD = 60

AGE_OVER_60_DAYS = 30
AGE_OVER_90_DAYS = 45
REPOSTED_WEIGHT = 25
EVERGREEN_WEIGHT = 25
RELISTED_WEIGHT = 10
NO_APPLY_URL_WEIGHT = 10
REPOST_WINDOW = timedelta(days=90)

EVERGREEN_PHRASES = (
    "talent pool",
    "talent community",
    "future opportunities",
    "pipeline of candidates",
    "always looking",
)

_NON_WORD = re.compile(r"[^0-9a-z]+")
_SPACES = re.compile(r"\s+")


def title_key(title: Optional[str]) -> Optional[str]:
    """A title compared across postings: lower case, punctuation folded to
    single spaces. "Sr. Backend Engineer (Remote)" and "sr backend engineer
    remote" are the same title."""
    if not title:
        return None
    return _NON_WORD.sub(" ", title.lower()).strip() or None


@dataclass(frozen=True)
class PostingFacts:
    """The plain values the filters read. `reposted` is whether the same
    company key and title key were seen under a different external id within
    `REPOST_WINDOW`; `relisted` whether the posting was listed, closed and
    listed again."""

    now: datetime
    posted_at: Optional[datetime] = None
    first_seen_at: Optional[datetime] = None
    company_key: Optional[str] = None
    title_key: Optional[str] = None
    reposted: bool = False
    jd_text: Optional[str] = None
    relisted: bool = False
    has_apply_url: bool = True
    salary_min: Optional[Decimal] = None
    salary_max: Optional[Decimal] = None


@dataclass(frozen=True)
class FilterResult:
    ghost_score: int
    ghost_reasons: list[str] = field(default_factory=list)
    filtered_out: bool = False
    reason_code: Optional[str] = None


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _age(facts: PostingFacts) -> Optional[timedelta]:
    since = facts.posted_at or facts.first_seen_at
    if since is None:
        return None
    return _utc(facts.now) - _utc(since)


def _evergreen(jd_text: Optional[str]) -> bool:
    if not jd_text:
        return False
    text = _SPACES.sub(" ", jd_text.lower())
    return any(phrase in text for phrase in EVERGREEN_PHRASES)


def ghost_assessment(facts: PostingFacts) -> tuple[int, list[str]]:
    """(score 0-100, reason codes in a fixed order). Age counts once: over 90
    days scores 45, over 60 days 30, never both."""
    score = 0
    reasons: list[str] = []
    age = _age(facts)
    if age is not None and age > timedelta(days=90):
        score += AGE_OVER_90_DAYS
        reasons.append("age_over_90_days")
    elif age is not None and age > timedelta(days=60):
        score += AGE_OVER_60_DAYS
        reasons.append("age_over_60_days")
    if facts.reposted:
        score += REPOSTED_WEIGHT
        reasons.append("reposted")
    if _evergreen(facts.jd_text):
        score += EVERGREEN_WEIGHT
        reasons.append("evergreen_text")
    if facts.relisted:
        score += RELISTED_WEIGHT
        reasons.append("relisted")
    if not facts.has_apply_url:
        score += NO_APPLY_URL_WEIGHT
        reasons.append("no_apply_url")
    return min(score, 100), reasons


def _number(value: Any) -> Optional[Decimal]:
    if value is None or isinstance(value, bool):
        return None
    try:
        return Decimal(str(value))
    except (ArithmeticError, ValueError):
        return None


def evaluate(facts: PostingFacts, criteria: Optional[Mapping[str, Any]], *, user_pasted: bool) -> FilterResult:
    """The ghost label, and for a discovered posting whether its application
    is `filtered_out` and why.

    `criteria` is a search's criteria as a plain mapping (`hide_ghost`,
    `require_salary`, `min_salary`), read with defaults so a version-1 search
    without the newer keys filters on nothing but its salary floor. Checks run
    in a fixed order - ghost, salary below the floor, salary missing - and the
    first that applies is the reason.
    """
    score, reasons = ghost_assessment(facts)
    if user_pasted:
        return FilterResult(score, reasons)
    criteria = criteria or {}
    if criteria.get("hide_ghost", False) and score >= GHOST_THRESHOLD:
        return FilterResult(score, reasons, True, "ghost_suspected")
    floor = _number(criteria.get("min_salary"))
    ceiling = _number(facts.salary_max)
    if floor is not None and ceiling is not None and floor > ceiling:
        return FilterResult(score, reasons, True, "salary_below_min")
    if criteria.get("require_salary", False) and facts.salary_min is None and facts.salary_max is None:
        return FilterResult(score, reasons, True, "salary_missing")
    return FilterResult(score, reasons)


def store(posting: Any, score: int, reasons: list[str]) -> None:
    """Set the label on a posting row (or anything with the two attributes).
    The caller commits."""
    posting.ghost_score = max(0, min(int(score), 100))
    posting.ghost_reasons = list(reasons)
