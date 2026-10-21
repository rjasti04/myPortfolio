"""Retargeting suggestions: deterministic rules over the user's own last
period of outcomes (R108). No Bedrock call, and nothing runs on a schedule -
`GET /insights/retargeting` generates a report when the newest one is a period
old (`HUNTER_RETARGET_PERIOD_DAYS`, 14) or there is none.

The rules are pure over `Facts`, which `load_facts` reads from the database.
"In the period" means `submitted_at` in `[period_start, period_end)`; a
response is any of `responded_at`, `interviewing_at`, `offer_at` or
`rejected_at` set. The rules run in this order, each threshold a constant
below, and at most `MAX_SUGGESTIONS` survive:

1. `experiment_leader` - the active experiment's verdict is `leader`: adopt it.
2. `search_no_response` - a search with at least 8 submitted and no response.
3. `title_family` - a title family with at least 5 submitted and at least
   twice the period's overall response rate (and at least one response).
4. `rewrite_level` - the best level, at least 5 submitted, at least 1.5x the
   rate of another level with at least 5 submitted, and not already the default.
5. `fit_threshold` - at least 5 responses, all at fit >= F (F the lowest
   responder's fit), and at least 10 submitted below F: raise
   `auto_min_fit_score` to F when F is above it. Unscored applications sit out.
6. `low_volume` - fewer than 5 submitted.
7. `ghosting` - half or more of the period's discovered (not user-pasted)
   postings ghost-suspected, for each unpaused search with `hide_ghost` off.

A **title family** is a posting title lower-cased, split into words, with the
seniority words (`senior`, `staff`, `principal`, `lead`, `junior`, `sr`, `jr`),
roman numerals and level tokens (`ii`, `l4`, `3`) dropped, and the last two
remaining words kept: "Senior Backend Engineer II" -> "backend engineer".

Every suggestion carries counts as evidence, never a name or an address; its
id is `{rule}:{subject}`, so the same advice keeps the same id across reports.
"""

import re
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from fractions import Fraction
from typing import Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.config import settings
from server.models.hunter import HunterApplication, HunterPosting, HunterRetargetReport, HunterSearch
from server.models.user import User
from server.schemas.hunter_insights import RetargetReportOut, SuggestionOut
from server.services.hunter import abstats, filters, variants
from server.services.hunter import profile as profile_service
from server.services.hunter.common import as_utc, not_found, utcnow

MAX_SUGGESTIONS = 8
SEARCH_NO_RESPONSE_MIN_SUBMITTED = 8
TITLE_FAMILY_MIN_SUBMITTED = 5
TITLE_FAMILY_LIFT = Fraction(2)
REWRITE_LEVEL_MIN_SUBMITTED = 5
REWRITE_LEVEL_LIFT = Fraction(3, 2)
FIT_MIN_RESPONSES = 5
FIT_MIN_BELOW = 10
LOW_VOLUME_BELOW = 5
GHOST_SHARE = Fraction(1, 2)

SENIORITY_WORDS = frozenset({"senior", "staff", "principal", "lead", "junior", "sr", "jr"})
LEVEL_TOKEN = re.compile(r"^(?:[ivx]+|l?\d+)$")
WORD = re.compile(r"[a-z0-9+#]+")


@dataclass(frozen=True)
class SubmittedRow:
    search_id: Optional[str]
    title: Optional[str]
    rewrite_level: Optional[int]
    fit_score: Optional[int]
    responded: bool


@dataclass(frozen=True)
class SearchRow:
    id: str
    name: str
    hide_ghost: bool
    paused: bool = False


@dataclass(frozen=True)
class ExperimentRow:
    id: str
    name: str
    verdict: str
    leader_document_id: Optional[str]


@dataclass(frozen=True)
class Facts:
    submitted: list[SubmittedRow] = field(default_factory=list)
    searches: list[SearchRow] = field(default_factory=list)
    discovered: int = 0
    ghost_suspected: int = 0
    default_rewrite_level: int = 1
    auto_min_fit_score: int = 75
    experiment: Optional[ExperimentRow] = None


