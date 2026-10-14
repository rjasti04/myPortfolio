"""The explainable fit score (R18): title 40 + skills 40 + seniority and
location 20, from deterministic rules only - no model, no AI budget.

Every part says why it scored what it did (`fit_detail`), so the number is
never a black box: the user can see which skills matched, which were missing,
and which target role the title was compared with.
"""

import re
from typing import Iterable, Optional

from server.services.hunter.verify import technologies_in

TITLE_POINTS, SKILLS_POINTS, SENIORITY_POINTS, LOCATION_POINTS = 40, 40, 10, 10

SENIORITY_LEVELS = {
    "intern": 0, "junior": 1, "mid": 2, "senior": 3, "staff": 4, "lead": 4, "principal": 5,
    "manager": 4, "director": 6,
}
_SENIORITY_WORDS = {
    "intern": "intern", "internship": "intern", "junior": "junior", "jr": "junior", "associate": "junior",
    "entry": "junior", "mid": "mid", "intermediate": "mid", "senior": "senior", "sr": "senior",
    "staff": "staff", "lead": "lead", "principal": "principal", "manager": "manager",
    "director": "director", "head": "director", "vp": "director",
}
_TITLE_NOISE = set(_SENIORITY_WORDS) | {"i", "ii", "iii", "iv", "the", "and", "of", "a", "remote", "hybrid"}


def _title_words(title: str) -> set[str]:
    return {word for word in re.findall(r"[a-z0-9+#]+", (title or "").lower()) if word not in _TITLE_NOISE}


def seniority_of(title: Optional[str]) -> Optional[str]:
    for word in re.findall(r"[a-z]+", (title or "").lower()):
        if word in _SENIORITY_WORDS:
            return _SENIORITY_WORDS[word]
    return None


def _jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def score(
    *,
    title: Optional[str],
    jd_text: Optional[str],
    locations: Iterable[str],
    workplace_type: Optional[str],
    criteria: list[dict],
    skills: Iterable[str],
    current_title: Optional[str],
) -> tuple[int, dict]:
    """(0..100, reasons). `criteria` is every unpaused saved search's criteria;
    `skills` the user's inventory plus the active master's skills."""
    detail: dict = {}

    roles = [role for c in criteria for role in c.get("roles") or []] or ([current_title] if current_title else [])
    title_words = _title_words(title or "")
    if not roles:
        title_points, reason = TITLE_POINTS // 2, "no_target_roles"
        best = None
    else:
        best = max(roles, key=lambda role: _jaccard(title_words, _title_words(role)))
        overlap = _jaccard(title_words, _title_words(best))
        title_points = round(TITLE_POINTS * min(1.0, overlap * 1.5))
        reason = "matched_role" if title_points else "no_role_match"
    detail["title"] = {"points": title_points, "max": TITLE_POINTS, "reason": reason, "compared_with": best}

    own = {skill.strip().lower() for skill in skills if skill and skill.strip()}
    text = (jd_text or "").lower()
    wanted = technologies_in(jd_text or "") | {skill for skill in own if skill and skill in text}
    if not wanted:
        skill_points, matched, missing = SKILLS_POINTS // 2, [], []
    else:
        matched = sorted(wanted & own)
        missing = sorted(wanted - own)[:20]
        skill_points = round(SKILLS_POINTS * len(matched) / len(wanted))
    detail["skills"] = {"points": skill_points, "max": SKILLS_POINTS, "matched": matched, "missing": missing}

    posting_level = seniority_of(title)
    wanted_levels = [level for c in criteria for level in c.get("seniority") or []]
    own_level = wanted_levels or ([seniority_of(current_title)] if seniority_of(current_title) else [])
    if posting_level is None or not own_level:
        seniority_points, reason = SENIORITY_POINTS // 2, "unknown"
    else:
        distance = min(abs(SENIORITY_LEVELS[posting_level] - SENIORITY_LEVELS[level]) for level in own_level)
        seniority_points = SENIORITY_POINTS if distance == 0 else (SENIORITY_POINTS // 2 if distance == 1 else 0)
        reason = {0: "same_level", 1: "adjacent_level"}.get(distance, "level_mismatch")
    detail["seniority"] = {"points": seniority_points, "max": SENIORITY_POINTS, "reason": reason, "posting": posting_level}

    workplaces = {w for c in criteria for w in c.get("workplace_types") or []}
    places = [place.lower() for c in criteria for place in c.get("locations") or []]
    posting_places = " ".join(locations).lower()
    if not workplaces and not places:
        location_points, reason = LOCATION_POINTS // 2, "no_preference"
    elif workplace_type in workplaces and (workplace_type == "remote" or not places):
        location_points, reason = LOCATION_POINTS, "workplace_matched"
    elif places and any(place in posting_places for place in places):
        location_points, reason = LOCATION_POINTS, "location_matched"
    else:
        location_points, reason = 0, "location_mismatch"
    detail["location"] = {"points": location_points, "max": LOCATION_POINTS, "reason": reason}

    total = title_points + skill_points + seniority_points + location_points
    return max(0, min(100, total)), detail