def title_family(title: Optional[str]) -> Optional[str]:
    words = [
        word for word in WORD.findall((title or "").lower())
        if word not in SENIORITY_WORDS and not LEVEL_TOKEN.match(word)
    ]
    return " ".join(words[-2:]) or None


def _rate(responded: int, submitted: int) -> Fraction:
    return Fraction(responded, submitted) if submitted else Fraction(0)


def _percent(value: Fraction) -> int:
    return round(value * 100)


def _suggestion(rule: str, subject, title: str, detail: str, evidence: dict, kind: str, target_id=None, value=None) -> dict:
    return {
        "id": f"{rule}:{subject}",
        "rule": rule,
        "title": title,
        "detail": detail,
        "evidence": {key: int(count) for key, count in evidence.items()},
        "action": {"kind": kind, "target_id": target_id, "value": value},
    }


def _experiment_leader(facts: Facts) -> list[dict]:
    experiment = facts.experiment
    if experiment is None or experiment.verdict != abstats.LEADER or not experiment.leader_document_id:
        return []
    return [_suggestion(
        "experiment_leader", experiment.id,
        "A resume variant is winning",
        f"One variant of \"{experiment.name}\" has a clearly higher response rate. Stop the experiment and make it your active resume.",
        {}, "adopt_winner", target_id=experiment.id, value=experiment.leader_document_id,
    )]


def _search_no_response(facts: Facts) -> list[dict]:
    tally: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for row in facts.submitted:
        if row.search_id is not None:
            tally[row.search_id][0] += 1
            tally[row.search_id][1] += row.responded
    names = {search.id: search.name for search in facts.searches}
    out = []
    for search_id in sorted(tally):
        submitted, responded = tally[search_id]
        if submitted >= SEARCH_NO_RESPONSE_MIN_SUBMITTED and responded == 0:
            out.append(_suggestion(
                "search_no_response", search_id,
                "A search is not getting responses",
                f"Nothing you applied to from \"{names.get(search_id, 'a search')}\" has answered. Edit its criteria.",
                {"submitted": submitted, "responded": 0}, "edit_search", target_id=search_id,
            ))
    return out


def _title_family(facts: Facts) -> list[dict]:
    overall = _rate(sum(row.responded for row in facts.submitted), len(facts.submitted))
    tally: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for row in facts.submitted:
        family = title_family(row.title)
        if family:
            tally[family][0] += 1
            tally[family][1] += row.responded
    hits = []
    for family, (submitted, responded) in tally.items():
        family_rate = _rate(responded, submitted)
        if submitted >= TITLE_FAMILY_MIN_SUBMITTED and responded > 0 and family_rate >= TITLE_FAMILY_LIFT * overall:
            hits.append((-family_rate, family, submitted, responded))
    return [
        _suggestion(
            "title_family", family,
            "Some job titles answer more often",
            f"\"{family}\" roles responded at {_percent(-negative)}% against {_percent(overall)}% overall. Favour them in your searches.",
            {"submitted": submitted, "responded": responded, "overall_submitted": len(facts.submitted),
             "overall_responded": sum(row.responded for row in facts.submitted)},
            "favour_title", value=family,
        )
        for negative, family, submitted, responded in sorted(hits)
    ]


def _rewrite_level(facts: Facts) -> list[dict]:
    tally: dict[int, list[int]] = defaultdict(lambda: [0, 0])
    for row in facts.submitted:
        if row.rewrite_level is not None:
            tally[row.rewrite_level][0] += 1
            tally[row.rewrite_level][1] += row.responded
    eligible = {level: counts for level, counts in tally.items() if counts[0] >= REWRITE_LEVEL_MIN_SUBMITTED}
    if len(eligible) < 2:
        return []
    # Highest rate first, the lower level on a tie.
    best = min(eligible, key=lambda level: (-_rate(eligible[level][1], eligible[level][0]), level))
    best_rate = _rate(eligible[best][1], eligible[best][0])
    worst = min(
        (level for level in eligible if level != best),
        key=lambda level: (_rate(eligible[level][1], eligible[level][0]), level),
    )
    worst_rate = _rate(eligible[worst][1], eligible[worst][0])
    if best == facts.default_rewrite_level or best_rate == 0 or best_rate < REWRITE_LEVEL_LIFT * worst_rate:
        return []
    return [_suggestion(
        "rewrite_level", best,
        "A different rewrite level is working better",
        f"Level {best} applications responded at {_percent(best_rate)}% against {_percent(worst_rate)}% at level {worst}. Make it your default.",
        {"submitted": eligible[best][0], "responded": eligible[best][1],
         "compared_submitted": eligible[worst][0], "compared_responded": eligible[worst][1]},
        "set_rewrite_level", value=best,
    )]


def _fit_threshold(facts: Facts) -> list[dict]:
    scored = [row for row in facts.submitted if row.fit_score is not None]
    responders = [row.fit_score for row in scored if row.responded]
    if len(responders) < FIT_MIN_RESPONSES:
        return []
    floor = min(responders)
    below = sum(1 for row in scored if row.fit_score < floor)
    if below < FIT_MIN_BELOW or floor <= facts.auto_min_fit_score:
        return []
    return [_suggestion(
        "fit_threshold", floor,
        "Low-fit applications are not answering",
        f"Every response came from a fit score of {floor} or more, and none of the {below} below it answered. Raise the auto-apply minimum to {floor}.",
        {"responses": len(responders), "submitted_below": below, "responded_below": 0},
        "set_auto_min_fit_score", value=floor,
    )]


def _low_volume(facts: Facts) -> list[dict]:
    if len(facts.submitted) >= LOW_VOLUME_BELOW:
        return []
    return [_suggestion(
        "low_volume", "all",
        "Too few applications to learn from",
        "Fewer than five applications went out in this period. Add searches or boards to widen what Hunter finds.",
        {"submitted": len(facts.submitted)}, "add_searches",
    )]


def _ghosting(facts: Facts) -> list[dict]:
    if facts.discovered <= 0 or Fraction(facts.ghost_suspected, facts.discovered) < GHOST_SHARE:
        return []
    return [
        _suggestion(
            "ghosting", search.id,
            "Many listings look like ghost jobs",
            f"Half or more of the listings found in this period look stale. Turn on \"Hide ghost jobs\" for \"{search.name}\".",
            {"discovered": facts.discovered, "ghost_suspected": facts.ghost_suspected},
            "enable_hide_ghost", target_id=search.id,
        )
        for search in sorted(facts.searches, key=lambda s: s.id)
        if not search.hide_ghost and not search.paused
    ]


RULES = (
    _experiment_leader,
    _search_no_response,
    _title_family,
    _rewrite_level,
    _fit_threshold,
    _low_volume,
    _ghosting,
)


def suggest(facts: Facts) -> list[dict]:
    out: list[dict] = []
    for rule in RULES:
        out.extend(rule(facts))
    return out[:MAX_SUGGESTIONS]


# --- the service --------------------------------------------------------------------


async def load_facts(db: AsyncSession, user: User, start: datetime, end: datetime) -> Facts:
    responded = or_(
        HunterApplication.responded_at.is_not(None),
        HunterApplication.interviewing_at.is_not(None),
        HunterApplication.offer_at.is_not(None),
        HunterApplication.rejected_at.is_not(None),
    )
    submitted = [
        SubmittedRow(
            search_id=str(search_id) if search_id else None, title=title, rewrite_level=level,
            fit_score=fit, responded=bool(answered),
        )
        for search_id, title, level, fit, answered in (
            await db.execute(
                select(
                    HunterApplication.search_id, HunterPosting.title, HunterApplication.rewrite_level,
                    HunterApplication.fit_score, responded,
                )
                .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
                .where(
                    HunterApplication.user_id == user.id,
                    HunterPosting.user_id == user.id,
                    HunterApplication.submitted_at >= start,
                    HunterApplication.submitted_at < end,
                )
            )
        ).all()
    ]
    searches = [
        SearchRow(
            id=str(search_id), name=name, hide_ghost=bool((criteria or {}).get("hide_ghost", False)),
            paused=paused_at is not None,
        )
        for search_id, name, criteria, paused_at in (
            await db.execute(
                select(HunterSearch.id, HunterSearch.name, HunterSearch.criteria, HunterSearch.paused_at).where(
                    HunterSearch.user_id == user.id
                )
            )
        ).all()
    ]
    ghost_scores = (
        await db.execute(
            select(HunterPosting.ghost_score).where(
                HunterPosting.user_id == user.id,
                HunterPosting.source != "link",
                HunterPosting.created_at >= start,
                HunterPosting.created_at < end,
            )
        )
    ).scalars().all()
    profile = await profile_service.get_or_create(db, user)
    experiment_row = None
    experiment = await variants.active_experiment(db, user.id)
    if experiment is not None:
        outcome = await variants.results(db, user.id, experiment)
        experiment_row = ExperimentRow(
            id=str(experiment.id), name=experiment.name, verdict=outcome.verdict, leader_document_id=outcome.leader
        )
    return Facts(
        submitted=submitted,
        searches=searches,
        discovered=len(ghost_scores),
        ghost_suspected=sum(1 for score in ghost_scores if score is not None and score >= filters.GHOST_THRESHOLD),
        default_rewrite_level=profile.default_rewrite_level,
        auto_min_fit_score=profile.auto_min_fit_score,
        experiment=experiment_row,
    )


def _out(report: HunterRetargetReport) -> RetargetReportOut:
    dismissed = set(report.dismissed or [])
    return RetargetReportOut(
        id=report.id,
        period_start=as_utc(report.period_start),
        period_end=as_utc(report.period_end),
        created_at=as_utc(report.created_at),
        suggestions=[SuggestionOut(**item) for item in report.suggestions or [] if item.get("id") not in dismissed],
        dismissed_count=len(dismissed),
    )


async def _newest(db: AsyncSession, user_id) -> Optional[HunterRetargetReport]:
    return await db.scalar(
        select(HunterRetargetReport)
        .where(HunterRetargetReport.user_id == user_id)
        .order_by(HunterRetargetReport.period_end.desc(), HunterRetargetReport.id)
        .limit(1)
    )


async def current(db: AsyncSession, user: User) -> RetargetReportOut:
    """The newest report, first generating one for `[now - period, now)` when
    there is none or the newest ended a period or more ago."""
    now = utcnow()
    period = timedelta(days=settings.HUNTER_RETARGET_PERIOD_DAYS)
    report = await _newest(db, user.id)
    if report is None or as_utc(report.period_end) <= now - period:
        start = now - period
        report = HunterRetargetReport(
            id=uuid.uuid4(),
            user_id=user.id,
            period_start=start,
            period_end=now,
            suggestions=suggest(await load_facts(db, user, start, now)),
            dismissed=[],
            created_at=now,
        )
        db.add(report)
        await db.commit()
        await db.refresh(report)
    return _out(report)


async def dismiss(db: AsyncSession, user: User, report_id, suggestion_id: str) -> RetargetReportOut:
    """Keep a suggestion out of this report's list. Idempotent; 404 for another
    user's report or an id the report does not carry."""
    report = await db.scalar(
        select(HunterRetargetReport).where(
            HunterRetargetReport.id == report_id, HunterRetargetReport.user_id == user.id
        )
    )
    if report is None or suggestion_id not in {item.get("id") for item in report.suggestions or []}:
        raise not_found()
    if suggestion_id not in (report.dismissed or []):
        # A new list, so the JSON column sees the change.
        report.dismissed = [*(report.dismissed or []), suggestion_id]
        await db.commit()
        await db.refresh(report)
    return _out(report)
